/* global io */
const socket = io();

/* ---------------- DOM ---------------- */

const localVideo = document.getElementById('localVideo');
const remoteVideo = document.getElementById('remoteVideo');
const remotePlaceholder = document.getElementById('remotePlaceholder');
const videoCard = document.querySelector('.video-card');
const statusEl = document.getElementById('status');
const statusDot = document.getElementById('statusDot');
const messagesEl = document.getElementById('messages');
const chatSub = document.getElementById('chatSub');
const typingEl = document.getElementById('typing');

const startBtn = document.getElementById('startBtn');
const nextBtn = document.getElementById('nextBtn');
const stopBtn = document.getElementById('stopBtn');
const micBtn = document.getElementById('micBtn');
const camBtn = document.getElementById('camBtn');
const reportBtn = document.getElementById('reportBtn');
const fsBtn = document.getElementById('fsBtn');

const chatForm = document.getElementById('chatForm');
const chatInput = document.getElementById('chatInput');
const sendBtn = document.querySelector('.send-btn');

const interestChips = document.getElementById('interestChips');
const ageModal = document.getElementById('ageModal');
const ageYes = document.getElementById('ageYes');
const ageNo = document.getElementById('ageNo');

/* ---------------- state ---------------- */

const INTERESTS = [
  'Music',
  'Movies',
  'Gaming',
  'Travel',
  'Sports',
  'Anime',
  'Tech',
  'Books',
  'Food',
  'Fitness',
  'Art',
  'Photography',
];

const MAX_INTERESTS = 5;
const AGE_KEY = 'vibechat_age_ok';
const INTERESTS_KEY = 'vibechat_interests';

let pc = null;
let localStream = null;
let partnerId = null;
let isOwner = false;
let ageAccepted = localStorage.getItem(AGE_KEY) === '1';
let selectedInterests = loadInterests();
let typingTimer = null;
let camOffTimer = null;
let lastTypingSent = 0;

const rtcConfig = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

/* ---------------- interests ---------------- */

function loadInterests() {
  try {
    const saved = JSON.parse(localStorage.getItem(INTERESTS_KEY) || '[]');
    return new Set(saved.filter((item) => INTERESTS.includes(item)).slice(0, MAX_INTERESTS));
  } catch (err) {
    return new Set();
  }
}

function saveInterests() {
  localStorage.setItem(INTERESTS_KEY, JSON.stringify([...selectedInterests]));
}

function currentInterests() {
  return [...selectedInterests];
}

function renderInterests() {
  interestChips.innerHTML = '';

  INTERESTS.forEach((name) => {
    const active = selectedInterests.has(name);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = active ? 'chip active' : 'chip';
    chip.textContent = name;
    chip.setAttribute('aria-pressed', String(active));

    chip.addEventListener('click', () => {
      if (selectedInterests.has(name)) {
        selectedInterests.delete(name);
      } else {
        if (selectedInterests.size >= MAX_INTERESTS) {
          addMessage(`You can pick up to ${MAX_INTERESTS} interests.`, 'warn');
          return;
        }
        selectedInterests.add(name);
      }
      saveInterests();
      renderInterests();
    });

    interestChips.appendChild(chip);
  });
}

/* ---------------- UI helpers ---------------- */

function setStatus(text, mode) {
  statusEl.textContent = text;
  statusDot.className = 'dot';
  if (mode === 'on') statusDot.classList.add('on');
  if (mode === 'busy') statusDot.classList.add('busy');
}

function setChatState(subtitle) {
  chatSub.textContent = subtitle;
}

function setChatEnabled(enabled) {
  chatInput.disabled = !enabled;
  sendBtn.disabled = !enabled;
  if (enabled) chatInput.focus();
}

function addMessage(text, kind) {
  const div = document.createElement('div');
  div.className = 'msg';
  if (kind === 'mine') div.classList.add('mine');
  if (kind === 'system') div.classList.add('system');
  if (kind === 'warn') div.classList.add('warn');
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function clearTyping() {
  clearTimeout(typingTimer);
  typingTimer = null;
  typingEl.textContent = '';
}

function showCameraOff() {
  let el = document.getElementById('camOff');
  if (!el) {
    el = document.createElement('div');
    el.id = 'camOff';
    el.className = 'cam-off hidden';
    el.innerHTML = '<span>📷</span>Camera off';
    videoCard.appendChild(el);
  }
  el.classList.remove('hidden');
}

function hideCameraOff() {
  const el = document.getElementById('camOff');
  if (el) el.classList.add('hidden');
}

/* ---------------- camera ---------------- */

/**
 * Tries to get camera + mic. If permission is denied we still allow the
 * match to continue in text-only mode instead of blocking the whole flow.
 */
async function ensureCamera() {
  if (localStream) return true;

  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: true,
    });
    localVideo.srcObject = localStream;
    micBtn.disabled = false;
    camBtn.disabled = false;
    micBtn.classList.remove('off');
    camBtn.classList.remove('off');
    micBtn.textContent = '🎤 Mic On';
    camBtn.textContent = '📷 Cam On';
    return true;
  } catch (err) {
    addMessage('Camera/microphone unavailable — continuing in text-only mode.', 'warn');
    return false;
  }
}

