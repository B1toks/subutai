/**
 * TWITCH_UI: the Twitch chat panel and its header button, on for everyone.
 * VITE_TWITCH_UI=0 at build time takes them out again.
 *
 * MUSIC_UI: the Spotify + beat-sync music dock is finished but not shown
 * yet: its button comes back in the next big update. The dock is still in
 * the build. `?streaming=1` in the address, or VITE_STREAMING_UI=1 at build
 * time, brings it back for testing.
 */
export const TWITCH_UI: boolean = import.meta.env.VITE_TWITCH_UI !== '0';

export const MUSIC_UI: boolean =
  import.meta.env.VITE_STREAMING_UI === '1' ||
  (typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('streaming') === '1');
