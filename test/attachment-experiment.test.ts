import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ExperimentManifest } from '../src/attachments/experiment.ts';
import { compareWithJev } from '../src/attachments/jev.ts';

test('example experiment manifest permits a subset of event fields', () => {
  const example = JSON.parse(readFileSync(new URL('../docs/attachment-experiment.example.json', import.meta.url), 'utf8'));
  assert.equal(ExperimentManifest.parse(example).samples.length, 1);
});
test('experiment rejects missing labels and expected answers outside the menu', () => {
  const sample = { file: 'flyer.png', subject: 'Talk', sentAt: '2026-11-30T20:00:00Z', candidates: { title: ['Talk', 'Concert'] }, expected: { title: 'Talk' } };
  assert.equal(ExperimentManifest.safeParse({ samples: [sample] }).success, true);
  assert.equal(ExperimentManifest.safeParse({ samples: [{ ...sample, expected: {} }] }).success, false);
  assert.equal(ExperimentManifest.safeParse({ samples: [{ ...sample, expected: { title: 'Not in the menu' } }] }).success, false);
});

test('date candidates are rendered in campus time while returned values stay UTC', async () => {
  const result = await compareWithJev({ subject: 'Talk', sentAt: '2026-11-30T20:00:00Z', text: 'Dec 2 at 8pm',
    fields: { startsAt: ['2026-12-03T01:00:00Z', '2026-12-02T20:00:00Z'] } }, {
    key: 'test-key', fetch: (async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.match(body.questions.field_0.criteria.v0, /2026-12-02T20:00/);
      assert.match(body.questions.field_0.criteria.v1, /2026-12-02T15:00/);
      assert.match(body.state.sentAtLocal, /2026-11-30T15:00/);
      return Response.json({ model: 'jev-1.14.0', answers: { field_0: { type: 'choice', choice: 'v0' } }, usage: { input_tokens: 10, output_tokens: 1 } });
    }) as typeof fetch
  });
  assert.equal(result.fields.startsAt, '2026-12-03T01:00:00Z');
});
