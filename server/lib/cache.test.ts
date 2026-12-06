import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';

import { Cache, estimateCacheEntryBytes, type CacheSnapshot } from './cache';

describe('Cache', () => {
  it('evicts the least recently set key when its key cap is exceeded', () => {
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      maxKeys: 2,
    });

    cache.data.set('first', 1);
    cache.data.set('second', 2);
    cache.data.set('first', 3);
    cache.data.set('third', 4);

    assert.deepStrictEqual(cache.data.keys().sort(), ['first', 'third']);
    assert.strictEqual(cache.data.get('first'), 3);
    assert.strictEqual(cache.data.get('second'), undefined);
  });

  it('forgets key order when the cache is flushed', () => {
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      maxKeys: 1,
    });

    cache.data.set('first', 1);
    cache.flush();
    cache.data.set('second', 2);

    assert.deepStrictEqual(cache.data.keys(), ['second']);
  });

  it('evicts entries before exceeding the byte cap', () => {
    const firstValue = 'x'.repeat(64);
    const secondValue = 'y'.repeat(64);
    const maxBytes = Math.max(
      estimateCacheEntryBytes('first', firstValue),
      estimateCacheEntryBytes('second', secondValue)
    );
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      maxBytes,
    });

    cache.data.set('first', firstValue);
    cache.data.set('second', secondValue);

    assert.deepStrictEqual(cache.data.keys(), ['second']);
  });

  it('reclaims replaced and deleted entry bytes', () => {
    const small = 'x';
    const maxBytes =
      estimateCacheEntryBytes('first', small) +
      estimateCacheEntryBytes('second', small);
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      maxBytes,
    });

    cache.data.set('first', 'x'.repeat(64));
    assert.strictEqual(cache.data.get('first'), undefined);
    cache.data.set('first', small);
    cache.data.set('second', small);
    assert.deepStrictEqual(cache.data.keys().sort(), ['first', 'second']);

    cache.data.del('first');
    cache.data.set('third', small);
    assert.deepStrictEqual(cache.data.keys().sort(), ['second', 'third']);
  });

  it('does not retain a single entry larger than the byte cap', () => {
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      maxBytes: 32,
    });

    cache.data.set('oversized', 'x'.repeat(1_000));

    assert.deepStrictEqual(cache.data.keys(), []);
  });
});

describe('Cache value copies', () => {
  const newCache = () =>
    new Cache('lidarr', 'Test cache', {
      checkPeriod: 0,
      maxBytes: 512 * 1024 * 1024,
    });

  it('reads a large list in time that grows with its size, not its square', () => {
    // 60,000 records of two objects each: the cache library's own copy takes
    // several seconds here and holds every request meanwhile
    const cache = newCache();
    const list = Array.from({ length: 60_000 }, (_, id) => ({
      id,
      title: `Album ${id}`,
      statistics: { trackCount: 11, trackFileCount: id % 12 },
    }));
    cache.data.set('albums', list);

    const startedAt = Date.now();
    const read = cache.data.get<typeof list>('albums');
    const tookMs = Date.now() - startedAt;

    assert.strictEqual(read?.length, 60_000);
    assert.deepStrictEqual(read?.[59_999], list[59_999]);
    assert.ok(tookMs < 1_000, `reading the list took ${tookMs} ms`);
  });

  it('keeps cached values isolated from changes to what was stored or read', () => {
    const cache = newCache();
    const stored = { names: ['a'], nested: { count: 1 } };
    cache.data.set('key', stored);
    stored.names.push('changed after set');
    stored.nested.count = 99;

    const first = cache.data.get<typeof stored>('key');
    assert.deepStrictEqual(first, { names: ['a'], nested: { count: 1 } });
    first?.names.push('changed after get');

    assert.deepStrictEqual(cache.data.get('key'), {
      names: ['a'],
      nested: { count: 1 },
    });
  });

  it('keeps dates, maps, sets, buffers and class instances what they are', () => {
    class Point {
      constructor(
        public x: number,
        public y: number
      ) {}
      public sum() {
        return this.x + this.y;
      }
    }
    const cache = newCache();
    cache.data.set('key', {
      at: new Date('2026-12-05T00:00:00Z'),
      map: new Map([['a', { n: 1 }]]),
      set: new Set([1, 2]),
      bytes: Buffer.from('abc'),
      point: new Point(2, 3),
      nothing: null,
      missing: undefined,
    });

    const read = cache.data.get<{
      at: Date;
      map: Map<string, { n: number }>;
      set: Set<number>;
      bytes: Buffer;
      point: Point;
      nothing: null;
    }>('key');

    assert.ok(read?.at instanceof Date);
    assert.strictEqual(read.at.toISOString(), '2026-12-05T00:00:00.000Z');
    assert.deepStrictEqual(read.map.get('a'), { n: 1 });
    assert.ok(read.set.has(2));
    assert.ok(Buffer.isBuffer(read.bytes));
    assert.strictEqual(read.bytes.toString(), 'abc');
    assert.ok(read.point instanceof Point);
    assert.strictEqual(read.point.sum(), 5);
    assert.strictEqual(read.nothing, null);
  });

  it('still does not keep values that cannot be measured, such as functions', () => {
    const cache = newCache();
    cache.data.set('fn', { run: () => 'ran' });

    assert.strictEqual(cache.data.get('fn'), undefined);
  });

  it('keeps a "__proto__" key from provider JSON as an ordinary key', () => {
    const cache = newCache();
    const fromProvider = JSON.parse('{"name":"x","__proto__":{"injected":1}}');
    cache.data.set('key', fromProvider);

    const read = cache.data.get<Record<string, unknown>>('key');

    assert.ok(read);
    assert.strictEqual(Object.getPrototypeOf(read), Object.prototype);
    assert.deepStrictEqual(
      Object.getOwnPropertyDescriptor(read, '__proto__')?.value,
      { injected: 1 }
    );
    assert.strictEqual((read as { injected?: number }).injected, undefined);
  });

  it('copies a value that refers to itself', () => {
    const cache = newCache();
    const loop: { name: string; self?: unknown } = { name: 'loop' };
    loop.self = loop;
    cache.data.set('loop', loop);

    const read = cache.data.get<typeof loop>('loop');
    assert.strictEqual(read?.name, 'loop');
    assert.notStrictEqual(read, loop);
    assert.strictEqual(read?.self, read);
  });
});

