import { getConfig } from './config.js';
import { appendHistory, getMemory } from './memory.js';
import { resolvePendingAction, runTool, TOOL_DEFINITIONS } from './tools.js';

const SYSTEM_PROMPT = [
  'You are Jarvis, a concise, safety-conscious local desktop assistant.',
  'Use tools when asked to save notes, list notes, set reminders, inspect system info, or send emails.',
  'Never invent external actions you did not perform.'
].join(' ');

export async function checkOllamaHealth() {
  const cfg = getConfig();
  try {
    const res = await fetch(`${cfg.ollamaBaseUrl}/api/tags`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!res.ok) return { reachable: false, models: [] };
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name);
    return { reachable: true, models };
  } catch {
    return { reachable: false, models: [] };
  }
}

async function runRuleFallback(input) {
  const text = input.trim();
  const lower = text.toLowerCase();

  const emailMatch = text.match(/send email to\s+(\S+)\s+subject\s+(.+?)\s+body\s+(.+)/i);
  if (emailMatch) {
    const res = await runTool('send_email', {
      to: emailMatch[1],
      subject: emailMatch[2],
      body: emailMatch[3]
    });
    return res.message;
  }
  const remindMatch = text.match(/remind me in (\d+)\s*(s|sec|seconds|m|min|minutes)?\s+(?:to\s+)?(.+)/i);
  if (remindMatch) {
    const rawNum = Number.parseInt(remindMatch[1], 10);
    const unit = (remindMatch[2] || 's').toLowerCase();
    const delaySeconds = unit.startsWith('m') ? rawNum * 60 : rawNum;
    const res = await runTool('create_reminder', { text: remindMatch[3], delaySeconds });
    return res.message;
  }
  if (/^(remember|note)\s+/i.test(text)) {
    const noteText = text.replace(/^(remember|note)\s+/i, '').trim();
    const res = await runTool('remember_note', { text: noteText });
    return res.message;
  }
  if (lower.includes('list notes') || lower === 'notes') {
    const res = await runTool('list_notes');
    return res.message;
  }
  if (/\b(system|status|ram|memory)\b/.test(lower)) {
    const info = await runTool('get_system_info');
    return info.message;
  }
  if (/\b(time|date)\b/.test(lower)) {
    return `Current local time is ${new Date().toLocaleString()}.`;
  }
  if (/^(hi|hello|hey|jarvis)\b/.test(lower)) {
    return 'Online and ready. Local fallback engine is active (connect Ollama for full LLM replies). Ask for system status, notes, reminders, or say "send email to user@example.com subject Hello body Test".';
  }

  return `Local fallback received: "${text}". Try "system status", "remember <note>", "remind me in 10s <text>", or install Ollama with model "${getConfig().ollamaModel}" for full conversational AI.`;
}

async function queryOllama(input) {
  const cfg = getConfig();
  const mem = getMemory();
  const recent = mem.history.slice(-10).map((m) => ({ role: m.role, content: m.content }));
  const messages = [{ role: 'system', content: SYSTEM_PROMPT }, ...recent, { role: 'user', content: input }];

  const res = await fetch(`${cfg.ollamaBaseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: cfg.ollamaModel,
      messages,
      tools: TOOL_DEFINITIONS,
      stream: false
    }),
    signal: AbortSignal.timeout(45000)
  });

  if (!res.ok) {
    throw new Error(`Ollama returned ${res.status}`);
  }
  const data = await res.json();
  const msg = data.message || {};

  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
    const results = [];
    for (const call of msg.tool_calls) {
      const fnName = call.function?.name;
      const fnArgs = call.function?.arguments || {};
      const out = await runTool(fnName, fnArgs);
      results.push(out.message);
    }
    return results.join('\n');
  }

  return msg.content || 'Done.';
}

export async function processUserMessage(input) {
  const trimmed = String(input || '').trim();
  if (!trimmed) return { reply: 'Please enter a message.', engine: 'none' };

  appendHistory('user', trimmed);

  const approveMatch = trimmed.match(/^(approve|confirm)(?:\s+([a-f0-9-]+))?$/i);
  if (approveMatch) {
    const out = await resolvePendingAction(approveMatch[2], true);
    appendHistory('assistant', out.message);
    return { reply: out.message, engine: 'safety-gate' };
  }

  const rejectMatch = trimmed.match(/^(reject|cancel)(?:\s+([a-f0-9-]+))?$/i);
  if (rejectMatch) {
    const out = await resolvePendingAction(rejectMatch[2], false);
    appendHistory('assistant', out.message);
    return { reply: out.message, engine: 'safety-gate' };
  }

  const health = await checkOllamaHealth();
  let reply;
  let engine = 'local-fallback';

  if (health.reachable) {
    try {
      reply = await queryOllama(trimmed);
      engine = `ollama:${getConfig().ollamaModel}`;
    } catch {
      reply = await runRuleFallback(trimmed);
    }
  } else {
    reply = await runRuleFallback(trimmed);
  }

  appendHistory('assistant', reply);
  return { reply, engine };
}
