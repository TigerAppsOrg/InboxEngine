import type { Sql } from '../store/db.ts';
import type { MediaRef } from '../core/media.ts';
import { PREVIEW_VERSION, type PreviewServices } from './types.ts';
import { hash, previewRefs, selectPreview } from './select.ts';
import { previewServices } from './runtime.ts';
/** Separate from event extraction: attaching an image never changes event facts. */
export async function forwardFlyer(sql: Sql, messageId: string, injected?: PreviewServices) {
  if (!injected && process.env.FLYER_PREVIEWS !== 'true') return;
  const [message] = await sql`SELECT media, complete, canonical_id, flyer_preview_key, flyer_preview_status, flyer_preview_at, flyer_preview_url
    FROM messages WHERE id = ${messageId}`;
  if (!message?.complete || message.canonicalId) return;
  const events = await sql`SELECT id FROM events WHERE message_id = ${messageId} AND source = 'listserv' AND status = 'active' AND publishable ORDER BY id`;
  if (!events.length) return;
  let services: PreviewServices;
  try { services = injected ?? previewServices(sql); } catch { return; } // Disabled/misconfigured storage cannot break ingestion.
  const refs = previewRefs((message.media ?? []) as MediaRef[]);
  const key = hash(JSON.stringify([PREVIEW_VERSION, services.scope, refs, events.map(e => e.id)]));
  if (message.flyerPreviewKey === key && (message.flyerPreviewStatus !== 'failed'
    || Date.now() - new Date(message.flyerPreviewAt as string).getTime() < 3600_000)) return;
  // Without reading the flyer, association with several events would be speculation.
  const result = events.length !== 1 ? { status: 'ambiguous' as const } : await selectPreview(refs, services);
  await sql.begin(async tx => {
    // Match saveExtraction's lock order (events then message). A slow preview must not
    // attach old media after another ingestion changes the canonical message/events.
    const currentEvents = await tx`SELECT id FROM events WHERE message_id = ${messageId}
      AND source = 'listserv' AND status = 'active' AND publishable ORDER BY id FOR UPDATE`;
    const [current] = await tx`SELECT media, complete, canonical_id FROM messages WHERE id = ${messageId} FOR UPDATE`;
    if (!current?.complete || current.canonicalId) return;
    const currentKey = hash(JSON.stringify([PREVIEW_VERSION, services.scope,
      previewRefs((current.media ?? []) as MediaRef[]), currentEvents.map(e => e.id)]));
    if (currentKey !== key) return;
    if ((result.status === 'none' || result.status === 'ambiguous') && message.flyerPreviewUrl) {
      await tx`UPDATE events SET image_url = NULL, updated_at = now(), revision = nextval('revision_seq')
        WHERE message_id = ${messageId} AND source = 'listserv' AND image_url = ${String(message.flyerPreviewUrl)}`;
    }
    if (result.status === 'ready' && 'preview' in result && result.preview) {
      await tx`UPDATE events SET image_url = ${result.preview.url}, updated_at = now(), revision = nextval('revision_seq')
        WHERE id = ${String(events[0].id)} AND status = 'active' AND source = 'listserv' AND publishable
          AND image_url IS DISTINCT FROM ${result.preview.url}`;
    }
    await tx`UPDATE messages SET flyer_preview_key = ${key}, flyer_preview_status = ${result.status}, flyer_preview_at = now(),
      flyer_preview_url = ${result.status === 'ready' && 'preview' in result ? result.preview?.url ?? null : result.status === 'failed' ? message.flyerPreviewUrl as string ?? null : null}
      WHERE id = ${messageId}`;
  });
}
/** Bounded retries and initial preview generation for recent, already-extracted messages. No extraction/backfill. */
export async function refreshFlyers(sql: Sql) {
  if (process.env.FLYER_PREVIEWS !== 'true') return;
  const rows = await sql`SELECT m.id FROM messages m WHERE m.complete AND m.canonical_id IS NULL
    AND m.sent_at > now() - interval '14 days'
    AND (m.flyer_preview_status IS NULL OR (m.flyer_preview_status = 'failed' AND m.flyer_preview_at < now() - interval '1 hour'))
    AND EXISTS (SELECT 1 FROM events e WHERE e.message_id = m.id AND e.source = 'listserv' AND e.status = 'active' AND e.publishable
      AND COALESCE(e.ends_at, e.starts_at) > now())
    ORDER BY m.flyer_preview_at NULLS FIRST, m.sent_at DESC LIMIT 10`;
  for (const row of rows) await forwardFlyer(sql, String(row.id));
}
