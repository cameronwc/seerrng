import type { AxiosAdapter } from 'axios';
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import MusicBrainz, {
  resolveMusicBrainzEndpointConfig,
} from '@server/api/musicbrainz';

const mockMusicBrainzGet = (
  implementation: (...args: unknown[]) => Promise<unknown>
) =>
  (
    mock.method as (
      object: object,
      methodName: string,
      implementation: (...args: unknown[]) => Promise<unknown>
    ) => {
      mock: { callCount: () => number; calls: { arguments: unknown[] }[] };
    }
  )(MusicBrainz.prototype, 'get', implementation);

class TestableMusicBrainz extends MusicBrainz {
  public setAdapter(adapter: AxiosAdapter) {
    this.axios.defaults.adapter = adapter;
  }

  public requestForTest(endpoint: string) {
    return this.get(endpoint, undefined, 0);
  }
}

describe('MusicBrainz connection test', () => {
  afterEach(() => mock.restoreAll());

  it('performs an uncached search and verifies the returned MusicBrainz ID', async () => {
    const calls: unknown[][] = [];
    const get = mockMusicBrainzGet(async (...args) => {
      calls.push(args);
      return {
        artists: [
          {
            id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711',
            name: 'Radiohead',
          },
        ],
      };
    });

    await new MusicBrainz().testConnection();

    assert.strictEqual(get.mock.callCount(), 1);
    assert.strictEqual(calls[0]?.[0], '/artist');
    assert.deepStrictEqual(calls[0]?.[1], {
      params: { query: 'artist:Radiohead', fmt: 'json', limit: 1 },
      timeout: 8000,
    });
    assert.strictEqual(calls[0]?.[2], 0);
  });

  it('rejects a successful HTTP response without a valid MusicBrainz result', async () => {
    mockMusicBrainzGet(async () => ({
      artists: [{ id: 'not-an-id', name: '' }],
    }));

    await assert.rejects(
      new MusicBrainz().testConnection(),
      /MusicBrainz connection test failed/
    );
  });
});

describe('MusicBrainz process-wide request budget', () => {
  it('limits requests across separately constructed clients', async () => {
    const started: number[] = [];
    const adapter: AxiosAdapter = async (config) => {
      started.push(Date.now());
      return {
        config,
        data: { artists: [] },
        headers: {},
        status: 200,
        statusText: 'OK',
      };
    };
    const first = new TestableMusicBrainz();
    const second = new TestableMusicBrainz();
    first.setAdapter(adapter);
    second.setAdapter(adapter);

    await Promise.all([
      first.requestForTest('/artist'),
      second.requestForTest('/release'),
    ]);

    assert.equal(started.length, 2);
    assert.ok(started[1]! - started[0]! >= 900);
  });
});

describe('MusicBrainz endpoint configuration', () => {
  const PUBLIC = {
    baseUrl: 'https://musicbrainz.org/ws/2',
    isPublicService: true,
    allowPrivateAddresses: false,
    sharedRateLimit: {
      key: 'musicbrainz:public-api',
      limits: [{ maxRequests: 1, perMilliseconds: 1000 }],
    },
  };
  const withoutWarning = (
    config: ReturnType<typeof resolveMusicBrainzEndpointConfig>
  ) => {
    const { warning: _warning, ...rest } = config;
    return rest;
  };

  it('defaults to the public service at one request per second', () => {
    assert.deepStrictEqual(resolveMusicBrainzEndpointConfig({}), PUBLIC);
  });

  it('uses a custom host with the default custom rate', () => {
    const config = resolveMusicBrainzEndpointConfig({
      MUSICBRAINZ_BASE_URL: 'http://192.168.2.100:5800/ws/2',
    });
    assert.equal(config.baseUrl, 'http://192.168.2.100:5800/ws/2');
    assert.equal(config.isPublicService, false);
    assert.equal(config.allowPrivateAddresses, true);
    assert.deepStrictEqual(config.sharedRateLimit, {
      key: 'musicbrainz:custom:http://192.168.2.100:5800',
      limits: [{ maxRequests: 50, perMilliseconds: 1000 }],
    });
    assert.equal(config.warning, undefined);
  });

  it('normalises the path of a custom address', () => {
    for (const value of [
      'http://mb.lan:5800',
      'http://mb.lan:5800/',
      'http://mb.lan:5800/ws/2/',
    ]) {
      assert.equal(
        resolveMusicBrainzEndpointConfig({ MUSICBRAINZ_BASE_URL: value })
          .baseUrl,
        'http://mb.lan:5800/ws/2'
      );
    }
  });

  it('honours a custom rate for a custom host', () => {
    assert.equal(
      resolveMusicBrainzEndpointConfig({
        MUSICBRAINZ_BASE_URL: 'http://mb.lan:5800',
        MUSICBRAINZ_MAX_REQUESTS_PER_SECOND: '200',
      }).sharedRateLimit.limits[0]!.maxRequests,
      200
    );
  });

  it('never raises the rate for the public service', () => {
    for (const host of [
      'https://musicbrainz.org/ws/2',
      'https://beta.musicbrainz.org/ws/2',
      'https://MusicBrainz.org',
    ]) {
      const config = resolveMusicBrainzEndpointConfig({
        MUSICBRAINZ_BASE_URL: host,
        MUSICBRAINZ_MAX_REQUESTS_PER_SECOND: '200',
      });
      assert.equal(config.isPublicService, true);
      assert.equal(config.allowPrivateAddresses, false);
      assert.deepStrictEqual(config.sharedRateLimit, PUBLIC.sharedRateLimit);
    }
  });

  it('ignores an unusable rate', () => {
    for (const value of ['0', '-5', 'abc', '1.5', '', '1001']) {
      assert.equal(
        resolveMusicBrainzEndpointConfig({
          MUSICBRAINZ_BASE_URL: 'http://mb.lan:5800',
          MUSICBRAINZ_MAX_REQUESTS_PER_SECOND: value,
        }).sharedRateLimit.limits[0]!.maxRequests,
        50
      );
    }
  });

  it('falls back to the public service with a warning on an unusable address', () => {
    for (const value of [
      'not a url',
      'ftp://mb.lan/ws/2',
      'http://user:pw@mb.lan:5800/ws/2',
    ]) {
      const config = resolveMusicBrainzEndpointConfig({
        MUSICBRAINZ_BASE_URL: value,
      });
      assert.deepStrictEqual(withoutWarning(config), PUBLIC);
      assert.match(config.warning ?? '', /MUSICBRAINZ_BASE_URL/);
    }
  });

  it('treats a blank address as unset', () => {
    assert.deepStrictEqual(
      resolveMusicBrainzEndpointConfig({ MUSICBRAINZ_BASE_URL: '   ' }),
      PUBLIC
    );
  });
});
