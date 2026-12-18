import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getConfig, ROOT_DIR } from '../src/config.js';
import { processUserMessage } from '../src/brain.js';
import { createDashboardServer } from '../src/server.js';
import { getMemory, updateState } from '../src/memory.js';
import { runTool, TOOL_DEFINITIONS } from '../src/tools.js';

async function runTests() {
  const cfg = getConfig();
  assert.equal(cfg.requireConfirmation, true, 'Confirmation gate should default to true');

  // 1. Test natural fallback assistant replies, note & system info
  const whoRes = await processUserMessage('what are you');
  assert.match(whoRes.reply, /I am Jarvis/i);

  const noteRes = await processUserMessage('remember buy USB mic');
  assert.match(noteRes.reply, /Saved note/i);

  const sysRes = await processUserMessage('system status');
  assert.match(sysRes.reply, /CPU threads/i);

  // 1b. Verify internet tools & SSRF guards
  const toolNames = TOOL_DEFINITIONS.map((t) => t.function.name);
  assert.ok(toolNames.includes('get_weather'), 'get_weather tool should be registered');
  assert.ok(toolNames.includes('web_search'), 'web_search tool should be registered');
  assert.ok(toolNames.includes('fetch_webpage'), 'fetch_webpage tool should be registered');

  const imdsBlock = await runTool('fetch_webpage', { url: 'http://169.254.169.254/latest/meta-data/' });
  assert.equal(imdsBlock.status, 'error');
  assert.match(imdsBlock.message, /blocked/i);

  const localBlock = await runTool('fetch_webpage', { url: 'http://127.0.0.1:4777/' });
  assert.equal(localBlock.status, 'error');
  assert.match(localBlock.message, /blocked/i);

  // 2. Test confirmation-gated email flow
  const emailQueue = await processUserMessage(
    'send email to test@example.com subject Status Update body Hello from Jarvis'
  );
  assert.match(emailQueue.reply, /Confirmation required/i);
  assert.ok(getMemory().pendingActions.length >= 1, 'Email action should be queued');

  const approveRes = await processUserMessage('approve');
  assert.match(approveRes.reply, /Dry-run/i);

  // 3. Test dashboard HTTP server & background toggle endpoint in one process
  let disabledCalled = false;
  updateState({ backgroundEnabled: true });
  const server = createDashboardServer({
    onDisableBackground: () => {
      disabledCalled = true;
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const statusRes = await fetch(`${baseUrl}/api/status`);
  assert.equal(statusRes.status, 200);
  const statusData = await statusRes.json();
  assert.equal(statusData.state.backgroundEnabled, true);
  assert.ok(statusData.brain && statusData.brain.label, 'Status should report active brain info');

  const toggleRes = await fetch(`${baseUrl}/api/background`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: false })
  });
  assert.equal(toggleRes.status, 200);
  const toggleData = await toggleRes.json();
  assert.equal(toggleData.state.backgroundEnabled, false);

  await new Promise((r) => setTimeout(r, 200));
  assert.equal(disabledCalled, true, 'Disabling background via API should trigger shutdown callback');

  await new Promise((resolve) => server.close(resolve));

  // Clean test data directory created during smoke test
  const dataDir = path.join(ROOT_DIR, 'data');
  if (fs.existsSync(dataDir)) {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  console.log('ALL SMOKE TESTS PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
