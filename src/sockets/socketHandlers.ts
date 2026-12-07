import { Server, Socket } from 'socket.io';
import { MatchService } from '../services/matchingService';
import {
  GroupService,
  GROUP_NAME_MAX,
  GROUP_NAME_MIN,
  GROUP_TOPIC_MAX,
  GROUP_TOPIC_MIN,
} from '../services/groupService';
import { banStore } from '../services/adminStore';
import { lookupGeo } from '../services/geoService';
import { containsExplicitText, filterExplicitText } from '../utils/stringFilter';
import { getClientIp } from '../utils/clientIp';
import { isOwnerIp } from '../utils/owner';
import { sanitizeMatchPreferences } from '../utils/matchPreferences';
import { sanitizeLabel } from '../utils/interests';
import { SocketRateLimiter } from '../utils/rateLimiter';
import { logger } from '../utils/logger';
import {
  MAX_CHAT_LENGTH,
  asRecord,
  readChatText,
  readIceCandidate,
  readSdp,
  readVoiceNote,
} from '../utils/validation';

type NotifyEvent = 'message_rejected' | 'report_ignored' | 'group_error';
type AsyncHandler = (payload?: unknown) => Promise<void> | void;

/**
 * Registers every Socket.io event handler.
 *
 * Events:
 *  - find_match / next : 1:1 queue with mode + interest preferences
 *  - offer/answer/ice  : WebRTC session description exchange
 *  - chat_message      : moderated 1:1 text chat
 *  - typing            : relay typing indicator to partner
 *  - voice_note        : relay a validated audio note to the 1:1 partner
 *  - report            : flag the current partner and disconnect
 *  - group_*           : text-only interest rooms (no WebRTC)
 *  - disconnect        : cleanup + live monitoring
 */
