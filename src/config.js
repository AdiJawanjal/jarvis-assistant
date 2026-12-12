import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const ROOT_DIR = path.resolve(__dirname, '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const LOGS_DIR = path.join(ROOT_DIR, 'logs');

/**
 * Parse a simple .env file into process.env without overwriting existing env vars.
 */
export function loadEnvFile(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

export function getConfig() {
  loadEnvFile();
  return {
    rootDir: ROOT_DIR,
    dataDir: DATA_DIR,
    logsDir: LOGS_DIR,
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    openaiModel: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    ollamaBaseUrl: process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
    ollamaModel: process.env.OLLAMA_MODEL || 'qwen2.5:3b',
    host: process.env.JARVIS_HOST || '127.0.0.1',
    port: Number.parseInt(process.env.JARVIS_PORT || '4777', 10),
    voiceEnabled: (process.env.JARVIS_VOICE_ENABLED ?? 'true').toLowerCase() === 'true',
    wakeWord: (process.env.JARVIS_WAKE_WORD || 'jarvis').toLowerCase(),
    requireConfirmation: (process.env.JARVIS_REQUIRE_CONFIRMATION ?? 'true').toLowerCase() !== 'false',
    emailApiUrl: process.env.EMAIL_API_URL || '',
    emailApiKey: process.env.EMAIL_API_KEY || '',
    emailFrom: process.env.EMAIL_FROM || ''
  };
}
