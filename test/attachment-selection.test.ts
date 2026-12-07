import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractEvents, extractWithRules, extractionVersion } from '../src/events/index.ts';
import { enrichSelectedAttachments } from '../src/attachments/selected-extraction.ts';
import { selectWithJev } from '../src/attachments/selector.ts';
import { haikuExtractor } from '../src/attachments/haiku.ts';
import { attachmentServices } from '../src/attachments/runtime.ts';
import { rawEvent, selectionInput, selectionRef, selectionFixture } from './helpers/selection.ts';

test('complete email skips downloads and both model stages', async () => {
  const fixture = selectionFixture();
  const input = { ...selectionInput, body: 'Join our workshop tonight at 7pm in Frist MPR.', attachments: [selectionRef(0)] };
  const result = await enrichSelectedAttachments(input, extractWithRules(input), fixture.services);
  assert.equal(result.attachmentProcessing?.status, 'skipped');
  assert.deepEqual(fixture.calls, { downloads: 0, preparations: 0, selections: 0, extractions: 0 });
});

test('all irrelevant attachments call Jev but never extraction, regardless of file names', async () => {
  const fixture = selectionFixture([0.01, 0.03, 0.1]);
  const result = await extractEvents({ ...selectionInput, attachments: [0, 1, 2].map(selectionRef) }, 'rules', { attachments: fixture.services });
  assert.equal(result.events.length, 0);
  assert.equal(fixture.calls.selections, 3);
  assert.equal(fixture.calls.extractions, 0);
  assert.equal(result.attachmentProcessing?.status, 'no-useful-attachments');
});

test('useful fourth attachment survives three rejected photos, preserves source and additive evidence', async () => {
  const fixture = selectionFixture([0.01, 0.01, 0.01, 0.95]);
  const result = await extractEvents({ ...selectionInput, attachments: [0, 1, 2, 3].map(selectionRef) }, 'rules', { attachments: fixture.services });
  assert.equal(fixture.calls.selections, 4);
  assert.equal(fixture.calls.extractions, 1);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].startsAt, '2026-12-01T00:00:00.000Z');
  assert.equal(result.events[0].hostOrganizationId, 'original-host');
  assert.equal(result.events[0].attachmentEvidence?.[0].provider, 'stand-in');
  assert.equal(result.events[0].attachmentEvidence?.[0].attachmentId, 'ref3');
  assert.equal(result.events[0].flyer?.requiresHosting, true);
  assert.equal(result.attachmentProcessing?.status, 'complete');
});

test('uncertainty is bounded to one fallback; positive selections exclude uncertain images', async () => {
  const a = selectionFixture([0.4, 0.5, 0.3]);
  await extractEvents({ ...selectionInput, attachments: [0, 1, 2].map(selectionRef) }, 'rules', { attachments: a.services });
  assert.equal(a.calls.extractions, 1);
  const b = selectionFixture([0.4, 0.95, 0.5]);
  const result = await extractEvents({ ...selectionInput, attachments: [0, 1, 2].map(selectionRef) }, 'rules', { attachments: b.services });
  assert.equal(b.calls.extractions, 1);
  assert.equal(result.events[0].attachmentEvidence?.[0].attachmentId, 'ref1');
});

test('candidate and selected-file limits bound both API stages and report truncation', async () => {
  const fixture = selectionFixture(Array.from({ length: 9 }, () => 0.95));
  const result = await extractEvents({ ...selectionInput, attachments: Array.from({ length: 9 }, (_, i) => selectionRef(i)) }, 'rules', { attachments: fixture.services });
  assert.equal(fixture.calls.selections, 8);
  assert.equal(fixture.calls.extractions, 3);
  assert.equal(result.attachmentProcessing?.status, 'partial');
  assert.match(result.notes.join(' '), /candidate limit/);
});

