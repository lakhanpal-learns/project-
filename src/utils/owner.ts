import { env } from '../config/env';
import { normalizeIp } from './clientIp';

/**
 * Owner-device protection.
 *
 * The owner (you) must never be reportable or bannable. Loopback addresses
 * are always treated as owner so local testing is safe. Add your public IP
 * to OWNER_IPS in .env when testing from another device:
 *
 *   OWNER_IPS=203.0.113.7,198.51.100.20
 */
const ownerIps = new Set(
  env.ownerIps
    .split(',')
    .map((value) => normalizeIp(value).toLowerCase())
    .filter(Boolean)
);

export function isOwnerIp(ip: string): boolean {
  const clean = normalizeIp(ip).toLowerCase();
  if (!clean) return false;
  if (clean === '::1' || clean === '127.0.0.1') return true;
  return ownerIps.has(clean);
}
