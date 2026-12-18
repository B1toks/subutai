import { describe, expect, it } from 'vitest';
import { resolveUrl, sourceOfId } from './index';
import { soundCloudMeta, soundCloudPageUrl, soundCloudSource } from './soundcloud';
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

describe('SoundCloud parseUrl', () => {
  const parse = (u: string) => soundCloudSource.parseUrl(u);

  it('reads track and set links into soundcloud:<path>', () => {
    expect(parse('https://soundcloud.com/forss/flickermood')).toBe('soundcloud:forss/flickermood');
    expect(parse('https://www.soundcloud.com/forss/flickermood?in=x/sets/y&utm_source=clipboard')).toBe(
      'soundcloud:forss/flickermood',
    );
    expect(parse('https://m.soundcloud.com/forss/flickermood')).toBe('soundcloud:forss/flickermood');
    expect(parse('soundcloud.com/forss/flickermood')).toBe('soundcloud:forss/flickermood');
    expect(parse('https://soundcloud.com/forss/sets/soulhack')).toBe('soundcloud:forss/sets/soulhack');
  });

  it('keeps private-share secrets, short links and api links', () => {
    expect(parse('https://soundcloud.com/user-1/demo-take/s-AbC123')).toBe('soundcloud:user-1/demo-take/s-AbC123');
    expect(parse('https://soundcloud.com/user-1/sets/demos/s-XyZ9')).toBe('soundcloud:user-1/sets/demos/s-XyZ9');
    expect(parse('https://on.soundcloud.com/aBc12XyZ')).toBe('soundcloud:@on/aBc12XyZ');
    expect(parse('https://api.soundcloud.com/tracks/293')).toBe('soundcloud:@api/tracks/293');
  });

  it('unwraps an embed player link', () => {
    const embed =
      'https://w.soundcloud.com/player/?url=' +
      encodeURIComponent('https://soundcloud.com/forss/flickermood') +
      '&auto_play=false';
    expect(parse(embed)).toBe('soundcloud:forss/flickermood');
  });

  it('rejects profiles, site pages, user sub-pages and other sites', () => {
    expect(parse('https://soundcloud.com/forss')).toBeNull();
    expect(parse('https://soundcloud.com/forss/likes')).toBeNull();
    expect(parse('https://soundcloud.com/forss/tracks')).toBeNull();
    expect(parse('https://soundcloud.com/forss/sets')).toBeNull();
    expect(parse('https://soundcloud.com/discover/sets/charts-top')).toBeNull();
    expect(parse('https://soundcloud.com/search/sounds?q=x')).toBeNull();
    expect(parse('https://soundcloud.com/forss/flickermood/not-a-secret')).toBeNull();
    expect(parse('https://soundcloud.com.evil.example/forss/flickermood')).toBeNull();
    expect(parse('https://evil.example/soundcloud.com/forss/flickermood')).toBeNull();
    expect(parse('https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC')).toBeNull();
    expect(parse('javascript:alert(1)//soundcloud.com/a/b')).toBeNull();
  });

  it('round-trips ids to page URLs and knows sets', () => {
    expect(soundCloudPageUrl('soundcloud:forss/flickermood')).toBe('https://soundcloud.com/forss/flickermood');
    expect(soundCloudPageUrl('soundcloud:@on/aBc')).toBe('https://on.soundcloud.com/aBc');
    expect(soundCloudPageUrl('soundcloud:@api/tracks/293')).toBe('https://api.soundcloud.com/tracks/293');
    expect(soundCloudSource.isCollection('soundcloud:forss/sets/soulhack')).toBe(true);
    expect(soundCloudSource.isCollection('soundcloud:forss/flickermood')).toBe(false);
  });

  it('is picked by resolveUrl', () => {
    expect(resolveUrl('https://soundcloud.com/forss/flickermood')?.source.kind).toBe('soundcloud');
    expect(sourceOfId('soundcloud:forss/flickermood')?.kind).toBe('soundcloud');
  });
});

describe('soundCloudMeta', () => {
  it('drops the oEmbed " by <uploader>" suffix', () => {
    expect(soundCloudMeta('Flickermood by Forss', 'Forss')).toEqual({ title: 'Flickermood', artist: 'Forss' });
  });
  it('splits "Artist - Title" uploads', () => {
    expect(soundCloudMeta('Daft Punk - Around The World', 'some-label')).toEqual({
      title: 'Around The World',
      artist: 'Daft Punk',
    });
  });
  it('prefers publisher metadata', () => {
    expect(soundCloudMeta('Around The World', 'label', 'Daft Punk')).toEqual({
      title: 'Around The World',
      artist: 'Daft Punk',
    });
  });
});
