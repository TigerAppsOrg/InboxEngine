import { createHash } from 'node:crypto';
import { cleanMediaUrl } from '../core/media.ts';
import { stripListservSessions } from '../core/session-urls.ts';
import { find } from 'linkifyjs';
import type { ExtractionInput, ExtractionResult, ExtractedEvent } from '../events/types.ts';
import { LIMITS, ATTACHMENT_VERSION, type AttachmentServices, type AttachmentRef, type AttachmentText } from './types.ts';

export function attachmentEnabled() { return ['local', 'jev-haiku'].includes(process.env.ATTACHMENT_EXTRACTION ?? ''); }
export function needsAttachments(result: ExtractionResult): boolean {
  return !result.events.length || result.events.some(e => e.timePrecision !== 'exact' || (!e.locationText && !e.online));
}
export function attachmentRefs(refs: AttachmentRef[] = [], selection = false): AttachmentRef[] {
  return refs.flatMap(ref => {
    if (ref.url.length > 4096) return [];
    const url = cleanMediaUrl(ref.url);
    if (!url || new URL(url).origin !== 'https://lists.princeton.edu') return [];
    if ((ref.width && ref.width < (selection ? 25 : 100)) || (ref.height && ref.height < (selection ? 25 : 100))) return [];
    if (!selection && /(?:logo|signature|icon|banner)/i.test(`${ref.name} ${ref.alt ?? ''}`)) return [];
    const mime = new URL(url).searchParams.get('T')?.split(';')[0].toLowerCase();
    if (mime && !['image/png', 'image/jpeg', 'application/pdf'].includes(mime)) return [];
    return [{ ...ref, url, name: ref.name.slice(0, 200), alt: ref.alt?.slice(0, 300) }];
  }).slice(0, selection ? LIMITS.candidates : LIMITS.files);
}

// Share pending work only within the same cache scope.
const inflight = new WeakMap<object, Map<string, Promise<AttachmentText>>>();
let active = 0;
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new Error('attachment deadline reached'));
    if (signal.aborted) { work.catch(() => {}); aborted(); return; }
    signal.addEventListener('abort', aborted, { once: true });
    work.then(value => { signal.removeEventListener('abort', aborted); resolve(value); }, error => {
      signal.removeEventListener('abort', aborted); reject(error);
    });
  });
}
async function cachedText(ref: AttachmentRef, services: AttachmentServices, signal: AbortSignal, budget: { bytes: number }) {
  const urlKey = `url:${createHash('sha256').update(`${ATTACHMENT_VERSION}:${ref.url}`).digest('hex')}`;
  let pending = inflight.get(services.cache);
  if (!pending) inflight.set(services.cache, pending = new Map());
  const hit = await services.cache.get(urlKey);
  signal.throwIfAborted();
  if (hit) return hit;
  if (pending.has(urlKey)) return pending.get(urlKey)!;
  const job = (async () => {
    const bytes = await services.download(ref, signal, Math.min(LIMITS.fileBytes, LIMITS.totalBytes - budget.bytes));
    signal.throwIfAborted();
    budget.bytes += bytes.length;
    if (bytes.length > LIMITS.fileBytes || budget.bytes > LIMITS.totalBytes) throw new Error('attachment byte limit');
    const hash = createHash('sha256').update(bytes).digest('hex');
    const key = `${ATTACHMENT_VERSION}:${hash}`;
    const value = await services.cache.get(key) ?? await services.process(bytes, signal);
    signal.throwIfAborted();
    if (value.hash !== hash || value.text.length > LIMITS.text) throw new Error('invalid attachment processing result');
    value.text = stripListservSessions(value.text);
    await services.cache.set(key, value);
    await services.cache.set(urlKey, value);
    return value;
  })();
  pending.set(urlKey, job);
  try { return await job; } finally { pending.delete(urlKey); }
}

const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
export function merge(email: ExtractedEvent, flyer: ExtractedEvent): { event: ExtractedEvent; fields: string[] } {
  const event = { ...email };
  const fields: string[] = [];
  if (email.timePrecision === 'date' && flyer.timePrecision === 'exact') {
    event.startsAt = flyer.startsAt; event.timePrecision = flyer.timePrecision; fields.push('startsAt', 'timePrecision');
  }
  if (!email.locationText && !email.online && (flyer.locationText || flyer.online)) {
    for (const key of ['locationText', 'locationId', 'locationName', 'latitude', 'longitude', 'room', 'online'] as const) {
      Object.assign(event, { [key]: flyer[key] }); fields.push(key);
    }
  }
  if (fields.length) {
    event.confidence = Math.min(email.confidence, flyer.confidence);
    event.publishable = event.timePrecision === 'exact' && !!(event.locationText || event.online) && event.confidence >= 0.7;
  }
  return { event, fields };
}

