# Attachment extraction and experiment

## Status and decision

The current plan is implemented as opt-in `ATTACHMENT_EXTRACTION=jev-haiku`: email completeness
gate → Jev attachment relevance → native Haiku extraction → validation/merge. See
[configuration, privacy, caching and stand-in validation](attachment-selection.md). The default
remains off and hosting remains deferred. Jev was tested live on the supplied mixed bundles;
Haiku is prepared but has only been tested with explicit assistant stand-in responses, not live
provider calls. The legacy `local` OCR path remains available for comparison.

Earlier four-flyer comparisons scored 52/52 field checks for direct Jev images versus 46/52 for
OCR text. See the [measured comparison and its limitations](attachment-comparison.md). Those
were supplied candidate choices, not unrestricted extraction. Actual PDF samples have not yet
been supplied; synthetic tests cover embedded-text and scanned PDFs.

Initial local checks show that stylized titles and busy backgrounds can defeat OCR even when
date/location text is readable. The draft manifest and local OCR output remain in the ignored
sample directory. The final manifest uses the supplied send timestamps. One supplied flyer lists
multiple sessions plus an application window; a scalar start-time score must not collapse those
sessions or treat an application opening as an attendable event.

Official TypeSafe documentation checked on 2026-11-30:

- [API](https://docs.typesafe.ai/api/system-one): `POST https://api.typesafe.ai/v1/systemone`,
  bearer `TYPESAFE_API_KEY`, `state`, typed `questions`, `answers`, and token `usage`.
- [Images](https://docs.typesafe.ai/images): PNG/JPEG assets, experimental image opt-in header,
  base64 `assets` referenced in `state`; dimensions 280–1568 each side. PDFs need local rendering.
- [Primitives](https://docs.typesafe.ai/primitives): choices, scores, yes/no judgments and boxes;
  arbitrary text generation is not an output primitive. Exact titles, summaries and arbitrary
  venues cannot be requested as a generic event JSON response.
- [Models/pricing](https://docs.typesafe.ai/models): Jev 1.14 input $0.042 per million tokens,
  output free at the verification date. Image tokens are included in input usage. The experiment
  pins `jev-1.14.0` by default and records the returned model. Check rates again before billing use.

## Run the comparison

1. Run `bun install`, then `bun run configure:jev` in an interactive terminal. Paste the key at
   the hidden prompt. This writes ignored `.env.local` with mode 0600; do not share that file.
2. Put 3–6 representative flyers in ignored `data/attachment-experiment/`, including a PNG/JPEG,
   an embedded-text PDF, and a scanned PDF. Use files you are comfortable sending to TypeSafe.
3. Copy `docs/attachment-experiment.example.json` into that directory as `manifest.json`.
   Set each subject and actual email send timestamp. Freeze candidate menus before scoring:
   use plausible distractors, absent fields, and unknown/out-of-menu answers. Keep a separate
   held-out sample set. Expected values never enter requests. Menus are shared between arms.
4. Run `bun run experiment:attachments data/attachment-experiment/manifest.json`.
   At most 10 files × 3 repeats × 2 requests are allowed per run; no automatic paid retries.

The image arm renders/resizes without OCR and sends images directly to Jev. The text arm uses
embedded PDF text or local Tesseract and sends only that text to Jev. Candidate menus are
provided to both, so this is a **closed candidate selection comparison**, not evidence that
Jev can extract unrestricted strings. Never derive the image arm's menus from expected answers
or OCR output while describing it as independent direct extraction.

The ignored `results.json` records correctness per field, preparation time, API time, total time,
returned model, input/output usage, errors, and estimated dollars at supplied rates. It contains
event facts, so treat it as private. Compare each arm's per-field accuracy, unknown/absent-field
errors, median and tail latency, and cost per correct complete event. No successful measurements
means no winner. Inspect incorrect values before choosing a runtime strategy. A separate
generative extractor or code-generated candidates will still be needed for unrestricted fields.

## Runtime behavior

`ATTACHMENT_EXTRACTION=off` is the default. `local` enables the legacy OCR path.
`jev-haiku` enables the staged native-image path described in [attachment selection](attachment-selection.md).
The limits and source-text-cache behavior below describe the legacy path unless noted otherwise.
Install Poppler (`pdfinfo`, `pdftotext`, `pdftoppm`) and Tesseract with English language data on
the runtime host before enabling. Sharp is a runtime dependency. Missing tools fail closed to
the email result, with a generic note. No deployment is performed by this change.

Ingestion normalizes and attributes the sender, reconciles canonical cross-posts, and only then
runs email extraction. Full recent messages alone qualify (default existing 45-day window).
Complete email details (exact start plus venue or online) prevent attachment downloads, even
if confidence alone is low. Zero email events still qualifies: an entire announcement can be
inside the flyer. HTTP `/v1/analyze` and MCP `analyze_email` accept additive `attachments` arrays
of `{ url, type? }`; inline media is discovered as well. Analyze has no canonical message store,
so it uses a bounded in-memory cache rather than claiming ingestion deduplication.

Only authenticated HTTPS LISTSERV `/cgi-bin/wa?A3=…` references are downloaded. Arbitrary external
URLs and redirects are rejected; no server-side fetch of caller-controlled internet hosts occurs.
Metadata is a locator, not proof of content type. Byte signatures and decoders accept PNG, JPEG,
or PDF only; SVG, animation, HTML/login pages and malformed data are rejected. Known tiny images
and filename/alt decorations are filtered in the legacy path. The staged selector judges relevance
without filename labels and inspects up to eight candidates, selecting at most three. Limits per extraction:

| Limit | Value |
|---|---:|
| Selected files | 3 |
| Bytes per file / downloaded total | 8 MiB / 16 MiB |
| PDF pages per file | 4 (larger documents rejected) |
| Image pixels | 20 million before resizing |
| Extracted text per file | 60,000 characters |
| Attachment phase deadline | 45 seconds |
| Concurrent attachment phases per process | 2 |

PDF text is extracted page by page. Pages with fewer than 30 non-whitespace text characters use
bounded rasterization and OCR; mixed PDFs retain both paths. This heuristic can miss a flyer
image on a page with substantial unrelated embedded text; review representative samples before
enabling. Native parsers run in killable subprocesses with bounded stdout and no API credentials
in their environment. This is process isolation, not an OS security sandbox or a hard RSS limit;
production should run the worker as an unprivileged account with a service/container memory cap.
Local OCR preserves resolution up to a 3,200-pixel longest side to retain small print. The
experiment's direct-image arm separately resizes to Jev's 1,568-pixel maximum; that API limit
does not apply to local OCR. Parser/cache version 3 also isolates the staged selection/extraction policy.
Temporary files are private and removed in `finally`; no raw attachment binaries are retained.

## Precedence and provenance

Each flyer is extracted independently, never concatenated into one bag of event facts. Existing
explicit email times and locations win. A single email event can borrow a missing time or
location from a single flyer event on the same campus-local day. Conflicts produce notes and
keep the result unpublishable for review;
multi-event associations abstain. If email produces no events, independently recovered flyer
events retain the email's resolved host rather than letting attachment instructions replace it.
All source text is untrusted data; LLM prompts retain that policy. Link text is never executed.
An attachment-only rules event inferred from a bare clock time cannot be promoted to an event
on the send day; without reliable day evidence the fallback abstains and records a note.

Event JSON adds `attachmentEvidence` (attachment ID, content hash, processing method, derived
field names) and `flyer` (selected image dimensions/hash and `requiresHosting: true`). Original
fields and meanings remain. Notes on the message/analyze result record derived fields and
generic failures. `imageUrl` remains null for LISTSERV attachments until a real browser-accessible
hosting path is agreed. A locator with session parameters stripped is still not a public image URL.

## Caching, privacy, and reprocessing

The additive migration creates a private text cache. Ingest uses Postgres; analyze uses at most
128 memory entries. Cache keys include parser version and SHA-256 of source bytes. A one-hour
hash-of-locator alias avoids repeat downloads; changed content behind the same locator may take
up to an hour to be noticed. Content entries expire after 30 days; writes remove expired entries
and cap the database cache at 5,000 entries. Expired data is no longer read; physical deletion
occurs on the next write. Normal database backups may retain older copies under backup policy.
Cache text is not exposed through the API. It is private mail content and must share the database's
access restrictions. Cached text, never resolved events, is reused so relative dates, hosts, and
source attribution are recomputed for each email. Concurrent requests share pending work within
a cache scope. Errors are not cached; unchanged ingested messages do not loop on failures.

LISTSERV sessions remain inside the client. Download URLs use a query allowlist retaining the
attachment byte offset `P`; session values are removed before storing new email bodies, links,
and media or caching extracted text. No pre-existing database scrub/backfill is run by this change.
Rules + local OCR keeps content on-host; LLM mode additionally sends extracted attachment text
to Anthropic. The Jev experiment sends either flyer images or extracted text to TypeSafe.

Extraction versions include the attachment mode, parser policy version, and LLM model; ingestion
compares the full version. Old full messages are not automatically scanned. To inspect a bounded
recent refresh, run `bun run reextract:recent --days=14 --limit=25` (dry-run). Explicit `--apply`
performs writes; `--retry-failures` also selects recent attachment failures. Limits are 45 days
and 100 messages per invocation. This tool is never invoked from deployment scripts. Check the
target database locally before applying; no production refresh has been run.

## Hosting proposal — agreement required before implementation

Hosting is explicitly deferred by the user. Finish and evaluate extraction before starting any
hosting implementation; the proposal below is for a later decision.

Keep extraction independent of publication. Recommend a dedicated private object-storage bucket
for any retained originals, and separately approved, sanitized flyer thumbnails for browser use.
Do not retain all originals by default. Retain originals only if a concrete product need and
retention policy are agreed. Use content hashes for object keys, strip metadata, re-encode images,
and handle withdrawals/deletions. Do not reuse the release-artifact bucket or its deployment role.

| Consideration | InboxEngine-served disk files | Private object storage + delivery layer |
|---|---|---|
| Authentication | Existing service bearer tokens cannot be attached by Forum's ordinary `<img>`; needs a Forum proxy or approved public thumbnail route | Private originals use server-side IAM; a proxy or CDN must supply browser authorization |
| Privacy | A public static route would publish archived mail images; filesystem paths must be hash-only | Bucket block-public-access; distinct originals/thumbnail policies; explicit thumbnail publication |
| Caching | Nginx can cache content-hashed files; app/proxy access checks must precede private cache hits | Immutable hash keys and CDN caching; private responses cannot share caches across users |
| Cost | Disk, backup and EC2 egress; no per-object requests, but worker/API share capacity | Stored GB-month + PUT/GET + delivery/egress + optional CDN/logging; lifecycle reduces retention |
| Operations | Disk limits, backups and deploy-independent asset paths; one-host dependency | Independent of releases/hosts; IAM, lifecycle and CDN configuration required |

Concrete proposed first release: publish only approved, sanitized flyer thumbnails for publishable
events, using a stable CDN URL backed by a private bucket. Keep full PDFs/originals private or
discard them. Approval to publish mail-derived thumbnails is a product/privacy decision; until
agreed, expose only the non-URL `flyer` candidate. For private-only delivery instead, add a Forum
same-origin image proxy with its own user authorization and server-side InboxEngine authentication;
never put the InboxEngine service token into browser URLs. Do not store expiring signed URLs in
event JSON, because browser caches and incremental sync will outlive their signatures.

Sizing example (assumptions, not observed traffic): 10,000 × 250 KB thumbnails is roughly 2.5 GB
stored; 100,000 uncached full-image views transfer roughly 25 GB. Monthly object-storage estimate
is `2.5 × storage_GB_month_rate + PUT_count × PUT_rate + origin_GET_count × GET_rate +
egress_GB × egress_rate + CDN/logging`. Local disk still incurs backups and egress. Region,
cache-hit ratio, free tier and existing commitments determine actual dollars; get an account-specific
quote from [AWS S3 pricing](https://aws.amazon.com/s3/pricing/) before enabling hosting. No hosting
infrastructure, routes, original-file retention, or public attachment URLs are implemented here.

## Forum companion work (separate repository)

- Bump `packages/inbox-engine` to the agreed InboxEngine commit in the Forum repository;
  never edit its checked-out submodule in place.
- Preserve existing `imageUrl → flyerUrl` mapping. Add evidence/candidate fields only if agreed
  with the consumer's schema. A `flyer` candidate is not a renderable URL.
- Validate staging migration, authentication, incremental cursor sync and revision updates,
  null images, withdrawal/deduplication, attribution, and browser image delivery once hosting exists.
- Check that no service token or session-dependent LISTSERV link reaches browser image URLs.
