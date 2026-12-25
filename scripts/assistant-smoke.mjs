/**
 * End-to-end smoke test for the optional LLM assistant tab.
 *
 * Starts the bridge in deterministic mock mode (no DSH, no credentials) and a
 * Vite dev server pointed at it, then checks:
 *
 * - the lazy tab/settings registration and the "available" startup flag;
 * - streaming text, reasoning, tool cards and a recursive sub-agent card;
 * - the model catalog read from the bridge (mock catalog here), switching the
 *   chat model in the header, and the default model in the AI settings page;
 * - runtime counters and persisted conversation history across a reload;
 * - new-chat session rotation (including the model reset to the default), the
 *   left-dock settings page (URL, test connection, reasoning switch,
 *   instructions, disable/enable lifecycle);
 * - error surfacing from the bridge;
 * - a second Vite instance built with `VITE_ASSISTANT_DISABLED=1`, which must
 *   register no assistant tab at all.
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'vite';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const OUT = 'screenshots';
const BRIDGE_PORT = 8032;
const VITE_PORT = 5196;
const DISABLED_VITE_PORT = 5197;
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;
const WORKSPACE = 'assistant-smoke';
const WORKSPACE_DIR = `workspaces/${WORKSPACE}`;

await mkdir(OUT, { recursive: true });
// Deterministic fixture: the panel lists these files, the upload step adds
// `uploads/preview-shot.png` and the refresh assertion expects both.
await rm(WORKSPACE_DIR, { recursive: true, force: true });
await mkdir(`${WORKSPACE_DIR}/samples`, { recursive: true });
await mkdir(`${WORKSPACE_DIR}/artifacts`, { recursive: true });
await writeFile(`${WORKSPACE_DIR}/samples/notes.txt`, 'assistant workspace fixture\n');
await writeFile(`${WORKSPACE_DIR}/readme.md`, '# workspace smoke fixture\n');
// `ready.json` has the one PM marker (`features`); `notes.json` is JSON without
// it and must be rejected by the load button's local check.
await writeFile(
  `${WORKSPACE_DIR}/artifacts/ready.json`,
  `${JSON.stringify({ name: 'Ready Part', features: [] }, null, 2)}\n`,
);
await writeFile(`${WORKSPACE_DIR}/artifacts/notes.json`, '{"hello": true}\n');
// Generated artifacts referenced by the mock assistant reply.
const previewPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);
await writeFile(`${WORKSPACE_DIR}/artifacts/preview.png`, previewPng);
await writeFile(
  `${WORKSPACE_DIR}/artifacts/model.step`,
  'ISO-10303-21;\nEND-ISO-10303-21;\n',
);

const bridge = spawn(
  process.execPath,
  ['server/assistant_bridge.mjs', '--mock', '--port', String(BRIDGE_PORT), '--workspace', WORKSPACE],
  { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
);
let bridgeLog = '';
bridge.stdout.on('data', (chunk) => {
  bridgeLog += chunk.toString();
});
bridge.stderr.on('data', (chunk) => {
  bridgeLog += chunk.toString();
});

const healthDeadline = Date.now() + 20_000;
for (;;) {
  try {
    const response = await fetch(`${BRIDGE_URL}/health`);
    if (response.ok) break;
  } catch {
    // Not listening yet.
  }
  if (Date.now() > healthDeadline) {
    bridge.kill();
    throw new Error(`Assistant bridge did not start:\n${bridgeLog}`);
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

{
  const health = await (await fetch(`${BRIDGE_URL}/health`)).json();
  if (health.workspace?.name !== WORKSPACE) {
    throw new Error(`bridge workspace is ${JSON.stringify(health.workspace)}`);
  }
  if (health.workspace?.relativePath !== `workspaces/${WORKSPACE}`) {
    throw new Error(`workspace relative path is ${health.workspace?.relativePath}`);
  }
}

// `--workspace` must stay below `workspaces/`: reject traversal and absolute
// paths before the bridge even starts listening.
{
  const { resolveWorkspacePath, WorkspaceError } = await import('../server/workspace.mjs');
  const resolved = resolveWorkspacePath(process.cwd(), WORKSPACE);
  if (resolved.name !== WORKSPACE) throw new Error(`resolved workspace ${resolved.name}`);
  for (const invalid of ['../outside', '/tmp/outside', 'workspaces/../outside', 'a/../../outside']) {
    let rejected = null;
    try {
      resolveWorkspacePath(process.cwd(), invalid);
    } catch (error) {
      rejected = error;
    }
    if (!(rejected instanceof WorkspaceError) || rejected.code !== 'outside-workspaces') {
      throw new Error(`workspace value "${invalid}" was not rejected: ${rejected}`);
    }
  }
  console.log('PASS workspace path containment');
}

// The bridge derives the model catalog from DSH's own composed profile
// (`dsh --profile sdk --dump-config`). Exercise that parser directly with a
// third-party pi-ai route, so provider support is covered even when DSH is not
// installed on the test machine.
{
  const { buildCatalogFromConfigDocument } = await import(
    '../server/assistant_bridge.mjs'
  );
  const catalog = buildCatalogFromConfigDocument(
    {
      plugins: [
        {
          name: 'dsh-llm-pi-ai',
          config: {
            providers: {
              bailian: {
                displayName: '百炼',
                api: 'openai-completions',
                baseURL: 'https://example.invalid/compatible-mode/v1',
                apiKeyEnv: 'BAILIAN_API_KEY',
                models: [
                  { id: 'deepseek-v4-flash-0731', name: 'DeepSeek V4 Flash' },
                  'qwen3.8-flash',
                ],
              },
            },
          },
        },
        {
          name: 'dsh-agent-default-model',
          config: { provider: 'bailian', model: 'qwen3.8-flash' },
        },
      ],
    },
    { provider: '', model: '' },
  );
  const route = catalog.providers.find((provider) => provider.id === 'bailian');
  if (!route) throw new Error('third-party provider was not discovered');
  if (route.label !== '百炼') throw new Error(`provider label is ${route.label}`);
  if (route.models.length !== 2) throw new Error(`expected 2 models, got ${route.models.length}`);
  if (route.models[0].label !== 'DeepSeek V4 Flash') {
    throw new Error(`model label is ${route.models[0].label}`);
  }
  if (catalog.default.provider !== 'bailian' || catalog.default.model !== 'qwen3.8-flash') {
    throw new Error(
      `default route is ${catalog.default.provider}/${catalog.default.model}`,
    );
  }
  if (JSON.stringify(catalog).includes('BAILIAN_API_KEY')) {
    throw new Error('the catalog leaked a credential variable name');
  }
  console.log('PASS third-party DSH provider catalog parsing');
}

// Claude Code permission classification, SDK launch options and PermissionHub
// timeout/cancel/answer semantics are pure server-side checks.
{
  const {
    PermissionHub,
    classifyClaudePermission,
    claudeSdkLaunchOptions,
  } = await import('../server/assistant_bridge.mjs');
  const path = await import('node:path');
  const root = path.resolve('workspaces');
  const outside = path.resolve(root, '..', 'outside-permission-file.txt');
  const inside = path.resolve(root, 'inside-permission-file.txt');
  if (classifyClaudePermission('Bash', { command: 'ls' }, root).risk !== 'high') {
    throw new Error('Bash should be high risk');
  }
  if (classifyClaudePermission('PowerShell', { command: 'ls' }, root).risk !== 'high') {
    throw new Error('PowerShell should be high risk');
  }
  if (classifyClaudePermission('Write', { file_path: outside }, root).risk !== 'high') {
    throw new Error('outside-workspace write should be high risk');
  }
  if (
    classifyClaudePermission('Write', { file_path: inside }, root).risk !== 'medium' ||
    classifyClaudePermission('Read', { file_path: inside }, root).risk !== 'low' ||
    classifyClaudePermission('WebFetch', { url: 'https://example.com' }, root).risk !== 'medium'
  ) {
    throw new Error('workspace write/read/network risk classification is wrong');
  }
  const defaultLaunch = claudeSdkLaunchOptions({});
  if (
    defaultLaunch.permissionMode !== 'bypassPermissions' ||
    defaultLaunch.allowDangerouslySkipPermissions !== true
  ) {
    throw new Error(
      `default Claude permission mode is not bypassPermissions: ${JSON.stringify(defaultLaunch)}`,
    );
  }
  const launch = claudeSdkLaunchOptions({
    claudePermissionMode: 'acceptEdits',
    claudeArgs: [
      '--allowedTools',
      'Read,Edit',
      '--permission-mode',
      'plan',
      '--add-dir',
      'C:/extra',
    ],
  });
  if (
    launch.permissionMode !== 'plan' ||
    !launch.allowedTools.includes('Read') ||
    !launch.allowedTools.includes('Edit') ||
    launch.extraArgs['add-dir'] !== 'C:/extra' ||
    'allowedTools' in launch.extraArgs ||
    'permission-mode' in launch.extraArgs
  ) {
    throw new Error(`Claude launch options were not folded correctly: ${JSON.stringify(launch)}`);
  }
  const bypass = claudeSdkLaunchOptions({
    claudePermissionMode: 'acceptEdits',
    claudeArgs: ['--dangerously-skip-permissions'],
  });
  if (
    bypass.permissionMode !== 'bypassPermissions' ||
    bypass.allowDangerouslySkipPermissions !== true
  ) {
    throw new Error('dangerously-skip-permissions was not mapped to bypassPermissions');
  }

  const logger = { info() {}, warn() {}, error() {} };
  const hub = new PermissionHub(logger, 25);
  const owner = {};
  const first = hub.ask({
    owner,
    workspaceRoot: root,
    sessionId: 'perm-session',
    requestId: 'perm-1',
    toolName: 'Write',
    input: { file_path: inside },
    cwd: root,
    risk: 'medium',
    riskReason: 'workspace-write',
    allowSessionAllowed: true,
  });
  const listed = hub.list(root);
  if (listed.length !== 1 || listed[0].requestId !== 'perm-1' || listed[0].toolName !== 'Write') {
    throw new Error(`permission list is wrong: ${JSON.stringify(listed)}`);
  }
  if (hub.answer('perm-1', { decision: 'allow_session' }, root).status !== 200) {
    throw new Error('allow_session answer was rejected');
  }
  if ((await first).decision !== 'allow_session') {
    throw new Error('allow_session did not resolve the permission promise');
  }
  const high = hub.ask({
    owner,
    workspaceRoot: root,
    sessionId: 'perm-session',
    requestId: 'perm-2',
    toolName: 'Bash',
    input: { command: 'ls' },
    cwd: root,
    risk: 'high',
    riskReason: 'command',
    allowSessionAllowed: false,
  });
  if (hub.answer('perm-2', { decision: 'allow_session' }, root).status !== 400) {
    throw new Error('high-risk allow_session was not rejected');
  }
  if (hub.cancelRequest('perm-2', root, 'test cancel') !== true) {
    throw new Error('cancelRequest failed');
  }
  if ((await high).decision !== 'deny') {
    throw new Error('cancelRequest did not deny the permission promise');
  }
  const timed = await hub.ask({
    owner,
    workspaceRoot: root,
    requestId: 'perm-3',
    toolName: 'Write',
    input: { file_path: inside },
    cwd: root,
    risk: 'medium',
    allowSessionAllowed: true,
  });
  if (timed.decision !== 'deny' || !/timed out/i.test(timed.message ?? '')) {
    throw new Error(`permission timeout did not deny: ${JSON.stringify(timed)}`);
  }
  const controller = new AbortController();
  const aborted = hub.ask({
    owner,
    workspaceRoot: root,
    requestId: 'perm-4',
    toolName: 'Write',
    input: { file_path: inside },
    cwd: root,
    risk: 'medium',
    allowSessionAllowed: true,
    signal: controller.signal,
  });
  controller.abort();
  if ((await aborted).decision !== 'deny') {
    throw new Error('abort signal did not deny the permission promise');
  }
  console.log('PASS Claude permission classification, launch options and PermissionHub');
}

process.env.VITE_ASSISTANT_URL = BRIDGE_URL;
delete process.env.VITE_ASSISTANT_DISABLED;

let viteServer = null;
let disabledViteServer = null;
let browser = null;
let exitCode = 0;
const errors = [];

try {
  viteServer = await createServer({
    server: { port: VITE_PORT, strictPort: true },
    logLevel: 'error',
  });
  await viteServer.listen();
  const url = `http://localhost:${VITE_PORT}/`;

  browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
  });

  // This suite has no PM service. Loading a workspace artifact still has to
  // run the real create/evaluate path, so answer `/evaluate` with a legal
  // zero-primitive envelope (the PM contract allows a body-less node).
  const pmCors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  };
  await page.route('**/api/v1/pm/evaluate**', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: pmCors });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...pmCors, 'content-type': 'application/json' },
      body: JSON.stringify({
        ok: true,
        format: 'brep',
        unit: 'mm',
        requestId: 'assistant-smoke',
        elapsedMs: 1,
        primitives: [],
      }),
    });
  });
  await page.route('**/api/v1/pm/skills', async (route) => {
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: pmCors });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { ...pmCors, 'content-type': 'application/json' },
      body: '[]',
    });
  });

  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // This suite intentionally runs without the PM prototype service; the
    // startup definitions prefetch fails and logs a browser network error.
    if (/ERR_CONNECTION_REFUSED/.test(message.text())) return;
    errors.push(`[console] ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
  let modelRequests = 0;
  page.on('request', (request) => {
    if (request.url().includes('/api/assistant/models')) modelRequests += 1;
  });
  if (process.env.MCL_DEBUG_ASSISTANT) {
    page.on('request', (request) => {
      if (!request.url().includes('/api/assistant/chat')) return;
      console.log(`[chat body] ${request.postData()}`);
    });
  }
  page.on('requestfailed', (request) => {
    if (request.url().includes('favicon')) return;
    if (request.url().includes('/api/v1/pm/')) return;
    // The deliberate `[mock:error]` turn ends the stream with an error chunk,
    // and assistant-ui cancels the response body at that point. Health probes
    // are also aborted when the panel unmounts (the disable/enable step).
    if (
      (request.url().includes('/api/assistant/') || request.url().endsWith('/health')) &&
      request.failure()?.errorText?.includes('ERR_ABORTED')
    ) {
      return;
    }
    errors.push(`[requestfailed] ${request.url()} :: ${request.failure()?.errorText}`);
  });

  const wait = (ms) => page.waitForTimeout(ms);
  const step = async (name, fn) => {
    const started = Date.now();
    try {
      await fn();
      console.log(`PASS ${name} (${Date.now() - started} ms)`);
    } catch (error) {
      console.log(`FAIL ${name}: ${error.message}`);
      errors.push(`[step:${name}] ${error.message}`);
    }
  };

  const assistantTab = '#dock-tab-right-assistant';
  const settingsTab = '#dock-tab-left-assistant-settings';
  const composer = '[data-assistant="composer-input"]';

  const send = async (text) => {
    await page.fill(composer, text);
    await page.press(composer, 'Enter');
  };

  const waitForReply = async (needle = 'This is a mock assistant reply', timeout = 60_000) => {
    await page.waitForFunction(
      (value) =>
        [...document.querySelectorAll('.assistant-msg-assistant')].some((node) =>
          (node.textContent ?? '').includes(value),
        ),
      needle,
      { timeout },
    );
  };

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      !document.querySelector('#loading') ||
      document.querySelector('#loading').classList.contains('is-hidden'),
    null,
    { timeout: 120000 },
  );
  // Startup is intentionally empty; seed the legacy sample used by this suite.
  await page.evaluate(() => window.mcl_web.createSampleNode());
  await page.waitForFunction(
    () => document.querySelector('#stat-bodies')?.textContent === '1',
    null,
    { timeout: 20000 },
  );
  await wait(300);

  await step('assistant integration is available and the chat chunk is lazy', async () => {
    const state = await page.evaluate(() => ({
      available: window.mcl_web.isAssistantAvailable(),
      panel: window.mcl_web.getAssistantPanel(),
      rightTab: Boolean(document.querySelector('#dock-tab-right-assistant')),
      leftTab: Boolean(document.querySelector('#dock-tab-left-assistant-settings')),
      dockSize: window.mcl_web.getDocks().getSize('right'),
    }));
    if (!state.available) throw new Error('assistant reported unavailable');
    if (!state.rightTab) throw new Error('right assistant tab is missing');
    if (!state.leftTab) throw new Error('left assistant settings tab is missing');
    if (state.panel !== null) throw new Error('assistant panel mounted before its tab was opened');
    const hasChunk = await page.evaluate(() =>
      [...document.querySelectorAll('script[src]')].some((script) =>
        (script.getAttribute('src') ?? '').includes('AssistantPanel'),
      ),
    );
    if (hasChunk) throw new Error('assistant chunk was requested at startup');
    if (modelRequests !== 0) {
      throw new Error(`model catalog was read at startup (${modelRequests} requests)`);
    }
    console.log(`  right dock width before first open: ${state.dockSize}px`);
  });

  await step('opening the tab mounts the runtime and reports the bridge online', async () => {
    await page.click(assistantTab);
    await page.waitForSelector('.assistant-root', { timeout: 30000 });
    await page.waitForSelector('[data-assistant="empty"]', { timeout: 30000 });
    await page.waitForFunction(
      () =>
        document.querySelector('[data-assistant="status"]')?.getAttribute('data-connection') ===
        'online',
      null,
      { timeout: 15000 },
    );
    const info = await page.evaluate(() => ({
      mounted: window.mcl_web.getAssistantPanel()?.mounted === true,
      state: window.mcl_web.getAssistantRuntimeState(),
      suggestions: document.querySelectorAll('[data-assistant="suggestion"]').length,
      width: window.mcl_web.getDocks().getSize('right'),
    }));
    if (!info.mounted) throw new Error('panel handle reports unmounted');
    if (info.state?.connection !== 'online') throw new Error('runtime state is not online');
    if (info.state?.mock !== true) throw new Error('mock mode was not reported');
    if (info.suggestions !== 4) throw new Error(`expected 4 suggestions, got ${info.suggestions}`);
    if (info.width < 380) throw new Error(`right dock did not widen (${info.width}px)`);
    await page.waitForSelector('[data-assistant="model-select"]', { timeout: 20000 });
    await page.waitForFunction(
      () => {
        const state = window.mcl_web.getAssistantRuntimeState();
        return state?.provider === 'mock' && state?.model === 'mock-fast';
      },
      null,
      { timeout: 10000 },
    );
    if (modelRequests < 1) throw new Error('the model catalog was never requested');
    const catalog = await page.evaluate(() => {
      const select = document.querySelector('[data-assistant="model-select"]');
      return {
        values: [...select.options].map((option) => option.value),
        groups: [...select.querySelectorAll('optgroup')].map((group) => group.label),
        value: select.value,
        state: window.mcl_web.getAssistantRuntimeState(),
      };
    });
    if (!catalog.values.includes('mock/mock-fast')) {
      throw new Error(`mock-fast is missing from ${catalog.values.join(',')}`);
    }
    if (!catalog.values.includes('mock/mock-smart')) {
      throw new Error(`mock-smart is missing from ${catalog.values.join(',')}`);
    }
    if (!catalog.groups.includes('Mock agent')) {
      throw new Error(`provider group is missing: ${catalog.groups.join(',')}`);
    }
    // No stored default yet, so the bridge catalog default is in effect.
    if (catalog.value !== 'mock/mock-fast') {
      throw new Error(`unexpected initial model ${catalog.value}`);
    }
    if (catalog.state?.provider !== 'mock' || catalog.state?.model !== 'mock-fast') {
      throw new Error(
        `runtime state route is ${catalog.state?.provider}/${catalog.state?.model}`,
      );
    }
    await page.screenshot({ path: `${OUT}/assistant-01-empty.png` });
  });

  await step('streaming, reasoning, tools and a recursive sub-agent card render', async () => {
    await send('Inspect this project and report the feature tree.');
    await waitForReply();
    await page.waitForFunction(
      () => {
        const state = window.mcl_web.getAssistantRuntimeState();
        return (
          state &&
          !state.isRunning &&
          state.assistantMessageCount === 1 &&
          state.toolCallCount >= 1 &&
          state.agentCount >= 1
        );
      },
      null,
      { timeout: 30000 },
    );
    const dom = await page.evaluate(() => ({
      tools: [...document.querySelectorAll('[data-assistant="tool"]')].map((node) =>
        node.getAttribute('data-tool'),
      ),
      reasoning: document.querySelectorAll('[data-assistant="reasoning"]').length,
      agents: [...document.querySelectorAll('[data-assistant="agent"]')].map((node) =>
        node.getAttribute('data-agent-path'),
      ),
      agentText: document.querySelector('[data-assistant="agent"]')?.textContent ?? '',
      strong: document.querySelectorAll('.assistant-markdown strong').length,
      state: window.mcl_web.getAssistantRuntimeState(),
    }));
    if (!dom.tools.includes('bash')) throw new Error('bash tool card missing');
    if (!dom.tools.includes('read_file')) throw new Error('sub-agent read_file card missing');
    if (dom.reasoning < 2) throw new Error(`expected root + child reasoning, got ${dom.reasoning}`);
    if (dom.agents.length !== 1) throw new Error(`expected one agent card, got ${dom.agents.length}`);
    if (!dom.agentText.includes('The feature tree is valid')) {
      throw new Error('sub-agent text did not render inside its card');
    }
    if (dom.state?.toolCallCount < 1 || dom.state?.agentCount < 1) {
      throw new Error('runtime counters did not count tools/agents');
    }
    console.log(
      `  tools=${dom.tools.join(',')} agents=${dom.agents.join(',')} reasoning=${dom.reasoning}`,
    );
    await page.screenshot({ path: `${OUT}/assistant-02-stream.png` });
  });

  await step('the header model selector switches the route of the next prompt', async () => {
    await page.selectOption('[data-assistant="model-select"]', 'mock/mock-smart');
    await page.waitForFunction(
      () => window.mcl_web.getAssistantSettings().model === 'mock-smart',
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () => {
        const state = window.mcl_web.getAssistantRuntimeState();
        return state?.provider === 'mock' && state?.model === 'mock-smart';
      },
      null,
      { timeout: 10000 },
    );
    await page.waitForSelector(composer, { state: 'visible', timeout: 20000 });
    await send('Which model answers?');
    await waitForReply('Mock model: mock/mock-smart');
    await page.waitForFunction(
      () => !window.mcl_web.getAssistantRuntimeState()?.isRunning,
      null,
      { timeout: 30000 },
    );
    const state = await page.evaluate(() => ({
      settings: window.mcl_web.getAssistantSettings(),
      runtime: window.mcl_web.getAssistantRuntimeState(),
      tab: document.querySelector('[data-assistant="model-select"]')?.value,
    }));
    if (state.tab !== 'mock/mock-smart') throw new Error(`select shows ${state.tab}`);
    if (state.runtime?.model !== 'mock-smart') {
      throw new Error(`runtime model is ${state.runtime?.model}`);
    }
    console.log(`  switched to ${state.settings.provider}/${state.settings.model}`);
    await page.screenshot({ path: `${OUT}/assistant-05-model-switch.png` });
  });

  await step('assistant user questions open a panel and resume the turn', async () => {
    const questionOpen = () =>
      page.evaluate(() =>
        document.querySelector('#assistant-question-modal')?.classList.contains('is-open'),
      );
    await send('[mock:question] ask me');
    await page.waitForFunction(
      () => document.querySelector('#assistant-question-modal')?.classList.contains('is-open'),
      null,
      { timeout: 15000 },
    );
    const question = await page.evaluate(() => ({
      title: document.querySelector('#assistant-question-title')?.textContent,
      text: document.querySelector('.assistant-question-text')?.textContent,
      options: [...document.querySelectorAll('.assistant-question-option-label')].map(
        (node) => node.textContent,
      ),
      requestId: window.mcl_web.getAssistantQuestionDialog().getRequestId(),
    }));
    console.log('  question panel:', question);
    if (!question.requestId || question.options.join() !== '选项 A,选项 B') {
      throw new Error(`unexpected question panel: ${JSON.stringify(question)}`);
    }
    // Submitting without a choice reports a validation error first.
    await page.click('#assistant-question-submit');
    const required = await page.evaluate(() => ({
      open: document.querySelector('#assistant-question-modal')?.classList.contains('is-open'),
      error: document.querySelector('#assistant-question-error')?.textContent ?? '',
    }));
    if (!required.open || !required.error.trim()) {
      throw new Error(`empty answer was not rejected: ${JSON.stringify(required)}`);
    }
    await page.check('.assistant-question-option input[value="选项 B"]');
    await page.click('#assistant-question-submit');
    await page.waitForFunction(
      () => !document.querySelector('#assistant-question-modal')?.classList.contains('is-open'),
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.assistant-msg-assistant')].some((node) =>
          (node.textContent ?? '').includes('"selected":["选项 B"]'),
        ),
      null,
      { timeout: 30000 },
    );

    // Cancelling resolves the waiting turn as cancelled instead of hanging.
    await send('[mock:question] cancel me');
    await page.waitForFunction(
      () => document.querySelector('#assistant-question-modal')?.classList.contains('is-open'),
      null,
      { timeout: 15000 },
    );
    await page.click('#assistant-question-cancel');
    await page.waitForFunction(
      () => !document.querySelector('#assistant-question-modal')?.classList.contains('is-open'),
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.assistant-msg-assistant')].some((node) =>
          (node.textContent ?? '').includes('"cancelled":true'),
        ),
      null,
      { timeout: 30000 },
    );
    // A completed question must not reopen on a later poll.
    await wait(2500);
    if (await questionOpen()) {
      throw new Error('the answered question panel reopened');
    }
    console.log('  question answered and cancelled without blocking the chat');
  });

  await step('the conversation survives a reload through the history adapter', async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () =>
        !document.querySelector('#loading') ||
        document.querySelector('#loading').classList.contains('is-hidden'),
      null,
      { timeout: 120000 },
    );
    await page.waitForSelector('.assistant-root', { timeout: 40000 });
    await waitForReply();
    const restored = await page.evaluate(() => ({
      text: document.querySelector('.assistant-msg-assistant')?.textContent ?? '',
      state: window.mcl_web.getAssistantRuntimeState(),
      activeTab: document
        .querySelector('#dock-tab-right-assistant')
        ?.getAttribute('aria-selected'),
    }));
    if (!restored.text.includes('This is a mock assistant reply')) {
      throw new Error('assistant text was not restored from localStorage');
    }
    if (restored.activeTab !== 'true') {
      throw new Error('the assistant tab did not remain active after reload');
    }
    console.log(`  restored messages: ${restored.state?.messageCount}`);
  });

  await step('new chat rotates the session and clears the previous transcript', async () => {
    const before = await page.evaluate(() => ({
      sessionId: window.mcl_web.getAssistantSettings().sessionId,
      historyKey: `mcl_web_assistant_history:${window.mcl_web.getAssistantSettings().sessionId}`,
      stored: Boolean(
        localStorage.getItem(
          `mcl_web_assistant_history:${window.mcl_web.getAssistantSettings().sessionId}`,
        ),
      ),
    }));
    if (!before.stored) throw new Error('history was not written to localStorage');
    await page.click('[data-assistant="new-chat"]');
    await page.waitForSelector('[data-assistant="empty"]', { timeout: 20000 });
    const after = await page.evaluate(
      (key) => ({
        sessionId: window.mcl_web.getAssistantSettings().sessionId,
        oldHistory: localStorage.getItem(key),
      }),
      before.historyKey,
    );
    if (after.sessionId === before.sessionId) throw new Error('session id did not rotate');
    if (after.oldHistory !== null) throw new Error('previous session history was not removed');
    await page.waitForFunction(
      () => document.querySelector('[data-assistant="model-select"]')?.value === 'mock/mock-fast',
      null,
      { timeout: 10000 },
    );
    const model = await page.evaluate(() => ({
      settings: window.mcl_web.getAssistantSettings(),
      select: document.querySelector('[data-assistant="model-select"]')?.value,
    }));
    // A new conversation starts from the default route, not the last selection.
    if (model.settings.model !== '') {
      throw new Error(`the model selection survived a new chat: ${model.settings.model}`);
    }
    if (model.select !== 'mock/mock-fast') {
      throw new Error(`the new conversation shows ${model.select}`);
    }
    console.log(`  session ${before.sessionId} -> ${after.sessionId}, model reset to default`);
  });

  await step('the left workspace panel lists the startup working directory', async () => {
    const workspaceTab = '#dock-tab-left-workspace';
    if (!(await page.$(workspaceTab))) throw new Error('the workspace tab is missing');
    await page.click(workspaceTab);
    await page.waitForSelector('.workspace-row[data-workspace-path="samples"]', {
      state: 'visible',
      timeout: 20000,
    });
    await page.waitForSelector('.workspace-row[data-workspace-path="readme.md"]', {
      state: 'visible',
      timeout: 20000,
    });
    const root = await page.evaluate(() => ({
      workspace: window.mcl_web.getWorkspacePanel()?.getWorkspace(),
      entries: window.mcl_web.getWorkspacePanel()?.getEntries().map((entry) => entry.name),
      path: document.querySelector('#workspace-panel-path')?.textContent,
    }));
    if (root.workspace?.name !== WORKSPACE) {
      throw new Error(`workspace panel shows ${JSON.stringify(root.workspace)}`);
    }
    if (root.path !== `workspaces/${WORKSPACE}`) {
      throw new Error(`workspace header is ${root.path}`);
    }
    if (!root.entries?.includes('samples') || !root.entries?.includes('readme.md')) {
      throw new Error(`workspace entries are ${root.entries?.join(',')}`);
    }

    await page.click('.workspace-row[data-workspace-path="samples"]');
    await page.waitForSelector('.workspace-row[data-workspace-path="samples/notes.txt"]', {
      state: 'visible',
      timeout: 20000,
    });
    const nested = await page.evaluate(() => ({
      expanded: window.mcl_web.getWorkspacePanel()?.getExpandedPaths(),
      entries: window.mcl_web.getWorkspacePanel()?.getEntries('samples').map((entry) => entry.name),
      size: document
        .querySelector('.workspace-row[data-workspace-path="samples/notes.txt"] .workspace-row-meta')
        ?.textContent,
    }));
    if (!nested.expanded?.includes('samples')) throw new Error('the folder did not expand');
    if (!nested.entries?.includes('notes.txt')) {
      throw new Error(`samples entries are ${nested.entries?.join(',')}`);
    }
    console.log(`  root entries: ${root.entries?.join(', ')}; notes.txt ${nested.size}`);
    await page.screenshot({ path: `${OUT}/assistant-06-workspace.png` });
  });

  await step('chat attachments upload to the workspace and images preview', async () => {
    await page.click(assistantTab);
    await page.waitForSelector('[data-assistant="empty"]', { timeout: 20000 });

    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
      'base64',
    );
    const chooseFile = async (payload) => {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.click('[data-assistant="attach"]'),
      ]);
      await chooser.setFiles(payload);
    };

    // Removing a pending attachment must not upload anything.
    await chooseFile({
      name: 'discard-me.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('discard\n'),
    });
    await page.waitForSelector('[data-assistant="attachments"] .assistant-attachment-chip');
    await page.click('[data-assistant="attachments"] .assistant-attachment-remove');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-assistant="attachments"] .assistant-attachment-chip').length === 0,
      null,
      { timeout: 10000 },
    );

    await chooseFile({
      name: 'preview-shot.png',
      mimeType: 'image/png',
      buffer: png,
    });
    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector(
            '[data-assistant="attachments"] .assistant-attachment-chip img',
          ),
        ),
      null,
      { timeout: 10000 },
    );
    const chip = await page.evaluate(() => {
      const node = document.querySelector('[data-assistant="attachments"] .assistant-attachment-chip');
      const image = node?.querySelector('img');
      return {
        name: node?.querySelector('.assistant-attachment-chip-name')?.textContent ?? '',
        thumb: Boolean(image && image.src.startsWith('blob:')),
      };
    });
    if (chip.name !== 'preview-shot.png' || !chip.thumb) {
      throw new Error(`pending chip: ${JSON.stringify(chip)}`);
    }

    await send('Look at the attached screenshot.');
    await page.waitForFunction(
      () => {
        const image = document.querySelector(
          '.assistant-msg-user [data-assistant="image-preview"] img',
        );
        return Boolean(image && image.complete && image.naturalWidth > 0);
      },
      null,
      { timeout: 30000 },
    );
    await waitForReply('Mock attachments: uploads/preview-shot.png');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-assistant="attachments"] .assistant-attachment-chip').length === 0,
      null,
      { timeout: 10000 },
    );
    const userMessage = await page.evaluate(
      () => document.querySelector('.assistant-msg-user')?.textContent ?? '',
    );
    if (!userMessage.includes('Look at the attached screenshot.')) {
      throw new Error(`the user message text is ${userMessage.slice(0, 120)}`);
    }
    console.log('  uploaded uploads/preview-shot.png and rendered its preview');

    // The workspace panel sees the new upload after a refresh.
    await page.click('#dock-tab-left-workspace');
    await page.click('#btn-refresh-workspace');
    await page.waitForSelector('.workspace-row[data-workspace-path="uploads"]', {
      state: 'visible',
      timeout: 20000,
    });
    await page.click('.workspace-row[data-workspace-path="uploads"]');
    await page.waitForSelector('.workspace-row[data-workspace-path="uploads/preview-shot.png"]', {
      state: 'visible',
      timeout: 20000,
    });

    // Deliberate 400s, so use the API request context: a page fetch would
    // also print a "Failed to load resource" console error.
    const traversalListing = await page.request.get(
      `${BRIDGE_URL}/api/assistant/workspace?path=..%2F..`,
    );
    const traversalBody = await traversalListing.json();
    const traversalFile = await page.request.get(
      `${BRIDGE_URL}/api/assistant/workspace/file?path=${encodeURIComponent('../package.json')}`,
    );
    if (traversalListing.status() !== 400 || traversalBody?.code !== 'invalid-path') {
      throw new Error(
        `traversal listing: ${traversalListing.status()} ${JSON.stringify(traversalBody)}`,
      );
    }
    if (traversalFile.status() !== 400) {
      throw new Error(`traversal file status ${traversalFile.status()}`);
    }
    await page.screenshot({ path: `${OUT}/assistant-07-upload.png` });
  });

  await step('model references generate scripts and multi-view images', async () => {
    await page.evaluate(() => {
      const app = window.mcl_web;
      const node = app.getTreeModel().roots().find((root) => root.type !== 'folder');
      if (!node) throw new Error('no geometry node for the model-reference test');
      app.applyNodeSelection([node.id]);
      app.renderPanels();
    });
    await page.click(assistantTab);
    await page.waitForSelector(composer, { state: 'visible', timeout: 20000 });

    const clearChips = async () => {
      const count = await page.locator('.assistant-attachment-remove').count();
      for (let i = 0; i < count; i += 1) await page.locator('.assistant-attachment-remove').first().click();
      await page.waitForFunction(
        () => document.querySelectorAll('[data-assistant="attachments"] .assistant-attachment-chip').length === 0,
        null,
        { timeout: 10000 },
      );
    };
    const chipNames = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('.assistant-attachment-chip-name')].map(
          (node) => node.textContent ?? '',
        ),
      );
    const waitChips = async (count, timeout = 30000) => {
      await page.waitForFunction(
        (expected) => {
          const chips = [
            ...document.querySelectorAll('[data-assistant="attachments"] .assistant-attachment-chip'),
          ];
          return (
            chips.length === expected &&
            chips.every((chip) => !chip.classList.contains('is-busy'))
          );
        },
        count,
        { timeout },
      );
    };

    await page.click('[data-assistant="model-reference"]');
    await page.waitForFunction(
      () => window.mcl_web.getModelReferenceDialog().isOpen,
      null,
      { timeout: 5000 },
    );
    const dialog = await page.evaluate(() => ({
      mode: window.mcl_web.getModelReferenceDialog().getMode(),
      views: window.mcl_web.getModelReferenceDialog().getViews(),
      summary: document.querySelector('#model-reference-summary')?.textContent ?? '',
      modes: [...document.querySelectorAll('[data-model-ref-mode]')].map(
        (button) => button.dataset.modelRefMode,
      ),
    }));
    console.log('  model reference dialog:', dialog);
    if (dialog.modes.join() !== 'image,drawing,script,step,brep,stl,iges') {
      throw new Error(`model reference modes are ${dialog.modes.join()}`);
    }
    if (dialog.mode !== 'image' || dialog.views.join() !== 'front,left,top,iso') {
      throw new Error('model reference defaults are wrong');
    }
    if (!dialog.summary.includes('1') || !dialog.summary.trim()) {
      throw new Error('model reference summary is empty');
    }
    await wait(300);
    await page.screenshot({ path: `${OUT}/assistant-08-model-reference.png` });

    await page.click('[data-model-ref-mode="script"]');
    await page.click('#model-reference-confirm');
    await waitChips(1);
    let names = await chipNames();
    console.log('  script reference:', names);
    if (!names[0]?.endsWith('.js')) throw new Error(`script reference is ${names[0]}`);
    await clearChips();

    await page.click('[data-assistant="model-reference"]');
    await page.click('[data-model-ref-mode="image"]');
    await page.uncheck('[data-model-ref-view="left"]');
    await page.uncheck('[data-model-ref-view="top"]');
    await page.click('#model-reference-confirm');
    await waitChips(2);
    names = await chipNames();
    console.log('  image references:', names);
    if (!names.some((name) => name.endsWith('-front.png'))) {
      throw new Error('front reference image is missing');
    }
    if (!names.some((name) => name.endsWith('-iso.png'))) {
      throw new Error('isometric reference image is missing');
    }
    const imageChips = await page
      .locator('[data-assistant="attachments"] .assistant-attachment-chip img')
      .count();
    if (imageChips !== 2) {
      throw new Error(`reference images did not render as image attachments: ${imageChips}`);
    }
    await clearChips();

    // Engineering drawing reference: one PNG/DXF/SVG with the drawing settings.
    await page.click('[data-assistant="model-reference"]');
    await page.click('[data-model-ref-mode="drawing"]');
    await page.waitForFunction(
      () => !document.querySelector('#model-reference-drawing')?.hidden,
      null,
      { timeout: 5000 },
    );
    const drawingDefaults = await page.evaluate(() => ({
      settings: window.mcl_web.getModelReferenceDialog().getDrawingSettings(),
      viewsHidden: document.querySelector('#model-reference-views')?.hidden ?? false,
      previewPresent: Boolean(document.querySelector('#model-reference-drawing input[id*="preview"]')),
    }));
    console.log('  drawing reference defaults:', drawingDefaults);
    if (
      drawingDefaults.settings.views.join() !== 'front,top,left' ||
      drawingDefaults.settings.projection !== 'first-angle' ||
      drawingDefaults.settings.hidden !== true ||
      drawingDefaults.settings.tangentEdges !== false ||
      drawingDefaults.settings.gap !== null ||
      drawingDefaults.settings.format !== 'png'
    ) {
      throw new Error(`drawing reference defaults are wrong: ${JSON.stringify(drawingDefaults.settings)}`);
    }
    if (!drawingDefaults.viewsHidden) {
      throw new Error('image view options stayed visible in drawing mode');
    }
    if (drawingDefaults.previewPresent) {
      throw new Error('the drawing reference panel must not have a preview control');
    }
    await page.selectOption('#model-reference-drawing-format', 'png');
    await page.click('#model-reference-confirm');
    await waitChips(1, 120000);
    names = await chipNames();
    console.log('  drawing PNG reference:', names);
    if (!names[0]?.endsWith('-drawing.png')) {
      throw new Error(`PNG drawing reference is ${names[0]}`);
    }
    const drawingPreviewChips = await page
      .locator('[data-assistant="attachments"] .assistant-attachment-chip img')
      .count();
    if (drawingPreviewChips !== 1) {
      throw new Error(`PNG drawing did not render as an image attachment: ${drawingPreviewChips}`);
    }
    await clearChips();

    for (const format of ['dxf', 'svg']) {
      await page.click('[data-assistant="model-reference"]');
      await page.click('[data-model-ref-mode="drawing"]');
      await page.uncheck('[data-model-ref-drawing-view="left"]');
      await page.selectOption('#model-reference-drawing-format', format);
      await page.selectOption('#model-reference-drawing-projection', 'third-angle');
      await page.check('#model-reference-drawing-tangent');
      const selected = await page.evaluate(
        () => window.mcl_web.getModelReferenceDialog().getDrawingSettings(),
      );
      if (
        selected.format !== format ||
        selected.views.join() !== 'front,top' ||
        selected.projection !== 'third-angle' ||
        selected.tangentEdges !== true ||
        selected.hidden !== true
      ) {
        throw new Error(`drawing settings were not read: ${JSON.stringify(selected)}`);
      }
      await page.click('#model-reference-confirm');
      await waitChips(1, 120000);
      names = await chipNames();
      console.log(`  drawing ${format.toUpperCase()} reference:`, names);
      if (!names[0]?.endsWith(`-drawing.${format}`)) {
        throw new Error(`${format.toUpperCase()} drawing reference is ${names[0]}`);
      }
      await clearChips();
    }

    await page.click('[data-assistant="model-reference"]');
    await page.click('[data-model-ref-mode="step"]');
    await page.click('#model-reference-confirm');
    await waitChips(1);
    names = await chipNames();
    console.log('  STEP reference:', names);
    if (!names[0]?.endsWith('.step')) throw new Error(`STEP reference is ${names[0]}`);
    const previousReplies = await page.locator('.assistant-msg-assistant').count();
    await send('Use this model reference.');
    await page.waitForFunction(
      (count) => {
        const messages = [...document.querySelectorAll('.assistant-msg-assistant')];
        if (messages.length <= count) return false;
        const text = messages.at(-1)?.textContent ?? '';
        return text.includes('Mock attachments: uploads/') && text.includes('.step');
      },
      previousReplies,
      { timeout: 60000 },
    );
    const reply = await page.evaluate(
      () => [...document.querySelectorAll('.assistant-msg-assistant')].at(-1)?.textContent ?? '',
    );
    if (!reply.includes('.step')) throw new Error('the bridge did not receive the STEP reference');
    await clearChips();
    // Let the mock turn finish so the next step can send immediately.
    await page.waitForFunction(
      () => window.mcl_web.getAssistantRuntimeState()?.isRunning !== true,
      null,
      { timeout: 30000 },
    );
  });

  await step('assistant previews workspace images and downloads generated files', async () => {
    await page.click(assistantTab);
    await page.waitForSelector(composer, { state: 'visible', timeout: 20000 });
    await send('[mock:image] show the generated files');
    await waitForReply('Generated preview', 60000);
    await page.waitForFunction(
      () => {
        const images = [
          ...document.querySelectorAll(
            '.assistant-markdown [data-assistant="image-preview"] img',
          ),
        ];
        const image = images.at(-1);
        return Boolean(image) && image.src.startsWith('blob:') && image.naturalWidth > 0;
      },
      null,
      { timeout: 30000 },
    );
    const imageState = await page.evaluate(() => {
      const images = [
        ...document.querySelectorAll(
          '.assistant-markdown [data-assistant="image-preview"] img',
        ),
      ];
      const image = images.at(-1);
      return {
        scheme: image?.src.slice(0, 5) ?? '',
        width: image?.naturalWidth ?? 0,
        alt: image?.alt ?? '',
      };
    });
    if (imageState.scheme !== 'blob:' || imageState.width <= 0) {
      throw new Error(`the generated image did not preview: ${JSON.stringify(imageState)}`);
    }
    const fileButton = page.locator(
      '.assistant-markdown [data-assistant="artifact-file"][data-path="artifacts/model.step"]',
    );
    await fileButton.waitFor({ state: 'visible', timeout: 20000 });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 20000 }),
      fileButton.click(),
    ]);
    if (download.suggestedFilename() !== 'model.step') {
      throw new Error(`unexpected download name: ${download.suggestedFilename()}`);
    }
    console.log('  rendered artifacts/preview.png and downloaded artifacts/model.step');
    await page.screenshot({ path: `${OUT}/assistant-10-artifacts.png` });
  });

  await step('workspace JSON files load as PM nodes behind a features check', async () => {
    await page.click('#dock-tab-left-workspace');
    await page.click('#btn-refresh-workspace');
    await page.waitForSelector('.workspace-row[data-workspace-path="artifacts"]', {
      state: 'visible',
      timeout: 20000,
    });
    await page.click('.workspace-row[data-workspace-path="artifacts"]');
    await page.waitForSelector('[data-workspace-load-pm="artifacts/ready.json"]', {
      state: 'visible',
      timeout: 20000,
    });
    await page.waitForSelector('[data-workspace-load-pm="artifacts/notes.json"]', {
      state: 'visible',
      timeout: 20000,
    });

    const before = await page.evaluate(() => window.mcl_web.getTreeModel().size);
    await page.click('[data-workspace-load-pm="artifacts/notes.json"]');
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.toast.is-error')].some((node) =>
          /features/i.test(node.textContent ?? ''),
        ),
      null,
      { timeout: 10000 },
    );
    const rejected = await page.evaluate(() => window.mcl_web.getTreeModel().size);
    if (rejected !== before) {
      throw new Error('a JSON file without features still created a node');
    }

    await page.click('[data-workspace-load-pm="artifacts/ready.json"]');
    await page.waitForFunction(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .some((node) => node.type === 'pm' && node.name === 'ready'),
      null,
      { timeout: 20000 },
    );
    const loaded = await page.evaluate(() => {
      const node = window.mcl_web
        .getTreeModel()
        .roots()
        .find((item) => item.type === 'pm' && item.name === 'ready');
      return {
        script: node?.script ?? '',
        size: window.mcl_web.getTreeModel().size,
      };
    });
    if (loaded.size !== before + 1) {
      throw new Error(`node count is ${loaded.size}, expected ${before + 1}`);
    }
    if (!loaded.script.includes('"features"')) {
      throw new Error(`the PM node script is ${loaded.script.slice(0, 120)}`);
    }
    console.log('  rejected a plain JSON file and loaded artifacts/ready.json as a PM node');
    await page.screenshot({ path: `${OUT}/assistant-08-artifact-load.png` });
  });

  await step('periodic scanning updates the workspace and auto-loads PM artifacts', async () => {
    await page.click(settingsTab);
    await page.waitForSelector('#assistant-scan-enabled', { state: 'attached' });
    const defaults = await page.evaluate(() => window.mcl_web.getWorkspacePanel()?.getScanStatus());
    if (defaults?.directory !== 'artifacts' || defaults?.autoLoadPm !== true || defaults?.enabled !== false) {
      throw new Error(`scan defaults are ${JSON.stringify(defaults)}`);
    }

    await page.fill('#assistant-scan-interval', '5');
    await page.click('#btn-save-assistant-scan');
    await page.check('#assistant-scan-enabled');
    await page.waitForFunction(
      () => Boolean(window.mcl_web.getWorkspacePanel()?.getScanStatus().lastScanAt),
      null,
      { timeout: 15000 },
    );
    const status = await page.evaluate(() => window.mcl_web.getWorkspacePanel()?.getScanStatus());
    if (status?.directory !== 'artifacts' || status?.intervalSeconds !== 5 || !status?.enabled) {
      throw new Error(`scan status is ${JSON.stringify(status)}`);
    }

    // The scan only reads `artifacts/`: a PM file at the workspace root is
    // ignored, while a new artifact is picked up by the next interval.
    await writeFile(
      `${WORKSPACE_DIR}/artifacts/tick.json`,
      `${JSON.stringify({ name: 'Tick', features: [] }, null, 2)}\n`,
    );
    await writeFile(
      `${WORKSPACE_DIR}/stray.json`,
      `${JSON.stringify({ name: 'Stray', features: [] }, null, 2)}\n`,
    );
    await page.waitForFunction(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .some((node) => node.type === 'pm' && node.name === 'tick'),
      null,
      { timeout: 20000 },
    );
    const observed = await page.evaluate(() => {
      const roots = window.mcl_web.getTreeModel().roots();
      return {
        tick: roots.filter((node) => node.name === 'tick').length,
        stray: roots.filter((node) => node.name === 'stray').length,
        entries:
          window.mcl_web
            .getWorkspacePanel()
            ?.getEntries('artifacts')
            .map((entry) => entry.name) ?? [],
        ready: roots.filter((node) => node.name === 'ready').length,
      };
    });
    if (observed.tick !== 1 || observed.stray !== 0 || observed.ready !== 1) {
      throw new Error(`scan result is ${JSON.stringify(observed)}`);
    }
    if (!observed.entries.includes('tick.json')) {
      throw new Error(`the workspace listing is ${observed.entries.join(',')}`);
    }

    // Wait for another interval: the remembered file must not create a
    // second node.
    await wait(6500);
    const repeated = await page.evaluate(
      () =>
        window.mcl_web
          .getTreeModel()
          .roots()
          .filter((node) => node.name === 'tick').length,
    );
    if (repeated !== 1) throw new Error(`tick was loaded ${repeated} times`);
    console.log('  auto-loaded artifacts/tick.json once; stray.json outside the scan directory was ignored');

    await page.click(settingsTab);
    await page.uncheck('#assistant-scan-enabled');
    const disabled = await page.evaluate(() => window.mcl_web.getWorkspacePanel()?.getScanStatus());
    if (disabled?.enabled !== false) throw new Error('scanning did not stop');
    await page.screenshot({ path: `${OUT}/assistant-09-scan.png` });
  });

  await step('the left settings page edits URL, instructions and reasoning', async () => {
    await page.click(settingsTab);
    await page.waitForSelector('#assistant-service-url', { state: 'visible' });
    const initial = await page.inputValue('#assistant-service-url');
    if (initial !== BRIDGE_URL) {
      throw new Error(`settings URL is ${initial}, expected ${BRIDGE_URL}`);
    }

    await page.click('#btn-test-assistant');
    await page.waitForFunction(
      () => document.querySelector('#assistant-test-status')?.dataset.state === 'online',
      null,
      { timeout: 15000 },
    );

    await page.fill('#assistant-service-url', 'ftp://example.com');
    await page.click('#btn-save-assistant-url');
    await page.waitForSelector('.toast.is-error', { timeout: 5000 });
    const rejected = await page.evaluate(() => ({
      url: window.mcl_web.getAssistantSettings().serviceUrl,
    }));
    if (rejected.url !== BRIDGE_URL) throw new Error('an invalid URL changed the saved setting');

    await page.fill('#assistant-service-url', BRIDGE_URL);
    await page.click('#btn-save-assistant-url');
    await page.waitForFunction(
      () => document.querySelector('#assistant-service-url')?.value === 'http://127.0.0.1:8032',
      null,
      { timeout: 5000 },
    );
    // Saving the URL resets the connection badge to idle; probe it again.
    await page.click('#btn-test-assistant');
    await page.waitForFunction(
      () => document.querySelector('#assistant-test-status')?.dataset.state === 'online',
      null,
      { timeout: 15000 },
    );

    await page.fill('#assistant-instructions', 'Always answer with a short checklist.');
    await page.click('#btn-save-assistant-instructions');
    await page.waitForFunction(
      () =>
        window.mcl_web.getAssistantSettings().instructions ===
        'Always answer with a short checklist.',
      null,
      { timeout: 5000 },
    );

    await page.uncheck('#assistant-show-reasoning');
    if ((await page.evaluate(() => window.mcl_web.getAssistantSettings().showReasoning)) !== false) {
      throw new Error('reasoning switch was not persisted off');
    }
    await page.check('#assistant-show-reasoning');

    // The default-model selector is filled from the bridge catalog (mock mode
    // here, DSH's composed profile in a real deployment).
    await page.waitForSelector('#assistant-default-model', { state: 'visible' });
    await page.waitForFunction(
      () => (document.querySelector('#assistant-default-model')?.options.length ?? 0) > 1,
      null,
      { timeout: 20000 },
    );
    const modelOptions = await page.evaluate(() => {
      const select = document.querySelector('#assistant-default-model');
      return {
        values: [...select.options].map((option) => option.value),
        hint: document.querySelector('#assistant-models-hint')?.textContent ?? '',
        catalog: window.mcl_web.getAssistantSettingsPanel()?.getCatalog(),
      };
    });
    if (!modelOptions.values.includes('mock/mock-fast')) {
      throw new Error(`default-model options: ${modelOptions.values.join(',')}`);
    }
    if (modelOptions.catalog?.source !== 'mock') {
      throw new Error(`catalog source is ${modelOptions.catalog?.source}`);
    }
    await page.selectOption('#assistant-default-model', 'mock/mock-fast');
    await page.waitForFunction(
      () =>
        window.mcl_web.getAssistantSettings().defaultProvider === 'mock' &&
        window.mcl_web.getAssistantSettings().defaultModel === 'mock-fast',
      null,
      { timeout: 5000 },
    );
    if (!/模拟|Mock/.test(modelOptions.hint)) {
      throw new Error(`model hint did not name the source: ${modelOptions.hint}`);
    }

    const beforeDefault = await page.evaluate(
      () => window.mcl_web.getAssistantSettings().sessionId,
    );
    await page.click('#btn-new-assistant-session');
    await page.waitForFunction(
      (previous) => window.mcl_web.getAssistantSettings().sessionId !== previous,
      beforeDefault,
      { timeout: 10000 },
    );
    const afterDefault = await page.evaluate(() => ({
      settings: window.mcl_web.getAssistantSettings(),
    }));
    if (afterDefault.settings.model !== '') {
      throw new Error('a new conversation kept the previous model selection');
    }
    if (afterDefault.settings.defaultModel !== 'mock-fast') {
      throw new Error('the configured default model was not kept');
    }

    const current = await page.evaluate(() => ({
      settings: window.mcl_web.getAssistantSettings(),
      online: document.querySelector('#assistant-test-status')?.dataset.state,
    }));
    if (current.settings.showReasoning !== true) throw new Error('reasoning switch was not restored');
    if (current.online !== 'online') throw new Error('test connection did not report online');
    await page.screenshot({ path: `${OUT}/assistant-03-settings.png` });
  });

  await step('instructions are sent with the next prompt', async () => {
    await page.click('#dock-tab-right-assistant');
    await page.waitForSelector('[data-assistant="empty"]', { timeout: 20000 });
    const selected = await page.evaluate(
      () => document.querySelector('[data-assistant="model-select"]')?.value,
    );
    if (selected !== 'mock/mock-fast') {
      throw new Error(`the new conversation did not use the default model: ${selected}`);
    }
    await send('Recheck the workspace.');
    await waitForReply();
    await waitForReply('Mock model: mock/mock-fast');
    // The echo of the prompt is the tail of the reply, which can render a
    // moment after the leading phrase `waitForReply` keys on.
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.assistant-msg-assistant')].some((node) =>
          (node.textContent ?? '').includes('Always answer with a short checklist.'),
        ),
      null,
      { timeout: 15000 },
    );
    await page.screenshot({ path: `${OUT}/assistant-04-instructions.png` });
  });

  await step('a bridge turn error is surfaced in the thread', async () => {
    await page.click('[data-assistant="new-chat"]');
    await page.waitForSelector('[data-assistant="empty"]', { timeout: 20000 });
    await send('[mock:error]');
    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector('.assistant-inline-error') ||
            document.querySelector('[data-assistant="stream-error"]'),
        ),
      null,
      { timeout: 30000 },
    );
    const message = await page.evaluate(
      () =>
        document.querySelector('.assistant-inline-error')?.textContent ??
        document.querySelector('[data-assistant="stream-error"]')?.textContent ??
        '',
    );
    if (!/Mock failure requested/.test(message)) {
      throw new Error(`unexpected error text: ${message.slice(0, 200)}`);
    }
    console.log(`  surfaced: ${message.trim().slice(0, 120)}`);
  });

  await step('disabling removes the chat tab; enabling restores it', async () => {
    await page.click(settingsTab);
    await page.uncheck('#assistant-enabled');
    await page.waitForFunction(
      () => !document.querySelector('#dock-tab-right-assistant'),
      null,
      { timeout: 10000 },
    );
    const removed = await page.evaluate(() => ({
      panel: window.mcl_web.getAssistantPanel(),
      tab: Boolean(document.querySelector('#dock-tab-right-assistant')),
    }));
    if (removed.tab) throw new Error('the chat tab is still present after disabling');
    if (removed.panel !== null) throw new Error('the assistant panel was not unmounted');

    await page.check('#assistant-enabled');
    await page.waitForFunction(
      () => Boolean(document.querySelector('#dock-tab-right-assistant')),
      null,
      { timeout: 10000 },
    );
    await page.click('#dock-tab-right-assistant');
    await page.waitForSelector(composer, { state: 'visible', timeout: 30000 });
  });

  await step('a build with VITE_ASSISTANT_DISABLED=1 registers no assistant UI', async () => {
    process.env.VITE_ASSISTANT_DISABLED = '1';
    disabledViteServer = await createServer({
      server: { port: DISABLED_VITE_PORT, strictPort: true },
      logLevel: 'error',
    });
    await disabledViteServer.listen();
    const disabledPage = await browser.newPage({
      viewport: { width: 1200, height: 800 },
      deviceScaleFactor: 1,
    });
    await disabledPage.route('**/*.wasm', (route) => route.abort());
    await disabledPage.goto(`http://localhost:${DISABLED_VITE_PORT}/`, {
      waitUntil: 'domcontentloaded',
    });
    await disabledPage.waitForFunction(() => Boolean(window.mcl_web), null, {
      timeout: 60000,
    });
    const state = await disabledPage.evaluate(() => ({
      available: window.mcl_web.isAssistantAvailable(),
      rightTab: Boolean(document.querySelector('#dock-tab-right-assistant')),
      leftTab: Boolean(document.querySelector('#dock-tab-left-assistant-settings')),
      settingsPanel: window.mcl_web.getAssistantSettingsPanel(),
    }));
    await disabledPage.close();
    if (state.available) throw new Error('disabled build still reports the assistant available');
    if (state.rightTab || state.leftTab) throw new Error('disabled build registered assistant tabs');
    if (state.settingsPanel !== null) throw new Error('disabled build built the settings page');
  });
} finally {
  if (browser) await browser.close();
  if (viteServer) await viteServer.close();
  if (disabledViteServer) await disabledViteServer.close();
  bridge.kill();
  await new Promise((resolve) => setTimeout(resolve, 400));
  // The fixture is test data, not a user workspace.
  await rm(WORKSPACE_DIR, { recursive: true, force: true });
}

console.log('\n=== CONSOLE / PAGE ERRORS ===');
if (errors.length === 0) console.log('none');
else for (const error of errors) console.log(error);
if (errors.length) exitCode = 1;
process.exit(exitCode);