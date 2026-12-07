import { Express, Request, Response } from 'express';
import { adminRouter } from './admin';
import { MatchService } from '../services/matchingService';

export function registerRoutes(app: Express, matches: MatchService): void {
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      uptime: Math.round(process.uptime()),
      mode: process.env.REDIS_URL ? 'cluster' : 'single',
    });
  });

  app.use('/api/admin', adminRouter(matches));
}
