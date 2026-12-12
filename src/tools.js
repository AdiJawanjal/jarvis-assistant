import os from 'node:os';
import crypto from 'node:crypto';
import { getConfig } from './config.js';
import { appendAudit, appendLog, getMemory, saveMemory } from './memory.js';

export const TOOL_DEFINITIONS = [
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
