import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { startServer, parseArgs } from '../server/index.js';
import { createPresenceService, openPresenceStream } from '../server/presence.js';

function fakeResponse() {
  return {
    statusCode: null,
    headers: {},
    chunks: [],
    ended: false,
    handlers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    flushHeaders() {},
    write(chunk) {
      this.chunks.push(chunk);
      return true;
    },
    end() {
      this.ended = true;
    },
    on(event, handler) {
      this.handlers[event] = handler;
    },
  };
}

describe('createPresenceService', () => {
  test('counts connected streams and runs the idle handler once the last one closes', async () => {
    let idle = 0;
    const presence = createPresenceService({ graceMs: 30, keepAliveMs: 0, onIdle: () => { idle += 1; } });

    const a = fakeResponse();
    const b = fakeResponse();
    presence.connect(a);
    presence.connect(b);
    assert.equal(presence.count(), 2);

    presence.disconnect(a);
    presence.disconnect(a);
    assert.equal(presence.count(), 1);

    presence.disconnect(b);
    assert.equal(presence.count(), 0);
    await delay(0);
    assert.equal(idle, 0, 'idle waits for the grace period');

    await delay(60);
    assert.equal(idle, 1, 'idle fires after the grace period');

    await delay(60);
    assert.equal(idle, 1, 'the idle handler runs once, not repeatedly');
    presence.dispose();
  });

  test('a window that reconnects within the grace period keeps the server alive', async () => {
    let idle = 0;
    const presence = createPresenceService({ graceMs: 60, keepAliveMs: 0, onIdle: () => { idle += 1; } });

    const first = fakeResponse();
    presence.connect(first);
    presence.disconnect(first);

    await delay(20);
    const second = fakeResponse();
    presence.connect(second);

    await delay(120);
    assert.equal(idle, 0, 'reconnect cancels the pending idle stop');

    presence.disconnect(second);
    await delay(120);
    assert.equal(idle, 1);
    presence.dispose();
  });

  test('never fires before any window has connected', async () => {
    let idle = 0;
    const presence = createPresenceService({ graceMs: 20, keepAliveMs: 0, onIdle: () => { idle += 1; } });

    // The launcher answers /api/health for a while before Edge opens the page;
    // that gap must not stop the server.
    presence.setIdleHandler(() => { idle += 1; });
    await delay(80);
    assert.equal(idle, 0);

    const res = fakeResponse();
    presence.connect(res);
    presence.disconnect(res);
    await delay(80);
    assert.equal(idle, 1);
    presence.dispose();
  });

  test('keep-alive comments go to every connected stream and stop when none is left', async () => {
    const presence = createPresenceService({ graceMs: 60_000, keepAliveMs: 15, onIdle: () => {} });

    const res = fakeResponse();
    presence.connect(res);
    await delay(45);
    assert.ok(res.chunks.filter((chunk) => chunk === ': keep-alive\n\n').length >= 1);

    presence.disconnect(res);
    const seen = res.chunks.length;
    await delay(50);
    assert.equal(res.chunks.length, seen, 'no keep-alive after the last stream closed');
    presence.dispose();
  });

  test('dispose ends every open stream and stops timers', async () => {
    let idle = 0;
    const presence = createPresenceService({ graceMs: 20, keepAliveMs: 20, onIdle: () => { idle += 1; } });

    const res = fakeResponse();
    presence.connect(res);
    presence.dispose();
    assert.equal(res.ended, true);
    assert.equal(presence.count(), 0);

    await delay(60);
    assert.equal(idle, 0);
  });
});

describe('GET /api/presence', () => {
  let server;
  let port;

  before(async () => {
    server = await startServer({ port: 0 });
    port = server.address().port;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test('parseArgs recognises --exit-on-idle and leaves it off by default', () => {
    assert.equal(parseArgs(['--exit-on-idle']).exitOnIdle, true);
    assert.equal(parseArgs([]).exitOnIdle, false);
    assert.equal(parseArgs(['--sandbox']).exitOnIdle, false);
  });

  test('answers with an event stream and one presence entry per open request', async () => {
    const controller = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/presence`, { signal: controller.signal });

    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    assert.equal(res.headers.get('cache-control'), 'no-store');

    const reader = res.body.getReader();
    const first = await reader.read();
    assert.match(new TextDecoder().decode(first.value), /^: connected/);

    controller.abort();
    await delay(50);
  });

  test('is behind the same Host/Origin guard as every other /api route', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/presence`, {
      headers: { Origin: 'http://evil.test' },
    });

    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, 'FORBIDDEN_ORIGIN');
  });
});

describe('openPresenceStream', () => {
  test('writes the SSE headers, the connected comment and hooks close', () => {
    const presence = createPresenceService({ graceMs: 60_000, keepAliveMs: 0, onIdle: () => {} });
    const res = fakeResponse();

    openPresenceStream({}, res, presence);

    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /text\/event-stream; charset=utf-8/);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.equal(res.chunks[0], ': connected\n\n');
    assert.equal(presence.count(), 1);

    res.handlers.close();
    assert.equal(presence.count(), 0);
    presence.dispose();
  });
});
