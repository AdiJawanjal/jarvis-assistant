import os from 'node:os';
import net from 'node:net';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import { getConfig } from './config.js';
import { appendAudit, appendLog, getMemory, saveMemory } from './memory.js';

export const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get live current weather conditions for a city or location.',
      parameters: {
        type: 'object',
        properties: {
          location: { type: 'string', description: 'City or place name, e.g. "Mumbai" or "New York".' }
        },
        required: ['location']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the live internet for current facts, news, or answers.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query.' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'fetch_webpage',
      description: 'Fetch and read text content from a public http or https webpage URL.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Public https:// or http:// URL to read.' }
        },
        required: ['url']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'remember_note',
      description: 'Save a short note in local persistent memory.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'The note content to save.' }
        },
        required: ['text']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_notes',
      description: 'List saved notes from local memory.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'create_reminder',
      description: 'Schedule a local background reminder after delaySeconds.',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Reminder message.' },
          delaySeconds: { type: 'number', description: 'Seconds from now to trigger.' }
        },
        required: ['text', 'delaySeconds']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_system_info',
      description: 'Read local CPU, memory, and uptime summary.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'send_email',
      description: 'Draft or send an email via configured API (requires confirmation when safety gate is enabled).',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Recipient email address.' },
          subject: { type: 'string', description: 'Email subject line.' },
          body: { type: 'string', description: 'Email body text.' }
        },
        required: ['to', 'subject', 'body']
      }
    }
  }
];

const GATED_TOOLS = new Set(['send_email']);

const WMO_WEATHER_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  80: 'Rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with hail'
};

function isPrivateIp(ip) {
  if (!ip) return true;
  if (ip.startsWith('::ffff:')) return isPrivateIp(ip.slice(7));
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // EC2 metadata & link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

export async function assertSafePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Local or internal hostnames are blocked.');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('Private or metadata IP addresses are blocked.');
    return parsed.toString();
  }
  const records = await dns.lookup(host, { all: true });
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new Error('Target resolves to a private or blocked IP address.');
  }
  return parsed.toString();
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchWeather(location) {
  const query = String(location || '').trim();
  if (!query) return { status: 'error', message: 'Please specify a city or location for weather.' };

  const geoRes = await fetch(
    `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&language=en&format=json`,
    { signal: AbortSignal.timeout(8000) }
  );
  if (!geoRes.ok) throw new Error(`Geocoding failed (${geoRes.status})`);
  const geoData = await geoRes.json();
  const place = geoData.results?.[0];
  if (!place) {
    return { status: 'not_found', message: `Could not find location "${query}".` };
  }

  const wxRes = await fetch(
    `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,wind_speed_10m,weather_code&timezone=auto`,
    { signal: AbortSignal.timeout(8000) }
  );
  if (!wxRes.ok) throw new Error(`Weather API failed (${wxRes.status})`);
  const wxData = await wxRes.json();
  const cur = wxData.current || {};
  const desc = WMO_WEATHER_CODES[cur.weather_code] || 'Current conditions';
  const placeLabel = [place.name, place.admin1, place.country].filter(Boolean).join(', ');

  return {
    status: 'ok',
    message: `Weather in ${placeLabel}: ${cur.temperature_2m}°C (feels like ${cur.apparent_temperature}°C), ${desc}, humidity ${cur.relative_humidity_2m}%, wind ${cur.wind_speed_10m} km/h.`
  };
}

