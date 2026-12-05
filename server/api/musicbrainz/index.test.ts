import type { AxiosAdapter } from 'axios';
import axios from 'axios';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, it, mock } from 'node:test';

import MusicBrainz, {
  createMusicBrainzTimingAdapter,
  resolveMusicBrainzEndpointConfig,
} from '@server/api/musicbrainz';
import logger from '@server/logger';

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

  public timeoutForTest() {
    return this.axios.defaults.timeout;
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
    const rest = { ...config };
    delete rest.warning;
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
      maxPendingRequests: 64,
    });
    assert.equal(config.timeoutMs, 5000);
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
      'https://musicbrainz.org.',
      'https://beta.musicbrainz.org.',
      'https://musicbrainz.org..',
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

describe('MusicBrainz client with a configured endpoint', () => {
  const ENV_KEYS = [
    'MUSICBRAINZ_BASE_URL',
    'MUSICBRAINZ_MAX_REQUESTS_PER_SECOND',
    'MUSICBRAINZ_TIMING_LOG',
  ] as const;
  const saved: Record<string, string | undefined> = {};
  const setEnv = (
    values: Partial<Record<(typeof ENV_KEYS)[number], string>>
  ) => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      if (values[key] === undefined) delete process.env[key];
      else process.env[key] = values[key];
    }
  };
  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  const startMirror = async () => {
    const paths: string[] = [];
    const started: number[] = [];
    const server = createServer((request, response) => {
      paths.push(request.url ?? '');
      started.push(Date.now());
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ artists: [] }));
    });
    // Listen and connect by name: the private-address guard works at name
    // resolution, so an address literal would not exercise it.
    await new Promise<void>((resolve) =>
      server.listen(0, 'localhost', resolve)
    );
    const { port } = server.address() as AddressInfo;
    return {
      paths,
      started,
      origin: `http://localhost:${port}`,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    };
  };

  it('sends requests to a mirror on a private address', async () => {
    const mirror = await startMirror();
    try {
      setEnv({ MUSICBRAINZ_BASE_URL: `${mirror.origin}/ws/2` });
      const client = new TestableMusicBrainz();

      assert.deepStrictEqual(await client.requestForTest('/artist'), {
        artists: [],
      });
      assert.deepStrictEqual(mirror.paths, ['/ws/2/artist']);
    } finally {
      await mirror.close();
    }
  });

  it('does not hold a mirror to one request per second', async () => {
    const mirror = await startMirror();
    try {
      setEnv({ MUSICBRAINZ_BASE_URL: mirror.origin });
      const first = new TestableMusicBrainz();
      const second = new TestableMusicBrainz();

      await Promise.all([
        first.requestForTest('/artist'),
        second.requestForTest('/release'),
      ]);

      assert.equal(mirror.started.length, 2);
      assert.ok(Math.abs(mirror.started[1]! - mirror.started[0]!) < 300);
    } finally {
      await mirror.close();
    }
  });

  it('logs queue wait and request time for each request when asked to', async () => {
    const mirror = await startMirror();
    const entries: Record<string, unknown>[] = [];
    mock.method(
      logger,
      'info',
      (message: string, meta?: Record<string, unknown>) => {
        if (message === 'MusicBrainz timing' && meta) entries.push(meta);
        return logger;
      }
    );
    try {
      setEnv({
        MUSICBRAINZ_BASE_URL: mirror.origin,
        MUSICBRAINZ_TIMING_LOG: '1',
      });
      await new TestableMusicBrainz().requestForTest('/artist');

      assert.equal(entries.length, 1);
      assert.equal(entries[0]!.label, 'MusicBrainz');
      assert.equal(entries[0]!.endpoint, '/ws/2/artist');
      assert.equal(entries[0]!.status, 200);
      assert.equal(typeof entries[0]!.queuedMs, 'number');
      assert.ok((entries[0]!.queuedMs as number) >= 0);
      assert.ok((entries[0]!.requestMs as number) >= 0);
    } finally {
      mock.restoreAll();
      await mirror.close();
    }
  });

  it('logs no timing unless asked to', async () => {
    const mirror = await startMirror();
    let timingLines = 0;
    mock.method(logger, 'info', (message: string) => {
      if (message === 'MusicBrainz timing') timingLines += 1;
      return logger;
    });
    try {
      setEnv({ MUSICBRAINZ_BASE_URL: mirror.origin });
      await new TestableMusicBrainz().requestForTest('/artist');
      assert.equal(timingLines, 0);
    } finally {
      mock.restoreAll();
      await mirror.close();
    }
  });

  it('queues a burst of requests to a mirror instead of rejecting them', async () => {
    const mirror = await startMirror();
    try {
      setEnv({ MUSICBRAINZ_BASE_URL: mirror.origin });
      const client = new TestableMusicBrainz();

      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, index) =>
          client.requestForTest(`/artist/${index}`)
        )
      );

      assert.equal(
        results.filter((result) => result.status === 'fulfilled').length,
        20
      );
    } finally {
      await mirror.close();
    }
  });

  it('gives a mirror a shorter timeout than the public service', () => {
    setEnv({ MUSICBRAINZ_BASE_URL: 'http://mb.lan:5800' });
    assert.equal(new TestableMusicBrainz().timeoutForTest(), 5000);
    setEnv({});
    assert.equal(new TestableMusicBrainz().timeoutForTest(), 10000);
  });

  it('warns about an unusable address once, not on every construction', () => {
    const warnings: string[] = [];
    mock.method(logger, 'warn', (message: string) => {
      warnings.push(message);
      return logger;
    });
    try {
      setEnv({ MUSICBRAINZ_BASE_URL: 'not a url' });
      new MusicBrainz();
      new MusicBrainz();
      new MusicBrainz();
      assert.equal(
        warnings.filter((message) => message.includes('MUSICBRAINZ_BASE_URL'))
          .length,
        1
      );
    } finally {
      mock.restoreAll();
    }
  });

  it('paces Wikipedia extracts from the public site when a mirror is in use', async () => {
    const started: number[] = [];
    mock.method(axios, 'get', async () => {
      started.push(Date.now());
      return { data: {} };
    });
    try {
      setEnv({ MUSICBRAINZ_BASE_URL: 'http://mb.lan:5800' });
      const client = new MusicBrainz();
      const artistMbid = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';

      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          client.getArtistWikipediaExtract({ artistMbid })
        )
      );

      // One immediately, one a second later; the rest are skipped rather
      // than queued, and the page renders without the extract.
      assert.deepStrictEqual(results, [null, null, null, null]);
      assert.equal(started.length, 2);
      assert.ok(started[1]! - started[0]! >= 900);
    } finally {
      mock.restoreAll();
    }
  });

  it('keeps the Wikipedia extract on the public site', () => {
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8');
    assert.equal(source.split('https://musicbrainz.org/artist/').length - 1, 1);
  });
});

