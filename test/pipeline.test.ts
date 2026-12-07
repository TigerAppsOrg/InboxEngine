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
