import { afterEach, describe, expect, it, vi } from 'vitest';
import { spotifySource } from './spotify';
import type { PlayerEvent } from './types';

type Update = { position: number; duration: number; isPaused: boolean };

/** A fake IFrame API: hands the test the playback_update listener. */
function fakeApi() {
  let listener: ((e: { data: Update }) => void) | null = null;
  const controller = {
    addListener: (_: string, cb: (e: { data: Update }) => void) => {
      listener = cb;
    },
    loadUri: vi.fn(),
    destroy: vi.fn(),
  };
  vi.stubGlobal('window', {
    __spotifyIframeApi: {
      createController: (_el: unknown, _o: unknown, cb: (c: typeof controller) => void) => cb(controller),
    },
  });
  vi.stubGlobal('document', { createElement: () => ({}) });
  return { send: (d: Update) => listener?.({ data: d }) };
}

const host = { innerHTML: '', appendChild: () => {} } as unknown as HTMLElement;

describe('Spotify adapter playback events', () => {
  afterEach(() => {
    spotifySource.unmount();
    vi.unstubAllGlobals();
  });

  async function mounted() {
    const api = fakeApi();
    const events: PlayerEvent[] = [];
    await spotifySource.mount(host, 'spotify:track:abc', { onEvent: (e) => events.push(e), isCurrent: () => true });
    return { api, events };
  }

  it('passes playback_update through as progress', async () => {
    const { api, events } = await mounted();
    api.send({ position: 1000, duration: 30000, isPaused: false });
    api.send({ position: 2000, duration: 30000, isPaused: true });
    expect(events).toEqual([
      { type: 'progress', positionMs: 1000, paused: false },
      { type: 'progress', positionMs: 2000, paused: true },
    ]);
  });

  it('treats position === duration as stopped and ends once', async () => {
    const { api, events } = await mounted();
    api.send({ position: 29457, duration: 29713, isPaused: false });
    api.send({ position: 29713, duration: 29713, isPaused: false });
    api.send({ position: 29713, duration: 29713, isPaused: false });
    expect(events).toEqual([
      { type: 'progress', positionMs: 29457, paused: false },
      { type: 'progress', positionMs: 29713, paused: true },
      { type: 'end' },
      { type: 'progress', positionMs: 29713, paused: true },
    ]);
    expect(spotifySource.isPaused()).toBe(true);
  });

  it('a pause in the last half second also ends; replaying re-arms it', async () => {
    const { api, events } = await mounted();
    api.send({ position: 29400, duration: 29713, isPaused: true });
    api.send({ position: 0, duration: 29713, isPaused: false });
    api.send({ position: 29713, duration: 29713, isPaused: false });
    expect(events.filter((e) => e.type === 'end')).toHaveLength(2);
  });
});
