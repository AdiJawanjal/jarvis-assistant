import { getConfig } from './config.js';
import { appendAudit, appendLog, getMemory, getState, saveMemory, updateState } from './memory.js';
import { createDashboardServer } from './server.js';
import { speakText } from './speech.js';

const cfg = getConfig();
let heartbeatTimer = null;
let server = null;

async function checkRemindersAndState() {
  const state = getState();
  if (!state.backgroundEnabled) {
    shutdown('Background mode switched off.');
    return;
  }

  updateState({ lastHeartbeat: new Date().toISOString() });

  const mem = getMemory();
  const now = Date.now();
  let changed = false;

  for (const reminder of mem.reminders) {
    if (!reminder.fired && Date.parse(reminder.triggerAt) <= now) {
      reminder.fired = true;
      changed = true;
      const notice = `Reminder: ${reminder.text}`;
      appendLog(notice);
      appendAudit('reminder_fired', 'executed', { id: reminder.id, text: reminder.text });
      if (state.voiceOutput) {
        await speakText(notice);
      }
    }
  }

  if (changed) {
    saveMemory(mem);
  }
}

function shutdown(reason = 'Stopped') {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  updateState({
    backgroundEnabled: false,
    pid: null,
    lastHeartbeat: new Date().toISOString()
  });
  appendLog(`Daemon shutting down: ${reason}`);
  if (server) {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  } else {
    process.exit(0);
  }
}

updateState({
  backgroundEnabled: true,
  pid: process.pid,
  startedAt: new Date().toISOString(),
  lastHeartbeat: new Date().toISOString()
});

server = createDashboardServer({
  onDisableBackground: () => shutdown('Disabled via dashboard toggle')
});

server.listen(cfg.port, cfg.host, () => {
  appendLog(`Jarvis background daemon listening on http://${cfg.host}:${cfg.port} (PID ${process.pid})`);
});

heartbeatTimer = setInterval(() => {
  checkRemindersAndState().catch((err) => appendLog(`Heartbeat error: ${err.message}`));
}, 3000);

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
