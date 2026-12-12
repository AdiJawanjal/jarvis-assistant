import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR, LOGS_DIR } from './config.js';

const STATE_FILE = path.join(DATA_DIR, 'state.json');
const MEMORY_FILE = path.join(DATA_DIR, 'memory.json');
export const LOG_FILE = path.join(LOGS_DIR, 'jarvis.log');

const DEFAULT_STATE = {
  backgroundEnabled: false,
  pid: null,
  startedAt: null,
  lastHeartbeat: null,
  voiceOutput: true,
  voiceListen: false
};

const DEFAULT_MEMORY = {
  notes: [],
  reminders: [],
  pendingActions: [],
  history: [],
  auditLog: []
};

export function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
}

function readJson(filePath, fallback) {
  ensureDirs();
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2), 'utf8');
    return structuredClone(fallback);
  }
  try {
    return { ...structuredClone(fallback), ...JSON.parse(fs.readFileSync(filePath, 'utf8')) };
  } catch {
    return structuredClone(fallback);
  }
}

function writeJson(filePath, data) {
  ensureDirs();
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export function getState() {
  return readJson(STATE_FILE, DEFAULT_STATE);
}

export function updateState(patch) {
  const next = { ...getState(), ...patch };
  writeJson(STATE_FILE, next);
  return next;
}

export function getMemory() {
  return readJson(MEMORY_FILE, DEFAULT_MEMORY);
}

export function saveMemory(memory) {
  writeJson(MEMORY_FILE, memory);
  return memory;
}

export function appendHistory(role, content) {
  const mem = getMemory();
  mem.history.push({
    id: crypto.randomUUID(),
    role,
    content,
    timestamp: new Date().toISOString()
  });
  if (mem.history.length > 40) {
    mem.history = mem.history.slice(-40);
  }
  saveMemory(mem);
}

export function appendAudit(action, status, details = {}) {
  const mem = getMemory();
  mem.auditLog.push({
    id: crypto.randomUUID(),
    action,
    status,
    details,
    timestamp: new Date().toISOString()
  });
  if (mem.auditLog.length > 100) {
    mem.auditLog = mem.auditLog.slice(-100);
  }
  saveMemory(mem);
}

export function appendLog(message) {
  ensureDirs();
  const line = `[${new Date().toISOString()}] ${message}\n`;
  fs.appendFileSync(LOG_FILE, line, 'utf8');
}
