/**
 * Music v1 — one interface for every streaming source the dock can play.
 *
 * A source turns a pasted link into an id, mounts its embed player into a
 * host element and reports playback as events with the position in ms.
 * The dock (and the beat engine behind it) only ever sees this interface,
 * so the board's beat grid works the same for every source: beats sit at
 * firstBeatMs + k·(60000 / bpm) on the PLAYER's clock (see positionSync).
 *
 * Ids are globally unique and carry the source: "spotify:track:<id>",
 * "soundcloud:<user>/<track>", "audius:<handle>/<slug>". They key the BPM
 * memory, the learned-track cache and saved playlists.
 *
 * Two capabilities are optional, because only an open stream allows them
 * (Audius: api.audius.co streams carry CORS headers, Spotify and
 * SoundCloud keep the audio inside their iframes):
 *   catalogBpm  — the source's own tempo for a track, tried before Deezer;
 *   learnOffline — the exact beat from the stream itself, no tab capture.
 */

export type SourceKind = 'spotify' | 'soundcloud' | 'audius';

/** Beat grid on the PLAYER's clock (same shape a learning pass yields). */
export interface BeatGrid {
  bpm: number;
  /** First beat, ms, in [0, 60000/bpm). */
  firstBeatMs: number;
  /** 0..1. */
  confidence: number;
}

export interface TrackMeta {
  title: string;
  artist: string;
}

export type PlayerEvent =
  /** Periodic playback snapshot (Spotify playback_update, SoundCloud
   *  PLAY_PROGRESS / SEEK). The beat grid is driven by these. */
  | { type: 'progress'; positionMs: number; paused: boolean }
  | { type: 'play'; positionMs: number }
  | { type: 'pause'; positionMs: number }
  /** The current item finished. */
  | { type: 'end' };

export interface MountOptions {
  onEvent: (e: PlayerEvent) => void;
  /** Checked after every async step: false means the user loaded
   *  something else meanwhile, and this mount must not touch the page. */
  isCurrent: () => boolean;
}

export interface MusicSource {
  readonly kind: SourceKind;
  /** Name shown in the dock ("Spotify"). */
  readonly label: string;
  /** Canonical id for a link of this source, or null when it is not one. */
  parseUrl(url: string): string | null;
  /** A playlist / album / set: no single track, so no per-track BPM. */
  isCollection(id: string): boolean;
  /** Public page URL for an id (oEmbed, playlists, the input box). */
  pageUrl(id: string): string;
  /** Title + artist WITHOUT the player (oEmbed); null when unknown. */
  describe(id: string): Promise<TrackMeta | null>;

  /** Mount the embed into host, or swap the track when already mounted.
   *  'stale' when isCurrent() turned false during the script load.
   *  Rejects when the player script is blocked or never arrives. */
  mount(host: HTMLElement, id: string, opts: MountOptions): Promise<'ready' | 'stale'>;
  /** Tear the embed down (dock unmount). */
  unmount(): void;
  isMounted(): boolean;
  play(): void;
  pause(): void;
  /** Player position now (extrapolated between events), or null when
   *  nothing has reported yet. */
  positionMs(): number | null;
  isPaused(): boolean;
  /** Id of the item actually playing — a set's current track, not the
   *  set. Null when the source cannot tell (a Spotify playlist). */
  currentTrackId(): string | null;
  /** Title + artist of what is playing, from the player when it knows. */
  nowPlaying(): Promise<TrackMeta | null>;

  /** The source's own BPM for a track id, null when it has none. */
  catalogBpm?(id: string): Promise<number | null>;
  /** Analyse the track's audio straight from the stream (no capture, no
   *  consent dialog) into an exact grid; null when it is not confident.
   *  onEarly may get a first grid from a short stretch, seconds sooner. */
  learnOffline?(trackId: string, onEarly?: (grid: BeatGrid) => void): Promise<BeatGrid | null>;
}

/** Position clock shared by the adapters: last reported position plus the
 *  wall time it was reported at. */
export class PositionClock {
  private pos = 0;
  private at = 0;
  private paused = true;
  private known = false;

  update(positionMs: number, paused: boolean, nowMs: number = performance.now()): void {
    this.pos = positionMs;
    this.at = nowMs;
    this.paused = paused;
    this.known = true;
  }

  setPaused(paused: boolean, nowMs: number = performance.now()): void {
    if (!this.known) return;
    this.pos = this.read(nowMs) ?? this.pos;
    this.at = nowMs;
    this.paused = paused;
  }

  read(nowMs: number = performance.now()): number | null {
    if (!this.known) return null;
    return this.paused ? this.pos : this.pos + (nowMs - this.at);
  }

  isPaused(): boolean {
    return this.paused;
  }

  reset(): void {
    this.pos = 0;
    this.at = 0;
    this.paused = true;
    this.known = false;
  }
}
