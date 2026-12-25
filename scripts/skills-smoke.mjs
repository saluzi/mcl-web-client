/**
 * PM service skill deployment smoke test.
 *
 * Starts the prototype PM service with a small skill directory, the
 * assistant bridge and Vite. Verifies:
 *
 * - `/api/v1/pm/skills` publishes a base64 ZIP with name/version/compression;
 * - startup deploys it to the DSH target `<workspace>/.dsh/skills/<name>`;
 * - the Claude target writes `<workspace>/.claude/skills/<name>`, adapts
 *   SKILL.md frontmatter metadata and accepts an explicit target directory;
 * - switching the assistant backend in AI settings redeploys into the new
 *   backend's skills directory;
 * - the same version is skipped and local edits survive;
 * - a changed version replaces the whole skill directory;
 * - tar.gz archives deploy through the bridge directly;
 * - path traversal and version mismatches fail without touching an existing
 *   installation.
 */
import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { gzipSync, strToU8, unzipSync, zipSync } from 'fflate';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PM_PORT = 8046;
const BRIDGE_PORT = 8038;
const VITE_PORT = 5210;
const PM_URL = `http://127.0.0.1:${PM_PORT}`;
const BRIDGE_URL = `http://127.0.0.1:${BRIDGE_PORT}`;
const WORKSPACE = 'skills-smoke';
const WORKSPACE_DIR = join(root, 'workspaces', WORKSPACE);
const SOURCE_DIR = join(root, '.tmp', 'skills-smoke-source');
const SKILL_DIR = join(SOURCE_DIR, 'pm-helper');
const SKILLS_DIR = join(WORKSPACE_DIR, '.dsh', 'skills');
const CLAUDE_SKILLS_DIR = join(WORKSPACE_DIR, '.claude', 'skills');

const children = [];
const errors = [];
let browser = null;
let server = null;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(url, timeoutMs = 40000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Still starting.
    }
    await wait(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      return await readFile(path, 'utf8');
    } catch {
      await wait(150);
    }
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function writeString(buffer, value, offset, length) {
  const bytes = Buffer.from(value, 'utf8');
  bytes.copy(buffer, offset, 0, Math.min(bytes.length, length));
}

function octal(value, length) {
  return `${Math.max(0, value).toString(8).padStart(length - 1, '0')}\0`;
}

function tarHeader(name, size) {
  const header = Buffer.alloc(512);
  writeString(header, name, 0, 100);
  writeString(header, '0000644\0', 100, 8);
  writeString(header, '0000000\0', 108, 8);
  writeString(header, '0000000\0', 116, 8);
  writeString(header, octal(size, 12), 124, 12);
  writeString(header, octal(Math.floor(Date.now() / 1000), 12), 136, 12);
  header.fill(0x20, 148, 156);
  writeString(header, '0', 156, 1);
  writeString(header, 'ustar\0', 257, 6);
  writeString(header, '00', 263, 2);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  writeString(header, `${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return header;
}

/** Build a gzip-compressed USTAR archive; paths are already skill-relative. */
function tarGz(files) {
  const chunks = [];
  for (const [name, value] of Object.entries(files)) {
    const data = Buffer.isBuffer(value) ? value : Buffer.from(value);
    chunks.push(tarHeader(name, data.length), data);
    const padding = (512 - (data.length % 512)) % 512;
    if (padding) chunks.push(Buffer.alloc(padding));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.from(gzipSync(Buffer.concat(chunks)));
}

function zipFile(files) {
  const encoded = {};
  for (const [name, value] of Object.entries(files)) {
    encoded[name] = typeof value === 'string' ? strToU8(value) : value;
  }
  return Buffer.from(zipSync(encoded, { level: 6 }));
}

async function deployDirect(skills, options = {}) {
  const params = [];
  if (options.backend !== undefined) {
    params.push(`backend=${encodeURIComponent(options.backend)}`);
  }
  if (options.directory !== undefined) {
    params.push(`directory=${encodeURIComponent(options.directory)}`);
  }
  if (options.bodyBackend !== undefined) {
    // body backend is exercised separately from the query parameter
  }
  const query = params.length ? `&${params.join('&')}` : '';
  const response = await fetch(
    `${BRIDGE_URL}/api/assistant/skills/deploy?workspace=${query}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        skills,
        ...(options.bodyBackend !== undefined ? { backend: options.bodyBackend } : {}),
      }),
    },
  );
  const body = await response.json();
  if (!response.ok || body.ok !== true) {
    throw new Error(`direct deployment failed: ${response.status} ${JSON.stringify(body)}`);
  }
  return body;
}

