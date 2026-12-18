import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  beatIndexAt,
  gridAt,
  intervalForBpm,
  isPositionJump,
  msToNextBeatAt,
  normalizePhase,
  trackPhaseFromWallBeat,
} from './positionSync';
import { BeatEngine } from './beatEngine';

describe('beat from the player position', () => {
  it('places beat k at firstBeat + k·interval', () => {
    const iv = intervalForBpm(120); // 500 ms
    expect(iv).toBe(500);
    expect(beatIndexAt(0, iv, 0)).toBe(0);
    expect(beatIndexAt(499, iv, 0)).toBe(0);
    expect(beatIndexAt(500, iv, 0)).toBe(1);
    // first beat 120 ms into the track
    expect(beatIndexAt(119, iv, 120)).toBe(-1);
    expect(beatIndexAt(120, iv, 120)).toBe(0);
    expect(beatIndexAt(10_120, iv, 120)).toBe(20);
  });

  it('measures the wait to the next beat', () => {
    expect(msToNextBeatAt(0, 500, 0)).toBe(500);
    expect(msToNextBeatAt(1, 500, 0)).toBe(499);
    expect(msToNextBeatAt(380, 500, 120)).toBe(240);
    expect(msToNextBeatAt(50, 500, 120)).toBe(70); // before the first beat
  });

  it('gives index, wait and phase together, the same for any source', () => {
    expect(gridAt(61_000, 128, 230)).toEqual({
      index: Math.floor((61_000 - 230) / (60000 / 128)),
      msToNext: msToNextBeatAt(61_000, 60000 / 128, 230),
      phase: 1 - msToNextBeatAt(61_000, 60000 / 128, 230) / (60000 / 128),
    });
    expect(gridAt(1000, 0, 0)).toEqual({ index: -1, msToNext: 0, phase: 0 });
  });

  it('folds the phase into one interval', () => {
    expect(normalizePhase(1_120, 500)).toBe(120);
    expect(normalizePhase(-380, 500)).toBe(120);
  });

  it('turns a beat heard on the wall clock into a track phase', () => {
    // player at 30 000 ms when the wall clock read 5 000; a beat was heard
    // at wall 5 230 → track time 30 230 → phase 230 at 120 BPM.
    expect(trackPhaseFromWallBeat(5_230, 500, 30_000, 5_000)).toBe(230);
    // a beat heard BEFORE the position sample works the same
    expect(trackPhaseFromWallBeat(4_770, 500, 30_000, 5_000)).toBe(270);
  });

  it('tells a seek or track change from report jitter', () => {
    expect(isPositionJump(10_000, 10_080, 500)).toBe(false);
    expect(isPositionJump(10_000, 9_900, 500)).toBe(false);
    expect(isPositionJump(10_000, 0, 500)).toBe(true); // next track
    expect(isPositionJump(60_000, 10_000, 500)).toBe(true); // seek back
    expect(isPositionJump(10_000, 40_000, 500)).toBe(true); // seek forward
    expect(isPositionJump(10_000, 10_900, 500)).toBe(false);
  });
});

describe('BeatEngine on the track clock', () => {
  let now = 0;
  beforeEach(() => {
    now = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function play(engine: BeatEngine, fromMs: number, toMs: number, stepMs = 50) {
    for (let pos = fromMs; pos <= toMs; pos += stepMs) {
      now += stepMs;
      engine.feedPlayback(pos, false);
      vi.advanceTimersByTime(250); // the coarse checkBeats interval
    }
  }

  it('fires beats from the player position, not wall time', () => {
    const e = new BeatEngine();
    e.setBase('track');
    e.feedPlayback(0, false);
    e.setGrid(120, 0);
    const beats: number[] = [];
    e.onBeat((i) => beats.push(i));
    expect(e.start()).toBe(true);
    play(e, 0, 2_000);
    expect(beats).toEqual([1, 2, 3, 4]);
    e.stop();
  });

  it('keeps beating after the next track starts at 0', () => {
    const e = new BeatEngine();
    e.setBase('track');
    e.feedPlayback(0, false);
    e.setGrid(120, 0);
    const beats: number[] = [];
    e.onBeat((i) => beats.push(i));
    e.start();
    play(e, 0, 60_000, 500);
    beats.length = 0;
    // track change: position drops to 0, the grid stays
    play(e, 0, 2_000);
    expect(beats.length).toBeGreaterThanOrEqual(3);
    e.stop();
  });

  it('follows a seek back with the beat index', () => {
    const e = new BeatEngine();
    e.setBase('track');
    e.feedPlayback(0, false);
    e.setGrid(100, 200);
    const beats: number[] = [];
    e.onBeat((i) => beats.push(i));
    e.start();
    play(e, 0, 30_000, 500);
    beats.length = 0;
    play(e, 10_000, 12_000);
    // 100 BPM = 600 ms; beats in 10 000..12 000 with first beat at 200
    expect(beats[beats.length - 1]).toBe(Math.floor((12_000 - 200) / 600));
    e.stop();
  });

  it('freezes while paused', () => {
    const e = new BeatEngine();
    e.setBase('track');
    e.feedPlayback(0, false);
    e.setGrid(120, 0);
    const beats: number[] = [];
    e.onBeat((i) => beats.push(i));
    e.start();
    play(e, 0, 1_000);
    const n = beats.length;
    e.feedPlayback(1_000, true);
    now += 5_000;
    vi.advanceTimersByTime(5_000);
    expect(beats.length).toBe(n);
    e.stop();
  });
});
