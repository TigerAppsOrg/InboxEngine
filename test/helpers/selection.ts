import { createHash } from 'node:crypto';
import type { AttachmentRef, AttachmentServices } from '../../src/attachments/types.ts';
import { memoryCache } from '../../src/attachments/cache.ts';
import { artifactCache } from '../../src/attachments/artifact-cache.ts';
import { haikuExtractor, type HaikuTransport } from '../../src/attachments/haiku.ts';

export const rawEvent = { title: 'Campus workshop', summary: 'A campus workshop.', start_local: '2026-11-30T19:00', end_local: null,
  location_text: 'Frist MPR', online: false, tags: ['social event'], free_food: false, rsvp_url: null, rsvp_evidence: null, host: 'Attachment host' };
export const selectionInput = { subject: 'See flyer', body: 'Details are attached.', sentAt: new Date('2026-11-30T20:00:00Z'),
  organizationId: 'original-host', organizationName: 'Original host' };
export const selectionRef = (i: number): AttachmentRef => ({ id: `ref${i}`, name: `image-${i}.png`, kind: 'image',
  url: `https://lists.princeton.edu/cgi-bin/wa?A3=${i}&P=1&T=image/png` });
export function selectionFixture(probabilities = [0.95], transport?: HaikuTransport) {
  const calls = { downloads: 0, preparations: 0, selections: 0, extractions: 0 };
  const services: AttachmentServices = { cache: memoryCache(),
    async download(ref) { calls.downloads++; return Buffer.from(new URL(ref.url).searchParams.get('A3')!); },
    async process() { throw new Error('OCR must not run in the selected-image path'); },
    selection: { version: 'test-stand-in-v1', provider: 'stand-in', missingCredentials: () => [], cache: artifactCache(),
      async prepare(bytes) { calls.preparations++; return { hash: createHash('sha256').update(bytes).digest('hex'), mime: 'image/png',
        pages: 1, width: 700, height: 1000, text: bytes.toString(), images: [Buffer.from('test-png')], extractionImages: [Buffer.from('test-png-hires')] }; },
      async classify(_context, attachment) { calls.selections++; return { probability: probabilities[Number(attachment.text)] ?? 0.01, model: 'test-jev' }; },
      async extract(context, attachment, signal) {
        calls.extractions++;
        return haikuExtractor({ provider: 'stand-in', transport: transport ?? (async () => ({ model: 'manual-stand-in', stop_reason: 'end_turn',
          parsed_output: { is_event_announcement: true, events: [rawEvent] } })) })(context, attachment, signal);
      }
    }
  };
  return { services, calls };
}
