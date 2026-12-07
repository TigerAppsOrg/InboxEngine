import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ListservClient } from '../src/listserv/client.ts';
import { publicEventImage } from '../src/queries.ts';
const locator = 'https://lists.princeton.edu/cgi-bin/wa?A3=1&P=123&T=image/png&X=STALE&Y=STALE&unknown=PRIVATE';
const login = () => new Response('X=ABCDEF0123456789', { headers: { 'Set-Cookie': 'WALOGIN=TEST_COOKIE; Path=/' } });
test('authenticated binary downloads retain offsets, remove stale/unknown parameters, and renew expired sessions', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous; });
  let logins = 0, requests = 0;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'POST') { logins++; return login(); }
    requests++; const parsed = new URL(String(url));
    assert.equal(parsed.searchParams.get('P'),'123'); assert.equal(parsed.searchParams.get('X'),'ABCDEF0123456789');
    assert.equal(parsed.searchParams.get('Y'),'test@example.org'); assert.ok(!String(url).includes('STALE')); assert.ok(!String(url).includes('PRIVATE'));
    assert.equal(init?.redirect,'manual'); assert.equal((init?.headers as Record<string,string>).Cookie,'WALOGIN=TEST_COOKIE');
    return requests === 1 ? new Response('Login Required',{status:403}) : new Response(Buffer.from([137,80,78,71]));
  }) as typeof fetch;
  const result = await new ListservClient('test@example.org','fake-test-password').downloadAttachment(locator,AbortSignal.timeout(1000));
  assert.equal(result.length,4); assert.equal(logins,2); assert.equal(requests,2);
});
test('downloads reject redirects and header/stream overflow without exposing authenticated URLs', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous; });
  for (const response of [() => new Response(null,{status:302,headers:{Location:'https://attacker.example/'}}),
    () => new Response('large',{headers:{'Content-Length':'999'}}), () => new Response('too many bytes')]) {
    globalThis.fetch = (async (_,init) => init?.method === 'POST' ? login() : response()) as typeof fetch;
    await assert.rejects(new ListservClient('test@example.org','fake').downloadAttachment(locator,AbortSignal.timeout(1000),4), error => {
      assert.equal((error as Error).message,'Attachment download failed or exceeded limits'); return true;
    });
  }
});
test('external origins, credentials, invalid limits and public LISTSERV image URLs are rejected', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous; }); let requests = 0;
  globalThis.fetch = (async () => { requests++; throw new Error(); }) as typeof fetch;
  const client = new ListservClient('test@example.org','fake');
  for (const url of ['https://attacker.example/file','http://lists.princeton.edu/cgi-bin/wa?A3=1','https://user:pass@lists.princeton.edu/cgi-bin/wa?A3=1','https://lists.princeton.edu/wrong?A3=1']) await assert.rejects(client.downloadAttachment(url,AbortSignal.timeout(1000)));
  await assert.rejects(client.downloadAttachment(locator,AbortSignal.timeout(1000),0)); assert.equal(requests,0);
  assert.equal(publicEventImage(locator),null); assert.equal(publicEventImage('javascript:alert(1)'),null);
  assert.equal(publicEventImage('https://images.example.org/flyer.webp'),'https://images.example.org/flyer.webp');
});

test('archive navigation follows bounded same-origin redirects with current credentials', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous; });
  let requests = 0;
  globalThis.fetch = (async (url, init) => {
    if (init?.method === 'POST') return login();
    requests++;
    const parsed = new URL(String(url));
    assert.equal(parsed.origin, 'https://lists.princeton.edu');
    assert.equal(parsed.searchParams.get('X'), 'ABCDEF0123456789');
    assert.ok(!String(url).includes('STALE'));
    assert.equal(init?.redirect, 'manual');
    return requests === 1 ? new Response(null, { status: 302, headers: { Location: '/cgi-bin/wa?PREF&X=STALE' } })
      : new Response('Preferences updated');
  }) as typeof fetch;
  const client = new ListservClient('test@example.org', 'fake', 0);
  assert.equal(await client.get('?PREF&0=GLOBAL_HEADER&1=b&X=STALE'), 'Preferences updated');
  assert.equal(requests, 2);
});

test('archive redirects never forward credentials to another origin or endpoint', async t => {
  const previous = globalThis.fetch; t.after(() => { globalThis.fetch = previous; });
  for (const location of ['https://attacker.example/', 'https://lists.princeton.edu/other']) {
    let requests = 0;
    globalThis.fetch = (async (url, init) => {
      assert.equal(new URL(String(url)).origin, 'https://lists.princeton.edu');
      if (init?.method === 'POST') return login();
      requests++; return new Response(null, { status: 302, headers: { Location: location } });
    }) as typeof fetch;
    await assert.rejects(new ListservClient('test@example.org', 'fake', 0).get('?PREF'), /request failed/);
    assert.equal(requests, 1);
  }
});