describe('MusicBrainz timing adapter', () => {
  const response = (config: unknown, status = 200) =>
    ({ config, data: {}, headers: {}, status, statusText: 'OK' }) as never;

  it('reports queue wait and request time separately', async () => {
    const entries: {
      endpoint: string;
      queuedMs: number;
      requestMs: number;
      status: number | 'error';
    }[] = [];
    const adapter = createMusicBrainzTimingAdapter(
      async (config) => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return response(config);
      },
      (entry) => entries.push(entry),
      () => Date.now() - 500
    );

    await adapter({ url: '/artist?query=secret' } as never);

    assert.equal(entries.length, 1);
    assert.equal(entries[0]!.endpoint, '/artist');
    assert.equal(entries[0]!.status, 200);
    assert.ok(entries[0]!.queuedMs >= 450 && entries[0]!.queuedMs < 700);
    assert.ok(entries[0]!.requestMs >= 30 && entries[0]!.requestMs < 300);
  });

  it('reports a failed request and rethrows it', async () => {
    const entries: { status: number | 'error' }[] = [];
    const adapter = createMusicBrainzTimingAdapter(
      async () => {
        throw new Error('connection refused');
      },
      (entry) => entries.push(entry),
      () => undefined
    );

    await assert.rejects(
      adapter({ url: '/artist' } as never),
      /connection refused/
    );
    assert.deepStrictEqual(
      entries.map((entry) => entry.status),
      ['error']
    );
  });
});
