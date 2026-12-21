/**
 * Music v1 — the source registry. A pasted link picks its own source:
 * resolveUrl() asks every adapter in turn, the first that recognises the
 * link wins. A new source = one adapter + one line here.
 */
import { deezerBpm, lookupBpmWith, type AnalyzedTrack, type AutoBpmResult } from '../autoBpm';
import { audiusSource } from './audius';
import { soundCloudSource } from './soundcloud';
import { spotifySource } from './spotify';
import type { MusicSource, SourceKind } from './types';

export type { MusicSource, SourceKind, PlayerEvent, TrackMeta } from './types';

export const SOURCES: readonly MusicSource[] = [spotifySource, soundCloudSource, audiusSource];

export interface ResolvedUrl {
  source: MusicSource;
  /** Globally unique id, e.g. "spotify:track:…". */
  id: string;
}

export function resolveUrl(url: string): ResolvedUrl | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  for (const source of SOURCES) {
    const id = source.parseUrl(trimmed);
    if (id) return { source, id };
  }
  return null;
}

/** The source an id belongs to ("spotify:…" → Spotify). */
export function sourceOfId(id: string): MusicSource | null {
  const kind = id.slice(0, id.indexOf(':')) as SourceKind;
  return SOURCES.find((s) => s.kind === kind) ?? null;
}

/** BPM for any source's id (cached per id): the source's own catalogue
 *  tempo when it has one (Audius), else oEmbed → Deezer. */
export function lookupBpmForId(id: string): Promise<AutoBpmResult | null> {
  const source = sourceOfId(id);
  if (!source) return Promise.resolve(null);
  const own = source.catalogBpm?.bind(source);
  return lookupBpmWith(id, () => source.describe(id), own ? () => own(id) : undefined);
}

/**
 * SP-5 — pre-analyze one track for a saved playlist: title from the
 * source's oEmbed, BPM from Deezer. Null only when the link does not
 * resolve at all (callers drop dead links); a resolved track with no BPM
 * comes back as { title, bpm: null }.
 */
export async function analyzeUrl(url: string): Promise<(AnalyzedTrack & { id: string }) | null> {
  const hit = resolveUrl(url);
  if (!hit) return null;
  const meta = await hit.source.describe(hit.id);
  if (!meta) return null;
  const title = meta.artist ? `${meta.title} — ${meta.artist}` : meta.title;
  const bpm = (await hit.source.catalogBpm?.(hit.id)) ?? (await deezerBpm(meta.title, meta.artist));
  return { id: hit.id, title, bpm };
}
