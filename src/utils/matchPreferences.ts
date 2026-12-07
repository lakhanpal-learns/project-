import { sanitizeInterests } from './interests';

export type MatchMode = 'video' | 'chat';

export const MATCH_MODES: readonly MatchMode[] = ['video', 'chat'];

/**
 * Wait-before-relaxing options exposed by the UI. `null` means "Forever":
 * an interests-enabled match never relaxes while waiting.
 */
export const WAIT_MS_OPTIONS = [
  5_000,
  10_000,
  15_000,
  30_000,
  60_000,
  300_000,
  900_000,
  3_600_000,
] as const;

export const DEFAULT_WAIT_MS = 30_000;

const WAIT_MS_SET = new Set<number>(WAIT_MS_OPTIONS);

export interface MatchPreferences {
  interests: string[];
  mode: MatchMode;
  useInterests: boolean;
  /** null = Forever (never relax). */
  waitMs: number | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/**
 * Sanitize the `find_match` / `next` payload.
 *
 * Backwards compatible defaults for old clients:
 *   mode = video, useInterests = true, waitMs = 30s.
 */
export function sanitizeMatchPreferences(payload: unknown): MatchPreferences {
  const record = asRecord(payload) ?? {};

  const mode: MatchMode = record.mode === 'chat' ? 'chat' : 'video';
  const useInterests = record.useInterests !== false;

  let waitMs: number | null = DEFAULT_WAIT_MS;
  if (record.waitMs === null) {
    waitMs = null;
  } else if (typeof record.waitMs === 'number' && WAIT_MS_SET.has(record.waitMs)) {
    waitMs = record.waitMs;
  }

  return {
    interests: sanitizeInterests(record.interests),
    mode,
    useInterests,
    waitMs,
  };
}
