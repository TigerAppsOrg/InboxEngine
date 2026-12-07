import { createHash } from 'node:crypto';
import { z } from 'zod';
import { EVENT_TAGS } from '../events/taxonomy.ts';
import type { ExtractionInput, ExtractionResult, ExtractedEvent } from '../events/types.ts';
import { abortable, attachmentRefs, merge, needsAttachments } from './enrich.ts';
import { SelectionSchema } from './selector.ts';
import type { SelectionContext, SelectionServices, PreparedAttachment, AttachmentProcessing } from './selection-types.ts';
import { LIMITS, type AttachmentRef, type AttachmentServices } from './types.ts';

export const SELECTION_PIPELINE_VERSION = 'selection-pipeline-1';
export function missingEventFields(result: ExtractionResult): string[] {
  if (!result.events.length) return ['event', 'date', 'time', 'location'];
  return [...new Set(result.events.flatMap(e => [
    ...(e.timePrecision === 'exact' ? [] : ['time']), ...(!e.locationText && !e.online ? ['location'] : [])
  ]))];
}
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const NullableString = z.string().nullable();
const EventCacheSchema = z.object({ title: z.string().max(200), summary: z.string().max(1000), startsAt: z.iso.datetime(), endsAt: z.iso.datetime().nullable(),
  timePrecision: z.enum(['exact', 'date']), locationText: NullableString, locationId: NullableString, locationName: NullableString,
  latitude: z.number().nullable(), longitude: z.number().nullable(), room: NullableString, online: z.boolean(), tags: z.array(z.enum(EVENT_TAGS)),
  freeFood: z.boolean(), rsvpUrl: NullableString, hostOrganizationId: NullableString, hostOrganizationName: NullableString,
  confidence: z.number().min(0).max(1), publishable: z.boolean() });
const ExtractionCacheSchema = z.object({ version: z.string(), method: z.enum(['rules', 'llm']), isEventAnnouncement: z.boolean(),
  notes: z.array(z.string()).max(50), events: z.array(EventCacheSchema).max(12) });
const OutcomeSchema = z.object({ hash: z.string().regex(/^[a-f0-9]{64}$/), decision: SelectionSchema,
  mime: z.enum(['image/png', 'image/jpeg', 'application/pdf']), pages: z.number(), width: z.number().optional(), height: z.number().optional(),
  extraction: ExtractionCacheSchema.optional() });
type Outcome = z.infer<typeof OutcomeSchema>;
type Candidate = { ref: AttachmentRef; value: Outcome; prepared?: PreparedAttachment; bytes?: Buffer; cached: boolean };

function recordDecision(probability: number): 'selected' | 'rejected' | 'uncertain' {
  return probability >= 0.6 ? 'selected' : probability <= 0.15 ? 'rejected' : 'uncertain';
}
const eventDay = (value: string) => new Date(value).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
function evidenceFields(event: ExtractedEvent) {
  return ['title', 'summary', 'startsAt', 'timePrecision', ...(event.endsAt ? ['endsAt'] : []),
    ...(event.locationText || event.online ? ['locationText', 'locationId', 'room', 'online'] : []), ...(event.rsvpUrl ? ['rsvpUrl'] : []), 'tags', 'freeFood'];
}
function appendEvents(input: ExtractionInput, base: ExtractionResult, result: ExtractionResult, candidate: Candidate, services: SelectionServices) {
  const extraction = candidate.value.extraction!;
  const evidence = (fields: string[]) => ({ attachmentId: candidate.ref.id, hash: candidate.value.hash,
    method: candidate.value.mime === 'application/pdf' && !candidate.prepared?.images.length && candidate.value.width === undefined ? 'haiku-text' as const : 'haiku-image' as const,
    provider: services.provider, fields });
  const touched: ExtractedEvent[] = [];
  if (!base.events.length) {
    for (const event of extraction.events) {
      const existing = result.events.find(e => e.startsAt === event.startsAt && e.title.toLowerCase() === event.title.toLowerCase() && e.locationText === event.locationText);
      if (existing) { existing.attachmentEvidence = [...(existing.attachmentEvidence ?? []), evidence(evidenceFields(event))]; touched.push(existing); continue; }
      const derived = { ...event, hostOrganizationId: input.organizationId ?? event.hostOrganizationId,
        hostOrganizationName: input.organizationName ?? event.hostOrganizationName, attachmentEvidence: [evidence(evidenceFields(event))] };
      result.events.push(derived); touched.push(derived);
    }
  } else {
    for (const event of extraction.events) {
      let matches = result.events.filter(e => eventDay(e.startsAt) === eventDay(event.startsAt) && e.startsAt === event.startsAt);
      if (!matches.length && result.events.length === 1 && extraction.events.length === 1
        && eventDay(result.events[0].startsAt) === eventDay(event.startsAt)) matches = [result.events[0]];
      if (matches.length !== 1) { result.notes.push(`attachment ${candidate.ref.id}: ambiguous event association; kept email facts`); continue; }
      const original = matches[0];
      const updated = merge(original, event);
      const conflicting = (original.timePrecision === 'exact' && event.timePrecision === 'exact' && original.startsAt !== event.startsAt)
        || !!(original.locationText && event.locationText && original.locationText !== event.locationText);
      if (conflicting) {
        updated.event.publishable = false; updated.event.confidence = Math.min(updated.event.confidence, 0.69);
        result.notes.push(`attachment ${candidate.ref.id}: conflicting details; explicit email facts take precedence`);
      }
      if (updated.fields.length) {
        updated.event.attachmentEvidence = [...(original.attachmentEvidence ?? []), evidence(updated.fields)];
        result.events[result.events.indexOf(original)] = updated.event; touched.push(updated.event);
      }
    }
  }
  if (touched.length) result.notes.push(`attachment ${candidate.ref.id} (${services.provider}): ${[...new Set(touched.flatMap(e => e.attachmentEvidence?.at(-1)?.fields ?? []))].join(', ')}`);
  if (candidate.value.mime !== 'application/pdf' && candidate.value.width && candidate.value.height
    && candidate.value.width >= 300 && candidate.value.height >= 300 && candidate.value.width / candidate.value.height > 0.4 && candidate.value.width / candidate.value.height < 2) {
    for (const event of touched) event.flyer ??= { attachmentId: candidate.ref.id, hash: candidate.value.hash,
      mime: candidate.value.mime, width: candidate.value.width, height: candidate.value.height, requiresHosting: true };
  }
}

