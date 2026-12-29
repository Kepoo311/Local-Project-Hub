import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { normalizePath, pathKey } from '../server/paths.js';

test('normalizePath resolves relative input against the working directory', () => {
  assert.equal(normalizePath('a/b'), path.join(process.cwd(), 'a', 'b'));
});

test('normalizePath drops trailing separators', () => {
  assert.equal(normalizePath('C:\\Apps\\Demo\\Projects\\'), 'C:\\Apps\\Demo\\Projects');
  assert.equal(normalizePath('C:\\Apps\\Demo\\Projects/'), 'C:\\Apps\\Demo\\Projects');
});

test('normalizePath keeps a bare drive root intact', () => {
  assert.equal(normalizePath('C:\\'), 'C:\\');
});

test('pathKey is the lowercase form used for comparison only', () => {
  assert.equal(pathKey('C:\\Apps\\Demo\\Projects\\'), 'c:\\apps\\demo\\projects');
  assert.equal(pathKey('c:\\apps\\demo\\projects'), pathKey('C:\\APPS\\DEMO\\PROJECTS\\'));
  // Comparison only: two spellings of one folder must map to one key.
  assert.notEqual(pathKey('C:\\Apps\\Demo'), 'C:\\Apps\\Demo');
});
