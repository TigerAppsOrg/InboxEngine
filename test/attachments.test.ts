import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { memoryCache } from '../src/attachments/cache.ts';
import { enrichAttachments, attachmentRefs, needsAttachments } from '../src/attachments/enrich.ts';
import { LIMITS, type AttachmentRef, type AttachmentServices } from '../src/attachments/types.ts';
import { extractWithRules, extractEvents, extractionVersion } from '../src/events/index.ts';
import { compareWithJev } from '../src/attachments/jev.ts';
import { ListservClient } from '../src/listserv/client.ts';
import { stripListservSessions } from '../src/core/session-urls.ts';
import { analyzeEmail } from '../src/analyze.ts';

const sentAt = new Date('2026-09-28T14:00:00Z');
const ref: AttachmentRef = { id: 'flyer1', name: 'flyer.png', kind: 'image', url: 'https://lists.princeton.edu/cgi-bin/wa?A3=1&P=123&T=image/png&X=PRIVATE&Y=PRIVATE' };
const input = { subject: 'Campus talk', body: 'See attached flyer.', sentAt, attachments: [ref], organizationId: 'host', organizationName: 'Original host' };
const empty = extractWithRules(input);
const complete = extractWithRules({ ...input, body: 'Join our talk tonight at 9pm in Frist MPR.' });
function mockServices(text = 'Join our talk tonight at 9pm in Frist MPR.') {
  let downloads = 0, processed = 0;
  const bytes = Buffer.from('same flyer');
  const services: AttachmentServices = { cache: memoryCache(),
    async download() { downloads++; return bytes; },
    async process() { processed++; return { hash: createHash('sha256').update(bytes).digest('hex'), text, method: 'ocr', mime: 'image/png', pages: 1, width: 700, height: 1000 }; } };
  return { services, counts: () => ({ downloads, processed }) };
}
const extract = async (i: typeof input) => extractWithRules(i);

test('complete email gates all attachment calls, including low confidence alone', async () => {
  assert.equal(needsAttachments(complete), false);
  const mock = mockServices();
  const result = await enrichAttachments(input, complete, mock.services, extractWithRulesAsync);
  assert.equal(result, complete);
  assert.deepEqual(mock.counts(), { downloads: 0, processed: 0 });
  assert.equal(needsAttachments({ ...complete, events: complete.events.map(e => ({ ...e, confidence: 0.2 })) }), false);
});
async function extractWithRulesAsync(i: Parameters<typeof extractWithRules>[0]) { return extractWithRules(i); }

test('flyer-only announcement recovers events, provenance and host without exposing a URL', async () => {
  const mock = mockServices();
  assert.equal(empty.events.length, 0);
  const result = await enrichAttachments(input, empty, mock.services, extractWithRulesAsync);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].hostOrganizationId, 'host');
  assert.equal(result.events[0].flyer?.requiresHosting, true);
  assert.ok(result.events[0].attachmentEvidence?.[0].fields.includes('startsAt'));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|lists\.princeton/);
});

test('flyer OCR with only a clock time cannot invent an event on the send day', async () => {
  const mock = mockServices('Join us for a talk at 3pm in Frist MPR.');
  const result = await enrichAttachments(input, empty, mock.services, extractWithRulesAsync);
  assert.equal(result.events.length, 0);
  assert.ok(result.notes.some(note => note.includes('no reliable event day')));
});

test('fills missing location, preserves explicit email time and records conflict', async () => {
  const partial = { ...complete, events: complete.events.map(e => ({ ...e, locationText: null, locationId: null, locationName: null, online: false, publishable: false })) };
  const mock = mockServices('Join our talk tonight at 8pm in McCosh 50.');
  const result = await enrichAttachments(input, partial, mock.services, extractWithRulesAsync);
  assert.equal(result.events[0].startsAt, complete.events[0].startsAt);
  assert.equal(result.events[0].locationId, 'mccosh-hall');
  assert.ok(result.notes.some(n => n.includes('conflicting')));
  assert.equal(result.events[0].publishable, false, 'conflicting source details require review');
  assert.equal(result.events[0].hostOrganizationId, 'host');
});

