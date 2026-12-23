/**
 * Music v1 — Audius adapter over the public REST API (api.audius.co/v1).
 * No API key and no registered app: resolve, track, playlist and stream
 * endpoints all answer without one, and every hop of the stream redirect
 * (api.audius.co → creatornode.audius.co → R2 storage) sends
 * Access-Control-Allow-Origin: *.
 *
 * That open stream is what sets Audius apart from the embeds:
 *   - playback is a plain <audio> element, so the position comes straight
 *     from currentTime (no postMessage clock to extrapolate);
 *   - Audius analyses its catalogue, so tracks carry their own bpm
 *     (catalogBpm — Deezer is only the fallback);
 *   - the start of the stream can be decoded and beat-tracked in the
 *     essentia worker (learnOffline): the exact grid, no tab capture.
 *
 * The player uses preload="none": Audius counts a play when the stream is
 * requested, so nothing is fetched until the user presses play. The
 * analysis fetch asks for skip_play_count.
 */
import { analyzeWithEssentia, prewarmEssentia, type EssentiaResult } from '../essentiaBpm';
import { LEARN_MIN_CONFIDENCE } from '../learnedTracks';
import { normalizePhase, refineGrid } from '../positionSync';
import type { BeatGrid, MountOptions, MusicSource, PlayerEvent, TrackMeta } from './types';

const API = 'https://api.audius.co/v1';
const SITE = 'https://audius.co';
const FETCH_TIMEOUT_MS = 12_000;
const ANALYZE_TIMEOUT_MS = 25_000;
/** Audius streams 320 kbps MP3 (measured: 40 000 B/s). The first 128 s,
 *  read from byte 0 so the decoded samples share the player's clock; the
 *  tracker takes the middle minute of that (34–94 s), past most intros —
 *  on the first 64 s two of six test tracks gave no usable ticks. */
const ANALYZE_BYTES = 128 * 40_000;
/** The first answer: 20 s from the same place, analysed as soon as they are
 *  here (55 s of the stream) while the rest still loads. On 13 tracks it
 *  gave the grid of the full minute for 11 and declined one. */
const EARLY = { startSec: 34, lenSec: 20 };
const EARLY_BYTES = 55 * 40_000;
/** Share of the tracker's ticks that must sit on the fitted grid. */
const MIN_INLIERS = 0.6;
const EARLY_MIN_INLIERS = 0.8;
const MIN_BPM = 40;
const MAX_BPM = 220;

// ── link parsing ──

const HANDLE_RE = /^[A-Za-z0-9_.]{1,40}$/;
const SLUG_RE = /^[A-Za-z0-9_-]{1,200}$/;
/** First path segments that are site pages, not users. */
const RESERVED_ROOT = new Set([
  'trending', 'explore', 'feed', 'library', 'search', 'settings', 'messages', 'upload',
  'dashboard', 'signin', 'signup', 'signon', 'app', 'legal', 'embed', 'notifications',
  'rewards', 'audio', 'premium', 'purchases', 'payouts', 'developers', 'oauth', 'download',
  'tracks', 'playlists', 'albums', 'remixes', 'favorites', 'history', 'saved', 'account',
  'chat', 'wallet', 'coins', 'sales', 'withdrawals', 'genres', 'moods', 'help', 'api',
]);
/** Second segments that are a user's sub-pages, not a track. */
const USER_PAGES = new Set([
  'tracks', 'albums', 'playlists', 'reposts', 'collectibles', 'supporting',
  'top-supporters', 'followers', 'following', 'mutuals', 'comments', 'remixes', 'related',
  'ai-attributed-tracks', 'playlist', 'album',
]);

/**
 * audius:<handle>/<track-slug>, audius:<handle>/playlist/<slug>,
 * audius:<handle>/album/<slug> for an audius.co link, else null. Audius
 * handles are case-insensitive, so the handle is lower-cased: one track,
 * one id (and one learned grid).
 */
