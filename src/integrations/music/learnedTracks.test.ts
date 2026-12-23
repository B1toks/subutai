import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LOCAL_KEYS, setLocalDataBackend } from '../../infra/localData';
import { memoryStorage } from '../../infra/fakes/memoryStorage';
import {
  LearnSession,
  MAX_LEARNED,
  forgetLearned,
  getLearned,
  loadLearned,
  saveLearned,
  type LearnedTrack,
  type LearnObservation,
} from './learnedTracks';

const entry = (over: Partial<LearnedTrack> = {}): LearnedTrack => ({
  bpm: 124,
  firstBeatMs: 230,
  confidence: 0.6,
  learnedAt: 1_700_000_000_000,
  ...over,
});

describe('learned-track cache', () => {
  let store: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    store = memoryStorage();
    setLocalDataBackend(store);
  });
  afterEach(() => setLocalDataBackend(null));

  it('stores per source + track id and reads it back', () => {
    saveLearned('soundcloud:forss/flickermood', entry());
    saveLearned('spotify:track:4uLU6hMCjMI75M1A2tKUQC', entry({ bpm: 98.5, firstBeatMs: 10 }));
    expect(getLearned('soundcloud:forss/flickermood')).toEqual(entry());
    expect(getLearned('spotify:track:4uLU6hMCjMI75M1A2tKUQC')?.bpm).toBe(98.5);
    expect(getLearned('soundcloud:forss/other')).toBeNull();
    expect(getLearned(null)).toBeNull();
    expect(Object.keys(JSON.parse(store.dump()[LOCAL_KEYS.musicLearned]))).toHaveLength(2);
  });

  it('forgets one track', () => {
    saveLearned('soundcloud:a/b', entry());
    forgetLearned('soundcloud:a/b');
    expect(getLearned('soundcloud:a/b')).toBeNull();
  });

  it('drops malformed entries and refuses bad input', () => {
    store.setItem(
      LOCAL_KEYS.musicLearned,
      JSON.stringify({
        'soundcloud:ok/track': entry(),
        'soundcloud:bad/bpm': entry({ bpm: 999 }),
        'soundcloud:bad/phase': entry({ firstBeatMs: 600 }), // > one interval at 124 BPM
        'no-kind': entry(),
        'soundcloud:junk': 'x',
      }),
    );
    expect(Object.keys(loadLearned())).toEqual(['soundcloud:ok/track']);
    saveLearned('not an id', entry());
    saveLearned('soundcloud:x/y', entry({ bpm: Number.NaN }));
    expect(Object.keys(loadLearned())).toEqual(['soundcloud:ok/track']);
    store.setItem(LOCAL_KEYS.musicLearned, '{not json');
    expect(loadLearned()).toEqual({});
  });

  it('keeps the newest MAX_LEARNED tracks', () => {
    const many: Record<string, LearnedTrack> = {};
    for (let i = 0; i < MAX_LEARNED; i++) many[`soundcloud:u/t${i}`] = entry({ learnedAt: 1000 + i });
    store.setItem(LOCAL_KEYS.musicLearned, JSON.stringify(many));
    saveLearned('soundcloud:u/new', entry({ learnedAt: 999_999 }));
    const all = loadLearned();
    expect(Object.keys(all)).toHaveLength(MAX_LEARNED);
    expect(all['soundcloud:u/t0']).toBeUndefined();
    expect(all['soundcloud:u/new']).toBeDefined();
  });
});

describe('LearnSession', () => {
  /** A pass that heard [fromSec, toSec] of a track whose beats sit at
   *  first + k·60000/bpm; the wall clock is `wall` ms ahead of the player. */
  const wall = 5_000_000;
  const pass = (
    bpm: number,
    first: number,
    fromSec: number,
    toSec: number,
    over: Partial<LearnObservation> & { jitter?: number } = {},
  ): LearnObservation => {
    const iv = 60000 / bpm;
    const ticksWallMs: number[] = [];
    let s = 11 + fromSec;
    for (let t = first; t < toSec * 1000; t += iv) {
      s = (s * 16807) % 2147483647;
      if (t >= fromSec * 1000) ticksWallMs.push(wall + t + ((s / 2147483647) * 2 - 1) * (over.jitter ?? 0));
    }
    const { jitter: _jitter, ...rest } = over;
    return { bpm, confidence: 0.6, ticksWallMs, trackOffsetMs: -wall, ...rest };
  };

  it('learns once passes that agree cover enough music', () => {
    const s = new LearnSession('soundcloud:a/b');
    expect(s.add(pass(124, 230, 60, 66))).toBeNull();
    expect(s.progress).toBeGreaterThan(0.3);
    expect(s.add(pass(124, 230, 60, 69))).toBeNull(); // agrees, but 9 s only
    const out = s.add(pass(124, 230, 61, 75, { confidence: 0.5 }), 2);
    expect(out).toMatchObject({ bpm: 124, confidence: 0.5, learnedAt: 2 });
    expect(out!.firstBeatMs).toBeCloseTo(230, 3);
  });

  it('is not misled by a coarse BPM figure far into the track', () => {
    // Two right answers half a BPM apart, 3 minutes in: compared by the
    // first beat each implies they would be hundreds of ms apart.
    const s = new LearnSession('soundcloud:a/b');
    s.add(pass(140, 90, 180, 189, { bpm: 139.6, jitter: 8 }));
    const out = s.add(pass(140, 90, 182, 196, { bpm: 140.2, jitter: 8 }));
    expect(out?.bpm).toBe(140);
    expect(Math.abs(out!.firstBeatMs - 90)).toBeLessThan(10);
  });

  it('keeps a tempo that is not a whole number', () => {
    const s = new LearnSession('soundcloud:a/b');
    s.add(pass(98.5, 40, 10, 19));
    expect(s.add(pass(98.5, 40, 12, 26))?.bpm).toBe(98.5);
  });

  it('restarts on another beat, another tempo or a seek; ignores weak passes', () => {
    const s = new LearnSession('soundcloud:a/b');
    expect(s.add(pass(124, 100, 60, 75, { confidence: 0.2 }))).toBeNull();
    expect(s.progress).toBe(0);
    s.add(pass(124, 100, 60, 75));
    expect(s.add(pass(124, 300, 60, 75))).toBeNull(); // the beat is elsewhere
    expect(s.add(pass(131, 300, 60, 75))).toBeNull(); // another tempo
    expect(s.add(pass(131, 300, 60, 75, { trackOffsetMs: -wall + 20_000 }))).toBeNull(); // a seek
    expect(s.add(pass(131, 300, 62, 77, { trackOffsetMs: -wall + 20_000 }))?.bpm).toBe(131);
  });
});
