import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp, parseTokens } from '../src/server/http.ts';
import { runTool } from '../src/server/mcp.ts';
import { publicEventImage } from '../src/queries.ts';
import type { Sql } from '../src/store/db.ts';

test('HTTP analyze accepts attachment metadata and rejects excessive payloads', async t => {
  const prior = process.env.ATTACHMENT_EXTRACTION;
  process.env.ATTACHMENT_EXTRACTION = 'off';
  t.after(() => { if (prior === undefined) delete process.env.ATTACHMENT_EXTRACTION; else process.env.ATTACHMENT_EXTRACTION = prior; });
  const token = 'test-only-token-with-more-than-24-characters';
  const app = createApp({} as Sql, parseTokens(`test:${token}`));
  const body = { subject: 'Talk', body: 'See flyer', sentAt: '2026-09-28T14:00:00Z',
    attachments: [{ url: 'https://lists.princeton.edu/cgi-bin/wa?A3=1&P=123&T=image/png', type: 'image/png' }] };
  const request = (data: unknown) => app.request('/v1/analyze', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal((await request(body)).status, 200);
  assert.equal((await request({ ...body, attachments: Array.from({ length: 41 }, () => body.attachments[0]) })).status, 400);
  const mcp = await runTool({} as Sql, 'analyze_email', { subject: body.subject, body: body.body, sent_at: body.sentAt, attachments: body.attachments });
  assert.ok(mcp.extraction);
});
test('public image payload never exposes authenticated LISTSERV locators', () => {
  assert.equal(publicEventImage('https://lists.princeton.edu/cgi-bin/wa?A3=1&P=123'), null);
  assert.equal(publicEventImage('https://lists.princeton.edu/cgi-bin/wa?A3=1&X=PRIVATE&Y=PRIVATE'), null);
  assert.equal(publicEventImage('javascript:alert(1)'), null);
  assert.equal(publicEventImage('https://example.org/flyer.jpg'), 'https://example.org/flyer.jpg');
});
