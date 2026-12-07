import { isIP } from 'net';
import { Socket } from 'socket.io';

/**
 * Normalise an address for display, ban lists and owner comparison.
 * IPv4-mapped IPv6 (`::ffff:1.2.3.4`) becomes plain IPv4; zone suffixes are
 * removed. The result is not guaranteed to be a valid IP.
 */
export function normalizeIp(value: string): string {
  let ip = String(value || '').trim().replace(/^::ffff:/i, '');
  const zoneIndex = ip.indexOf('%');
  if (zoneIndex !== -1) ip = ip.slice(0, zoneIndex);
  return ip;
}

function validIp(value: string): string | null {
  const normalized = normalizeIp(value);
  return isIP(normalized) ? normalized : null;
}

/**
 * Resolve the real client IP.
 *
 * Behind Nginx/Docker the TCP peer is the proxy, so prefer the first
 * X-Forwarded-For hop that our proxy sets. Locally this falls back to the
 * socket address. Only syntactically valid IPs are used, so a malformed or
 * spoofed header cannot inject arbitrary text into logs/admin views.
 */
export function getClientIp(socket: Socket): string {
  const forwarded = socket.handshake.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const first = raw ? String(raw).split(',')[0] : '';

  return (
    validIp(first) ||
    validIp(String(socket.handshake.address || '')) ||
    'unknown'
  );
}
