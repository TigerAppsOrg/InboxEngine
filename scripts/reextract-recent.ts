/** Explicit, bounded maintenance tool. Dry-run unless --apply; never runs during deployment. */
import { db, closeDb } from '../src/store/db.ts';
import { extractEvents, extractionVersion } from '../src/events/index.ts';
import { saveExtraction } from '../src/pipeline.ts';
import { attachmentServices } from '../src/attachments/runtime.ts';
import { attachmentEnabled } from '../src/attachments/enrich.ts';
import type { AttachmentRef } from '../src/attachments/types.ts';
import { markDuplicates } from '../src/sources/mpu-events.ts';

const args = process.argv.slice(2);
const days = Number(args.find(a => a.startsWith('--days='))?.split('=')[1] ?? 14);
const limit = Number(args.find(a => a.startsWith('--limit='))?.split('=')[1] ?? 25);
if (!Number.isInteger(days) || days < 1 || days > 45 || !Number.isInteger(limit) || limit < 1 || limit > 100)
  throw new Error('Use --days=1..45 and --limit=1..100');
const sql = db();
try {
  const rows = await sql`SELECT * FROM messages WHERE canonical_id IS NULL AND complete = true
    AND sent_at >= now() - make_interval(days => ${days}) AND sent_at <= now()
    AND (extraction_version IS DISTINCT FROM ${extractionVersion()} OR ${args.includes('--retry-failures')}
      AND (extraction_notes::text LIKE '%attachment%failed%' OR extraction_notes::text LIKE '%attachment%deferred%' OR extraction_notes::text LIKE '%attachment%deadline%'
        OR attachment_processing->>'status' IN ('unavailable', 'partial', 'failed')))
    ORDER BY sent_at DESC LIMIT ${limit}`;
  console.log(`${args.includes('--apply') ? 'Applying' : 'Dry run:'} ${rows.length} recent canonical messages (maximum ${limit}).`);
  if (args.includes('--apply')) {
    for (const row of rows) {
      const result = await extractEvents({ subject: String(row.subject), body: String(row.bodyText), sentAt: new Date(row.sentAt as string),
        links: row.links as string[], attachments: row.media as AttachmentRef[], listserv: String(row.listserv),
        organizationId: row.organizationId as string | null, organizationName: row.organizationName as string | null }, undefined,
        { attachments: attachmentEnabled() ? attachmentServices(sql) : undefined });
      await saveExtraction(sql, String(row.id), result);
    }
    if (rows.length) await markDuplicates(sql);
  }
} finally { await closeDb(); }
