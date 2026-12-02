/**
 * Dual-Engine Real-Time Polyphonic Piano Detector (Two-Hand Chord & Octave Capable!):
 *
 * 1. Primary ("basic-pitch-ws"): Streams 22050Hz mono Float32 PCM chunks (~125ms) over
 *    WebSocket to our local FastAPI Basic Pitch ONNX model (~13ms inference on Apple Silicon).
 *    True deep-learning polyphonic AMT — accurately recognizes simultaneous left+right hand
 *    chords, octaves (e.g. C3 + C4), and sustained harmonies!
 *
 * 2. Fallback ("harmonic-dsp"): Upgraded 16384-point FFT Dual-Band (Bass + Treble)
 *    Harmonic Matching Pursuit running 100% locally in browser if backend WS is unavailable.
 */

import { API_BASE } from "./siteConfig";

export type PolyphonicEngineMode = "neural-ws" | "local-dsp";

export interface PitchDetectorCallbacks {
  onNotesDetected: (
    activeMidis: number[],
    newlyStruckMidis: number[],
    level: number,
    engine: PolyphonicEngineMode,
    latencyMs?: number,
    strictPianoMidis?: number[]
  ) => void;
  onEngineChanged?: (engine: PolyphonicEngineMode) => void;
  onError?: (message: string) => void;
}

