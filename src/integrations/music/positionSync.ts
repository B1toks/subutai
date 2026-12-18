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