export function parseAudiusUrl(raw: string): string | null {
  let text = raw.trim();
  if (!text) return null;
  if (!/^https?:\/\//i.test(text)) {
    if (!/^(www\.)?audius\.co\//i.test(text)) return null;
    text = `https://${text}`;
  }
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host !== 'audius.co' && host !== 'www.audius.co') return null;
  const segs = u.pathname.split('/').filter(Boolean);
  const [handle, second, third] = segs;
  if (!handle || !HANDLE_RE.test(handle) || RESERVED_ROOT.has(handle.toLowerCase())) return null;
  const h = handle.toLowerCase();
  if (segs.length === 3 && (second === 'playlist' || second === 'album')) {
    return SLUG_RE.test(third) ? `audius:${h}/${second}/${third}` : null;
  }
  if (segs.length !== 2 || !SLUG_RE.test(second) || USER_PAGES.has(second.toLowerCase())) return null;
  return `audius:${h}/${second}`;
}

export function audiusPageUrl(id: string): string {
  return `${SITE}/${id.replace(/^audius:/, '')}`;
}

function isCollectionId(id: string): boolean {
  return /^audius:[^/]+\/(?:playlist|album)\//.test(id);
}

// ── API ──

interface AudiusUser {
  name?: string;
  handle?: string;
}

export interface AudiusTrack {
  id: string;
  title?: string;
  permalink?: string;
  duration?: number;
  bpm?: number | null;
  is_streamable?: boolean;
  is_stream_gated?: boolean;
  user?: AudiusUser;
}

interface AudiusPlaylist {
  id: string;
  playlist_name?: string;
  is_album?: boolean;
  user?: AudiusUser;
}

async function getData<T>(url: string): Promise<T | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: T };
    return json.data ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Track id ("audius:<handle>/<slug>") for an API track object. */
export function audiusTrackKey(t: AudiusTrack): string | null {
  return typeof t.permalink === 'string' && t.permalink.startsWith('/')
    ? parseAudiusUrl(`${SITE}${t.permalink}`)
    : null;
}

/** The catalogue tempo when Audius has one in range (one decimal). */
export function audiusBpm(t: AudiusTrack | null | undefined): number | null {
  const bpm = t?.bpm;
  if (typeof bpm !== 'number' || !Number.isFinite(bpm) || bpm < MIN_BPM || bpm > MAX_BPM) return null;
  return Math.round(bpm * 10) / 10;
}

/** Title + artist. Audius titles are often "Artist - Title" uploads by
 *  the artist themself: the repeated name is dropped from the title. */
export function audiusMeta(t: AudiusTrack): TrackMeta {
  // API JSON is untrusted: anything but a string counts as missing.
  const artist = typeof t.user?.name === 'string' ? t.user.name.trim() : '';
  let title = typeof t.title === 'string' ? t.title.trim() : '';
  const m = title.match(/^(.+?)\s+[-–—]\s+(.+)$/u);
  if (m && artist && m[1].trim().toLowerCase() === artist.toLowerCase()) title = m[2].trim();
  return { title, artist };
}

function playable(t: AudiusTrack): boolean {
  return t.is_streamable !== false && t.is_stream_gated !== true;
}

function streamUrl(trackId: string, extra = ''): string {
  return `${API}/tracks/${encodeURIComponent(trackId)}/stream${extra}`;
}

/** Tracks and playlists by id; a failed lookup is forgotten so a later
 *  Load can retry. */
const trackCache = new Map<string, Promise<AudiusTrack | null>>();
const listCache = new Map<string, Promise<{ list: AudiusPlaylist; tracks: AudiusTrack[] } | null>>();

function resolveTrack(id: string): Promise<AudiusTrack | null> {
  let p = trackCache.get(id);
  if (!p) {
    p = getData<AudiusTrack>(`${API}/resolve?url=${encodeURIComponent(audiusPageUrl(id))}`).then((t) =>
      t && typeof t.id === 'string' ? t : null,
    );
    trackCache.set(id, p);
    void p.then((t) => {
      if (!t) trackCache.delete(id);
    });
  }
  return p;
}

