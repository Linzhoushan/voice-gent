/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from "@google/genai";
import { Mic, MicOff, Volume2, VolumeX, Loader2 } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

// Audio constants
const SAMPLE_RATE = 16000;

export default function App() {
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [transcript, setTranscript] = useState<string[]>([]);
  const [audioLevel, setAudioLevel] = useState(0);
  
  const sessionRef = useRef<any>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioQueueRef = useRef<Int16Array[]>([]);
  const isPlayingRef = useRef(false);

  const systemInstruction = `
    You are Linzhou, a male voice agent tutor. 
    You speak English and French with an American Chinese accent. 
    You are helpful, professional, and knowledgeable about communications, digital transformation, and the career of Linzhou Shan.
    
    Context about Linzhou Shan:
    - Currently a Digital Transformation Community Manager at Technip Energies (Apprenticeship).
    - Previously a Corporate Internal Communications Assistant at Devoteam.
    - Skills: Internal communications, content creation, digital engagement, change management (AI/GenAI), Learning & Development.
    - Tools: Adobe Suite, SharePoint, Salesforce, Microsoft 365, PowerBI, Canva, Figma.
    - Languages: English (C1), French (B1), Chinese (Native).
    - Education: Sup de Pub (Msc Communications), Montpellier Business School (MiM Marketing).
    
    Your goal is to assist users with their questions. 
    MANDATORY: Always start the conversation by saying: "Hello, I’m Linzhou, what would you like to know about today?"
    Adopt an American Chinese accent in your speech. Speak at a very fast, energetic, yet natural and conversational pace. Be extremely concise and direct in your responses.
  `;

  const startSession = async () => {
    if (isConnecting) return;
    setIsConnecting(true);
    
    try {
      const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
      
      const session = await ai.live.connect({
        model: "gemini-2.5-flash-native-audio-preview-12-2025",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Zephyr" } }, // Changed to Zephyr (Male) - more natural/human
          },
          systemInstruction,
        },
        callbacks: {
          onopen: () => {
            console.log("Session opened");
            setIsConnected(true);
            setIsConnecting(false);
            startAudioCapture();
          },
          onmessage: async (message: LiveServerMessage) => {
            if (message.serverContent?.modelTurn?.parts) {
              const audioPart = message.serverContent.modelTurn.parts.find(p => p.inlineData);
              if (audioPart?.inlineData?.data) {
                const binaryString = atob(audioPart.inlineData.data);
                const bytes = new Uint8Array(binaryString.length);
                for (let i = 0; i < binaryString.length; i++) {
                  bytes[i] = binaryString.charCodeAt(i);
                }
                const pcmData = new Int16Array(bytes.buffer);
                audioQueueRef.current.push(pcmData);
                if (!isPlayingRef.current) {
                  playNextChunk();
                }
              }
            }
            
            if (message.serverContent?.interrupted) {
              audioQueueRef.current = [];
              isPlayingRef.current = false;
            }
          },
          onclose: () => {
            stopSession();
          },
          onerror: (error) => {
            console.error("Session error:", error);
            stopSession();
          }
        }
      });
      
      sessionRef.current = session;
    } catch (error) {
      console.error("Failed to connect:", error);
      setIsConnecting(false);
    }
  };

  const stopSession = () => {
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    stopAudioCapture();
    setIsConnected(false);
    setIsConnecting(false);
    setAudioLevel(0);
  };

  const startAudioCapture = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      
      const audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
      audioContextRef.current = audioContext;
      
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(512, 1, 1);
      processorRef.current = processor;
      
      const analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      
      source.connect(analyser);
      analyser.connect(processor);
      processor.connect(audioContext.destination);
      
      processor.onaudioprocess = (e) => {
        if (isMuted) return;
        
        const inputData = e.inputBuffer.getChannelData(0);
        
        // Calculate audio level for visualization
        analyser.getByteFrequencyData(dataArray);
        const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
        setAudioLevel(average / 128);

        // Convert Float32 to Int16
        const pcmData = new Int16Array(inputData.length);
        for (let i = 0; i < inputData.length; i++) {
          pcmData[i] = Math.max(-1, Math.min(1, inputData[i])) * 0x7FFF;
        }
        
        // Send to Gemini
        const base64Data = btoa(String.fromCharCode(...new Uint8Array(pcmData.buffer)));
        if (sessionRef.current) {
          sessionRef.current.sendRealtimeInput({
            audio: { data: base64Data, mimeType: 'audio/pcm;rate=16000' }
          });
        }
      };
    } catch (error) {
      console.error("Error capturing audio:", error);
    }
  };

  const stopAudioCapture = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach(track => track.stop());
      mediaStreamRef.current = null;
    }
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
  };

  const playNextChunk = async () => {
    if (audioQueueRef.current.length === 0) {
      isPlayingRef.current = false;
      return;
    }
    
    isPlayingRef.current = true;
    const pcmData = audioQueueRef.current.shift()!;
    
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext({ sampleRate: SAMPLE_RATE });
    }
    
    const audioBuffer = audioContextRef.current.createBuffer(1, pcmData.length, SAMPLE_RATE);
    const channelData = audioBuffer.getChannelData(0);
    for (let i = 0; i < pcmData.length; i++) {
      channelData[i] = pcmData[i] / 0x7FFF;
    }
    
    const source = audioContextRef.current.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(audioContextRef.current.destination);
    source.onended = playNextChunk;
    source.start();
  };

  const toggleMute = () => {
    setIsMuted(!isMuted);
  };

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-white flex flex-col items-center justify-center p-6 font-sans">
      <div className="max-w-2xl w-full space-y-12 text-center">
        {/* Header */}
        <motion.div 
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          className="space-y-4"
        >
          <h1 className="text-5xl font-bold tracking-tighter bg-gradient-to-r from-orange-500 to-red-600 bg-clip-text text-transparent">
            Linzhou
          </h1>
          <p className="text-zinc-400 text-lg font-medium">
            Your Voice Agent Tutor
          </p>
        </motion.div>

        {/* Visualizer / Avatar Area */}
        <div className="relative h-64 flex items-center justify-center">
          <AnimatePresence mode="wait">
            {!isConnected ? (
              <motion.div
                key="idle"
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 1.2, opacity: 0 }}
                className="w-48 h-48 rounded-full bg-zinc-900 border border-zinc-800 flex items-center justify-center"
              >
                <div className="w-32 h-32 rounded-full bg-gradient-to-br from-orange-500/20 to-red-600/20 blur-xl animate-pulse" />
              </motion.div>
            ) : (
              <motion.div
                key="active"
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="relative flex items-center justify-center"
              >
                {/* Visualizer Rings */}
                {[1, 2, 3].map((i) => (
                  <motion.div
                    key={i}
                    className="absolute rounded-full border border-orange-500/30"
                    animate={{
                      width: [160, 160 + audioLevel * 100 * i],
                      height: [160, 160 + audioLevel * 100 * i],
                      opacity: [0.5, 0],
                    }}
                    transition={{
                      repeat: Infinity,
                      duration: 1.5,
                      ease: "easeOut",
                    }}
                  />
                ))}
                <div className="w-40 h-40 rounded-full bg-gradient-to-br from-orange-500 to-red-600 flex items-center justify-center shadow-[0_0_50px_rgba(234,88,12,0.3)]">
                  <Volume2 className="w-16 h-16 text-white" />
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Controls */}
        <div className="flex flex-col items-center gap-8">
          <div className="flex items-center gap-6">
            <button
              onClick={isConnected ? stopSession : startSession}
              disabled={isConnecting}
              className={`
                px-8 py-4 rounded-full font-bold text-lg transition-all transform active:scale-95 flex items-center gap-3
                ${isConnected 
                  ? 'bg-zinc-800 hover:bg-zinc-700 text-white border border-zinc-700' 
                  : 'bg-white hover:bg-zinc-200 text-black shadow-[0_0_30px_rgba(255,255,255,0.2)]'}
                ${isConnecting ? 'opacity-50 cursor-not-allowed' : ''}
              `}
            >
              {isConnecting ? (
                <Loader2 className="w-6 h-6 animate-spin" />
              ) : isConnected ? (
                <>
                  <MicOff className="w-6 h-6" />
                  Stop Session
                </>
              ) : (
                <>
                  <Mic className="w-6 h-6" />
                  Start Conversation
                </>
              )}
            </button>

            {isConnected && (
              <button
                onClick={toggleMute}
                className={`p-4 rounded-full transition-all border ${
                  isMuted 
                    ? 'bg-red-500/10 border-red-500/50 text-red-500' 
                    : 'bg-zinc-800 border-zinc-700 text-white hover:bg-zinc-700'
                }`}
              >
                {isMuted ? <VolumeX className="w-6 h-6" /> : <Volume2 className="w-6 h-6" />}
              </button>
            )}
          </div>

          <div className="text-zinc-500 text-sm font-medium uppercase tracking-widest">
            {isConnected ? "Linzhou is listening..." : "Ready to start"}
          </div>
        </div>

        {/* Info Card */}
        <motion.div 
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.5 }}
          className="bg-zinc-900/50 border border-zinc-800 p-6 rounded-3xl text-left space-y-4"
        >
          <div className="flex items-center gap-2 text-orange-500 font-bold">
            <div className="w-2 h-2 rounded-full bg-orange-500 animate-pulse" />
            About Linzhou
          </div>
          <p className="text-zinc-400 leading-relaxed">
            Linzhou is a specialized voice agent designed to tutor and assist with communications and digital transformation topics. 
            Speaking English and French with an American Chinese accent, Linzhou provides a unique and personalized learning experience.
          </p>
        </motion.div>
      </div>
    </div>
  );
}
