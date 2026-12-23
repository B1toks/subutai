// Sprint M.3 — microphone-driven equalizer. Opens the system mic via
// getUserMedia, runs an FFT, and downsamples the bins into N bars.
//
// M.4 upgrades:
//   • GainNode boost (default 3×) — laptop mics are notoriously quiet.
//   • Auto-gain: tracks a rolling peak history and nudges the gain so
//     the visualizer sits at ~70% of full-scale on average. Capped at
//     [1, 8] so we never clip the analyser or amplify pure noise into
//     a static-fed shimmer.
//   • Logarithmic frequency mapping — bass gets more bars than treble,
//     matching how music actually distributes energy.
//   • Power curve (γ=0.7) — lifts mid-amplitude bars without crushing
//     the silent floor, so quiet music still produces visible motion.
//
// Critically: the analyser is NOT connected to ctx.destination, so the
// captured audio never plays back through the speakers (no feedback).

export type BandsListener = (bands: number[]) => void;

const BAND_COUNT = 60;
const FFT_SIZE = 256;             // 128 frequency bins post-FFT
const SMOOTHING = 0.6;            // M.14 — was 0.82; lower = snappier, less lag
                                  // (the perimeter EQ does its own spatial+
                                  // temporal smoothing, so heavy analyser
                                  // smoothing here just added latency)
const UPDATE_INTERVAL_MS = 33;    // ~30fps emit cap

// Auto-gain calibration knobs.
/** Below this a block is silence (a tab before playback), not a quiet part. */
const QUIET_PEAK = 0.002;
const QUIET_RESET_SEC = 1.5;
const INITIAL_GAIN = 3.0;
const MIN_GAIN = 1.0;
const MAX_GAIN = 8.0;
const PEAK_HISTORY_SIZE = 60;
const PEAK_HISTORY_MIN_FOR_ADJUST = 30;
const TARGET_PEAK_LOW = 80;       // below this, boost
const TARGET_PEAK_HIGH = 200;     // above this, attenuate
const GAIN_STEP_UP = 1.05;
const GAIN_STEP_DOWN = 0.95;
const POWER_CURVE_GAMMA = 0.7;

export type AudioSource = 'mic' | 'display' | 'file';

export type MicStartResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'denied' | 'no-device' | 'insecure' | 'no-audio-track' | 'unsupported' | 'unknown';
      message?: string;
    };