function resolveList(id: string): Promise<{ list: AudiusPlaylist; tracks: AudiusTrack[] } | null> {
  let p = listCache.get(id);
  if (!p) {
    p = (async () => {
      const data = await getData<AudiusPlaylist | AudiusPlaylist[]>(
        `${API}/resolve?url=${encodeURIComponent(audiusPageUrl(id))}`,
      );
      const list = Array.isArray(data) ? data[0] : data;
      if (!list || typeof list.id !== 'string') return null;
      const raw = await getData<unknown>(`${API}/playlists/${encodeURIComponent(list.id)}/tracks`);
      const tracks = Array.isArray(raw) ? (raw as AudiusTrack[]) : [];
      const ok = tracks.filter((t) => t && typeof t.id === 'string' && playable(t));
      // Each track of the list is known now: catalogBpm / learnOffline of
      // a track inside the list need no second resolve.
      for (const t of ok) {
        const key = audiusTrackKey(t);
        if (key && !trackCache.has(key)) trackCache.set(key, Promise.resolve(t));
      }
      return { list, tracks: ok };
    })().catch(() => null);
    listCache.set(id, p);
    void p.then((r) => {
      if (!r) listCache.delete(id);
    });
  }
  return p;
}

/** Read at most `limit` bytes of a response body, then drop the rest.
 *  `onPart` gets a copy of the first `partAt` bytes once they are in. */
async function readUpTo(
  res: Response,
  limit: number,
  partAt: number,
  onPart: (bytes: ArrayBuffer) => void,
): Promise<ArrayBuffer> {
  if (!res.body) return (await res.arrayBuffer()).slice(0, limit);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let partSent = false;
  while (total < limit) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    total += value.length;
    if (!partSent && total >= partAt) {
      partSent = true;
      onPart(join(chunks, partAt));
    }
  }
  if (total >= limit) void reader.cancel().catch(() => {});
  return join(chunks, Math.min(total, limit));
}

/** The first `size` bytes of the chunks, in one buffer. */
function join(chunks: readonly Uint8Array[], size: number): ArrayBuffer {
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, out.length - at);
    out.set(c.subarray(0, take), at);
    at += take;
    if (at >= out.length) break;
  }
  return out.buffer;
}

const decode = (bytes: ArrayBuffer) => new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes);

/** The grid of a track from the beats the tracker heard, or null. */
function gridFrom(r: EssentiaResult | null, catalog: number | null, minInliers: number): BeatGrid | null {
  if (!r) return null;
  // Measured on Audius tracks: essentia's BPM figure is coarse (178.2 for
  // 180, 142.6 for ~142.8) or an octave off, while its ticks sit on the
  // real beats. So the tempo to fit is the catalogue's when Audius has
  // one, the tracker's otherwise, and the grid is fitted to the ticks.
  if (!catalog && (!(r.bpm >= MIN_BPM && r.bpm <= MAX_BPM) || r.confidence < LEARN_MIN_CONFIDENCE)) return null;
  const g = refineGrid(r.ticksMs, 60000 / (catalog ?? r.bpm));
  if (!g || g.inlierRatio < minInliers) return null;
  const bpm = Math.round((60000 / g.intervalMs) * 100) / 100;
  if (!(bpm >= MIN_BPM && bpm <= MAX_BPM)) return null;
  // Folded into the rounded tempo's interval (the learned-track store
  // checks firstBeatMs < 60000/bpm); the rounding moves a beat < 10 ms
  // over a whole track.
  return { bpm, firstBeatMs: normalizePhase(g.firstBeatMs, 60000 / bpm), confidence: g.inlierRatio };
}

// ── player ──

const btnStyle = { flex: 'none' } as const;

/** 75.4 → "1:15". */
function clock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

