import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseArgs, resolvePort } from '../server/index.js';

test('parseArgs recognises --sandbox', () => {
  assert.equal(parseArgs(['--sandbox']).sandbox, true);
  assert.equal(parseArgs(['--watch', 'server/index.js']).sandbox, false);
  assert.equal(parseArgs([]).sandbox, false);
});

test('resolvePort picks 4174 in sandbox mode and 4173 otherwise', () => {
  assert.equal(resolvePort({ sandbox: true }), 4174);
  assert.equal(resolvePort({ sandbox: false }), 4173);
});

test('resolvePort reads a valid port from the config', () => {
  assert.equal(resolvePort({ config: { port: 5123 } }), 5123);
});

test('resolvePort rejects a port outside the range in TECH_SPEC §4.1', () => {
  // A bad port must stop startup with a message, not fall through to listen()
  // and exit silently.
  // null is absent, not invalid: the default port applies.
  for (const port of ['abc', '', true, 0, 80, 70000, 12.5]) {
    assert.throws(
      () => resolvePort({ config: { port } }),
      (error) => {
        assert.equal(error.code, 'CONFIG_INVALID');
        assert.match(error.message, /port/);
        return true;
      },
      `expected port ${JSON.stringify(port)} to be rejected`,
    );
  }
});
