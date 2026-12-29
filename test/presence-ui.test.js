import assert from 'node:assert/strict';
import { test } from 'node:test';

import { holdPresence, PRESENCE_PATH } from '../src/lib/presence.js';

// The page holds one presence stream per window (TECH_SPEC §9). The helper is
// pure enough to test with a fake EventSource: no React, no DOM.
test('PRESENCE_PATH is the read-only stream route', () => {
  assert.equal(PRESENCE_PATH, '/api/presence');
});

test('holdPresence opens one EventSource on the presence route and closes it on dispose', () => {
  const opened = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.closed = false;
      opened.push(this);
    }
    close() {
      this.closed = true;
    }
  }

  const dispose = holdPresence({ EventSourceImpl: FakeEventSource });

  assert.equal(opened.length, 1);
  assert.equal(opened[0].url, '/api/presence');
  assert.equal(opened[0].closed, false);

  dispose();
  assert.equal(opened[0].closed, true);
});

test('without EventSource the helper is a no-op disposer', () => {
  const dispose = holdPresence({ EventSourceImpl: undefined });

  assert.equal(typeof dispose, 'function');
  dispose();
});