test('same URL skips download; different locators with identical content skip OCR', async () => {
  const mock = mockServices();
  await enrichAttachments(input, empty, mock.services, extractWithRulesAsync);
  await enrichAttachments(input, empty, mock.services, extractWithRulesAsync);
  await enrichAttachments({ ...input, attachments: [{ ...ref, url: ref.url.replace('A3=1', 'A3=2') }] }, empty, mock.services, extractWithRulesAsync);
  assert.deepEqual(mock.counts(), { downloads: 2, processed: 1 });
});

test('concurrent requests share cached work within a cache scope', async () => {
  const mock = mockServices();
  await Promise.all([enrichAttachments(input, empty, mock.services, extractWithRulesAsync), enrichAttachments(input, empty, mock.services, extractWithRulesAsync)]);
  assert.equal(mock.counts().processed, 1);
});

test('cached text resolves relative dates and hosts per email', async () => {
  const mock = mockServices();
  const a = await enrichAttachments(input, empty, mock.services, extractWithRulesAsync);
  const b = await enrichAttachments({ ...input, sentAt: new Date('2026-09-29T14:00:00Z'), organizationId: 'other' }, empty, mock.services, extractWithRulesAsync);
  assert.notEqual(a.events[0].startsAt, b.events[0].startsAt);
  assert.equal(b.events[0].hostOrganizationId, 'other');
});

test('download failures preserve email extraction without leaking errors', async () => {
  const mock = mockServices();
  mock.services.download = async () => { throw new Error('X=PRIVATE'); };
  const result = await enrichAttachments(input, empty, mock.services, extractWithRulesAsync);
  assert.equal(result.events.length, 0);
  assert.match(result.notes.at(-1)!, /failed/);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('file selection rejects external origins, decorations, unsupported types and caps count', () => {
  const refs = attachmentRefs([ref, { ...ref, url: 'http://127.0.0.1/secret' }, { ...ref, name: 'logo.png' },
    { ...ref, url: ref.url.replace('image/png', 'image/svg+xml') }, ...Array.from({ length: 10 }, () => ref)]);
  assert.equal(refs.length, LIMITS.files);
  assert.ok(refs.every(r => !r.url.includes('PRIVATE') && r.url.includes('P=123')));
});

test('size overflow does not reach parser', async () => {
  const mock = mockServices();
  mock.services.download = async () => Buffer.alloc(LIMITS.fileBytes + 1);
  const result = await enrichAttachments(input, empty, mock.services, extractWithRulesAsync);
  assert.equal(mock.counts().processed, 0);
  assert.match(result.notes.at(-1)!, /exceeded limits/);
});

test('attachment deadline bounds a stalled downloader and preserves the base result', async () => {
  const mock = mockServices();
  mock.services.download = () => new Promise(() => {});
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20);
  try {
    const result = await enrichAttachments(input, empty, mock.services, extractWithRulesAsync, { signal: controller.signal });
    assert.equal(result.events.length, 0);
    assert.ok(result.notes.some(n => n.includes('deadline')));
  } finally { clearTimeout(timer); }
});

test('ambiguous multi-event email does not splice flyer details', async () => {
  const base = { ...complete, events: [complete.events[0], complete.events[0]].map(e => ({ ...e, locationText: null, online: false })) };
  const result = await enrichAttachments(input, base, mockServices().services, extractWithRulesAsync);
  assert.ok(result.events.every(e => e.locationText === null));
  assert.ok(result.notes.some(n => n.includes('ambiguous')));
});

test('analyze forwards explicit metadata and keeps sender attribution', async () => {
  const result = await analyzeEmail({ subject: 'Campus talk', body: 'See flyer', sentAt: sentAt.toISOString(),
    senderName: 'Original sender', senderEmail: 'original@princeton.edu', attachments: [{ url: ref.url, type: 'image/png' }] }, { attachments: mockServices().services });
  assert.equal(result.sender.name, 'Original sender');
  assert.equal(result.extraction.events.length, 1);
  assert.equal(result.extraction.events[0].attachmentEvidence?.length, 1);
});

test('Jev text and image requests use documented fields, headers, and validate answers', async () => {
  for (const images of [undefined, [Buffer.from('png bytes')]]) {
    const mockFetch = async (url: string | URL | Request, init?: RequestInit) => {
      assert.equal(url, 'https://api.typesafe.ai/v1/systemone');
      const body = JSON.parse(String(init?.body));
      assert.equal(body.questions.field_0.type, 'choice');
      assert.equal(body.questions.field_0.criteria.v0, 'McCosh 50');
      assert.equal((init?.headers as Record<string, string>)['TypeSafe-Danger-Zone-Images'], images ? 'true' : undefined);
      assert.equal(!!body.assets, !!images);
      return Response.json({ model: 'jev-1.14.0', answers: { field_0: { type: 'choice', choice: 'v0', confidence: 0.9 } }, usage: { input_tokens: 100, output_tokens: 5 } });
    };
    const result = await compareWithJev({ images, text: 'McCosh 50', subject: 'Talk', sentAt: sentAt.toISOString(), fields: { locationText: ['McCosh 50'] } }, { key: 'fake-test-key', fetch: mockFetch as typeof fetch });
    assert.equal(result.fields.locationText, 'McCosh 50');
    assert.equal(result.usage.input_tokens, 100);
  }
  await assert.rejects(compareWithJev({ text: 'x', subject: 'x', sentAt: sentAt.toISOString(), fields: { title: ['x'] } },
    { key: 'fake', fetch: (async () => new Response('PRIVATE', { status: 429 })) as typeof fetch }), /Jev HTTP 429/);
});

test('attachment download rejects redirects, oversized streams, and external URLs without leaking auth', async t => {
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, init?: RequestInit) => {
    requests++;
    if (init?.method === 'POST') return new Response('X=ABCDEF0123456789', { headers: { 'Set-Cookie': 'WALOGIN=fake; Path=/' } });
    assert.equal(init?.redirect, 'manual');
    return new Response(null, { status: 302, headers: { Location: 'https://evil.invalid/?X=PRIVATE' } });
  });
  const client = new ListservClient('fake@example.com', 'fake-password', 0);
  await assert.rejects(client.downloadAttachment('https://evil.invalid/a', AbortSignal.timeout(1000)), /Unsupported/);
  assert.equal(requests, 0);
  await assert.rejects(client.downloadAttachment(ref.url, AbortSignal.timeout(1000)), /Attachment download failed/);
  assert.equal(requests, 2);
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(20)));
  await assert.rejects(client.downloadAttachment(ref.url, AbortSignal.timeout(1000), 10), /exceeded limits/);
});

