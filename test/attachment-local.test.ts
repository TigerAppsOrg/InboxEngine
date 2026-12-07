import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { processAttachment, attachmentImages, prepareForSelection } from '../src/attachments/local.ts';
const tools = ['tesseract', 'pdfinfo', 'pdftotext', 'pdftoppm'].every(name => !spawnSync(name, ['-v']).error);

/** Tiny PDF fixture builder, including binary image streams and a valid xref. */
function pdfFixture(image?: Buffer, pages = 1) {
  const objects: Buffer[] = [];
  const obj = (value: string | Buffer) => objects.push(Buffer.isBuffer(value) ? value : Buffer.from(value));
  obj('<< /Type /Catalog /Pages 2 0 R >>');
  obj(`<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${5 + i} 0 R`).join(' ')}] /Count ${pages} >>`);
  obj(image ? Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1000 /Height 600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`), image, Buffer.from('\nendstream')])
    : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const content = image ? 'q 500 0 0 300 0 0 cm /Im0 Do Q' : 'BT /F1 20 Tf 30 230 Td (Campus talk tonight at 9pm in Frist MPR. Join us!) Tj ET';
  obj(`<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`);
  for (let i = 0; i < pages; i++) obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 300] /Resources << ${image ? '/XObject << /Im0 3 0 R >>' : '/Font << /F1 3 0 R >>'} >> /Contents 4 0 R >>`);
  const buffers: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(buffers.reduce((n, b) => n + b.length, 0));
    buffers.push(Buffer.from(`${i + 1} 0 obj\n`), object, Buffer.from('\nendobj\n'));
  }
  const start = buffers.reduce((n, b) => n + b.length, 0);
  buffers.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`));
  return Buffer.concat(buffers);
}
async function flyer() {
  return sharp(Buffer.from('<svg width="1000" height="600"><rect width="100%" height="100%" fill="white"/><g font-size="48" font-family="sans-serif" fill="black"><text x="40" y="100">CAMPUS TALK</text><text x="40" y="220">Tonight at 9pm</text><text x="40" y="340">Frist MPR</text></g></svg>')).jpeg().toBuffer();
}
test('embedded PDF text uses direct extraction without OCR', { skip: !tools }, async () => {
  const result = await processAttachment(pdfFixture(), AbortSignal.timeout(10_000));
  assert.equal(result.method, 'pdf-text');
  assert.match(result.text, /9pm in Frist MPR/);
});

test('selected extraction prefers embedded PDF text and renders scanned pages for both model profiles', { skip: !tools }, async () => {
  const text = await prepareForSelection(pdfFixture(), AbortSignal.timeout(10_000));
  assert.equal(text.images.length, 0);
  assert.equal(text.extractionImages.length, 0);
  assert.match(text.text!, /9pm in Frist MPR/);
  const scan = await prepareForSelection(pdfFixture(await flyer()), AbortSignal.timeout(20_000));
  assert.equal(scan.images.length, 1);
  assert.equal(scan.extractionImages.length, 1);
  const metadata = await sharp(scan.extractionImages[0]).metadata();
  assert.ok(Math.ceil(metadata.width! / 28) * Math.ceil(metadata.height! / 28) <= 4784);
});
test('local OCR reads images and scanned PDF pages', { skip: !tools }, async () => {
  const image = await flyer();
  for (const bytes of [image, pdfFixture(image)]) {
    const result = await processAttachment(bytes, AbortSignal.timeout(20_000));
    assert.equal(result.method, 'ocr');
    assert.match(result.text, /CAMPUS TALK/i);
    assert.match(result.text, /Frist MPR/i);
  }
});
test('image preparation complies with Jev dimensions and strips metadata', { skip: !tools }, async () => {
  const [image] = await attachmentImages(await flyer(), AbortSignal.timeout(10_000));
  const meta = await sharp(image).metadata();
  assert.ok(meta.width! >= 280 && meta.width! <= 1568);
  assert.ok(meta.height! >= 280 && meta.height! <= 1568);
  assert.equal(meta.exif, undefined);
});
test('rejects unsupported, excessive-page, and aborted files', { skip: !tools }, async () => {
  await assert.rejects(processAttachment(Buffer.from('<svg>'), AbortSignal.timeout(1000)), /signature/);
  await assert.rejects(processAttachment(pdfFixture(undefined, 5), AbortSignal.timeout(10_000)), /page limit/);
  await assert.rejects(processAttachment(pdfFixture(), AbortSignal.abort()), /abort/i);
});