class AudiusSource implements MusicSource {
  readonly kind = 'audius' as const;
  readonly label = 'Audius';
  private root: HTMLDivElement | null = null;
  private audio: HTMLAudioElement | null = null;
  private titleLink: HTMLAnchorElement | null = null;
  private counter: HTMLSpanElement | null = null;
  private prevBtn: HTMLButtonElement | null = null;
  private nextBtn: HTMLButtonElement | null = null;
  private status: HTMLDivElement | null = null;
  private playBtn: HTMLButtonElement | null = null;
  private seek: HTMLInputElement | null = null;
  private timeEl: HTMLSpanElement | null = null;
  private onEvent: ((e: PlayerEvent) => void) | null = null;
  private currentId: string | null = null;
  private queue: AudiusTrack[] = [];
  private index = 0;
  private waiting = false;
  private learning = new Map<string, Promise<BeatGrid | null>>();

  parseUrl(url: string): string | null {
    return parseAudiusUrl(url);
  }

  isCollection(id: string): boolean {
    return isCollectionId(id);
  }

  pageUrl(id: string): string {
    return audiusPageUrl(id);
  }

  async describe(id: string): Promise<TrackMeta | null> {
    if (isCollectionId(id)) {
      const r = await resolveList(id);
      if (!r) return null;
      const { playlist_name: title, user } = r.list;
      return { title: typeof title === 'string' ? title : '', artist: typeof user?.name === 'string' ? user.name : '' };
    }
    const t = await resolveTrack(id);
    return t ? audiusMeta(t) : null;
  }

  async catalogBpm(id: string): Promise<number | null> {
    if (isCollectionId(id)) return null;
    return audiusBpm(await resolveTrack(id));
  }

  learnOffline(trackId: string, onEarly?: (grid: BeatGrid) => void): Promise<BeatGrid | null> {
    let p = this.learning.get(trackId);
    if (!p) {
      p = this.analyze(trackId, onEarly);
      this.learning.set(trackId, p);
      void p.finally(() => this.learning.delete(trackId));
    }
    return p;
  }

  private async analyze(trackId: string, onEarly?: (grid: BeatGrid) => void): Promise<BeatGrid | null> {
    if (isCollectionId(trackId)) return null;
    const t = await resolveTrack(trackId);
    if (!t || !playable(t)) return null;
    prewarmEssentia();
    const catalog = audiusBpm(t);
    let finished = false;
    const early = async (bytes: ArrayBuffer) => {
      const r = await analyzeWithEssentia(await decode(bytes), EARLY);
      const grid = gridFrom(r, catalog, EARLY_MIN_INLIERS);
      if (grid && !finished) onEarly?.(grid);
    };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ANALYZE_TIMEOUT_MS);
    let bytes: ArrayBuffer;
    try {
      const res = await fetch(streamUrl(t.id, '?skip_play_count=true'), {
        headers: { Range: `bytes=0-${ANALYZE_BYTES - 1}` },
        signal: ctl.signal,
      });
      if (!res.ok) return null;
      bytes = await readUpTo(res, ANALYZE_BYTES, onEarly ? EARLY_BYTES : Infinity, (part) => {
        early(part).catch(() => {}); // the full pass still answers
      });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
    try {
      const r = await analyzeWithEssentia(await decode(bytes));
      return gridFrom(r, catalog, MIN_INLIERS);
    } catch {
      return null;
    } finally {
      finished = true;
    }
  }

  async mount(host: HTMLElement, id: string, opts: MountOptions): Promise<'ready' | 'stale'> {
    this.onEvent = opts.onEvent;
    this.currentId = id;
    this.audio?.pause();
    let tracks: AudiusTrack[];
    let listTitle: string | null = null;
    if (isCollectionId(id)) {
      const r = await resolveList(id);
      if (!opts.isCurrent()) return 'stale';
      if (!r) throw new Error('AUDIUS_NOT_FOUND');
      tracks = r.tracks;
      listTitle = r.list.playlist_name ?? null;
    } else {
      const t = await resolveTrack(id);
      if (!opts.isCurrent()) return 'stale';
      if (!t) throw new Error('AUDIUS_NOT_FOUND');
      tracks = playable(t) ? [t] : [];
    }
    if (!tracks.length) throw new Error('AUDIUS_NOT_STREAMABLE');
    if (!this.root || !host.contains(this.root)) this.build(host);
    this.queue = tracks;
    this.index = 0;
    if (this.root) this.root.dataset.list = listTitle ?? '';
    this.setTrack(0, false);
    return 'ready';
  }

