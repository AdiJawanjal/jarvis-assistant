import http from 'node:http';
import { getConfig } from './config.js';
import { getMemory, getState, updateState } from './memory.js';
import { getActiveBrainInfo, processUserMessage } from './brain.js';
import { resolvePendingAction } from './tools.js';
import { speakText } from './speech.js';

const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Jarvis Local Control</title>
  <style>
    :root { color-scheme: dark; --bg: #0b101b; --card: #121a2b; --border: #24314d; --accent: #38bdf8; --ok: #22c55e; --warn: #f59e0b; --text: #e2e8f0; --muted: #94a3b8; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--text); }
    .wrap { max-width: 960px; margin: 0 auto; padding: 20px; display: grid; gap: 16px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 16px; }
    .row { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; }
    .pill { padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #1e293b; }
    .pill.on { background: rgba(34,197,94,.2); color: var(--ok); }
    button { background: var(--accent); color: #06131f; border: 0; border-radius: 8px; padding: 8px 14px; font-weight: 600; cursor: pointer; }
    button.secondary { background: #1e293b; color: var(--text); }
    button.active { background: var(--ok); color: #04130a; }
    #chat { height: 280px; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; margin: 12px 0; }
    .msg { padding: 10px 12px; border-radius: 8px; max-width: 85%; white-space: pre-wrap; font-size: 14px; }
    .msg.user { align-self: flex-end; background: #1d4ed8; }
    .msg.assistant { align-self: flex-start; background: #1e293b; }
    form { display: flex; gap: 8px; }
    input[type=text] { flex: 1; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border); background: #0f172a; color: var(--text); }
    .pending-item { border: 1px solid var(--warn); border-radius: 8px; padding: 10px; margin-top: 8px; display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .muted { color: var(--muted); font-size: 13px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card row">
      <div>
        <h2 style="margin:0 0 4px 0;">Jarvis Local Assistant</h2>
        <div class="muted" id="meta">Loading status...</div>
      </div>
      <div class="row">
        <span class="pill" id="bgPill">Background: --</span>
        <button id="bgToggle" class="secondary">Toggle Background</button>
        <button id="voiceToggle" class="secondary">Voice: --</button>
      </div>
    </div>

    <div class="card">
      <div class="row"><strong>Chat</strong><span class="muted" id="voiceHint">Confirmation gate active for external actions</span></div>
      <div id="chat"></div>
      <form id="chatForm">
        <input id="prompt" type="text" placeholder="Ask Jarvis (e.g. system status, remember buy milk, send email to...)" autocomplete="off" />
        <button type="button" id="micBtn" class="secondary">Hands-Free: OFF</button>
        <button type="submit">Send</button>
      </form>
    </div>

    <div class="card">
      <strong>Pending Confirmations</strong>
      <div id="pending" class="muted" style="margin-top:8px;">None</div>
    </div>
  </div>
<script>
  async function api(path, body) {
    const res = await fetch(path, body ? {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    } : undefined);
    return res.json();
  }

  let voiceEnabled = true;

  async function refresh() {
    const data = await api('/api/status');
    const bgOn = data.state.backgroundEnabled;
    voiceEnabled = Boolean(data.state.voiceOutput);
    const pill = document.getElementById('bgPill');
    pill.textContent = bgOn ? 'Background: ON' : 'Background: OFF';
    pill.className = 'pill ' + (bgOn ? 'on' : '');
    document.getElementById('bgToggle').textContent = bgOn ? 'Switch Off Background' : 'Switch On Background';
    document.getElementById('voiceToggle').textContent = 'Voice: ' + (voiceEnabled ? 'ON' : 'OFF');
    document.getElementById('meta').textContent =
      'Brain: ' + (data.brain ? data.brain.label : 'Offline') +
      ' | Notes: ' + data.memory.notes.length + ' | Reminders: ' + data.memory.reminders.length;

    const chat = document.getElementById('chat');
    chat.innerHTML = '';
    for (const m of data.memory.history.slice(-20)) {
      const div = document.createElement('div');
      div.className = 'msg ' + m.role;
      div.textContent = m.content;
      chat.appendChild(div);
    }
    chat.scrollTop = chat.scrollHeight;

    const pending = document.getElementById('pending');
    if (!data.memory.pendingActions.length) {
      pending.textContent = 'No actions waiting for approval.';
    } else {
      pending.innerHTML = '';
      for (const a of data.memory.pendingActions) {
        const row = document.createElement('div');
        row.className = 'pending-item';
        const info = document.createElement('div');
        info.textContent = '[' + a.id + '] ' + a.tool + ' -> ' + JSON.stringify(a.args);
        const btns = document.createElement('div');
        btns.className = 'row';
        const okBtn = document.createElement('button');
        okBtn.textContent = 'Approve';
        okBtn.onclick = async () => { await api('/api/action', { id: a.id, approve: true }); refresh(); };
        const noBtn = document.createElement('button');
        noBtn.className = 'danger';
        noBtn.textContent = 'Reject';
        noBtn.onclick = async () => { await api('/api/action', { id: a.id, approve: false }); refresh(); };
        btns.append(okBtn, noBtn);
        row.append(info, btns);
        pending.appendChild(row);
      }
    }
  }

  let handsFree = false;
  let activeRec = null;
  let isSpeaking = false;
  let isSending = false;
  let listenTimer = null;

  const micBtn = document.getElementById('micBtn');
  const voiceHint = document.getElementById('voiceHint');
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

  function updateMicUi() {
    micBtn.textContent = handsFree ? 'Hands-Free: ON' : 'Hands-Free: OFF';
    micBtn.className = handsFree ? 'active' : 'secondary';
  }

  function scheduleListen(delayMs = 250) {
    if (listenTimer) clearTimeout(listenTimer);
    if (!handsFree || isSpeaking || isSending) return;
    listenTimer = setTimeout(() => {
      startListening();
    }, delayMs);
  }

  function speakInBrowser(text, onDone) {
    if (!voiceEnabled || !('speechSynthesis' in window) || !text) {
      if (onDone) onDone();
      return;
    }
    isSpeaking = true;
    if (activeRec) {
      try { activeRec.abort(); } catch {}
    }
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    const finish = () => {
      isSpeaking = false;
      if (onDone) onDone();
    };
    utter.onend = finish;
    utter.onerror = finish;
    window.speechSynthesis.speak(utter);
  }

  async function sendChat(message) {
    isSending = true;
    try {
      const res = await api('/api/chat', { message });
      await refresh();
      isSending = false;
      if (res && res.reply) {
        speakInBrowser(res.reply, () => scheduleListen(250));
      } else {
        scheduleListen(250);
      }
    } catch {
      isSending = false;
      scheduleListen(400);
    }
  }

  function startListening() {
    if (!handsFree || isSpeaking || isSending || activeRec) return;
    if (!window.isSecureContext) {
      handsFree = false;
      updateMicUi();
      voiceHint.textContent = 'Mic requires HTTPS or http://127.0.0.1:4777 (via SSH tunnel).';
      return;
    }
    if (!SpeechRec) {
      handsFree = false;
      updateMicUi();
      voiceHint.textContent = 'SpeechRecognition is not supported in this browser (try Chrome/Edge).';
      return;
    }

    const rec = new SpeechRec();
    activeRec = rec;
    rec.lang = 'en-US';
    rec.continuous = false;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    voiceHint.textContent = 'Listening hands-free... speak anytime.';

    rec.onresult = async (ev) => {
      const transcript = ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript.trim() : '';
      if (transcript) {
        voiceHint.textContent = 'Heard: "' + transcript + '"';
        await sendChat(transcript);
      }
    };

    rec.onerror = (ev) => {
      if (ev.error === 'no-speech' || ev.error === 'aborted') return;
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed' || ev.error === 'audio-capture') {
        handsFree = false;
        updateMicUi();
      }
      voiceHint.textContent = 'Voice error: ' + ev.error;
    };

    rec.onend = () => {
      activeRec = null;
      if (handsFree && !isSpeaking && !isSending) {
        scheduleListen(250);
      } else if (!handsFree) {
        voiceHint.textContent = 'Confirmation gate active for external actions';
      }
    };

    try {
      rec.start();
    } catch {
      activeRec = null;
      scheduleListen(400);
    }
  }

  document.getElementById('bgToggle').onclick = async () => {
    const s = await api('/api/status');
    const next = !s.state.backgroundEnabled;
    await api('/api/background', { enabled: next });
    refresh();
  };

  document.getElementById('voiceToggle').onclick = async () => {
    const s = await api('/api/status');
    const next = !s.state.voiceOutput;
    await api('/api/voice', { enabled: next });
    voiceEnabled = next;
    if (!next && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      isSpeaking = false;
      scheduleListen(200);
    }
    refresh();
  };

  document.getElementById('chatForm').onsubmit = async (e) => {
    e.preventDefault();
    const input = document.getElementById('prompt');
    const message = input.value.trim();
    if (!message) return;
    input.value = '';
    await sendChat(message);
  };

  micBtn.onclick = () => {
    handsFree = !handsFree;
    updateMicUi();
    if (handsFree) {
      startListening();
    } else {
      if (listenTimer) clearTimeout(listenTimer);
      if (activeRec) {
        try { activeRec.abort(); } catch {}
      }
      voiceHint.textContent = 'Hands-free paused. Click Hands-Free: OFF to resume.';
    }
  };

  refresh();
  setInterval(refresh, 4000);
</script>
</body>
</html>`;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 64) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

export function createDashboardServer({ onDisableBackground } = {}) {
  const cfg = getConfig();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${cfg.host}:${cfg.port}`);

    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DASHBOARD_HTML);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/api/status') {
      const brain = await getActiveBrainInfo();
      sendJson(res, 200, { state: getState(), memory: getMemory(), brain });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const body = await readBody(req);
      const result = await processUserMessage(body.message || '');
      if (getState().voiceOutput) {
        speakText(result.reply).catch(() => {});
      }
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/action') {
      const body = await readBody(req);
      const result = await resolvePendingAction(body.id, Boolean(body.approve));
      sendJson(res, 200, result);
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/voice') {
      const body = await readBody(req);
      const state = updateState({ voiceOutput: Boolean(body.enabled) });
      sendJson(res, 200, { state });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/background') {
      const body = await readBody(req);
      const enabled = Boolean(body.enabled);
      const state = updateState({ backgroundEnabled: enabled });
      sendJson(res, 200, { state });
      if (!enabled && typeof onDisableBackground === 'function') {
        setTimeout(() => onDisableBackground(), 150);
      }
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  });

  return server;
}
