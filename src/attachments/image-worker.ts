// Isolated child so the parent can forcibly terminate image decoding at its deadline.
import sharp from 'sharp';
import { LIMITS } from './types.ts';
const [input, output, requestedSide = '1568'] = process.argv.slice(2);
try {
  const longestSide = Number(requestedSide);
  if (![1568, 2576, 3200].includes(longestSide)) throw new Error();
  const image = sharp(input, { limitInputPixels: LIMITS.pixels, animated: false });
  const meta = await image.metadata();
  if (!meta.width || !meta.height || (meta.pages ?? 1) > 1 || !['png', 'jpeg'].includes(meta.format ?? '')) throw new Error();
  let scale = Math.min(1, longestSide / Math.max(meta.width, meta.height));
  if (longestSide === 2576)
    while (Math.ceil(Math.floor(meta.width * scale) / 28) * Math.ceil(Math.floor(meta.height * scale) / 28) > 4784) scale *= 0.999;
  const { data, info } = await image.rotate().resize({ width: Math.max(1, Math.floor(meta.width * scale)), height: Math.max(1, Math.floor(meta.height * scale)), fit: 'inside', withoutEnlargement: true })
    .png().toBuffer({ resolveWithObject: true });
  await sharp(data).extend({ top: 0, bottom: Math.max(0, 280 - info.height), left: 0,
    right: Math.max(0, 280 - info.width), background: 'white' }).png().toFile(output);
  console.log(JSON.stringify({ width: meta.width, height: meta.height }));
} catch { process.exitCode = 1; }
