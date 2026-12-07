import { ListservClient } from '../listserv/client.ts';
import type { Sql } from '../store/db.ts';
import { memoryCache, databaseCache } from './cache.ts';
import { processAttachment, prepareForSelection } from './local.ts';
import { selectWithJev } from './selector.ts';
import { haikuExtractor } from './haiku.ts';
import { artifactCache } from './artifact-cache.ts';
import { selectionVersion } from './selection-config.ts';
import type { AttachmentServices } from './types.ts';
const client = new ListservClient();
const cache = memoryCache();
const databaseCaches = new WeakMap<object, ReturnType<typeof databaseCache>>();
const artifacts = artifactCache();
const databaseArtifacts = new WeakMap<object, ReturnType<typeof artifactCache>>();
export function attachmentServices(sql?: Sql): AttachmentServices {
  let selected = cache;
  if (sql) {
    selected = databaseCaches.get(sql) ?? databaseCache(sql);
    databaseCaches.set(sql, selected);
  }
  let modelCache = artifacts;
  if (sql) { modelCache = databaseArtifacts.get(sql) ?? artifactCache(sql); databaseArtifacts.set(sql, modelCache); }
  return { download: (ref, signal, maxBytes) => client.downloadAttachment(ref.url, signal, maxBytes),
    process: processAttachment, cache: selected,
    ...(process.env.ATTACHMENT_EXTRACTION === 'jev-haiku' ? { selection: {
      version: selectionVersion(), provider: 'haiku' as const,
      missingCredentials: () => ['TYPESAFE_API_KEY', 'ANTHROPIC_API_KEY'].filter(name => !process.env[name]),
      cache: modelCache, prepare: prepareForSelection, classify: selectWithJev, extract: haikuExtractor()
    } } : {}) };
}