const TARGET_SR = 22050;
const MIN_MIDI = 33; // A1
const MAX_MIDI = 96; // C7

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function downsampleLinear(input: Float32Array, fromSr: number, toSr: number): Float32Array {
  if (Math.abs(fromSr - toSr) < 10) return input;
  const ratio = fromSr / toSr;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[idx] ?? 0;
    const b = input[idx + 1] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export class MicrophonePitchDetector {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private ws: WebSocket | null = null;
  private wsReady = false;
  private rafId: number | null = null;
  private freqData: Float32Array<ArrayBuffer> | null = null;
  private timeData: Float32Array<ArrayBuffer> | null = null;
  private callbacks: PitchDetectorCallbacks;

  public sensitivity = 0.55;
  public preferNeuralWs = true;

  // PCM accumulator for WebSocket (~125ms = 2756 samples at 22050Hz)
  private pcmQueue: number[] = [];
  private wsInFlight = false;
  private latestLevel = 0;

  // Neural onset debounce (prevent duplicate triggers on same chord attack)
  private lastNeuralOnsetMs = new Map<number, number>();
  private prevNeuralActive = new Set<number>();

  // Local DSP state
  private noteFrames = new Map<number, number>();
  private lastEnergy = new Float32Array(128);
  private lastDspTriggerMs = new Map<number, number>();
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private running = false;

  constructor(callbacks: PitchDetectorCallbacks) {
    this.callbacks = callbacks;
  }

  public getMediaStream(): MediaStream | null {
    return this.stream;
  }

  public setSensitivity(val: number): void {
    this.sensitivity = val;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ sensitivity: val }));
    }
  }

  public async start(): Promise<void> {
    if (this.running) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      const source = this.ctx.createMediaStreamSource(this.stream);

      const hp = this.ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 42;

      // High-res 16384 FFT for accurate bass resolution (C2..C7) in fallback DSP + volume meter
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 16384;
      this.analyser.smoothingTimeConstant = 0.35;

      // Low-latency 512-sample PCM capture (~10.6ms at 48kHz) for instant Basic Pitch WebSocket streaming
      this.processor = this.ctx.createScriptProcessor(512, 1, 1);
      const silentGain = this.ctx.createGain();
      silentGain.gain.value = 0;

      source.connect(hp);
      hp.connect(this.analyser);
      hp.connect(this.processor);
      this.processor.connect(silentGain);
      silentGain.connect(this.ctx.destination);

      this.freqData = new Float32Array(new ArrayBuffer(this.analyser.frequencyBinCount * 4));
      this.timeData = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
      this.noteFrames.clear();
      this.lastEnergy.fill(0);
      this.lastDspTriggerMs.clear();
      this.lastNeuralOnsetMs.clear();
      this.prevNeuralActive.clear();
      this.pcmQueue = [];
      this.running = true;

      this.processor.onaudioprocess = (ev) => {
        if (!this.running || !this.ctx) return;
        const input = ev.inputBuffer.getChannelData(0);

        // Track live input level smoothly
        let sumSq = 0;
        for (let i = 0; i < input.length; i += 4) {
          sumSq += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSq / (input.length / 4));
        this.latestLevel = Math.min(1, rms * 11);

        if (!this.wsReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;

        const resampled = downsampleLinear(input, this.ctx.sampleRate, TARGET_SR);
        for (let i = 0; i < resampled.length; i++) {
          this.pcmQueue.push(resampled[i]);
        }
        // Keep queue bounded if tab was backgrounded
        if (this.pcmQueue.length > 11025) {
          this.pcmQueue = this.pcmQueue.slice(-2205);
        }

        // Stream ~26ms chunks (~580 samples at 22050Hz) with zero-backlog backpressure!
        this.flushPcmToWebSocket();
      };

      if (this.preferNeuralWs) {
        this.connectNeuralWebSocket();
      } else {
        this.callbacks.onEngineChanged?.("local-dsp");
      }

      this.loop();
    } catch (err) {
      const msg =
        err instanceof Error
          ? `無法存取麥克風：${err.message}`
          : "無法存取麥克風，請確認瀏覽器已允許麥克風權限。";
      this.callbacks.onError?.(msg);
      throw err;
    }
  }

  private flushPcmToWebSocket(): void {
    if (!this.wsReady || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (this.wsInFlight || this.pcmQueue.length < 580) return;
    const payload = new Float32Array(this.pcmQueue);
    this.pcmQueue = [];
    this.wsInFlight = true;
    try {
      this.ws.send(payload.buffer);
    } catch {
      this.wsInFlight = false;
    }
  }

  private connectNeuralWebSocket(): void {
    if (!API_BASE) return;
    const wsUrl = API_BASE.replace(/^http/, "ws") + "/ws/polyphonic";

    try {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (!this.running) {
          ws.close();
          return;
        }
        this.wsReady = true;
        this.wsInFlight = false;
        this.reconnectAttempts = 0;
        if (this.reconnectTimer !== null) {
          window.clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        ws.send(JSON.stringify({ sensitivity: this.sensitivity }));
        this.callbacks.onEngineChanged?.("neural-ws");
      };

      ws.onmessage = (ev) => {
        this.wsInFlight = false;
        if (!this.running) return;
        try {
          const data = JSON.parse(ev.data as string) as {
            active_midis?: number[];
            onset_midis?: number[];
            strict_piano_midis?: number[];
            latency_ms?: number;
          };
          const active = data.active_midis ?? [];
          // STRICT rising-edge onsets ONLY from the server's onset tracker!
          const newlyStruck = data.onset_midis ?? [];
          // High-confidence piano-only strikes eligible to be reported as wrong notes
          const strictPiano = data.strict_piano_midis ?? [];

          this.callbacks.onNotesDetected(
            active,
            newlyStruck,
            this.latestLevel,
            "neural-ws",
            data.latency_ms,
            strictPiano
          );

          // Immediately pipeline the next accumulated PCM chunk if ready (~30Hz+ update rate!)
          this.flushPcmToWebSocket();
        } catch {
          // ignore malformed frames
        }
      };

      ws.onerror = () => {
        this.wsReady = false;
        this.wsInFlight = false;
        this.callbacks.onEngineChanged?.("local-dsp");
      };

      ws.onclose = () => {
        this.wsReady = false;
        this.wsInFlight = false;
        if (this.running) {
          this.callbacks.onEngineChanged?.("local-dsp");
          if (this.preferNeuralWs && this.reconnectAttempts < 5 && this.reconnectTimer === null) {
            this.reconnectAttempts += 1;
            this.reconnectTimer = window.setTimeout(() => {
              this.reconnectTimer = null;
              if (this.running && this.preferNeuralWs && !this.wsReady) {
                this.connectNeuralWebSocket();
              }
            }, 3500);
          }
        }
      };
    } catch {
      this.wsReady = false;
      this.callbacks.onEngineChanged?.("local-dsp");
    }
  }

  public stop(): void {
    this.running = false;
    this.wsReady = false;
    this.wsInFlight = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.reconnectAttempts = 0;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    if (this.processor) {
      this.processor.disconnect();
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.noteFrames.clear();
    this.callbacks.onNotesDetected([], [], 0, "local-dsp");
  }

  private loop = (): void => {
    if (!this.running || !this.analyser || !this.ctx || !this.freqData || !this.timeData) return;

    // When Neural Basic Pitch WebSocket is active, it drives onNotesDetected directly!
    if (this.wsReady) {
      this.rafId = requestAnimationFrame(this.loop);
      return;
    }

    // Fallback: Upgraded Dual-Band (Bass + Treble) 16384-FFT Harmonic Matching Pursuit
    this.analyser.getFloatFrequencyData(this.freqData);
    this.analyser.getFloatTimeDomainData(this.timeData);

    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i += 8) {
      const v = this.timeData[i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / (this.timeData.length / 8));
    const level = Math.min(1, rms * 11);

    const dbThreshold = -38 - this.sensitivity * 30;
    const minRms = 0.0035 + (1 - this.sensitivity) * 0.016;

    if (rms < minRms) {
      this.noteFrames.clear();
      for (let m = MIN_MIDI; m <= MAX_MIDI; m++) this.lastEnergy[m] *= 0.65;
      this.callbacks.onNotesDetected([], [], level, "local-dsp");
      this.rafId = requestAnimationFrame(this.loop);
      return;
    }

    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const rawEnergy = new Float32Array(128);

    // Compute harmonic comb score across h=1..3 (accounting for subtle piano inharmonicity)
    for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi++) {
      const f0 = midiToHz(midi);
      let score = 0;
      const weights = [1.0, 0.55, 0.25];
      let hasFund = false;

      for (let h = 1; h <= 3; h++) {
        const fh = f0 * h * Math.sqrt(1 + 0.00018 * h * h);
        const bw = fh * 0.022;
        const bStart = Math.max(1, Math.floor((fh - bw) / binHz));
        const bEnd = Math.min(this.freqData.length - 2, Math.ceil((fh + bw) / binHz));
        let bestDb = -140;
        for (let b = bStart; b <= bEnd; b++) {
          if (this.freqData[b] > bestDb) bestDb = this.freqData[b];
        }
        if (bestDb > dbThreshold) {
          if (h === 1) hasFund = true;
          score += Math.pow(10, (bestDb - dbThreshold) / 20) * weights[h - 1];
        }
      }
      // For very low bass notes (A1..E3), strong 2nd+3rd harmonics can carry pitch even with weaker fundamental
      if (hasFund || (midi <= 52 && score > 1.8)) {
        rawEnergy[midi] = score;
      }
    }

    // Gentle iterative template peeling (preserves genuine octaves like C3+C4!)
    const adjusted = new Float32Array(rawEnergy);
    for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi++) {
      const e = adjusted[midi];
      if (e > 0.6) {
        // Subtract only moderate overtone contribution so real upper octave notes survive
        if (midi + 12 <= MAX_MIDI) adjusted[midi + 12] = Math.max(0, adjusted[midi + 12] - e * 0.36);
        if (midi + 19 <= MAX_MIDI) adjusted[midi + 19] = Math.max(0, adjusted[midi + 19] - e * 0.28);
      }
    }

    // Separate Bass (33..59, Left Hand) & Treble (60..96, Right Hand) peak selection so neither hand masks the other!
    const pickBand = (lo: number, hi: number, maxNotes: number): number[] => {
      let bandMax = 0;
      for (let m = lo; m <= hi; m++) {
        if (adjusted[m] > bandMax) bandMax = adjusted[m];
      }
      if (bandMax < 0.7) return [];
      const peaks: Array<{ midi: number; e: number }> = [];
      for (let m = lo; m <= hi; m++) {
        const e = adjusted[m];
        if (e >= bandMax * 0.38 && e >= adjusted[m - 1] && e >= adjusted[m + 1]) {
          peaks.push({ midi: m, e });
        }
      }
      peaks.sort((a, b) => b.e - a.e);
      return peaks.slice(0, maxNotes).map((p) => p.midi);
    };

    const frameDetected = new Set<number>([...pickBand(MIN_MIDI, 59, 3), ...pickBand(60, MAX_MIDI, 4)]);
    const nowMs = performance.now();
    const activeMidis: number[] = [];
    const newlyStruckMidis: number[] = [];

    for (let midi = MIN_MIDI; midi <= MAX_MIDI; midi++) {
      if (frameDetected.has(midi)) {
        const count = (this.noteFrames.get(midi) ?? 0) + 1;
        this.noteFrames.set(midi, count);
        if (count >= 2) {
          activeMidis.push(midi);
          const prevE = this.lastEnergy[midi];
          const curE = adjusted[midi];
          const lastTrig = this.lastDspTriggerMs.get(midi) ?? 0;

          if ((count === 2 && nowMs - lastTrig > 150) || (count > 6 && curE > prevE * 1.8 && nowMs - lastTrig > 210)) {
            newlyStruckMidis.push(midi);
            this.lastDspTriggerMs.set(midi, nowMs);
          }
        }
        this.lastEnergy[midi] = this.lastEnergy[midi] * 0.65 + adjusted[midi] * 0.35;
      } else {
        this.noteFrames.delete(midi);
        this.lastEnergy[midi] *= 0.5;
      }
    }

    // Pass newlyStruckMidis as strictPianoMidis in local-dsp fallback so offline wrong-note coaching still works!
    this.callbacks.onNotesDetected(activeMidis, newlyStruckMidis, level, "local-dsp", undefined, newlyStruckMidis);
    this.rafId = requestAnimationFrame(this.loop);
  };
}
