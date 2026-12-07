export function pdfFixture(image?: Buffer, pages = 1) {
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
