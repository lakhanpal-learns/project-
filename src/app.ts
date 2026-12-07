import express, { Express } from 'express';
import morgan from 'morgan';
import path from 'path';
import { applySecurity } from './middleware/security';
import { registerRoutes } from './routes';
import { MatchService } from './services/matchingService';

export function createApp(matches: MatchService): Express {
  const app = express();

  // Behind Nginx/Docker, trust the proxy so forwarded IPs are available.
  app.set('trust proxy', true);

  applySecurity(app);

  if (process.env.NODE_ENV !== 'test') {
    app.use(morgan('dev'));
  }

  // Static frontend (index.html, app.js, style.css, admin.html).
  const publicDir = path.join(__dirname, '..', 'public');
  app.use(express.static(publicDir));

  // Admin dashboard page.
  app.get('/admin', (_req, res) => {
    res.sendFile(path.join(publicDir, 'admin.html'));
  });

  registerRoutes(app, matches);

  return app;
}
