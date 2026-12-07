import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { preparePreview } from '../src/flyers/prepare.ts';
import { selectPreview, previewRefs, publicPreviewUrl, hash } from '../src/flyers/select.ts';
import { previewUploader, storageConfig, PREVIEW_PREFIX } from '../src/flyers/storage.ts';
import { PREVIEW_LIMITS, type PreviewServices, type PublishedPreview } from '../src/flyers/types.ts';
import type { MediaRef } from '../src/core/media.ts';
import { pdfFixture } from './helpers/flyer-pdf.ts';
const ref = (n = '1', name = 'image.png'): MediaRef => ({ id: n, url: `https://lists.princeton.edu/cgi-bin/wa?A3=${n}&P=123&T=image/png&X=PRIVATE&Y=PRIVATE`, name, alt: '', kind: 'image' });
function fixture() {
  const cache = new Map<string, PublishedPreview>();
  const counts = { downloads: 0, prepares: 0, uploads: 0 };
  const services: PreviewServices = { scope: 'test-bucket',
    cache: { get: async key => structuredClone(cache.get(key) ?? null), set: async (key, v) => { cache.set(key, structuredClone(v)); } },
    async download(r) { counts.downloads++; assert.ok(!r.url.includes('PRIVATE')); return Buffer.from(r.id); },
    async prepare() { counts.prepares++; return { bytes: Buffer.from('sanitized-preview'), width: 800, height: 1200, mime: 'image/png' }; },
    async upload(_, h) { counts.uploads++; return `https://images.example.org/${h}.webp`; }
  }; return { services, counts };
}
test('selects, sanitizes locators, caches repeated URLs and content, and shares concurrent work', async () => {
  const { services, counts } = fixture();
  const [a, b] = await Promise.all([selectPreview([ref()], services), selectPreview([ref()], services)]);
  assert.equal(a.status, 'ready'); assert.deepEqual(a, b);
  assert.deepEqual(counts, { downloads: 1, prepares: 1, uploads: 1 });
  await selectPreview([ref()], services);
  assert.equal(counts.downloads, 1);
  const differentLocator = { ...ref(), url: ref().url.replace('P=123', 'P=456') };
  await selectPreview([differentLocator], services);
  assert.deepEqual(counts, { downloads: 2, prepares: 1, uploads: 1 });
  services.scope = 'different-storage'; await selectPreview([ref()], services);
  assert.equal(counts.uploads, 2);
});
test('filters decorations, unsupported types, external URLs and duplicates without downloads', async () => {
  const { services, counts } = fixture();
  const refs = [ref('1','logo.png'), { ...ref('2'), width: 20 }, { ...ref('3'), url: 'https://example.com/photo.jpg' },
    { ...ref('4'), url: ref('4').url.replace('image/png','image/svg+xml') }];
  assert.equal((await selectPreview(refs, services)).status, 'none'); assert.equal(counts.downloads, 0);
  assert.equal(previewRefs([ref(), ref()]).length, 1);
});
test('ambiguous bundles do not upload and an explicit flyer can win', async () => {
  const { services, counts } = fixture();
  assert.equal((await selectPreview([ref('1'),ref('2')], services)).status, 'ambiguous');
  assert.equal(counts.uploads, 0);
  assert.equal((await selectPreview([ref('1'),ref('2','flyer.png')], services)).status, 'ready');
  assert.equal(counts.uploads, 1);
  const before = counts.downloads;
  assert.equal((await selectPreview([ref('1'),ref('2'),ref('3'),ref('4')], services)).status, 'ambiguous');
  assert.equal(counts.downloads, before);
});
test('deduplicates repeated content within a bundle', async () => {
  const { services, counts } = fixture(); services.download = async () => Buffer.from('same');
  assert.equal((await selectPreview([ref('1'),ref('2')], services)).status, 'ready');
  assert.equal(counts.uploads, 1);
});
test('download, parser, upload and byte-limit failures produce no public locator or cached failure', async () => {
  for (const stage of ['download','prepare','upload'] as const) {
    const { services, counts } = fixture(); const original = services[stage];
    services[stage] = async () => { throw new Error('https://lists.princeton.edu/?X=PRIVATE'); };
    const result = await selectPreview([ref()], services);
    assert.deepEqual(result, { status: 'failed' }); assert.ok(!JSON.stringify(result).includes('PRIVATE'));
    services[stage] = original as never;
    assert.equal((await selectPreview([ref()], services)).status, 'ready'); assert.equal(counts.uploads, 1);
  }
  const { services, counts } = fixture(); services.download = async () => Buffer.alloc(PREVIEW_LIMITS.fileBytes + 1);
  assert.equal((await selectPreview([ref()], services)).status, 'failed'); assert.equal(counts.prepares, 0);
});
test('aggregate byte budget is passed to every download', async () => {
  const { services } = fixture(); const caps: number[] = [];
  services.download = async (_, __, max) => { caps.push(max); return Buffer.alloc(max, caps.length); };
  assert.equal((await selectPreview([ref('1'),ref('2'),ref('3')], services)).status, 'failed');
  assert.deepEqual(caps, [8*1024*1024,8*1024*1024,0]);
});
test('storage uploads only webp with stable hash keys and safe cache headers, no ACL or sessions', async () => {
  const bytes = Buffer.from('preview'); let calls = 0;
  const upload = previewUploader({ bucket: 'example-bucket', region: 'us-east-1', publicBase: 'https://cdn.example.org' }, {
    async send(command: PutObjectCommand) {
      calls++; assert.equal(command.input.ContentType, 'image/webp'); assert.equal(command.input.Body, bytes);
      assert.equal(command.input.Key, `${PREVIEW_PREFIX}${hash(bytes)}.webp`);
      assert.equal(command.input.ACL, undefined); assert.equal(command.input.CacheControl, 'public, max-age=86400');
      return {};
    }
  } as never);
  assert.equal(await upload(bytes, hash(bytes), AbortSignal.timeout(1000)), `https://cdn.example.org/${PREVIEW_PREFIX}${hash(bytes)}.webp`);
  assert.equal(calls, 1); await assert.rejects(upload(bytes, 'bad/path', AbortSignal.timeout(1000)));
  for (const url of ['https://lists.princeton.edu/cgi-bin/wa?A3=1','https://cdn.example.org/a?token=1','http://cdn.example.org/a','https://a:b@cdn.example.org/a']) assert.equal(publicPreviewUrl(url), false);
  assert.equal(publicPreviewUrl('https://cdn.example.org/a.webp'), true);
});
test('missing storage configuration fails closed', () => {
  const previous = process.env.FLYER_PREVIEW_BUCKET;
  delete process.env.FLYER_PREVIEW_BUCKET;
  try { assert.throws(() => storageConfig(), /configured/); } finally { if (previous !== undefined) process.env.FLYER_PREVIEW_BUCKET = previous; }
});
test('real image preparation strips metadata, preserves aspect ratio and bounds dimensions/bytes', async () => {
  const source = await sharp({ create: { width: 1800, height: 2400, channels: 3, background: '#ddaa88' } }).withMetadata().jpeg().toBuffer();
  const result = await preparePreview(source, AbortSignal.timeout(10_000));
  const meta = await sharp(result.bytes).metadata();
  assert.equal(meta.format, 'webp'); assert.equal(meta.exif, undefined); assert.equal(meta.icc, undefined);
  assert.equal(meta.height, 1600); assert.equal(meta.width, 1200); assert.ok(result.bytes.length <= PREVIEW_LIMITS.outputBytes);
});
test('real PDF preparation renders the first page and rejects excessive pages and invalid documents', async () => {
  const result = await preparePreview(pdfFixture(), AbortSignal.timeout(10_000));
  assert.equal(result.mime, 'application/pdf'); assert.equal((await sharp(result.bytes).metadata()).format, 'webp');
  await assert.rejects(preparePreview(pdfFixture(undefined, 5), AbortSignal.timeout(10_000)), /PDF/);
  await assert.rejects(preparePreview(Buffer.from('%PDF-invalid'), AbortSignal.timeout(10_000)));
});
test('unsupported, tiny, oversized, malformed and aborted inputs are rejected', async () => {
  await assert.rejects(preparePreview(Buffer.from('<svg/>'), AbortSignal.timeout(1000)));
  await assert.rejects(preparePreview(Buffer.alloc(PREVIEW_LIMITS.fileBytes+1), AbortSignal.timeout(1000)));
  await assert.rejects(preparePreview(Buffer.from([255,216,255,0]), AbortSignal.timeout(1000)));
  const tiny = await sharp({ create: { width: 20, height: 20, channels: 3, background: 'white' } }).png().toBuffer();
  await assert.rejects(preparePreview(tiny, AbortSignal.timeout(10_000)));
  await assert.rejects(preparePreview(pdfFixture(), AbortSignal.abort()));
});

test('deadline bounds even a stalled injected downloader', async () => {
  const { services } = fixture(); services.download = async () => new Promise(() => {});
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 20);
  try { assert.equal((await selectPreview([ref()], services, { signal: controller.signal })).status, 'failed'); }
  finally { clearTimeout(timer); }
});
