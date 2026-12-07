import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, type AttachmentText } from './types.ts';
import { stripListservSessions } from '../core/session-urls.ts';
import type { PreparedAttachment } from './selection-types.ts';

export function mimeOf(bytes: Buffer): AttachmentText['mime'] {
  if (bytes.subarray(0, 5).toString() === '%PDF-') return 'application/pdf';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  throw new Error('unsupported attachment signature');
}

/** Never surface parser stderr: it can contain private paths or document text. */
export function command(binary: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    execFile(binary, args, { signal, timeout: LIMITS.milliseconds, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8', OMP_THREAD_LIMIT: '1' } }, (error, stdout) => {
      if (error) reject(new Error('attachment parser failed or exceeded limits'));
      else resolve(stdout);
    });
  });
}

export async function prepareImage(input: string, output: string, signal: AbortSignal, longestSide = 1568): Promise<{ width: number; height: number }> {
  const result = await command(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./image-worker.ts', import.meta.url)), input, output, String(longestSide)], signal);
  return JSON.parse(result);
}

export async function processAttachment(bytes: Buffer, signal: AbortSignal): Promise<AttachmentText> {
  if (!bytes.length || bytes.length > LIMITS.fileBytes) throw new Error('attachment byte limit');
  const mime = mimeOf(bytes);
  const hash = createHash('sha256').update(bytes).digest('hex');
  const dir = await mkdtemp(join(tmpdir(), 'inbox-attachment-'));
  try {
    const input = join(dir, 'input');
    await writeFile(input, bytes, { mode: 0o600 });
    let pages = 1;
    const texts: string[] = [];
    let ocrPages = 0;
    let dimensions: { width: number; height: number } | undefined;
    if (mime === 'application/pdf') {
      const info = await command('pdfinfo', [input], signal);
      pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]);
      if (!Number.isInteger(pages) || pages < 1 || pages > LIMITS.pages) throw new Error('attachment page limit');
    }
    for (let page = 1; page <= pages; page++) {
      signal.throwIfAborted();
      let text = mime === 'application/pdf'
        ? await command('pdftotext', ['-f', String(page), '-l', String(page), '-layout', input, '-'], signal) : '';
      if (text.replace(/\s/g, '').length < 30) {
        let image = input;
        if (mime === 'application/pdf') {
          const prefix = join(dir, `page-${page}`);
          await command('pdftoppm', ['-f', String(page), '-l', String(page), '-singlefile', '-scale-to', '3200', '-png', input, prefix], signal);
          image = `${prefix}.png`;
        }
        const ready = join(dir, 'ready.png');
        // Local OCR is not subject to Jev's image-input dimensions. Preserve small print.
        const size = await prepareImage(image, ready, signal, 3200);
        if (mime !== 'application/pdf') dimensions = size;
        text = await command('tesseract', [ready, 'stdout', '-l', 'eng', '--psm', '11'], signal);
        ocrPages++;
      }
      texts.push(text);
      if (texts.join('\n').length > LIMITS.text) throw new Error('attachment text limit');
    }
    return { hash, mime, pages, text: stripListservSessions(texts.join('\n').replace(/\u0000/g, '')),
      method: ocrPages === 0 ? 'pdf-text' : ocrPages === pages ? 'ocr' : 'pdf-mixed', ...dimensions };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** For the direct-image experiment, PDFs are rendered to bounded PNGs. No OCR runs here. */
export async function attachmentImages(bytes: Buffer, signal: AbortSignal, longestSide = 1568): Promise<Buffer[]> {
  if (!bytes.length || bytes.length > LIMITS.fileBytes) throw new Error('attachment byte limit');
  const mime = mimeOf(bytes);
  const dir = await mkdtemp(join(tmpdir(), 'inbox-experiment-'));
  try {
    const input = join(dir, 'input');
    await writeFile(input, bytes, { mode: 0o600 });
    let pages = 1;
    if (mime === 'application/pdf') {
      pages = Number(/^Pages:\s+(\d+)/m.exec(await command('pdfinfo', [input], signal))?.[1]);
      if (!Number.isInteger(pages) || pages < 1 || pages > LIMITS.pages) throw new Error('attachment page limit');
    }
    const out: Buffer[] = [];
    for (let p = 1; p <= pages; p++) {
      let image = input;
      if (mime === 'application/pdf') {
        const prefix = join(dir, `page-${p}`);
        await command('pdftoppm', ['-f', String(p), '-l', String(p), '-singlefile', '-scale-to', String(longestSide), '-png', input, prefix], signal);
        image = `${prefix}.png`;
      }
      const ready = join(dir, 'ready.png');
      await prepareImage(image, ready, signal, longestSide);
      out.push(await readFile(ready));
      if (out.at(-1)!.length > 6 * 1024 * 1024) throw new Error('prepared image byte limit');
      if (out.reduce((sum, b) => sum + b.length, 0) > LIMITS.totalBytes) throw new Error('prepared image byte limit');
    }
    return out;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Selection uses small images, extraction keeps more detail. Neither performs image OCR. */
export async function prepareForSelection(bytes: Buffer, signal: AbortSignal): Promise<PreparedAttachment> {
  if (!bytes.length || bytes.length > LIMITS.fileBytes) throw new Error('attachment byte limit');
  const mime = mimeOf(bytes);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (mime === 'application/pdf') {
    const dir = await mkdtemp(join(tmpdir(), 'inbox-pdf-text-'));
    try {
      const input = join(dir, 'input');
      await writeFile(input, bytes, { mode: 0o600 });
      const pages = Number(/^Pages:\s+(\d+)/m.exec(await command('pdfinfo', [input], signal))?.[1]);
      if (!Number.isInteger(pages) || pages < 1 || pages > LIMITS.pages) throw new Error('attachment page limit');
      const text: string[] = [];
      for (let p = 1; p <= pages; p++) text.push(await command('pdftotext', ['-f', String(p), '-l', String(p), '-layout', input, '-'], signal));
      if (text.join('\n').length > LIMITS.text) throw new Error('attachment text limit');
      if (text.every(page => page.replace(/\s/g, '').length >= 30))
        return { hash, mime, pages, text: stripListservSessions(text.join('\n')), images: [], extractionImages: [] };
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  const images = await attachmentImages(bytes, signal);
  const extractionImages = await attachmentImages(bytes, signal, 2576);
  const first = extractionImages[0];
  return { hash, mime, pages: images.length, images, extractionImages,
    width: first.readUInt32BE(16), height: first.readUInt32BE(20) };
}
