import { beforeEach, describe, expect, it, vi } from 'vitest';

// Security branch 2026-12: the rules ask a training game for its writer's
// uid (playerId == request.auth.uid) and the server's time; the client
// writes both before those rules are published.
const added = vi.hoisted(() => [] as Record<string, unknown>[]);
const SERVER_TIME = vi.hoisted(() => ({ sentinel: 'serverTimestamp()' }));
// authStateReady settles once Auth has restored the saved session; the
// test sets `restores` to the user that session holds.
const signedIn = vi.hoisted(() => ({
  currentUser: null as { uid: string } | null,
  restores: null as { uid: string } | null,
  authStateReady() {
    if (this.restores) this.currentUser = this.restores;
    return Promise.resolve();
  },
}));
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => name,
  addDoc: (_ref: string, data: Record<string, unknown>) => {
    added.push(data);
    return Promise.resolve({ id: 'new' });
  },
  serverTimestamp: () => SERVER_TIME,
}));
vi.mock('./client', () => ({ db: null, auth: signedIn }));

const { saveTrainingGame } = await import('./trainingGames');

const args = {
  log: { initialTopology: 'A', moves: [] } as never,
  chess960Id: 'RNBQKBNR',
  seed: 1_700_000_000_000,
  outcome: 'draw' as const,
  moveCount: 0,
  finalEvalFromWhite: 0,
  aiVersion: 'v-test',
};

describe('saveTrainingGame', () => {
  beforeEach(() => {
    added.length = 0;
    signedIn.currentUser = null;
    signedIn.restores = null;
  });

  it('on a cold start, waits for Auth to restore the session instead of failing', async () => {
    signedIn.restores = { uid: 'u2' };
    await saveTrainingGame(args);
    expect(added[0].playerId).toBe('u2');
  });

  it('writes no negative duration (a clock set back during the game)', async () => {
    signedIn.currentUser = { uid: 'u1' };
    await saveTrainingGame({ ...args, durationMs: -5_000 });
    expect(added[0].durationMs).toBe(0);
  });

  it("writes the signed-in uid as playerId and the server's time", async () => {
    signedIn.currentUser = { uid: 'u1' };
    await saveTrainingGame(args);
    expect(added).toHaveLength(1);
    expect(added[0].playerId).toBe('u1');
    expect(added[0].createdAt).toBe(SERVER_TIME);
    expect(Number.isSafeInteger(added[0].seed)).toBe(true);
  });

  it('refuses to write signed out (the rules would refuse it anyway)', async () => {
    signedIn.currentUser = null;
    await expect(saveTrainingGame(args)).rejects.toThrow(/not signed in/);
    expect(added).toHaveLength(0);
  });
});
