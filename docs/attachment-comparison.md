# Attachment comparison — 2026-11-30

Four supplied real PNG/JPEG flyers were compared using `jev-1.14.0`. Each approach ran twice
per flyer. Subjects and original send timestamps were shared; email bodies were not sent to Jev.
There were 26 distinct scored field labels, repeated twice per approach (52 checks per approach).
Candidate menus were manually curated from these four samples, with distractors and a `none`
option. This is exploratory closed-set selection, not held-out or unrestricted event extraction.
The subjects reveal some titles, so title scores are not a test of image-only transcription.

## Results with code-rendered local dates

| Measure | Direct image → Jev | Local OCR text → Jev |
|---|---:|---:|
| Correct field checks | 52/52 (100%) | 46/52 (88.5%) |
| Successful calls | 8/8 | 8/8 |
| Median API latency | 162 ms | 56 ms |
| Median total latency, including preparation | 351 ms | 638 ms |
| Reported input tokens, all eight calls | 52,959 | 14,924 |
| Estimated API cost, all eight calls | $0.002224 | $0.000627 |

Costs use the [official model rate](https://docs.typesafe.ai/models) checked on 2026-11-30:
$0.042 per million input tokens and free output. These are estimates from response usage,
not an invoice or account-balance reconciliation. CPU cost for OCR, hosting and network delivery
are excluded. OCR used 71.8% fewer input tokens, but preprocessing made it slower end to end.
Repetitions can benefit from warm processes/provider caches; eight calls per arm is too small
for general latency or accuracy claims.

| Sample | Direct image | OCR text | Notes |
|---|---:|---:|---|
| A: recruitment flyer with information sessions | 10/10 | 10/10 | Three sessions; no single start/end label scored |
| B: recurring weekly repair session | 14/14 | 14/14 | Next occurrence anchored to actual send timestamp |
| C: concert poster | 14/14 | 14/14 | Explicit date, time and venue |
| D: cooking workshop with stylized text | 14/14 | 8/14 | OCR missed host, start and end in both repeats |

No real PDFs or mixed relevant/irrelevant attachment bundles were supplied. Synthetic tests cover
PDF mechanics; that does not measure Jev quality on actual PDFs. The multi-session sample's
venue/title matches do not demonstrate recovery of all occurrences. No prompt-injection fixture
was included in these model-quality measurements.

## Preserve the first run

A first 16-call run presented date choices as raw UTC strings. Direct images scored 46/52 and
OCR scored 40/52. Both chose an incorrect concert UTC time and abstained on the recurring session
dates. The follow-up kept candidate values and expected labels fixed, but code rendered each
candidate in Princeton local time and explicitly defined the next-occurrence policy. Each answer
still maps back to the same UTC value in code. This is a protocol change, not an independent
validation set, and its improvement should be tested on fresh samples.

Both runs are retained locally: `results-raw-utc.json` and `results.json`, with manifests, raw
per-field answers, timing and usage under ignored `data/attachment-experiment/`. Source files,
send dates, key and detailed result facts remain uncommitted. The current protocol is
`jev-choices-2-local-dates`. There were 32 successful live calls across the two runs, no paid retries.

## Integration findings and recommendation

Prefer embedded PDF text when available. For Jev's bounded candidate verification, direct images
performed better on this set and had a very small absolute API cost. Keep timezone conversion,
date validation and recurring-occurrence policy in code. Do not ask a model to do UTC arithmetic.
Jev image inputs remain [experimental](https://docs.typesafe.ai/images), and its
[typed primitives](https://docs.typesafe.ai/primitives) do not generate arbitrary strings. A 100%
score on supplied choices cannot justify a general-purpose Jev event JSON extractor.

The runtime rules baseline exposed a separate defect: date-only phrases and separately parsed
clock times could be combined with the send day. Rules now anchor clock times to the unique
explicit day, preserve ambiguous multi-day inputs as date-only, recognize pipe-separated known
venues, and retain explicitly named unlisted kitchens/lounges as text without inventing coordinates.
Rules version 3 and regression tests capture these changes.

With original full email bodies, the repaired rules path recovers the single-session examples
without reading their attachments. It does not enumerate the recruitment flyer's three sessions.
With synthetic body replacement (`See attached flyer.`), rules plus OCR failed to recover complete
events from all four images. Busy backgrounds and stylized text were unreliable; one corrupted
date left only a clock time and initially produced a wrong send-day event. The attachment fallback
now rejects that inferred-day promotion and records missing/failed recovery explicitly.

Keep attachment extraction off by default and hosting deferred. This historical comparison initially
led to a Jev/OCR-only decision; the subsequent approved staged plan is documented in
[attachment selection](attachment-selection.md). The pre-existing optional Claude text extractor is
unchanged and was not called during this comparison. Broader Jev/OCR coverage still needs
code-generated candidate sets, more robust OCR, and held-out flyer-only tests before enabling
general extraction. No flyer image has been sent to Anthropic, and no production data was reprocessed.