  /** The player: a title line (link back to Audius, required credit for
   *  the artist), prev / next inside a playlist, and a play / seek row in
   *  the app's own colours (the native controls are grey in every theme
   *  and read "0:00 / 0:00" until the first play).
   *  Inline styles: MusicDock.css is part of the first load. */
  private build(host: HTMLElement): void {
    host.innerHTML = '';
    const root = document.createElement('div');
    // The embed host is edge to edge (for iframes): pad like a dock row.
    root.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:0 var(--space-3) var(--space-2);';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';
    const link = document.createElement('a');
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'music-dock-hint';
    link.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const counter = document.createElement('span');
    counter.className = 'music-dock-hint';
    counter.style.flex = 'none';
    const prev = this.navButton('‹', 'Previous track', -1);
    const next = this.navButton('›', 'Next track', 1);
    row.append(link, prev, counter, next);

    const audio = document.createElement('audio');
    audio.preload = 'none';
    audio.style.display = 'none';
    audio.addEventListener('timeupdate', () => {
      this.paint();
      this.emitProgress();
    });
    audio.addEventListener('seeked', () => this.emitProgress());
    for (const ev of ['loadedmetadata', 'durationchange', 'play', 'pause', 'ended']) {
      audio.addEventListener(ev, () => this.paint());
    }

    const controls = document.createElement('div');
    controls.style.cssText = 'display:flex;align-items:center;gap:8px;min-width:0;';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'music-dock-beat-btn';
    playBtn.style.cssText = 'flex:none;min-width:40px;justify-content:center;';
    playBtn.addEventListener('click', () => {
      if (audio.paused) void audio.play().catch(() => {});
      else audio.pause();
    });
    const seek = document.createElement('input');
    seek.type = 'range';
    seek.min = '0';
    seek.step = '0.1';
    seek.value = '0';
    seek.setAttribute('aria-label', 'Position in the track');
    seek.style.cssText = 'flex:1;min-width:0;accent-color:var(--accent-primary);cursor:pointer;';
    seek.addEventListener('input', () => {
      audio.currentTime = Number(seek.value);
      this.paint();
    });
    const timeEl = document.createElement('span');
    timeEl.className = 'music-dock-hint';
    timeEl.style.cssText = 'flex:none;font-variant-numeric:tabular-nums;';
    controls.append(playBtn, seek, timeEl);
    audio.addEventListener('waiting', () => {
      this.waiting = true;
      this.emitProgress();
    });
    audio.addEventListener('playing', () => {
      this.waiting = false;
      this.setStatus('');
      this.onEvent?.({ type: 'play', positionMs: audio.currentTime * 1000 });
      this.emitProgress();
    });
    audio.addEventListener('pause', () => {
      this.onEvent?.({ type: 'pause', positionMs: audio.currentTime * 1000 });
      this.emitProgress();
    });
    audio.addEventListener('ended', () => this.onEnded());
    audio.addEventListener('error', () => {
      if (!audio.getAttribute('src')) return;
      this.waiting = false;
      this.setStatus('Audius could not stream this track (blocked or offline).');
      this.emitProgress();
    });

    const status = document.createElement('div');
    status.className = 'twitch-status twitch-status-error';
    status.style.display = 'none';
    status.setAttribute('role', 'status');

    root.append(row, controls, audio, status);
    host.appendChild(root);
    this.root = root;
    this.audio = audio;
    this.titleLink = link;
    this.counter = counter;
    this.prevBtn = prev;
    this.nextBtn = next;
    this.status = status;
    this.playBtn = playBtn;
    this.seek = seek;
    this.timeEl = timeEl;
    this.paint();
  }

