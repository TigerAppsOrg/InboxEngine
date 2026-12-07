import type { Sql } from '../store/db.ts';
import { ListservClient } from '../listserv/client.ts';
import { preparePreview } from './prepare.ts';
import { previewUploader, storageConfig } from './storage.ts';
import type { PreviewServices, PublishedPreview } from './types.ts';
const services = new WeakMap<object, PreviewServices>();
export function previewServices(sql: Sql): PreviewServices {
  const known = services.get(sql); if (known) return known;
  const config = storageConfig(); const client = new ListservClient();
  const value: PreviewServices = { scope: JSON.stringify(config),
    download: (ref, signal, maxBytes) => client.downloadAttachment(ref.url, signal, maxBytes), prepare: preparePreview,
    upload: previewUploader(config), cache: postgresPreviewCache(sql) };
  services.set(sql, value); return value;
}

/** Private metadata cache; source binaries and authenticated URLs never enter it. */
export function postgresPreviewCache(sql: Sql): PreviewServices['cache'] {
  return {
      async get(key) {
        const [row] = await sql`SELECT value FROM flyer_preview_cache WHERE key = ${key} AND expires_at > now()`;
        return row ? row.value as PublishedPreview : null;
      },
      async set(key, result) {
        const seconds = key.startsWith('url:') ? 3600 : 30 * 86400;
        await sql`INSERT INTO flyer_preview_cache (key, value, expires_at) VALUES (${key}, ${sql.json(result)}, now() + make_interval(secs => ${seconds}))
          ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`;
        await sql`DELETE FROM flyer_preview_cache WHERE expires_at < now() OR key IN
          (SELECT key FROM flyer_preview_cache ORDER BY expires_at DESC OFFSET 5000)`;
      }
  };
}
