import type { Sql } from '../store/db.ts';
import { ATTACHMENT_VERSION } from './types.ts';
import type { ArtifactCache } from './selection-types.ts';

export function artifactCache(sql?: Sql): ArtifactCache {
  const entries = new Map<string, { value: unknown; expires: number }>();
  return {
    async get(key) {
      if (sql) {
        const [row] = await sql`SELECT result FROM attachment_cache WHERE key = ${key} AND version = ${ATTACHMENT_VERSION} AND expires_at > now()`;
        return row?.result;
      }
      const entry = entries.get(key);
      if (entry && entry.expires > Date.now()) return entry.value;
      entries.delete(key);
    },
    async set(key, value) {
      const seconds = key.startsWith('stage-url:') ? 3600 : 30 * 86400;
      if (sql) {
        await sql`INSERT INTO attachment_cache (key, version, result, expires_at)
          VALUES (${key}, ${ATTACHMENT_VERSION}, ${sql.json(value as never)}, now() + make_interval(secs => ${seconds}))
          ON CONFLICT (key) DO UPDATE SET version = excluded.version, result = excluded.result, expires_at = excluded.expires_at`;
        await sql`DELETE FROM attachment_cache WHERE expires_at < now() OR key IN
          (SELECT key FROM attachment_cache ORDER BY expires_at DESC OFFSET 5000)`;
      } else {
        entries.delete(key); entries.set(key, { value, expires: Date.now() + seconds * 1000 });
        while (entries.size > 128) entries.delete(entries.keys().next().value!);
      }
    }
  };
}
