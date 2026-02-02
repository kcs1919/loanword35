import React, { useState, useRef, useEffect } from 'react';
import { fetchGeminiAudioData, hasApiKey } from '../services/ttsService';
import { audioManager } from '../services/audioManager';

interface AudioButtonProps {
  text: string;
  autoPlay?: boolean;
}

type AudioState = 'idle' | 'loading' | 'playing';

const AudioButton: React.FC<AudioButtonProps> = ({ text, autoPlay = false }) => {
  const [status, setStatus] = useState<AudioState>('idle');
  const audioDataRef = useRef<Int16Array | null>(null);
  const fallbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { 
      mountedRef.current = false;
      // Cleanup fallback audio if playing
      if (fallbackAudioRef.current) {
        fallbackAudioRef.current.pause();
        fallbackAudioRef.current = null;
      }
      if (typeof window !== 'undefined' && window.speechSynthesis) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    audioDataRef.current = null;
  }, [text]);

  // Layer 2: Google Translate Fallback (Last Resort)
  // Works in almost all WebViews where Native TTS is missing
  const playOnlineFallback = () => {
    if (!mountedRef.current) return;

    // Stop any existing playback
    if (fallbackAudioRef.current) {
      fallbackAudioRef.current.pause();
      fallbackAudioRef.current = null;
    }

    try {
      const encodedText = encodeURIComponent(text);
      // 'tw-ob' is a client ID often used for text-to-speech access
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodedText}&tl=th&client=tw-ob`;
      
      const audio = new Audio(url);
      fallbackAudioRef.current = audio;

      audio.onplay = () => { if (mountedRef.current) setStatus('playing'); };
      audio.onended = () => { if (mountedRef.current) setStatus('idle'); };
      audio.onerror = (e) => {
        console.warn("Online fallback failed:", e);
        if (mountedRef.current) setStatus('idle');
      };

      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch(error => {
          console.warn("Audio play prevented:", error);
          if (mountedRef.current) setStatus('idle');
        });
      }
    } catch (e) {
      console.error("Critical fallback error:", e);
      if (mountedRef.current) setStatus('idle');
    }
  };

  // Layer 1: Native Web Speech API
  const playNativeFallback = () => {
    if (typeof window === 'undefined') return;

    // If SpeechSynthesis is missing (e.g. KakaoTalk WebView on some Androids),
    // go directly to Online Fallback
    if (!window.speechSynthesis) {
      playOnlineFallback();
      return;
    }
    
    if (window.speechSynthesis.speaking) {
        window.speechSynthesis.cancel();
    }

    try {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'th-TH'; 
        utterance.rate = 0.9;

        // Optimistically set playing
        if(mountedRef.current) setStatus('playing');

        utterance.onend = () => { if(mountedRef.current) setStatus('idle'); };
        
        // If native fails, try online fallback
        utterance.onerror = (e) => { 
            console.warn("Native TTS error, trying online fallback:", e);
            playOnlineFallback();
        };

        window.speechSynthesis.speak(utterance);
        
        // Safety timeout: If native TTS hangs (common in WebViews), reset state
        setTimeout(() => {
            if (mountedRef.current) {
               setStatus(prev => {
                   // If still playing after 5s for a short word, assume it's stuck or done
                   if (prev === 'playing') return 'idle';
                   return prev;
               });
            }
        }, 5000);

    } catch (e) {
        console.warn("Native TTS threw error:", e);
        playOnlineFallback();
    }
  };

  const handlePlayClick = async (e: React.MouseEvent) => {
    e.stopPropagation();

    // 1. Fire-and-forget unlock
    audioManager.unlock().catch(() => {});

    if (status === 'playing' || status === 'loading') return;

    // 2. Direct Fallback if API Key is known to be missing
    if (!hasApiKey()) {
        playNativeFallback();
        return;
    }

    if (mountedRef.current) setStatus('loading');

    let isFallbackTriggered = false;

    try {
        await audioManager.playWithFetch(
            async () => {
                if (audioDataRef.current) return audioDataRef.current;
                const pcmData = await fetchGeminiAudioData(text);
                audioDataRef.current = pcmData;
                return pcmData;
            },
            () => {
                if (mountedRef.current) setStatus('playing');
            }
        );

    } catch (error: any) {
        console.error("Gemini TTS failed, switching to fallback.", error);
        playNativeFallback();
        isFallbackTriggered = true;
    } finally {
        // If we finished successfully (no fallback triggered), reset to idle
        if (mountedRef.current && !isFallbackTriggered) {
             setStatus('idle');
        }
    }
  };

  return (
    <button
      onClick={handlePlayClick}
      disabled={status === 'loading' || status === 'playing'}
      type="button" 
      className={`
        flex items-center justify-center gap-2 px-6 py-4 rounded-full text-white font-medium shadow-lg transition-all transform active:scale-95
        ${status === 'loading' ? 'bg-indigo-400 cursor-wait' : 
          status === 'playing' ? 'bg-green-500 cursor-default' :
          'bg-indigo-600 hover:bg-indigo-700 hover:shadow-xl'}
      `}
    >
      {status === 'loading' ? (
        <span className="flex space-x-1">
          <span className="w-1 h-4 bg-white animate-[bounce_1s_infinite_0ms]"></span>
          <span className="w-1 h-4 bg-white animate-[bounce_1s_infinite_200ms]"></span>
          <span className="w-1 h-4 bg-white animate-[bounce_1s_infinite_400ms]"></span>
        </span>
      ) : status === 'playing' ? (
        <>
           <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6 animate-pulse">
            <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 001.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06zM18.584 5.106a.75.75 0 011.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 11-1.06-1.06 2.75 2.75 0 000-3.892.75.75 0 011.06-1.06 4.25 4.25 0 010 6.014.75.75 0 01-1.06-1.06 2.75 2.75 0 000-3.892.75.75 0 010-1.06z" />
          </svg>
          <span>재생 중...</span>
        </>
      ) : (
        <>
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor" className="w-6 h-6">
            <path d="M13.5 4.06c0-1.336-1.616-2.005-2.56-1.06l-4.5 4.5H4.508c-1.141 0-2.318.664-2.66 1.905A9.76 9.76 0 001.5 12c0 .898.121 1.768.35 2.595.341 1.24 1.518 1.905 2.659 1.905h1.93l4.5 4.5c.945.945 2.561.276 2.561-1.06V4.06zM18.584 5.106a.75.75 0 011.06 0c3.808 3.807 3.808 9.98 0 13.788a.75.75 0 11-1.06-1.06 2.75 2.75 0 000-3.892.75.75 0 011.06-1.06 4.25 4.25 0 010 6.014.75.75 0 01-1.06-1.06 2.75 2.75 0 000-3.892.75.75 0 010-1.06z" />
            <path d="M16.463 8.288a.75.75 0 011.06 0 2.75 2.75 0 010 3.892.75.75 0 01-1.06-1.06 1.25 1.25 0 000-1.772.75.75 0 010-1.06z" />
          </svg>
          <span>듣기</span>
        </>
      )}
    </button>
  );
};

export default AudioButton;