async function cleanup() {
  await browser?.close().catch(() => {});
  await server?.close().catch(() => {});
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  await rm(WORKSPACE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  await rm(SOURCE_DIR, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

try {
  await rm(WORKSPACE_DIR, { recursive: true, force: true });
  await rm(SOURCE_DIR, { recursive: true, force: true });
  await mkdir(join(SKILL_DIR, 'scripts'), { recursive: true });
  await writeFile(join(SKILL_DIR, 'version'), '1.0\n');
  await writeFile(join(SKILL_DIR, 'SKILL.md'), '# PM helper 1.0\n');
  await writeFile(join(SKILL_DIR, 'scripts', 'run.js'), 'console.log("pm-helper 1.0");\n');
  await writeFile(join(SKILL_DIR, 'obsolete.txt'), 'removed in 1.1\n');

  const pm = spawn(
    'python',
    ['server/pm_server.py', '--host', '127.0.0.1', '--port', String(PM_PORT)],
    {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        MCL_PM_SKILLS_DIR: SOURCE_DIR,
        MCL_PM_SKILLS_COMPRESSION: 'zip',
      },
    },
  );
  children.push(pm);
  pm.stdout.on('data', () => {});
  pm.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (/error|traceback/i.test(text)) console.log(`[pm] ${text.trim()}`);
  });
  await waitFor(`${PM_URL}/health`);

  const bridge = spawn(
    process.execPath,
    [
      'server/assistant_bridge.mjs',
      '--port',
      String(BRIDGE_PORT),
      '--workspace',
      WORKSPACE,
    ],
    { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  children.push(bridge);
  bridge.stdout.on('data', () => {});
  bridge.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    if (/error|warn/i.test(text)) console.log(`[bridge] ${text.trim()}`);
  });
  await waitFor(`${BRIDGE_URL}/health`);

  process.env.VITE_PM_API_URL = PM_URL;
  process.env.VITE_ASSISTANT_URL = BRIDGE_URL;
  server = await createServer({
    server: { host: '127.0.0.1', port: VITE_PORT, strictPort: true },
    logLevel: 'error',
  });
  await server.listen();

  browser = await chromium.launch({
    executablePath: EDGE,
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`[console] ${message.text()}`);
  });
  page.on('pageerror', (error) => errors.push(`[pageerror] ${error.message}`));
  page.on('requestfailed', (request) => {
    if (request.url().includes('favicon')) return;
    errors.push(`[requestfailed] ${request.url()} :: ${request.failure()?.errorText}`);
  });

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

  await page.goto(`http://127.0.0.1:${VITE_PORT}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      !document.querySelector('#loading') ||
      document.querySelector('#loading').classList.contains('is-hidden'),
    null,
    { timeout: 120000 },
  );

  await step('the PM service publishes a base64 ZIP skill', async () => {
    const response = await fetch(`${PM_URL}/api/v1/pm/skills`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (!response.ok) throw new Error(`skills endpoint answered ${response.status}`);
    const list = await response.json();
    if (!Array.isArray(list) || list.length !== 1) {
      throw new Error(`expected one skill, got ${JSON.stringify(list)}`);
    }
    const skill = list[0];
    if (
      skill.name !== 'pm-helper' ||
      skill.version !== '1.0' ||
      skill.compression !== 'zip'
    ) {
      throw new Error(`unexpected skill envelope: ${JSON.stringify({ ...skill, content: '…' })}`);
    }
    const archive = unzipSync(new Uint8Array(Buffer.from(skill.content, 'base64')));
    if (!archive['pm-helper/version'] || !archive['pm-helper/SKILL.md']) {
      throw new Error('the archive does not contain the skill directory and version file');
    }
  });

  await step('startup deploys the skill under the DSH workspace', async () => {
    const version = await waitForFile(join(SKILLS_DIR, 'pm-helper', 'version'));
    if (version.trim() !== '1.0') throw new Error(`deployed version is ${version.trim()}`);
    const markdown = await readFile(join(SKILLS_DIR, 'pm-helper', 'SKILL.md'), 'utf8');
    if (!markdown.includes('PM helper 1.0')) throw new Error('SKILL.md was not extracted');
    const script = await readFile(
      join(SKILLS_DIR, 'pm-helper', 'scripts', 'run.js'),
      'utf8',
    );
    if (!script.includes('pm-helper 1.0')) throw new Error('nested files were not extracted');
    await page.waitForFunction(
      () => window.mcl_web.getPmSkillDeployment().finishedAt !== null,
      null,
      { timeout: 30000 },
    );
    const state = await page.evaluate(() => window.mcl_web.getPmSkillDeployment());
    if (state.counts?.installed !== 1 || state.skills !== 1) {
      throw new Error(`unexpected deployment state: ${JSON.stringify(state)}`);
    }
  });

  await step('the same version is skipped and local edits are preserved', async () => {
    await writeFile(join(SKILLS_DIR, 'pm-helper', 'SKILL.md'), '# local edit\n');
    await page.evaluate(() => window.mcl_web.deployPmSkillsNow('same-version'));
    const state = await page.evaluate(() => window.mcl_web.getPmSkillDeployment());
    if (state.counts?.unchanged !== 1 || state.counts?.updated !== 0) {
      throw new Error(`same version was not skipped: ${JSON.stringify(state.counts)}`);
    }
    const content = await readFile(join(SKILLS_DIR, 'pm-helper', 'SKILL.md'), 'utf8');
    if (content !== '# local edit\n') throw new Error('an unchanged skill was overwritten');
  });

  await step('a new version replaces the complete skill directory', async () => {
    await writeFile(join(SKILL_DIR, 'version'), '1.1\n');
    await writeFile(join(SKILL_DIR, 'SKILL.md'), '# PM helper 1.1\n');
    await writeFile(join(SKILL_DIR, 'scripts', 'run.js'), 'console.log("pm-helper 1.1");\n');
    await writeFile(join(SKILL_DIR, 'added.txt'), 'new in 1.1\n');
    await rm(join(SKILL_DIR, 'obsolete.txt'), { force: true });
    await page.evaluate(() => window.mcl_web.deployPmSkillsNow('new-version'));
    const state = await page.evaluate(() => window.mcl_web.getPmSkillDeployment());
    if (state.counts?.updated !== 1 || state.counts?.unchanged !== 0) {
      throw new Error(`version replacement was not reported: ${JSON.stringify(state.counts)}`);
    }
    const version = (await readFile(join(SKILLS_DIR, 'pm-helper', 'version'), 'utf8')).trim();
    if (version !== '1.1') throw new Error(`deployed version is ${version}`);
    const markdown = await readFile(join(SKILLS_DIR, 'pm-helper', 'SKILL.md'), 'utf8');
    if (!markdown.includes('PM helper 1.1')) throw new Error('SKILL.md was not replaced');
    if (!(await exists(join(SKILLS_DIR, 'pm-helper', 'added.txt')))) {
      throw new Error('the new file is missing');
    }
    if (await exists(join(SKILLS_DIR, 'pm-helper', 'obsolete.txt'))) {
      throw new Error('the removed file survived the replacement');
    }
  });

  await step('an empty skill catalogue deploys nothing', async () => {
    // A skill without a version file is skipped by the PM service, so the
    // endpoint returns an empty list even though the directory still exists.
    const sourceVersion = join(SKILL_DIR, 'version');
    const backup = join(SKILL_DIR, 'version.hidden');
    await rename(sourceVersion, backup);
    try {
      await page.evaluate(() => window.mcl_web.deployPmSkillsNow('empty'));
      const state = await page.evaluate(() => window.mcl_web.getPmSkillDeployment());
      if (state.skills !== 0 || state.counts !== null) {
        throw new Error(`empty catalogue was not a no-op: ${JSON.stringify(state)}`);
      }
      if (!(await exists(join(SKILLS_DIR, 'pm-helper', 'version')))) {
        throw new Error('an empty catalogue removed the installed skill');
      }
    } finally {
      await rename(backup, sourceVersion);
    }
  });

  await step('tar.gz archives deploy through the bridge', async () => {
    const archive = tarGz({
      'tar-helper/version': '2.0\n',
      'tar-helper/SKILL.md': '# tar helper\n',
      'tar-helper/nested/data.txt': 'nested\n',
    });
    const result = await deployDirect([
      {
        name: 'tar-helper',
        version: '2.0',
        compression: 'tar.gz',
        content: archive.toString('base64'),
      },
    ]);
    if (result.counts.installed !== 1) {
      throw new Error(`unexpected tar deployment counts: ${JSON.stringify(result.counts)}`);
    }
    const version = (await readFile(join(SKILLS_DIR, 'tar-helper', 'version'), 'utf8')).trim();
    if (version !== '2.0') throw new Error(`tar version is ${version}`);
    const data = await readFile(join(SKILLS_DIR, 'tar-helper', 'nested', 'data.txt'), 'utf8');
    if (data !== 'nested\n') throw new Error('tar nested file is wrong');
  });

  await step('ZIP directory entries are accepted', async () => {
    const archive = zipFile({
      'dir-helper/': new Uint8Array(0),
      'dir-helper/version': '1.0\n',
      'dir-helper/nested/': new Uint8Array(0),
      'dir-helper/nested/file.txt': 'nested\n',
    });
    const result = await deployDirect([
      {
        name: 'dir-helper',
        version: '1.0',
        compression: 'zip',
        content: archive.toString('base64'),
      },
    ]);
    if (result.counts.installed !== 1) {
      throw new Error(`directory entries were rejected: ${JSON.stringify(result.results)}`);
    }
    const data = await readFile(join(SKILLS_DIR, 'dir-helper', 'nested', 'file.txt'), 'utf8');
    if (data !== 'nested\n') throw new Error('directory-entry archive extracted incorrectly');
  });

  await step('path traversal archives fail without touching installed skills', async () => {
    const archive = zipFile({
      'pm-helper/version': '9.9\n',
      'pm-helper/../escape.txt': 'escape\n',
    });
    const result = await deployDirect([
      {
        name: 'pm-helper',
        version: '9.9',
        compression: 'zip',
        content: archive.toString('base64'),
      },
    ]);
    if (result.counts.failed !== 1) {
      throw new Error(`traversal was not rejected: ${JSON.stringify(result.counts)}`);
    }
    const version = (await readFile(join(SKILLS_DIR, 'pm-helper', 'version'), 'utf8')).trim();
    if (version !== '1.1') throw new Error('a rejected archive replaced the existing skill');
    if (await exists(join(WORKSPACE_DIR, 'escape.txt'))) {
      throw new Error('a traversal entry escaped the skill directory');
    }
  });

  await step('a mismatched archive version is rejected', async () => {
    const archive = zipFile({
      'version-helper/version': '1.0\n',
      'version-helper/SKILL.md': '# version helper\n',
    });
    const result = await deployDirect([
      {
        name: 'version-helper',
        version: '3.0',
        compression: 'zip',
        content: archive.toString('base64'),
      },
    ]);
    if (result.counts.failed !== 1) {
      throw new Error(`version mismatch was not rejected: ${JSON.stringify(result.counts)}`);
    }
    if (await exists(join(SKILLS_DIR, 'version-helper'))) {
      throw new Error('a rejected skill created a directory');
    }
  });

  await step('Claude target adapts SKILL.md metadata and accepts explicit targets', async () => {
    const adaptArchive = zipFile({
      'adapt-helper/version': '1.0\n',
      'adapt-helper/SKILL.md': '# Adapt helper 1.0\n\nDoes useful CAD things.\n',
      'adapt-helper/scripts/run.js': 'console.log("adapt");\n',
    });
    const adaptedResult = await deployDirect(
      [
        {
          name: 'adapt-helper',
          version: '1.0',
          compression: 'zip',
          content: adaptArchive.toString('base64'),
        },
      ],
      { backend: 'claude' },
    );
    if (
      adaptedResult.backend !== 'claude' ||
      adaptedResult.directory !== '.claude/skills'
    ) {
      throw new Error(
        `unexpected Claude target: ${JSON.stringify({
          backend: adaptedResult.backend,
          directory: adaptedResult.directory,
        })}`,
      );
    }
    const adapted = await readFile(
      join(CLAUDE_SKILLS_DIR, 'adapt-helper', 'SKILL.md'),
      'utf8',
    );
    if (
      !adapted.startsWith('---\n') ||
      !/name: adapt-helper/.test(adapted) ||
      !/description:/.test(adapted) ||
      !adapted.includes('# Adapt helper 1.0')
    ) {
      throw new Error(`Claude SKILL.md metadata was not adapted:\n${adapted}`);
    }
    if (await exists(join(SKILLS_DIR, 'adapt-helper'))) {
      throw new Error('a Claude skill leaked into the DSH directory');
    }

    const original = '---\nname: ready-helper\ndescription: Ready metadata\n---\n\n# Ready\n';
    const readyArchive = zipFile({
      'ready-helper/version': '1.0\n',
      'ready-helper/SKILL.md': original,
    });
    const readyResult = await deployDirect(
      [
        {
          name: 'ready-helper',
          version: '1.0',
          compression: 'zip',
          content: readyArchive.toString('base64'),
        },
      ],
      { bodyBackend: 'claude' },
    );
    if (readyResult.backend !== 'claude' || readyResult.directory !== '.claude/skills') {
      throw new Error('body backend did not select the Claude target');
    }
    const preserved = await readFile(
      join(CLAUDE_SKILLS_DIR, 'ready-helper', 'SKILL.md'),
      'utf8',
    );
    if (preserved !== original) {
      throw new Error('valid SKILL.md frontmatter was modified');
    }

    const plainArchive = zipFile({
      'plain-helper/version': '2.0\n',
      'plain-helper/notes.txt': 'notes\n',
    });
    const plainResult = await deployDirect(
      [
        {
          name: 'plain-helper',
          version: '2.0',
          compression: 'zip',
          content: plainArchive.toString('base64'),
        },
      ],
      { directory: '.claude/skills' },
    );
    if (plainResult.backend !== 'claude' || plainResult.directory !== '.claude/skills') {
      throw new Error('explicit directory did not select the Claude target');
    }
    const generated = await readFile(
      join(CLAUDE_SKILLS_DIR, 'plain-helper', 'SKILL.md'),
      'utf8',
    );
    if (
      !generated.startsWith('---\n') ||
      !/name: plain-helper/.test(generated) ||
      !/description:/.test(generated)
    ) {
      throw new Error(`missing SKILL.md was not generated with metadata:\n${generated}`);
    }

    const conflict = await fetch(
      `${BRIDGE_URL}/api/assistant/skills/deploy?workspace=&backend=dsh&directory=.claude/skills`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skills: [] }),
      },
    );
    if (conflict.status !== 400) {
      throw new Error(`backend/directory conflict status is ${conflict.status}`);
    }
    const badDirectory = await fetch(
      `${BRIDGE_URL}/api/assistant/skills/deploy?workspace=&directory=../escape`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skills: [] }),
      },
    );
    if (badDirectory.status !== 400) {
      throw new Error(`unsafe directory status is ${badDirectory.status}`);
    }
    const badBackend = await fetch(
      `${BRIDGE_URL}/api/assistant/skills/deploy?workspace=&backend=codex`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skills: [] }),
      },
    );
    if (badBackend.status !== 400) {
      throw new Error(`unknown backend status is ${badBackend.status}`);
    }
  });

  await step('switching the assistant backend redeploys into that backend directory', async () => {
    await page.click('#dock-tab-left-assistant-settings');
    await page.waitForFunction(
      () => {
        const select = document.querySelector('#assistant-backend');
        return (
          select &&
          !select.disabled &&
          [...select.options].some((option) => option.value === 'claude')
        );
      },
      null,
      { timeout: 30000 },
    );
    const beforeSwitch = await page.evaluate(() => ({
      settings: window.mcl_web.getAssistantSettings(),
      state: window.mcl_web.getPmSkillDeployment(),
    }));
    if (beforeSwitch.settings.backend !== '') {
      throw new Error(`expected an automatic backend before the switch: ${beforeSwitch.settings.backend}`);
    }
    await page.selectOption('#assistant-backend', 'claude');
    await page.waitForFunction(
      () => window.mcl_web.getAssistantSettings().backend === 'claude',
      null,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () => {
        const state = window.mcl_web.getPmSkillDeployment();
        return (
          !state.busy &&
          state.backend === 'claude' &&
          state.directory === '.claude/skills' &&
          state.finishedAt !== null &&
          state.skills === 1 &&
          state.counts?.installed === 1
        );
      },
      null,
      { timeout: 30000 },
    );
    const version = (
      await readFile(join(CLAUDE_SKILLS_DIR, 'pm-helper', 'version'), 'utf8')
    ).trim();
    if (version !== '1.1') throw new Error(`Claude pm-helper version is ${version}`);
    const markdown = await readFile(
      join(CLAUDE_SKILLS_DIR, 'pm-helper', 'SKILL.md'),
      'utf8',
    );
    if (
      !markdown.startsWith('---\n') ||
      !/name: pm-helper/.test(markdown) ||
      !/description:/.test(markdown) ||
      !markdown.includes('# PM helper 1.1')
    ) {
      throw new Error(`pm-helper SKILL.md was not adapted for Claude:\n${markdown}`);
    }
    const dshMarkdown = await readFile(
      join(SKILLS_DIR, 'pm-helper', 'SKILL.md'),
      'utf8',
    );
    if (dshMarkdown.startsWith('---\n')) {
      throw new Error('the DSH copy of pm-helper was unexpectedly rewritten');
    }

    const afterClaude = await page.evaluate(() => window.mcl_web.getPmSkillDeployment());
    await page.selectOption('#assistant-backend', '');
    await page.waitForFunction(
      (previousFinished) => {
        const state = window.mcl_web.getPmSkillDeployment();
        return (
          !state.busy &&
          state.backend === 'dsh' &&
          state.directory === '.dsh/skills' &&
          state.finishedAt !== null &&
          state.finishedAt > previousFinished &&
          state.counts?.unchanged === 1
        );
      },
      afterClaude.finishedAt ?? 0,
      { timeout: 30000 },
    );
  });

  const tree = await readdir(SKILLS_DIR);
  const claudeTree = await readdir(CLAUDE_SKILLS_DIR);
  console.log('  deployed DSH skills:', tree.filter((name) => !name.startsWith('.')));
  console.log('  deployed Claude skills:', claudeTree.filter((name) => !name.startsWith('.')));
} finally {
  console.log('\n=== CONSOLE / PAGE ERRORS ===');
  if (errors.length === 0) console.log('none');
  else for (const error of errors) console.log(error);
  await cleanup();
}

process.exit(errors.length ? 1 : 0);