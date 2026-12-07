# Flyer preview forwarding

## Scope and publication

This branch forwards previews for existing events; it does not extract event facts from attachments.
No OCR, Jev, or Anthropic calls are added. PNG/JPEG flyers and the first page of PDFs become WebP
images. Original files are never uploaded or retained after processing. The user approved public
browser access to sanitized previews. Re-encoding removes metadata, not visible personal details.

`FLYER_PREVIEWS=false` is the default. Public delivery requires separately configured infrastructure.
No bucket, IAM policy, CDN, deployment, production refresh, or real upload was created/run during
implementation. The extraction branch remains independent.

## Flow and association

1. Normalize email, reconcile canonical cross-posts, and run the existing event extractor unchanged.
   Attachment-only metadata changes do not trigger event re-extraction.
2. Only recent complete canonical mail with active, publishable listserv events qualifies. No-event
   or incomplete events do not cause downloads. MyPrincetonU events are unchanged.
3. Multiple publishable events in one email abstain: without interpreting attachment content, the
   implementation cannot reliably associate a flyer with one of several events.
4. Build unique authenticated LISTSERV candidates from inline media and attachment metadata.
   Reject external URLs, unsupported declared MIME types, known small images, and obvious
   logo/icon/avatar/signature/tracking/spacer labels. Names/alt text are heuristics, not trusted facts.
5. Inspect at most three candidates. More candidates abstain instead of selecting from a partial
   bundle. Validate byte signatures and actually decode/render files; metadata does not prove type.
6. Deduplicate identical content. Select the sole viable candidate, or a unique flyer/flier/poster
   label in a multi-image bundle. Otherwise abstain. Any inspection failure aborts the bundle rather
   than accidentally publishing a remaining decoration. This is conservative, not semantic relevance
   detection: an unlabelled portrait can still resemble a flyer. Review representative bundles in staging.
7. Upload only the chosen sanitized preview. Set the existing Event JSON `imageUrl`, bump event
   revision/updatedAt, and let the existing changes feed carry it to consumers. Before saving, recheck the current
   canonical media and eligible events so an older job cannot overwrite a newer message. Event facts, sender,
   host, publishability, and extraction versions are unchanged.

No public attachment list or original-PDF link is added. Stateless analyze remains read-only with
respect to hosting and does not publish caller-supplied images. HTTP/MCP event reads use the existing
payload and expose `imageUrl`; LISTSERV URLs are explicitly excluded from public event image fields.

## Limits and processing

| Limit | Value |
|---|---:|
| Eligible candidate files | 3 per email |
| Original bytes per file / total | 8 MiB / 16 MiB |
| Original image decoded pixels | 20 million |
| PDF pages | 4; encrypted or malformed PDFs rejected |
| PDF pages rendered | First page only |
| Preview dimensions | At most 1600 × 1600, preserve aspect ratio, no upscaling |
| Minimum image dimensions | 300 × 300; aspect ratio between 0.4 and 2 |
| Preview bytes | At most 500 KiB |
| Phase deadline | 30 seconds |
| Concurrent preview phases per process | 2 |

Poppler (`pdfinfo`, `pdftoppm`) renders PDFs without executing document actions. Sharp decodes and
re-encodes raster images without preserving EXIF/ICC metadata. Decoding/rendering runs in killable
subprocesses with a credential-free environment, bounded stdout and private temporary directories
removed in `finally`. These are not OS sandboxes or per-child native memory limits. Keep the existing
unprivileged systemd service protections and 512 MiB cgroup memory cap; use an equivalent cap for
other deployments. Missing tools or rejected files preserve the event without adding a new image.

Manual visual QA checked the supplied PPE flyer and a synthetic PDF. The PPE preview was 204,792
bytes; the simple PDF preview was 12,456 bytes. These are examples, not expected averages. PDFs are
covered by real rendering tests, but representative user PDFs should still be evaluated in staging.

## Configuration and infrastructure handoff

```dotenv
FLYER_PREVIEWS=true
FLYER_PREVIEW_BUCKET=your-approved-preview-bucket
AWS_REGION=us-east-1
FLYER_PREVIEW_PUBLIC_BASE=https://your-public-image-domain
```

`FLYER_PREVIEW_PUBLIC_BASE` corresponds to the bucket root (it can include a mapped base path).
Actual keys are `inbox-flyer-previews/v1/<sha256-of-WebP>.webp`. No archive locator, original filename,
sender address, or session value is embedded in the public URL. Different original files that yield
identical previews share a key. The SDK uses the default AWS credential chain; prefer an instance
role restricted to `s3:PutObject` on that prefix. Do not reuse release-artifact storage/permissions.

