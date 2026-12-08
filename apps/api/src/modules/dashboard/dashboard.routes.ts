import { Router } from 'express';
import type { AppContext } from '../../context.js';
import { authenticate } from '../auth/auth.middleware.js';
import { principalOf } from '../rbac/rbac.middleware.js';
import { DashboardService } from './dashboard.service.js';

/** GET /dashboard — the signed-in user's home page (docs/04 §3.9). */
export function dashboardRouter(ctx: AppContext): Router {
  const router = Router();
  const service = new DashboardService(ctx);
  router.get('/dashboard', authenticate(ctx), async (req, res) => {
    res.json(await service.forUser(await principalOf(ctx, req)));
  });
  return router;
}
