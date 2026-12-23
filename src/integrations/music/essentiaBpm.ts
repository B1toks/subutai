/**
 * M.22 — essentia.js beat tracking, main-thread side.
 *
 * Wraps the worker: resample/mix the decoded file to 44.1k mono, hand the
 * MIDDLE of the track (up to 60s — representative groove, skips long
 * intros) to RhythmExtractor2013, and turn its beat ticks into the same
 * { bpm, offsetMs, confidence } shape fileBpm produces. The circular mean
 * of the ticks gives a phase that's robust to a few bad ticks.
 *
 * Confidence: multifeature reports 0..5.32 (per Essentia docs ≥3.5 is
 * high) — normalised here to 0..1 so callers compare apples to apples.
 */

import type { FileBpmResult } from './fileBpm';

const TARGET_SR = 44100;
const WINDOW_SEC = 60;
const TIMEOUT_MS = 45_000;

/** A stretch of the track to listen to; the middle minute by default. */
export interface AnalysisWindow {
  startSec: number;
  lenSec: number;
}

async function toMono44k(
  buffer: AudioBuffer,
  at?: AnalysisWindow,
): Promise<{ pcm: Float32Array; startSec: number }> {
  const startSec = at?.startSec ?? Math.max(0, buffer.duration / 2 - WINDOW_SEC / 2);
  const lenSec = Math.min(at?.lenSec ?? WINDOW_SEC, buffer.duration - startSec);
  const offline = new OfflineAudioContext(1, Math.ceil(lenSec * TARGET_SR), TARGET_SR);
  const src = offline.createBufferSource();
  src.buffer = buffer;
  src.connect(offline.destination);
  src.start(0, startSec, lenSec);
  const rendered = await offline.startRendering();
  return { pcm: rendered.getChannelData(0), startSec };
}

/** Circular-mean phase of beat ticks (absolute ms) → offset in [0, period). */
function phaseFromTicks(ticksAbsMs: number[], bpm: number): number {
  const period = 60000 / bpm;
  let sx = 0;
  let sy = 0;
  for (const t of ticksAbsMs) {
    const a = (2 * Math.PI * (t % period)) / period;
    sx += Math.cos(a);
    sy += Math.sin(a);
  }
  let phase = Math.atan2(sy, sx);
  if (phase < 0) phase += 2 * Math.PI;
  return (phase / (2 * Math.PI)) * period;
}

/** The tracker's beat positions too, ms from the buffer start: a caller
 *  that trusts another tempo figure fits its phase to these. */
export interface EssentiaResult extends FileBpmResult {
  ticksMs: number[];
}

interface WorkerReply {
  bpm: number;
  confidence: number;
  ticks: number[];
}

// One worker for every offline analysis, kept for a minute after the last:
// loading the WASM costs most of a second (and a download the first time).
const IDLE_MS = 60_000;
let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let queue: Promise<unknown> = Promise.resolve();

function dropWorker(): void {
  clearTimeout(idle);
  worker?.terminate();
  worker = null;
}

function warmWorker(): Worker {
  clearTimeout(idle);
  idle = setTimeout(dropWorker, IDLE_MS);
  if (!worker) {
    worker = new Worker(new URL('./essentiaBpm.worker.ts', import.meta.url), { type: 'module' });
    worker.postMessage({});
  }
  return worker;
}

/** Load the tracker while the audio is still on its way. */
export function prewarmEssentia(): void {
  warmWorker();
}

/** One request at a time: replies carry no id. */
function ask(pcm: Float32Array): Promise<WorkerReply | null> {
  const run = () =>
    new Promise<WorkerReply | null>((resolve) => {
      const w = warmWorker();
      clearTimeout(idle); // not while it works
      const fail = () => {
        clearTimeout(timer);
        dropWorker();
        resolve(null);
      };
      const timer = setTimeout(fail, TIMEOUT_MS);
      w.onmessage = (e) => {
        clearTimeout(timer);
        idle = setTimeout(dropWorker, IDLE_MS);
        resolve(e.data.ok ? e.data : null);
      };
      w.onerror = fail;
      w.postMessage({ pcm, sampleRate: TARGET_SR });
    });
  const p = queue.then(run);
  queue = p.catch(() => null);
  return p;
}

export async function analyzeWithEssentia(
  buffer: AudioBuffer,
  at?: AnalysisWindow,
): Promise<EssentiaResult | null> {
  const { pcm, startSec } = await toMono44k(buffer, at);
  const result = await ask(pcm);
  if (!result || !(result.bpm > 0)) return null;
  const ticksAbsMs = result.ticks.map((t) => (startSec + t) * 1000);
  return {
    bpm: Math.round(result.bpm * 10) / 10,
    offsetMs: ticksAbsMs.length ? phaseFromTicks(ticksAbsMs, result.bpm) : 0,
    confidence: Math.min(1, result.confidence / 5.32),
    ticksMs: ticksAbsMs,
  };
}

// Dev seam (same pattern as __analyzeAudioBuffer).
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as { __analyzeWithEssentia?: typeof analyzeWithEssentia }).__analyzeWithEssentia =
    analyzeWithEssentia;
}