const pending = new WeakMap<object, Map<string, Promise<ExtractionResult>>>();
let active = 0;
export async function enrichSelectedAttachments(input: ExtractionInput, base: ExtractionResult, services: AttachmentServices,
  options: { signal?: AbortSignal } = {}): Promise<ExtractionResult> {
  const selection = services.selection!;
  const missingFields = missingEventFields(base);
  const processing: AttachmentProcessing = { strategy: 'jev-haiku', status: 'skipped', missingFields,
    extractionProvider: selection.provider, decisions: [] };
  const result: ExtractionResult = { ...base, events: base.events.map(e => ({ ...e })), notes: [...base.notes], attachmentProcessing: processing };
  if (!needsAttachments(base)) return result;
  const refs = attachmentRefs(input.attachments, true);
  if (!refs.length) { processing.status = 'no-useful-attachments'; return result; }
  const limited = (input.attachments?.length ?? 0) > LIMITS.candidates;
  if (limited) result.notes.push('attachment candidate limit reached; some references were not inspected');
  const unavailable = selection.missingCredentials();
  if (unavailable.length) {
    processing.status = 'unavailable'; result.notes.push(`attachment extraction unavailable: configure ${unavailable.join(', ')}`); return result;
  }
  const context: SelectionContext = { input: { ...input, attachments: [] }, baseline: base, missingFields };
  const contextHash = digest(JSON.stringify({ pipeline: SELECTION_PIPELINE_VERSION, version: selection.version, provider: selection.provider,
    input: { subject: input.subject, body: input.body, sentAt: input.sentAt.toISOString(), links: input.links ?? [],
      organizationId: input.organizationId, organizationName: input.organizationName }, baseline: base.events, missingFields }));
  let jobs = pending.get(selection.cache);
  if (!jobs) pending.set(selection.cache, jobs = new Map());
  const jobKey = digest(`${contextHash}:${limited}:${JSON.stringify(refs.map(r => [r.id, r.url]))}`);
  if (jobs.has(jobKey)) return structuredClone(await jobs.get(jobKey)!);
  if (active >= 2) { processing.status = 'partial'; result.notes.push('attachment processing deferred: concurrency limit'); return result; }
  active++;
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(LIMITS.milliseconds)]) : AbortSignal.timeout(LIMITS.milliseconds);
  const work = (async () => {
    const candidates: Candidate[] = [];
    const hashes = new Set<string>();
    let bytesUsed = 0, failed = limited;
    const keys = (ref: AttachmentRef, hash?: string) => ({ alias: `stage-url:${digest(`${contextHash}:${ref.url}`)}`,
      content: `stage-content:${contextHash}:${hash}` });
    for (const ref of refs) {
      if (signal.aborted) break;
      try {
        const alias = keys(ref).alias;
        let value = OutcomeSchema.safeParse(await abortable(selection.cache.get(alias), signal));
        let bytes: Buffer | undefined, prepared: PreparedAttachment | undefined;
        if (!value.success) {
          if (bytesUsed >= LIMITS.totalBytes) { failed = true; result.notes.push('attachment total byte limit reached'); break; }
          bytes = await abortable(services.download(ref, signal, Math.min(LIMITS.fileBytes, LIMITS.totalBytes - bytesUsed)), signal);
          bytesUsed += bytes.length;
          if (!bytes.length || bytes.length > LIMITS.fileBytes || bytesUsed > LIMITS.totalBytes) throw new Error();
          const hash = digest(bytes);
          if (hashes.has(hash)) continue;
          value = OutcomeSchema.safeParse(await abortable(selection.cache.get(keys(ref, hash).content), signal));
          if (!value.success) {
            prepared = await abortable(selection.prepare(bytes, signal), signal);
            if (prepared.hash !== hash) throw new Error();
            let decision;
            try { decision = SelectionSchema.parse(await abortable(selection.classify(context, prepared, signal), signal)); }
            catch {
              // One uncertain candidate may still reach extraction, but never cache provider errors.
              failed = true; result.notes.push(`attachment ${ref.id}: Jev selection failed; treated as uncertain`);
              decision = { probability: 0.5, model: 'selector-unavailable' };
            }
            value = { success: true, data: { hash, decision, mime: prepared.mime, pages: prepared.pages, width: prepared.width, height: prepared.height } };
          }
        }
        if (!value.success || hashes.has(value.data.hash)) continue;
        hashes.add(value.data.hash);
        const candidate: Candidate = { ref, value: value.data, bytes, prepared, cached: bytes === undefined || prepared === undefined };
        candidates.push(candidate);
        processing.decisions.push({ attachmentId: ref.id, hash: value.data.hash, decision: recordDecision(value.data.decision.probability),
          probability: value.data.decision.probability, action: 'skip', cached: candidate.cached });
        if (value.data.decision.model !== 'selector-unavailable') {
          await abortable(selection.cache.set(keys(ref, value.data.hash).content, value.data), signal);
          await abortable(selection.cache.set(alias, value.data), signal);
        }
      } catch {
        failed = true; processing.decisions.push({ attachmentId: ref.id, decision: 'failed', action: 'skip' });
        result.notes.push(`attachment ${ref.id}: download, preparation, or limits failed; kept email extraction`);
      }
    }
    const positives = candidates.filter(c => recordDecision(c.value.decision.probability) === 'selected')
      .sort((a, b) => b.value.decision.probability - a.value.decision.probability).slice(0, LIMITS.files);
    const chosen = positives.length ? positives : candidates.filter(c => recordDecision(c.value.decision.probability) === 'uncertain').slice(0, 1);
    for (const candidate of chosen) {
      if (signal.aborted) break;
      processing.decisions.find(d => d.attachmentId === candidate.ref.id)!.action = 'extract';
      try {
        if (!candidate.value.extraction) {
          if (!candidate.prepared) {
            // A URL alias can skip downloads only when its complete outcome was cached.
            if (!candidate.bytes) {
              candidate.bytes = await abortable(services.download(candidate.ref, signal, Math.min(LIMITS.fileBytes, LIMITS.totalBytes - bytesUsed)), signal);
              bytesUsed += candidate.bytes.length;
              if (candidate.bytes.length > LIMITS.fileBytes || bytesUsed > LIMITS.totalBytes || digest(candidate.bytes) !== candidate.value.hash) throw new Error();
            }
            candidate.prepared = await abortable(selection.prepare(candidate.bytes, signal), signal);
          }
          candidate.value.extraction = ExtractionCacheSchema.parse(await abortable(selection.extract(context, candidate.prepared, signal), signal));
          if (candidate.value.decision.model !== 'selector-unavailable') {
            await abortable(selection.cache.set(keys(candidate.ref, candidate.value.hash).content, candidate.value), signal);
            await abortable(selection.cache.set(keys(candidate.ref).alias, candidate.value), signal);
          }
        }
        result.method = 'llm';
        if (!candidate.value.extraction.events.length) result.notes.push(`attachment ${candidate.ref.id}: extractor found no supported event`);
        appendEvents(input, base, result, candidate, selection);
        result.notes.push(...candidate.value.extraction.notes.map(note => `attachment ${candidate.ref.id}: ${note}`));
      } catch {
        failed = true; result.notes.push(`attachment ${candidate.ref.id}: Haiku extraction failed or exceeded limits; kept email extraction`);
      }
    }
    if (signal.aborted) { failed = true; result.notes.push('attachment processing deadline reached'); }
    result.isEventAnnouncement = result.events.length > 0;
    processing.status = failed ? (result.events.length ? 'partial' : 'failed') : !chosen.length ? 'no-useful-attachments'
      : needsAttachments(result) ? 'partial' : 'complete';
    return result;
  })();
  jobs.set(jobKey, work);
  try { return structuredClone(await work); } finally { active--; jobs.delete(jobKey); }
}
