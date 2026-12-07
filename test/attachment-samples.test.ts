import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discoverSampleGroups } from '../src/attachments/sample-groups.ts';

test('sample convention groups mixed extensions and supports groups with no useful images', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'inbox-samples-'));
  try {
    for (const name of ['sample.jpg', 'sample-2.png', 'sample-3.jpg', 'empty-2.png']) await writeFile(join(dir, name), 'test');
    for (const name of ['sample', 'empty']) await writeFile(join(dir, `${name}.txt`), 'Subject: Test\nSent: 2026-11-30 15:00 EST\n\nSee flyer.');
    const groups = await discoverSampleGroups(dir);
    const mixed = groups.find(g => g.name === 'sample')!;
    assert.equal(mixed.files.filter(f => f.expectedUseful).length, 1);
    assert.equal(mixed.files.filter(f => !f.expectedUseful).length, 2);
    assert.equal(groups.find(g => g.name === 'empty')!.files.some(f => f.expectedUseful), false);
    assert.equal(mixed.sentAt.toISOString(), '2026-11-30T20:00:00.000Z');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
