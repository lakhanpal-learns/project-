/**
 * Text-only auto-match chat bot for the random video-chat platform.
 *
 * Usage:
 *   node scripts/bot.js
 *   BOT_COUNT=3 node scripts/bot.js
 *   BOT_URL=http://localhost:5000 BOT_NAME=greeter node scripts/bot.js
 *
 * Environment:
 *   BOT_URL    Socket.io server URL (default: http://localhost:5000)
 *   BOT_NAME   Prefix used in logs (default: bot); the server has no name field
 *   BOT_COUNT  Independent clients in this process, 1-50 (default: 1)
 *
 * Every queue join (initial, reconnect and partner_left requeue) emits:
 *   { mode: 'chat', useInterests: false }
 * so the bot joins the chat-only queue.
 *
 * Behaviour (human-paced, never instant double messages):
 *   - match        -> pauses, shows typing, sends a short greeting
 *   - after reply   -> pauses, asks "male or f?" style question
 *   - f / female   -> "female" / "f"
 *   - m / male     -> "male" / "m"
 *   - unclear      -> ask again, at most 2 retries, then stay quiet
 *   - after answer -> light human small talk (hey/bye/u?/hmm) with cooldowns
 *   - partner_left -> reset and re-queue after a 1.2-3.2s random delay
 *   - reconnects with exponential backoff (1s -> 30s, jittered)
 *   - duplicate matched / partner_left events are ignored
 *
 * The bot only emits find_match and chat_message. It never emits offer,
 * answer or ice-candidate, so it is text-only and does not start a camera.
 */
const { io } = require('socket.io-client');

const SERVER_URL = process.env.BOT_URL || 'http://localhost:5000';
const BASE_NAME = (process.env.BOT_NAME || 'bot').trim().slice(0, 40) || 'bot';
const BOT_COUNT = readInt('BOT_COUNT', 1, 1, 50);

const GREETINGS = ['hi', 'hey', 'hlo', 'hi hi'];
const GENDER_QUESTIONS = ['male or f?', 'm or f?', 'male or female?', 'm or f'];
const GENDER_RETRY_LIMIT = 2;
const FIND_MATCH_PAYLOAD = Object.freeze({
  mode: 'chat',
  useInterests: false,
});

// Human pacing. Read a message, show typing, then send. Nothing is instant.
const GREETING_DELAY_MIN_MS = 1400;
const GREETING_DELAY_MAX_MS = 3200;
const QUESTION_DELAY_MIN_MS = 900;
const QUESTION_DELAY_MAX_MS = 2200;
const QUESTION_FALLBACK_MIN_MS = 9000;
const QUESTION_FALLBACK_MAX_MS = 16000;
const GENDER_REPLY_READ_MIN_MS = 800;
const GENDER_REPLY_READ_MAX_MS = 2200;
const RETRY_DELAY_MIN_MS = 900;
const RETRY_DELAY_MAX_MS = 1800;
const TYPING_BASE_MS = 500;
const TYPING_PER_CHAR_MS = 35;
const TYPING_MAX_MS = 2200;
const LIGHT_REPLY_COOLDOWN_MS = 4000;
const LIGHT_REPLY_LIMIT = 6;
const REQUEUE_DELAY_MIN_MS = 1200;
const REQUEUE_DELAY_MAX_MS = 3200;
const QUEUE_ACK_TIMEOUT_MS = 15000;
const MAX_QUEUE_SENDS = 3;
const HEARTBEAT_INTERVAL_MS = 5000;
const HEARTBEAT_LOG_MS = 60000;
const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 30000;

const bots = [];
let shuttingDown = false;
let heartbeatTimer = null;
let exitScheduled = false;

function timestamp() {
  return new Date().toISOString();
}

function log(label, message) {
  console.log(`[${timestamp()}] [${label}] ${message}`);
}

function mainLog(message) {
  log('main', message);
}

function readInt(name, fallback, min, max) {
  const raw = String(process.env[name] ?? '').trim();
  if (!raw) return fallback;

  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    console.warn(
      `[${timestamp()}] [config] ${name}="${raw}" is not a number; using ${fallback}`
    );
    return fallback;
  }

  const clamped = Math.min(max, Math.max(min, parsed));
  if (clamped !== parsed) {
    console.warn(
      `[${timestamp()}] [config] ${name}=${parsed} is out of range; using ${clamped}`
    );
  }
  return clamped;
}

function randomBetween(min, max) {
  return min + Math.floor(Math.random() * (max - min + 1));
}

function pick(values) {
  return values[randomBetween(0, values.length - 1)];
}

