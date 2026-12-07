/* Quick end-to-end smoke test for the matchmaking + moderation flow. */
const { io } = require('socket.io-client');

const URL = process.env.URL || 'http://localhost:5000';
const a = io(URL, { transports: ['websocket'] });
const b = io(URL, { transports: ['websocket'] });

let matched = 0;
let chatA = null;
let rejected = false;

function done(code) {
  setTimeout(() => process.exit(code), 300);
}

a.on('connect', () => {
  console.log('A connected');
  a.emit('find_match');
});

b.on('connect', () => {
  console.log('B connected');
  setTimeout(() => b.emit('find_match'), 200);
});

a.on('matched', (data) => {
  matched++;
  console.log('A matched ->', data.partnerId, 'initiator:', data.initiator);
  // try an explicit message
  a.emit('chat_message', { text: 'sex' });
});

b.on('matched', (data) => {
  matched++;
  console.log('B matched ->', data.partnerId, 'initiator:', data.initiator);
});

b.on('chat_message', ({ text }) => {
  console.log('B received chat:', text);
});

a.on('message_rejected', ({ reason }) => {
  rejected = true;
  console.log('A message rejected:', reason);
});

a.on('chat_message', ({ text }) => {
  chatA = text;
});

setTimeout(() => {
  console.log('--- result ---');
  console.log('matched events:', matched);
  console.log('explicit msg rejected:', rejected);
  const pass = matched === 2 && rejected === true;
  console.log(pass ? 'PASS' : 'FAIL');
  done(pass ? 0 : 1);
}, 2500);
