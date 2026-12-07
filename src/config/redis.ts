import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { env } from './env';
import { logger } from '../utils/logger';

/**
 * Enables the Socket.io Redis adapter so multiple server instances can
 * broadcast to each other (horizontal scaling / clustering).
 *
 * Returns true when the adapter is active. If REDIS_URL is not set (or the
 * connection fails) the app runs in single-instance mode using the in-memory
 * matcher, which keeps local development and free-tier hosting simple.
 */
export async function setupRedisAdapter(io: Server): Promise<boolean> {
  if (!env.redisUrl) {
    logger.info('redis_adapter_disabled', { reason: 'REDIS_URL not set' });
    return false;
  }

  let pubClient: ReturnType<typeof createClient> | null = null;
  let subClient: ReturnType<typeof createClient> | null = null;

  try {
    pubClient = createClient({ url: env.redisUrl });
    subClient = pubClient.duplicate();

    pubClient.on('error', (err) => logger.error('redis_pub_error', { error: err }));
    subClient.on('error', (err) => logger.error('redis_sub_error', { error: err }));

    await pubClient.connect();
    await subClient.connect();

    io.adapter(createAdapter(pubClient, subClient));
    logger.info('redis_adapter_enabled', {});
    return true;
  } catch (err) {
    logger.error('redis_adapter_failed', {
      error: err,
      fallback: 'single-instance',
    });

    for (const client of [pubClient, subClient]) {
      if (!client) continue;
      try {
        await client.disconnect();
      } catch {
        /* already closed */
      }
    }

    return false;
  }
}
