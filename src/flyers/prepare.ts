import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PREVIEW_LIMITS, type Preview } from './types.ts';
export function command(binary: string, args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    execFile(binary, args, { signal, timeout: PREVIEW_LIMITS.milliseconds, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, LANG: 'en_US.UTF-8', OMP_THREAD_LIMIT: '1' } },
    (error, stdout) => error ? reject(new Error('Preview preparation failed or exceeded limits')) : resolve(stdout));
  });
}
export async function preparePreview(bytes: Buffer, signal: AbortSignal): Promise<Preview> {
  if (!bytes.length || bytes.length > PREVIEW_LIMITS.fileBytes) throw new Error('Preview source byte limit');
  const mime = bytes.subarray(0, 5).toString() === '%PDF-' ? 'application/pdf'
    : bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) ? 'image/png'
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : null;
  if (!mime) throw new Error('Unsupported preview source');
  const dir = await mkdtemp(join(tmpdir(), 'inbox-preview-'));
  try {
    const input = join(dir, 'source'); const output = join(dir, 'preview.webp');
    await writeFile(input, bytes, { mode: 0o600 });
    let image = input;
    if (mime === 'application/pdf') {
      const info = await command('pdfinfo', [input], signal);
      const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1]);
      if (!Number.isInteger(pages) || pages < 1 || pages > PREVIEW_LIMITS.pages || !/^Encrypted:\s+no\b/m.test(info)) throw new Error('Unsupported PDF');
      await command('pdftoppm', ['-f', '1', '-l', '1', '-singlefile', '-scale-to', '1600', '-png', input, join(dir, 'page')], signal);
      image = join(dir, 'page.png');
    }
    const size = JSON.parse(await command(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./image-worker.ts', import.meta.url)), image, output], signal));
    const ready = await readFile(output);
    if (ready.length > PREVIEW_LIMITS.outputBytes) throw new Error('Preview output byte limit');
    return { bytes: ready, width: size.width, height: size.height, mime };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
