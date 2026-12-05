import { isExternalApiTimingLogEnabled } from '@server/api/externalapi';
import logger from '@server/logger';
import { performance } from 'node:perf_hooks';

// Steps faster than this are not worth a log line.
const MIN_LOGGED_STEP_MS = 50;

/**
 * Runs one step of a slow code path and, with `EXTERNAL_API_TIMING_LOG=1`
 * (the switch of the outside-request timing log), logs how long it took. The
 * outside-request log cannot see database or CPU work; this shows which step
 * of a path holds the process. Off by default: the step just runs.
 */
export const timeStep = async <T>(
  path: string,
  step: string,
  run: () => Promise<T> | T,
  detail?: Record<string, number | string>
): Promise<T> => {
  if (!isExternalApiTimingLogEnabled()) return run();
  const startedAt = performance.now();
  try {
    return await run();
  } finally {
    const ms = Math.round(performance.now() - startedAt);
    if (ms >= MIN_LOGGED_STEP_MS) {
      logger.info('Step timing', {
        label: 'Timing',
        path,
        step,
        ms,
        ...detail,
      });
    }
  }
};
