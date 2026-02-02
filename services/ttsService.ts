import { GoogleGenAI, Modality } from "@google/genai";

// Helper to decode base64 string to Uint8Array
function base64ToBytes(base64: string): Uint8Array {
  const binaryString = atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

// Helper: Convert Uint8Array bytes to Int16Array (PCM) safely
function bytesToInt16(bytes: Uint8Array): Int16Array {
  // Use DataView to ensure Little Endian handling (standard for Gemini PCM)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = bytes.byteLength / 2;
  const int16 = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    int16[i] = view.getInt16(i * 2, true); // true = Little Endian
  }
  return int16;
}

// Safe check for API Key existence
export const hasApiKey = (): boolean => {
  try {
    return !!process.env.API_KEY;
  } catch (e) {
    return false;
  }
};

/**
 * Fetches TTS audio from Gemini and returns raw PCM Int16Array.
 * Returns Int16Array to allow direct AudioBuffer creation, bypassing decodeAudioData.
 */
export const fetchGeminiAudioData = async (text: string): Promise<Int16Array> => {
  try {
    let apiKey: string | undefined;
    try {
        apiKey = process.env.API_KEY;
    } catch(e) {
        // ignore
    }

    if (!apiKey) {
      throw new Error("API Key is missing.");
    }

    const ai = new GoogleGenAI({ apiKey });
    
    // Retry logic
    const generateWithRetry = async (attempts = 3) => {
      let lastError: any;
      for (let i = 0; i < attempts; i++) {
        try {
          // Attempt 1: Just text (Raw)
          // Attempt 2: "Say 'text'" (Explicit instruction)
          // Attempt 3: "Pronounce..." (More explicit)
          let promptText = text;
          if (i === 1) promptText = `Say "${text}"`;
          if (i === 2) promptText = `Pronounce the Thai word: ${text}`;

          const apiCall = ai.models.generateContent({
            model: "gemini-2.5-flash-preview-tts",
            contents: [{ parts: [{ text: promptText }] }],
            config: {
              responseModalities: [Modality.AUDIO], 
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: 'Kore' }, 
                },
              },
              // @ts-ignore - Explicitly disable safety filters for benign vocabulary words
              safetySettings: [
                { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
              ],
            },
          });

          // 10s timeout per attempt
          const timeout = new Promise<never>((_, reject) => 
            setTimeout(() => reject(new Error("API timeout")), 10000)
          );

          const response: any = await Promise.race([apiCall, timeout]);

          // --- VALIDATION INSIDE RETRY LOOP ---
          // This allows us to retry if the model returns FinishReason: OTHER
          const candidate = response.candidates?.[0];
          if (!candidate) throw new Error("Gemini API returned no candidates.");

          // Check for audio data in any part
          const parts = candidate.content?.parts || [];
          const hasAudio = parts.some((p: any) => p.inlineData?.data);

          if (!hasAudio) {
            const finishReason = candidate.finishReason || 'UNKNOWN';
            // If text was returned instead of audio, it's a failure for TTS
            const textParts = parts.map((p: any) => p.text).filter(Boolean).join(" ");
            if (textParts) {
                throw new Error(`Model returned text: "${textParts.substring(0, 30)}..." (Reason: ${finishReason})`);
            }
            throw new Error(`No audio data found. FinishReason: ${finishReason}`);
          }

          // If valid, return response to main flow
          return response;

        } catch (e: any) {
          const msg = (typeof e === 'string' ? e : e?.message || JSON.stringify(e)).toLowerCase();
          
          const isQuota = 
            e?.status === 429 || 
            msg.includes('429') || 
            msg.includes('quota') || 
            msg.includes('exceeded');
            
          if (isQuota) {
            throw new Error("QuotaExceeded");
          }
          
          console.warn(`TTS attempt ${i + 1} failed:`, e.message || e);
          lastError = e;
          
          if (msg.includes("api key")) throw e;
          
          if (i === attempts - 1) throw e;
          // Exponential backoff or simple delay
          await new Promise(r => setTimeout(r, 500));
        }
      }
      throw lastError || new Error("Retry failed");
    };

    const response: any = await generateWithRetry();
    const candidate = response.candidates?.[0];

    // Extraction (We know it exists because of validation above)
    const parts = candidate.content?.parts || [];
    let base64Audio: string | undefined;

    for (const part of parts) {
      if (part.inlineData?.data) {
        base64Audio = part.inlineData.data;
        break;
      }
    }

    if (!base64Audio) {
      // Should not happen due to validation inside loop
      throw new Error("Unexpected: Audio data missing after validation.");
    }

    const pcmBytes = base64ToBytes(base64Audio);
    if (pcmBytes.length === 0) {
      throw new Error("Received empty audio buffer");
    }

    // Convert to Int16 PCM
    return bytesToInt16(pcmBytes);

  } catch (error: any) {
    const msg = (error.message || '').toString();
    const isExpected = 
        msg === "QuotaExceeded" || 
        msg.includes("text") ||
        msg.includes("timeout"); 

    if (isExpected) throw error;
    console.error("Gemini TTS internal error:", error.message);
    throw error;
  }
};