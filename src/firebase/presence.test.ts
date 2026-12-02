import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// R4 — what the presence beat costs in writes, and where it runs.
const writes = vi.hoisted(() => [] as { path: string; data: Record<string, unknown> }[]);
const SERVER_TIME = vi.hoisted(() => ({ sentinel: 'serverTimestamp()' }));
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, ...segments: string[]) => segments.join('/'),
  setDoc: (ref: string, data: Record<string, unknown>) => {
    writes.push({ path: ref, data });
    return Promise.resolve();
  },
  serverTimestamp: () => SERVER_TIME,
  Timestamp: { fromMillis: (ms: number) => ms },
  collection: () => null,
  query: () => null,
  where: () => null,
  getCountFromServer: () => Promise.resolve({ data: () => ({ count: 0 }) }),
}));
vi.mock('./client', () => ({ db: null }));

const { startPresenceHeartbeat, stopPresenceHeartbeat } = await import('./presence');

const HOUR = 60 * 60_000;

describe('presence beat (R4)', () => {
  beforeEach(() => {
    writes.length = 0;
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    });
  });
  afterEach(() => {
    stopPresenceHeartbeat();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('writes 30 times an hour while it runs (one beat every 2 minutes, plus the first)', async () => {
    await startPresenceHeartbeat('me');
    vi.advanceTimersByTime(HOUR);
    expect(writes.length).toBe(31);
    stopPresenceHeartbeat();
    vi.advanceTimersByTime(HOUR);
    expect(writes.length).toBe(31);
  });

  it('writes only lastSeen, as the server time', async () => {
    await startPresenceHeartbeat('me');
    expect(writes).toEqual([{ path: 'presence/me', data: { lastSeen: SERVER_TIME } }]);
  });

  it('a hidden tab does not write', async () => {
    (document as { visibilityState: string }).visibilityState = 'hidden';
    await startPresenceHeartbeat('me');
    vi.advanceTimersByTime(HOUR);
    expect(writes.length).toBe(0);
  });

  it('only the Online lobby starts it (no beat on the other screens)', () => {
    const sources = import.meta.glob(['../**/*.ts', '../**/*.tsx', '!../**/*.test.ts'], {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>;
    const starters = Object.entries(sources)
      .filter(([, text]) => /presenceRepo\.start\(|startPresenceHeartbeat\(/.test(text))
      .map(([file]) => new URL(file, 'file:///src/firebase/').pathname.replace(/^\/src\//, ''))
      .sort();
    expect(starters).toEqual(['features/online/FriendLobby.tsx', 'firebase/presence.ts']);
  });
});
