/**
 * Music v1 — SoundCloud adapter over the HTML5 Widget API
 * (developers.soundcloud.com/docs/api/html5-widget). No API key and no
 * registered app: the widget is an iframe from w.soundcloud.com, driven
 * through SC.Widget(iframe) from https://w.soundcloud.com/player/api.js.
 *
 *   PLAY_PROGRESS  fires periodically while playing; currentPosition (ms)
 *                  becomes a 'progress' event, the same feed Spotify gives.
 *   PLAY / PAUSE / SEEK / FINISH  → play / pause / progress / end.
 *   getCurrentSound → title + uploader (and, inside a set, which track).
 *
 * Title + artist without the player come from SoundCloud's oEmbed
 * (CORS: Access-Control-Allow-Origin *), then the shared Deezer lookup
 * finds the BPM; when Deezer has nothing, the dock falls back to tap.
 */
import { fetchOEmbed } from '../autoBpm';
import { PositionClock, type MountOptions, type MusicSource, type PlayerEvent, type TrackMeta } from './types';

const API_SRC = 'https://w.soundcloud.com/player/api.js';
const PLAYER_ORIGIN = 'https://w.soundcloud.com/player/';
const API_LOAD_TIMEOUT_MS = 12_000;
const READY_TIMEOUT_MS = 15_000;
const SOUND_TIMEOUT_MS = 3_000;

/** Widget parameters (documented list): no autoplay, quiet chrome. */
const WIDGET_PARAMS: Record<string, string | boolean> = {
  auto_play: false,
  visual: false,
  // Off: in a ~360px dock the artwork squeezes the title to one letter.
  show_artwork: false,
  show_comments: false,
  show_playcount: false,
  show_user: true,
  sharing: false,
  buying: false,
  download: false,
  hide_related: true,
  show_teaser: false,
};

interface ScAudioEvent {
  currentPosition?: number;
  relativePosition?: number;
  loadProgress?: number;
}

interface ScSound {
  title?: string;
  permalink_url?: string;
  user?: { username?: string };
  publisher_metadata?: { artist?: string } | null;
}

interface ScWidget {
  bind(event: string, listener: (e?: ScAudioEvent) => void): void;
  unbind(event: string): void;
  load(url: string, options?: Record<string, unknown>): void;
  play(): void;
  pause(): void;
  getCurrentSound(cb: (sound: ScSound | null) => void): void;
}

interface ScGlobal {
  Widget: ((el: HTMLIFrameElement | string) => ScWidget) & {
    Events: Record<
      'READY' | 'PLAY' | 'PAUSE' | 'FINISH' | 'SEEK' | 'PLAY_PROGRESS' | 'ERROR',
      string
    >;
  };
}

declare global {
  interface Window {
    SC?: ScGlobal;
  }
}

let apiLoad: Promise<ScGlobal> | null = null;
/** Load api.js once. Rejects (and forgets the attempt, so the next Load
 *  can retry) when the script is blocked or never defines SC.Widget. */
function loadWidgetApi(): Promise<ScGlobal> {
  if (window.SC?.Widget) return Promise.resolve(window.SC);
  if (apiLoad) return apiLoad;
  apiLoad = new Promise<ScGlobal>((resolve, reject) => {
    const fail = (why: string) => {
      clearTimeout(timer);
      apiLoad = null;
      reject(new Error(why));
    };
    const timer = setTimeout(() => fail('SOUNDCLOUD_API_TIMEOUT'), API_LOAD_TIMEOUT_MS);
    const s = document.createElement('script');
    s.src = API_SRC;
    s.async = true;
    s.onload = () => {
      if (window.SC?.Widget) {
        clearTimeout(timer);
        resolve(window.SC);
      } else {
        fail('SOUNDCLOUD_API_MISSING');
      }
    };
    s.onerror = () => {
      s.remove();
      fail('SOUNDCLOUD_API_BLOCKED');
    };
    document.body.appendChild(s);
  });
  return apiLoad;
}

// ── link parsing ──

const SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const SECRET_RE = /^s-[A-Za-z0-9]+$/;
/** First path segments that are site pages, not users. */
const RESERVED_ROOT = new Set([
  'discover', 'search', 'stream', 'feed', 'you', 'upload', 'charts', 'pages', 'settings',
  'messages', 'notifications', 'signin', 'signup', 'logout', 'jobs', 'terms-of-use',
  'mobile', 'popular', 'tags', 'people', 'imprint', 'connect', 'go', 'home', 'player',
  'oembed', 'artists', 'creators', 'premium', 'getstarted', 'apps',
]);
/** Second segments that are a user's sub-pages, not a track. */
const USER_PAGES = new Set([
  'tracks', 'albums', 'sets', 'reposts', 'likes', 'followers', 'following', 'comments',
  'popular-tracks', 'spotlight', 'playlists', 'sounds', 'top-tracks',
]);

