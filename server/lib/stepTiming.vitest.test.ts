import logger from '@server/logger';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { timeStep } from './stepTiming';

const slowStep = () =>
  new Promise<string>((resolve) => setTimeout(() => resolve('done'), 70));

describe('timeStep', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('runs the step and logs nothing while the timing switch is off', async () => {
    vi.stubEnv('EXTERNAL_API_TIMING_LOG', '');
    vi.stubEnv('MUSICBRAINZ_TIMING_LOG', '');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);

    await expect(timeStep('path', 'step', slowStep)).resolves.toBe('done');

    expect(info).not.toHaveBeenCalled();
  });

  it('logs a slow step with its path, name and detail when the switch is on', async () => {
    vi.stubEnv('EXTERNAL_API_TIMING_LOG', '1');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);

    await expect(
      timeStep('bookLibrary', 'matchMedia', slowStep, { books: 3 })
    ).resolves.toBe('done');

    expect(info).toHaveBeenCalledTimes(1);
    const [message, meta] = info.mock.calls[0] as unknown as [
      string,
      Record<string, unknown>,
    ];
    expect(message).toBe('Step timing');
    expect(meta).toMatchObject({
      path: 'bookLibrary',
      step: 'matchMedia',
      books: 3,
    });
    expect(meta.ms).toBeGreaterThanOrEqual(50);
  });

  it('does not log a fast step, and still logs a step that throws', async () => {
    vi.stubEnv('EXTERNAL_API_TIMING_LOG', '1');
    const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);

    await timeStep('path', 'fast', () => 1);
    expect(info).not.toHaveBeenCalled();

    await expect(
      timeStep('path', 'failing', async () => {
        await slowStep();
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(info).toHaveBeenCalledTimes(1);
  });
});
