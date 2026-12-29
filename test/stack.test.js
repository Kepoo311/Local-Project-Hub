import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { detectStack } from '../server/stack.js';

// TECH_SPEC §5 detection table, first match wins. Each fixture carries exactly
// one marker so one test can point at one row.
async function folder(t, files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'hub-stack-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  for (const name of files) {
    const filePath = path.join(dir, name);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, 'fixture\n');
  }

  return dir;
}

test('composer.json wins over package.json, because a Laravel project has both', async (t) => {
  const dir = await folder(t, ['composer.json', 'package.json']);

  assert.equal(await detectStack(dir), 'PHP');
});

test('package.json is Node / JS when there is no composer.json', async (t) => {
  const dir = await folder(t, ['package.json']);

  assert.equal(await detectStack(dir), 'Node / JS');
});

test('requirements.txt and pyproject.toml are both Python', async (t) => {
  assert.equal(await detectStack(await folder(t, ['requirements.txt'])), 'Python');
  assert.equal(await detectStack(await folder(t, ['pyproject.toml'])), 'Python');
});

test('requirements.txt wins over a stray .php file', async (t) => {
  const dir = await folder(t, ['requirements.txt', 'legacy.php']);

  assert.equal(await detectStack(dir), 'Python');
});

test('a .php file is PHP', async (t) => {
  assert.equal(await detectStack(await folder(t, ['index.php'])), 'PHP');
});

test('a .py file is Python', async (t) => {
  assert.equal(await detectStack(await folder(t, ['hitung.py'])), 'Python');
});

test('index.html is Static Web', async (t) => {
  assert.equal(await detectStack(await folder(t, ['index.html'])), 'Static Web');
});

test('a .docx, .pdf or .xlsx file is Dokumen', async (t) => {
  assert.equal(await detectStack(await folder(t, ['ringkasan.docx'])), 'Dokumen');
  assert.equal(await detectStack(await folder(t, ['laporan.pdf'])), 'Dokumen');
  assert.equal(await detectStack(await folder(t, ['nilai.xlsx'])), 'Dokumen');
});

test('an empty folder, or one without a marker, has no stack', async (t) => {
  assert.equal(await detectStack(await folder(t, [])), null);
  assert.equal(await detectStack(await folder(t, ['README.md', 'notes.txt'])), null);
});

test('markers only count in the folder root, not in a subfolder', async (t) => {
  const dir = await folder(t, ['src/index.php', 'app/package.json']);

  assert.equal(await detectStack(dir), null);
});

test('marker names are matched without regard to case, as Windows writes them', async (t) => {
  const dir = await folder(t, ['Package.JSON']);

  assert.equal(await detectStack(dir), 'Node / JS');
});
