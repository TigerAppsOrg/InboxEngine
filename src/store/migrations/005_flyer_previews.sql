-- Preview forwarding is independent of event extraction and never stores originals/sessions.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS flyer_preview_key text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS flyer_preview_status text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS flyer_preview_at timestamptz;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS flyer_preview_url text;
CREATE TABLE IF NOT EXISTS flyer_preview_cache (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS flyer_preview_cache_expiry ON flyer_preview_cache (expires_at);
