/**
 * Music v1 — "learned" tracks: the exact beat grid of a streamed track,
 * measured once and remembered in this browser.
 *
 * A streaming embed (Spotify, SoundCloud) gives us the position but not
 * the audio, so its grid is a Deezer BPM with the first beat guessed at 0.
 * With the user's consent (the tab-audio capture they already know from
 * the dock) the live tracker — essentia, glued by beatPll — hears the
 * real beats during the first listen. The beats of every pass that agrees
 * with the one before are fitted together (positionSync.refineGrid), put
 * on the player's clock, and after LEARN_SPAN_SEC of them
 * the result is stored under the source id ("soundcloud:forss/flickermood").
 * Next time the grid is exact from the first beat, with no capture.
 *
 * localStorage only (one key, capped); nothing is shared or uploaded.
 */
import { localData, LOCAL_KEYS } from '../../infra/localData';
import { intervalForBpm, normalizePhase, phaseFit, refineGrid } from './positionSync';

export interface LearnedTrack {
  bpm: number;
  /** First beat on the player's clock, ms, in [0, 60000/bpm). */
  firstBeatMs: number;
  /** 0..1, the weakest of the agreeing passes. */
  confidence: number;
  /** ms epoch. */
  learnedAt: number;
}

const KEY = LOCAL_KEYS.musicLearned;
export const MAX_LEARNED = 500;
const ID_RE = /^[a-z]+:[^\s]{1,200}$/;
const MIN_BPM = 40;
const MAX_BPM = 220;

export const LEARN_MIN_CONFIDENCE = 0.35;
/** Passes that must agree, and the stretch of music their beats cover. */
const LEARN_AGREEMENT = 2;
export const LEARN_SPAN_SEC = 13;
const LEARN_BPM_TOLERANCE = 1.5;
const LEARN_PHASE_TOLERANCE_MS = 40;
/** The player's clock moved against the wall clock by more: a seek. */
const LEARN_CLOCK_TOLERANCE_MS = 150;
const LEARN_MIN_BEATS = 6;
/** 13 s of beats place the tempo within about half a BPM, and most produced
 *  music sits on a whole number: that number is taken when it explains the
 *  beats as well as the free fit does (phaseFit strength, 1 = perfectly). */
const WHOLE_BPM_LOSS = 0.015;
/** Otherwise the free fit is kept only from beats this tight, or after a
 *  longer listen. Measured on 13 tracks from three places each: over three
 *  minutes 9 of 10 learned grids stay within 65 ms of the track. */
const TIGHT_BEATS_MS = 8;
const LEARN_LONG_SPAN_MS = 17_000;

function valid(e: unknown): e is LearnedTrack {
  if (!e || typeof e !== 'object') return false;
  const t = e as Partial<LearnedTrack>;
  return (
    typeof t.bpm === 'number' && Number.isFinite(t.bpm) && t.bpm >= MIN_BPM && t.bpm <= MAX_BPM &&
    typeof t.firstBeatMs === 'number' && Number.isFinite(t.firstBeatMs) &&
    t.firstBeatMs >= 0 && t.firstBeatMs < intervalForBpm(t.bpm) &&
    typeof t.confidence === 'number' && Number.isFinite(t.confidence) &&
    typeof t.learnedAt === 'number' && Number.isFinite(t.learnedAt)
  );
}

