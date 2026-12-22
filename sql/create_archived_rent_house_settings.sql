-- Table for archiving deleted rent house settings for 30 days
CREATE TABLE IF NOT EXISTS public.archived_rent_house_settings (
  id BIGSERIAL PRIMARY KEY,
  channel_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_archived_rent_house_owner_archived_at
  ON public.archived_rent_house_settings (owner_id, archived_at DESC);
