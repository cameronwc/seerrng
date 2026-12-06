import assert from 'node:assert/strict';
import test from 'node:test';
import {
  musicFormatServices,
  musicServiceQuality,
} from '../src/musicFormatServices.ts';

const service = (id, name, extra = {}) => ({
  id,
  name,
  isDefault: false,
  backendType: 'lidarr',
  ...extra,
});

test('a service is MP3 or FLAC by its label, or by its name', () => {
  assert.equal(
    musicServiceQuality(service(1, 'Lidarr', { musicQuality: 'flac' })),
    'flac'
  );
  assert.equal(musicServiceQuality(service(1, 'Lidarr Lossless')), 'flac');
  assert.equal(musicServiceQuality(service(1, 'Lidarr MP3')), 'mp3');
  assert.equal(musicServiceQuality(service(1, 'Lidarr')), undefined);
});

test('labelled services answer only their own format', () => {
  const services = [service(1, 'Lidarr MP3'), service(2, 'Lidarr FLAC')];

  assert.deepEqual(musicFormatServices(services, 'mp3'), {
    options: [services[0]],
    anyQuality: false,
  });
  assert.deepEqual(musicFormatServices(services, 'flac'), {
    options: [services[1]],
    anyQuality: false,
  });
});

test('one labelled service leaves the other format without a service', () => {
  const services = [service(1, 'Lidarr MP3'), service(2, 'Spare')];

  assert.deepEqual(musicFormatServices(services, 'flac').options, []);
});

test('with no labelled service, both formats use the standard music service', () => {
  // one Lidarr named "Lidarr" with the profile "Any": both buttons request
  // through it, with its own profile
  const services = [
    service(1, 'Lidarr', { isDefault: true }),
    service(2, 'Second Lidarr'),
  ];

  for (const quality of ['mp3', 'flac']) {
    assert.deepEqual(musicFormatServices(services, quality), {
      options: services,
      anyQuality: true,
    });
  }
});

test('with no service at all, neither format has one', () => {
  assert.deepEqual(musicFormatServices([], 'mp3'), {
    options: [],
    anyQuality: false,
  });
});

// the request body
const { musicRequestBody } = await import('../src/musicFormatServices.ts');

test('an album request from someone who cannot choose options is just the album and the service', () => {
  assert.deepEqual(
    musicRequestBody({
      albumId: 'album-id',
      serverId: 0,
      canChoose: false,
      options: { profileId: 9 },
    }),
    { mediaType: 'music', mediaId: 'album-id', serverId: 0 }
  );
});

test('an album request carries the chosen options but never requesterSelectedOptions', () => {
  // the server accepts requesterSelectedOptions for movies and TV only, and
  // refused every album request that carried it
  const body = musicRequestBody({
    albumId: 'album-id',
    serverId: 0,
    canChoose: true,
    options: {
      serverId: 0,
      profileId: 1,
      metadataProfileId: 1,
      rootFolder: '/data/media/music',
      tags: [3],
      requesterSelectedOptions: {
        tags: true,
        profile: true,
        rootFolder: true,
        metadataProfile: true,
      },
    },
  });

  assert.deepEqual(body, {
    mediaType: 'music',
    mediaId: 'album-id',
    serverId: 0,
    profileId: 1,
    metadataProfileId: 1,
    rootFolder: '/data/media/music',
    tags: [3],
  });
});

test("an album request falls back to the button's service when none was chosen", () => {
  assert.equal(
    musicRequestBody({
      albumId: 'a',
      serverId: 4,
      canChoose: true,
      options: {},
    }).serverId,
    4
  );
});