export class MicEqualizer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private gain: GainNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private elementSource: MediaElementAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private bands: number[] = new Array(BAND_COUNT).fill(0);
  private listeners = new Set<BandsListener>();
  private lastEmitAt = 0;
  private peakHistory: number[] = [];
  private autoGainEnabled = true;
  // SP — run-state listeners so UI (perimeter ring mount) can follow
  // start/stop without polling.
  private stateListeners = new Set<(running: boolean) => void>();
  // SP-8 — which capture is active (mic vs tab/system audio).
  private activeSource: AudioSource | null = null;
  // M.23 — raw-PCM ring buffer of the live capture, feeding the essentia
  // beat tracker. FFT bands are enough for the visuals, but real beat
  // tracking needs the actual samples.
  private tap: ScriptProcessorNode | null = null;
  private tapMute: GainNode | null = null;
  private ring: Float32Array | null = null;
  private ringPos = 0;
  private ringFilled = 0;
  private ringRate = 0;
  private ringEndWallMs = 0;
  /** Samples written since the tap opened, and the wall time of sample 0.
   *  The callback runs late by a varying few ms; the earliest it ever ran
   *  is the true clock, so windows cut at different moments line up. */
  private ringTotal = 0;
  private ringZeroWallMs = Infinity;
  /** Samples since sound began: silence before a track is not music heard. */
  private soundSamples = 0;
  private quietSamples = 0;

  isRunning(): boolean {
    return this.ctx !== null;
  }

  getSource(): AudioSource | null {
    return this.activeSource;
  }

  onState(cb: (running: boolean) => void): () => void {
    this.stateListeners.add(cb);
    cb(this.isRunning());
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  private emitState(running: boolean) {
    this.stateListeners.forEach((cb) => {
      try {
        cb(running);
      } catch {
        // listener errors must not break the equalizer
      }
    });
  }

  async start(): Promise<MicStartResult> {
    if (this.ctx) return { ok: true };

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      return { ok: false, reason: 'insecure' };
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      return { ok: false, reason: 'no-device' };
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (e) {
      const err = e as DOMException;
      const reason =
        err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError'
          ? 'denied'
          : err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError'
            ? 'no-device'
            : 'unknown';
      return { ok: false, reason, message: err.message };
    }

    this.wireStream(this.stream, 'mic');
    return { ok: true };
  }

  /**
   * SP-8 — capture TAB / SYSTEM audio via getDisplayMedia instead of the
   * mic. This taps the actual digital audio (the Spotify embed, a
   * YouTube tab, anything playing), so:
   *   • it works on headphones — no speakers needed (internal audio)
   *   • no mic processing / AEC ducking that degraded playback
   *   • no room noise — clean signal for the live BPM detector
   *
   * The browser shows a picker; the user must tick "Share tab/system
   * audio". We request video too (Chrome won't do audio-only display
   * capture) but immediately drop the video track.
   */
  async startDisplay(): Promise<MicStartResult> {
    if (this.ctx) return { ok: true };
    if (typeof window !== 'undefined' && !window.isSecureContext) {
      return { ok: false, reason: 'insecure' };
    }
    const md = navigator.mediaDevices as MediaDevices & {
      getDisplayMedia?: (c: MediaStreamConstraints) => Promise<MediaStream>;
    };
    if (!md.getDisplayMedia) {
      return { ok: false, reason: 'unsupported' };
    }

    let stream: MediaStream;
    try {
      stream = await md.getDisplayMedia({ audio: true, video: true });
    } catch (e) {
      const err = e as DOMException;
      return {
        ok: false,
        reason: err.name === 'NotAllowedError' ? 'denied' : 'unknown',
        message: err.message,
      };
    }

    // Drop the video track — we only want the audio.
    stream.getVideoTracks().forEach((t) => t.stop());
    if (stream.getAudioTracks().length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      return { ok: false, reason: 'no-audio-track' };
    }
    this.stream = stream;
    this.wireStream(stream, 'display');
    return { ok: true };
  }

  /** Shared AudioContext + analyser wiring for any capture stream. */
  private wireStream(stream: MediaStream, source: AudioSource) {
    this.ctx = new AudioContext();
    this.gain = this.ctx.createGain();
    // Display capture is already line-level/loud; the mic needs the boost.
    this.gain.gain.value = source === 'display' ? 1.0 : INITIAL_GAIN;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = FFT_SIZE;
    this.analyser.smoothingTimeConstant = SMOOTHING;

    this.source = this.ctx.createMediaStreamSource(stream);
    this.source.connect(this.gain).connect(this.analyser);
    // Intentionally NOT connected to ctx.destination — no playback,
    // no feedback. The user already hears the audio from its own source.

    // If the user stops the share from the browser's own UI, tear down.
    stream.getAudioTracks().forEach((t) => {
      t.addEventListener('ended', () => this.stop());
    });

    this.activeSource = source;
    this.peakHistory = [];
    this.attachPcmTap(this.source); // M.23 — raw samples for beat tracking
    this.startTicking();
    this.emitState(true);
  }

  /** M.23 — keep the last ~25s of RAW capture samples in a ring buffer.
   *  Tapped PRE-gain so auto-gain can't pump the analysis signal. The
   *  ScriptProcessor must reach ctx.destination to fire, so it routes
   *  through a zero-gain — inaudible, no feedback. */
  private attachPcmTap(node: AudioNode) {
    const ctx = this.ctx;
    if (!ctx) return;
    const RING_SEC = 25;
    this.ringRate = ctx.sampleRate;
    this.ring = new Float32Array(Math.ceil(RING_SEC * ctx.sampleRate));
    this.ringPos = 0;
    this.ringFilled = 0;
    this.ringTotal = 0;
    this.ringZeroWallMs = Infinity;
    this.soundSamples = 0;
    this.quietSamples = 0;
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      const ring = this.ring;
      if (!ring) return;
      let peak = 0;
      for (let i = 0; i < input.length; i++) {
        const v = input[i];
        ring[this.ringPos] = v;
        this.ringPos = (this.ringPos + 1) % ring.length;
        if (v > peak) peak = v;
        else if (-v > peak) peak = -v;
      }
      this.ringFilled = Math.min(ring.length, this.ringFilled + input.length);
      this.ringTotal += input.length;
      const lenMs = (this.ringTotal / this.ringRate) * 1000;
      // The 1 ms let-out follows a clock that really moved (a dropped block).
      this.ringZeroWallMs = Math.min(performance.now() - lenMs, this.ringZeroWallMs + 1);
      this.ringEndWallMs = this.ringZeroWallMs + lenMs;
      this.quietSamples = peak < QUIET_PEAK ? this.quietSamples + input.length : 0;
      if (this.quietSamples > QUIET_RESET_SEC * this.ringRate) this.soundSamples = 0;
      else if (this.soundSamples > 0 || this.quietSamples === 0) this.soundSamples += input.length;
    };
    const mute = ctx.createGain();
    mute.gain.value = 0;
    node.connect(proc);
    proc.connect(mute).connect(ctx.destination);
    this.tap = proc;
    this.tapMute = mute;
  }

  /** Seconds of sound heard without a break (0 in silence, or no capture). */
  soundSeconds(): number {
    return this.ringRate ? Math.min(this.soundSamples, this.ringFilled) / this.ringRate : 0;
  }

  /** M.23 — copy of the most recent `seconds` of raw capture PCM, with
   *  the wall-clock time of its last sample (for phase anchoring). Only
   *  what was heard since sound began; null when there is none. */
  getRecentPcm(
    seconds: number,
  ): { pcm: Float32Array; sampleRate: number; endWallMs: number } | null {
    const ring = this.ring;
    if (!ring || this.ringFilled === 0 || !this.ringRate) return null;
    const want = Math.min(Math.floor(seconds * this.ringRate), this.ringFilled, this.soundSamples);
    if (want <= 0) return null;
    const out = new Float32Array(want);
    let start = this.ringPos - want;
    while (start < 0) start += ring.length;
    for (let i = 0; i < want; i++) {
      out[i] = ring[(start + i) % ring.length];
    }
    return { pcm: out, sampleRate: this.ringRate, endWallMs: this.ringEndWallMs };
  }

  /**
   * SP-9 — analyse a local file played through an <audio> element. The
   * element's own output is muted (it routes through our graph instead)
   * so we split: source → destination (audible, untouched volume) AND
   * source → gain → analyser (visual only, auto-gain safe). Reuses the
   * existing ctx if one is open (e.g. created by an AudioController),
   * otherwise makes its own. Returns the AudioContext so the caller can
   * resume() it after the user gesture.
   */
  startFromElement(el: HTMLMediaElement): { ok: true; ctx: AudioContext } | { ok: false } {
    if (this.ctx) this.stop();
    try {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = 1.0;
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = FFT_SIZE;
      this.analyser.smoothingTimeConstant = SMOOTHING;

      const src = this.ctx.createMediaElementSource(el);
      // Audible path — straight to output, unaffected by auto-gain.
      src.connect(this.ctx.destination);
      // Visual path — boosted/auto-gained into the analyser only.
      src.connect(this.gain).connect(this.analyser);
      this.elementSource = src;

      this.activeSource = 'file';
      this.peakHistory = [];
      this.startTicking();
      this.emitState(true);
      return { ok: true, ctx: this.ctx };
    } catch {
      this.stop();
      return { ok: false };
    }
  }

  setAutoGain(enabled: boolean) {
    this.autoGainEnabled = enabled;
  }

  getGain(): number {
    return this.gain?.gain.value ?? INITIAL_GAIN;
  }

  onUpdate(cb: BandsListener): () => void {
    this.listeners.add(cb);
    cb(this.bands);
    return () => {
      this.listeners.delete(cb);
    };
  }

  stop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    try {
      this.source?.disconnect();
      this.elementSource?.disconnect();
      this.gain?.disconnect();
      this.tap?.disconnect();
      this.tapMute?.disconnect();
    } catch {
      // already disconnected
    }
    if (this.ctx && this.ctx.state !== 'closed') {
      void this.ctx.close();
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx = null;
    this.analyser = null;
    this.gain = null;
    this.source = null;
    this.elementSource = null;
    this.stream = null;
    this.activeSource = null;
    this.peakHistory = [];
    this.tap = null;
    this.tapMute = null;
    this.ring = null;
    this.ringPos = 0;
    this.ringFilled = 0;
    this.ringRate = 0;
    this.bands = new Array(BAND_COUNT).fill(0);
    this.listeners.forEach((cb) => cb(this.bands));
    this.emitState(false);
  }

  private startTicking() {
    const analyser = this.analyser;
    if (!analyser) return;
    const binCount = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(binCount);

    const tick = () => {
      const a = this.analyser;
      const g = this.gain;
      if (!a || !g) return;
      a.getByteFrequencyData(dataArray);

      // Auto-gain: track the per-frame peak across the spectrum, then
      // adjust the gain to land the rolling average near the target
      // band. Bounded so a totally silent room can't ramp up forever.
      let currentPeak = 0;
      for (let i = 0; i < binCount; i++) {
        if (dataArray[i] > currentPeak) currentPeak = dataArray[i];
      }
      this.peakHistory.push(currentPeak);
      if (this.peakHistory.length > PEAK_HISTORY_SIZE) this.peakHistory.shift();

      if (
        this.autoGainEnabled &&
        this.peakHistory.length >= PEAK_HISTORY_MIN_FOR_ADJUST
      ) {
        const avgPeak =
          this.peakHistory.reduce((a2, b2) => a2 + b2, 0) /
          this.peakHistory.length;
        const cur = g.gain.value;
        if (avgPeak < TARGET_PEAK_LOW && cur < MAX_GAIN) {
          g.gain.value = Math.min(MAX_GAIN, cur * GAIN_STEP_UP);
        } else if (avgPeak > TARGET_PEAK_HIGH && cur > MIN_GAIN) {
          g.gain.value = Math.max(MIN_GAIN, cur * GAIN_STEP_DOWN);
        }
      }

      // Logarithmic band mapping. t^2.5 stretches the low end of the
      // bin range across more bars — a 60-band linear mapping wastes
      // half the bars on inaudible >10kHz bins; log mapping puts them
      // where music lives. The averaging window (span) smooths between
      // adjacent bins so neighbouring bars don't pop independently.
      const next = new Array(BAND_COUNT);
      const span = Math.max(1, Math.floor(binCount / BAND_COUNT));
      for (let i = 0; i < BAND_COUNT; i++) {
        const t = i / BAND_COUNT;
        const logIdx = Math.pow(t, 2.5) * binCount;
        const idx = Math.floor(logIdx);
        let sum = 0;
        let n = 0;
        for (let j = 0; j < span && idx + j < binCount; j++) {
          sum += dataArray[idx + j];
          n += 1;
        }
        const value = n > 0 ? sum / n / 255 : 0;
        // Power curve lifts mid-range without clipping.
        next[i] = Math.min(1, Math.pow(value, POWER_CURVE_GAMMA));
      }
      this.bands = next;

      const now = performance.now();
      if (now - this.lastEmitAt >= UPDATE_INTERVAL_MS) {
        this.lastEmitAt = now;
        this.listeners.forEach((cb) => {
          try {
            cb(this.bands);
          } catch {
            // listener errors must not break the loop
          }
        });
      }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }
}

export const micEq = new MicEqualizer();

// Dev seam (same pattern as __liveBpm): lets manual testing stub the PCM
// ring without a real capture stream.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __micEq?: MicEqualizer }).__micEq = micEq;
}
