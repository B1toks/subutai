/**
 * Music v1 — Spotify adapter: the dock's IFrame-API code (SP-2), moved here
 * unchanged in behaviour.
 *
 * Spotify killed /audio-analysis for new apps (Nov 2024) and DRM walls off
 * the raw audio, so this needs NO OAuth and NO client id: the official
 * Embed IFrame API plays full tracks when the browser is logged into
 * Spotify, previews otherwise, and streams playback_update
 * {position, isPaused, duration}, which becomes a 'progress' event.
 */
import { fetchOEmbed } from '../autoBpm';
import { PositionClock, type MountOptions, type MusicSource, type PlayerEvent } from './types';

interface SpotifyPlaybackData {
  position: number;
  duration: number;
  isPaused: boolean;
}

interface SpotifyController {
  addListener: (event: string, cb: (e: { data: SpotifyPlaybackData }) => void) => void;
  loadUri: (uri: string) => void;
  pause?: () => void;
  /** Not used by the dock; typed optional because only pause/loadUri/
   *  destroy were ever exercised against the live API here. */
  resume?: () => void;
  play?: () => void;
  destroy: () => void;
}

interface SpotifyIFrameAPI {
  createController: (
    el: HTMLElement,
    options: { uri: string; width?: string | number; height?: string | number },
    cb: (controller: SpotifyController) => void,
  ) => void;
}

declare global {
  interface Window {
    onSpotifyIframeApiReady?: (api: SpotifyIFrameAPI) => void;
    __spotifyIframeApi?: SpotifyIFrameAPI;
  }
}

const API_SRC = 'https://open.spotify.com/embed/iframe-api/v1';
const API_LOAD_TIMEOUT_MS = 12_000;

export const SPOTIFY_URL_RE = /open\.spotify\.com\/(?:embed\/)?(track|playlist|album)\/([a-zA-Z0-9]+)/;

/** Load the IFrame API script once; resolves with the API object.
 *  V1 — rejects when the script never arrives (ad blocker, offline,
 *  CSP): the dock used to sit on "Loading player…" forever. A failed
 *  attempt is forgotten so the next Load can retry. */
let apiLoad: Promise<SpotifyIFrameAPI> | null = null;
function loadIframeApi(): Promise<SpotifyIFrameAPI> {
  if (window.__spotifyIframeApi) return Promise.resolve(window.__spotifyIframeApi);
  if (apiLoad) return apiLoad;
  apiLoad = new Promise<SpotifyIFrameAPI>((resolve, reject) => {
    const timer = setTimeout(() => {
      apiLoad = null;
      reject(new Error('SPOTIFY_API_TIMEOUT'));
    }, API_LOAD_TIMEOUT_MS);
    window.onSpotifyIframeApiReady = (api) => {
      clearTimeout(timer);
      window.__spotifyIframeApi = api;
      resolve(api);
    };
    const existing = document.querySelector(`script[src="${API_SRC}"]`);
    if (!existing) {
      const s = document.createElement('script');
      s.src = API_SRC;
      s.async = true;
      s.onerror = () => {
        clearTimeout(timer);
        apiLoad = null;
        s.remove();
        reject(new Error('SPOTIFY_API_BLOCKED'));
      };
      document.body.appendChild(s);
    }
  });
  return apiLoad;
}

/** spotify:<type>:<id> for an open.spotify.com link (tracking params and
 *  the /embed/ form included), else null. */
export function parseSpotifyUrl(url: string): string | null {
  const m = url.match(SPOTIFY_URL_RE);
  if (!m) return null;
  const [, type, id] = m;
  return `spotify:${type}:${id}`;
}

function typeOf(id: string): 'track' | 'playlist' | 'album' {
  return id.split(':')[1] as 'track' | 'playlist' | 'album';
}

class SpotifySource implements MusicSource {
  readonly kind = 'spotify' as const;
  readonly label = 'Spotify';
  private controller: SpotifyController | null = null;
  private onEvent: ((e: PlayerEvent) => void) | null = null;
  private clock = new PositionClock();
  private currentId: string | null = null;
  private ended = false;

  parseUrl(url: string): string | null {
    return parseSpotifyUrl(url);
  }

  isCollection(id: string): boolean {
    return typeOf(id) !== 'track';
  }

  pageUrl(id: string): string {
    const [, type, raw] = id.split(':');
    return `https://open.spotify.com/${type}/${raw}`;
  }

  describe(id: string) {
    return fetchOEmbed('https://open.spotify.com/oembed', this.pageUrl(id));
  }

  async mount(host: HTMLElement, id: string, opts: MountOptions): Promise<'ready' | 'stale'> {
    this.onEvent = opts.onEvent;
    this.currentId = id;
    this.clock.reset();
    this.ended = false;
    if (this.controller) {
      this.controller.loadUri(id);
      return 'ready';
    }
    const api = await loadIframeApi();
    if (!opts.isCurrent()) return 'stale';
    // The API replaces the host node — keep a dedicated child for it.
    const slot = document.createElement('div');
    host.innerHTML = '';
    host.appendChild(slot);
    return new Promise<'ready'>((resolve) => {
      api.createController(
        slot,
        { uri: id, width: '100%', height: typeOf(id) === 'track' ? 80 : 152 },
        (controller) => {
          this.controller = controller;
          controller.addListener('playback_update', (e) => this.onPlayback(e.data));
          resolve('ready');
        },
      );
    });
  }

  private onPlayback(d: SpotifyPlaybackData): void {
    // At the end of an item Spotify sends position === duration with
    // isPaused FALSE and then goes quiet (measured on a 29.7 s preview).
    // Passing that on as "playing" let the track clock run on forever and
    // the board kept beating after the music stopped — so the end of the
    // item counts as paused.
    const atEnd = d.duration > 0 && d.position >= d.duration;
    const paused = d.isPaused || atEnd;
    this.clock.update(d.position, paused);
    this.onEvent?.({ type: 'progress', positionMs: d.position, paused });
    // 'end': stopped at (or within half a second of) the end of the item.
    const nearEnd = d.duration > 0 && d.position >= d.duration - 500;
    if (paused && nearEnd && !this.ended) {
      this.ended = true;
      this.onEvent?.({ type: 'end' });
    } else if (!nearEnd) {
      this.ended = false;
    }
  }

  unmount(): void {
    this.controller?.destroy();
    this.controller = null;
    this.onEvent = null;
    this.currentId = null;
    this.clock.reset();
  }

  isMounted(): boolean {
    return this.controller !== null;
  }

  play(): void {
    if (this.controller?.resume) this.controller.resume();
    else this.controller?.play?.();
  }

  pause(): void {
    this.controller?.pause?.();
  }

  positionMs(): number | null {
    return this.clock.read();
  }

  isPaused(): boolean {
    return this.clock.isPaused();
  }

  currentTrackId(): string | null {
    // A playlist / album embed does not say which track is playing.
    return this.currentId && !this.isCollection(this.currentId) ? this.currentId : null;
  }

  nowPlaying() {
    return this.currentId ? this.describe(this.currentId) : Promise.resolve(null);
  }
}

export const spotifySource = new SpotifySource();
