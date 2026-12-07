import { randomUUID } from 'crypto';
import { Server, Socket } from 'socket.io';
import { createClient } from 'redis';
import {
  MatchMode,
  MatchPreferences,
  sanitizeMatchPreferences,
} from '../utils/matchPreferences';
import { logger } from '../utils/logger';
import { banStore } from './adminStore';

type Stats = { waiting: number; activePairs: number };
type RedisClient = ReturnType<typeof createClient>;

export interface WaitingEntry extends MatchPreferences {
  id: string;
  queuedAt: number;
}

interface RankedCandidate {
  entry: WaitingEntry;
  score: number;
  sharedInterests: string[];
}

const MATCH_SCAN_LIMIT = 50;
const SWEEP_SCAN_LIMIT = 100;
const WAITING_TTL_SECONDS = 24 * 60 * 60;
const PAIR_TTL_SECONDS = 24 * 60 * 60;
const SWEEP_INTERVAL_MS = 1_000;
const MATCH_LOCK_TTL_MS = 2_000;

const RELAYABLE_EVENTS = new Set([
  'offer',
  'answer',
  'ice-candidate',
  'chat_message',
  'typing',
  'voice_note',
]);

const PAIR_PREFIX = 'vchat:pair:';

/**
 * Atomically claim two waiting users. Fails if either is already paired,
 * either has disconnected, or one of them is the same socket. It also removes
 * both ids from the waiting list so a stale duplicate cannot be re-matched.
 */
const CLAIM_PAIR_SCRIPT = `
local selfPair = KEYS[1]
local candidatePair = KEYS[2]
local selfOnline = KEYS[3]
local candidateOnline = KEYS[4]
local selfMeta = KEYS[5]
local candidateMeta = KEYS[6]
local queue = KEYS[7]
local pairs = KEYS[8]
local selfId = ARGV[1]
local candidateId = ARGV[2]
local ttl = tonumber(ARGV[3])

if selfId == candidateId then return 0 end
if redis.call('EXISTS', selfPair) == 1 then return 0 end
if redis.call('EXISTS', candidatePair) == 1 then return 0 end
if redis.call('EXISTS', selfOnline) == 0 then return 0 end
if redis.call('EXISTS', candidateOnline) == 0 then return 0 end

redis.call('SET', selfPair, candidateId, 'EX', ttl)
redis.call('SET', candidatePair, selfId, 'EX', ttl)
redis.call('DEL', selfOnline, candidateOnline)
redis.call('DEL', selfMeta, candidateMeta)
redis.call('LREM', queue, 0, selfId)
redis.call('LREM', queue, 0, candidateId)
redis.call('INCR', pairs)
return 1
`;

/**
 * Atomically remove one side of a pair. The partner key is only deleted (and
 * the pair counter only decremented) when it still points back at the caller,
 * which makes partner_left fire exactly once even if both sides disconnect at
 * the same time.
 */
const UNPAIR_SCRIPT = `
local pairKey = KEYS[1]
local pairsKey = KEYS[2]
local partnerPrefix = ARGV[1]
local selfId = ARGV[2]

local partner = redis.call('GET', pairKey)
if not partner then return nil end

local partnerKey = partnerPrefix .. partner
local back = redis.call('GET', partnerKey)

redis.call('DEL', pairKey)

if back == selfId then
  redis.call('DEL', partnerKey)
  local count = tonumber(redis.call('GET', pairsKey) or '0')
  if count > 0 then redis.call('DECR', pairsKey) end
  return partner
end

return nil
`;

const RELEASE_LOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

function effectiveInterests(entry: Pick<WaitingEntry, 'interests' | 'useInterests'>): string[] {
  return entry.useInterests ? entry.interests : [];
}

function sharedInterests(entry: WaitingEntry, other: WaitingEntry): string[] {
  const a = effectiveInterests(entry);
  const b = effectiveInterests(other);
  if (!a.length || !b.length) return [];
  return a.filter((tag) => b.includes(tag));
}

/**
 * Whether a waiting entry is willing to accept a partner without a shared
 * interest. A disabled interest filter (or an empty tag list) is always
 * relaxed; otherwise the chosen wait must have elapsed. `null` means Forever
 * and never relaxes.
 */