export async function enrichAttachments(input: ExtractionInput, base: ExtractionResult, services: AttachmentServices,
  extract: (input: ExtractionInput, signal: AbortSignal) => Promise<ExtractionResult>, options: { signal?: AbortSignal } = {}): Promise<ExtractionResult> {
  if (!needsAttachments(base)) return base;
  const refs = attachmentRefs(input.attachments);
  if (!refs.length) return base;
  const result = { ...base, events: base.events.map(e => ({ ...e })), notes: [...base.notes] };
  if (active >= 2) { result.notes.push('attachment processing deferred: concurrency limit'); return result; }
  active++;
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(LIMITS.milliseconds)]) : AbortSignal.timeout(LIMITS.milliseconds);
  const budget = { bytes: 0 };
  const seen = new Set<string>();
  try {
    for (const ref of refs) {
      if ((base.events.length > 0 && !needsAttachments(result)) || signal.aborted) break;
      if (budget.bytes >= LIMITS.totalBytes) { result.notes.push('attachment total byte limit reached'); break; }
      try {
        const content = await abortable(cachedText(ref, services, signal, budget), signal);
        if (!content.text.trim() || seen.has(content.hash)) continue;
        seen.add(content.hash);
        // Extract each flyer independently: concatenation can splice unrelated events together.
        const links = find(content.text).filter(l => l.type === 'url' && /^https?:\/\//i.test(l.value))
          .map(l => l.href).filter(l => new URL(l).hostname !== 'lists.princeton.edu').slice(0, 40);
        const flyer = await abortable(extract({ ...input, subject: input.subject, body: content.text,
          attachments: [], links, organizationId: input.organizationId, organizationName: input.organizationName }, signal), signal);
        signal.throwIfAborted();
        if (!base.events.length && flyer.notes.some(note => note.startsWith('date inferred from send day:'))) {
          result.notes.push(`attachment ${ref.id}: no reliable event day; kept email extraction`);
          continue;
        }
        if (!flyer.events.length) result.notes.push(`attachment ${ref.id}: no usable event recovered`);
        let derived: string[] = [];
        if (!base.events.length) {
          for (const e of flyer.events) {
            const fields = Object.keys(e).filter(k => !['hostOrganizationId', 'hostOrganizationName', 'attachmentEvidence', 'flyer'].includes(k));
            result.events.push({ ...e, hostOrganizationId: input.organizationId ?? null, hostOrganizationName: input.organizationName ?? null,
              attachmentEvidence: [{ attachmentId: ref.id, hash: content.hash, method: content.method, fields }] });
            derived.push(...fields);
          }
        } else if (result.events.length === 1 && flyer.events.length === 1 && day(result.events[0].startsAt) === day(flyer.events[0].startsAt)) {
          const conflicting = (result.events[0].timePrecision === 'exact' && flyer.events[0].timePrecision === 'exact' && result.events[0].startsAt !== flyer.events[0].startsAt)
            || !!(result.events[0].locationText && flyer.events[0].locationText && result.events[0].locationText !== flyer.events[0].locationText);
          if (conflicting)
            result.notes.push(`attachment ${ref.id}: conflicting details; explicit email facts take precedence`);
          const merged = merge(result.events[0], flyer.events[0]);
          if (conflicting) { merged.event.publishable = false; merged.event.confidence = Math.min(0.69, merged.event.confidence); }
          derived = merged.fields;
          result.events[0] = { ...merged.event, attachmentEvidence: [...(result.events[0].attachmentEvidence ?? []),
            { attachmentId: ref.id, hash: content.hash, method: content.method, fields: derived }] };
        } else if (flyer.events.length) result.notes.push(`attachment ${ref.id}: ambiguous event association; kept email facts`);
        if (derived.length) {
          result.notes.push(`attachment ${ref.id} (${content.method}): ${[...new Set(derived)].join(', ')}`);
          // A candidate is deliberately not a URL. Publishing requires the separate hosting decision.
          if (content.mime !== 'application/pdf' && content.width && content.height && content.width >= 300 && content.height >= 300
            && content.width / content.height > 0.4 && content.width / content.height < 2) {
            for (const e of result.events.filter(e => e.attachmentEvidence?.some(p => p.hash === content.hash)))
              e.flyer = { attachmentId: ref.id, hash: content.hash, mime: content.mime, width: content.width, height: content.height, requiresHosting: true };
          }
        }
      } catch {
        // Never include source URLs, parser output, or fetch errors in notes.
        result.notes.push(`attachment ${ref.id}: failed, unsupported, or exceeded limits; kept email extraction`);
      }
    }
    if (signal.aborted) result.notes.push('attachment processing deadline reached');
    result.isEventAnnouncement = result.events.length > 0;
    return result;
  } finally { active--; }
}
