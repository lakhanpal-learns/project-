import { createHash, timingSafeEqual } from 'crypto';

/**
 * Constant-time string comparison for secrets.
 *
 * Both inputs are hashed first so timingSafeEqual always receives buffers of
 * the same length (which also avoids leaking the secret's length).
 */
export function safeCompare(received: unknown, expected: string): boolean {
  if (typeof received !== 'string' || received.length === 0) return false;
  if (typeof expected !== 'string' || expected.length === 0) return false;

  const receivedHash = createHash('sha256').update(received, 'utf8').digest();
  const expectedHash = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(receivedHash, expectedHash);
}
