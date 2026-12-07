/** Explicit stand-in mode by default; live Haiku requires a separate flag and credential. */
import { readFile, writeFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { discoverSampleGroups } from '../src/attachments/sample-groups.ts';
import { memoryCache } from '../src/attachments/cache.ts';
import { artifactCache } from '../src/attachments/artifact-cache.ts';
import { processAttachment, prepareForSelection } from '../src/attachments/local.ts';
import { selectWithJev } from '../src/attachments/selector.ts';
import { haikuExtractor, HaikuResultSchema } from '../src/attachments/haiku.ts';
import { analyzeEmail } from '../src/analyze.ts';
import { selectionVersion } from '../src/attachments/selection-config.ts';
import { LIMITS, type AttachmentServices } from '../src/attachments/types.ts';

const standIn = process.argv.includes('--stand-in');
const liveHaiku = process.argv.includes('--live-haiku');
if (standIn === liveHaiku) throw new Error('Choose exactly one of --stand-in or --live-haiku; no silent provider replacement is allowed');
if (liveHaiku && !process.env.ANTHROPIC_API_KEY) throw new Error('Configure ANTHROPIC_API_KEY locally before --live-haiku');
const liveJev = process.argv.includes('--live-jev') || liveHaiku;
if (liveJev && !process.env.TYPESAFE_API_KEY) throw new Error('Configure TYPESAFE_API_KEY locally first');
process.env.EVENT_EXTRACTOR = 'rules';
process.env.ATTACHMENT_EXTRACTION = 'jev-haiku';
const directory = resolve(process.argv.find(arg => arg.startsWith('--directory='))?.slice('--directory='.length) ?? 'data/attachment-experiment');
const Annotation = z.object({ file: z.string(), hash: z.string(), expectedUseful: z.boolean(), result: HaikuResultSchema });
const annotations = z.object({ version: z.string(), source: z.string(), readings: z.array(Annotation) })
  .parse(JSON.parse(await readFile(join(directory, 'stand-in-readings.json'), 'utf8')));
const byHash = new Map(annotations.readings.map(a => [a.hash, a]));
const groups = await discoverSampleGroups(directory);
const fixtureBytes = new Map<string, Buffer>();
for (const group of groups) for (const file of group.files) {
  const path = join(directory, file.file);
  if ((await stat(path)).size > LIMITS.fileBytes) throw new Error('Sample byte limit');
  const bytes = await readFile(path);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (!byHash.has(hash)) throw new Error(`Image needs an explicit assistant reading before stand-in testing: ${file.file}`);
  fixtureBytes.set(hash, bytes);
}
const modelCache = artifactCache();
const report: unknown[] = [];
const counters = { downloads: 0, jevCalls: 0, standInCalls: 0, anthropicCalls: 0, jevInputTokens: 0, jevOutputTokens: 0 };
let truePositive = 0, falsePositive = 0, trueNegative = 0, falseNegative = 0, uncertain = 0;

for (const group of groups) {
  const scenarios = ['original-email', 'flyer-only', ...(group.files.some(f => !f.expectedUseful) ? ['no-useful-attachments'] : [])];
  for (const scenario of scenarios) {
    const files = scenario === 'no-useful-attachments' ? group.files.filter(f => !f.expectedUseful) : group.files;
    const locatorToHash = new Map<string, string>();
    const before = { ...counters };
    const services: AttachmentServices = { cache: memoryCache(), process: processAttachment,
      async download(ref, signal, maxBytes) {
        signal.throwIfAborted(); counters.downloads++;
        const hash = locatorToHash.get(new URL(ref.url).searchParams.get('A3')!)!;
        const bytes = fixtureBytes.get(hash)!;
        if (bytes.length > maxBytes) throw new Error('Bundle byte limit');
        return bytes;
      },
      selection: { version: `${selectionVersion()}:${standIn ? 'stand-in' : 'live-haiku'}:${annotations.version}:${liveJev ? 'live-jev' : 'label-selector'}`,
        provider: standIn ? 'stand-in' : 'haiku', missingCredentials: () => [], cache: modelCache, prepare: prepareForSelection,
        async classify(context, prepared, signal) {
          const annotation = byHash.get(prepared.hash)!;
          if (!liveJev) return { probability: annotation.expectedUseful ? 0.99 : 0.01, model: 'label-selector-not-Jev' };
          const result = await selectWithJev(context, prepared, signal);
          counters.jevCalls++; counters.jevInputTokens += result.usage?.input_tokens ?? 0; counters.jevOutputTokens += result.usage?.output_tokens ?? 0;
          const positive = result.probability >= 0.6, negative = result.probability <= 0.15;
          if (!positive && !negative) uncertain++;
          else if (annotation.expectedUseful) { if (positive) truePositive++; else falseNegative++; }
          else { if (negative) trueNegative++; else falsePositive++; }
          return result;
        },
        async extract(context, prepared, signal) {
          if (liveHaiku) { counters.anthropicCalls++; return haikuExtractor()(context, prepared, signal); }
          const reading = byHash.get(prepared.hash)!;
          return haikuExtractor({ provider: 'stand-in', transport: async () => {
            counters.standInCalls++;
            return { model: 'assistant-image-reading', stop_reason: 'end_turn', parsed_output: structuredClone(reading.result) };
          } })(context, prepared, signal);
        }
      }
    };
    const attachments = [];
    for (const file of files) {
      const reading = annotations.readings.find(a => a.file === file.file)!;
      // Opaque content locators: the production selector never receives filename labels.
      locatorToHash.set(reading.hash, reading.hash);
      attachments.push({ url: `https://lists.princeton.edu/cgi-bin/wa?A3=${reading.hash}&P=1&T=${file.file.endsWith('.pdf') ? 'application/pdf' : file.file.endsWith('.png') ? 'image/png' : 'image/jpeg'}` });
    }
    const result = await analyzeEmail({ subject: group.subject, body: scenario === 'original-email' ? group.body : 'See attached flyer.',
      sentAt: group.sentAt.toISOString(), senderName: group.senderName, senderEmail: group.senderEmail, listserv: 'ROCKYWIRE', attachments }, { attachments: services });
    const delta = Object.fromEntries(Object.entries(counters).map(([k, v]) => [k, v - before[k as keyof typeof before]]));
    if (scenario === 'no-useful-attachments' && (result.extraction.events.length || delta.standInCalls || delta.anthropicCalls)) process.exitCode = 1;
    report.push({ group: group.name, scenario, fixtureLabels: files, counters: delta, result });
    console.log(`${group.name}/${scenario}: ${result.extraction.events.length} event(s), ${delta.jevCalls} live Jev call(s), ${delta.standInCalls} stand-in extraction(s)`);
  }
}
await writeFile(join(directory, standIn ? 'selection-stand-in-results.json' : 'selection-live-results.json'), JSON.stringify({
  warning: standIn ? 'Haiku was NOT called. Extraction responses are explicitly supplied assistant image readings; they do not measure Haiku accuracy, latency, or cost.'
    : 'Live Jev and Haiku requested. Inspect results against the independent image readings; counters are not a provider invoice.',
  liveJev, counters, selectionConfusion: { truePositive, falsePositive, trueNegative, falseNegative, uncertain }, report
}, null, 2), { mode: 0o600 });
