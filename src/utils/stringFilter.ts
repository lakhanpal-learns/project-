/**
 * Very small, dependency-free explicit-text filter.
 *
 * This is intentionally simple and fast. For production-grade moderation
 * you would plug in a dedicated moderation service or ML model. The filter
 * below is safe to run on every message and is used to block obvious abuse.
 */

const EXPLICIT_WORDS: string[] = [
  'sex',
  'porn',
  'xxx',
  'boobs',
  'dick',
  'fuck',
  'shit',
  'nipple',
  'cum',
  'horny',
  'nude',
  'nudes',
  'pussy',
  'cock',
];

export function containsExplicitText(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return EXPLICIT_WORDS.some((word) => lower.includes(word));
}

export function filterExplicitText(text: string): string {
  if (!text) return text;
  let output = text;
  for (const word of EXPLICIT_WORDS) {
    const re = new RegExp(word, 'gi');
    output = output.replace(re, (match) => '*'.repeat(match.length));
  }
  return output;
}

export const explicitWords = EXPLICIT_WORDS;
