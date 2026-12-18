/**
 * Music v1 — "learned" tracks: the exact beat grid of a streamed track,
 * measured once and remembered in this browser.
 *
 * A streaming embed (Spotify, SoundCloud) gives us the position but not
 * the audio, so its grid is a Deezer BPM with the first beat guessed at 0.
 * With the user's consent (the tab-audio capture they already know from
 * the dock) the live tracker — essentia, glued by beatPll — hears the
 * real beats during the first listen. Each confident beat is mapped from
 * the wall clock onto the player's clock (positionSync
 * .trackPhaseFromWallBeat), and once two passes agree on tempo AND phase
 * the result is stored under the source id ("soundcloud:forss/flickermood").
 * Next time the grid is exact from the first beat, with no capture.
 *
 * localStorage only (one key, capped); nothing is shared or uploaded.
 */
import { localData, LOCAL_KEYS } from '../../infra/localData';
import { intervalForBpm } from './positionSync';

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

/** Observations needed before a track counts as learned. */
export const LEARN_AGREEMENT = 2;
export const LEARN_MIN_CONFIDENCE = 0.35;
export const LEARN_BPM_TOLERANCE = 1;
export const LEARN_PHASE_TOLERANCE_MS = 40;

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
  firstBeatMs: number;
  confidence: number;
}

/**
 * One learning pass over one track. Feed it each confident live result
 * (already mapped onto the player's clock); it answers with the learned
 * grid once LEARN_AGREEMENT recent observations agree on tempo (±1 BPM)
 * and phase (±40 ms), else null. A disagreeing observation restarts the
 * streak from itself — a tempo change or a bad pass cannot be averaged in.
 */
export class LearnSession {
  private streak: LearnObservation[] = [];
  readonly trackId: string;

  constructor(trackId: string) {
    this.trackId = trackId;
  }

  get observations(): number {
    return this.streak.length;
  }

  add(o: LearnObservation, nowMs: number = Date.now()): LearnedTrack | null {
    if (!(o.bpm >= MIN_BPM && o.bpm <= MAX_BPM) || o.confidence < LEARN_MIN_CONFIDENCE) return null;
    const last = this.streak[this.streak.length - 1];
    if (last) {
      const iv = intervalForBpm((last.bpm + o.bpm) / 2);
      const agrees =
        Math.abs(last.bpm - o.bpm) <= LEARN_BPM_TOLERANCE &&
        Math.abs(phaseDiff(o.firstBeatMs, last.firstBeatMs, iv)) <= LEARN_PHASE_TOLERANCE_MS;
      if (!agrees) this.streak = [];
    }
    this.streak.push(o);
    if (this.streak.length < LEARN_AGREEMENT) return null;
    const recent = this.streak.slice(-LEARN_AGREEMENT);
    const bpm = Math.round((recent.reduce((s, r) => s + r.bpm, 0) / recent.length) * 10) / 10;
    const iv = intervalForBpm(bpm);
    // Circular mean of the phases on the final interval.
    let sx = 0;
    let sy = 0;
    for (const r of recent) {
      const a = (2 * Math.PI * (((r.firstBeatMs % iv) + iv) % iv)) / iv;
      sx += Math.cos(a);
      sy += Math.sin(a);
    }
    let ang = Math.atan2(sy, sx);
    if (ang < 0) ang += 2 * Math.PI;
    const firstBeatMs = Math.min(iv - 0.001, Math.round(((ang / (2 * Math.PI)) * iv) * 10) / 10);
    return {
      bpm,
      firstBeatMs,
      confidence: Math.min(...recent.map((r) => r.confidence)),
      learnedAt: nowMs,
    };
  }
}
