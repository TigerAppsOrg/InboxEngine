/** Session-free references. These URLs are download locators, never public image URLs. */
export type AttachmentRef = { id: string; url: string; name: string; kind: 'image' | 'file'; alt?: string; width?: number | null; height?: number | null };
export const ATTACHMENT_VERSION = 'attachments-3';
export const LIMITS = Object.freeze({ files: 3, candidates: 8, fileBytes: 8 * 1024 * 1024, totalBytes: 16 * 1024 * 1024,
  pages: 4, pixels: 20_000_000, milliseconds: 45_000, text: 60_000 });
export type AttachmentText = {
  hash: string; text: string; method: 'pdf-text' | 'ocr' | 'pdf-mixed';
  mime: 'application/pdf' | 'image/png' | 'image/jpeg'; pages: number;
  width?: number; height?: number;
};
export type AttachmentCache = {
  get(key: string): Promise<AttachmentText | undefined>;
  set(key: string, value: AttachmentText): Promise<void>;
};
export type AttachmentServices = {
  download(ref: AttachmentRef, signal: AbortSignal, maxBytes: number): Promise<Buffer>;
  process(bytes: Buffer, signal: AbortSignal): Promise<AttachmentText>;
  cache: AttachmentCache;
  selection?: import('./selection-types.ts').SelectionServices;
};
export type AttachmentEvidence = { attachmentId: string; hash: string; method: AttachmentText['method'] | 'haiku-image' | 'haiku-text'; fields: string[]; provider?: 'haiku' | 'stand-in' };
export type FlyerCandidate = { attachmentId: string; hash: string; mime: string; width: number; height: number; requiresHosting: true };
