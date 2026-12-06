import { performance } from 'node:perf_hooks';

/**
 * Reports whenever the process could not run a timer on time: something held
 * the event loop (a synchronous database read, a large copy, a long loop) and
 * no request was served meanwhile. `report` gets how late the timer was.
 * Returns a function that stops the monitor.
 */
export const startStallMonitor = ({
  thresholdMs = 200,
  intervalMs = 50,
  report,
}: {
  thresholdMs?: number;
  intervalMs?: number;
  report: (stalledMs: number) => void;
}): (() => void) => {
  let expectedAt = performance.now() + intervalMs;
  const timer = setInterval(() => {
    const now = performance.now();
    const lateMs = now - expectedAt;
    expectedAt = now + intervalMs;
    if (lateMs >= thresholdMs) report(Math.round(lateMs));
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
};
