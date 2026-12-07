/**
 * Per-socket, in-memory token buckets.
 *
 * This is deliberately local to the process: a Socket.io connection lives on
 * exactly one instance, so no Redis is needed to throttle its events. Buckets
 * are reset on disconnect and never grow beyond the number of live sockets.
 */

export type RateLimitAction =
  | 'chat'
  | 'match'
  | 'report'
  | 'typing'
  | 'signal'
  | 'group'
  | 'group_chat'
  | 'voice';

interface BucketConfig {
  /** Maximum burst size. */
  capacity: number;
  /** Tokens restored per second. */
  refillPerSecond: number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
}

const CONFIG: Record<RateLimitAction, BucketConfig> = {
  // Normal chat, including the bot's two opening messages.
  chat: { capacity: 5, refillPerSecond: 0.5 },
  // Find / Next, including rapid skipping between strangers.
  match: { capacity: 4, refillPerSecond: 0.5 },
  // Reports are expensive and easy to abuse; allow a small burst.
  report: { capacity: 2, refillPerSecond: 0.1 },
  // Typing indicators are already client-throttled, keep a generous burst.
  typing: { capacity: 8, refillPerSecond: 1 },
  // Offer/answer/ICE. ICE can arrive in bursts after network changes.
  signal: { capacity: 80, refillPerSecond: 20 },
  // Group create/join/leave/list.
  group: { capacity: 6, refillPerSecond: 0.5 },
  // Group chat: burst 5, then roughly 5 messages per 5 seconds.
  group_chat: { capacity: 5, refillPerSecond: 1 },
  // Voice notes: exactly one per 3 seconds.
  voice: { capacity: 1, refillPerSecond: 1 / 3 },
};

export class SocketRateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  consume(socketId: string, action: RateLimitAction, now = Date.now()): boolean {
    const config = CONFIG[action];
    const key = `${socketId}:${action}`;
    const existing = this.buckets.get(key);

    let tokens = config.capacity;
    if (existing) {
      const elapsedSeconds = Math.max(0, now - existing.updatedAt) / 1000;
      tokens = Math.min(
        config.capacity,
        existing.tokens + elapsedSeconds * config.refillPerSecond
      );
    }

    if (tokens < 1) {
      this.buckets.set(key, { tokens, updatedAt: now });
      return false;
    }

    this.buckets.set(key, { tokens: tokens - 1, updatedAt: now });
    return true;
  }

  /** Drop every bucket belonging to a disconnected socket. */
  reset(socketId: string): void {
    const prefix = `${socketId}:`;
    for (const key of this.buckets.keys()) {
      if (key.startsWith(prefix)) this.buckets.delete(key);
    }
  }
}
