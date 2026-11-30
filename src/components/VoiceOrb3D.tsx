import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Volume2, Headphones, ShieldCheck, UserPlus, Sparkles } from 'lucide-react';
import { executeVoiceCommand } from '../engine/liveVoiceEngine';
import { db } from '../db/database';

interface ShopkeeperVoice {
  id: string;
  name: string;
  role: 'Shopkeeper / Owner';
  pitchHz: number;
  enrolledAt: string;
}

interface VoiceOrb3DProps {
  audioMode: 'speaker' | 'earpiece';
  onCommandSubmit?: (msg: string) => void;
  onNavigatePanel?: (panel: 'khata' | 'saruku' | 'inventory') => void;
}

interface SpeechAlternative {
  transcript: string;
}

interface SpeechResultItem {
  isFinal: boolean;
  0: SpeechAlternative;
}

interface CustomSpeechRecognitionEvent {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechResultItem;
  };
}

interface CustomSpeechRecognitionErrorEvent {
  error: string;
}

interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: CustomSpeechRecognitionEvent) => void) | null;
  onerror: ((event: CustomSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => BrowserSpeechRecognition;

const QUICK_VOICE_OPTIONS = [
  'Add 200 to Sharma ji khata',
  'Sugar ayipoyindi',
  'Sunflower oil ayipoyindi',
  'Remove 100 from Sharma ji khata',
];

export function VoiceOrb3D({
  audioMode,
  onCommandSubmit,
  onNavigatePanel,
}: VoiceOrb3DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const shopkeeperRef = useRef<ShopkeeperVoice | null>(null);
  const livePitchRef = useRef<number | null>(null);
  const pitchStreamRef = useRef<MediaStream | null>(null);
  const pitchCtxRef = useRef<AudioContext | null>(null);
  const pitchTimerRef = useRef<number | null>(null);

  const [language, setLanguage] = useState<'en-IN' | 'hi-IN' | 'te-IN'>('en-IN');
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [statusMsg, setStatusMsg] = useState(
    'Add Shopkeeper voice first, then click the Orb to speak.'
  );
  const [actionType, setActionType] = useState<'idle' | 'added' | 'deleted' | 'blocked'>('idle');
  const [blinkNonce, setBlinkNonce] = useState(0);
  const [redBlinkOn, setRedBlinkOn] = useState(false);
  const [lastSummary, setLastSummary] = useState<{ message: string; panel: string } | null>(null);

  const [shopkeeperProfiles, setShopkeeperProfiles] = useState<ShopkeeperVoice[]>(() => {
    try {
      const saved = localStorage.getItem('kirana_click_shopkeeper_v1');
      if (saved) {
        const parsed = JSON.parse(saved) as ShopkeeperVoice[];
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });

  const [activeId, setActiveId] = useState<string>(() => {
    return localStorage.getItem('kirana_click_active_id_v1') || '';
  });

  const [shopkeeperName, setShopkeeperName] = useState('');
  const [isEnrolling, setIsEnrolling] = useState(false);

  const activeShopkeeper =
    shopkeeperProfiles.find((p) => p.id === activeId) ??
    (shopkeeperProfiles.length > 0 ? shopkeeperProfiles[0] : null);

  function triggerRedBlink(msg: string, type: 'blocked' | 'deleted' = 'blocked') {
    setActionType(type);
    setStatusMsg(msg);
    setRedBlinkOn(true);
    setBlinkNonce((n) => n + 1);
  }

  useEffect(() => {
    shopkeeperRef.current = activeShopkeeper;
    if (activeShopkeeper) {
      localStorage.setItem('kirana_click_active_id_v1', activeShopkeeper.id);
    } else {
      localStorage.removeItem('kirana_click_active_id_v1');
    }
  }, [activeShopkeeper]);

  useEffect(() => {
    try {
      localStorage.setItem('kirana_click_shopkeeper_v1', JSON.stringify(shopkeeperProfiles));
    } catch {
      // ignore storage errors
    }
  }, [shopkeeperProfiles]);

  useEffect(() => {
    if (actionType !== 'blocked' && actionType !== 'deleted') {
      setRedBlinkOn(false);
      return;
    }

    setRedBlinkOn(true);
    let ticks = 0;
    const timer = window.setInterval(() => {
      ticks += 1;
      setRedBlinkOn((prev) => !prev);
      if (ticks >= 14) {
        clearInterval(timer);
        setRedBlinkOn(false);
      }
    }, 220);

    return () => clearInterval(timer);
  }, [actionType, blinkNonce]);

  function speakFeedback(text: string) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = language;
      utter.volume = audioMode === 'earpiece' ? 0.65 : 1.0;
      window.speechSynthesis.speak(utter);
    } catch {
      // ignore synthesis errors
    }
  }

  async function startPitchTracker() {
    livePitchRef.current = null;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      pitchStreamRef.current = stream;
      pitchCtxRef.current = ctx;

      const data = new Uint8Array(analyser.frequencyBinCount);
      pitchTimerRef.current = window.setInterval(() => {
        analyser.getByteFrequencyData(data);
        let peakBin = 0;
        let maxVal = 0;
        for (let i = 3; i < 65; i++) {
          if (data[i] > maxVal) {
            maxVal = data[i];
            peakBin = i;
          }
        }
        if (maxVal > 25 && peakBin > 0) {
          livePitchRef.current = Math.max(
            85,
            Math.min(310, Math.round((peakBin * ctx.sampleRate) / analyser.fftSize))
          );
        }
      }, 120);
    } catch {
      livePitchRef.current = null;
    }
  }

  async function stopPitchTracker() {
    if (pitchTimerRef.current !== null) {
      clearInterval(pitchTimerRef.current);
      pitchTimerRef.current = null;
    }
    if (pitchStreamRef.current) {
      pitchStreamRef.current.getTracks().forEach((t) => t.stop());
      pitchStreamRef.current = null;
    }
    if (pitchCtxRef.current) {
      try {
        await pitchCtxRef.current.close();
      } catch {
        // ignore close errors
      }
      pitchCtxRef.current = null;
    }
  }

  async function runVoiceCommand(rawCommand: string) {
    const clean = rawCommand.trim();
    if (!clean) return;

    const speaker = shopkeeperRef.current;
    if (!speaker) {
      const msg = 'Shopkeeper voice not added yet. Add Shopkeeper voice first — nothing added.';
      triggerRedBlink(msg, 'blocked');
      speakFeedback(msg);
      onCommandSubmit?.(msg);
      return;
    }

    const detectedPitch = livePitchRef.current;
    if (detectedPitch !== null && Math.abs(detectedPitch - speaker.pitchHz) > 38) {
      const msg = `Voice mismatch (${detectedPitch} Hz vs ${speaker.name} ${speaker.pitchHz} Hz). Not added!`;
      triggerRedBlink(msg, 'blocked');
      speakFeedback('Voice does not match shopkeeper.');
      onCommandSubmit?.(msg);
      return;
    }

    const res = await executeVoiceCommand(clean, speaker.name);
    const anyRes = res as unknown as Record<string, unknown>;
    const baseMsg =
      typeof anyRes.message === 'string' && anyRes.message.trim()
        ? anyRes.message.trim()
        : `Updated "${clean}" by ${speaker.name}`;

    const lower = clean.toLowerCase();
    const isDelete =
      lower.includes('remove') ||
      lower.includes('delete') ||
      lower.includes('deduct') ||
      lower.includes('tagginchu') ||
      lower.includes('kam karo');

    const panel: 'khata' | 'saruku' =
      String(anyRes.target ?? anyRes.panel ?? '').toLowerCase().includes('khata') ||
      lower.includes('khata')
        ? 'khata'
        : 'saruku';

    const fullMsg = isDelete
      ? `DELETED — ${baseMsg} by ${speaker.name}`
      : `ADDED — ${baseMsg} by ${speaker.name}`;

    if (isDelete) {
      triggerRedBlink(fullMsg, 'deleted');
    } else {
      setActionType('added');
      setStatusMsg(fullMsg);
    }

    setLastSummary({ message: fullMsg, panel });
    speakFeedback(`${baseMsg} by ${speaker.name}`);
    onCommandSubmit?.(fullMsg);

    setTimeout(() => {
      onNavigatePanel?.(panel);
    }, 700);
  }

  async function handleClickListenVoice() {
    if (!shopkeeperRef.current) {
      triggerRedBlink('Add Shopkeeper voice first before clicking to speak.', 'blocked');
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      triggerRedBlink('Speech API unavailable here. Pick an option or type and click Run.', 'blocked');
      return;
    }

    if (recognitionRef.current && isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
      await stopPitchTracker();
      return;
    }

    await startPitchTracker();

    const recognition = new SpeechRec();
    recognition.lang = language;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    let finalSpoken = '';

    recognition.onstart = () => {
      setIsListening(true);
      setTranscript('');
      setActionType('idle');
      setStatusMsg(`Listening to ${shopkeeperRef.current?.name}... Speak now.`);
    };

    recognition.onresult = (event: CustomSpeechRecognitionEvent) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const piece = event.results[i][0].transcript;
        if (event.results[i].isFinal) {
          finalSpoken += piece + ' ';
        } else {
          interim += piece;
        }
      }
      setTranscript((finalSpoken + interim).trim());
    };

    recognition.onerror = (event: CustomSpeechRecognitionErrorEvent) => {
      setIsListening(false);
      void stopPitchTracker();
      triggerRedBlink(`Mic error (${event.error}). Check mic permission or type command.`, 'blocked');
    };

    recognition.onend = () => {
      setIsListening(false);
      const spoken = finalSpoken.trim() || transcript.trim();
      void stopPitchTracker().then(() => {
        if (spoken) {
          void runVoiceCommand(spoken);
        } else {
          setStatusMsg('No voice heard. Click the Orb to speak again.');
        }
      });
    };

    recognition.start();
  }

  async function handleEnrollShopkeeper() {
    const name = shopkeeperName.trim() || 'Shopkeeper';
    setIsEnrolling(true);
    setActionType('idle');
    setStatusMsg(`Enrolling ${name} voice for 2.5s... Speak now.`);

    let pitch = 150;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      let peakBin = 12;
      let maxVal = 0;

      const timer = window.setInterval(() => {
        analyser.getByteFrequencyData(data);
        for (let i = 3; i < 65; i++) {
          if (data[i] > maxVal) {
            maxVal = data[i];
            peakBin = i;
          }
        }
      }, 120);

      await new Promise((r) => setTimeout(r, 2500));
      clearInterval(timer);
      if (maxVal > 15 && peakBin > 0) {
        pitch = Math.max(85, Math.min(310, Math.round((peakBin * ctx.sampleRate) / analyser.fftSize)));
      }
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
    } catch {
      pitch = 150;
    }

    const profile: ShopkeeperVoice = {
      id: `sk-${Date.now()}`,
      name,
      role: 'Shopkeeper / Owner',
      pitchHz: pitch,
      enrolledAt: new Date().toLocaleTimeString(),
    };

    setShopkeeperProfiles([profile]);
    setActiveId(profile.id);
    setShopkeeperName('');
    setIsEnrolling(false);

    await db.products.count();
    const msg = `ADDED Shopkeeper Voice: ${profile.name} (${pitch} Hz). Click Orb to speak.`;
    setActionType('added');
    setStatusMsg(msg);
    speakFeedback(msg);
    onCommandSubmit?.(msg);
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let angle = 0;

    const render = () => {
      angle += isListening ? 0.045 : 0.015;
      const w = canvas.width;
      const h = canvas.height;
      ctx.clearRect(0, 0, w, h);

      const cx = w / 2;
      const cy = h / 2;
      const radius = Math.min(w, h) * 0.34;
      const isRed = actionType === 'blocked' || actionType === 'deleted';
      const blinkWave = isRed ? 0.5 + 0.5 * Math.sin(performance.now() * 0.024) : 1;
      const pulse = isListening
        ? 1 + Math.sin(angle * 4) * 0.08
        : isRed
          ? 1 + blinkWave * 0.08
          : 1;

      const color =
        actionType === 'added'
          ? '52, 211, 153'
          : isRed
            ? '239, 68, 68'
            : isListening
              ? '251, 191, 36'
              : '245, 158, 11';

      const glowAlpha = isRed ? 0.12 + blinkWave * 0.65 : 0.55;
      const grad = ctx.createRadialGradient(cx, cy, 6, cx, cy, radius * 1.32 * pulse);
      grad.addColorStop(0, `rgba(${color}, ${glowAlpha})`);
      grad.addColorStop(1, `rgba(${color}, 0.02)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.32 * pulse, 0, Math.PI * 2);
      ctx.fill();

      const dots = 96;
      for (let i = 0; i < dots; i++) {
        const phi = Math.acos(1 - (2 * (i + 0.5)) / dots);
        const theta = Math.PI * (1 + Math.sqrt(5)) * i + angle;
        const x3 = Math.sin(phi) * Math.cos(theta) * radius * pulse;
        const y3 = Math.cos(phi) * radius * pulse;
        const z3 = Math.sin(phi) * Math.sin(theta) * radius * pulse;
        const scale = (z3 + radius * 1.6) / (radius * 2.6);
        const dotAlpha = isRed
          ? Math.max(0.18, Math.min(1, scale * (0.35 + blinkWave * 0.65)))
          : Math.max(0.2, Math.min(1, scale));

        ctx.fillStyle = `rgba(${color}, ${dotAlpha})`;
        ctx.beginPath();
        ctx.arc(cx + x3, cy + y3, Math.max(1.4, scale * 3.2), 0, Math.PI * 2);
        ctx.fill();
      }

      rafId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(rafId);
  }, [isListening, actionType, blinkNonce]);

  const showRed = (actionType === 'blocked' || actionType === 'deleted') && redBlinkOn;

  return (
    <div className="space-y-5">
      <div
        className={`rounded-xl border px-4 py-3 text-xs font-semibold transition-all duration-150 ${
          actionType === 'added'
            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
            : showRed
              ? 'border-red-500 bg-red-600/40 text-red-100 shadow-lg shadow-red-600/35'
              : actionType === 'blocked' || actionType === 'deleted'
                ? 'border-red-500/30 bg-red-950/30 text-red-300'
                : 'border-amber-500/30 bg-zinc-900/80 text-amber-200'
        }`}
      >
        {statusMsg}
      </div>

      {/* Step 1: Add Shopkeeper Voice First */}
      <section className="rounded-2xl border border-amber-500/30 bg-zinc-950/80 p-4 backdrop-blur-xl">
        <div className="mb-3 flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-amber-400" />
          <h3 className="text-sm font-bold text-white">
            1. Shopkeeper Voice Profile (Add First)
          </h3>
        </div>

        {activeShopkeeper && (
          <div className="mb-3 flex flex-wrap gap-2">
            {shopkeeperProfiles.map((p) => (
              <div
                key={p.id}
                className="rounded-xl border border-amber-400 bg-amber-500/20 px-3 py-2 text-xs text-white"
              >
                <p className="font-bold">{p.name}</p>
                <p className="text-[10px] text-amber-300/90">
                  {p.role} · {p.pitchHz} Hz · Active
                </p>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={shopkeeperName}
            onChange={(e) => setShopkeeperName(e.target.value)}
            placeholder="Enter shopkeeper name"
            className="min-w-[220px] flex-1 rounded-xl border border-amber-500/25 bg-zinc-900 px-3 py-2 text-xs text-white placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="button"
            disabled={isEnrolling}
            onClick={() => void handleEnrollShopkeeper()}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 px-4 py-2 text-xs font-bold text-zinc-950 hover:opacity-95 disabled:opacity-50"
          >
            <UserPlus className="h-4 w-4" />
            <span>{isEnrolling ? 'Recording Voice (2.5s)...' : 'Add Shopkeeper Voice'}</span>
          </button>
        </div>
      </section>

      {/* Step 2: Click Orb to Listen + Command Options */}
      <section className="grid grid-cols-1 gap-5 rounded-2xl border border-amber-500/25 bg-zinc-950/80 p-5 backdrop-blur-xl lg:grid-cols-2">
        <div
          className={`flex flex-col items-center justify-center rounded-2xl border p-5 text-center transition-all duration-150 ${
            showRed
              ? 'border-red-500 bg-red-600/35 ring-4 ring-red-500/50'
              : actionType === 'blocked' || actionType === 'deleted'
                ? 'border-red-500/35 bg-red-950/25'
                : 'border-amber-500/20 bg-zinc-900/60'
          }`}
        >
          <div className="mb-3 flex w-full items-center justify-between gap-2">
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value as 'en-IN' | 'hi-IN' | 'te-IN')}
              className="rounded-lg border border-amber-500/30 bg-zinc-950 px-2.5 py-1.5 text-xs text-white"
            >
              <option value="en-IN">English / Hinglish / Tenglish</option>
              <option value="hi-IN">Hindi (हिन्दी)</option>
              <option value="te-IN">Telugu (తెలుగు)</option>
            </select>

            <span className="flex items-center gap-1 text-[11px] text-stone-400">
              {audioMode === 'earpiece' ? (
                <Headphones className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
              )}
              {audioMode === 'earpiece' ? 'BT Earpiece' : 'Speaker'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => void handleClickListenVoice()}
            className="group relative flex flex-col items-center justify-center focus:outline-none"
            title="Click to activate voice listening"
          >
            <canvas ref={canvasRef} width={220} height={220} className="h-48 w-48" />
            <span
              className={`mt-1 flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-bold transition ${
                showRed
                  ? 'border-red-400 bg-red-600/45 text-red-100'
                  : isListening
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                    : 'border-amber-400/60 bg-amber-500/15 text-amber-300 group-hover:bg-amber-500/25'
              }`}
            >
              {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              <span>{isListening ? 'Listening... Click to Stop' : 'Click Orb & Speak'}</span>
            </span>
          </button>
        </div>

        <div className="flex flex-col justify-between space-y-4">
          <div>
            <div className="mb-2 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-amber-400" />
              <h3 className="text-sm font-bold text-white">2. Voice Options &amp; Command</h3>
            </div>

            <div className="mb-2.5 flex flex-wrap gap-1.5">
              {QUICK_VOICE_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => setTranscript(opt)}
                  className="rounded-lg border border-amber-500/25 bg-zinc-900/90 px-2.5 py-1 text-[11px] text-amber-200 hover:border-amber-400"
                >
                  {opt}
                </button>
              ))}
            </div>

            <textarea
              rows={3}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder='Click Orb to speak or pick an option: "Add 200 to Sharma ji khata"'
              className="w-full rounded-xl border border-amber-500/25 bg-zinc-900 p-3 text-xs text-white placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
            />

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleClickListenVoice()}
                className="rounded-xl border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-bold text-emerald-200 hover:bg-emerald-500/25"
              >
                {isListening ? 'Stop Voice' : 'Click to Listen Voice'}
              </button>

              <button
                type="button"
                onClick={() => void runVoiceCommand(transcript)}
                className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-300"
              >
                Run Command
              </button>

              <button
                type="button"
                onClick={() =>
                  triggerRedBlink(
                    `RED ALERT BLINK #${blinkNonce + 1} — Voice mismatch / delete alert.`,
                    'blocked'
                  )
                }
                className="rounded-xl border border-red-500/50 bg-red-600/20 px-3 py-2 text-xs font-semibold text-red-200 hover:bg-red-600/35"
              >
                Test Red Blink
              </button>

              {onNavigatePanel && (
                <>
                  <button
                    type="button"
                    onClick={() => onNavigatePanel('khata')}
                    className="rounded-xl border border-amber-500/35 bg-zinc-900 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-zinc-800"
                  >
                    Show Khata Panel
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigatePanel('saruku')}
                    className="rounded-xl border border-amber-500/35 bg-zinc-900 px-3 py-2 text-xs font-semibold text-amber-300 hover:bg-zinc-800"
                  >
                    Show Saruku Panel
                  </button>
                </>
              )}
            </div>
          </div>

          {lastSummary && (
            <div className="rounded-xl border border-white/10 bg-zinc-900/90 p-3 text-xs">
              <p className="font-bold text-white">{lastSummary.message}</p>
              <p className="mt-1 text-[11px] text-stone-400">
                Opened Panel: <span className="text-amber-300">{lastSummary.panel}</span>
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export default VoiceOrb3D;