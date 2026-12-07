import { Router, Request, Response, NextFunction, RequestHandler } from 'express';
import { isIP } from 'net';
import { env } from '../config/env';
import { banStore } from '../services/adminStore';
import { lookupGeo } from '../services/geoService';
import { MatchService } from '../services/matchingService';
import { isOwnerIp } from '../utils/owner';
import { normalizeIp } from '../utils/clientIp';
import { safeCompare } from '../utils/secureCompare';
import { logger } from '../utils/logger';

type AsyncRoute = (req: Request, res: Response) => Promise<void> | void;

function asyncRoute(handler: AsyncRoute): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve()
      .then(() => handler(req, res))
      .catch((err) => {
        logger.error('admin_route_error', {
          route: req.path,
          ip: req.ip,
          error: err,
        });
        if (res.headersSent) {
          next(err);
          return;
        }
        res.status(500).json({ error: 'internal' });
      });
  };
}

function readIp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = normalizeIp(value);
  return normalized && isIP(normalized) ? normalized : null;
}

/**
 * Admin API. Every route requires the admin token via either:
 *   - header: x-admin-token
 *   - query : ?token=...
 *
 * Tokens are compared in constant time. Success response shapes are unchanged.
 */
export function adminRouter(matches: MatchService): Router {
  const router = Router();

  router.use((req: Request, res: Response, next: NextFunction) => {
    const headerToken = req.header('x-admin-token');
    const queryToken =
      typeof req.query.token === 'string' ? req.query.token : undefined;
    const token = headerToken || queryToken || '';

    if (!safeCompare(token, env.adminToken)) {
      logger.warn('admin_auth_failed', { ip: req.ip });
      res.status(401).json({ error: 'unauthorized' });
      return;
    }

    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get(
    '/stats',
    asyncRoute(async (_req: Request, res: Response) => {
      const matchStats = await matches.stats();
      res.json({
        ...matchStats,
        ...banStore.stats(),
      });
    })
  );

  /** Live connections enriched with approximate location. */
  router.get(
    '/connections',
    asyncRoute(async (_req: Request, res: Response) => {
      const connections = banStore.listActive();

      const enriched = await Promise.all(
        connections.map(async (connection) => {
          if (connection.country) return connection;
          const geo = await lookupGeo(connection.ip);
          if (geo.country) {
            banStore.setGeo(connection.socketId, geo.country, geo.city);
          }
          return { ...connection, ...geo };
        })
      );

      res.json(enriched);
    })
  );

  router.get('/reports', (_req: Request, res: Response) => {
    res.json(banStore.listReports());
  });

  router.get('/banned', (_req: Request, res: Response) => {
    res.json(banStore.listBanned());
  });

  router.post('/ban', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ip = readIp(body.ip);
    if (!ip) {
      res.status(400).json({ error: 'ip is required' });
      return;
    }
    if (isOwnerIp(ip)) {
      res.status(400).json({ error: 'cannot ban the owner device' });
      return;
    }

    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200)
        : 'manual';

    banStore.ban(ip, reason);
    logger.info('admin_ban', {
      ip,
      reason,
      adminIp: req.ip,
    });
    res.json({ ok: true, ip });
  });

  router.post('/unban', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const ip = readIp(body.ip);
    if (!ip) {
      res.status(400).json({ error: 'ip is required' });
      return;
    }

    banStore.unban(ip);
    logger.info('admin_unban', { ip, adminIp: req.ip });
    res.json({ ok: true, ip });
  });

  return router;
}
