import { createHash } from 'node:crypto';
import { cleanMediaUrl, type MediaRef } from '../core/media.ts';
import { PREVIEW_LIMITS, PREVIEW_VERSION, type PublishedPreview, type PreviewServices, type PreviewResult } from './types.ts';
export const hash = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');
export function previewRefs(refs: MediaRef[]): MediaRef[] {
  const seen = new Set<string>();
  return refs.flatMap(ref => {
    const url = cleanMediaUrl(ref.url);
    if (!url || new URL(url).origin !== 'https://lists.princeton.edu' || seen.has(url)) return [];
    seen.add(url);
    if (/\b(?:logo|icon|avatar|signature|tracking|spacer)\b/i.test(`${ref.name} ${ref.alt}`)
      || (ref.width && ref.width < 300) || (ref.height && ref.height < 300)) return [];
    const type = new URL(url).searchParams.get('T')?.split(';')[0].toLowerCase();
    if (type && !['image/png','image/jpeg','application/pdf'].includes(type)) return [];
    return [{ ...ref, url }];
  });
}
export function publicPreviewUrl(value: string): boolean {
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && u.hostname !== 'lists.princeton.edu'; }
  catch { return false; }
}
const pending = new WeakMap<object, Map<string, Promise<PreviewResult>>>();
let active = 0;
export async function selectPreview(refs: MediaRef[], services: PreviewServices, options: { signal?: AbortSignal } = {}): Promise<PreviewResult> {
  const candidates = previewRefs(refs);
  if (!candidates.length) return { status: 'none' };
  // Do not select from an incompletely inspected bundle.
  if (candidates.length > PREVIEW_LIMITS.files) return { status: 'ambiguous' };
  let jobs = pending.get(services.cache);
  if (!jobs) pending.set(services.cache, jobs = new Map());
  const key = hash(`${services.scope}:${PREVIEW_VERSION}:${JSON.stringify(candidates)}`);
  if (jobs.has(key)) return jobs.get(key)!;
  if (active >= 2) return { status: 'failed' };
  active++;
  const deadline = AbortSignal.timeout(PREVIEW_LIMITS.milliseconds);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const bounded = <T>(promise: Promise<T>) => new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error('Preview deadline'));
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) { abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
  });
  const work = (async (): Promise<PreviewResult> => {
    let total = 0;
    const valid: { ref: MediaRef; value: PublishedPreview; bytes?: Buffer; contentKey: string }[] = [];
    const hashes = new Set<string>();
    for (const ref of candidates) {
      try {
        signal.throwIfAborted();
        const alias = `url:${hash(`${services.scope}:${PREVIEW_VERSION}:${ref.url}`)}`;
        let value = await bounded(services.cache.get(alias));
        let ready: Buffer | undefined; let contentKey = '';
        if (!value) {
          const bytes = await bounded(services.download(ref, signal, Math.min(PREVIEW_LIMITS.fileBytes, PREVIEW_LIMITS.totalBytes - total)));
          total += bytes.length;
          if (!bytes.length || bytes.length > PREVIEW_LIMITS.fileBytes || total > PREVIEW_LIMITS.totalBytes) throw new Error();
          const sourceHash = hash(bytes);
          contentKey = `content:${hash(`${services.scope}:${PREVIEW_VERSION}:${sourceHash}`)}`;
          value = await bounded(services.cache.get(contentKey));
          if (!value) {
            const prepared = await bounded(services.prepare(bytes, signal));
            value = { url: '', hash: sourceHash, width: prepared.width, height: prepared.height };
            ready = prepared.bytes;
          }
        }
        if (hashes.has(value.hash)) continue;
        hashes.add(value.hash); valid.push({ ref, value, bytes: ready, contentKey });
      } catch {
        // Unknown candidate could be the real flyer. Avoid publishing another one by mistake.
        return { status: 'failed' };
      }
    }
    const explicit = valid.filter(v => /\b(?:flyer|flier|poster)\b/i.test(`${v.ref.name} ${v.ref.alt}`));
    const chosen = valid.length === 1 ? valid[0] : explicit.length === 1 ? explicit[0] : undefined;
    if (!chosen) return { status: 'ambiguous' };
    try {
      if (!chosen.value.url) {
        chosen.value.url = await bounded(services.upload(chosen.bytes!, hash(chosen.bytes!), signal));
        if (!publicPreviewUrl(chosen.value.url)) throw new Error();
        await bounded(services.cache.set(chosen.contentKey, chosen.value));
      }
      if (!publicPreviewUrl(chosen.value.url)) throw new Error();
      await bounded(services.cache.set(`url:${hash(`${services.scope}:${PREVIEW_VERSION}:${chosen.ref.url}`)}`, chosen.value));
      return { status: 'ready', preview: chosen.value };
    } catch { return { status: 'failed' }; }
  })();
  jobs.set(key, work);
  try { return await work; } finally { active--; jobs.delete(key); }
}