  /** Play / pause icon, seek bar and "1:02 / 3:40". Before the first play
   *  (preload none) the length comes from the catalogue. */
  private paint(): void {
    const audio = this.audio;
    if (!audio || !this.playBtn || !this.seek || !this.timeEl) return;
    const playing = !audio.paused;
    this.playBtn.textContent = playing ? '❚❚' : '▶';
    this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    const known = Number.isFinite(audio.duration) && audio.duration > 0;
    const total = known ? audio.duration : (this.queue[this.index]?.duration ?? 0);
    this.seek.max = String(total || 0);
    this.seek.value = String(Math.min(audio.currentTime, total || audio.currentTime));
    this.seek.disabled = !total;
    this.timeEl.textContent = `${clock(audio.currentTime)} / ${total ? clock(total) : '–:––'}`;
  }

  private navButton(text: string, label: string, step: number): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'music-dock-beat-btn';
    Object.assign(b.style, btnStyle);
    b.textContent = text;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', () => {
      const i = this.index + step;
      if (i < 0 || i >= this.queue.length) return;
      const wasPlaying = !!this.audio && !this.audio.paused;
      this.setTrack(i, wasPlaying);
    });
    return b;
  }

  private setStatus(text: string): void {
    if (!this.status) return;
    this.status.textContent = text;
    this.status.style.display = text ? '' : 'none';
  }

  private setTrack(i: number, autoplay: boolean): void {
    const audio = this.audio;
    const t = this.queue[i];
    if (!audio || !t) return;
    this.index = i;
    this.waiting = false;
    this.setStatus('');
    audio.src = streamUrl(t.id);
    const meta = audiusMeta(t);
    if (this.titleLink) {
      this.titleLink.textContent = `${meta.title || 'Untitled'}${meta.artist ? ` — ${meta.artist}` : ''} · Audius`;
      // Through the parser, so a crafted permalink cannot point off Audius.
      this.titleLink.href = audiusPageUrl(audiusTrackKey(t) ?? this.currentId ?? '');
    }
    const many = this.queue.length > 1;
    for (const el of [this.prevBtn, this.nextBtn, this.counter]) if (el) el.style.display = many ? '' : 'none';
    if (this.counter) this.counter.textContent = `${i + 1}/${this.queue.length}`;
    if (this.prevBtn) this.prevBtn.disabled = i === 0;
    if (this.nextBtn) this.nextBtn.disabled = i >= this.queue.length - 1;
    // A new item starts at 0: the grid re-anchors on the jump.
    this.onEvent?.({ type: 'progress', positionMs: 0, paused: !autoplay });
    this.paint();
    if (autoplay) void audio.play().catch(() => {});
  }

  private onEnded(): void {
    if (this.index < this.queue.length - 1) {
      this.setTrack(this.index + 1, true);
      return;
    }
    this.emitProgress();
    this.onEvent?.({ type: 'end' });
  }

  private emitProgress(): void {
    const audio = this.audio;
    if (!audio) return;
    this.onEvent?.({ type: 'progress', positionMs: audio.currentTime * 1000, paused: this.isPaused() });
  }

  unmount(): void {
    const audio = this.audio;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    this.root?.remove();
    this.root = null;
    this.audio = null;
    this.titleLink = null;
    this.counter = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.status = null;
    this.playBtn = null;
    this.seek = null;
    this.timeEl = null;
    this.onEvent = null;
    this.currentId = null;
    this.queue = [];
    this.index = 0;
    this.waiting = false;
  }

  isMounted(): boolean {
    return this.audio !== null;
  }

  play(): void {
    void this.audio?.play().catch(() => {});
  }

  pause(): void {
    this.audio?.pause();
  }

  positionMs(): number | null {
    return this.audio && this.queue.length ? this.audio.currentTime * 1000 : null;
  }

  isPaused(): boolean {
    const a = this.audio;
    return !a || a.paused || a.ended || this.waiting;
  }

  currentTrackId(): string | null {
    const t = this.queue[this.index];
    return t ? audiusTrackKey(t) : null;
  }

  async nowPlaying(): Promise<TrackMeta | null> {
    const t = this.queue[this.index];
    return t ? audiusMeta(t) : this.currentId ? this.describe(this.currentId) : null;
  }
}

export const audiusSource = new AudiusSource();
