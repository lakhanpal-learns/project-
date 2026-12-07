import http from 'http';
import { Server } from 'socket.io';
import { createApp } from './app';
import { env } from './config/env';
import { setupRedisAdapter } from './config/redis';
import { MatchService } from './services/matchingService';
import { GroupService } from './services/groupService';
import { registerSocketHandlers } from './sockets/socketHandlers';
import { logger } from './utils/logger';

// Last-resort safety net: a stray rejected promise is logged and does not
// terminate the process. Socket handlers have their own per-event catch.
process.on('unhandledRejection', (reason) => {
  logger.error('unhandled_rejection', { error: reason });
});

async function main(): Promise<void> {
  const matches = new MatchService();
  const groups = new GroupService();
  const app = createApp(matches);

  const server = http.createServer(app);

  const io = new Server(server, {
    cors: {
      origin: env.corsOrigin === '*' ? true : env.corsOrigin,
      credentials: true,
    },
    // Large enough for a 700k-character voice-note data URL, while still
    // capping individual Socket.io frames at ~1 MB.
    maxHttpBufferSize: 1_000_000,
  });

  // Bind the matchmaker to the live Socket.io instance.
  matches.bind(io);

  // Optional Redis: enables the shared queue + cross-instance events.
  const redisReady = await setupRedisAdapter(io);
  if (redisReady && env.redisUrl) {
    await matches.initRedis(env.redisUrl);
  }

  registerSocketHandlers(io, matches, groups);

  server.listen(env.port, () => {
    console.log(`[server] listening on http://localhost:${env.port}`);
    console.log(`[server] admin dashboard at http://localhost:${env.port}/admin`);
  });
}

main().catch((err) => {
  console.error('[server] fatal startup error', err);
  process.exit(1);
});
