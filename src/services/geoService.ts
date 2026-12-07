/**
 * Very small GeoIP helper.
 *
 * - Loopback/private addresses resolve to "Local" without any network call.
 * - Public addresses are looked up with the free ipapi.co endpoint and cached
 *   for 24 hours so we do not hammer the service.
 * - Any failure returns an empty location; monitoring must never break because
 *   a third-party API is down.
 */

interface GeoCacheEntry {
  country?: string;
  city?: string;
  at: number;
}

export interface GeoLocation {
  country?: string;
  city?: string;
}

const cache = new Map<string, GeoCacheEntry>();
const TTL_MS = 24 * 60 * 60 * 1000;

function normalize(ip: string): string {
  return ip.replace(/^::ffff:/, '');
}

export function isPrivateIp(ip: string): boolean {
  const clean = normalize(ip);
  if (!clean || clean === 'unknown' || clean === '::1' || clean === '127.0.0.1') {
    return true;
  }
  if (clean === '::' || clean.startsWith('fc') || clean.startsWith('fd')) {
    return true;
  }
  if (/^10\./.test(clean)) return true;
  if (/^192\.168\./.test(clean)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(clean)) return true;
  return false;
}

export async function lookupGeo(ip: string): Promise<GeoLocation> {
  const clean = normalize(ip);

  if (isPrivateIp(clean)) {
    return { country: 'Local', city: 'Local network' };
  }

  const cached = cache.get(clean);
  if (cached && Date.now() - cached.at < TTL_MS) {
    return { country: cached.country, city: cached.city };
  }

  try {
    const response = await fetch(`https://ipapi.co/${encodeURIComponent(clean)}/json/`, {
      headers: { 'User-Agent': 'video-chat-platform/1.0' },
    });
    if (!response.ok) throw new Error(`geo http ${response.status}`);

    const data = (await response.json()) as {
      country_name?: string;
      country?: string;
      city?: string;
      region?: string;
      error?: boolean;
    };

    if (data.error) throw new Error('geo lookup failed');

    const geo: GeoLocation = {
      country: data.country_name || data.country,
      city: data.city || data.region,
    };

    cache.set(clean, { ...geo, at: Date.now() });
    return geo;
  } catch {
    // Cache failures briefly to avoid retry storms.
    cache.set(clean, { at: Date.now() });
    return {};
  }
}
