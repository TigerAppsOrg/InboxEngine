import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import { publicPreviewUrl } from './select.ts';
export type PreviewStorageConfig = { bucket: string; region: string; publicBase: string };
export const PREVIEW_PREFIX = 'inbox-flyer-previews/v1/';
export function storageConfig(): PreviewStorageConfig {
  const bucket = process.env.FLYER_PREVIEW_BUCKET ?? '';
  const publicBase = (process.env.FLYER_PREVIEW_PUBLIC_BASE ?? '').replace(/\/$/, '');
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || !publicPreviewUrl(publicBase)) throw new Error('Preview storage is not configured');
  return { bucket, region: process.env.AWS_REGION || 'us-east-1', publicBase };
}
export function previewUploader(config: PreviewStorageConfig, client: Pick<S3Client, 'send'> = new S3Client({ region: config.region, maxAttempts: 1 })) {
  return async (bytes: Buffer, hash: string, signal: AbortSignal) => {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid preview hash');
    const key = `${PREVIEW_PREFIX}${hash}.webp`;
    await client.send(new PutObjectCommand({ Bucket: config.bucket, Key: key, Body: bytes, ContentType: 'image/webp',
      ContentDisposition: 'inline', CacheControl: 'public, max-age=86400', ServerSideEncryption: 'AES256' }), { abortSignal: signal });
    return `${config.publicBase}/${key}`;
  };
}
