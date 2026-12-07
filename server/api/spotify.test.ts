import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import SpotifyAPI, { parseSpotifyPlaylistUrl } from './spotify';

describe('parseSpotifyPlaylistUrl', () => {
  it('accepts Spotify playlist URLs and URIs', () => {
    assert.deepEqual(
      parseSpotifyPlaylistUrl(
        'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=ignored'
      ),
      {
        id: '37i9dQZF1DXcBWIGoYBM5M',
        url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
      }
    );
    assert.deepEqual(parseSpotifyPlaylistUrl('spotify:playlist:abc123'), {
      id: 'abc123',
      url: 'https://open.spotify.com/playlist/abc123',
    });
  });

  it('rejects non-Spotify playlist URLs', () => {
    assert.equal(
      parseSpotifyPlaylistUrl('https://example.com/playlist/abc123'),
      undefined
    );
    assert.equal(
      parseSpotifyPlaylistUrl('https://open.spotify.com/album/abc123'),
      undefined
    );
  });
});

const playlistTrack = (name: string) => ({
  name,
  artists: [{ name: 'Daft Punk' }],
  album: {
    id: 'album-id',
    name: 'Discovery',
    release_date: '2001-03-12',
    images: [{ url: 'https://i.scdn.co/image/cover' }],
    external_urls: { spotify: 'https://open.spotify.com/album/album-id' },
  },
});

const readPlaylist = async (items: unknown[]) => {
  const api = new SpotifyAPI('token');
  (api as unknown as { get: (path: string) => Promise<unknown> }).get = async (
    path
  ) =>
    path.endsWith('/items')
      ? { items, next: null }
      : { name: 'Wubwub', external_urls: {} };
  return api.getPlaylistItems({
    id: 'abc123',
    url: 'https://open.spotify.com/playlist/abc123',
  });
};

describe('SpotifyAPI.getPlaylistItems', () => {
  it('reads tracks from the item field Spotify sends since February 2026', async () => {
    const playlist = await readPlaylist([
      {
        added_at: '2026-01-01T00:00:00Z',
        item: playlistTrack('One More Time'),
      },
      { added_at: '2026-01-01T00:00:00Z', item: playlistTrack('Aerodynamic') },
    ]);

    assert.deepEqual(
      playlist.tracks.map((track) => track.title),
      ['One More Time', 'Aerodynamic']
    );
    assert.equal(playlist.tracks[0].albumTitle, 'Discovery');
    assert.deepEqual(playlist.tracks[0].artists, ['Daft Punk']);
  });

  it('still reads tracks from the older track field', async () => {
    const playlist = await readPlaylist([
      { track: playlistTrack('One More Time') },
    ]);

    assert.deepEqual(
      playlist.tracks.map((track) => track.title),
      ['One More Time']
    );
  });

  it('skips entries that carry no track', async () => {
    const playlist = await readPlaylist([
      { item: null, track: null },
      { item: playlistTrack('One More Time') },
    ]);

    assert.equal(playlist.tracks.length, 1);
  });
});
