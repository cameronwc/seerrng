import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import MusicBrainz, {
  type MusicBrainzEditionRelease,
} from '@server/api/musicbrainz';
import {
  compareTrackLists,
  getMusicVariants,
  labelEdition,
} from '@server/lib/musicVariants';

const GROUP = 'abcdefab-0000-4000-8000-000000000001';
const track = (title: string, position: number) => ({
  disc: 1,
  position,
  title,
});
const edition = (
  id: string,
  title: string,
  titles?: string[]
): MusicBrainzEditionRelease => ({
  id,
  title,
  disambiguation: '',
  date: '2020-01-01',
  country: 'US',
  trackCount: titles?.length ?? 2,
  formats: ['CD'],
  ...(titles ? { tracks: titles.map((name, i) => track(name, i + 1)) } : {}),
});

describe('getMusicVariants', () => {
  afterEach(() => mock.restoreAll());

  it('compares editions from the one release list, with no request per edition', async () => {
    mock.method(MusicBrainz.prototype, 'getReleaseGroupReleases', async () => [
      edition('standard-id', 'Album', ['One', 'Two']),
      edition('deluxe-id', 'Album (Deluxe Edition)', ['One', 'Two', 'Bonus']),
    ]);
    const perEdition = mock.method(
      MusicBrainz.prototype,
      'getReleaseTracks',
      async () => []
    );

    const { variants } = await getMusicVariants(GROUP);

    assert.equal(perEdition.mock.calls.length, 0);
    assert.deepEqual(
      variants.map((variant) => [variant.releaseId, variant.extraTracks]),
      [
        ['standard-id', []],
        ['deluxe-id', ['Bonus']],
      ]
    );
  });

  it('asks for one edition only when the release list came without its tracks', async () => {
    mock.method(MusicBrainz.prototype, 'getReleaseGroupReleases', async () => [
      edition('standard-id', 'Album', ['One', 'Two']),
      edition('deluxe-id', 'Album (Deluxe Edition)'),
    ]);
    const perEdition = mock.method(
      MusicBrainz.prototype,
      'getReleaseTracks',
      async () => [track('One', 1), track('Two', 2), track('Bonus', 3)]
    );

    const { variants } = await getMusicVariants(GROUP);

    assert.deepEqual(
      perEdition.mock.calls.map((call) => call.arguments),
      [[{ releaseId: 'deluxe-id' }]]
    );
    assert.deepEqual(variants[1].extraTracks, ['Bonus']);
  });
});

describe('MusicBrainz.getReleaseGroupReleases', () => {
  afterEach(() => mock.restoreAll());

  it('reads the full edition list when the answer with track lists was cut short', async () => {
    // MusicBrainz returns fewer releases per request when track lists are
    // included (51 of 123 for one large release group)
    const get = mock.method(
      MusicBrainz.prototype as unknown as {
        get: (endpoint: string, config?: unknown) => Promise<unknown>;
      },
      'get',
      async (_endpoint: string, config?: unknown) => {
        const inc = (config as { params: { inc: string } }).params.inc;
        return inc === 'media+recordings'
          ? {
              'release-count': 3,
              releases: [
                {
                  id: 'release-1',
                  title: 'Album',
                  media: [
                    {
                      'track-count': 1,
                      tracks: [{ position: 1, title: 'One' }],
                    },
                  ],
                },
              ],
            }
          : {
              'release-count': 3,
              releases: [
                {
                  id: 'release-1',
                  title: 'Album',
                  media: [{ 'track-count': 1 }],
                },
                {
                  id: 'release-2',
                  title: 'Album',
                  media: [{ 'track-count': 2 }],
                },
                {
                  id: 'release-3',
                  title: 'Album',
                  media: [{ 'track-count': 3 }],
                },
              ],
            };
      }
    );

    const releases = await new MusicBrainz().getReleaseGroupReleases({
      releaseGroupId: GROUP,
    });

    assert.deepEqual(
      get.mock.calls.map(
        (call) => (call.arguments[1] as { params: { inc: string } }).params.inc
      ),
      ['media+recordings', 'media']
    );
    assert.deepEqual(
      releases.map((release) => [release.id, release.tracks?.length]),
      [
        ['release-1', 1],
        ['release-2', undefined],
        ['release-3', undefined],
      ]
    );
  });

  it('asks for the track lists with the releases and returns them', async () => {
    const get = mock.method(
      MusicBrainz.prototype as unknown as {
        get: (endpoint: string, config?: unknown) => Promise<unknown>;
      },
      'get',
      async () => ({
        releases: [
          {
            id: 'release-1',
            title: 'Album',
            media: [
              {
                format: 'CD',
                'track-count': 2,
                tracks: [
                  { position: 1, title: 'One', length: 1000 },
                  { position: 2, title: 'Two' },
                ],
              },
            ],
          },
          { id: 'release-2', title: 'Album', media: [{ 'track-count': 3 }] },
        ],
      })
    );

    const releases = await new MusicBrainz().getReleaseGroupReleases({
      releaseGroupId: GROUP,
    });

    const config = get.mock.calls[0].arguments[1] as {
      params: { inc: string };
    };
    assert.equal(config.params.inc, 'media+recordings');
    assert.deepEqual(releases[0].tracks, [
      { disc: 1, position: 1, title: 'One', lengthMs: 1000 },
      { disc: 1, position: 2, title: 'Two', lengthMs: undefined },
    ]);
    assert.equal(releases[0].trackCount, 2);
    // no track list in the answer: left for a per-release request
    assert.equal(releases[1].tracks, undefined);
    assert.equal(releases[1].trackCount, 3);
  });
});

describe('music edition labels', () => {
  it('reads edition markers from the release text', () => {
    assert.equal(labelEdition('Album (Deluxe Edition)').kind, 'deluxe');
    assert.equal(labelEdition('Album', '2011 remaster').kind, 'remaster');
    assert.equal(labelEdition('Album', '20th anniversary').kind, 'anniversary');
    assert.equal(labelEdition('Album').kind, 'other');
  });
});

describe('track comparison', () => {
  it('lists real additions and omissions ignoring case and punctuation', () => {
    const diff = compareTrackLists(
      ['One', 'Two', 'Three!'],
      ['one', 'Two', 'Bonus Track', 'Another Bonus']
    );
    assert.deepEqual(diff.extra, ['Bonus Track', 'Another Bonus']);
    assert.deepEqual(diff.missing, ['Three!']);
  });
});