/** The whole cache; malformed entries (localStorage is user-editable) are dropped. */
export function loadLearned(): Record<string, LearnedTrack> {
  try {
    const raw = JSON.parse(localData.get(KEY) ?? '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, LearnedTrack> = {};
    for (const [id, e] of Object.entries(raw as Record<string, unknown>)) {
      if (ID_RE.test(id) && valid(e)) out[id] = e;
    }
    return out;
  } catch {
    return {};
  }
}

export function getLearned(id: string | null | undefined): LearnedTrack | null {
  if (!id) return null;
  return loadLearned()[id] ?? null;
}

/** Store (or replace) a track; the oldest entries go past MAX_LEARNED. */
export function saveLearned(id: string, entry: LearnedTrack): void {
  if (!ID_RE.test(id) || !valid(entry)) return;
  const all = loadLearned();
  all[id] = entry;
  const ids = Object.keys(all);
  if (ids.length > MAX_LEARNED) {
    ids
      .sort((a, b) => all[a].learnedAt - all[b].learnedAt)
      .slice(0, ids.length - MAX_LEARNED)
      .forEach((old) => delete all[old]);
  }
  try {
    localData.set(KEY, JSON.stringify(all));
  } catch {
    /* private mode / quota — the track just is not remembered */
  }
}

export function forgetLearned(id: string): void {
  const all = loadLearned();
  if (!(id in all)) return;
  delete all[id];
  try {
    localData.set(KEY, JSON.stringify(all));
  } catch {
    /* private mode */
  }
}

/** Signed circular distance between two phases on one beat interval. */
function phaseDiff(a: number, b: number, intervalMs: number): number {
  const d = (((a - b) % intervalMs) + intervalMs) % intervalMs;
  return d > intervalMs / 2 ? d - intervalMs : d;
}

export interface LearnObservation {
  bpm: number;
  confidence: number;
  /** The beats this pass heard, wall clock, ms. */
  ticksWallMs: readonly number[];
  /** Player position minus wall clock when the pass came in, ms. */
  trackOffsetMs: number;
}

interface Pass extends LearnObservation {
  intervalMs: number;
  firstBeatMs: number;
}

const beatNear = (atMs: number, firstBeatMs: number, intervalMs: number) =>
  firstBeatMs + Math.round((atMs - firstBeatMs) / intervalMs) * intervalMs;

/** How far the beats sit from the grid, root mean square, ms (those that
 *  belong to it: within 15 % of an interval, as in refineGrid). */
function looseness(timesMs: readonly number[], firstBeatMs: number, intervalMs: number): number {
  let sum = 0;
  let n = 0;
  for (const t of timesMs) {
    const d = t - beatNear(t, firstBeatMs, intervalMs);
    if (Math.abs(d) > 0.15 * intervalMs) continue;
    sum += d * d;
    n++;
  }
  return n ? Math.sqrt(sum / n) : Infinity;
}

/**
 * One learning pass over one track. Feed it each live result; it answers
 * with the learned grid once the passes in a row that agree on tempo and
 * beat cover LEARN_SPAN_SEC, else null. The grid is fitted to all their
 * beats at once: the tracker's own BPM figure is too coarse to compare (two
 * right answers half a BPM apart put the first beat of the track in
 * different places). A disagreeing pass restarts the streak from itself: a
 * tempo change or a bad pass cannot be averaged in.
 */
export class LearnSession {
  private streak: Pass[] = [];
  readonly trackId: string;

  constructor(trackId: string) {
    this.trackId = trackId;
  }

  private ticks(): number[] {
    return this.streak.flatMap((p) => [...p.ticksWallMs]);
  }

  private spanMs(): number {
    const t = this.ticks();
    return t.length ? Math.max(...t) - Math.min(...t) : 0;
  }

  /** 0..1: how much of the music it needs has agreed so far. */
  get progress(): number {
    return Math.min(1, this.spanMs() / (LEARN_SPAN_SEC * 1000));
  }

  add(o: LearnObservation, nowMs: number = Date.now()): LearnedTrack | null {
    if (!(o.bpm >= MIN_BPM && o.bpm <= MAX_BPM) || o.confidence < LEARN_MIN_CONFIDENCE) return null;
    const fit = refineGrid(o.ticksWallMs, intervalForBpm(o.bpm), LEARN_MIN_BEATS);
    if (!fit || fit.inlierRatio < 0.6) return null;
    const pass: Pass = { ...o, intervalMs: fit.intervalMs, firstBeatMs: fit.firstBeatMs };
    const last = this.streak[this.streak.length - 1];
    if (last) {
      const at = beatNear(o.ticksWallMs[o.ticksWallMs.length - 1], pass.firstBeatMs, pass.intervalMs);
      const agrees =
        Math.abs(60000 / last.intervalMs - 60000 / pass.intervalMs) <= LEARN_BPM_TOLERANCE &&
        Math.abs(phaseDiff(at, last.firstBeatMs, last.intervalMs)) <= LEARN_PHASE_TOLERANCE_MS &&
        Math.abs(o.trackOffsetMs - last.trackOffsetMs) <= LEARN_CLOCK_TOLERANCE_MS;
      if (!agrees) this.streak = [];
    }
    this.streak.push(pass);
    if (this.streak.length < LEARN_AGREEMENT || this.progress < 1) return null;

    const all = this.ticks();
    const grid = refineGrid(all, pass.intervalMs);
    if (!grid || grid.inlierRatio < 0.7) return null;
    let bpm = Math.round((60000 / grid.intervalMs) * 100) / 100;
    let first = grid.firstBeatMs;
    let interval = grid.intervalMs;
    const whole = Math.round(bpm);
    const onWhole = phaseFit(all, 60000 / whole);
    if (phaseFit(all, interval).strength - onWhole.strength < WHOLE_BPM_LOSS) {
      bpm = whole;
      interval = 60000 / whole;
      first = onWhole.phaseMs;
    } else if (looseness(all, first, interval) > TIGHT_BEATS_MS && this.spanMs() < LEARN_LONG_SPAN_MS) {
      return null; // keep listening
    }
    // Anchored on a beat in the middle of what was heard: from there the
    // rounding of the tempo has the least way to grow.
    const heard = beatNear((Math.min(...all) + Math.max(...all)) / 2, first, interval);
    const offsets = this.streak.map((p) => p.trackOffsetMs);
    const offset = offsets.reduce((a, b) => a + b, 0) / offsets.length;
    return {
      bpm,
      firstBeatMs: normalizePhase(heard + offset, intervalForBpm(bpm)),
      confidence: Math.min(...this.streak.map((p) => p.confidence)),
      learnedAt: nowMs,
    };
  }
}
