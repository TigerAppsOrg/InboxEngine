import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayText, stripSignOff, messagePreview, readableText, resolveSender, messageId, parseArchiveHeaders, deliveryKey, sameDelivery, cleanMediaUrl } from '../src/core/index.ts';

test('HoagieMail footer is hidden but author signature kept', () => {
  const body = 'Come to our event!\n- Jane\n\nThis email was instantly sent to all college listservs with Hoagie Mail. Email composed by Jane Doe (jdoe@princeton.edu) — if you believe this email is offensive, please report it to hoagie@princeton.edu.';
  assert.equal(displayText(body), 'Come to our event!\n- Jane');
});

test('LISTSERV unsubscribe footer is removed', () => {
  const body = 'Hello\nTo unsubscribe from the WHITMANWIRE list, click the following link: https://lists.princeton.edu/cgi-bin/wa?SUBED1=WHITMANWIRE&A=1';
  assert.equal(displayText(body), 'Hello');
});

test('preview decodes escaped HTML and truncates', () => {
  assert.equal(messagePreview('&lt;p&gt;Hi &amp; welcome&lt;/p&gt;'), 'Hi & welcome');
  assert.ok(messagePreview('x'.repeat(500)).length <= 230);
});

test('readableText prefers HTML and strips notices', () => {
  const html = '<div>This email was sent to you as a subscriber of WHITMANWIRE@princeton.edu. </div><p>Pizza at <b>Frist</b></p>';
  assert.equal(readableText('', html), 'Pizza at Frist');
});

test('HoagieMail relay is never an author', () => {
  const s = resolveSender({ name: 'HoagieMail', email: 'hoagie@princeton.edu', body: 'Email composed by Pat Lee (plee@princeton.edu)' });
  assert.deepEqual([s.name, s.email, s.via, s.attribution], ['Pat Lee', 'plee@princeton.edu', 'HoagieMail', 'hoagiemail-footer']);
  const unknown = resolveSender({ name: 'HoagieMail', email: 'hoagie@princeton.edu', body: 'no footer' });
  assert.equal(unknown.email, '');
});

test('message IDs match TigerInbox (sha256 of LIST:archiveId)', () => {
  assert.equal(messageId('WHITMANWIRE', 'ind2609&L=WHITMANWIRE&P=1'), messageId('WHITMANWIRE', 'ind2609&L=WHITMANWIRE&P=1'));
  assert.match(messageId('FREEFOOD', 'x'), /^[a-f0-9]{24}$/);
  assert.notEqual(messageId('FREEFOOD', 'x'), messageId('WHITMANWIRE', 'x'));
});

test('archive headers yield RFC identity and residential recipients only', () => {
  const page = `<div class="archive"><b>Message-ID:</b>&lt;abc@mail.com&gt;</div><div class="archive"><b>To:</b>WHITMANWIRE@PRINCETON.EDU, BUTLERBUZZ@princeton.edu, FREEFOOD@princeton.edu</div><div class="archive"><b>From:</b>A &lt;a@b.c&gt;</div><div class="archive"><b>Subject:</b>Hi</div><div class="archive"><b>Date:</b>Mon, 28 Sep 2026 10:00:00 -0400</div>`;
  const h = parseArchiveHeaders(page);
  assert.equal(h.rfcMessageId, 'abc@mail.com');
  assert.deepEqual(h.recipientLists, ['BUTLERBUZZ', 'WHITMANWIRE']);
  assert.ok(h.headersComplete);
  const k1 = deliveryKey(h, '<p>Same   body</p>');
  const k2 = deliveryKey(h, '<p>Same body</p>\nTo unsubscribe from the butlerbuzz list, click the following link: <a href="https://lists.princeton.edu/cgi-bin/wa?SUBED1=butlerbuzz&A=1">https://lists.princeton.edu/cgi-bin/wa?SUBED1=butlerbuzz&A=1</a>');
  assert.ok(k1 && k1 === k2, 'footer-only differences share a delivery key');
  assert.ok(sameDelivery({ deliveryKey: k1, date: '2026-09-28T14:00:00Z' }, { deliveryKey: k2, date: '2026-09-28T14:01:30Z' }));
  assert.ok(!sameDelivery({ deliveryKey: k1, date: '2026-09-28T14:00:00Z' }, { deliveryKey: k2, date: '2026-09-28T14:05:00Z' }));
});

test('media URLs drop LISTSERV session params but keep the attachment offset', () => {
  const url = cleanMediaUrl('https://lists.princeton.edu/cgi-bin/wa?A3=ind2609&L=X&P=123&X=SECRET&Y=me@x');
  assert.ok(url && url.includes('P=123') && !url.includes('SECRET') && !url.includes('Y='));
  assert.equal(cleanMediaUrl('javascript:alert(1)'), null);
});

test('closing sign-offs are stripped from the end of an email', () => {
  const pbmes = 'Dinner with Professor Link.\n\n\nInterested? RSVP at THIS LINK.\n\n\nEXCITED TO SEE YOU THERE!\n\n\n–PBMES';
  assert.equal(stripSignOff(pbmes), 'Dinner with Professor Link.\n\n\nInterested? RSVP at THIS LINK.');
  const soma = 'Talk at 5pm.\n\nFeel free to reach out to somabioethics@princeton.edu with any questions!\n\n\nWarmly,\n\nSoma: Princeton Undergraduate Bioethics Collective';
  assert.equal(stripSignOff(soma), 'Talk at 5pm.\n\nFeel free to reach out to somabioethics@princeton.edu with any questions!');
  const verkada = 'Join us for pizza.\n\nLooking forward to seeing everyone there!\n\n\nLucy Chen\n\nVerkada Campus Ambassador';
  assert.equal(stripSignOff(verkada), 'Join us for pizza.');
  // No comma required; any punctuation or emoji; name on the same line.
  for (const closing of ['Best regards\nJane Doe', 'Best!', 'Cheers 🐯', 'See you soon!!', 'Can’t wait to see you all there!\nThe Board', "Can't wait to see y'all", 'Best, Jane', 'Thanks so much.\nACM Officers'])
    assert.equal(stripSignOff(`Event info.\n\n${closing}`), 'Event info.', closing);
});

test('event details and ordinary closing sentences are never stripped', () => {
  for (const body of [
    'Join us!\n\nLocation: Frist 302\nTime: 5–7 PM\nFree boba!',
    'Bring:\n- Laptop\n- Charger',
    'Event info.\nThanks so much for coming out last week to our dinner',
    'Event info.\nThanks, and see you all at dinner in Frist on Friday',
    'Event info.\nBest,\nDinner at 6pm',
    'Event info.\nBest,\nJane (jdoe@princeton.edu)',
    'Event info.\nBest of luck to all applicants',
    'See you there!'
  ])
    assert.equal(stripSignOff(body), body);
});