describe('Cache stale copies', () => {
  const later = (ms: number) => {
    const now = Date.now();
    mock.method(Date, 'now', () => now + ms);
  };
  afterEach(() => mock.restoreAll());

  it('keeps an expired value for getStale but not for get', () => {
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      staleMaxAge: 60,
    });
    cache.data.set('feed', { page: 1 }, 1);
    later(2_000);
    assert.strictEqual(cache.data.get('feed'), undefined);
    assert.deepStrictEqual(cache.getStale('feed'), { page: 1 });
  });

  it('drops a stale value after its stale window', () => {
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      staleMaxAge: 60,
    });
    cache.data.set('feed', 1, 1);
    later(2_000);
    cache.data.get('feed');
    mock.restoreAll();
    later(70_000);
    assert.strictEqual(cache.getStale('feed'), undefined);
  });

  it('does not keep values that were invalidated, evicted or flushed', () => {
    const cache = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      staleMaxAge: 60,
      maxKeys: 1,
    });
    cache.data.set('removed', 1, 1);
    cache.data.del('removed');
    cache.data.set('evicted', 2, 1);
    cache.data.set('kept', 3, 1);
    later(2_000);
    cache.data.get('kept');
    assert.strictEqual(cache.getStale('removed'), undefined);
    assert.strictEqual(cache.getStale('evicted'), undefined);
    assert.strictEqual(cache.getStale('kept'), 3);
    cache.flush();
    assert.strictEqual(cache.getStale('kept'), undefined);
  });

  it('invalidates a stale-only key explicitly', () => {
    const cache = new Cache('tmdb', 'Test', {
      checkPeriod: 0,
      staleMaxAge: 60,
    });
    cache.data.set('feed', { page: 1 }, 1);
    later(2_000);
    cache.data.get('feed');
    cache.data.del('feed');
    assert.strictEqual(cache.getStale('feed'), undefined);
  });

  it('does not restart the stale window when an old entry is read late', () => {
    const cache = new Cache('tmdb', 'Test', {
      checkPeriod: 0,
      staleMaxAge: 60,
    });
    cache.data.set('feed', 1, 1);
    later(70_000);
    cache.data.get('feed');
    assert.strictEqual(cache.getStale('feed'), undefined);
  });

  it('keeps stale reads isolated from caller mutation', () => {
    const cache = new Cache('tmdb', 'Test', {
      checkPeriod: 0,
      staleMaxAge: 60,
    });
    cache.data.set('feed', { page: 1 }, 1);
    later(2_000);
    cache.data.get('feed');
    cache.getStale<{ page: number }>('feed')!.page = 99;
    assert.deepStrictEqual(cache.getStale('feed'), { page: 1 });
  });

  it('shares the existing capacity between fresh and stale keys', () => {
    const cache = new Cache('tmdb', 'Test', {
      checkPeriod: 0,
      staleMaxAge: 60,
      maxKeys: 1,
    });
    cache.data.set('old', 1, 1);
    later(2_000);
    cache.data.get('old');
    cache.data.set('new', 2, 600);
    assert.strictEqual(cache.getStale('old'), undefined);
    assert.strictEqual(cache.data.get('new'), 2);
  });

  it('keeps nothing stale unless the cache opts in', () => {
    const cache = new Cache('tmdb', 'Test cache', { checkPeriod: 0 });
    cache.data.set('feed', 1, 1);
    later(2_000);
    cache.data.get('feed');
    assert.strictEqual(cache.getStale('feed'), undefined);
  });

  it('restores fresh entries as fresh and expired ones as stale only', () => {
    const source = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      staleMaxAge: 3600,
    });
    source.data.set('fresh', 'f', 600);
    source.data.set('old', 'o', 1);
    later(2_000);
    source.data.get('old');
    const snapshot = source.snapshot();

    const target = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      staleMaxAge: 3600,
    });
    target.data.set('fresh', 'current', 600);
    assert.strictEqual(target.restore(snapshot), 1);
    assert.strictEqual(target.data.get('fresh'), 'current');
    assert.strictEqual(target.data.get('old'), undefined);
    assert.strictEqual(target.getStale('old'), 'o');

    const empty = new Cache('tmdb', 'Test cache', {
      checkPeriod: 0,
      staleMaxAge: 3600,
    });
    assert.strictEqual(empty.restore(snapshot), 2);
    assert.strictEqual(empty.data.get('fresh'), 'f');
  });

  it('ignores snapshots of another cache or format', () => {
    const cache = new Cache('tmdb', 'Test cache', { checkPeriod: 0 });
    const entries = [{ key: 'k', value: 1, expiresAt: Date.now() + 60_000 }];
    assert.strictEqual(
      cache.restore({ version: 1, id: 'tvdb', savedAt: 0, entries }),
      0
    );
    assert.strictEqual(
      cache.restore({
        version: 2,
        id: 'tmdb',
        savedAt: 0,
        entries,
      } as unknown as CacheSnapshot),
      0
    );
    assert.strictEqual(cache.data.keys().length, 0);
  });
});
