import { z } from 'zod';

const Field = z.enum(['title', 'startsAt', 'endsAt', 'locationText', 'hostOrganizationName', 'rsvpUrl', 'freeFood']);
export const ExperimentSample = z.object({
  file: z.string(), subject: z.string(), sentAt: z.iso.datetime(),
  // partialRecord matters: enum-keyed record requires every field in Zod 4.
  candidates: z.partialRecord(Field, z.array(z.string()).min(1).max(100)),
  expected: z.record(z.string(), z.string().nullable())
}).refine(sample => Object.keys(sample.candidates).length > 0
  && Object.keys(sample.expected).length === Object.keys(sample.candidates).length
  && Object.entries(sample.expected).every(([field, value]) => {
    const choices = sample.candidates[field as z.infer<typeof Field>];
    return choices && (value === null || choices.includes(value));
  }), 'Each scored field needs a candidate menu and an expected value from that menu, or null');

export const ExperimentManifest = z.object({
  samples: z.array(ExperimentSample).min(1).max(10),
  repeats: z.number().int().min(1).max(3).default(1),
  inputUsdPerMillion: z.number().nonnegative().optional(),
  outputUsdPerMillion: z.number().nonnegative().optional()
});