async function searchWeb(query) {
  const q = String(query || '').trim();
  if (!q) return { status: 'error', message: 'Search query cannot be empty.' };

  const snippets = [];

  // 1. DuckDuckGo Instant Answer API
  try {
    const ddgRes = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(q)}&format=json&no_html=1&skip_disambig=1`,
      { signal: AbortSignal.timeout(7000) }
    );
    if (ddgRes.ok) {
      const ddg = await ddgRes.json();
      if (ddg.AbstractText) {
        snippets.push(`${ddg.Heading ? ddg.Heading + ': ' : ''}${ddg.AbstractText}${ddg.AbstractURL ? ` (${ddg.AbstractURL})` : ''}`);
      }
      for (const topic of (ddg.RelatedTopics || []).slice(0, 3)) {
        if (topic.Text) snippets.push(topic.Text);
      }
    }
  } catch {
    // Continue to HTML fallback
  }

  // 2. DuckDuckGo HTML search fallback when instant answer is sparse
  if (snippets.length === 0) {
    const htmlRes = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JarvisAssistant/1.0)' },
      signal: AbortSignal.timeout(8000)
    });
    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const resultMatches = [...html.matchAll(/<a[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi)];
      for (const m of resultMatches.slice(0, 4)) {
        const title = stripHtml(m[1]);
        const body = stripHtml(m[2]);
        if (title || body) snippets.push(`${title}: ${body}`);
      }
    }
  }

  if (snippets.length === 0) {
    return { status: 'ok', message: `No live search results found for "${q}".` };
  }
  return { status: 'ok', message: snippets.slice(0, 4).join('\n') };
}

export async function runTool(name, args = {}, options = {}) {
  const cfg = getConfig();
  const bypassGate = Boolean(options.approved);

  if (GATED_TOOLS.has(name) && cfg.requireConfirmation && !bypassGate) {
    const mem = getMemory();
    const pending = {
      id: crypto.randomUUID().slice(0, 8),
      tool: name,
      args,
      createdAt: new Date().toISOString()
    };
    mem.pendingActions.push(pending);
    saveMemory(mem);
    appendAudit(name, 'pending_confirmation', { id: pending.id, to: args.to, subject: args.subject });
    appendLog(`Queued ${name} (${pending.id}) awaiting user confirmation.`);
    return {
      status: 'pending_confirmation',
      actionId: pending.id,
      message: `Confirmation required for ${name} [${pending.id}] to "${args.to || 'unknown'}" (subject: "${args.subject || ''}"). Reply "approve ${pending.id}" or confirm in the dashboard.`
    };
  }

  switch (name) {
    case 'get_weather': {
      try {
        const out = await fetchWeather(args.location);
        appendAudit(name, out.status, { location: args.location });
        return out;
      } catch (err) {
        appendAudit(name, 'failed', { location: args.location, error: err.message });
        return { status: 'error', message: `Weather lookup failed: ${err.message}` };
      }
    }

    case 'web_search': {
      try {
        const out = await searchWeb(args.query);
        appendAudit(name, out.status, { query: args.query });
        return out;
      } catch (err) {
        appendAudit(name, 'failed', { query: args.query, error: err.message });
        return { status: 'error', message: `Web search failed: ${err.message}` };
      }
    }

    case 'fetch_webpage': {
      try {
        const safeUrl = await assertSafePublicUrl(args.url);
        const res = await fetch(safeUrl, {
          headers: { 'User-Agent': 'Mozilla/5.0 (compatible; JarvisAssistant/1.0)' },
          redirect: 'manual',
          signal: AbortSignal.timeout(8000)
        });
        if (!res.ok) {
          return { status: 'error', message: `Webpage returned HTTP ${res.status}.` };
        }
        const text = stripHtml(await res.text()).slice(0, 2000);
        appendAudit(name, 'executed', { url: safeUrl });
        return { status: 'ok', message: text || 'Page had no readable text.' };
      } catch (err) {
        appendAudit(name, 'blocked_or_failed', { url: args.url, error: err.message });
        return { status: 'error', message: `Cannot fetch URL: ${err.message}` };
      }
    }

    case 'remember_note': {
      const text = String(args.text || '').trim();
      if (!text) return { status: 'error', message: 'Note text is empty.' };
      const mem = getMemory();
      const note = { id: crypto.randomUUID().slice(0, 8), text, createdAt: new Date().toISOString() };
      mem.notes.push(note);
      saveMemory(mem);
      appendAudit(name, 'executed', { id: note.id });
      return { status: 'ok', message: `Saved note [${note.id}]: "${text}"` };
    }

    case 'list_notes': {
      const mem = getMemory();
      appendAudit(name, 'executed', { count: mem.notes.length });
      if (mem.notes.length === 0) {
        return { status: 'ok', notes: [], message: 'No notes saved yet.' };
      }
      const summary = mem.notes.map((n) => `- [${n.id}] ${n.text}`).join('\n');
      return { status: 'ok', notes: mem.notes, message: `Saved notes:\n${summary}` };
    }

    case 'create_reminder': {
      const text = String(args.text || '').trim();
      const delaySeconds = Math.max(1, Number(args.delaySeconds) || 30);
      if (!text) return { status: 'error', message: 'Reminder text is required.' };
      const triggerAt = new Date(Date.now() + delaySeconds * 1000).toISOString();
      const mem = getMemory();
      const reminder = {
        id: crypto.randomUUID().slice(0, 8),
        text,
        triggerAt,
        fired: false
      };
      mem.reminders.push(reminder);
      saveMemory(mem);
      appendAudit(name, 'executed', { id: reminder.id, triggerAt });
      return {
        status: 'ok',
        reminder,
        message: `Reminder [${reminder.id}] set for ${delaySeconds}s from now: "${text}"`
      };
    }

    case 'get_system_info': {
      const totalGb = (os.totalmem() / 1024 ** 3).toFixed(2);
      const freeGb = (os.freemem() / 1024 ** 3).toFixed(2);
      const cpus = os.cpus().length;
      const uptimeMins = Math.round(os.uptime() / 60);
      appendAudit(name, 'executed');
      return {
        status: 'ok',
        message: `CPU threads: ${cpus}, RAM free: ${freeGb} GB / ${totalGb} GB, System uptime: ${uptimeMins} min.`
      };
    }

    case 'send_email': {
      const { to = '', subject = '', body = '' } = args;
      if (!to || !subject) {
        return { status: 'error', message: 'send_email requires "to" and "subject".' };
      }
      if (!cfg.emailApiUrl || !cfg.emailApiKey) {
        appendAudit(name, 'dry_run', { to, subject });
        appendLog(`Dry-run email to ${to}: ${subject}`);
        return {
          status: 'dry_run',
          message: `[Dry-run] Email approved for "${to}" with subject "${subject}". Configure EMAIL_API_URL and EMAIL_API_KEY in .env to send for real.`
        };
      }

      const res = await fetch(cfg.emailApiUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.emailApiKey}`
        },
        body: JSON.stringify({
          from: cfg.emailFrom || 'jarvis@localhost',
          to: [to],
          subject,
          text: body
        })
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        appendAudit(name, 'failed', { to, status: res.status });
        return { status: 'error', message: `Email API returned ${res.status}: ${errText}` };
      }
      appendAudit(name, 'sent', { to, subject });
      appendLog(`Sent email to ${to}: ${subject}`);
      return { status: 'ok', message: `Email sent to ${to} ("${subject}").` };
    }

    default:
      return { status: 'error', message: `Unknown tool: ${name}` };
  }
}

export async function resolvePendingAction(actionId, approve) {
  const mem = getMemory();
  const idx = actionId
    ? mem.pendingActions.findIndex((a) => a.id === actionId)
    : mem.pendingActions.length - 1;

  if (idx === -1) {
    return { status: 'error', message: 'No matching pending action found.' };
  }

  const [action] = mem.pendingActions.splice(idx, 1);
  saveMemory(mem);

  if (!approve) {
    appendAudit(action.tool, 'rejected', { id: action.id });
    appendLog(`Rejected action ${action.tool} (${action.id}).`);
    return { status: 'rejected', message: `Cancelled pending action [${action.id}] (${action.tool}).` };
  }

  return runTool(action.tool, action.args, { approved: true });
}
