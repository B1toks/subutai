import { afterEach, describe, expect, it, vi } from 'vitest';
import { audiusBpm, audiusMeta, audiusPageUrl, audiusTrackKey, parseAudiusUrl } from './audius';
import { lookupBpmForId, resolveUrl, sourceOfId } from './index';
import { LOCAL_KEYS, setLocalDataBackend } from '../../../infra/localData';
import { memoryStorage } from '../../../infra/fakes/memoryStorage';
import { loadPlaylists } from '../playlists';

describe('Audius parseUrl', () => {
  it('reads tracks, playlists and albums, handle lower-cased', () => {
    expect(parseAudiusUrl('https://audius.co/FerBronckers/fer-bronckers-doomsday')).toBe(
      'audius:ferbronckers/fer-bronckers-doomsday',
    );
    expect(parseAudiusUrl('https://audius.co/SynthetiKaos/playlist/protokoll-180')).toBe(
      'audius:synthetikaos/playlist/protokoll-180',
    );
    expect(parseAudiusUrl('https://audius.co/someone/album/first-light')).toBe('audius:someone/album/first-light');
  });

  it('accepts www., no scheme, query strings and a trailing slash', () => {
    expect(parseAudiusUrl('www.audius.co/a.b_c/track-1?ref=share')).toBe('audius:a.b_c/track-1');
    expect(parseAudiusUrl('audius.co/user/track-1/')).toBe('audius:user/track-1');
    expect(parseAudiusUrl('  https://www.audius.co/user/track-1#t  ')).toBe('audius:user/track-1');
  });

  it('rejects site pages, user sub-pages and other sites', () => {
    expect(parseAudiusUrl('https://audius.co/trending')).toBeNull();
    expect(parseAudiusUrl('https://audius.co/explore/genres')).toBeNull();
    expect(parseAudiusUrl('https://audius.co/someone')).toBeNull();
    expect(parseAudiusUrl('https://audius.co/someone/reposts')).toBeNull();
    expect(parseAudiusUrl('https://audius.co/someone/playlist')).toBeNull();
    expect(parseAudiusUrl('https://audius.co/someone/playlist/a/b')).toBeNull();
    expect(parseAudiusUrl('https://audius.co/embed/track/abc')).toBeNull();
    expect(parseAudiusUrl('https://evil.example/audius.co/a/b')).toBeNull();
    expect(parseAudiusUrl('https://soundcloud.com/forss/flickermood')).toBeNull();
    expect(parseAudiusUrl('https://audius.co/user/träck')).toBeNull();
  });

  it('is picked by the registry and round-trips to a page URL', () => {
    const hit = resolveUrl('https://audius.co/FerBronckers/fer-bronckers-doomsday');
    expect(hit?.source.kind).toBe('audius');
    expect(sourceOfId('audius:ferbronckers/fer-bronckers-doomsday')?.label).toBe('Audius');
    expect(audiusPageUrl('audius:ferbronckers/fer-bronckers-doomsday')).toBe(
      'https://audius.co/ferbronckers/fer-bronckers-doomsday',
    );
    expect(hit?.source.isCollection('audius:x/playlist/y')).toBe(true);
    expect(hit?.source.isCollection('audius:x/album/y')).toBe(true);
    expect(hit?.source.isCollection('audius:x/playlist-mix')).toBe(false);
  });
});

describe('Audius track fields', () => {
  it('keys a track by its permalink', () => {
    expect(audiusTrackKey({ id: 'vjjmm6K', permalink: '/FerBronckers/fer-bronckers-doomsday' })).toBe(
      'audius:ferbronckers/fer-bronckers-doomsday',
    );
    expect(audiusTrackKey({ id: 'x' })).toBeNull();
    // A crafted permalink cannot leave audius.co.
    expect(audiusTrackKey({ id: 'x', permalink: '@evil.example/x' })).toBeNull();
    expect(audiusTrackKey({ id: 'x', permalink: '.evil.example/x' })).toBeNull();
    expect(audiusTrackKey({ id: 'x', permalink: '//evil.example/a/b' })).toBeNull();
  });

  it('keeps a catalogue BPM only in range, one decimal', () => {
    expect(audiusBpm({ id: 'a', bpm: 143 })).toBe(143);
    expect(audiusBpm({ id: 'a', bpm: 179.94 })).toBe(179.9);
    expect(audiusBpm({ id: 'a', bpm: 0 })).toBeNull();
    expect(audiusBpm({ id: 'a', bpm: 999 })).toBeNull();
    expect(audiusBpm({ id: 'a', bpm: null })).toBeNull();
    expect(audiusBpm(null)).toBeNull();
  });

  it('title + artist from the track and its user', () => {
    expect(audiusMeta({ id: 'a', title: ' Doomsday ', user: { name: 'Fer Bronckers' } })).toEqual({
      title: 'Doomsday',
      artist: 'Fer Bronckers',
    });
    expect(audiusMeta({ id: 'a', title: 'Fer Bronckers - Doomsday', user: { name: 'Fer Bronckers' } })).toEqual({
      title: 'Doomsday',
      artist: 'Fer Bronckers',
    });
    // Another artist in front stays: it is a credit, not a repeat.
    expect(audiusMeta({ id: 'a', title: 'Guest - Song', user: { name: 'Label' } }).title).toBe('Guest - Song');
    // Untrusted JSON: a non-string field is treated as missing, not a crash.
    expect(audiusMeta({ id: 'a', title: 42, user: { name: {} } } as never)).toEqual({ title: '', artist: '' });
  });
});

describe('Audius BPM lookup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses the catalogue BPM and never asks Deezer', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        return new Response(
          JSON.stringify({
            data: { id: 'T1', title: 'Song', permalink: '/u/song-x', bpm: 128, user: { name: 'Artist' } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );
    const r = await lookupBpmForId('audius:u/song-x');
    expect(r?.bpm).toBe(128);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe(
      'https://api.audius.co/v1/resolve?url=' + encodeURIComponent('https://audius.co/u/song-x'),
    );
  });
});

describe('saved playlists keep Audius tracks', () => {
  afterEach(() => setLocalDataBackend(null));

  it('accepts audius ids and still drops malformed ones', () => {
    const store = memoryStorage();
    setLocalDataBackend(store);
    const track = (uri: string) => ({ url: 'https://audius.co/x', uri, title: 't', bpm: 128 });
    store.setItem(
      LOCAL_KEYS.playlists,
      JSON.stringify([
        {
          id: 'p1',
          name: 'Mix',
          createdAt: 1,
          tracks: [
            track('audius:ferbronckers/fer-bronckers-doomsday'),
            track('audius:synthetikaos/playlist/protokoll-180'),
            track('audius:Upper/not-normalised'),
            track('audius:x/y/z'),
            track('audius:<script>/x'),
          ],
        },
      ]),
    );
    expect(loadPlaylists()[0].tracks.map((t) => t.uri)).toEqual([
      'audius:ferbronckers/fer-bronckers-doomsday',
      'audius:synthetikaos/playlist/protokoll-180',
    ]);
  });
});
