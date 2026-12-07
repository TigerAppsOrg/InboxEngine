/** Integration test; runs only when TEST_DATABASE_URL points at a disposable database. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';

const url = process.env.TEST_DATABASE_URL;

test('ingest merges residential cross-posts and extracts once', { skip: !url }, async () => {
  process.env.DATABASE_URL = url;
  const { db, migrate, closeDb } = await import('../src/store/db.ts');
  const { ingestMessage } = await import('../src/pipeline.ts');
  const sql = db();
  await sql`DROP SCHEMA public CASCADE; CREATE SCHEMA public`.simple();
  await migrate(sql);
  const headers = {
    identityFields: ['A <a@princeton.edu>', '', 'Study break', '2026-09-28T14:00:00.000Z'] as [string, string, string, string],
    rfcMessageId: 'x1@princeton.edu',
    recipientLists: ['BUTLERBUZZ', 'WHITMANWIRE'],
    headersComplete: true
  };
  const base = {
    subject: 'Free boba study break tonight',
    authorName: 'A',
    authorEmail: 'a@princeton.edu',
    sentAt: new Date('2026-09-28T14:00:00Z'),
    bodyHtml: '<p>Free boba tonight at 9pm in Frist MPR!</p>',
    complete: true,
    headers
  };
  const now = new Date('2026-09-28T15:00:00Z');
  let calls = 0;
  const { extractWithRules } = await import('../src/events/index.ts');
  const extractor = async (input: Parameters<typeof extractWithRules>[0]) => (calls++, extractWithRules(input));
  const a = await ingestMessage(sql, { ...base, listserv: 'WHITMANWIRE', archiveId: 'w1' }, { now, extractor });
  const b = await ingestMessage(sql, { ...base, listserv: 'BUTLERBUZZ', archiveId: 'b1' }, { now, extractor });
  assert.equal(b.canonicalId, a.id);
  assert.equal(calls, 1, 'a cross-posted copy must not re-run extraction');
  const events = await sql`SELECT * FROM events WHERE status = 'active'`;
  assert.equal(events.length, 1);
  assert.equal(events[0].locationId, 'frist-campus-center');
  const lists = await sql`SELECT listserv FROM message_lists WHERE message_id = ${a.id} ORDER BY 1`;
  assert.deepEqual(lists.map((l) => l.listserv), ['BUTLERBUZZ', 'WHITMANWIRE']);
  // Re-ingesting a preview never downgrades the full body.
  await ingestMessage(sql, { ...base, listserv: 'WHITMANWIRE', archiveId: 'w1', bodyHtml: '<p>Free boba…</p>', complete: false }, { now });
  const [row] = await sql`SELECT complete, body_text FROM messages WHERE id = ${a.id}`;
  assert.ok(row.complete && String(row.bodyText).includes('Frist MPR'));
  await closeDb();
});
void postgres;

test('attachment extraction is canonical, cached across flyers, recent-only, and additive in event payloads', { skip: !url }, async () => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts');
  const { ingestMessage } = await import('../src/pipeline.ts');
  const { databaseCache } = await import('../src/attachments/cache.ts');
  const { createHash } = await import('node:crypto');
  const { listEvents, eventChanges } = await import('../src/queries.ts');
  const sql = db();
  const bytes = Buffer.from('identical flyer bytes');
  let downloads = 0, processed = 0;
  const services: import('../src/attachments/types.ts').AttachmentServices = {
    cache: databaseCache(sql),
    async download() { downloads++; return bytes; },
    async process() { processed++; return { hash: createHash('sha256').update(bytes).digest('hex'), text: 'Join our campus talk tonight at 9pm in Frist MPR.',
      method: 'ocr', mime: 'image/png', pages: 1, width: 700, height: 1000 }; }
  };
  const raw = { subject: 'Campus talk flyer', authorName: 'Actual sender', authorEmail: 's@princeton.edu',
    sentAt: new Date('2026-09-28T14:00:00Z'), bodyHtml: '<p>See attached flyer.</p>', complete: true,
    attachments: [{ url: 'https://lists.princeton.edu/cgi-bin/wa?A3=flyer&P=123&T=image/png&X=PRIVATE&Y=PRIVATE', type: 'image/png' }],
    headers: { identityFields: ['S <s@princeton.edu>', '', 'Campus talk flyer', '2026-09-28T14:00:00Z'] as [string, string, string, string],
      rfcMessageId: 'attachment-crosspost@princeton.edu', recipientLists: ['WHITMANWIRE', 'BUTLERBUZZ'], headersComplete: true } };
  const options = { now: new Date('2026-09-28T15:00:00Z'), attachments: services };
  try {
    const first = await ingestMessage(sql, { ...raw, listserv: 'WHITMANWIRE', archiveId: 'attach1' }, options);
    const copy = await ingestMessage(sql, { ...raw, listserv: 'BUTLERBUZZ', archiveId: 'attach2' }, options);
    assert.equal(first.events, 1);
    assert.equal(copy.canonicalId, first.id);
    assert.equal(downloads, 1, 'deduplicated copy must not download');
    assert.equal(processed, 1);
    const repeated = await ingestMessage(sql, { ...raw, listserv: 'WHITMANWIRE', archiveId: 'attach1' }, options);
    assert.equal(repeated.extracted, false, 'JSONB object key order must not cause a repeat extraction');
    assert.equal(downloads, 1);
    const payload = (await listEvents(sql, { from: '2026-09-28', query: 'Campus talk flyer' })).results.find(e => e.source.messageId === first.id)!;
    assert.ok(payload.attachmentEvidence.length);
    assert.equal(payload.flyer?.requiresHosting, true);
    assert.equal(payload.imageUrl, null);
    assert.equal(payload.source.sender, 'Actual sender');
    assert.ok((await eventChanges(sql, 0)).changes.some(e => e.id === payload.id && e.attachmentEvidence.length));
    assert.doesNotMatch(JSON.stringify(await sql`SELECT media, body_html FROM messages WHERE id = ${first.id}`), /PRIVATE/);
    const [cacheRow] = await sql`SELECT count(*) FROM attachment_cache`;
    assert.ok(Number(cacheRow.count) >= 2);
    // A distinct locator still reuses the content hash cache from Postgres.
    await ingestMessage(sql, { ...raw, headers: null, listserv: 'FREEFOOD', archiveId: 'attach3',
      attachments: [{ ...raw.attachments[0], url: raw.attachments[0].url.replace('A3=flyer', 'A3=other') }] }, options);
    assert.equal(processed, 1);
    const calls = downloads;
    await ingestMessage(sql, { ...raw, headers: null, sentAt: new Date('2020-01-01'), listserv: 'FREEFOOD', archiveId: 'old-attachment' }, options);
    assert.equal(downloads, calls);
  } finally { await closeDb(); }
});

test('reminder emails for the same event collapse to the first announcement', { skip: !url }, async () => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts');
  const { ingestMessage } = await import('../src/pipeline.ts');
  const sql = db();
  // markDuplicates intentionally ignores historical events, so keep this fixture recent.
  const day = new Date().toISOString().slice(0, 10);
  const now = new Date(`${day}T15:00:00Z`);
  const mk = (id: string, subject: string, sentAt: string) => ({
    listserv: 'FREEFOOD', archiveId: id, subject, authorName: 'MealMates', authorEmail: 'm@princeton.edu',
    sentAt: new Date(sentAt), bodyHtml: '<p>MealMates dinner tonight at 5:30pm in Whitman College. Free food!</p>', complete: true
  });
  await ingestMessage(sql, mk('r1', 'MealMates Dinner tonight', `${day}T13:00:00Z`), { now });
  await ingestMessage(sql, mk('r2', 'REMINDER: MealMates Dinner tonight', `${day}T14:00:00Z`), { now });
  const active = await sql`SELECT title FROM events WHERE status = 'active' AND title ILIKE '%MealMates%'`;
  const dupes = await sql`SELECT duplicate_of FROM events WHERE status = 'duplicate' AND title ILIKE '%MealMates%'`;
  assert.equal(active.length, 1);
  assert.equal(dupes.length, 1);
  const { listEvents } = await import('../src/queries.ts');
  const [kept] = (await listEvents(sql, { from: `${day}T00:00:00Z`, query: 'MealMates' })).results;
  assert.equal(kept.announcements.emails, 2, 'the reminder counts as a second announcement');
  assert.equal(kept.announcements.firstAnnouncedAt, `${day}T13:00:00.000Z`);
  await closeDb();
});

test('staged selection persists status, caches models, preserves unknown host name and follows canonical deduplication', { skip: !url }, async () => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts');
  const { ingestMessage } = await import('../src/pipeline.ts');
  const { artifactCache } = await import('../src/attachments/artifact-cache.ts');
  const { selectionFixture, selectionRef } = await import('./helpers/selection.ts');
  const { listEvents, readMessages, messageChanges } = await import('../src/queries.ts');
  const sql = db();
  const fixture = selectionFixture([0.01, 0.01, 0.01, 0.95]);
  fixture.services.selection!.cache = artifactCache(sql);
  const raw = { subject: 'New workshop flyer', authorName: 'Actual source', authorEmail: 'source@example.org',
    sentAt: new Date('2026-11-30T20:00:00Z'), bodyHtml: '<p>See attached flyer.</p>', complete: true,
    attachments: [0, 1, 2, 3].map(i => ({ url: selectionRef(i).url, type: 'image/png' })),
    headers: { identityFields: ['S <s@example.org>', '', 'New workshop flyer', '2026-11-30T20:00:00Z'] as [string, string, string, string],
      rfcMessageId: 'staged-canonical@example.org', recipientLists: ['WHITMANWIRE', 'BUTLERBUZZ'], headersComplete: true } };
  const options = { now: new Date('2026-12-01T20:00:00Z'), attachments: fixture.services };
  try {
    const first = await ingestMessage(sql, { ...raw, listserv: 'WHITMANWIRE', archiveId: 'staged1' }, options);
    const copy = await ingestMessage(sql, { ...raw, listserv: 'BUTLERBUZZ', archiveId: 'staged2' }, options);
    assert.equal(copy.canonicalId, first.id);
    assert.equal(first.events, 1);
    assert.equal(fixture.calls.extractions, 1);
    assert.equal(fixture.calls.selections, 4);
    const [message] = await readMessages(sql, [first.id]);
    assert.equal(message.attachmentProcessing?.extractionProvider, 'stand-in');
    assert.equal(message.attachmentProcessing?.status, 'complete');
    assert.ok((await messageChanges(sql, 0)).changes.some(m => m.id === first.id && m.attachmentProcessing?.status === 'complete'));
    const event = (await listEvents(sql, { from: '2026-11-30', query: 'Campus workshop' })).results.find(e => e.source.messageId === first.id)!;
    assert.equal(event.hostName, 'Attachment host');
    assert.equal(event.source.sender, 'Actual source');
    assert.equal(event.imageUrl, null);
    assert.equal(event.attachmentEvidence[0].provider, 'stand-in');
    // A separate message with identical context/content reuses persisted model outcomes.
    await ingestMessage(sql, { ...raw, headers: null, listserv: 'FREEFOOD', archiveId: 'staged3' }, options);
    assert.equal(fixture.calls.extractions, 1);
  } finally { await closeDb(); }
});
