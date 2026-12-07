import { extractWithRules, RULES_VERSION } from './rules.ts';
import type { ExtractionInput, ExtractionResult } from './types.ts';
import { attachmentEnabled, enrichAttachments } from '../attachments/enrich.ts';
import { ATTACHMENT_VERSION, type AttachmentServices } from '../attachments/types.ts';
import { selectionVersion } from '../attachments/selection-config.ts';

export * from './types.ts';
export * from './taxonomy.ts';
export * from './time.ts';
export * from './locations.ts';
export { extractWithRules, cleanTitle, RULES_VERSION } from './rules.ts';

export type ExtractorMode = 'rules' | 'llm';

export function extractorMode(): ExtractorMode {
  return process.env.EVENT_EXTRACTOR === 'llm' ? 'llm' : 'rules';
}

export function extractionVersion(mode = extractorMode()): string {
  const strategy = attachmentEnabled() ? process.env.ATTACHMENT_EXTRACTION : 'off';
  return `${mode === 'rules' ? RULES_VERSION : 'llm-3'}${mode === 'llm' ? `:${process.env.EXTRACTION_MODEL || 'claude-opus-5'}` : ''}:${ATTACHMENT_VERSION}:${strategy}${strategy === 'jev-haiku' ? `:${selectionVersion()}` : ''}`;
}

/**
 * Extract events from one email. LLM mode falls back to rules if the API call fails, so an
 * outage degrades quality rather than dropping mail.
 */
export async function extractEmailEvents(input: ExtractionInput, mode = extractorMode(), signal?: AbortSignal): Promise<ExtractionResult> {
  if (mode === 'llm') {
    try {
      const { extractWithClaude } = await import('./llm.ts');
      return await extractWithClaude(input, { signal });
    } catch (error) {
      const result = extractWithRules(input);
      result.notes.push(`llm extraction failed, used rules: ${error instanceof Error ? error.name : 'error'}`);
      return result;
    }
  }
  return extractWithRules(input);
}

export async function extractEvents(input: ExtractionInput, mode = extractorMode(), options: { attachments?: AttachmentServices } = {}): Promise<ExtractionResult> {
  let result = await extractEmailEvents(input, mode);
  if (attachmentEnabled() || options.attachments) {
    const services = options.attachments ?? (await import('../attachments/runtime.ts')).attachmentServices();
    result = services.selection
      ? await (await import('../attachments/selected-extraction.ts')).enrichSelectedAttachments(input, result, services)
      : await enrichAttachments(input, result, services, (flyer, signal) => extractEmailEvents(flyer, mode, signal));
  }
  return { ...result, version: extractionVersion(mode) };
}
