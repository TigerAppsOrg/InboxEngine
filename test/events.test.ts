import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractWithRules, resolveLocation, campusLocalToUtc, cleanTitle } from '../src/events/index.ts';
import { mapMpuItem, seriesKey, withoutGenericImages } from '../src/sources/mpu-events.ts';

const sentAt = new Date('2026-09-28T14:00:00Z'); // Monday 10:00 ET

test('venue phrases resolve with rooms', () => {
  assert.equal(resolveLocation('McCosh 50')?.location.name, 'McCosh Hall');
  assert.equal(resolveLocation('McCosh 50')?.room, '50');
  assert.equal(resolveLocation('Frist MPR')?.location.id, 'frist-campus-center');
  assert.equal(resolveLocation('the E-Quad')?.location.id, 'engineering-quadrangle');
  assert.equal(resolveLocation('Zoom')?.location.id, 'online');
  assert.equal(resolveLocation('somewhere nice'), null);
});

test('campus local time converts across DST', () => {
  assert.equal(campusLocalToUtc('2026-09-30T16:30')!.toISOString(), '2026-09-30T20:30:00.000Z');
  assert.equal(campusLocalToUtc('2026-12-01T16:30')!.toISOString(), '2026-12-01T21:30:00.000Z');
});

test('labeled talk is a complete, publishable event', () => {
  const r = extractWithRules({ subject: 'Talk: The Future of AI', body: 'When: Wednesday 4:30-6pm\nWhere: McCosh 50\nSpeaker: Prof. X', sentAt });
  const e = r.events[0];
  assert.ok(r.isEventAnnouncement && e.publishable);
  assert.equal(e.startsAt, '2026-09-30T20:30:00.000Z');
  assert.equal(e.endsAt, '2026-09-30T22:00:00.000Z');
  assert.equal(e.locationName, 'McCosh Hall');
});

test('bare 5:30 means evening', () => {
  const r = extractWithRules({ subject: 'This Monday 5:30 - Dinner and conversation', body: 'Join us in Whitman College for dinner.', sentAt: new Date('2026-09-27T14:00:00Z') });
  assert.equal(r.events[0]?.startsAt, '2026-09-28T21:30:00.000Z');
});

test('explicit future dates anchor separately parsed clock times instead of the send day', () => {
  const sentAt = new Date('2026-11-30T19:36:00Z');
  const concert = extractWithRules({ subject: 'Ensemble concert this Wednesday',
    body: 'Join our concert! Wednesday, Dec 2 @ 8 PM | Richardson Auditorium', sentAt });
  assert.equal(concert.events[0]?.startsAt, '2026-12-03T01:00:00.000Z');
  assert.equal(concert.events[0]?.locationName, 'Richardson Auditorium');
  const workshop = extractWithRules({ subject: 'Cooking workshop',
    body: 'This Saturday we are having a workshop! Join us in Maple Community Kitchen at 3:00pm.', sentAt });
  assert.equal(workshop.events[0]?.startsAt, '2026-12-05T20:00:00.000Z');
  assert.equal(workshop.events[0]?.locationText, 'Maple Community Kitchen');
  assert.equal(workshop.events[0]?.locationId, null, 'unlisted venue must not invent coordinates');
});

test('multiple separate dates do not borrow an unrelated clock time', () => {
  const result = extractWithRules({ subject: 'Campus talk', body: 'Monday or Tuesday. Time: 3pm.\nWhere: Frist MPR', sentAt });
  assert.ok(!result.events.length || result.events[0].timePrecision === 'date');
});

test('sales, deadlines and applications are not events', () => {
  for (const [subject, body] of [
    ['Selling my desk', 'Pick up at Butler by Friday 5pm'],
    ['DUE IN 24 HOURS: Apply for HackPrinceton!', 'Apply now, applications close tomorrow at 11:59pm'],
    ['[APPLY] Business Today', 'Applications due Sunday 11:59pm in Forbes']
  ]) assert.equal(extractWithRules({ subject, body, sentAt }).isEventAnnouncement, false, subject);
});

test('titles lose list tags and shouty prefixes', () => {
  assert.equal(cleanTitle('[WHITMANWIRE] Fwd: TONIGHT: Free boba'), 'Free boba');
  assert.equal(cleanTitle('[OrangeHat] Mini-CTF Competition THIS Tuesday @4:30 in Frist 207'), 'Mini-CTF Competition');
  assert.equal(cleanTitle('NEWB ARCH TONIGHT (9/26) @ 9 PM in BLAIR ARCH'), 'NEWB ARCH');
  assert.equal(cleanTitle('[POPS] Boris Godunov Screening Oct 1!'), 'Boris Godunov Screening Oct 1');
  assert.equal(cleanTitle('Friday Night Lights'), 'Friday Night Lights');
});

test('official MyPrincetonU items map to authoritative events', () => {
  const e = mapMpuItem({
    eventId: '1', title: 'GBM', groupId: '52941', group: 'ACM', eventStartDateTime: '2026-10-01T19:30:00-04:00',
    eventEndDateTime: '2026-10-01T20:30:00-04:00', eventLocation: 'Friend Center 101', foodProvided: '1',
    fullDescription: '<p>Come!</p>', eventLink: 'https://my.princeton.edu/ACM/rsvp?id=1', eventTopics: 'Social Event'
  })!;
  assert.equal(e.hostOrgId, 'mpu:52941');
  assert.equal(e.locationId, 'friend-center');
  assert.ok(e.freeFood && e.publishable && e.tags.includes('free food'));
  const ongoing = mapMpuItem({ eventId: '2', title: 'Interest list', eventStartDateTime: '2026-06-01T13:00:00-04:00', eventEndDateTime: '2026-12-31T13:00:00-05:00', eventLocation: 'Private Location (sign in to display)' })!;
  assert.equal(ongoing.publishable, false);
  assert.equal(ongoing.locationText, null);
});

test('recurring official events share a series key', () => {
  assert.equal(seriesKey('mpu:1', 'Daily Prayer Monday 9/28'), seriesKey('mpu:1', 'Daily Prayer Tuesday 9/29'));
  assert.notEqual(seriesKey('mpu:1', 'Daily Prayer'), seriesKey('mpu:2', 'Daily Prayer'));
  assert.notEqual(seriesKey('mpu:1', 'Daily Prayer'), seriesKey('mpu:1', 'Spring Formal'));
});

test('platform-default event images are dropped', () => {
  const shared = 'https://my.princeton.edu/upload/x/banner.png';
  const rows = [1, 2, 3, 4, 5].map((i) => ({ imageUrl: shared, hostOrgId: `mpu:${i}` }));
  rows.push({ imageUrl: 'https://my.princeton.edu/upload/x/real.png', hostOrgId: 'mpu:9' });
  const out = withoutGenericImages(rows);
  assert.equal(out.filter((r) => r.imageUrl === shared).length, 0);
  assert.equal(out.at(-1)?.imageUrl, 'https://my.princeton.edu/upload/x/real.png');
});