test('URL and content caches skip repeated model calls; changed email context invalidates extraction', async () => {
  const fixture = selectionFixture();
  const input = { ...selectionInput, attachments: [selectionRef(0)] };
  await extractEvents(input, 'rules', { attachments: fixture.services });
  await extractEvents(input, 'rules', { attachments: fixture.services });
  assert.equal(fixture.calls.downloads, 1);
  assert.equal(fixture.calls.selections, 1);
  assert.equal(fixture.calls.extractions, 1);
  await extractEvents({ ...input, subject: 'New context' }, 'rules', { attachments: fixture.services });
  assert.equal(fixture.calls.extractions, 2);
});

test('concurrent identical extractions share work and outputs do not share mutable references', async () => {
  const fixture = selectionFixture();
  const input = { ...selectionInput, attachments: [selectionRef(0)] };
  const [a, b] = await Promise.all([extractEvents(input, 'rules', { attachments: fixture.services }), extractEvents(input, 'rules', { attachments: fixture.services })]);
  assert.equal(fixture.calls.extractions, 1);
  a.events[0].title = 'Changed';
  assert.notEqual(a.events[0].title, b.events[0].title);
});

test('stand-in cache entries cannot be reused by a real provider with the same configured version', async () => {
  const fixture = selectionFixture();
  const input = { ...selectionInput, attachments: [selectionRef(0)] };
  await extractEvents(input, 'rules', { attachments: fixture.services });
  fixture.services.selection!.provider = 'haiku';
  await extractEvents(input, 'rules', { attachments: fixture.services });
  assert.equal(fixture.calls.extractions, 2);
});

test('selector outages get one bounded fallback and the failure is not cached', async () => {
  const fixture = selectionFixture();
  let attempts = 0;
  fixture.services.selection!.classify = async () => { attempts++; throw new Error('SECRET'); };
  const input = { ...selectionInput, attachments: [selectionRef(0)] };
  for (let i = 0; i < 2; i++) {
    const result = await extractEvents(input, 'rules', { attachments: fixture.services });
    assert.equal(result.events.length, 1);
    assert.equal(result.attachmentProcessing?.status, 'partial');
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
  assert.equal(attempts, 2);
});

test('explicit email facts win over conflicting attachment facts and require review', async () => {
  const fixture = selectionFixture([0.95], async () => ({ model: 'manual', stop_reason: 'end_turn', parsed_output: {
    is_event_announcement: true, events: [{ ...rawEvent, start_local: '2026-11-30T20:00' }]
  } }));
  const base = extractWithRules({ ...selectionInput, body: 'Join our talk tonight at 7pm in Frist MPR.' });
  base.events[0].locationText = null; base.events[0].online = false; base.events[0].publishable = false;
  const result = await enrichSelectedAttachments({ ...selectionInput, attachments: [selectionRef(0)] }, base, fixture.services);
  assert.equal(result.events[0].startsAt, base.events[0].startsAt);
  assert.equal(result.events[0].locationText, 'Frist MPR');
  assert.equal(result.events[0].publishable, false);
});

test('provider failures preserve baseline, do not leak secrets, and can retry', async () => {
  const fixture = selectionFixture([0.95], async () => { throw new Error('SECRET session URL'); });
  const input = { ...selectionInput, attachments: [selectionRef(0)] };
  for (let i = 0; i < 2; i++) {
    const result = await extractEvents(input, 'rules', { attachments: fixture.services });
    assert.equal(result.events.length, 0);
    assert.match(result.notes.join(' '), /extraction failed/);
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
  assert.equal(fixture.calls.extractions, 2);
});

test('missing credentials produce unavailable status before downloads or API requests', async () => {
  const fixture = selectionFixture();
  fixture.services.selection!.missingCredentials = () => ['ANTHROPIC_API_KEY'];
  const result = await extractEvents({ ...selectionInput, attachments: [selectionRef(0)] }, 'rules', { attachments: fixture.services });
  assert.equal(result.attachmentProcessing?.status, 'unavailable');
  assert.equal(fixture.calls.downloads, 0);
});

test('selection deadline bounds a stalled downloader', async () => {
  const fixture = selectionFixture();
  fixture.services.download = () => new Promise(() => {});
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20);
  try {
    const result = await enrichSelectedAttachments({ ...selectionInput, attachments: [selectionRef(0)] }, extractWithRules(selectionInput), fixture.services, { signal: controller.signal });
    assert.equal(result.attachmentProcessing?.status, 'failed');
    assert.match(result.notes.join(' '), /deadline/);
  } finally { clearTimeout(timer); }
});

test('Jev relevance sends no filenames, labels or original download URLs', async () => {
  const fixture = selectionFixture();
  const prepared = await fixture.services.selection!.prepare(Buffer.from('0'), AbortSignal.timeout(1000));
  const result = await selectWithJev({ input: selectionInput, baseline: extractWithRules(selectionInput), missingFields: ['event', 'date', 'time', 'location'] }, prepared, AbortSignal.timeout(1000), {
    key: 'test-key', fetch: (async (url, init) => {
      assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.questions.useful.type, 'noul');
      assert.equal(Object.keys(payload.assets).length, 1);
      assert.doesNotMatch(JSON.stringify(payload), /image-0|ref0|lists\.princeton|expectedUseful/);
      return Response.json({ model: 'jev-1.14.0', answers: { useful: { type: 'noul', noul: 0.01 } }, usage: { input_tokens: 30, output_tokens: 1 } });
    }) as typeof fetch
  });
  assert.equal(result.probability, 0.01);
});