/**
 * soundcloud:<user>/<track>[/<secret>], soundcloud:<user>/sets/<set>[/<secret>],
 * soundcloud:@on/<code> (on.soundcloud.com short link),
 * soundcloud:@api/tracks/<n> (api.soundcloud.com link). Null otherwise.
 * "@" never occurs in a permalink, so the short forms cannot collide.
 */
export function parseSoundCloudUrl(raw: string): string | null {
  let text = raw.trim();
  if (!text) return null;
  if (!/^https?:\/\//i.test(text)) {
    if (!/^(www\.|m\.|on\.|api\.|w\.)?soundcloud\.com\//i.test(text)) return null;
    text = `https://${text}`;
  }
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const segs = u.pathname.split('/').filter(Boolean);
  if (host === 'w.soundcloud.com') {
    // An embed link: the real target is its ?url= parameter.
    const inner = u.searchParams.get('url');
    return inner && !/w\.soundcloud\.com/i.test(inner) ? parseSoundCloudUrl(inner) : null;
  }
  if (host === 'on.soundcloud.com') {
    return segs.length === 1 && SEGMENT_RE.test(segs[0]) ? `soundcloud:@on/${segs[0]}` : null;
  }
  if (host === 'api.soundcloud.com') {
    return segs.length === 2 && segs[0] === 'tracks' && /^\d+$/.test(segs[1])
      ? `soundcloud:@api/tracks/${segs[1]}`
      : null;
  }
  if (host !== 'soundcloud.com' && host !== 'www.soundcloud.com' && host !== 'm.soundcloud.com') {
    return null;
  }
  if (segs.length < 2 || !segs.every((s) => SEGMENT_RE.test(s))) return null;
  const [user, second, third, fourth] = segs;
  if (RESERVED_ROOT.has(user.toLowerCase())) return null;
  if (second === 'sets') {
    if (!third || segs.length > 4) return null;
    if (fourth && !SECRET_RE.test(fourth)) return null;
    return `soundcloud:${[user, 'sets', third, fourth].filter(Boolean).join('/')}`;
  }
  if (USER_PAGES.has(second.toLowerCase())) return null;
  if (segs.length > 3) return null;
  if (third && !SECRET_RE.test(third)) return null;
  return `soundcloud:${[user, second, third].filter(Boolean).join('/')}`;
}

export function soundCloudPageUrl(id: string): string {
  const path = id.replace(/^soundcloud:/, '');
  if (path.startsWith('@on/')) return `https://on.soundcloud.com/${path.slice(4)}`;
  if (path.startsWith('@api/')) return `https://api.soundcloud.com/${path.slice(5)}`;
  return `https://soundcloud.com/${path}`;
}

/**
 * Title + artist for the Deezer search from SoundCloud's own fields.
 * Uploads are often titled "Artist - Title" by a label or fan account, so
 * that split beats the uploader name; oEmbed titles come as
 * "<title> by <uploader>". publisher_metadata.artist, when the uploader
 * filled it in, wins over both.
 */
export function soundCloudMeta(rawTitle: string, uploader: string, publisherArtist?: string | null): TrackMeta {
  let title = rawTitle.trim();
  const by = uploader ? ` by ${uploader}` : '';
  if (by && title.toLowerCase().endsWith(by.toLowerCase())) title = title.slice(0, -by.length).trim();
  if (publisherArtist && publisherArtist.trim()) return { title, artist: publisherArtist.trim() };
  const m = title.match(/^(.+?)\s+[-–—]\s+(.+)$/u);
  if (m) return { title: m[2].trim(), artist: m[1].trim() };
  return { title, artist: uploader.trim() };
}

function playerSrc(pageUrl: string): string {
  const params = Object.entries(WIDGET_PARAMS)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join('&');
  return `${PLAYER_ORIGIN}?url=${encodeURIComponent(pageUrl)}&${params}`;
}

class SoundCloudSource implements MusicSource {
  readonly kind = 'soundcloud' as const;
  readonly label = 'SoundCloud';
  private widget: ScWidget | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private onEvent: ((e: PlayerEvent) => void) | null = null;
  private clock = new PositionClock();
  private currentId: string | null = null;
  /** The track actually playing (inside a set: the current one). */
  private trackId: string | null = null;
  private trackMeta: TrackMeta | null = null;

  parseUrl(url: string): string | null {
    return parseSoundCloudUrl(url);
  }

  isCollection(id: string): boolean {
    return id.includes('/sets/');
  }

  pageUrl(id: string): string {
    return soundCloudPageUrl(id);
  }

  async describe(id: string): Promise<TrackMeta | null> {
    const o = await fetchOEmbed('https://soundcloud.com/oembed?format=json', this.pageUrl(id));
    return o ? soundCloudMeta(o.title, o.artist) : null;
  }

  async mount(host: HTMLElement, id: string, opts: MountOptions): Promise<'ready' | 'stale'> {
    this.onEvent = opts.onEvent;
    this.currentId = id;
    this.trackId = this.isCollection(id) ? null : id;
    this.trackMeta = null;
    this.clock.reset();
    const sc = await loadWidgetApi();
    if (!opts.isCurrent()) return 'stale';
    const url = this.pageUrl(id);

    if (this.widget && this.iframe && host.contains(this.iframe)) {
      const widget = this.widget;
      await withTimeout(
        new Promise<void>((resolve) => widget.load(url, { ...WIDGET_PARAMS, callback: () => resolve() })),
        READY_TIMEOUT_MS,
        'SOUNDCLOUD_LOAD_TIMEOUT',
      );
      if (!opts.isCurrent()) return 'stale';
      this.refreshSound();
      return 'ready';
    }

    const iframe = document.createElement('iframe');
    iframe.src = playerSrc(url);
    iframe.title = 'SoundCloud player';
    iframe.allow = 'autoplay';
    iframe.height = this.isCollection(id) ? '300' : '166';
    iframe.style.width = '100%';
    host.innerHTML = '';
    host.appendChild(iframe);
    this.iframe = iframe;
    const widget = sc.Widget(iframe);
    this.widget = widget;
    const ev = sc.Widget.Events;

    const ready = new Promise<void>((resolve, reject) => {
      widget.bind(ev.READY, () => resolve());
      widget.bind(ev.ERROR, () => reject(new Error('SOUNDCLOUD_WIDGET_ERROR')));
    });
    widget.bind(ev.PLAY_PROGRESS, (e) => this.progress(e, false));
    widget.bind(ev.SEEK, (e) => this.progress(e, this.clock.isPaused()));
    widget.bind(ev.PLAY, (e) => {
      const pos = e?.currentPosition ?? this.clock.read() ?? 0;
      this.onEvent?.({ type: 'play', positionMs: pos });
      this.progress(e, false);
      this.refreshSound();
    });
    widget.bind(ev.PAUSE, (e) => {
      const pos = e?.currentPosition ?? this.clock.read() ?? 0;
      this.onEvent?.({ type: 'pause', positionMs: pos });
      this.progress(e, true);
    });
    widget.bind(ev.FINISH, (e) => {
      this.progress(e, true);
      this.onEvent?.({ type: 'end' });
    });

    try {
      await withTimeout(ready, READY_TIMEOUT_MS, 'SOUNDCLOUD_READY_TIMEOUT');
    } catch (err) {
      this.unmount();
      throw err;
    }
    if (!opts.isCurrent()) return 'stale';
    this.refreshSound();
    return 'ready';
  }

  private progress(e: ScAudioEvent | undefined, paused: boolean): void {
    const pos = e?.currentPosition;
    if (typeof pos !== 'number' || !Number.isFinite(pos)) {
      this.clock.setPaused(paused);
      return;
    }
    this.clock.update(pos, paused);
    this.onEvent?.({ type: 'progress', positionMs: pos, paused });
  }

  /** Ask the widget what is playing (inside a set it changes per track). */
  private refreshSound(): void {
    const widget = this.widget;
    if (!widget) return;
    widget.getCurrentSound((sound) => {
      if (!sound || widget !== this.widget) return;
      const fromPermalink = sound.permalink_url ? parseSoundCloudUrl(sound.permalink_url) : null;
      if (fromPermalink && !this.isCollection(fromPermalink)) this.trackId = fromPermalink;
      if (sound.title) {
        this.trackMeta = soundCloudMeta(sound.title, sound.user?.username ?? '', sound.publisher_metadata?.artist);
      }
    });
  }

  unmount(): void {
    if (this.widget && window.SC?.Widget) {
      for (const name of Object.values(window.SC.Widget.Events)) {
        try {
          this.widget.unbind(name);
        } catch {
          /* widget already gone */
        }
      }
    }
    this.iframe?.remove();
    this.iframe = null;
    this.widget = null;
    this.onEvent = null;
    this.currentId = null;
    this.trackId = null;
    this.trackMeta = null;
    this.clock.reset();
  }

  isMounted(): boolean {
    return this.widget !== null;
  }

  play(): void {
    this.widget?.play();
  }

  pause(): void {
    this.widget?.pause();
  }

  positionMs(): number | null {
    return this.clock.read();
  }

  isPaused(): boolean {
    return this.clock.isPaused();
  }

  currentTrackId(): string | null {
    return this.trackId;
  }

  async nowPlaying(): Promise<TrackMeta | null> {
    if (this.trackMeta) return this.trackMeta;
    const widget = this.widget;
    if (widget) {
      const sound = await withTimeout(
        new Promise<ScSound | null>((resolve) => widget.getCurrentSound(resolve)),
        SOUND_TIMEOUT_MS,
        'SOUNDCLOUD_SOUND_TIMEOUT',
      ).catch(() => null);
      if (sound?.title) {
        this.trackMeta = soundCloudMeta(sound.title, sound.user?.username ?? '', sound.publisher_metadata?.artist);
        return this.trackMeta;
      }
    }
    return this.currentId ? this.describe(this.trackId ?? this.currentId) : null;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, why: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(why)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (err: unknown) => {
        clearTimeout(t);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export const soundCloudSource = new SoundCloudSource();
