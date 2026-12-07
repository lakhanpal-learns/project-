/**
 * Strict payload validation for client → server events.
 *
 * All validators return a sanitized, minimal object (never the caller's
 * original object) so arbitrary extra fields cannot be relayed to a partner.
 */

export const MAX_CHAT_LENGTH = 1_000;
export const MAX_SDP_LENGTH = 64 * 1024;
export const MAX_ICE_CANDIDATE_LENGTH = 4 * 1024;
export const MAX_ICE_MID_LENGTH = 256;
export const MAX_VOICE_NOTE_CHARS = 700_000;

const ALLOWED_SDP_TYPES = ['offer', 'answer'] as const;
type SdpType = (typeof ALLOWED_SDP_TYPES)[number];

const ALLOWED_AUDIO_SUBTYPES = new Set([
  'webm',
  'ogg',
  'mp4',
  'wav',
  'x-wav',
  'wave',
]);

const BASE64_PAYLOAD = /^[A-Za-z0-9+/=\r\n]+$/;

export interface SdpPayload {
  type: SdpType;
  sdp: string;
}

export interface IceCandidatePayload {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export interface ChatTextPayload {
  text: string;
  tooLong: boolean;
}

export interface VoiceNotePayload {
  data: string;
  duration: number;
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Read an { sdp: RTCSessionDescription } envelope. The event name decides
 * which SDP type is legal (`offer` vs `answer`).
 */
export function readSdp(payload: unknown, expected: SdpType): SdpPayload | null {
  const record = asRecord(payload);
  const sdp = asRecord(record?.sdp);
  if (!sdp) return null;

  if (sdp.type !== expected) return null;
  if (typeof sdp.sdp !== 'string') return null;

  const value = sdp.sdp;
  if (value.length === 0 || value.length > MAX_SDP_LENGTH) return null;
  if (value.includes('\u0000')) return null;

  return { type: expected, sdp: value };
}

/** Read an { candidate: RTCIceCandidateInit } envelope. */
export function readIceCandidate(payload: unknown): IceCandidatePayload | null {
  const record = asRecord(payload);
  const candidate = asRecord(record?.candidate);
  if (!candidate) return null;

  const value = candidate.candidate;
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_ICE_CANDIDATE_LENGTH) return null;
  if (value.includes('\u0000')) return null;

  const out: IceCandidatePayload = { candidate: value };

  const sdpMid = candidate.sdpMid;
  if (sdpMid === null || typeof sdpMid === 'string') {
    if (typeof sdpMid === 'string' && sdpMid.length > MAX_ICE_MID_LENGTH) {
      return null;
    }
    out.sdpMid = sdpMid;
  }

  const sdpMLineIndex = candidate.sdpMLineIndex;
  if (sdpMLineIndex === null || isFiniteNumber(sdpMLineIndex)) {
    if (
      isFiniteNumber(sdpMLineIndex) &&
      (!Number.isInteger(sdpMLineIndex) || sdpMLineIndex < 0 || sdpMLineIndex > 65_535)
    ) {
      return null;
    }
    out.sdpMLineIndex = sdpMLineIndex;
  }

  const usernameFragment = candidate.usernameFragment;
  if (usernameFragment === null || typeof usernameFragment === 'string') {
    if (
      typeof usernameFragment === 'string' &&
      usernameFragment.length > MAX_ICE_MID_LENGTH
    ) {
      return null;
    }
    out.usernameFragment = usernameFragment;
  }

  return out;
}

/** Validate and bound a chat message. Non-string payloads are rejected. */
export function readChatText(payload: unknown): ChatTextPayload | null {
  const record = asRecord(payload);
  if (!record || typeof record.text !== 'string') return null;

  if (record.text.length > MAX_CHAT_LENGTH) {
    return { text: '', tooLong: true };
  }
  return { text: record.text, tooLong: false };
}

/**
 * Validate a 1:1 voice note.
 *
 * Accepted data URLs: data:audio/{webm,ogg,mp4,wav,x-wav,wave};...;base64,...
 * The payload is capped before the base64 check to avoid quadratic scans.
 */
export function readVoiceNote(payload: unknown): VoiceNotePayload | null {
  const record = asRecord(payload);
  if (!record) return null;

  const { data, duration } = record;
  if (typeof data !== 'string') return null;
  if (!data.startsWith('data:audio/')) return null;
  if (data.length > MAX_VOICE_NOTE_CHARS) return null;
  if (!isFiniteNumber(duration) || duration < 0.5 || duration > 20) return null;

  const commaIndex = data.indexOf(',');
  if (commaIndex < 0) return null;

  const meta = data.slice('data:audio/'.length, commaIndex).toLowerCase();
  const separator = meta.indexOf(';');
  const subtype = (separator === -1 ? meta : meta.slice(0, separator)).trim();
  if (!ALLOWED_AUDIO_SUBTYPES.has(subtype)) return null;
  if (!meta.includes(';base64')) return null;

  const body = data.slice(commaIndex + 1);
  if (body.length === 0 || !BASE64_PAYLOAD.test(body)) return null;

  return { data, duration };
}
