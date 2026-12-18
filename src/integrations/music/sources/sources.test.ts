import { describe, expect, it } from 'vitest';
import { resolveUrl, sourceOfId } from './index';
import { spotifySource } from './spotify';
import { PositionClock } from './types';

describe('Spotify parseUrl', () => {
  const parse = (u: string) => spotifySource.parseUrl(u);

  it('reads tracks, playlists and albums into spotify:<type>:<id>', () => {
    expect(parse('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')).toBe('spotify:track:4uLU6hMCjMI75M1A2tKUQC');
    expect(parse('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M')).toBe('spotify:playlist:37i9dQZF1DXcBWIGoYBM5M');
    expect(parse('https://open.spotify.com/album/1DFixLWuPkv3KT3TnV35m3')).toBe('spotify:album:1DFixLWuPkv3KT3TnV35m3');
  });

  it('ignores tracking params and the /embed/ form', () => {
    expect(parse('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC?si=abc123&utm_source=x')).toBe(
      'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
    );
    expect(parse('https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC')).toBe('spotify:track:4uLU6hMCjMI75M1A2tKUQC');
  });

  it('rejects other Spotify pages and other sites', () => {
    expect(parse('https://open.spotify.com/artist/0OdUWJ0sBjDrqHygGUXeCF')).toBeNull();
    expect(parse('https://open.spotify.com/')).toBeNull();
    expect(parse('https://soundcloud.com/forss/flickermood')).toBeNull();
    expect(parse('not a url')).toBeNull();
  });

  it('knows collections and page URLs', () => {
    expect(spotifySource.isCollection('spotify:track:abc')).toBe(false);
    expect(spotifySource.isCollection('spotify:playlist:abc')).toBe(true);
    expect(spotifySource.pageUrl('spotify:album:xyz')).toBe('https://open.spotify.com/album/xyz');
  });
});

describe('resolveUrl', () => {
  it('picks the source from the pasted link', () => {
    const hit = resolveUrl('  https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC  ');
    expect(hit?.source.kind).toBe('spotify');
    expect(hit?.id).toBe('spotify:track:4uLU6hMCjMI75M1A2tKUQC');
    expect(resolveUrl('')).toBeNull();
    expect(resolveUrl('https://example.com/track/1')).toBeNull();
  });

  it('maps an id back to its source', () => {
    expect(sourceOfId('spotify:track:abc')?.kind).toBe('spotify');
    expect(sourceOfId('nope:1')).toBeNull();
  });
});

describe('PositionClock', () => {
  it('extrapolates while playing and freezes while paused', () => {
    const c = new PositionClock();
    expect(c.read(0)).toBeNull();
    c.update(10_000, false, 1_000);
    expect(c.read(1_500)).toBe(10_500);
    c.setPaused(true, 2_000);
    expect(c.read(9_000)).toBe(11_000);
    c.update(11_000, false, 9_000);
    expect(c.read(9_250)).toBe(11_250);
  });
});