/**
 * Parse a partner reply. Accepts standalone f/female and m/male tokens only,
 * so words such as "hmm" or contractions such as "i'm" do not count.
 * Returns null when unclear or contradictory (both genders mentioned).
 */
function parseGender(raw) {
  const tokens = String(raw)
    .toLowerCase()
    .replace(/['\u2018\u2019]/g, '')
    .split(/[^a-z]+/)
    .filter(Boolean);

  let female = false;
  let male = false;

  for (const token of tokens) {
    if (token === 'female' || token === 'f') female = true;
    else if (token === 'male' || token === 'm') male = true;
  }

  if (female === male) return null;
  return female ? 'female' : 'male';
}

function createBot(index) {
  const label = BOT_COUNT === 1 ? BASE_NAME : `${BASE_NAME}-${index + 1}`;

  // forceNew gives every client its own Manager/Socket. Without it,
  // socket.io-client reuses the same default-namespace socket per URL and
  // BOT_COUNT > 1 would silently create one connection.
  // reconnection is disabled because the backoff below is explicit.
  const socket = io(SERVER_URL, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    timeout: 10000,
  });

  const state = {
    phase: 'offline', // offline | idle | queueing | queued | matched | stopped
    stopped: false,
    partnerId: null,
    matchToken: 0,
    greeted: false,
    questionSent: false,
    awaitingGender: false,
    answered: false,
    gender: null,
    genderRetries: 0,
    retryPending: false,
    quietLogged: false,
    lastSentText: '',
    lastLightReplyAt: 0,
    lightReplies: 0,
    nextSpeakAt: 0,
    queueSends: 0,
    queueSentAt: 0,
    requeueTimer: null,
    reconnectTimer: null,
    reconnectAttempt: 0,
    lastHeartbeatLogAt: Date.now(),
    matchTimers: new Set(),
  };

  function setPhase(next, reason) {
    if (state.phase === next) return;
    const previous = state.phase;
    state.phase = next;
    state.lastHeartbeatLogAt = Date.now();
    const suffix = reason ? ` (${reason})` : '';
    log(label, `state ${previous} -> ${next}${suffix}`);
  }

  function clearMatchTimers() {
    for (const timer of state.matchTimers) clearTimeout(timer);
    state.matchTimers.clear();
  }

  function scheduleMatch(fn, delay) {
    const timer = setTimeout(() => {
      state.matchTimers.delete(timer);
      fn();
    }, delay);
    state.matchTimers.add(timer);
    return timer;
  }

  function clearRequeue() {
    if (!state.requeueTimer) return;
    clearTimeout(state.requeueTimer);
    state.requeueTimer = null;
  }

  function clearReconnect() {
    if (!state.reconnectTimer) return;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }

  function resetMatch(reason) {
    clearMatchTimers();
    state.matchToken += 1;

    const previous = state.partnerId;
    state.partnerId = null;
    state.greeted = false;
    state.questionSent = false;
    state.awaitingGender = false;
    state.answered = false;
    state.gender = null;
    state.genderRetries = 0;
    state.retryPending = false;
    state.quietLogged = false;
    state.lastSentText = '';
    state.lastLightReplyAt = 0;
    state.lightReplies = 0;
    state.nextSpeakAt = 0;

    if (previous) log(label, `match with ${previous} ended (${reason})`);
  }

  function sendChat(text, purpose) {
    if (state.stopped || !socket.connected) {
      log(label, `dropped ${purpose}: socket is offline`);
      return false;
    }

    socket.emit('chat_message', { text });
    state.lastSentText = text;
    log(label, `sent ${purpose}: "${text}"`);
    return true;
  }

  function isActiveMatch(token) {
    return (
      !state.stopped &&
      state.phase === 'matched' &&
      state.matchToken === token
    );
  }

  function typingDuration(text) {
    return Math.min(
      TYPING_MAX_MS,
      TYPING_BASE_MS + text.length * TYPING_PER_CHAR_MS + randomBetween(0, 350)
    );
  }

  /**
   * Human-style send: read pause, typing indicator, then the message.
   * Every step checks the match token so a stale timer can never leak into
   * the next conversation.
   */
  function speak(text, purpose, options) {
    const token = state.matchToken;
    if (!isActiveMatch(token)) return false;

    const readMin = options?.readMin ?? 500;
    const readMax = options?.readMax ?? 1400;
    const readDelay = randomBetween(readMin, readMax);
    const startAt = Math.max(Date.now() + readDelay, state.nextSpeakAt);
    const wait = Math.max(0, startAt - Date.now());

    scheduleMatch(() => {
      if (!isActiveMatch(token)) return;

      const typingMs = typingDuration(text);
      state.nextSpeakAt = Date.now() + typingMs + randomBetween(150, 400);
      socket.emit('typing');
      scheduleMatch(() => {
        if (!isActiveMatch(token)) return;
        sendChat(text, purpose);
      }, typingMs);
    }, wait);

    return true;
  }

  function sendGreeting() {
    if (state.stopped || state.phase !== 'matched' || state.greeted) return;

    state.greeted = true;
    speak(pick(GREETINGS), 'greeting', {
      readMin: GREETING_DELAY_MIN_MS,
      readMax: GREETING_DELAY_MAX_MS,
    });

    // If the stranger never replies to the greeting, ask anyway after a beat.
    const token = state.matchToken;
    scheduleMatch(() => {
      if (!isActiveMatch(token) || state.questionSent) return;
      askGender('greeting fallback');
    }, randomBetween(QUESTION_FALLBACK_MIN_MS, QUESTION_FALLBACK_MAX_MS));
  }

  function askGender(reason) {
    if (state.stopped || state.phase !== 'matched') return;
    if (state.questionSent || state.answered) return;

    const token = state.matchToken;
    state.questionSent = true;
    state.awaitingGender = true;

    speak(pick(GENDER_QUESTIONS), `gender question (${reason})`, {
      readMin: QUESTION_DELAY_MIN_MS,
      readMax: QUESTION_DELAY_MAX_MS,
    });

    scheduleMatch(() => {
      if (!isActiveMatch(token) || state.answered) return;
      state.retryPending = false;
    }, TYPING_MAX_MS + QUESTION_DELAY_MAX_MS);
  }

  function answerGender(gender) {
    state.awaitingGender = false;
    state.answered = true;
    state.gender = gender;
    state.retryPending = false;

    const reply =
      gender === 'female' ? pick(['female', 'f']) : pick(['male', 'm']);

    speak(reply, 'gender answer', {
      readMin: GENDER_REPLY_READ_MIN_MS,
      readMax: GENDER_REPLY_READ_MAX_MS,
    });
  }

  function handleLightReply(lower) {
    if (state.lightReplies >= LIGHT_REPLY_LIMIT) return;
    if (Date.now() - state.lastLightReplyAt < LIGHT_REPLY_COOLDOWN_MS) return;

    let reply = null;

    if (/(^|\s)(u|you)\s*\?|your gender|ur gender|gender\?/.test(lower)) {
      reply = state.gender === 'female' ? 'f' : 'm';
    } else if (/^(hi|hey|hello|hlo|yo)\b/.test(lower)) {
      reply = pick(['hey', 'hi']);
    } else if (/\b(bye|goodbye|gtg)\b/.test(lower)) {
      reply = 'bye';
    } else if (/^(ok|okay|k|hmm|hmmm)\b/.test(lower)) {
      reply = pick(['hmm', 'ok']);
    } else if (/\bhow are (u|you)\b/.test(lower)) {
      reply = 'good u?';
    } else if (/\bwhere (are )?(u|you) from\b/.test(lower)) {
      reply = 'guess';
    }

    if (!reply || reply === state.lastSentText) return;

    state.lightReplies += 1;
    state.lastLightReplyAt = Date.now();
    speak(reply, 'light reply', { readMin: 700, readMax: 2000 });
  }

  function maybeQueue(reason) {
    if (state.stopped || shuttingDown) return false;

    if (!socket.connected) {
      log(label, `skip find_match (${reason}): socket is offline`);
      return false;
    }

    if (state.phase !== 'idle') {
      log(label, `skip find_match (${reason}): state is ${state.phase}`);
      return false;
    }

    state.queueSends = 1;
    state.queueSentAt = Date.now();
    setPhase('queueing', reason);
    socket.emit('find_match', FIND_MATCH_PAYLOAD);
    log(label, `sent find_match (1/${MAX_QUEUE_SENDS})`);
    return true;
  }

  function retryQueue() {
    if (state.stopped || shuttingDown || !socket.connected) return;
    if (state.phase !== 'queueing') return;
    if (state.queueSends >= MAX_QUEUE_SENDS) return;

    state.queueSends += 1;
    state.queueSentAt = Date.now();
    socket.emit('find_match', FIND_MATCH_PAYLOAD);
    log(
      label,
      `sent find_match retry (${state.queueSends}/${MAX_QUEUE_SENDS}); no waiting ack yet`
    );
  }

  function scheduleRequeue() {
    if (state.stopped || shuttingDown || state.requeueTimer) return;

    const delay = randomBetween(REQUEUE_DELAY_MIN_MS, REQUEUE_DELAY_MAX_MS);
    log(label, `re-queue scheduled in ${delay}ms`);

    state.requeueTimer = setTimeout(() => {
      state.requeueTimer = null;

      if (state.stopped || shuttingDown) return;
      if (state.phase !== 'idle') {
        log(label, `requeue skipped: state is ${state.phase}`);
        return;
      }
      if (!socket.connected) {
        log(label, 'requeue skipped: offline; will queue after reconnect');
        return;
      }

      maybeQueue('partner left requeue');
    }, delay);
  }

  function scheduleReconnect(reason) {
    if (state.stopped || shuttingDown || state.reconnectTimer || socket.connected) {
      return;
    }

    state.reconnectAttempt += 1;
    const capped = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_BASE_MS * 2 ** (state.reconnectAttempt - 1)
    );
    const jitter = capped * 0.2;
    const delay = Math.round(
      Math.min(RECONNECT_MAX_MS, capped - jitter + Math.random() * jitter * 2)
    );

    log(
      label,
      `reconnect #${state.reconnectAttempt} in ${delay}ms (${reason})`
    );

    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      if (state.stopped || shuttingDown || socket.connected) return;

      log(label, `reconnect attempt #${state.reconnectAttempt} now`);
      try {
        socket.connect();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log(label, `reconnect call failed: ${message}`);
        scheduleReconnect('connect threw');
      }
    }, delay);
  }

  function stop(reason) {
    if (state.stopped) return;

    state.stopped = true;
    clearRequeue();
    clearReconnect();
    resetMatch(reason);
    setPhase('stopped', reason);

    try {
      socket.disconnect();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log(label, `error while disconnecting: ${message}`);
    }
  }

  function tick() {
    if (state.stopped || shuttingDown || !socket.connected) return;

    const now = Date.now();

    // A queue join is only retried when the server never acknowledged it.
    // Once queued or matched this path is never taken, so the heartbeat
    // itself cannot spam find_match.
    if (state.phase === 'queueing') {
      if (
        now - state.queueSentAt >= QUEUE_ACK_TIMEOUT_MS &&
        state.queueSends < MAX_QUEUE_SENDS
      ) {
        retryQueue();
      } else if (
        state.queueSends >= MAX_QUEUE_SENDS &&
        now - state.lastHeartbeatLogAt >= HEARTBEAT_LOG_MS
      ) {
        state.lastHeartbeatLogAt = now;
        log(
          label,
          'still queueing without a waiting ack; no more find_match retries'
        );
      }
      return;
    }

    // Recover from an idle state that somehow has no pending requeue.
    if (state.phase === 'idle' && !state.requeueTimer) {
      maybeQueue('watchdog: idle');
      return;
    }

    if (now - state.lastHeartbeatLogAt < HEARTBEAT_LOG_MS) return;
    state.lastHeartbeatLogAt = now;

    if (state.phase === 'queued') {
      log(label, 'heartbeat: still waiting for a partner');
      return;
    }

    if (state.phase === 'matched') {
      const status = state.answered
        ? 'gender answered'
        : state.awaitingGender
          ? 'awaiting gender answer'
          : 'waiting';
      log(
        label,
        `heartbeat: matched with ${state.partnerId || 'unknown'} (${status})`
      );
    }
  }

  socket.on('connect', () => {
    if (state.stopped) {
      socket.disconnect();
      return;
    }

    clearReconnect();
    state.reconnectAttempt = 0;
    state.queueSends = 0;
    clearRequeue();
    resetMatch('reconnected');

    setPhase('idle', 'connected');
    log(label, `connected (socket ${socket.id})`);
    maybeQueue('connected');
  });

  socket.on('waiting', () => {
    if (state.stopped) return;

    if (state.phase === 'matched') {
      log(label, 'ignored waiting while matched');
      return;
    }
    if (state.phase === 'queued') {
      log(label, 'ignored duplicate waiting');
      return;
    }
    if (state.phase !== 'queueing') {
      log(label, `ignored unexpected waiting in state ${state.phase}`);
      return;
    }

    setPhase('queued', 'server acknowledged queue');
  });

  socket.on('matched', (payload) => {
    if (state.stopped) return;

    // The first matched event moves us to "matched"; any duplicate is
    // ignored here, which also prevents a second greeting.
    if (state.phase === 'matched') {
      log(
        label,
        `ignored duplicate matched (already with ${state.partnerId || 'unknown'})`
      );
      return;
    }
    if (state.phase !== 'queueing' && state.phase !== 'queued') {
      log(label, `ignored unexpected matched in state ${state.phase}`);
      return;
    }

    clearRequeue();
    resetMatch('new match');

    state.partnerId =
      typeof payload?.partnerId === 'string' ? payload.partnerId : 'unknown';

    setPhase('matched', `partner ${state.partnerId}`);
    sendGreeting();
  });

  socket.on('chat_message', (payload) => {
    if (state.stopped || state.phase !== 'matched') return;

    const text = typeof payload?.text === 'string' ? payload.text : '';
    const trimmed = text.trim();
    if (!trimmed) return;

    const lower = trimmed.toLowerCase();

    // First reply after the greeting: ask the gender question naturally.
    if (!state.questionSent) {
      log(label, 'partner replied; asking gender question');
      askGender('partner replied');
      return;
    }

    if (state.awaitingGender && !state.answered) {
      const gender = parseGender(trimmed);

      if (gender) {
        log(label, `partner answered "${gender}"`);
        answerGender(gender);
        return;
      }

      if (state.retryPending) {
        log(label, 'unclear message while a re-ask is already pending; ignored');
        return;
      }

      if (state.genderRetries >= GENDER_RETRY_LIMIT) {
        state.awaitingGender = false;
        log(
          label,
          `no clear answer after ${state.genderRetries} retries; staying quiet until re-match`
        );
        return;
      }

      state.genderRetries += 1;
      state.retryPending = true;
      log(
        label,
        `unclear answer; asking again (retry ${state.genderRetries}/${GENDER_RETRY_LIMIT})`
      );
      speak(pick(GENDER_QUESTIONS), `gender retry ${state.genderRetries}`, {
        readMin: RETRY_DELAY_MIN_MS,
        readMax: RETRY_DELAY_MAX_MS,
      });
      return;
    }

    if (state.answered) {
      handleLightReply(lower);
    }
  });

  socket.on('partner_left', () => {
    if (state.stopped) return;

    // Duplicate partner_left events must not schedule multiple requeues.
    if (state.phase !== 'matched') {
      log(label, `ignored partner_left in state ${state.phase}`);
      return;
    }

    const previous = state.partnerId;
    resetMatch('partner left');
    setPhase('idle', `partner ${previous || 'unknown'} left`);
    scheduleRequeue();
  });

  socket.on('banned', (payload) => {
    const reason = payload?.reason || 'no reason given';
    log(label, `banned by server: ${reason}`);
    stop('banned');
    maybeExitWhenAllStopped();
  });

  socket.on('message_rejected', (payload) => {
    log(
      label,
      `server rejected a message: ${payload?.reason || 'no reason given'}`
    );
  });

  socket.on('disconnect', (reason) => {
    if (state.stopped || shuttingDown) return;

    log(label, `disconnected (${reason})`);
    clearRequeue();
    resetMatch('disconnect');
    setPhase('offline', `disconnect: ${reason}`);
    scheduleReconnect(`disconnect: ${reason}`);
  });

  socket.on('connect_error', (err) => {
    if (state.stopped || shuttingDown) return;

    const message = err instanceof Error ? err.message : String(err);
    log(label, `connect error: ${message}`);

    if (state.phase !== 'offline') {
      clearRequeue();
      resetMatch('connect error');
      setPhase('offline', 'connect error');
    }
    scheduleReconnect('connect error');
  });

  return { label, state, tick, stop };
}

function maybeExitWhenAllStopped() {
  if (shuttingDown || exitScheduled) return;
  if (bots.length === 0) return;
  if (!bots.every((bot) => bot.state.stopped)) return;

  exitScheduled = true;
  mainLog('all clients stopped; exiting');
  setTimeout(() => process.exit(0), 400);
}

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;

  mainLog(`${signal} received; stopping ${bots.length} client(s)`);
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  for (const bot of bots) bot.stop('shutdown');

  // Give disconnect packets a moment to flush, then exit even if an
  // underlying engine handle is still around.
  setTimeout(() => {
    mainLog('shutdown complete');
    process.exit(0);
  }, 400);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

mainLog(`starting ${BOT_COUNT} text-only client(s) against ${SERVER_URL}`);
mainLog(`queue payload: ${JSON.stringify(FIND_MATCH_PAYLOAD)}`);

for (let i = 0; i < BOT_COUNT; i += 1) {
  bots.push(createBot(i));
}

heartbeatTimer = setInterval(() => {
  for (const bot of bots) bot.tick();
}, HEARTBEAT_INTERVAL_MS);

if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
