import { beforeEach, describe, expect, it, vi } from 'vitest';

// R4: the lobby runs the presence beat and the "Online now" count. The
// component is called as a plain function with React's hooks stubbed; the
// effects are collected and run by hand (the project has no DOM renderer).
const effects = vi.hoisted(() => [] as (() => void | (() => void))[]);
vi.mock('react', () => ({
  useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, () => {}],
  useRef: (current: unknown) => ({ current }),
  useEffect: (fn: () => void | (() => void)) => {
    effects.push(fn);
  },
}));
const calls = vi.hoisted(() => ({ counts: 0, starts: [] as string[], stops: 0, beat: null as null | (() => void) }));
vi.mock('../../infra/firestore/lobby', () => ({
  lobbyRepo: {
    onlineCount: () => {
      calls.counts++;
      return Promise.resolve(3);
    },
  },
}));
vi.mock('../../infra/firestore/presence', () => ({
  presenceRepo: {
    start: (uid: string) => {
      calls.starts.push(uid);
      return new Promise<void>((resolve) => {
        calls.beat = resolve;
      });
    },
    stop: () => {
      calls.stops++;
    },
  },
}));
vi.mock('../../firebase/serverClock', () => ({ noteServerStampSeen: () => {} }));
vi.mock('../../firebase/matches', () => ({ normalizeMatchCode: (c: string) => c }));

const { FriendLobby } = await import('./FriendLobby');
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Renders once and runs the first effect: the beat and the count. */
function openLobby(uid: string | null, displayName: string | null) {
  effects.length = 0;
  FriendLobby({ uid, displayName, onBack: () => {}, onMatchReady: () => {} });
  return effects[0]() as () => void;
}

describe('FriendLobby presence (R4)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    calls.counts = 0;
    calls.starts = [];
    calls.stops = 0;
    calls.beat = null;
  });

  it('a named player: the count shows at once, the beat starts, and the count is asked again once the beat is answered', async () => {
    const close = openLobby('me', 'Me');
    expect(calls.starts).toEqual(['me']);
    expect(calls.counts).toBe(1);
    calls.beat!();
    await flush();
    expect(calls.counts).toBe(2);
    vi.advanceTimersByTime(60_000);
    expect(calls.counts).toBe(3);
    close();
    expect(calls.stops).toBe(1);
  });

  it('a beat answered after the lobby closed asks for no count', async () => {
    const close = openLobby('me', 'Me');
    close();
    calls.beat!();
    await flush();
    vi.advanceTimersByTime(120_000);
    expect(calls.counts).toBe(1);
  });

  it('without a name: no beat, the count still shows', () => {
    const close = openLobby('me', null);
    expect(calls.starts).toEqual([]);
    expect(calls.counts).toBe(1);
    close();
  });
});
