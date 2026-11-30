import { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Volume2, Headphones, ShieldCheck, UserPlus, Sparkles } from 'lucide-react';
import { executeVoiceCommand, type VoiceActionResult } from '../engine/liveVoiceEngine';
import { db } from '../db/database';

interface VoiceProfile {
  id: string;
  name: string;
  role: 'Owner' | 'Cousin / Staff';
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

const DEFAULT_PROFILES: VoiceProfile[] = [
  {
    id: 'owner-default',
    name: 'Shopkeeper (Owner)',
    role: 'Owner',
    pitchHz: 148,
    enrolledAt: 'Primary Shopkeeper',
  },
];

function extractResultInfo(res: VoiceActionResult): {
  message: string;
  panel: 'khata' | 'saruku' | 'inventory' | 'other';
} {
  const anyRes = res as unknown as Record<string, unknown>;
  const msg =
    typeof anyRes.message === 'string' && anyRes.message.trim()
      ? anyRes.message
      : typeof anyRes.summary === 'string' && anyRes.summary.trim()
        ? anyRes.summary
        : typeof anyRes.reply === 'string' && anyRes.reply.trim()
          ? anyRes.reply
          : 'Voice command processed.';

  const rawTarget = String(anyRes.target ?? anyRes.panel ?? anyRes.section ?? '').toLowerCase();
  if (rawTarget.includes('khata')) return { message: msg, panel: 'khata' };
  if (rawTarget.includes('saruku') || rawTarget.includes('restock')) {
    return { message: msg, panel: 'saruku' };
  }
  if (rawTarget.includes('inventory') || rawTarget.includes('shelf')) {
    return { message: msg, panel: 'inventory' };
  }
  return { message: msg, panel: 'other' };
}

export function VoiceOrb3D({
  audioMode,
  onCommandSubmit,
  onNavigatePanel,
}: VoiceOrb3DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const recognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const activeProfileRef = useRef<VoiceProfile | null>(null);

  const [language, setLanguage] = useState<'en-IN' | 'hi-IN' | 'te-IN'>('en-IN');
  const [isListening, setIsListening] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [statusMsg, setStatusMsg] = useState(
    'Step 1: Enroll or select Shopkeeper voice, then tap the Orb and speak.'
  );
  const [actionType, setActionType] = useState<'idle' | 'added' | 'deleted' | 'blocked'>('idle');
  const [blinkNonce, setBlinkNonce] = useState(0);
  const [redBlinkOn, setRedBlinkOn] = useState(false);
  const [lastResult, setLastResult] = useState<VoiceActionResult | null>(null);
  const [rushFilter, setRushFilter] = useState(true);

  const [profiles, setProfiles] = useState<VoiceProfile[]>(() => {
    try {
      const saved = localStorage.getItem('kirana_shopkeeper_voices_v1');
      if (saved) {
        const parsed = JSON.parse(saved) as VoiceProfile[];
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return DEFAULT_PROFILES;
  });

  const [activeProfileId, setActiveProfileId] = useState<string>(() => {
    return localStorage.getItem('kirana_active_voice_id_v1') || DEFAULT_PROFILES[0].id;
  });

  const [newSpeakerName, setNewSpeakerName] = useState('');
  const [isEnrolling, setIsEnrolling] = useState(false);

  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ??
    (profiles.length > 0 ? profiles[0] : null);

  function triggerRedAlert(msg: string, type: 'blocked' | 'deleted' = 'blocked') {
    setActionType(type);
    setStatusMsg(msg);
    setRedBlinkOn(true);
    setBlinkNonce((n) => n + 1);
  }

  useEffect(() => {
    activeProfileRef.current = activeProfile;
    if (activeProfile) {
      localStorage.setItem('kirana_active_voice_id_v1', activeProfile.id);
    }
  }, [activeProfile]);

  useEffect(() => {
    try {
      localStorage.setItem('kirana_shopkeeper_voices_v1', JSON.stringify(profiles));
    } catch {
      // ignore storage errors
    }
  }, [profiles]);

  useEffect(() => {
    if (actionType !== 'blocked' && actionType !== 'deleted') {
      setRedBlinkOn(false);
      return;
    }

    setRedBlinkOn(true);
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
      setRedBlinkOn((prev) => !prev);
      if (ticks >= 14) {
        clearInterval(interval);
        setRedBlinkOn(false);
      }
    }, 220);

    return () => clearInterval(interval);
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

  async function processShopkeeperSpeech(spokenText: string) {
    const clean = spokenText.trim();
    if (!clean) return;

    const speaker = activeProfileRef.current;
    if (!speaker) {
      const msg = 'Shopkeeper voice not added yet. Please add/enroll Shopkeeper voice first.';
      triggerRedAlert(msg, 'blocked');
      speakFeedback(msg);
      onCommandSubmit?.(msg);
      return;
    }

    if (
      rushFilter &&
      !speaker.name.toLowerCase().includes('shopkeeper') &&
      !speaker.name.toLowerCase().includes('owner')
    ) {
      const msg = `Blocked in Shop Rush Mode: "${speaker.name}" is not the Shopkeeper.`;
      triggerRedAlert(msg, 'blocked');
      onCommandSubmit?.(msg);
      return;
    }

    const result = await executeVoiceCommand(clean, speaker.name);
    setLastResult(result);
    const info = extractResultInfo(result);

    const lower = clean.toLowerCase();
    const isDeleteOrRemove =
      lower.includes('remove') ||
      lower.includes('delete') ||
      lower.includes('deduct') ||
      lower.includes('tagginchu') ||
      lower.includes('kam karo');

    const formattedMsg = isDeleteOrRemove
      ? `DELETED / REMOVED — ${info.message} (Voice: ${speaker.name})`
      : `ADDED — ${info.message} (Voice: ${speaker.name})`;

    if (isDeleteOrRemove) {
      triggerRedAlert(formattedMsg, 'deleted');
    } else {
      setActionType('added');
      setStatusMsg(formattedMsg);
    }

    speakFeedback(info.message);
    onCommandSubmit?.(formattedMsg);

    if (info.panel === 'khata' || lower.includes('khata')) {
      setTimeout(() => onNavigatePanel?.('khata'), 700);
    } else if (info.panel === 'saruku' || lower.includes('saruku') || lower.includes('ayipoyindi')) {
      setTimeout(() => onNavigatePanel?.('saruku'), 700);
    }
  }

  function startMicListening() {
    if (!activeProfile) {
      triggerRedAlert('Add/enroll Shopkeeper voice first before starting the microphone.', 'blocked');
      return;
    }

    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      triggerRedAlert(
        'Browser microphone speech API not supported here. Type your command below and click Run.',
        'blocked'
      );
      return;
    }

    if (recognitionRef.current && isListening) {
      recognitionRef.current.stop();
      setIsListening(false);
      return;
    }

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
      setStatusMsg(`Listening to ${activeProfile.name}... Speak now.`);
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
      triggerRedAlert(
        `Mic error (${event.error}). Allow mic permission or type command and click Run.`,
        'blocked'
      );
    };

    recognition.onend = () => {
      setIsListening(false);
      const phraseToRun = finalSpoken.trim() || transcript.trim();
      if (phraseToRun) {
        void processShopkeeperSpeech(phraseToRun);
      } else {
        setStatusMsg('No voice detected. Tap the Orb and speak clearly.');
      }
    };

    recognition.start();
  }

  async function handleEnrollShopkeeperVoice() {
    const name = newSpeakerName.trim() || 'Shopkeeper (Owner)';
    setIsEnrolling(true);
    setActionType('idle');
    setStatusMsg(`Enrolling ${name}'s voice for 2.5s... Speak "Namaste, idi naa shop".`);

    let detectedPitch = 152;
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

      const timer = setInterval(() => {
        analyser.getByteFrequencyData(data);
        for (let i = 3; i < 60; i++) {
          if (data[i] > maxVal) {
            maxVal = data[i];
            peakBin = i;
          }
        }
      }, 150);

      await new Promise((resolve) => setTimeout(resolve, 2500));
      clearInterval(timer);
      detectedPitch = Math.max(95, Math.min(280, Math.round((peakBin * ctx.sampleRate) / analyser.fftSize)));
      stream.getTracks().forEach((t) => t.stop());
      await ctx.close();
    } catch {
      detectedPitch = 150;
    }

    const profile: VoiceProfile = {
      id: `voice-${Date.now()}`,
      name,
      role:
        name.toLowerCase().includes('shopkeeper') || name.toLowerCase().includes('owner')
          ? 'Owner'
          : 'Cousin / Staff',
      pitchHz: detectedPitch,
      enrolledAt: new Date().toLocaleTimeString(),
    };

    setProfiles((prev) => [profile, ...prev]);
    setActiveProfileId(profile.id);
    setNewSpeakerName('');
    setIsEnrolling(false);

    const count = await db.products.count();
    if (count === 0) {
      setStatusMsg(`Added Shopkeeper Voice "${profile.name}". Tap the Orb to speak commands.`);
    } else {
      const msg = `ADDED Shopkeeper Voice: ${profile.name} (${detectedPitch} Hz). Ready to listen to your voice.`;
      setActionType('added');
      setStatusMsg(msg);
      speakFeedback(msg);
      onCommandSubmit?.(msg);
    }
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
      const isRedState = actionType === 'blocked' || actionType === 'deleted';
      const blinkWave = isRedState ? 0.5 + 0.5 * Math.sin(performance.now() * 0.024) : 1;
      const pulse = isListening
        ? 1 + Math.sin(angle * 4) * 0.08
        : isRedState
          ? 1 + blinkWave * 0.08
          : 1;

      const color =
        actionType === 'added'
          ? '52, 211, 153'
          : isRedState
            ? '239, 68, 68'
            : isListening
              ? '251, 191, 36'
              : '245, 158, 11';

      const glowAlpha = isRedState ? 0.12 + blinkWave * 0.65 : 0.55;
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
        const dotAlpha = isRedState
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

  const showRedBlink = (actionType === 'blocked' || actionType === 'deleted') && redBlinkOn;
  const lastInfo = lastResult ? extractResultInfo(lastResult) : null;

  return (
    <div className="space-y-5">
      <div
        className={`rounded-xl border px-4 py-3 text-xs font-semibold transition-all duration-150 ${
          actionType === 'added'
            ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
            : actionType === 'blocked' || actionType === 'deleted'
              ? showRedBlink
                ? 'border-red-500 bg-red-600/40 text-red-100 shadow-lg shadow-red-600/35'
                : 'border-red-500/30 bg-red-950/30 text-red-300'
              : 'border-amber-500/30 bg-zinc-900/80 text-amber-200'
        }`}
      >
        {statusMsg}
      </div>

      <section className="rounded-2xl border border-amber-500/30 bg-zinc-950/80 p-4 backdrop-blur-xl">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-amber-400" />
            <h3 className="text-sm font-bold text-white">
              1. Shopkeeper Voice Profile (Add First)
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setRushFilter((prev) => !prev)}
            className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${
              rushFilter
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                : 'border-zinc-700 bg-zinc-900 text-stone-400'
            }`}
          >
            {rushFilter ? 'Shopkeeper-Only Mode: ON' : 'All Added Voices: ON'}
          </button>
        </div>

        <div className="mb-3 flex flex-wrap gap-2">
          {profiles.map((p) => {
            const selected = activeProfile?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setActiveProfileId(p.id);
                  setActionType('added');
                  setStatusMsg(`ADDED / ACTIVE Voice: ${p.name} (${p.pitchHz} Hz). Ready to listen.`);
                }}
                className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                  selected
                    ? 'border-amber-400 bg-amber-500/20 text-white'
                    : 'border-zinc-800 bg-zinc-900/70 text-stone-300 hover:border-amber-500/40'
                }`}
              >
                <p className="font-bold">{p.name}</p>
                <p className="text-[10px] text-amber-300/90">
                  {p.role} · {p.pitchHz} Hz {selected ? '· Active' : ''}
                </p>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap gap-2">
          <input
            type="text"
            value={newSpeakerName}
            onChange={(e) => setNewSpeakerName(e.target.value)}
            placeholder="Shopkeeper name (e.g. Raju Shopkeeper)"
            className="min-w-[220px] flex-1 rounded-xl border border-amber-500/25 bg-zinc-900 px-3 py-2 text-xs text-white placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="button"
            disabled={isEnrolling}
            onClick={handleEnrollShopkeeperVoice}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-400 to-orange-500 px-4 py-2 text-xs font-bold text-zinc-950 hover:opacity-95 disabled:opacity-50"
          >
            <UserPlus className="h-4 w-4" />
            <span>{isEnrolling ? 'Recording Voice (2.5s)...' : 'Add Shopkeeper Voice'}</span>
          </button>
        </div>
      </section>

