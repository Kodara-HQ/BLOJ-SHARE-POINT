import { Router } from 'express';

export type ReadinessCheck = () => Promise<void>;

export interface HealthDeps {
  version: string;
  checks: Record<string, ReadinessCheck>;
  timeoutMs?: number;
}

function withTimeout(check: ReadinessCheck, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    check().then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

export function healthRouter({ version, checks, timeoutMs = 3000 }: HealthDeps): Router {
  const router = Router();

  // Liveness: the process is up and serving requests.
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', version, uptimeSeconds: Math.round(process.uptime()) });
  });

  // Readiness: dependencies reachable. Reports only ok/fail per check, never error details.
  router.get('/health/ready', async (req, res) => {
    const entries = await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          await withTimeout(check, timeoutMs);
          return [name, 'ok'] as const;
        } catch (err) {
          req.log?.warn({ err, check: name }, 'Readiness check failed');
          return [name, 'fail'] as const;
        }
      }),
    );
    const ready = entries.every(([, s]) => s === 'ok');
    res
      .status(ready ? 200 : 503)
      .json({ status: ready ? 'ok' : 'degraded', checks: Object.fromEntries(entries) });
  });

  return router;
}
