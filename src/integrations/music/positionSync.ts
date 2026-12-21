/**
 * Music v1 — beats from the PLAYER's position, the same for every source.
 *
 * Beat k of a track sits at  firstBeatMs + k · (60000 / bpm)  on the
 * track's own clock, where the clock is the position the player reports
 * (Spotify playback_update.position, SoundCloud PLAY_PROGRESS
 * .currentPosition, <audio>.currentTime). Pause freezes the position, so
 * beats stop by construction; a seek moves the position, so the grid
 * follows it — nothing here depends on wall time.
 *
 * firstBeatMs comes from the learned-track cache (exact), offline file
 * analysis (exact) or is 0 with a Deezer BPM (a tap fixes the phase).
 * Pure functions: beatEngine runs them, the tests pin them.
 */

export function intervalForBpm(bpm: number): number {
  return bpm > 0 ? 60000 / bpm : 0;
}

/** firstBeatMs folded into [0, interval). */
export function normalizePhase(firstBeatMs: number, intervalMs: number): number {
  if (intervalMs <= 0) return 0;
  return ((firstBeatMs % intervalMs) + intervalMs) % intervalMs;
}

/** Index of the last beat at or before positionMs (negative before the first). */
export function beatIndexAt(positionMs: number, intervalMs: number, firstBeatMs: number): number {
  return Math.floor((positionMs - firstBeatMs) / intervalMs);
}

/** Milliseconds from positionMs to the next beat, in (0, interval]. */
export function msToNextBeatAt(positionMs: number, intervalMs: number, firstBeatMs: number): number {
  const into = (((positionMs - firstBeatMs) % intervalMs) + intervalMs) % intervalMs;
  return intervalMs - into;
}

/** Everything the board needs about the grid at one player position. */
export function gridAt(
  positionMs: number,
  bpm: number,
  firstBeatMs: number,
): { index: number; msToNext: number; phase: number } {
  const iv = intervalForBpm(bpm);
  if (iv <= 0) return { index: -1, msToNext: 0, phase: 0 };
  const index = beatIndexAt(positionMs, iv, firstBeatMs);
  const msToNext = msToNextBeatAt(positionMs, iv, firstBeatMs);
  return { index, msToNext, phase: 1 - msToNext / iv };
}

/** Reported positions this far behind the extrapolated one are a seek
 *  back, a track change or a buffering stall — not report jitter. */
const JUMP_BACK_MS = 250;
/** …and this far ahead (at least two beats) a seek forward. */
const JUMP_FORWARD_MIN_MS = 1000;

/** True when a new position report is a discontinuity: the fired-beat
 *  index must be re-anchored, or (backwards) the board goes silent until
 *  the track re-passes the old position, or (forwards) it fires a burst
 *  of catch-up beats. */
export function isPositionJump(expectedMs: number, reportedMs: number, intervalMs: number): boolean {
  const d = reportedMs - expectedMs;
  return d < -JUMP_BACK_MS || d > Math.max(JUMP_FORWARD_MIN_MS, 2 * intervalMs);
}

/**
 * Track-time phase of a beat heard at wall time beatWallMs, given that the
 * player was at positionMs at wall time positionWallMs (and playing).
 * This is how a live-captured beat (essentia, wall clock) becomes the
 * first-beat offset of the track (player clock) for the learned cache.
 */
export function trackPhaseFromWallBeat(
  beatWallMs: number,
  intervalMs: number,
  positionMs: number,
  positionWallMs: number,
): number {
  return normalizePhase(positionMs + (beatWallMs - positionWallMs), intervalMs);
}

/**
 * Fit beat times (ms on the track clock) to a grid of a KNOWN interval:
 * the circular-mean phase and how tightly the times sit on it (1 = every
 * time on the grid, ~0 = spread evenly: the times follow another tempo).
 * Used when a source's catalogue tempo is trusted over the tracker's own
 * BPM figure and only the phase is taken from the audio.
 */
export function phaseFit(timesMs: readonly number[], intervalMs: number): { phaseMs: number; strength: number } {
  if (!timesMs.length || intervalMs <= 0) return { phaseMs: 0, strength: 0 };
  let sx = 0;
  let sy = 0;
  for (const t of timesMs) {
    const a = (2 * Math.PI * normalizePhase(t, intervalMs)) / intervalMs;
    sx += Math.cos(a);
    sy += Math.sin(a);
  }
  let angle = Math.atan2(sy, sx);
  if (angle < 0) angle += 2 * Math.PI;
  return {
    phaseMs: normalizePhase((angle / (2 * Math.PI)) * intervalMs, intervalMs),
    strength: Math.hypot(sx, sy) / timesMs.length,
  };
}

/**
 * Least-squares beat grid from beat times near a known tempo. A tracker's
 * BPM figure is coarse (essentia reports 178.2 for a track whose ticks sit
 * on a 180 grid; a catalogue rounds 142.8 to 143, which drifts ~0.3 s over
 * a track), the ticks themselves are not: every time within 15 % of an
 * interval from the grid becomes beat k, and t = firstBeat + k·interval is
 * fitted to those (three passes, each on the previous fit, so a slightly
 * wrong start tempo still collects the ticks at both ends). Null when too
 * few ticks agree or the fit leaves ±3 % of the start tempo.
 */
export function refineGrid(
  timesMs: readonly number[],
  approxIntervalMs: number,
): { intervalMs: number; firstBeatMs: number; inlierRatio: number } | null {
  if (timesMs.length < 8 || !(approxIntervalMs > 0)) return null;
  let iv = approxIntervalMs;
  let phase = phaseFit(timesMs, iv).phaseMs;
  let inliers = 0;
  for (let pass = 0; pass < 3; pass++) {
    let n = 0;
    let sk = 0;
    let st = 0;
    let skk = 0;
    let skt = 0;
    for (const t of timesMs) {
      const k = Math.round((t - phase) / iv);
      if (Math.abs(t - (phase + k * iv)) > 0.15 * iv) continue;
      n++;
      sk += k;
      st += t;
      skk += k * k;
      skt += k * t;
    }
    const den = n * skk - sk * sk;
    if (n < 8 || den <= 0) return null;
    const slope = (n * skt - sk * st) / den;
    if (!(slope > approxIntervalMs * 0.97 && slope < approxIntervalMs * 1.03)) return null;
    phase = (st - slope * sk) / n;
    iv = slope;
    inliers = n;
  }
  return { intervalMs: iv, firstBeatMs: normalizePhase(phase, iv), inlierRatio: inliers / timesMs.length };
}
