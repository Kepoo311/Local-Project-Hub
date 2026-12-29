import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import express from 'express';

import { startServer } from '../server/index.js';
import { apiErrorHandler, createApiBodyParser } from '../server/middleware.js';

// fetch() rewrites the Host header, so the Host check can only be exercised
// with a raw request.
function rawRequest(port, { method = 'GET', path: requestPath = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: requestPath, method, headers },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function readJson(response) {
  return JSON.parse(response.body);
}

function assertErrorEnvelope(response, status, code) {
  assert.equal(response.status, status);
  assert.match(response.headers['content-type'] ?? '', /application\/json/);
  const body = readJson(response);
  assert.equal(body.error?.code, code);
  assert.equal(typeof body.error?.message, 'string');
  assert.ok(body.error.message.length > 0);
}

function assertNoCorsHeaders(headers) {
  for (const name of Object.keys(headers)) {
    assert.doesNotMatch(name, /^access-control-/i, `unexpected CORS header ${name}`);
  }
}

describe('API guardrails (production mode)', () => {
  let server;
  let port;

  before(async () => {
    server = await startServer({ port: 0 });
    port = server.address().port;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  test('rejects a foreign Origin with 403 FORBIDDEN_ORIGIN', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'http://evil.test' },
    });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('rejects a foreign Host with 403', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Host: 'evil.test:9999' },
    });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('rejects a Host on the right name but the wrong port', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Host: `localhost:${port + 1}` },
    });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('accepts a request without Origin', async () => {
    const res = await rawRequest(port, { path: '/api/health' });

    assert.equal(res.status, 200);
    assert.deepEqual(readJson(res), { ok: true, app: 'local-project-hub' });
  });

  test('accepts an Origin on the server port', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Origin: `http://localhost:${port}` },
    });

    assert.equal(res.status, 200);
  });

  test('rejects the Vite dev origin outside sandbox mode', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Origin: 'http://localhost:5173' },
    });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('rejects the opaque Origin "null"', async () => {
    const res = await rawRequest(port, { path: '/api/health', headers: { Origin: 'null' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('never sends CORS headers', async () => {
    const ok = await rawRequest(port, { path: '/api/health', headers: { Origin: `http://localhost:${port}` } });
    const forbidden = await rawRequest(port, {
      path: '/api/health',
      headers: { Origin: 'http://evil.test' },
    });

    assertNoCorsHeaders(ok.headers);
    assertNoCorsHeaders(forbidden.headers);
  });

  test('replies 404, not 400, when a data-changing request targets an unknown route', async () => {
    // The content-type rule only applies to routes that exist; every unknown
    // /api route must answer JSON 404 (TECH_SPEC §8.3).
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/nope',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
      body: '{}',
    });

    assertErrorEnvelope(res, 404, 'NOT_FOUND');
  });

  test('replies JSON 404 for an unknown /api route', async () => {
    const res = await rawRequest(port, { path: '/api/nope' });

    assertErrorEnvelope(res, 404, 'NOT_FOUND');
  });

  test('replies JSON 404 for an unknown /api route with a valid JSON body', async () => {
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/nope',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '2' },
      body: '{}',
    });

    assertErrorEnvelope(res, 404, 'NOT_FOUND');
  });
});

// No Phase 0 route accepts a body, so the body-parser rules are exercised on a
// one-route app that mounts the parser exactly as a real route will.
describe('API body parser', () => {
  let server;
  let port;

  before(async () => {
    const app = express();
    // Same stack a real data-changing route will use: the parser, then the
    // shared error handler that turns parser failures into the §8.2 envelope.
    app.post('/api/echo', createApiBodyParser(), (req, res) => res.json({ got: req.body }));
    app.use('/api', apiErrorHandler);
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = server.address().port;
  });

  after(() => new Promise((resolve) => {
    // Rejected bodies can leave keep-alive sockets open and close() would wait.
    server.closeAllConnections?.();
    server.close(resolve);
  }));

  test('rejects a data-changing request without a JSON content type', async () => {
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/echo',
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
      body: '{}',
    });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('rejects a body larger than 100 KB', async () => {
    const payload = JSON.stringify({ blob: 'x'.repeat(110 * 1024) });
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/echo',
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
      body: payload,
    });

    // The error table in TECH_SPEC §8.2 has no 413, so the limit reuses
    // VALIDATION_ERROR instead of inventing a new code.
    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('rejects malformed JSON with 400 VALIDATION_ERROR', async () => {
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/echo',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '6' },
      body: '{oops}',
    });

    assertErrorEnvelope(res, 400, 'VALIDATION_ERROR');
  });

  test('accepts a valid JSON body', async () => {
    const body = '{"a": 1}';
    const res = await rawRequest(port, {
      method: 'POST',
      path: '/api/echo',
      // The length must match the body exactly or the request hangs waiting
      // for the bytes the header promised.
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
      body,
    });

    assert.equal(res.status, 200);
    assert.deepEqual(JSON.parse(res.body), { got: { a: 1 } });
  });
});

describe('API guardrails (sandbox mode)', () => {
  let server;
  let port;

  before(async () => {
    server = await startServer({ port: 0, sandbox: true });
    port = server.address().port;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  test('accepts the Vite dev origin', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Origin: 'http://localhost:5173' },
    });

    assert.equal(res.status, 200);
  });

  test('accepts the Vite dev origin on 127.0.0.1', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Origin: 'http://127.0.0.1:5173' },
    });

    assert.equal(res.status, 200);
  });

  test('still rejects a foreign Origin', async () => {
    const res = await rawRequest(port, {
      path: '/api/health',
      headers: { Origin: 'http://evil.test:5173' },
    });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });

  test('still rejects a foreign Host', async () => {
    const res = await rawRequest(port, { path: '/api/health', headers: { Host: 'evil.test:5173' } });

    assertErrorEnvelope(res, 403, 'FORBIDDEN_ORIGIN');
  });
});

describe('production static serving', () => {
  let server;
  let port;
  let distDir;

  before(async () => {
    distDir = await mkdtemp(path.join(tmpdir(), 'hub-dist-'));
    await mkdir(path.join(distDir, 'assets'));
    await writeFile(path.join(distDir, 'index.html'), '<!doctype html><title>hub-shell</title>');
    await writeFile(path.join(distDir, 'assets', 'app.js'), 'console.log("hub");');

    server = await startServer({ port: 0, distDir });
    port = server.address().port;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(distDir, { recursive: true, force: true });
  });

  test('GET / serves index.html', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/`);

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await res.text(), /hub-shell/);
  });

  test('a React route falls back to index.html', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/some/react/route`);

    assert.equal(res.status, 200);
    assert.match(await res.text(), /hub-shell/);
  });

  test('built assets are served as files', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/assets/app.js`);

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /javascript/);
    assert.match(await res.text(), /hub/);
  });

  test('unknown /api routes stay JSON even with the HTML fallback mounted', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/nope`);

    assertErrorEnvelope(
      { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? '' }, body: await res.text() },
      404,
      'NOT_FOUND',
    );
  });
});
