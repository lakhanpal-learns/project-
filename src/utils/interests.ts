import { containsExplicitText } from './stringFilter';

/**
 * Interest tags used for smarter matching (Monkey/Omegle/Y99-style).
 *
 * Presets are provided for the UI, but the server also accepts custom tags.
 * Everything is normalised and capped before it reaches the matchmaker.
 */
export const INTEREST_PRESETS = [
  'music',
  'gaming',
  'movies',
  'sports',
  'travel',
  'tech',
  'art',
  'language',
  'fitness',
  'food',
  'anime',
  'books',
  'photography',
] as const;

/** Backwards-compatible alias used by the existing client/UI. */
export const ALLOWED_INTERESTS = INTEREST_PRESETS;

export type Interest = (typeof INTEREST_PRESETS)[number];

const MIN_TAG_LENGTH = 2;
const MAX_TAG_LENGTH = 24;
const MAX_INTERESTS = 5;
const MAX_INPUT_ITEMS = 50;

const CONTROL_OR_WHITESPACE = /[\u0000-\u001F\u007F-\u009F]+/g;
const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
const WHITESPACE = /\s+/g;

/** Normalise a single tag; returns null when it is empty or invalid. */
function normalizeTag(value: string): string | null {
  const cleaned = value
    .replace(CONTROL_OR_WHITESPACE, ' ')
    .replace(ZERO_WIDTH, '')
    .replace(WHITESPACE, ' ')
    .trim()
    .toLowerCase();

  if (cleaned.length < MIN_TAG_LENGTH || cleaned.length > MAX_TAG_LENGTH) {
    return null;
  }
  if (containsExplicitText(cleaned)) return null;
  return cleaned;
}

/**
 * Sanitize an untrusted interests payload.
 *
 * - strings only
 * - trimmed, lowercased, whitespace collapsed, control/zero-width chars removed
 * - 2–24 characters
 * - de-duplicated
 * - at most 5 tags
 */
export function sanitizeInterests(input: unknown): string[] {
  if (!Array.isArray(input)) return [];

  const out: string[] = [];
  const seen = new Set<string>();

  for (const value of input.slice(0, MAX_INPUT_ITEMS)) {
    if (typeof value !== 'string') continue;
    const normalized = normalizeTag(value);
    if (!normalized || seen.has(normalized)) continue;

    seen.add(normalized);
    out.push(normalized);
    if (out.length >= MAX_INTERESTS) break;
  }

  return out;
}

/** Normalise a group name/topic label. Returns null when invalid. */
export function sanitizeLabel(
  input: unknown,
  minLength: number,
  maxLength: number
): string | null {
  if (typeof input !== 'string') return null;

  const cleaned = input
    .replace(CONTROL_OR_WHITESPACE, ' ')
    .replace(ZERO_WIDTH, '')
    .replace(WHITESPACE, ' ')
    .replace(/[<>]/g, '')
    .trim();

  if (cleaned.length < minLength || cleaned.length > maxLength) return null;
  if (containsExplicitText(cleaned)) return null;
  return cleaned;
}