/* ---------------- peer connection ---------------- */

function closePeer() {
  if (pc) {
    pc.onicecandidate = null;
    pc.ontrack = null;
    pc.onconnectionstatechange = null;
    try {
      pc.close();
    } catch (err) {
      /* ignore */
    }
    pc = null;
  }

  clearTimeout(camOffTimer);
  camOffTimer = null;

  remoteVideo.srcObject = null;
  partnerId = null;

  nextBtn.disabled = true;
  reportBtn.disabled = true;
  fsBtn.disabled = true;
  fsBtn.textContent = '⛶';

  clearTyping();
  setChatEnabled(false);
  hideCameraOff();
  remotePlaceholder.classList.remove('hidden');
}

function createPeer(initiator) {
  pc = new RTCPeerConnection(rtcConfig);

  if (localStream) {
    localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
  }

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      socket.emit('ice-candidate', { candidate: event.candidate });
    }
  };

  pc.ontrack = (event) => {
    if (event.streams && event.streams[0]) {
      remoteVideo.srcObject = event.streams[0];
      remotePlaceholder.classList.add('hidden');
      clearTimeout(camOffTimer);
      hideCameraOff();
    }
  };

  pc.onconnectionstatechange = () => {
    if (!pc) return;
    if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      setStatus('Connection lost', 'busy');
    }
    if (pc.connectionState === 'connected') {
      setStatus('Connected', 'on');
      hideCameraOff();
    }
  };

  return pc;
}

/* ---------------- start / next / stop ---------------- */

async function startSearch() {
  if (!ageAccepted) return;

  startBtn.disabled = true;
  startBtn.textContent = 'Starting...';
  setStatus('Starting...', 'busy');
  setChatState('Preparing your camera');

  await ensureCamera();

  startBtn.textContent = 'Waiting...';
  stopBtn.disabled = false;
  socket.emit('find_match', { interests: currentInterests() });
  setStatus('Looking for a stranger...', 'busy');
  setChatState('Searching for a stranger');
}

startBtn.addEventListener('click', startSearch);

function fullStop() {
  socket.emit('leave');
  closePeer();

  if (localStream) {
    localStream.getTracks().forEach((track) => track.stop());
    localStream = null;
  }
  localVideo.srcObject = null;

  micBtn.disabled = true;
  camBtn.disabled = true;
  micBtn.classList.remove('off');
  camBtn.classList.remove('off');
  micBtn.textContent = '🎤 Mic On';
  camBtn.textContent = '📷 Cam On';

  startBtn.disabled = false;
  startBtn.textContent = 'Start';
  stopBtn.disabled = true;

  setStatus('Idle');
  setChatState('Not connected');
}

stopBtn.addEventListener('click', fullStop);

nextBtn.addEventListener('click', () => {
  closePeer();
  socket.emit('next', { interests: currentInterests() });
  setStatus('Looking for a stranger...', 'busy');
  setChatState('Searching for a stranger');
});

/* ---------------- mic / cam / report / fullscreen ---------------- */

micBtn.addEventListener('click', () => {
  if (!localStream) return;
  const tracks = localStream.getAudioTracks();
  if (!tracks.length) return;

  const enabled = !tracks[0].enabled;
  tracks.forEach((track) => (track.enabled = enabled));

  micBtn.textContent = enabled ? '🎤 Mic On' : '🔇 Mic Off';
  micBtn.classList.toggle('off', !enabled);
});

camBtn.addEventListener('click', () => {
  if (!localStream) return;
  const tracks = localStream.getVideoTracks();
  if (!tracks.length) return;

  const enabled = !tracks[0].enabled;
  tracks.forEach((track) => (track.enabled = enabled));

  camBtn.textContent = enabled ? '📷 Cam On' : '📷 Cam Off';
  camBtn.classList.toggle('off', !enabled);
});

reportBtn.addEventListener('click', () => {
  if (isOwner || !partnerId) return;
  socket.emit('report');
});

fsBtn.addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else if (videoCard.requestFullscreen) {
      await videoCard.requestFullscreen();
    }
  } catch (err) {
    /* ignore */
  }
});

document.addEventListener('fullscreenchange', () => {
  fsBtn.textContent = document.fullscreenElement ? '⤢' : '⛶';
});

/* ---------------- chat ---------------- */

chatForm.addEventListener('submit', (event) => {
  event.preventDefault();

  const text = chatInput.value.trim();
  if (!text) return;

  if (!partnerId) {
    addMessage('You are not connected to anyone yet.', 'warn');
    return;
  }

  socket.emit('chat_message', { text });
  addMessage(text, 'mine');
  chatInput.value = '';
  clearTyping();
});

