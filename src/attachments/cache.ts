import type { Sql } from '../store/db.ts';
import { ATTACHMENT_VERSION, type AttachmentCache, type AttachmentText } from './types.ts';

/** Cache source text only: dates and hosts are always re-resolved against the current email. */
export function memoryCache(max = 128): AttachmentCache {
  const entries = new Map<string, { value: AttachmentText; expires: number }>();
  return {
    async get(key) { const entry = entries.get(key); if (entry && entry.expires > Date.now()) return entry.value; entries.delete(key); },
    async set(key, value) {
      entries.delete(key);
      entries.set(key, { value, expires: Date.now() + (key.startsWith('url:') ? 3600_000 : 30 * 86400_000) });
      while (entries.size > max) entries.delete(entries.keys().next().value!);
    }
  };
}
export function databaseCache(sql: Sql): AttachmentCache {
  return {
    async get(key) {
      const [row] = await sql`SELECT result FROM attachment_cache WHERE key = ${key} AND version = ${ATTACHMENT_VERSION} AND expires_at > now()`;
      return row?.result as AttachmentText | undefined;
    },
    async set(key, value) {
      await sql`INSERT INTO attachment_cache (key, version, result, expires_at)
        VALUES (${key}, ${ATTACHMENT_VERSION}, ${sql.json(value as never)}, now() + make_interval(secs => ${key.startsWith('url:') ? 3600 : 30 * 86400}))
        ON CONFLICT (key) DO UPDATE SET version = excluded.version, result = excluded.result, expires_at = excluded.expires_at`;
      await sql`DELETE FROM attachment_cache WHERE expires_at < now() OR key IN
        (SELECT key FROM attachment_cache ORDER BY expires_at DESC OFFSET 5000)`;
    }
  };
}
