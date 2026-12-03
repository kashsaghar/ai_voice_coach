const startBtn = document.getElementById('start');
const statusEl = document.getElementById('status');
const logEl = document.getElementById('log');
const liveEl = document.getElementById('live');

const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

// Wait this long after the last final transcript before sending, so a short
// pause mid-sentence doesn't split your turn in two.
const SEND_DELAY_MS = 800;
// Ignore tiny sounds (clicks, echo blips) so they don't interrupt the coach.
const MIN_INTERRUPT_CHARS = 3;

const LABELS = {
  idle: 'Idle',
  listening: 'Listening...',
  thinking: 'Thinking...',
  speaking: 'Speaking...',
};

let state = 'idle';       // idle | listening | thinking | speaking
let active = false;       // true between Start and Stop
let recognition = null;
let history = [];         // Interactions API steps, resent every turn (stateless)
let pending = '';         // finalized speech waiting to be sent
let sendTimer = null;
let abortCtrl = null;     // aborts the in-flight Gemini request
let currentReply = null;  // { modelStep, full, spoken, el } while the coach is talking

function setState(next) {
  state = next;
  statusEl.textContent = LABELS[next];
  document.body.dataset.state = next;
}

function addMessage(role, text) {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = role === 'user' ? 'You' : role === 'coach' ? 'Coach' : 'Error';
  const body = document.createElement('span');
  body.className = 'text';
  body.textContent = text;
  el.append(who, body);
  logEl.append(el);
  el.scrollIntoView({ block: 'end' });
  return el;
}

/* ---------- session control ---------- */

function startSession() {
  if (!SpeechRecognition) {
    addMessage('error', 'This browser has no speech recognition. Use Chrome or Edge.');
    return;
  }
  active = true;
  startBtn.textContent = 'Stop';
  setupRecognition();
  try { recognition.start(); } catch (_) { /* already started */ }
  setState('listening');
}

function endSession() {
  active = false;
  clearTimeout(sendTimer);
  pending = '';
  liveEl.textContent = '';
  if (abortCtrl) abortCtrl.abort();
  currentReply = null;
  speechSynthesis.cancel();
  if (recognition) recognition.stop();
  startBtn.textContent = 'Start';
  setState('idle');
}

startBtn.addEventListener('click', () => (active ? endSession() : startSession()));

/* ---------- speech recognition ---------- */

function setupRecognition() {
  recognition = new SpeechRecognition();
  recognition.lang = 'en-US';
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onresult = (e) => {
    let finals = '';
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finals += r[0].transcript;
      else interim += r[0].transcript;
    }
    const heard = (finals + interim).trim();
    if (!heard) return;

    if (state === 'speaking' || state === 'thinking') {
      if (heard.length < MIN_INTERRUPT_CHARS) return;
      interrupt();
    }

    if (finals) pending += ' ' + finals;
    liveEl.textContent = (pending + ' ' + interim).trim();

    clearTimeout(sendTimer);
    if (!interim) sendTimer = setTimeout(sendPending, SEND_DELAY_MS);
  };

  recognition.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      addMessage('error', 'Microphone access was blocked. Allow it in the address bar and press Start again.');
      endSession();
    }
    // 'no-speech' and 'aborted' are normal; onend restarts recognition.
  };

  // Chrome stops recognition after silence. Restart while the session is active.
  recognition.onend = () => {
    if (!active) return;
    try { recognition.start(); } catch (_) { /* already running */ }
  };
}

/* ---------- interruption ---------- */

function interrupt() {
  if (state === 'thinking') {
    // Drop the pending Gemini request so a stale reply never plays.
    if (abortCtrl) abortCtrl.abort();
  }

  if (state === 'speaking' && currentReply) {
    speechSynthesis.cancel();
    // Keep history honest: store only what the coach actually got to say.
    const spoken = currentReply.spoken.trim();
    const kept = spoken ? `${spoken} [interrupted]` : '[interrupted]';
    if (currentReply.modelStep) currentReply.modelStep.content = [{ type: 'text', text: kept }];
    currentReply.el.classList.add('interrupted');
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = '(interrupted)';
    currentReply.el.querySelector('.who').append(tag);
    currentReply = null;
  }

  setState('listening');
}

/* ---------- talking to Gemini ---------- */

function sendPending() {
  const text = pending.trim();
  pending = '';
  liveEl.textContent = '';
  if (!text || !active) return;

  addMessage('user', text);

  // If the last step is still a user_input (you interrupted while it was
  // thinking), merge so turns keep alternating.
  const last = history[history.length - 1];
  if (last && last.type === 'user_input') last.content[0].text += ' ' + text;
  else history.push({ type: 'user_input', content: [{ type: 'text', text }] });

  getReply();
}

async function getReply() {
  setState('thinking');
  abortCtrl = new AbortController();
  const { signal } = abortCtrl;

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ steps: history }),
      signal,
    });
    const data = await res.json();
    if (signal.aborted) return;
    if (!res.ok) throw new Error(data.error || 'Request failed');
    history.push(...data.steps);
    speak(data.reply, data.steps);
  } catch (err) {
    if (err.name === 'AbortError' || signal.aborted) return;
    addMessage('error', err.message);
    setState('listening');
  }
}

/* ---------- speaking ---------- */

function speak(text, steps) {
  const modelStep = steps.find((s) => s.type === 'model_output');
  const el = addMessage('coach', text);
  const reply = { modelStep, full: text, spoken: '', el };
  currentReply = reply;

  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 1;

  // Track how far the voice got, so an interruption can store the spoken part.
  utter.onboundary = (e) => { reply.spoken = text.slice(0, e.charIndex); };

  const done = () => {
    if (currentReply === reply && state === 'speaking') {
      currentReply = null;
      setState('listening');
    }
  };
  utter.onend = done;
  utter.onerror = done;

  setState('speaking');
  speechSynthesis.cancel();
  speechSynthesis.speak(utter);
}