chatInput.addEventListener('input', () => {
  if (!partnerId) return;

  const now = Date.now();
  if (now - lastTypingSent > 1800) {
    lastTypingSent = now;
    socket.emit('typing');
  }
});

/* ---------------- age gate ---------------- */

function initAgeGate() {
  if (ageAccepted) return;

  ageModal.classList.remove('hidden');
  startBtn.disabled = true;
  setChatEnabled(false);
}

ageYes.addEventListener('click', () => {
  ageAccepted = true;
  localStorage.setItem(AGE_KEY, '1');
  ageModal.classList.add('hidden');
  startBtn.disabled = false;
  setStatus('Idle');
  setChatState('Not connected');
});

ageNo.addEventListener('click', () => {
  const card = ageModal.querySelector('.modal-card');
  card.innerHTML = `
    <div class="modal-emoji">🔒</div>
    <h2>Access restricted</h2>
    <p>You must be at least 18 years old to use VibeChat.</p>
  `;
});

/* ---------------- socket events ---------------- */

socket.on('connect', () => {
  if (!partnerId) {
    setStatus('Idle');
    setChatState('Not connected');
  }
});

socket.on('waiting', () => {
  setStatus('Waiting for someone to join...', 'busy');
  setChatState('Searching for a stranger');
});

socket.on('matched', async ({ partnerId: pid, initiator, sharedInterests }) => {
  partnerId = pid;

  nextBtn.disabled = false;
  reportBtn.disabled = isOwner;
  fsBtn.disabled = false;
  startBtn.disabled = true;
  stopBtn.disabled = false;

  remotePlaceholder.classList.add('hidden');
  setStatus('Connected', 'on');
  setChatState('Connected to a stranger');
  setChatEnabled(true);

  addMessage('Connected to a stranger.', 'system');
  if (Array.isArray(sharedInterests) && sharedInterests.length) {
    addMessage(`You both like ${sharedInterests.join(', ')}.`, 'system');
  }

  // Text-only partners (like the bot) never send a video track.
  clearTimeout(camOffTimer);
  camOffTimer = setTimeout(() => {
    if (!remoteVideo.srcObject && partnerId) showCameraOff();
  }, 3500);

  createPeer(initiator);

  if (initiator) {
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      socket.emit('offer', { sdp: pc.localDescription });
    } catch (err) {
      console.error('offer error', err);
    }
  }
});

socket.on('offer', async ({ sdp }) => {
  try {
    if (!pc) createPeer(false);
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit('answer', { sdp: pc.localDescription });
  } catch (err) {
    console.error('offer handling error', err);
  }
});

socket.on('answer', async ({ sdp }) => {
  try {
    if (pc) await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  } catch (err) {
    console.error('answer handling error', err);
  }
});

socket.on('ice-candidate', async ({ candidate }) => {
  try {
    if (pc && candidate) await pc.addIceCandidate(new RTCIceCandidate(candidate));
  } catch (err) {
    /* ICE errors are common and usually harmless */
  }
});

socket.on('typing', () => {
  if (!partnerId) return;

  typingEl.textContent = 'Stranger is typing...';
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    typingEl.textContent = '';
  }, 2500);
});

socket.on('partner_left', () => {
  closePeer();
  nextBtn.disabled = false;
  setStatus('Stranger disconnected. Press Next.', 'busy');
  setChatState('Stranger disconnected');
  addMessage('Stranger disconnected.', 'system');
});

socket.on('chat_message', ({ text }) => {
  clearTyping();
  addMessage(text, 'stranger');
});

socket.on('message_rejected', ({ reason }) => {
  addMessage('⚠ ' + reason, 'warn');
});

socket.on('report_received', () => {
  closePeer();
  nextBtn.disabled = false;
  setStatus('Reported. Press Next for a new stranger.', 'busy');
  setChatState('Disconnected after report');
  addMessage('Report submitted. You have been disconnected from that user.', 'system');
});

socket.on('report_ignored', ({ reason }) => {
  addMessage('🛡 ' + reason, 'system');
});

socket.on('owner_mode', ({ owner }) => {
  isOwner = Boolean(owner);
  if (isOwner) {
    reportBtn.textContent = '🛡 Owner';
    reportBtn.disabled = true;
  }
});

socket.on('banned', ({ reason }) => {
  setStatus('Banned', 'busy');
  setChatState('Unavailable');
  addMessage(reason || 'You are banned.', 'warn');
  startBtn.disabled = true;
  stopBtn.disabled = true;
  nextBtn.disabled = true;
  setChatEnabled(false);
});

socket.on('connect_error', () => {
  setStatus('Disconnected', 'busy');
  setChatState('Reconnecting...');
});

/* ---------------- boot ---------------- */

renderInterests();
initAgeGate();
setStatus('Idle');
setChatState('Not connected');
setChatEnabled(false);