test('attachment download renews expired login and retains offset without original session', async t => {
  let logins = 0, downloads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { logins++; return new Response('X=ABCDEF0123456789', { headers: { 'Set-Cookie': 'WALOGIN=fake' } }); }
    assert.match(url, /P=123/);
    assert.doesNotMatch(url, /PRIVATE/);
    downloads++;
    return downloads === 1 ? new Response('<html>Login Required</html>', { headers: { 'Content-Type': 'text/html' } }) : new Response('binary');
  });
  const value = await new ListservClient('fake@example.com', 'fake', 0).downloadAttachment(ref.url, AbortSignal.timeout(1000));
  assert.equal(value.toString(), 'binary');
  assert.equal(logins, 2);
});

test('LISTSERV sessions are removed from raw HTML and plain text before storage', () => {
  const safe = stripListservSessions(`<img src="${ref.url}"> ${ref.url}`);
  assert.doesNotMatch(safe, /PRIVATE/);
  assert.match(safe, /P=123/);
});

test('attachment configuration participates in full extraction version', async t => {
  const prior = process.env.ATTACHMENT_EXTRACTION;
  t.after(() => { if (prior === undefined) delete process.env.ATTACHMENT_EXTRACTION; else process.env.ATTACHMENT_EXTRACTION = prior; });
  process.env.ATTACHMENT_EXTRACTION = 'off';
  const off = extractionVersion();
  process.env.ATTACHMENT_EXTRACTION = 'local';
  assert.notEqual(extractionVersion(), off);
  process.env.ATTACHMENT_EXTRACTION = 'off';
  assert.equal((await extractEvents(input)).events.length, 0);
});
void extract;
