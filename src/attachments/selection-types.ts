import type { ExtractionInput, ExtractionResult } from '../events/types.ts';

export type PreparedAttachment = {
  hash: string; mime: 'image/png' | 'image/jpeg' | 'application/pdf'; pages: number;
  width?: number; height?: number; text?: string;
  /** Prepared images exist in memory only. Text-bearing PDFs do not need image uploads. */
  images: Buffer[]; extractionImages: Buffer[];
};
export type SelectionDecision = { probability: number; model: string; usage?: { input_tokens: number; output_tokens: number } };
export type SelectionContext = { input: ExtractionInput; baseline: ExtractionResult; missingFields: string[] };
export type ArtifactCache = { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void> };
export type SelectionServices = {
  /** Includes model + prompt + preprocessing versions, and isolates stand-ins from live results. */
  version: string;
  provider: 'haiku' | 'stand-in';
  missingCredentials(): string[];
  cache: ArtifactCache;
  prepare(bytes: Buffer, signal: AbortSignal): Promise<PreparedAttachment>;
  classify(context: SelectionContext, attachment: PreparedAttachment, signal: AbortSignal): Promise<SelectionDecision>;
  extract(context: SelectionContext, attachment: PreparedAttachment, signal: AbortSignal): Promise<ExtractionResult>;
};
export type AttachmentProcessing = {
  strategy: 'jev-haiku';
  status: 'skipped' | 'no-useful-attachments' | 'complete' | 'partial' | 'unavailable' | 'failed';
  missingFields: string[];
  extractionProvider: 'haiku' | 'stand-in';
  decisions: { attachmentId: string; hash?: string; decision: 'selected' | 'rejected' | 'uncertain' | 'failed'; probability?: number;
    action?: 'extract' | 'skip'; cached?: boolean }[];
};
