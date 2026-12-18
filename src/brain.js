import { getConfig } from './config.js';
import { appendHistory, getMemory } from './memory.js';
import { resolvePendingAction, runTool, TOOL_DEFINITIONS } from './tools.js';

const SYSTEM_PROMPT = [
  'You are Jarvis, a concise, helpful AI assistant with live internet access via tools.',
  'Reply naturally and directly in 1-3 short sentences suited for voice conversation.',
  'Use get_weather for weather, web_search for current news or facts, fetch_webpage to read a URL, and local tools for notes, reminders, system info, or emails.',
  'Never invent live facts or external actions you did not perform.'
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

export async function getActiveBrainInfo() {
  const cfg = getConfig();
  if (cfg.geminiApiKey) {
    return { provider: 'gemini', label: `Gemini (${cfg.geminiModel})` };
  }
  if (cfg.openaiApiKey) {
    return { provider: 'openai', label: `OpenAI (${cfg.openaiModel})` };
  }
  const ollama = await checkOllamaHealth();
  if (ollama.reachable) {
    return { provider: 'ollama', label: `Ollama (${cfg.ollamaModel})`, ollama };
  }
  return { provider: 'offline', label: 'Offline command mode (add GEMINI_API_KEY in .env for full AI)' };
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
  const weatherMatch = text.match(/weather(?:\s+in|\s+for|\s+at)?\s+([a-zA-Z0-9\s,.-]+)/i);
  if (weatherMatch && weatherMatch[1].trim()) {
    const res = await runTool('get_weather', { location: weatherMatch[1].trim() });
    return res.message;
  }
  const searchMatch = text.match(/^(?:search|look up|google)\s+(.+)/i);
  if (searchMatch) {
    const res = await runTool('web_search', { query: searchMatch[1].trim() });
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
    return `It is ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`;
  }
  if (/\b(who are you|what are you|your name)\b/.test(lower)) {
    return 'I am Jarvis, your personal AI assistant.';
  }
  if (/\bhow are you\b/.test(lower)) {
    return 'Running smoothly and ready to help. What do you need?';
  }
  if (/\bwhy\b.*\b(reply|respond|fallback|like this)\b/.test(lower)) {
    return 'I am in offline command mode right now because no AI API key is connected yet. Add a Gemini API key in .env for full natural conversation.';
  }
  if (/\b(thank you|thanks)\b/.test(lower)) {
    return 'You are welcome. Just say the word when you need anything else.';
  }
  if (/^(hi|hello|hey|jarvis)\b/.test(lower)) {
    return 'Hello! I am listening and ready. How can I help?';
  }

  return 'I am in offline command mode, so I can check weather, search the web, check system status, save notes, set reminders, or draft emails. Add a Gemini API key in .env for full AI conversation.';
}

async function queryGemini(input) {
  const cfg = getConfig();
  const mem = getMemory();
  const recent = mem.history.slice(-10).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }]
  }));
  const contents = [...recent, { role: 'user', parts: [{ text: input }] }];
  const functionDeclarations = TOOL_DEFINITIONS.map((t) => ({
    name: t.function.name,
    description: t.function.description,
    parameters: t.function.parameters
  }));
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;

  let fallbackSummary = '';
  for (let step = 0; step < 3; step++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        tools: [{ functionDeclarations }]
      }),
      signal: AbortSignal.timeout(30000)
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Gemini ${res.status}: ${errBody.slice(0, 160)}`);
    }

    const data = await res.json();
    const modelContent = data.candidates?.[0]?.content;
    const parts = modelContent?.parts || [];
    const toolParts = parts.filter((p) => p.functionCall);

    if (toolParts.length === 0) {
      const text = parts.map((p) => p.text || '').join('').trim();
      return text || fallbackSummary || 'Done.';
    }

    contents.push(modelContent);
    const responseParts = [];
    const stepSummaries = [];
    for (const part of toolParts) {
      const out = await runTool(part.functionCall.name, part.functionCall.args || {});
      stepSummaries.push(out.message);
      responseParts.push({
        functionResponse: {
          name: part.functionCall.name,
          response: { result: out.message, status: out.status }
        }
      });
    }
    fallbackSummary = stepSummaries.join('\n');
    contents.push({ role: 'user', parts: responseParts });
  }

  return fallbackSummary || 'Done.';
}

async function queryOpenAI(input) {
  const cfg = getConfig();
  const mem = getMemory();
  const recent = mem.history.slice(-10).map((m) => ({ role: m.role, content: m.content }));
  const messages = [{ role: 'system', content: SYSTEM_PROMPT }, ...recent, { role: 'user', content: input }];

  let fallbackSummary = '';
  for (let step = 0; step < 3; step++) {
    const res = await fetch(`${cfg.openaiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cfg.openaiApiKey}`
      },
      body: JSON.stringify({
        model: cfg.openaiModel,
        messages,
        tools: TOOL_DEFINITIONS
      }),
      signal: AbortSignal.timeout(30000)
    });

    if (!res.ok) {
      throw new Error(`OpenAI returned ${res.status}`);
    }
    const data = await res.json();
    const msg = data.choices?.[0]?.message || {};

    if (!Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) {
      return msg.content || fallbackSummary || 'Done.';
    }

    messages.push(msg);
    const stepSummaries = [];
    for (const call of msg.tool_calls) {
      let args = {};
      try {
        args = JSON.parse(call.function?.arguments || '{}');
      } catch {
        args = {};
      }
      const out = await runTool(call.function?.name, args);
      stepSummaries.push(out.message);
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: out.message
      });
    }
    fallbackSummary = stepSummaries.join('\n');
  }

  return fallbackSummary || 'Done.';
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

  const cfg = getConfig();
  let reply;
  let engine = 'offline-command';

  if (cfg.geminiApiKey) {
    try {
      reply = await queryGemini(trimmed);
      engine = `gemini:${cfg.geminiModel}`;
    } catch (err) {
      reply = `Gemini request failed (${err.message}).`;
    }
  } else if (cfg.openaiApiKey) {
    try {
      reply = await queryOpenAI(trimmed);
      engine = `openai:${cfg.openaiModel}`;
    } catch (err) {
      reply = `OpenAI request failed (${err.message}).`;
    }
  } else {
    const health = await checkOllamaHealth();
    if (health.reachable) {
      try {
        reply = await queryOllama(trimmed);
        engine = `ollama:${cfg.ollamaModel}`;
      } catch {
        reply = await runRuleFallback(trimmed);
      }
    } else {
      reply = await runRuleFallback(trimmed);
    }
  }

  appendHistory('assistant', reply);
  return { reply, engine };
}
