import { describe, expect, it } from 'vitest';
import { startStallMonitor } from './stallMonitor';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const block = (ms: number) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    // hold the event loop, as a synchronous query or a large copy does
  }
};

describe('startStallMonitor', () => {
  it('reports how long the event loop was held', async () => {
    const stalls: number[] = [];
    const stop = startStallMonitor({
      thresholdMs: 100,
      intervalMs: 10,
      report: (ms) => stalls.push(ms),
    });
    await wait(30);
    block(300);
    await wait(30);
    stop();

    expect(stalls).toHaveLength(1);
    expect(stalls[0]).toBeGreaterThanOrEqual(200);
    expect(stalls[0]).toBeLessThan(1_000);
  });

  it('reports nothing while the event loop is free, or after it is stopped', async () => {
    const stalls: number[] = [];
    const stop = startStallMonitor({
      thresholdMs: 100,
      intervalMs: 10,
      report: (ms) => stalls.push(ms),
    });
    await wait(150);
    stop();
    block(300);
    await wait(30);

    expect(stalls).toEqual([]);
  });
});
