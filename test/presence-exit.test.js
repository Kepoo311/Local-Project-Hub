import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { PRESENCE_PATH } from '../server/presence.js';

// End to end: a real server started the way launch-hub.vbs starts it (with
// --exit-on-idle) against a temp HUB_DATA_DIR, so the user's config.json and
// repos are never touched. The server must stay up while no window has ever
// connected, and exit on its own once the last presence stream drops.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = path.join(REPO_ROOT, 'server', 'index.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function waitForHealth(port, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return true;
    } catch {
      // not listening yet
    }
    await delay(100);
  }
  return false;
}

function exited(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) return resolve({ code: child.exitCode, signal: child.signalCode });
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
}

async function fixture() {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'hub-presence-'));
  const port = await freePort();
  const config = {
    port,
    gitRoots: [],
    localRoots: [],
    maxDepth: 2,
    ignoredFolders: [],
    editors: [],
  };
  await writeFile(path.join(dataDir, 'config.json'), JSON.stringify(config, null, 2));
  return { dataDir, port };
}

test('--exit-on-idle exits after the last presence stream closes, and only then', async () => {
  const { dataDir, port } = await fixture();
  const child = spawn(process.execPath, [ENTRY, '--exit-on-idle'], {
    cwd: REPO_ROOT,
    env: { ...process.env, HUB_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = exited(child);

  try {
    assert.equal(await waitForHealth(port), true, `server did not start: ${stderr}`);

    // No window has connected yet: the server must not stop on its own.
    await delay(500);
    assert.equal(child.exitCode, null, 'must stay up before any window connects');

    // One window connects: the stream stays open and the server stays up.
    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}${PRESENCE_PATH}`, { signal: controller.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = res.body.getReader();
    await reader.read();

    await delay(500);
    assert.equal(child.exitCode, null, 'must stay up while a window is open');

    // The window closes: its stream drops and the server stops on its own.
    controller.abort();
    const { code } = await Promise.race([
      done,
      delay(15_000).then(() => ({ code: 'TIMEOUT' })),
    ]);
    assert.equal(code, 0, `expected a clean exit after the stream closed, got ${code}; stderr: ${stderr}`);
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('without --exit-on-idle the server keeps serving after the window closed', async () => {
  const { dataDir, port } = await fixture();
  const child = spawn(process.execPath, [ENTRY], {
    cwd: REPO_ROOT,
    env: { ...process.env, HUB_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const done = exited(child);

  try {
    assert.equal(await waitForHealth(port), true);

    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}${PRESENCE_PATH}`, { signal: controller.signal });
    const reader = res.body.getReader();
    await reader.read();
    controller.abort();

    // Well past the 8 second grace period: a plain `npm start` still answers.
    const state = await Promise.race([done, delay(9_500).then(() => ({ code: 'STILL-UP' }))]);
    assert.equal(state.code, 'STILL-UP', 'plain server must not exit when the window closes');

    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
  } finally {
    if (child.exitCode === null) child.kill();
    await rm(dataDir, { recursive: true, force: true });
  }
});
