-- Source text only; never stores attachment bytes, session parameters, or download URLs.
CREATE TABLE attachment_cache (
  key text PRIMARY KEY,
  version text NOT NULL,
  result jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX attachment_cache_expiry ON attachment_cache (expires_at);
ALTER TABLE events ADD COLUMN attachment_evidence jsonb NOT NULL DEFAULT '[]';
ALTER TABLE events ADD COLUMN flyer jsonb;