test('Haiku uses image-first structured output with bounded context; invalid dates/refusals are rejected', async () => {
  const fixture = selectionFixture();
  const attachment = await fixture.services.selection!.prepare(Buffer.from('0'), AbortSignal.timeout(1000));
  const context = { input: selectionInput, baseline: extractWithRules(selectionInput), missingFields: ['event'] };
  let requested = false;
  const extract = haikuExtractor({ provider: 'stand-in', transport: async request => {
    requested = true;
    assert.equal(request.model, 'claude-haiku-5-5');
    assert.equal(request.thinking?.type, 'disabled');
    assert.equal((request.messages[0].content as { type: string }[])[0].type, 'image');
    assert.equal(request.output_config?.format?.type, 'json_schema');
    return { model: 'manual-stand-in', stop_reason: 'end_turn', parsed_output: { is_event_announcement: true, events: [{ ...rawEvent, start_local: '2026-11-31T19:00' }] } };
  } });
  const output = await extract(context, attachment, AbortSignal.timeout(1000));
  assert.equal(requested, true);
  assert.equal(output.events.length, 0);
  await assert.rejects(haikuExtractor({ transport: async () => ({ model: 'test', stop_reason: 'refusal', parsed_output: null }) })(context, attachment, AbortSignal.timeout(1000)), /refused/);
});

test('multiple image-derived sessions remain separate and missing end times stay unknown', async () => {
  const fixture = selectionFixture([0.95], async () => ({ model: 'manual-stand-in', stop_reason: 'end_turn', parsed_output: {
    is_event_announcement: true, events: ['2026-12-04T13:00', '2026-12-08T13:00', '2026-12-10T13:00'].map(start => ({ ...rawEvent, start_local: start }))
  } }));
  const result = await extractEvents({ ...selectionInput, attachments: [selectionRef(0)] }, 'rules', { attachments: fixture.services });
  assert.equal(result.events.length, 3);
  assert.ok(result.events.every(e => e.endsAt === null));
});

test('strategy and model changes invalidate full extraction versions; runtime never installs stand-ins', t => {
  const prior = { mode: process.env.ATTACHMENT_EXTRACTION, model: process.env.ATTACHMENT_MODEL };
  t.after(() => { for (const [key, value] of Object.entries({ ATTACHMENT_EXTRACTION: prior.mode, ATTACHMENT_MODEL: prior.model }))
    if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  process.env.ATTACHMENT_EXTRACTION = 'local'; const local = extractionVersion();
  process.env.ATTACHMENT_EXTRACTION = 'jev-haiku'; const selected = extractionVersion();
  assert.notEqual(local, selected);
  process.env.ATTACHMENT_MODEL = 'different-model'; assert.notEqual(selected, extractionVersion());
  assert.equal(attachmentServices().selection?.provider, 'haiku');
});
