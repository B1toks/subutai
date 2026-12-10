import { useSyncExternalStore } from 'react';
import { MUSIC_UI, TWITCH_UI } from '../featureFlags';
import { localData, LOCAL_KEYS } from '../infra/localData';

/**
 * The integrations (src/integrations/music, src/integrations/twitch) as
 * the rest of the app reaches them: two chunks of their own, each loaded
 * once and never in the first load. The music loads at startup with
 * MUSIC_UI (?streaming=1) only; Twitch loads with TWITCH_UI when its panel
 * first opens. Until one has loaded, and always without its flag, every
 * caller here acts as with the flag off: no beat grid runs, no vote round
 * opens, nothing is scored.
 */
export type Music = typeof import('./music');
export type Twitch = typeof import('./twitch');

function lazily<T extends { connect(): void }>(on: boolean, load: () => Promise<T>) {
  let loaded: T | null = null;
  let loading: Promise<T | null> | null = null;
  const listeners = new Set<() => void>();
  const get = () => loaded;
  const subscribe = (cb: () => void) => {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  };
  return {
    /** Starts loading it; null without the flag. A failed fetch (a stale
     *  chunk after a deploy, offline) resolves null and the next call
     *  tries again. */
    load(): Promise<T | null> | null {
      if (!on) {
        // The dev console seams (__twitchChat, __moveVoting, __beatEngine...)
        // are set as their modules load, so a dev build loads them anyway,
        // without connecting them to the game.
        if (import.meta.env.DEV) void load();
        return null;
      }
      return (loading ??= load().then(
        (m) => {
          m.connect();
          loaded = m;
          for (const l of listeners) l();
          return m;
        },
        () => (loading = null),
      ));
    },
    /** It once loaded; null before, and always without the flag. */
    get,
    subscribe,
  };
}

const musicIntegration = lazily(MUSIC_UI, () => import('./music'));
const twitchIntegration = lazily(TWITCH_UI, () => import('./twitch'));

export const loadMusic = musicIntegration.load;
export const music = musicIntegration.get;
export const loadTwitch = twitchIntegration.load;
export const twitch = twitchIntegration.get;
const none = () => null;

/** music() for a render: re-renders once it has loaded. */
export function useMusic(): Music | null {
  return useSyncExternalStore(musicIntegration.subscribe, music, none);
}

/** twitch() for a render: re-renders once it has loaded. */
export function useTwitch(): Twitch | null {
  return useSyncExternalStore(twitchIntegration.subscribe, twitch, none);
}

/** The music dock's "sound grid" background, as saved (vizMode reads the
 *  same key). It shows without the flag too: it was saved when the dock
 *  was on everyone's screen (before v1.1.4). */
export function savedBgGrid(): boolean {
  try {
    return localData.get(LOCAL_KEYS.bgGrid) === '1';
  } catch {
    return false;
  }
}