      <section className="grid grid-cols-1 gap-5 rounded-2xl border border-amber-500/25 bg-zinc-950/80 p-5 backdrop-blur-xl lg:grid-cols-2">
        <div
          className={`flex flex-col items-center justify-center rounded-2xl border p-5 text-center transition-all duration-150 ${
            showRedBlink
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
            onClick={startMicListening}
            className="group relative flex flex-col items-center justify-center focus:outline-none"
            title="Tap to speak with your microphone"
          >
            <canvas ref={canvasRef} width={220} height={220} className="h-48 w-48" />
            <span
              className={`mt-1 flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-bold transition ${
                showRedBlink
                  ? 'border-red-400 bg-red-600/45 text-red-100'
                  : isListening
                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-300'
                    : 'border-amber-400/60 bg-amber-500/15 text-amber-300 group-hover:bg-amber-500/25'
              }`}
            >
              {isListening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              <span>{isListening ? 'Listening... Tap to Stop' : 'Tap Orb & Speak'}</span>
            </span>
          </button>
        </div>

        <div className="flex flex-col justify-between space-y-4">
          <div>
            <div className="mb-2 flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-amber-400" />
              <h3 className="text-sm font-bold text-white">2. Spoken / Command Input</h3>
            </div>

            <textarea
              rows={3}
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              placeholder='Speak into mic or type e.g. "Add 200 to Sharma ji khata", "Remove 100 from Sharma ji khata", or "Sugar ayipoyindi"'
              className="w-full rounded-xl border border-amber-500/25 bg-zinc-900 p-3 text-xs text-white placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
            />

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void processShopkeeperSpeech(transcript)}
                className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-bold text-zinc-950 hover:bg-amber-300"
              >
                Run Command
              </button>

              <button
                type="button"
                onClick={() =>
                  triggerRedAlert(
                    `RED ALERT BLINK #${blinkNonce + 1} — Warning / Delete blink triggered on VoiceOrb3D.`,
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

          {lastInfo && (
            <div className="rounded-xl border border-white/10 bg-zinc-900/90 p-3 text-xs">
              <p className="font-bold text-white">{lastInfo.message}</p>
              <p className="mt-1 text-[11px] text-stone-400">
                Target Panel: <span className="text-amber-300">{lastInfo.panel}</span>
              </p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export default VoiceOrb3D;