export function registerSocketHandlers(
  io: Server,
  matches: MatchService,
  groups: GroupService
): void {
  const limiter = new SocketRateLimiter();

  io.on('connection', (socket: Socket) => {
    const sid = socket.id;
    const ip = getClientIp(socket);
    const owner = isOwnerIp(ip);

    // The owner device can never be banned.
    if (!owner && banStore.isBanned(ip)) {
      logger.warn('socket_rejected_banned', { socketId: sid, ip });
      socket.emit('banned', { reason: 'You are banned from this service.' });
      socket.disconnect(true);
      return;
    }

    banStore.registerConnection(sid, ip);
    logger.info('socket_connect', { socketId: sid, ip, owner });
    socket.emit('owner_mode', { owner });

    // Resolve approximate location asynchronously; monitoring never blocks.
    lookupGeo(ip)
      .then((geo) => banStore.setGeo(sid, geo.country, geo.city))
      .catch((err) => logger.warn('geo_lookup_failed', { socketId: sid, ip, error: err }));

    const notifyError = (event: NotifyEvent, reason: string): void => {
      try {
        socket.emit(event, { reason });
      } catch (err) {
        logger.warn('socket_emit_failed', { target: sid, event, error: err });
      }
    };

    // Wrap async listeners so a rejected promise can never become an
    // unhandled rejection and take the process down.
    const on = (
      event: string,
      handler: AsyncHandler,
      notify?: NotifyEvent
    ): void => {
      socket.on(event, (payload?: unknown) => {
        Promise.resolve()
          .then(() => handler(payload))
          .catch((err) => {
            logger.error('socket_handler_error', {
              event,
              socketId: sid,
              ip,
              error: err,
            });
            if (notify) {
              notifyError(notify, 'Something went wrong. Please try again.');
            }
          });
      });
    };

    /** Leaving a group is required before joining the 1:1 pool. */
    const leaveGroupForMatch = async (reason: string): Promise<void> => {
      const left = groups.leaveBySocket(sid);
      if (!left) return;

      const room = groups.roomFor(left.groupId);
      await socket.leave(room);
      socket.emit('group_left', { groupId: left.groupId });
      io.to(room).emit('group_system', {
        groupId: left.groupId,
        text: `${left.memberName} left the room.`,
      });
      logger.info('group_leave', {
        socketId: sid,
        ip,
        groupId: left.groupId,
        reason,
        deleted: left.deleted,
      });
    };

    // ---- 1:1 matchmaking ----

    on(
      'find_match',
      async (payload) => {
        if (!limiter.consume(sid, 'match')) {
          notifyError(
            'message_rejected',
            'Too many match requests. Please wait a moment.'
          );
          return;
        }

        await leaveGroupForMatch('matchmaking');
        const preferences = sanitizeMatchPreferences(payload);
        await matches.enqueue(socket, preferences);
      },
      'message_rejected'
    );

    on(
      'next',
      async (payload) => {
        if (!limiter.consume(sid, 'match')) {
          notifyError(
            'message_rejected',
            'Too many match requests. Please wait a moment.'
          );
          return;
        }

        await leaveGroupForMatch('matchmaking');
        const preferences = sanitizeMatchPreferences(payload);
        await matches.requeue(socket, preferences);
      },
      'message_rejected'
    );

    on('leave', async () => {
      await matches.remove(sid);
    });

    // ---- WebRTC signaling relay ----

    on('offer', async (payload) => {
      if (!limiter.consume(sid, 'signal')) return;
      const sdp = readSdp(payload, 'offer');
      if (!sdp) return;
      await matches.relay(sid, 'offer', { sdp });
    });

    on('answer', async (payload) => {
      if (!limiter.consume(sid, 'signal')) return;
      const sdp = readSdp(payload, 'answer');
      if (!sdp) return;
      await matches.relay(sid, 'answer', { sdp });
    });

    on('ice-candidate', async (payload) => {
      if (!limiter.consume(sid, 'signal')) return;
      const candidate = readIceCandidate(payload);
      if (!candidate) return;
      await matches.relay(sid, 'ice-candidate', { candidate });
    });

    // ---- Moderated 1:1 text chat ----

    on(
      'chat_message',
      async (payload) => {
        if (!limiter.consume(sid, 'chat')) {
          notifyError(
            'message_rejected',
            'You are sending messages too fast. Please slow down.'
          );
          return;
        }

        const parsed = readChatText(payload);
        if (!parsed) return;
        if (parsed.tooLong) {
          notifyError(
            'message_rejected',
            `Messages are limited to ${MAX_CHAT_LENGTH} characters.`
          );
          return;
        }

        const raw = parsed.text.trim();
        if (!raw) return;

        const partnerId = await matches.partnerOf(sid);
        if (!partnerId) {
          notifyError('message_rejected', 'You are not connected to anyone.');
          return;
        }

        if (containsExplicitText(raw)) {
          banStore.recordBlockedMessage(ip);
          logger.info('chat_blocked', {
            socketId: sid,
            ip,
            channel: 'direct',
          });
          socket.emit('message_rejected', {
            reason: 'Explicit language is not allowed.',
          });
          io.to(partnerId).emit('message_rejected', {
            reason: 'A message from your partner was blocked.',
          });
          return;
        }

        await matches.relay(sid, 'chat_message', {
          text: filterExplicitText(raw),
        });
      },
      'message_rejected'
    );

    on('typing', async () => {
      if (!limiter.consume(sid, 'typing')) return;
      await matches.relay(sid, 'typing', {});
    });

    // ---- Voice notes (1:1 only) ----

    on(
      'voice_note',
      async (payload) => {
        if (!limiter.consume(sid, 'voice')) {
          notifyError(
            'message_rejected',
            'Voice notes are limited to one every 3 seconds.'
          );
          return;
        }

        const note = readVoiceNote(payload);
        if (!note) {
          notifyError('message_rejected', 'Invalid voice note.');
          return;
        }

        const partnerId = await matches.partnerOf(sid);
        if (!partnerId) {
          notifyError(
            'message_rejected',
            'Voice notes are only available in 1:1 chats.'
          );
          return;
        }

        const delivered = await matches.relay(sid, 'voice_note', {
          data: note.data,
          duration: note.duration,
        });
        if (!delivered) {
          notifyError('message_rejected', 'Your partner is no longer connected.');
          return;
        }

        // Never log the audio payload.
        logger.info('voice_note_relayed', {
          socketId: sid,
          ip,
          duration: note.duration,
          bytes: note.data.length,
        });
      },
      'message_rejected'
    );

    // ---- Report: record only the reported partner, never the reporter ----

    on(
      'report',
      async () => {
        if (owner) {
          socket.emit('report_ignored', {
            reason: 'Owner device: reporting is disabled.',
          });
          return;
        }

        if (!limiter.consume(sid, 'report')) {
          socket.emit('report_ignored', {
            reason: 'You are reporting too frequently. Please wait.',
          });
          return;
        }

        const partnerId = await matches.partnerOf(sid);
        if (!partnerId) {
          socket.emit('report_ignored', {
            reason: 'There is no active chat to report.',
          });
          return;
        }

        const partnerSocket = io.sockets.sockets.get(partnerId);
        const partnerIp = partnerSocket ? getClientIp(partnerSocket) : undefined;

        if (partnerIp && !isOwnerIp(partnerIp)) {
          banStore.report(partnerIp, 'reported-by-partner');
        }

        logger.info('report_submitted', {
          socketId: sid,
          ip,
          targetId: partnerId,
          targetIp: partnerIp,
        });

        // Immediately separate the reporter from the reported user.
        await matches.remove(sid);
        socket.emit('report_received');
      },
      'report_ignored'
    );

    // ---- Custom interest groups (text rooms) ----

    on(
      'group_list',
      async () => {
        if (!limiter.consume(sid, 'group')) {
          notifyError('group_error', 'Please wait a moment and try again.');
          return;
        }
        socket.emit('groups', { groups: groups.list() });
      },
      'group_error'
    );

    on(
      'group_create',
      async (payload) => {
        if (!limiter.consume(sid, 'group')) {
          notifyError('group_error', 'Please wait a moment and try again.');
          return;
        }

        const record = asRecord(payload);
        if (!record) {
          notifyError('group_error', 'Invalid group request.');
          return;
        }

        // Validate before leaving a 1:1 partner so a bad request has no side
        // effects.
        const name = sanitizeLabel(record.name, GROUP_NAME_MIN, GROUP_NAME_MAX);
        const interest = sanitizeLabel(
          record.interest,
          GROUP_TOPIC_MIN,
          GROUP_TOPIC_MAX
        );
        if (!name || !interest) {
          notifyError(
            'group_error',
            `Use a ${GROUP_NAME_MIN}-${GROUP_NAME_MAX} character name and a ${GROUP_TOPIC_MIN}-${GROUP_TOPIC_MAX} character topic.`
          );
          return;
        }

        if (groups.membershipOf(sid)) {
          notifyError('group_error', 'Leave your current group first.');
          return;
        }

        await matches.remove(sid);

        const result = groups.create(sid, name, interest);
        if (!result.ok) {
          notifyError('group_error', result.reason);
          return;
        }

        const room = groups.roomFor(result.group.id);
        await socket.join(room);

        socket.emit('group_created', { group: result.group });
        socket.emit('group_joined', {
          group: result.group,
          members: result.members,
        });
        io.to(room).emit('group_system', {
          groupId: result.group.id,
          text: `${result.member.name} created the room.`,
        });

        logger.info('group_created', {
          socketId: sid,
          ip,
          groupId: result.group.id,
          members: result.members.length,
        });
      },
      'group_error'
    );

    on(
      'group_join',
      async (payload) => {
        if (!limiter.consume(sid, 'group')) {
          notifyError('group_error', 'Please wait a moment and try again.');
          return;
        }

        const groupId = asRecord(payload)?.groupId;
        if (typeof groupId !== 'string' || !groupId) {
          notifyError('group_error', 'Invalid group.');
          return;
        }

        const check = groups.canJoin(sid, groupId);
        if (!check.ok) {
          notifyError('group_error', check.reason);
          return;
        }

        await matches.remove(sid);

        const result = groups.join(sid, groupId);
        if (!result.ok) {
          notifyError('group_error', result.reason);
          return;
        }

        const room = groups.roomFor(result.group.id);
        await socket.join(room);

        socket.emit('group_joined', {
          group: result.group,
          members: result.members,
        });

        if (result.newlyJoined) {
          io.to(room).emit('group_system', {
            groupId: result.group.id,
            text: `${result.member.name} joined the room.`,
          });
          logger.info('group_join', {
            socketId: sid,
            ip,
            groupId: result.group.id,
            members: result.group.members,
          });
        }
      },
      'group_error'
    );

    on(
      'group_leave',
      async (payload) => {
        if (!limiter.consume(sid, 'group')) {
          notifyError('group_error', 'Please wait a moment and try again.');
          return;
        }

        const groupId = asRecord(payload)?.groupId;
        if (typeof groupId !== 'string' || !groupId) {
          notifyError('group_error', 'Invalid group.');
          return;
        }

        const result = groups.leave(sid, groupId);
        if (!result.ok) {
          notifyError('group_error', result.reason);
          return;
        }

        const room = groups.roomFor(result.groupId);
        await socket.leave(room);
        socket.emit('group_left', { groupId: result.groupId });
        io.to(room).emit('group_system', {
          groupId: result.groupId,
          text: `${result.memberName} left the room.`,
        });

        logger.info('group_leave', {
          socketId: sid,
          ip,
          groupId: result.groupId,
          reason: 'requested',
          deleted: result.deleted,
        });
      },
      'group_error'
    );

    on(
      'group_message',
      async (payload) => {
        if (!limiter.consume(sid, 'group_chat')) {
          notifyError(
            'message_rejected',
            'You are sending messages too fast. Please slow down.'
          );
          return;
        }

        const parsed = readChatText(payload);
        if (!parsed) {
          notifyError('group_error', 'Message text is required.');
          return;
        }
        if (parsed.tooLong) {
          notifyError(
            'message_rejected',
            `Messages are limited to ${MAX_CHAT_LENGTH} characters.`
          );
          return;
        }

        const raw = parsed.text.trim();
        if (!raw) return;

        const groupId = groups.membershipOf(sid);
        if (!groupId) {
          notifyError('group_error', 'Join a group before chatting.');
          return;
        }

        if (containsExplicitText(raw)) {
          banStore.recordBlockedMessage(ip);
          logger.info('chat_blocked', {
            socketId: sid,
            ip,
            channel: 'group',
            groupId,
          });
          socket.emit('message_rejected', {
            reason: 'Explicit language is not allowed.',
          });
          return;
        }

        const result = groups.recordMessage(sid, filterExplicitText(raw));
        if (!result.ok) {
          notifyError('group_error', result.reason);
          return;
        }

        io.to(result.room).emit('group_message', result.message);
      },
      'message_rejected'
    );

    on('group_typing', async () => {
      if (!limiter.consume(sid, 'typing')) return;

      const groupId = groups.membershipOf(sid);
      if (!groupId) return;

      socket.to(groups.roomFor(groupId)).emit('group_typing', {
        groupId,
        from: sid,
        senderName: groups.guestName(sid),
      });
    });

    // ---- Cleanup ----

    socket.on('disconnect', (reason: string) => {
      limiter.reset(sid);
      banStore.unregisterConnection(sid);

      const left = groups.leaveBySocket(sid);
      if (left) {
        io.to(groups.roomFor(left.groupId)).emit('group_system', {
          groupId: left.groupId,
          text: `${left.memberName} left the room.`,
        });
        logger.info('group_leave', {
          socketId: sid,
          ip,
          groupId: left.groupId,
          reason: 'disconnect',
          deleted: left.deleted,
        });
      }

      logger.info('socket_disconnect', { socketId: sid, ip, reason });

      matches.remove(sid).catch((err) => {
        logger.error('socket_cleanup_error', {
          socketId: sid,
          ip,
          error: err,
        });
      });
    });
  });
}
