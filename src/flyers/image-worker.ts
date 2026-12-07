// Decoder is killable separately from the ingestion process. No credentials in its environment.
import sharp, { type OutputInfo } from 'sharp';
import { PREVIEW_LIMITS } from './types.ts';
try {
  const [input, output] = process.argv.slice(2);
  sharp.cache(false); sharp.concurrency(1);
  const image = sharp(input, { limitInputPixels: PREVIEW_LIMITS.pixels, failOn: 'warning' });
  const metadata = await image.metadata();
  if (!['png', 'jpeg'].includes(metadata.format ?? '') || (metadata.pages ?? 1) !== 1 || !metadata.width || !metadata.height
    || metadata.width < 300 || metadata.height < 300 || metadata.width / metadata.height < 0.4 || metadata.width / metadata.height > 2) throw new Error();
  let result: { data: Buffer; info: OutputInfo } | undefined;
  for (const quality of [82, 70, 55]) {
    result = await image.clone().rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).webp({ quality }).toBuffer({ resolveWithObject: true });
    if (result.data.length <= PREVIEW_LIMITS.outputBytes) break;
  }
  if (!result || result.data.length > PREVIEW_LIMITS.outputBytes) throw new Error();
  await import('node:fs/promises').then(fs => fs.writeFile(output, result!.data, { mode: 0o600 }));
  console.log(JSON.stringify({ width: result.info.width, height: result.info.height }));
} catch { process.exitCode = 1; }
