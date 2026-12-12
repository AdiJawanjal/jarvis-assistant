import readline from 'node:readline';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getConfig, ROOT_DIR } from './config.js';
import { getMemory, getState, updateState, appendLog } from './memory.js';
import { checkOllamaHealth, processUserMessage } from './brain.js';
import { resolvePendingAction } from './tools.js';
import { listenOnce, speakText } from './speech.js';

function isPidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function startBackground() {
  const cfg = getConfig();
  const state = getState();
  if (state.backgroundEnabled && isPidAlive(state.pid)) {
    console.log(`Background mode is already ON (PID ${state.pid}) at http://${cfg.host}:${cfg.port}`);
    return;
  }

  const daemonPath = path.join(ROOT_DIR, 'src', 'daemon.js');
  const child = spawn(process.execPath, [daemonPath], {
    cwd: ROOT_DIR,
    detached: true,
    windowsHide: true,
    stdio: 'ignore'
  });
  child.unref();

  updateState({
    backgroundEnabled: true,
    pid: child.pid,
    startedAt: new Date().toISOString()
  });
  appendLog(`Started background daemon PID ${child.pid} via CLI.`);
  console.log(`Background mode switched ON (PID ${child.pid}).`);
  console.log(`Dashboard: http://${cfg.host}:${cfg.port}`);
}

function stopBackground() {
  const state = getState();
  updateState({ backgroundEnabled: false });

  if (state.pid && isPidAlive(state.pid)) {
    try {
      process.kill(state.pid, 'SIGTERM');
    } catch {
      // Ignore if process already exited
    }
  }

  updateState({ backgroundEnabled: false, pid: null });
  appendLog('Background mode switched OFF via CLI.');
  console.log('Background mode switched OFF.');
}

async function showStatus() {
  const cfg = getConfig();
  const state = getState();
  const mem = getMemory();
  const alive = isPidAlive(state.pid);
  const ollama = await checkOllamaHealth();

  console.log('--- Jarvis Status ---');
  console.log(`Background Mode : ${state.backgroundEnabled && alive ? 'ON' : 'OFF'}`);
  console.log(`Daemon PID      : ${alive ? state.pid : 'not running'}`);
  console.log(`Dashboard URL   : http://${cfg.host}:${cfg.port}`);
  console.log(`Voice Output    : ${state.voiceOutput ? 'ON' : 'OFF'}`);
  console.log(`Ollama          : ${ollama.reachable ? `Connected (${ollama.models.join(', ') || 'no models pulled'})` : 'Not running (fallback active)'}`);
  console.log(`Pending Actions : ${mem.pendingActions.length}`);
}

async function runChat({ speak = false, listen = false } = {}) {
  const cfg = getConfig();
  console.log('Jarvis Interactive Mode (type "exit" to quit, "bg on"/"bg off" to toggle background).');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  if (listen) {
    console.log('Listening via Windows Speech Recognition...');
    const heard = await listenOnce(6);
    if (heard.ok) {
      console.log(`You (voice): ${heard.text}`);
      const res = await processUserMessage(heard.text);
      console.log(`Jarvis [${res.engine}]: ${res.reply}`);
      if (speak) await speakText(res.reply);
    } else {
      console.log(`Voice listen failed: ${heard.error}`);
    }
  }

  const ask = () => {
    rl.question('\nYou> ', async (line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.toLowerCase() === 'exit' || trimmed.toLowerCase() === 'quit') {
        rl.close();
        return;
      }
      if (trimmed.toLowerCase() === 'bg on') {
        startBackground();
        ask();
        return;
      }
      if (trimmed.toLowerCase() === 'bg off') {
        stopBackground();
        ask();
        return;
      }
      if (trimmed.toLowerCase() === 'status') {
        await showStatus();
        ask();
        return;
      }
      if (trimmed.toLowerCase() === 'voice') {
        const heard = await listenOnce(6);
        if (!heard.ok) {
          console.log(`Voice error: ${heard.error}`);
          ask();
          return;
        }
        console.log(`Heard: ${heard.text}`);
        const res = await processUserMessage(heard.text);
        console.log(`Jarvis [${res.engine}]: ${res.reply}`);
        if (speak) await speakText(res.reply);
        ask();
        return;
      }

      const res = await processUserMessage(trimmed);
      console.log(`Jarvis [${res.engine}]: ${res.reply}`);
      if (speak || getState().voiceOutput) {
        await speakText(res.reply);
      }
      ask();
    });
  };

  console.log(`Dashboard URL (when background is ON): http://${cfg.host}:${cfg.port}`);
  ask();
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = (args[0] || 'chat').toLowerCase();
  const sub = (args[1] || '').toLowerCase();

  if (cmd === 'bg' || cmd === 'background') {
    if (sub === 'on' || sub === 'start') {
      startBackground();
    } else if (sub === 'off' || sub === 'stop') {
      stopBackground();
    } else {
      const state = getState();
      if (state.backgroundEnabled && isPidAlive(state.pid)) {
        stopBackground();
      } else {
        startBackground();
      }
    }
    return;
  }

  if (cmd === 'stop') {
    stopBackground();
    return;
  }

  if (cmd === 'status') {
    await showStatus();
    return;
  }

  if (cmd === 'approve') {
    const out = await resolvePendingAction(args[1], true);
    console.log(out.message);
    return;
  }

  if (cmd === 'reject') {
    const out = await resolvePendingAction(args[1], false);
    console.log(out.message);
    return;
  }

  if (cmd === 'chat') {
    await runChat({
      speak: args.includes('--speak'),
      listen: args.includes('--listen')
    });
    return;
  }

  console.log('Usage: node src/cli.js [chat [--speak] [--listen] | bg <on|off> | status | approve [id] | reject [id]]');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
