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
