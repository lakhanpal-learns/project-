import { Express, json } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

export function applySecurity(app: Express): void {
  // Secure HTTP headers. CSP is disabled here because pages load assets
  // from the same origin and Socket.io; tighten it for production.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(
    cors({
      origin: env.corsOrigin === '*' ? true : env.corsOrigin,
      credentials: true,
    })
  );

  // Basic abuse protection on API routes.
  const apiLimiter = rateLimit({
    windowMs: 60_000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use('/api', apiLimiter);

  // Keep request bodies small to reduce payload-based attacks.
  app.use(json({ limit: '16kb' }));
}