function isRelaxed(entry: WaitingEntry, now: number): boolean {
  if (effectiveInterests(entry).length === 0) return true;
  if (!entry.useInterests) return true;
  if (entry.waitMs === null) return false;
  return now - entry.queuedAt >= entry.waitMs;
}

interface PairDecision {
  eligible: boolean;
  score: number;
  sharedInterests: string[];
}

/**
 * Y99-style matching rules:
 *  - both sides with no effective interests -> immediate random match
 *  - shared interest -> immediate match
 *  - no shared interest -> only when BOTH sides are relaxed
 */
function evaluatePair(entry: WaitingEntry, other: WaitingEntry, now: number): PairDecision {
  if (entry.mode !== other.mode) {
    return { eligible: false, score: 0, sharedInterests: [] };
  }

  const a = effectiveInterests(entry);
  const b = effectiveInterests(other);
  const common = sharedInterests(entry, other);
  const bothEmpty = a.length === 0 && b.length === 0;

  if (!bothEmpty && common.length === 0) {
    if (!isRelaxed(entry, now) || !isRelaxed(other, now)) {
      return { eligible: false, score: 0, sharedInterests: [] };
    }
  }

  return { eligible: true, score: common.length, sharedInterests: common };
}

function parseInterests(raw: string): unknown[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function isAliveSocket(server: Server | null, socketId: string): boolean {
  if (!server) return true;
  return server.sockets.sockets.has(socketId);
}

/**
 * Matchmaker with two interchangeable backends:
 *
 *  - In-memory (default): waiting list of sanitized preference entries.
 *  - Redis (set REDIS_URL): shared waiting list + metadata hashes + pair keys.
 *
 * A 1s sweep pairs users whose "wait before relaxing" deadline elapsed without
 * a new enqueue. In Redis mode the sweep takes a short SET NX PX lock so only
 * one instance scans at a time; the Lua claim script still guarantees that two
 * instances can never pair the same people twice.
 */
export class MatchService {
  private io: Server | null = null;
  private redis: RedisClient | null = null;

  private waiting: WaitingEntry[] = [];
  private readonly partners = new Map<string, string>();
  private lastRedisStats: Stats = { waiting: 0, activePairs: 0 };

  private readonly locks = new Map<string, Promise<void>>();
  private readonly sweepTimer: NodeJS.Timeout;
  private sweepRunning = false;

  private readonly queueKey = 'vchat:waiting';
  private readonly pairsKey = 'vchat:active_pairs';
  private readonly matchLockKey = 'vchat:matchlock';

  private onlineKey(id: string): string {
    return `vchat:online:${id}`;
  }
  private pairKey(id: string): string {
    return `${PAIR_PREFIX}${id}`;
  }
  private metaKey(id: string): string {
    return `vchat:qmeta:${id}`;
  }

  constructor() {
    this.sweepTimer = setInterval(() => {
      void this.sweep();
    }, SWEEP_INTERVAL_MS);
    // Do not keep the process alive solely for the sweep timer.
    this.sweepTimer.unref();
  }

  bind(io: Server): void {
    this.io = io;
  }

  async initRedis(url: string): Promise<void> {
    if (!url) return;
    const client = createClient({ url });
    client.on('error', (err) => {
      logger.error('redis_error', { error: err });
    });

    try {
      await client.connect();
      this.redis = client;
      logger.info('redis_queue_enabled', {});
    } catch (err) {
      logger.error('redis_queue_unavailable', { error: err });
      try {
        await client.disconnect();
      } catch {
        /* already closed */
      }
    }
  }

  // ---------------- public API ----------------

  async enqueue(socket: Socket, preferences: MatchPreferences): Promise<boolean> {
    return this.withSocketLock(socket.id, () => this.enqueueInternal(socket, preferences));
  }

  /**
   * Leave any current partner/queue entry and immediately search again.
   * `next` uses this so remove + enqueue cannot interleave with another event
   * from the same socket.
   */
  async requeue(socket: Socket, preferences: MatchPreferences): Promise<boolean> {
    return this.withSocketLock(socket.id, async () => {
      await this.removeInternal(socket.id);
      return this.enqueueInternal(socket, preferences);
    });
  }

  async partnerOf(socketId: string): Promise<string | undefined> {
    if (this.redis) {
      const partner = await this.redis.get(this.pairKey(socketId));
      return partner ?? undefined;
    }
    return this.partners.get(socketId);
  }

  /**
   * Relay a validated event to the sender's current partner.
   * Returns false when there is no partner (or when memory mode has a stale
   * partner socket that is no longer connected).
   */
  async relay(from: string, event: string, payload: Record<string, unknown>): Promise<boolean> {
    if (!this.io || !RELAYABLE_EVENTS.has(event)) return false;

    const to = await this.partnerOf(from);
    if (!to || to === from) return false;

    if (!this.redis && !this.io.sockets.sockets.has(to)) {
      return false;
    }

    this.emitTo(to, event, { ...payload, from });
    return true;
  }

  async remove(socketId: string): Promise<void> {
    await this.withSocketLock(socketId, () => this.removeInternal(socketId));
  }

  async stats(): Promise<Stats> {
    if (this.redis) {
      try {
        const [waiting, pairs] = await Promise.all([
          this.redis.lLen(this.queueKey),
          this.redis.get(this.pairsKey),
        ]);
        const parsedPairs = Number(pairs ?? 0);
        const stats = {
          waiting: Number.isFinite(waiting) ? waiting : 0,
          activePairs:
            Number.isFinite(parsedPairs) && parsedPairs > 0 ? parsedPairs : 0,
        };
        this.lastRedisStats = stats;
        return stats;
      } catch (err) {
        logger.warn('stats_redis_unavailable', { error: err });
        return this.lastRedisStats;
      }
    }

    this.cleanupMemoryQueue();
    return {
      waiting: this.waiting.length,
      activePairs: this.memoryPairCount(),
    };
  }

  // ---------------- dispatch ----------------

  private async enqueueInternal(
    socket: Socket,
    preferences: MatchPreferences
  ): Promise<boolean> {
    if (socket.connected === false) return false;
    if (this.redis) {
      return this.enqueueRedis(socket, preferences);
    }
    return this.enqueueMemory(socket, preferences);
  }

  private async removeInternal(socketId: string): Promise<void> {
    if (this.redis) {
      await this.removeRedis(socketId);
      return;
    }
    this.removeMemory(socketId);
  }

  private async withSocketLock<T>(
    socketId: string,
    task: () => Promise<T> | T
  ): Promise<T> {
    const previous = this.locks.get(socketId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.locks.set(socketId, gate);

    try {
      await previous.catch(() => undefined);
      return await task();
    } finally {
      release();
      if (this.locks.get(socketId) === gate) {
        this.locks.delete(socketId);
      }
    }
  }

  // ---------------- in-memory backend ----------------

  private enqueueMemory(socket: Socket, preferences: MatchPreferences): boolean {
    const id = socket.id;
    this.cleanupMemoryQueue();

    if (this.partners.has(id)) return false;

    const now = Date.now();
    const existingIndex = this.waiting.findIndex((entry) => entry.id === id);

    let entry: WaitingEntry;
    if (existingIndex !== -1) {
      // Keep the original queuedAt so repeated find_match calls cannot reset
      // the user's wait/relax deadline.
      entry = {
        ...this.waiting[existingIndex],
        ...preferences,
        id,
      };
      this.waiting[existingIndex] = entry;
    } else {
      entry = { id, ...preferences, queuedAt: now };
      this.waiting.push(entry);
    }

    const best = this.findBestMemory(entry, now);
    if (best) {
      const decision = evaluatePair(entry, best, now);
      this.waiting = this.waiting.filter(
        (waiting) => waiting.id !== entry.id && waiting.id !== best.id
      );
      this.pairMemory(entry.id, best.id, decision.sharedInterests, entry.mode);
      return true;
    }

    if (existingIndex === -1) {
      this.emitSocket(socket, 'waiting');
    }
    return true;
  }

  private findBestMemory(
    entry: WaitingEntry,
    now: number,
    excluded?: Set<string>
  ): WaitingEntry | null {
    let best: WaitingEntry | null = null;
    let bestScore = -1;

    for (const candidate of this.waiting) {
      if (candidate.id === entry.id) continue;
      if (excluded?.has(candidate.id)) continue;
      if (this.partners.has(candidate.id)) continue;
      if (!isAliveSocket(this.io, candidate.id)) continue;

      const decision = evaluatePair(entry, candidate, now);
      if (!decision.eligible) continue;

      const isBetter =
        decision.score > bestScore ||
        (decision.score === bestScore &&
          (best === null ||
            candidate.queuedAt < best.queuedAt ||
            (candidate.queuedAt === best.queuedAt && candidate.id < best.id)));

      if (isBetter) {
        best = candidate;
        bestScore = decision.score;
      }
    }

    return best;
  }

  private pairMemory(a: string, b: string, common: string[], mode: MatchMode): void {
    if (a === b) return;
    if (this.partners.has(a) || this.partners.has(b)) return;

    this.partners.set(a, b);
    this.partners.set(b, a);
    this.emitMatched(a, b, common, mode);
  }

  private removeMemory(socketId: string): void {
    this.waiting = this.waiting.filter((entry) => entry.id !== socketId);

    const partner = this.partners.get(socketId);
    if (!partner || partner === socketId) {
      this.partners.delete(socketId);
      return;
    }

    this.partners.delete(socketId);
    if (this.partners.get(partner) === socketId) {
      this.partners.delete(partner);
      this.emitPartnerLeft(partner);
      logger.info('match_ended', {
        a: socketId,
        b: partner,
        aIp: banStore.getIp(socketId),
        bIp: banStore.getIp(partner),
        backend: 'memory',
      });
    }
  }

  private cleanupMemoryQueue(): void {
    this.waiting = this.waiting.filter(
      (entry) => !this.partners.has(entry.id) && isAliveSocket(this.io, entry.id)
    );
  }

  private memoryPairCount(): number {
    let count = 0;
    for (const [a, b] of this.partners) {
      if (a < b && this.partners.get(b) === a) count += 1;
    }
    return count;
  }

  private sweepMemory(): void {
    this.cleanupMemoryQueue();
    if (this.waiting.length < 2) return;

    const now = Date.now();
    const paired = new Set<string>();
    const newPairs: Array<{
      a: string;
      b: string;
      common: string[];
      mode: MatchMode;
    }> = [];

    // Snapshot: pairing mutates this.waiting only after the scan.
    for (const entry of this.waiting) {
      if (paired.has(entry.id)) continue;
      if (this.partners.has(entry.id)) continue;
      if (!isAliveSocket(this.io, entry.id)) continue;

      const best = this.findBestMemory(entry, now, paired);
      if (!best) continue;

      const decision = evaluatePair(entry, best, now);
      paired.add(entry.id);
      paired.add(best.id);
      newPairs.push({
        a: entry.id,
        b: best.id,
        common: decision.sharedInterests,
        mode: entry.mode,
      });
    }

    if (!newPairs.length) return;

    const pairedIds = new Set(newPairs.flatMap((pair) => [pair.a, pair.b]));
    this.waiting = this.waiting.filter((entry) => !pairedIds.has(entry.id));

    for (const pair of newPairs) {
      this.pairMemory(pair.a, pair.b, pair.common, pair.mode);
    }
  }

  // ---------------- redis backend ----------------

  private async enqueueRedis(
    socket: Socket,
    preferences: MatchPreferences
  ): Promise<boolean> {
    const redis = this.redis!;
    const id = socket.id;

    if (await redis.exists(this.pairKey(id))) {
      // Already paired; make sure no stale queue/meta remains.
      await redis.lRem(this.queueKey, 0, id);
      await Promise.all([
        redis.del(this.onlineKey(id)),
        redis.del(this.metaKey(id)),
      ]);
      return false;
    }

    const now = Date.now();
    const position = await redis.lPos(this.queueKey, id);
    let queuedAt = now;

    if (position !== null) {
      const existingMeta = await redis.hGetAll(this.metaKey(id));
      const parsedQueuedAt = Number(existingMeta.queuedAt);
      if (Number.isFinite(parsedQueuedAt) && parsedQueuedAt > 0) {
        queuedAt = parsedQueuedAt;
      }
    }

    const self: WaitingEntry = { id, ...preferences, queuedAt };

    await redis.set(this.onlineKey(id), '1', { EX: WAITING_TTL_SECONDS });
    await redis.hSet(this.metaKey(id), {
      interests: JSON.stringify(self.interests),
      mode: self.mode,
      useInterests: self.useInterests ? '1' : '0',
      waitMs: self.waitMs === null ? '' : String(self.waitMs),
      queuedAt: String(self.queuedAt),
    });
    await redis.expire(this.metaKey(id), WAITING_TTL_SECONDS);

    if (position === null) {
      await redis.rPush(this.queueKey, id);
    }

    const candidates = await this.loadRedisCandidates(id);
    const ranked = this.rankCandidates(self, candidates, now);

    for (const candidate of ranked) {
      const claimed = await this.tryClaimPair(redis, id, candidate.entry.id);
      if (claimed) {
        this.emitMatched(id, candidate.entry.id, candidate.sharedInterests, self.mode);
        return true;
      }
    }

    // A concurrent instance may have paired us while we were scanning.
    if (await redis.exists(this.pairKey(id))) {
      return false;
    }

    socket.emit('waiting');
    return true;
  }

  private async loadRedisCandidates(selfId: string): Promise<WaitingEntry[]> {
    const redis = this.redis!;
    const ids = await redis.lRange(this.queueKey, 0, MATCH_SCAN_LIMIT - 1);
    const candidates: WaitingEntry[] = [];

    for (const id of ids) {
      if (id === selfId) continue;

      const [online, paired] = await Promise.all([
        redis.exists(this.onlineKey(id)),
        redis.exists(this.pairKey(id)),
      ]);

      if (!online || paired) {
        // Stale queue entry: remove it instead of re-queueing it forever.
        await redis.lRem(this.queueKey, 0, id);
        await Promise.all([
          redis.del(this.onlineKey(id)),
          redis.del(this.metaKey(id)),
        ]);
        continue;
      }

      const raw = await redis.hGetAll(this.metaKey(id));
      const entry = this.entryFromMeta(id, raw);
      if (!entry) {
        await redis.lRem(this.queueKey, 0, id);
        await Promise.all([
          redis.del(this.onlineKey(id)),
          redis.del(this.metaKey(id)),
        ]);
        continue;
      }

      candidates.push(entry);
    }

    return candidates;
  }

  private rankCandidates(
    entry: WaitingEntry,
    candidates: WaitingEntry[],
    now: number,
    excluded?: Set<string>
  ): RankedCandidate[] {
    const ranked: RankedCandidate[] = [];

    for (const candidate of candidates) {
      if (candidate.id === entry.id) continue;
      if (excluded?.has(candidate.id)) continue;

      const decision = evaluatePair(entry, candidate, now);
      if (!decision.eligible) continue;

      ranked.push({
        entry: candidate,
        score: decision.score,
        sharedInterests: decision.sharedInterests,
      });
    }

    ranked.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.entry.queuedAt !== b.entry.queuedAt) {
        return a.entry.queuedAt - b.entry.queuedAt;
      }
      return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
    });

    return ranked;
  }

  private entryFromMeta(
    id: string,
    raw: Record<string, string>
  ): WaitingEntry | null {
    const parsedQueuedAt = Number(raw.queuedAt);
    if (!Number.isFinite(parsedQueuedAt) || parsedQueuedAt <= 0) return null;

    const preferences = sanitizeMatchPreferences({
      interests: parseInterests(raw.interests ?? ''),
      mode: raw.mode,
      useInterests: raw.useInterests !== '0',
      waitMs: raw.waitMs === '' ? null : Number(raw.waitMs),
    });

    return { id, ...preferences, queuedAt: parsedQueuedAt };
  }

  private async tryClaimPair(
    redis: RedisClient,
    selfId: string,
    candidateId: string
  ): Promise<boolean> {
    const result = await redis.eval(CLAIM_PAIR_SCRIPT, {
      keys: [
        this.pairKey(selfId),
        this.pairKey(candidateId),
        this.onlineKey(selfId),
        this.onlineKey(candidateId),
        this.metaKey(selfId),
        this.metaKey(candidateId),
        this.queueKey,
        this.pairsKey,
      ],
      arguments: [selfId, candidateId, String(PAIR_TTL_SECONDS)],
    });

    return Number(result) === 1;
  }

  private async removeRedis(socketId: string): Promise<void> {
    const redis = this.redis!;

    await redis.lRem(this.queueKey, 0, socketId);
    await Promise.all([
      redis.del(this.onlineKey(socketId)),
      redis.del(this.metaKey(socketId)),
    ]);

    const partner = await redis.eval(UNPAIR_SCRIPT, {
      keys: [this.pairKey(socketId), this.pairsKey],
      arguments: [PAIR_PREFIX, socketId],
    });

    if (typeof partner === 'string' && partner) {
      this.emitPartnerLeft(partner);
      logger.info('match_ended', {
        a: socketId,
        b: partner,
        aIp: banStore.getIp(socketId),
        bIp: banStore.getIp(partner),
        backend: 'redis',
      });
    }
  }

  private async sweepRedis(): Promise<void> {
    const redis = this.redis!;
    const token = randomUUID();

    const locked = await redis.set(this.matchLockKey, token, {
      NX: true,
      PX: MATCH_LOCK_TTL_MS,
    });
    if (locked === null) return;

    try {
      const ids = await redis.lRange(this.queueKey, 0, SWEEP_SCAN_LIMIT - 1);
      if (ids.length < 2) return;

      const entries: WaitingEntry[] = [];

      for (const id of ids) {
        const [online, paired] = await Promise.all([
          redis.exists(this.onlineKey(id)),
          redis.exists(this.pairKey(id)),
        ]);

        if (!online || paired) {
          await redis.lRem(this.queueKey, 0, id);
          await Promise.all([
            redis.del(this.onlineKey(id)),
            redis.del(this.metaKey(id)),
          ]);
          continue;
        }

        const raw = await redis.hGetAll(this.metaKey(id));
        const entry = this.entryFromMeta(id, raw);
        if (!entry) {
          await redis.lRem(this.queueKey, 0, id);
          await Promise.all([
            redis.del(this.onlineKey(id)),
            redis.del(this.metaKey(id)),
          ]);
          continue;
        }

        entries.push(entry);
      }

      const now = Date.now();
      const paired = new Set<string>();

      for (const entry of entries) {
        if (paired.has(entry.id)) continue;

        const ranked = this.rankCandidates(entry, entries, now, paired);
        for (const candidate of ranked) {
          const claimed = await this.tryClaimPair(redis, entry.id, candidate.entry.id);
          if (!claimed) continue;

          paired.add(entry.id);
          paired.add(candidate.entry.id);
          this.emitMatched(
            entry.id,
            candidate.entry.id,
            candidate.sharedInterests,
            entry.mode
          );
          break;
        }
      }
    } finally {
      try {
        await redis.eval(RELEASE_LOCK_SCRIPT, {
          keys: [this.matchLockKey],
          arguments: [token],
        });
      } catch (err) {
        logger.warn('match_sweep_lock_release_failed', { error: err });
      }
    }
  }

  private async sweep(): Promise<void> {
    if (this.sweepRunning) return;
    this.sweepRunning = true;

    try {
      if (this.redis) {
        await this.sweepRedis();
      } else {
        this.sweepMemory();
      }
    } catch (err) {
      logger.error('match_sweep_error', { error: err });
    } finally {
      this.sweepRunning = false;
    }
  }

  // ---------------- emissions ----------------

  private emitMatched(
    a: string,
    b: string,
    common: string[],
    mode: MatchMode
  ): void {
    const room = `room:${a}:${b}`;

    this.emitTo(a, 'matched', {
      partnerId: b,
      initiator: true,
      room,
      sharedInterests: common,
      mode,
    });
    this.emitTo(b, 'matched', {
      partnerId: a,
      initiator: false,
      room,
      sharedInterests: common,
      mode,
    });

    logger.info('match_created', {
      a,
      b,
      mode,
      sharedInterests: common.length,
      aIp: banStore.getIp(a),
      bIp: banStore.getIp(b),
      backend: this.redis ? 'redis' : 'memory',
    });
  }

  private emitPartnerLeft(socketId: string): void {
    this.emitTo(socketId, 'partner_left');
  }

  private emitTo(target: string, event: string, payload?: unknown): void {
    if (!this.io) return;
    try {
      if (payload === undefined) {
        this.io.to(target).emit(event);
      } else {
        this.io.to(target).emit(event, payload);
      }
    } catch (err) {
      logger.warn('socket_emit_failed', { target, event, error: err });
    }
  }

  private emitSocket(socket: Socket, event: string, payload?: unknown): void {
    try {
      if (payload === undefined) {
        socket.emit(event);
      } else {
        socket.emit(event, payload);
      }
    } catch (err) {
      logger.warn('socket_emit_failed', {
        target: socket.id,
        event,
        error: err,
      });
    }
  }
}
