import { randomUUID } from 'crypto';
import { sanitizeLabel } from '../utils/interests';
import { MAX_CHAT_LENGTH } from '../utils/validation';

/**
 * In-memory custom interest groups (text rooms).
 *
 * This registry is intentionally single-instance, like the bundled admin
 * store. When REDIS_URL is used for the 1:1 matcher, group membership is
 * still local to each process; running multiple app instances would require
 * a shared group store. Non-seeded rooms are deleted immediately when they
 * become empty. Seeded rooms stay forever.
 */

export const MAX_GROUPS = 40;
export const MAX_GROUP_MEMBERS = 30;
export const MAX_GROUP_HISTORY = 100;
export const GROUP_NAME_MIN = 3;
export const GROUP_NAME_MAX = 30;
export const GROUP_TOPIC_MIN = 2;
export const GROUP_TOPIC_MAX = 24;

export interface GroupInfo {
  id: string;
  name: string;
  interest: string;
  members: number;
  createdAt: number;
}

export interface GroupMember {
  id: string;
  name: string;
}

export interface GroupMessage {
  id: string;
  groupId: string;
  from: string;
  senderName: string;
  text: string;
  at: number;
}

export type GroupResult<T> = ({ ok: true } & T) | { ok: false; reason: string };

interface GroupRecord {
  id: string;
  name: string;
  nameKey: string;
  interest: string;
  createdAt: number;
  seeded: boolean;
  members: Map<string, GroupMember>;
  messages: GroupMessage[];
}

const SEEDS: Array<{ id: string; name: string; interest: string }> = [
  { id: 'music', name: 'Music', interest: 'music' },
  { id: 'gaming', name: 'Gaming', interest: 'gaming' },
  { id: 'movies', name: 'Movies', interest: 'movies' },
  { id: 'travel', name: 'Travel', interest: 'travel' },
  { id: 'anime', name: 'Anime', interest: 'anime' },
  { id: 'tech', name: 'Tech', interest: 'tech' },
];

function roomName(groupId: string): string {
  return `group:${groupId}`;
}

export class GroupService {
  private readonly groups = new Map<string, GroupRecord>();
  private readonly membership = new Map<string, string>();

  constructor() {
    const now = Date.now();
    for (const seed of SEEDS) {
      this.groups.set(seed.id, {
        id: seed.id,
        name: seed.name,
        nameKey: seed.name.toLowerCase(),
        interest: seed.interest,
        createdAt: now,
        seeded: true,
        members: new Map(),
        messages: [],
      });
    }
  }

