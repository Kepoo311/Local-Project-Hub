import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { startServer } from '../server/index.js';

let server;
let origin;

before(async () => {
  server = await startServer({ port: 0 });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('GET /api/health replies with the health body', async () => {
  const res = await fetch(`${origin}/api/health`);

  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  assert.deepEqual(await res.json(), { ok: true, app: 'local-project-hub' });
});

test('server listens on 127.0.0.1 only', () => {
  const address = server.address();

  assert.equal(address.address, '127.0.0.1');
  assert.equal(address.family, 'IPv4');
});

test('startServer ignores a host argument so the bind stays on loopback', async () => {
  // AGENTS.md: listen only on 127.0.0.1. A caller must not be able to widen it.
  const other = await startServer({ port: 0, host: '0.0.0.0' });

  try {
    assert.equal(other.address().address, '127.0.0.1');
  } finally {
    await new Promise((resolve) => other.close(resolve));
  }
});
