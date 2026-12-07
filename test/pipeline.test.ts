/** Integration test; runs only when TEST_DATABASE_URL points at a disposable database. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';

const url = process.env.TEST_DATABASE_URL;
// Integration tests must never enable real publishing from an inherited environment.
process.env.FLYER_PREVIEWS = 'false';
process.env.EVENT_EXTRACTOR = 'rules';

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

test('reminder emails for the same event collapse to the first announcement', { skip: !url }, async () => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts');
  const { ingestMessage } = await import('../src/pipeline.ts');
  const sql = db();
  // Duplicate collapsing only considers events that haven't ended (it compares with the database's
  // real clock), so the emails are sent a week from today: 13:00 and 14:00 UTC are morning in
  // Princeton, and "tonight at 5:30pm" is that evening.
  const day = new Date();
  day.setUTCDate(day.getUTCDate() + 7);
  const at = (time: string) => `${day.toISOString().slice(0, 10)}T${time}Z`;
  const now = new Date(at('15:00:00'));
  const mk = (id: string, subject: string, sentAt: string) => ({
    listserv: 'FREEFOOD', archiveId: id, subject, authorName: 'MealMates', authorEmail: 'm@princeton.edu',
    sentAt: new Date(sentAt), bodyHtml: '<p>MealMates dinner tonight at 5:30pm in Whitman College. Free food!</p>', complete: true
  });
  await ingestMessage(sql, mk('r1', 'MealMates Dinner tonight', at('13:00:00')), { now });
  await ingestMessage(sql, mk('r2', 'REMINDER: MealMates Dinner tonight', at('14:00:00')), { now });
  const active = await sql`SELECT title FROM events WHERE status = 'active' AND title ILIKE '%MealMates%'`;
  const dupes = await sql`SELECT duplicate_of FROM events WHERE status = 'duplicate' AND title ILIKE '%MealMates%'`;
  assert.equal(active.length, 1);
  assert.equal(dupes.length, 1);
  const { listEvents } = await import('../src/queries.ts');
  const [kept] = (await listEvents(sql, { from: at('00:00:00'), query: 'MealMates' })).results;
  assert.equal(kept.announcements.emails, 2, 'the reminder counts as a second announcement');
  assert.equal(kept.announcements.firstAnnouncedAt, at('13:00:00.000'));
  await closeDb();
});

test('events expose the full email body as their description', { skip: !url }, async () => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts');
  const { ingestMessage } = await import('../src/pipeline.ts');
  const { listEvents } = await import('../src/queries.ts');
  const sql = db();
  const now = new Date('2026-09-28T15:00:00Z');
  const paragraphs = [
    'TLDR: Dinner with Professor Link (CBE Department) @ the CJL. October 1, 6 PM. BE THERE OR BE SQUARE!',
    'Welcome back Tigers!',
    'We are the Princeton Biomedical Engineering Society (PBMES), and we would like to welcome everyone back to campus with a faculty dinner with Professor Link of the CBE Department!',
    'On Thursday, October 1, at the Center for Jewish Life, we will have the privilege of grabbing a meal with and chatting with Professor Link, who does fascinating research on peptide and protein engineering here at Princeton! Come ask him about bioorthogonal chemistry!',
    'Come chat about his work and learn a thing or two... or more!',
    'Interested? RSVP at THIS LINK or scan the QR code of the flyer below.',
    'EXCITED TO SEE YOU THERE!',
    '–PBMES'
  ];
  await ingestMessage(sql, {
    listserv: 'FREEFOOD', archiveId: 'd1', subject: 'HAVE DINNER WITH A CBE PROFESSOR!', authorName: 'PBMES', authorEmail: 'p@princeton.edu',
    sentAt: new Date('2026-09-28T14:00:00Z'), bodyHtml: paragraphs.map((p) => `<p>${p}</p>`).join(''), complete: true
  }, { now });
  const [event] = (await listEvents(sql, { from: '2026-09-28T00:00:00Z', query: 'CBE PROFESSOR' })).results;
  assert.ok(event, 'the dinner is extracted');
  assert.ok(!event.summary.includes('Interested?'), 'the summary stays short');
  assert.ok(event.description.includes('Come chat about his work'));
  assert.ok(event.description.endsWith('scan the QR code of the flyer below.'), 'the sign-off is removed');
  await closeDb();
});

test('flyer forwarding preserves event facts, updates change feeds, deduplicates cross-posts and retries failures', { skip: !url }, async t => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts');
  t.after(closeDb);
  const { ingestMessage } = await import('../src/pipeline.ts');
  const { forwardFlyer } = await import('../src/flyers/forward.ts');
  const { eventChanges } = await import('../src/queries.ts');
  const { extractWithRules } = await import('../src/events/index.ts');
  const sql = db();
  const saved = new Map<string, import('../src/flyers/types.ts').PublishedPreview>();
  let downloads = 0, uploads = 0, extractions = 0;
  const services: import('../src/flyers/types.ts').PreviewServices = { scope: 'integration',
    cache: { get: async k => structuredClone(saved.get(k) ?? null), set: async (k,v) => { saved.set(k,structuredClone(v)); } },
    download: async ref => { downloads++; assert.ok(!ref.url.includes('PRIVATE')); assert.ok(ref.url.includes('P=123')); return Buffer.from('same-flyer'); },
    prepare: async () => ({ bytes: Buffer.from('webp'), width: 800, height: 1200, mime: 'image/png' }),
    upload: async (_, hash) => { uploads++; return `https://images.example.org/${hash}.webp`; }
  };
  const base = { subject: 'Forwarding fixture free boba study break tonight', authorName: 'Original Sender', authorEmail: 'sender@princeton.edu',
    sentAt: new Date('2026-09-28T14:00:00Z'), bodyHtml: '<p>Free boba tonight at 9pm in Frist MPR!</p>', complete: true,
    headers: { identityFields: ['Sender','','Forwarding','date'] as [string,string,string,string], rfcMessageId: 'forwarding-only@test', recipientLists: ['BUTLERBUZZ','WHITMANWIRE'], headersComplete: true },
    attachments: [{ url: 'https://lists.princeton.edu/cgi-bin/wa?A3=forward&P=123&T=image/png&N=flyer.png&X=PRIVATE&Y=PRIVATE', type: 'image/png' }] };
  const options = { now: new Date('2026-09-28T15:00:00Z'), previews: services,
    extractor: async (input: Parameters<typeof extractWithRules>[0]) => { extractions++; return extractWithRules(input); } };
  const result = await ingestMessage(sql, { ...base, listserv: 'WHITMANWIRE', archiveId: 'forward-a' }, options);
  const [event] = await sql`SELECT * FROM events WHERE message_id = ${result.id}`;
  assert.ok(event.publishable); assert.match(String(event.imageUrl), /^https:\/\/images.example.org\//);
  assert.equal(event.locationId, 'frist-campus-center'); assert.equal(event.startsAt instanceof Date ? event.startsAt.toISOString() : String(event.startsAt), '2026-09-29T01:00:00.000Z');
  const same = await ingestMessage(sql, { ...base, listserv: 'BUTLERBUZZ', archiveId: 'forward-b' }, options);
  assert.equal(same.canonicalId, result.id); assert.equal(downloads,1); assert.equal(uploads,1); assert.equal(extractions,1);
  await ingestMessage(sql, { ...base, listserv: 'WHITMANWIRE', archiveId: 'forward-a' }, options);
  assert.equal(extractions,1, 'unchanged canonical mail does not extract again'); assert.equal(downloads,1);
  const changes = await eventChanges(sql, Number(event.revision)-1, 1000);
  assert.equal(changes.changes.find(e => e.id === event.id)?.imageUrl, event.imageUrl);
  const [message] = await sql`SELECT media, body_html, flyer_preview_status FROM messages WHERE id = ${result.id}`;
  assert.ok(!JSON.stringify(message).includes('PRIVATE')); assert.equal(message.flyerPreviewStatus, 'ready');
  // A separate email with the same source content reuses preparation/upload after downloading.
  const other = { ...base, headers: null, subject: 'Separate forwarding event', listserv: 'FREEFOOD', archiveId: 'forward-c',
    attachments: [{ url: base.attachments[0].url.replace('A3=forward','A3=other'), type: 'image/png' }] };
  const next = await ingestMessage(sql, other, options); assert.equal(downloads,2); assert.equal(uploads,1);
  // Changed metadata plus a failed download leaves the existing event and image intact.
  const fail = { ...services, scope: 'failed-storage', download: async () => { throw new Error('X=PRIVATE'); } };
  await sql`UPDATE messages SET flyer_preview_key = NULL WHERE id = ${next.id}`;
  await forwardFlyer(sql, next.id, fail);
  const [failed] = await sql`SELECT flyer_preview_status FROM messages WHERE id = ${next.id}`;
  assert.equal(failed.flyerPreviewStatus,'failed');
  const [kept] = await sql`SELECT image_url, title FROM events WHERE message_id = ${next.id}`;
  assert.ok(kept.imageUrl); assert.equal(kept.title,'Separate forwarding event');
  await sql`UPDATE messages SET flyer_preview_at = now() - interval '2 hours' WHERE id = ${next.id}`;
  await forwardFlyer(sql, next.id, services);
  const [retried] = await sql`SELECT flyer_preview_status FROM messages WHERE id = ${next.id}`;
  assert.equal(retried.flyerPreviewStatus,'ready');
  // Removing the attachment clears only the URL managed by this feature and emits a new revision.
  const before = Number(event.revision);
  const beforeRemovalExtractions = extractions;
  await ingestMessage(sql, { ...base, attachments: [], listserv: 'WHITMANWIRE', archiveId: 'forward-a' }, options);
  const [removed] = await sql`SELECT image_url, revision FROM events WHERE id = ${String(event.id)}`;
  assert.equal(removed.imageUrl,null); assert.ok(Number(removed.revision)>before);
  assert.equal(extractions, beforeRemovalExtractions, 'attachment-only changes do not rerun event extraction');
  await closeDb();
});

test('forwarding discards results when media changes during processing and skips ambiguous or incomplete events', { skip: !url }, async t => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts'); t.after(closeDb);
  const { ingestMessage, saveExtraction } = await import('../src/pipeline.ts');
  const { forwardFlyer } = await import('../src/flyers/forward.ts');
  const { extractWithRules } = await import('../src/events/index.ts');
  const sql = db();
  const sentAt = new Date('2026-09-28T14:00:00Z'); const now = new Date('2026-09-28T15:00:00Z');
  const body = 'Free boba tonight at 9pm in Frist MPR!';
  const result = await ingestMessage(sql, { listserv: 'FREEFOOD', archiveId: 'review-race', subject: 'Review race boba event',
    authorName: 'Sender', authorEmail: 's@princeton.edu', sentAt, bodyHtml: `<p>${body}</p>`, complete: true,
    attachments: [{ url: 'https://lists.princeton.edu/cgi-bin/wa?A3=race&P=1&T=image/png', type: 'image/png' }] }, { now });
  const before = (await sql`SELECT * FROM events WHERE message_id = ${result.id}`)[0];
  let downloads = 0;
  const services: import('../src/flyers/types.ts').PreviewServices = { scope: 'race',
    cache: { get: async () => null, set: async () => {} },
    download: async () => { downloads++; return Buffer.from('input'); },
    prepare: async () => ({ bytes: Buffer.from('webp'), width: 800, height: 1200, mime: 'image/png' }),
    upload: async () => {
      // Simulate a second ingestion removing the attachment before this job finishes.
      await sql`UPDATE messages SET media = '[]'::jsonb WHERE id = ${result.id}`;
      return 'https://images.example.org/stale.webp';
    }
  };
  await forwardFlyer(sql, result.id, services);
  const [after] = await sql`SELECT * FROM events WHERE message_id = ${result.id}`;
  assert.equal(after.imageUrl, null); assert.equal(after.revision, before.revision);
  const [message] = await sql`SELECT flyer_preview_status FROM messages WHERE id = ${result.id}`;
  assert.equal(message.flyerPreviewStatus, null, 'stale outcomes do not become terminal message state');
  const rules = extractWithRules({ subject: 'Review race boba event', body, sentAt });
  await sql`UPDATE messages SET media = ${sql.json([{ id: 'a', url: 'https://lists.princeton.edu/cgi-bin/wa?A3=race&P=1&T=image/png', name: 'flyer.png', alt: '', kind: 'image' }])} WHERE id = ${result.id}`;
  await saveExtraction(sql, result.id, { ...rules, events: [...rules.events, ...rules.events] });
  const initialDownloads = downloads;
  await forwardFlyer(sql, result.id, services);
  assert.equal(downloads, initialDownloads, 'multi-event associations abstain before downloading');
  const [ambiguous] = await sql`SELECT flyer_preview_status FROM messages WHERE id = ${result.id}`;
  assert.equal(ambiguous.flyerPreviewStatus, 'ambiguous');
  await sql`UPDATE events SET publishable = false WHERE message_id = ${result.id}`;
  await forwardFlyer(sql, result.id, services); assert.equal(downloads, initialDownloads);
  await forwardFlyer(sql, result.id); assert.equal(downloads, initialDownloads, 'disabled runtime does not publish');
});

test('private Postgres preview cache survives new service instances, expires aliases and prunes old entries', { skip: !url }, async t => {
  process.env.DATABASE_URL = url;
  const { db, closeDb } = await import('../src/store/db.ts'); t.after(closeDb);
  const { postgresPreviewCache } = await import('../src/flyers/runtime.ts');
  const sql = db(); const cache = postgresPreviewCache(sql);
  const value = { url: 'https://images.example.org/cache.webp', hash: 'a'.repeat(64), width: 800, height: 1200 };
  await cache.set('url:review', value); await cache.set('content:review', value);
  assert.deepEqual(await postgresPreviewCache(sql).get('url:review'), value);
  const rows = await sql`SELECT key, extract(epoch FROM expires_at - now()) AS seconds FROM flyer_preview_cache WHERE key IN ('url:review','content:review')`;
  assert.ok(Number(rows.find(r => r.key === 'url:review')?.seconds) <= 3600);
  assert.ok(Number(rows.find(r => r.key === 'content:review')?.seconds) > 29 * 86400);
  await sql`UPDATE flyer_preview_cache SET expires_at = now() - interval '1 second' WHERE key = 'url:review'`;
  assert.equal(await cache.get('url:review'), null);
  await cache.set('content:another', value);
  const expired = await sql`SELECT key FROM flyer_preview_cache WHERE key = 'url:review'`;
  assert.equal(expired.length, 0);
  await sql`INSERT INTO flyer_preview_cache (key,value,expires_at) SELECT 'review-limit-' || n, ${sql.json(value)}, now() + interval '1 day' FROM generate_series(1,5001) AS n`;
  await cache.set('content:last', value);
  const [count] = await sql`SELECT count(*) AS n FROM flyer_preview_cache`;
  assert.equal(Number(count.n), 5000);
});