  /** Anonymous display name derived only from the socket id. Never an IP. */
  guestName(socketId: string): string {
    const suffix = socketId
      .slice(-4)
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '0');
    return `Guest-${suffix || '0000'}`;
  }

  roomFor(groupId: string): string {
    return roomName(groupId);
  }

  list(): GroupInfo[] {
    return Array.from(this.groups.values()).map((group) => this.info(group));
  }

  hasGroup(groupId: string): boolean {
    return this.groups.has(groupId);
  }

  membershipOf(socketId: string): string | undefined {
    return this.membership.get(socketId);
  }

  canJoin(
    socketId: string,
    groupId: unknown
  ): GroupResult<{ group: GroupInfo; alreadyMember: boolean }> {
    if (typeof groupId !== 'string' || !groupId) {
      return { ok: false, reason: 'Invalid group.' };
    }

    const group = this.groups.get(groupId);
    if (!group) return { ok: false, reason: 'Group not found.' };

    const current = this.membership.get(socketId);
    if (current === groupId) {
      return { ok: true, group: this.info(group), alreadyMember: true };
    }
    if (current) {
      return { ok: false, reason: 'Leave your current group first.' };
    }
    if (group.members.size >= MAX_GROUP_MEMBERS) {
      return { ok: false, reason: 'This group is full.' };
    }

    return { ok: true, group: this.info(group), alreadyMember: false };
  }

  create(
    socketId: string,
    rawName: unknown,
    rawInterest: unknown
  ): GroupResult<{ group: GroupInfo; members: GroupMember[]; member: GroupMember }> {
    if (this.membership.has(socketId)) {
      return { ok: false, reason: 'Leave your current group first.' };
    }

    const name = sanitizeLabel(rawName, GROUP_NAME_MIN, GROUP_NAME_MAX);
    if (!name) {
      return {
        ok: false,
        reason: `Group name must be ${GROUP_NAME_MIN}-${GROUP_NAME_MAX} characters.`,
      };
    }

    const interest = sanitizeLabel(rawInterest, GROUP_TOPIC_MIN, GROUP_TOPIC_MAX);
    if (!interest) {
      return {
        ok: false,
        reason: `Topic must be ${GROUP_TOPIC_MIN}-${GROUP_TOPIC_MAX} characters.`,
      };
    }

    if (this.groups.size >= MAX_GROUPS) {
      return { ok: false, reason: 'Room limit reached. Try joining an existing group.' };
    }

    const nameKey = name.toLowerCase();
    for (const group of this.groups.values()) {
      if (group.nameKey === nameKey) {
        return { ok: false, reason: 'A group with that name already exists.' };
      }
    }

    const member: GroupMember = {
      id: socketId,
      name: this.guestName(socketId),
    };

    const record: GroupRecord = {
      id: `g_${randomUUID()}`,
      name,
      nameKey,
      interest,
      createdAt: Date.now(),
      seeded: false,
      members: new Map([[socketId, member]]),
      messages: [],
    };

    this.groups.set(record.id, record);
    this.membership.set(socketId, record.id);

    return {
      ok: true,
      group: this.info(record),
      members: Array.from(record.members.values()),
      member,
    };
  }

  join(
    socketId: string,
    groupId: unknown
  ): GroupResult<{
    group: GroupInfo;
    members: GroupMember[];
    member: GroupMember;
    newlyJoined: boolean;
  }> {
    const check = this.canJoin(socketId, groupId);
    if (!check.ok) return check;

    const group = this.groups.get(check.group.id);
    if (!group) return { ok: false, reason: 'Group not found.' };

    const existing = group.members.get(socketId);
    if (existing) {
      return {
        ok: true,
        group: this.info(group),
        members: Array.from(group.members.values()),
        member: existing,
        newlyJoined: false,
      };
    }

    const member: GroupMember = {
      id: socketId,
      name: this.guestName(socketId),
    };
    group.members.set(socketId, member);
    this.membership.set(socketId, group.id);

    return {
      ok: true,
      group: this.info(group),
      members: Array.from(group.members.values()),
      member,
      newlyJoined: true,
    };
  }

  leave(
    socketId: string,
    groupId: unknown
  ): GroupResult<{
    groupId: string;
    groupName: string;
    memberName: string;
    deleted: boolean;
  }> {
    if (typeof groupId !== 'string' || !groupId) {
      return { ok: false, reason: 'Invalid group.' };
    }
    if (this.membership.get(socketId) !== groupId) {
      return { ok: false, reason: 'You are not in that group.' };
    }

    return this.removeMembership(socketId, groupId);
  }

  /** Remove a socket from whichever group it is in (disconnect / matchmaking). */
  leaveBySocket(socketId: string):
    | {
        groupId: string;
        groupName: string;
        memberName: string;
        deleted: boolean;
      }
    | null {
    const groupId = this.membership.get(socketId);
    if (!groupId) return null;
    const result = this.removeMembership(socketId, groupId);
    return result.ok ? result : null;
  }

  recordMessage(
    socketId: string,
    text: string
  ): GroupResult<{ message: GroupMessage; groupId: string; room: string }> {
    const groupId = this.membership.get(socketId);
    if (!groupId) return { ok: false, reason: 'Join a group before chatting.' };

    const group = this.groups.get(groupId);
    if (!group) return { ok: false, reason: 'Group not found.' };

    const member = group.members.get(socketId);
    if (!member) return { ok: false, reason: 'Join a group before chatting.' };

    const trimmed = text.trim().slice(0, MAX_CHAT_LENGTH);
    if (!trimmed) return { ok: false, reason: 'Message text is required.' };

    const message: GroupMessage = {
      id: randomUUID(),
      groupId,
      from: socketId,
      senderName: member.name,
      text: trimmed,
      at: Date.now(),
    };

    group.messages.push(message);
    if (group.messages.length > MAX_GROUP_HISTORY) {
      group.messages.splice(0, group.messages.length - MAX_GROUP_HISTORY);
    }

    return { ok: true, message, groupId, room: roomName(groupId) };
  }

  private removeMembership(
    socketId: string,
    groupId: string
  ): GroupResult<{
    groupId: string;
    groupName: string;
    memberName: string;
    deleted: boolean;
  }> {
    const group = this.groups.get(groupId);
    if (!group) {
      this.membership.delete(socketId);
      return { ok: false, reason: 'Group not found.' };
    }

    const member = group.members.get(socketId);
    group.members.delete(socketId);
    this.membership.delete(socketId);

    let deleted = false;
    if (group.members.size === 0 && !group.seeded) {
      this.groups.delete(groupId);
      deleted = true;
    }

    return {
      ok: true,
      groupId,
      groupName: group.name,
      memberName: member?.name ?? this.guestName(socketId),
      deleted,
    };
  }

  private info(group: GroupRecord): GroupInfo {
    return {
      id: group.id,
      name: group.name,
      interest: group.interest,
      members: group.members.size,
      createdAt: group.createdAt,
    };
  }
}

export const groupService = new GroupService();
