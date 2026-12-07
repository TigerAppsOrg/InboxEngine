# OCR text versus direct images for Haiku — 2026-11-30

Recommendation: use direct images for selected image flyers. Use embedded PDF text when it is
available; do not require local OCR as the only source of facts for designed flyers.

This assessment ran local Tesseract on the four supplied images with page-segmentation modes
3 (automatic layout), 6 (uniform text block), and 11 (sparse text, the current pipeline setting).
OCR retained up to a 3,200-pixel longest side, with the existing input-pixel and processing limits.
There were 12 OCR runs and **no Haiku or Jev calls**. Original image hashes matched the previously
reviewed sample set. No runtime extraction configuration or pipeline behavior was changed.

## Text coverage

Manual review against the original images found no faithful all-text transcription among these
four flyers. This is a qualitative audit, not a measured word-error rate. Passing event facts is
different from capturing every word, and the email subject can mask a missing title in a later
model extraction test.

| Sample | Useful text retained | Important losses/errors |
|---|---|---|
| Recruitment flyer | Information-session dates, 1–3pm, Frist 118/EcoLounge | Logos/body contain errors; automatic-layout mode omits the application-window dates |
| Repair flyer | Mondays 7–10pm, Frist EcoLounge, group name in body | Large “Fix Your Clothes” headline is missing or corrupted in every tested mode |
| Concert poster | Dec 2, 2026, 8pm, Richardson Auditorium, prices and Passport admission | “Continuum” title disappears in every mode; host name is truncated; textured background produces noise |
| Cooking workshop | 3–4pm clock time and some descriptive text | Title/host missing; kitchen name corrupted; Dec 5 becomes “December 50” in modes 3/11 and the year becomes 3026 in mode 6 |

No tested layout solved the omissions across the set. Mode 3 reduced background garbage, but
also dropped useful content; selecting the cleanest-looking output is not a reliable completeness
check. Haiku might repair some errors using email context, but it cannot be assumed to recover
facts absent from its text input. Direct images preserve the evidence for it to inspect. Actual
Haiku image-versus-text extraction quality remains untested until an API key is available.

## Cost estimates for these samples

Current [Haiku 5.5 pricing](https://platform.claude.com/docs/en/about-claude/pricing) is
$0.10 per million input tokens and $0.50 per million output tokens for requests below 100k input
tokens. The [vision guide](https://platform.claude.com/docs/en/build-with-claude/vision) describes
28×28-pixel visual tokens, with a 2,576-pixel long-edge and 4,784-token limit for current
high-resolution models. These facts were checked on 2026-11-30.

For an explicit, bounded high-detail preprocessing profile, the three smaller portrait flyers
can keep their original 1,545×1,999 dimensions (4,032 visual tokens each). The larger concert
image can be resized to 1,724×2,155 (4,774 tokens). These are proposed inputs, not observed API
usage or a claim about the API's exact automatic resize result. A second, lower-detail profile
uses a 1,568-pixel longest side (approximately 2,464–2,520 visual tokens).

For OCR text, the current mode-11 outputs contain 239–886 characters. Estimates use characters/4
and characters/2 as illustrative token scenarios. These are heuristics, not Claude token counts
or guaranteed bounds. Garbage punctuation and the model's tokenizer can change the result.

For a common assumed 1,000-token instruction/schema/email prompt and 500-token JSON response:

| Route | Estimated total API cost per 1,000 selected flyers |
|---|---:|
| OCR text → Haiku | $0.36–$0.37 |
| Direct image → Haiku, 1,568-pixel profile | $0.60 |
| Direct image → Haiku, bounded higher-detail profile | $0.77 |

These averages weight the four samples equally and assume the same output length. They exclude
Jev selection (common to both routes), OCR CPU, retries, additional thinking, storage and taxes.
They are not invoices or measured Haiku costs. The common prompt/output cost is $0.35 per 1,000
calls, so the apparent large reduction in image input tokens does not translate into an equally
large reduction in total cost.

OCR saves roughly 38–53% under these assumptions, but only **$0.22–$0.41 per 1,000 selected
flyers** in absolute terms. Missing an event date/title or retrying with an image can easily defeat
the practical benefit. With the planned missing-information gate and Jev attachment selection,
Haiku would receive only a subset of all incoming emails.

Detailed OCR outputs, timings, per-sample manual notes, proposed image dimensions, token
assumptions and calculations remain in ignored `data/attachment-experiment/ocr-haiku-audit.json`.