Recommended delivery: private S3 bucket, Block Public Access enabled, CloudFront OAC with read access
limited to this prefix, and public HTTPS CDN delivery of previews. Alternatively, an approved existing
bucket can expose just this prefix through a narrowly scoped read policy. The uploader does not set
public ACLs or modify bucket permissions. Configure a short CDN error TTL so missing objects do not
remain negatively cached after upload. Configure `X-Content-Type-Options: nosniff` on delivery.

Uploaded objects use `Content-Type: image/webp`, inline disposition, AES256 server-side encryption,
and `Cache-Control: public, max-age=86400`. No expiring signed URLs are stored. HTTPS image delivery
requires no Forum/InboxEngine token in browsers. Test an uploaded staging object in an unauthenticated
browser before enabling ingestion. SDK calls use the official [PutObject contract](https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/client/s3/command/PutObjectCommand/);
[CloudFront OAC guidance](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)
explains private-origin/public-delivery configuration. No bucket or public domain has been selected yet.

Deployment retains the existing npm/Node setup and `package-lock.json`: CI uses `npm ci`, and
releases use `npm ci --omit=dev`. No Bun installation is required on the deployment host. Node
22.13+ remains required. CI installs Poppler; production must install it separately. Sharp is now
a production dependency. Apply migration 005 before enabling forwarding.
No existing extraction version bump is required because previews are updated independently.

## Caching, retry, and recent mail

Private Postgres cache keys contain hashes, never download URLs or sessions. Values contain only
public preview URL, source hash and dimensions. Content reuse is scoped by storage configuration
and preview policy version. Locator aliases last one hour; content results last 30 days. Writes
prune expired entries and cap the cache at 5,000 entries. Cache expiry is not object deletion.
Changing configured storage invalidates reuse. Identical concurrent bundles share work in one process;
different processes may overwrite the same content-hash object harmlessly. No raw binaries are cached.

Per-message media/policy/event fingerprints avoid repeat downloads/uploads on canonical cross-posts
and repeated ingestion. Failures are retryable after an hour; successful terminal results are reused
until metadata/policy changes. A changed file behind unchanged archive metadata is not proactively
polled. On a changed/removed bundle, `none` or `ambiguous` clears the previously managed image and
bumps its event revision; transient failures keep an existing image.

When enabled, each worker cycle also checks at most ten recent (14-day) canonical messages with
upcoming publishable events and no preview attempt or a due failure. It only adds previews; it does
not re-extract events or scan the full archive. This activity is dormant while the feature is off.
No production refresh was executed. Disabling the flag stops future processing; it does not remove
previously published URLs.

## Retention, removal, and cost

Source files are discarded after processing. Published previews remain until deliberately removed;
there is no automatic object expiry in this first version, so stored event URLs do not silently break.
Storage/egress/request charges depend on traffic, preview sizes, region and delivery plan. At a
hypothetical 200 KB per preview, 10,000 stored previews occupy about 2 GB and 100,000 downloads deliver
about 20 GB. Content hashes prevent duplicate stored copies. CDN caching reduces origin fetches,
not necessarily delivery charges. Choose the actual bucket/delivery plan before estimating dollars.

For a takedown, first stop forwarding (or remove the attachment from every affected canonical message)
so it cannot be republished. Clear matching event `image_url` values with updatedAt/revision bumps,
clear matching cache entries and reset affected message preview state only when ready to retry, then
delete the object. Invalidate its CDN path for urgent removal. Shared objects may serve several events;
check all references first. Browser caches can retain the old image up to a day; public images can also
be saved by others. An automated per-object suppression/takedown console is not part of this change.

## Forum companion checklist

Read-only inspection confirmed:

- `apps/database/src/sync-inbox-engine.ts` already maps `e.imageUrl` to `flyerUrl`; its update check
  uses upstream updatedAt, which forwarding bumps along with revision.
- `apps/web/src/lib/event-media.ts` passes these URLs through (only the known MPU banner is filtered).
- Event cards already use `loading="lazy"`; detail pages display a supporting image. Both use
  `object-cover`, so portrait previews may be cropped. Consider `object-contain` or click-to-expand
  separately if full flyer readability is desired.
- Existing S3 code is for Forum user uploads; InboxEngine does not import it or copy credentials.

No Forum files/submodule were edited. After an InboxEngine commit exists, make the separate consumer
submodule bump and validate staging change-feed sync, image replacement/removal, duplicate events,
null-image fallbacks and unauthenticated browser image delivery. No additional payload mapping or
Forum schema migration is needed for `imageUrl` alone. Staging, real LISTSERV download and actual S3/CDN
delivery remain unverified; mocks cover provider calls and local Postgres covers the feed contract.
