# Jev selection and Haiku extraction

## Current status

The opt-in `jev-haiku` attachment strategy is implemented. It checks email completeness, selects
useful attachments with Jev, then extracts selected attachments with native Haiku image input
(or embedded PDF text). The default remains `ATTACHMENT_EXTRACTION=off`. Hosting is deferred.
The earlier Jev/OCR-only constraint was superseded by the user's approval of this staged plan.

No Anthropic key is configured for this work yet. Live Jev selection was tested against the
supplied images, while extraction used explicit assistant image readings injected through the
same request-building, schema-validation and normalization adapter that Haiku will use. This
validates selection and integration; it does **not** measure Haiku accuracy, latency, or cost.

## Runtime flow

1. Ingestion reconciles canonical cross-posts before any extraction. Only complete, recent email
   qualifies under the existing extraction window. Analyze is stateless and uses an in-memory cache.
2. Extract email facts first. An exact start time and a location/online designation gate all
   attachment downloads and provider calls. Optional end times, tags and summaries alone do not
   trigger attachment processing. Zero email events still permits flyer-only recovery.
3. Verify both API credentials are available. Missing credentials return `unavailable` without
   downloading attachments or spending on Jev. No stand-in is ever installed by the runtime.
4. Inspect up to eight supported, sanitized LISTSERV references under the shared byte/time limits.
   Filename labels never influence production selection. Known tracking pixels are ignored.
5. Jev answers one narrow `noul` question per attachment: does it have specific event facts that
   can help fill the current gaps? Generic brochures, portraits, food photographs and logos do
   not qualify just because they resemble the email subject. No test labels or filenames go to Jev.
6. Probabilities ≥0.60 are selected; ≤0.15 are rejected. The strongest three positives can reach
   extraction. If there are no positives, at most one uncertain candidate can be tried. A Jev
   failure is treated as uncertainty, not a reason to send the whole bundle. Confident rejections
   never reach Haiku. Failures are not cached as permanent rejections.
7. Each chosen attachment is extracted independently. Images/scanned PDFs use native images;
   PDFs with sufficient embedded text on every page use that text. The schema permits multiple
   dated events, unknown fields and null end times. Code validates dates, converts Princeton-local
   times to UTC and resolves venue IDs. Invalid/refused/truncated output preserves email facts.
8. Explicit email details and sender attribution win. Matching events may fill missing time or
   location; ambiguous associations abstain. Conflicts stay unpublishable for review. Flyer-only
   results retain the email's resolved host, or a supported attachment host when no host was known.
   An unfamiliar host can remain a name without inventing a registry ID.

The native path does not run image OCR before Jev or Haiku. Legacy `local` OCR remains available
for comparison. Native preparation uses 1,568-pixel images for Jev and a separate higher-detail
profile for Haiku (2,576-pixel long edge, at most 4,784 visual patches). Animation and unsupported
signatures are rejected. Limits remain 8 MiB per source file, 16 MiB downloaded total, four PDF
pages per file, 20 million decoded source pixels, and 45 seconds for the attachment phase. Each
prepared image is capped at 6 MiB; prepared data is kept in memory only. Native parsers are
killable subprocesses, not an OS sandbox; retain the documented service/container memory cap.

## Configuration and future live validation

```sh
bun run configure:jev       # hidden prompt; TYPESAFE_API_KEY in ignored .env.local
bun run configure:haiku     # hidden prompt; ANTHROPIC_API_KEY in ignored .env.local
```

When ready to enable locally, use:

```dotenv
EVENT_EXTRACTOR=rules
ATTACHMENT_EXTRACTION=jev-haiku
JEV_MODEL=jev-1.14.0
ATTACHMENT_MODEL=claude-haiku-5-5
```

Keep `EVENT_EXTRACTOR=rules` if Haiku should be used only for selected attachments. Setting it to
`llm` separately enables the pre-existing email-text extractor and its model/cost. Apply migrations
004 and 005 to the intended local/staging database before using persistent ingestion. Nothing here
deploys or runs a backfill. `reextract:recent` remains dry-run by default; `--retry-failures` also
selects recent unavailable/partial/failed attachment attempts after credentials or services recover.

Provider contracts were checked against official documentation on 2026-12-01:

- [Jev System One](https://docs.typesafe.ai/api/system-one) and [Noul](https://docs.typesafe.ai/primitives/noul):
  `POST /v1/systemone`, bearer authentication, probability in `answers.useful.noul`, image opt-in header.
- [Haiku model](https://platform.claude.com/docs/en/models/haiku-5-5/overview),
  [vision](https://platform.claude.com/docs/en/build-with-claude/vision), and
  [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs):
  `claude-haiku-5-5`, image content blocks, `messages.parse`, `output_config.format` and validated JSON.
  The installed Anthropic SDK was inspected for the supported TypeScript request shape. Thinking
  is disabled, output is capped and SDK retries are disabled for the attachment adapter.

## Caching, privacy and payloads

Selection and structured extraction results are cached separately from raw binaries. Keys include
content SHA-256, prompt/model/preprocessing policy, provider identity, email/send-time context,
missing fields and known events. A one-hour hash-of-locator alias skips repeat downloads; content
entries expire after 30 days. Postgres shares the bounded 5,000-entry artifact cache; stateless
analyze keeps at most 128 artifact entries. Exact concurrent requests share pending work. Changed
context invalidates reuse, so relative dates and hosts are not borrowed across unrelated messages.
Provider identity is always part of the cache key, even if a test accidentally reuses a live version
string: stand-in outcomes cannot become live Haiku cache hits.

`attachmentProcessing` is additive on extraction/analyze results, stored messages, message reads
and message change feeds. It records strategy, status, gaps, decisions/actions, probabilities,
cache hits and whether extraction used Haiku or a stand-in. Event `attachmentEvidence` identifies
the source content and derived fields, with `haiku-image`/`haiku-text` methods and provider identity.
Event `hostName` preserves a host name even when `host` has no registry object. A `flyer` remains
a non-URL candidate requiring hosting. LISTSERV references are excluded from public `imageUrl`.

Jev receives selected attachment images/text plus subject/send time and missing/known event facts.
Haiku receives selected images or embedded PDF text plus bounded untrusted email context. Thus
the attachment strategy can send content off-host even when email extraction itself uses rules.
API credentials stay in local environment configuration; LISTSERV sessions stay inside the archive
client. No provider error bodies, authentication-bearing download URLs, or image bytes are cached
or returned as diagnostics. Cached structured facts are still private mail content, subject to the
same database access, retention and backup policy as cached OCR text.

The Forum remains separate: bump its submodule in the consumer repository, agree whether to map
new evidence/host-name fields, and validate staging sync later. No Forum checkout was edited.

## Sample convention and stand-in tests

`sample.png`/`sample.jpg` is expected useful; `sample-2.png`, `sample-3.jpg` etc. are expected
non-informational. All share `sample.txt`. A group with only numbered files is supported. These
are test labels, not runtime filename rules. Changing the convention only affects sample discovery.

Manually reviewed, content-hashed readings live in ignored `stand-in-readings.json`. A changed
image without an explicit matching reading fails the harness rather than inventing a stand-in.

```sh
bun run experiment:selection --stand-in             # label selector + assistant readings; no paid calls
bun run experiment:selection --stand-in --live-jev  # live Jev, assistant extraction, no Anthropic calls
# Only after configuring a key and deliberately requesting paid live validation:
bun run experiment:selection --live-haiku           # live Jev and live Haiku; no stand-in substitution
```

The 2026-12-01 live-Jev/stand-in run made eight Jev requests over seven distinct images: five
positive decisions across four useful flyers (one flyer had two email contexts), and three correct
rejections. No uncertain or incorrect decisions occurred on this small set. Jev reported 44,302
input tokens and 168 output tokens. There were five explicit stand-in extraction invocations and
zero Anthropic calls. Complete original emails skipped both model stages. A mixed bundle with
three negatives before the useful flyer still recovered the event. A photos-only bundle returned
zero events and made zero extraction calls, reusing cached rejections. Multi-session output kept
the three information sessions separate from the application window.

Detailed reports are ignored `selection-stand-in-results.json` (or `selection-live-results.json`
for future live runs). Unit/integration tests cover failures, missing keys, limits, uncertainty,
date validation, source precedence, caches, migrations, additive payloads and canonical deduplication.
Do not describe successful stand-in integration as measured Haiku extraction performance.
