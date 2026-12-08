import type { Logger } from '../../lib/logger.js';

export interface Job {
  name: string;
  everyMs: number;
  run: () => Promise<unknown>;
}

/**
 * In-process interval jobs (one API instance, docs/01 §6). A run never overlaps the previous one
 * of the same job, and a failing run is logged and retried at the next tick. Returns `stop`.
 */
export function startJobs(jobs: Job[], logger: Logger): () => void {
  const timers = jobs.map((job) => {
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        await job.run();
      } catch (err) {
        logger.error({ err, job: job.name }, 'Background job failed');
      } finally {
        running = false;
      }
    };
    const t = setInterval(() => void tick(), job.everyMs);
    t.unref();
    return t;
  });
  return () => timers.forEach(clearInterval);
}
