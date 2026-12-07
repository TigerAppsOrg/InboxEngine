import type { MediaRef } from '../core/media.ts';
export const PREVIEW_VERSION = 'flyer-preview-1';
export const PREVIEW_LIMITS = { files: 3, fileBytes: 8 * 1024 * 1024, totalBytes: 16 * 1024 * 1024,
  pixels: 20_000_000, pages: 4, milliseconds: 30_000, outputBytes: 500 * 1024 } as const;
export type Preview = { bytes: Buffer; width: number; height: number; mime: 'image/jpeg' | 'image/png' | 'application/pdf' };
export type PublishedPreview = { url: string; hash: string; width: number; height: number };
export type PreviewServices = {
  scope: string;
  download(ref: MediaRef, signal: AbortSignal, maxBytes: number): Promise<Buffer>;
  prepare(bytes: Buffer, signal: AbortSignal): Promise<Preview>;
  upload(bytes: Buffer, hash: string, signal: AbortSignal): Promise<string>;
  cache: { get(key: string): Promise<PublishedPreview | null>; set(key: string, value: PublishedPreview): Promise<void> };
};
export type PreviewResult = { status: 'ready' | 'none' | 'ambiguous' | 'failed'; preview?: PublishedPreview };
