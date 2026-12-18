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
  it('learns once two passes agree on tempo and phase', () => {
    const s = new LearnSession('soundcloud:a/b');
    expect(s.add({ bpm: 124.1, firstBeatMs: 228, confidence: 0.5 }, 1)).toBeNull();
    const out = s.add({ bpm: 123.9, firstBeatMs: 236, confidence: 0.7 }, 2);
    expect(out).toEqual({ bpm: 124, firstBeatMs: 232, confidence: 0.5, learnedAt: 2 });
  });

  it('averages phases across the beat boundary', () => {
    const s = new LearnSession('soundcloud:a/b');
    // 120 BPM: 495 and 5 are 10 ms apart, mean on the circle ~0
    s.add({ bpm: 120, firstBeatMs: 495, confidence: 0.6 });
    const out = s.add({ bpm: 120, firstBeatMs: 5, confidence: 0.6 });
    expect(out).not.toBeNull();
    const d = Math.min(out!.firstBeatMs, 500 - out!.firstBeatMs);
    expect(d).toBeLessThan(1);
  });

  it('restarts on disagreement and ignores weak passes', () => {
    const s = new LearnSession('soundcloud:a/b');
    expect(s.add({ bpm: 124, firstBeatMs: 100, confidence: 0.2 })).toBeNull(); // too weak
    expect(s.observations).toBe(0);
    s.add({ bpm: 124, firstBeatMs: 100, confidence: 0.6 });
    expect(s.add({ bpm: 124, firstBeatMs: 300, confidence: 0.6 })).toBeNull(); // phase off
    expect(s.add({ bpm: 131, firstBeatMs: 300, confidence: 0.6 })).toBeNull(); // tempo off
    expect(s.add({ bpm: 131.4, firstBeatMs: 310, confidence: 0.6 })?.bpm).toBe(131.2);
  });
});
