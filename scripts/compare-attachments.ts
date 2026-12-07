import { readFile, writeFile, stat } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { ExperimentManifest } from '../src/attachments/experiment.ts';
import { attachmentImages, processAttachment } from '../src/attachments/local.ts';
import { compareWithJev } from '../src/attachments/jev.ts';
import { LIMITS } from '../src/attachments/types.ts';

const manifestPath = process.argv[2];
if (!manifestPath) throw new Error('Usage: bun run experiment:attachments data/attachment-experiment/manifest.json');
const manifest = ExperimentManifest.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
if (!process.env.TYPESAFE_API_KEY) throw new Error('Run bun run configure:jev first; do not pass keys in command arguments');
const report: unknown[] = [];
let successfulCalls = 0, failedCalls = 0, correctFields = 0, scoredFields = 0;
for (const sample of manifest.samples) {
  const path = resolve(dirname(manifestPath), sample.file);
  if ((await stat(path)).size > LIMITS.fileBytes) throw new Error('Sample exceeds byte limit');
  const bytes = await readFile(path);
  for (let repeat = 0; repeat < manifest.repeats; repeat++) {
    // Alternate order to reduce warm-up/order bias. Both arms receive identical candidate menus.
    for (const approach of repeat % 2 ? ['ocr', 'image'] as const : ['image', 'ocr'] as const) {
      const start = performance.now();
      try {
        const signal = AbortSignal.timeout(LIMITS.milliseconds);
        const content = approach === 'image' ? { images: await attachmentImages(bytes, signal) }
          : { text: (await processAttachment(bytes, signal)).text };
        const preprocessingMs = performance.now() - start;
        const result = await compareWithJev({ ...content, subject: sample.subject, sentAt: sample.sentAt, fields: sample.candidates as Record<string, string[]> }, { signal });
        const accuracy = Object.fromEntries(Object.entries(sample.expected).map(([field, expected]) => [field,
          { expected, actual: result.fields[field] ?? null, correct: Object.hasOwn(sample.candidates, field) && result.fields[field] === expected }]));
        successfulCalls++;
        for (const score of Object.values(accuracy)) { scoredFields++; if (score.correct) correctFields++; }
        const estimatedUsd = manifest.inputUsdPerMillion === undefined || manifest.outputUsdPerMillion === undefined ? null
          : (result.usage.input_tokens * manifest.inputUsdPerMillion + result.usage.output_tokens * manifest.outputUsdPerMillion) / 1_000_000;
        report.push({ file: sample.file, repeat, approach, preprocessingMs, totalMs: performance.now() - start, ...result, accuracy, estimatedUsd });
      } catch (error) {
        failedCalls++;
        report.push({ file: sample.file, repeat, approach, error: error instanceof Error ? error.message : 'experiment failed', totalMs: performance.now() - start });
      }
    }
  }
}
const output = resolve(dirname(manifestPath), 'results.json');
await writeFile(output, JSON.stringify({ limitation: 'Closed candidate selection, not unrestricted event extraction. No production strategy selected until representative samples are scored.',
  summary: { successfulCalls, failedCalls, correctFields, scoredFields }, report }, null, 2), { mode: 0o600 });
console.log(`Saved comparison to ${output}. Raw files and API keys are not included.`);
if (failedCalls) process.exitCode = 1;
