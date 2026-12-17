-- Add check-in streak tracking columns to public.user_points
ALTER TABLE IF EXISTS public.user_points
ADD COLUMN IF NOT EXISTS checkin_streak INT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS last_checkin_at TIMESTAMPTZ DEFAULT NULL,
ADD COLUMN IF NOT EXISTS last_checkin_date TEXT DEFAULT NULL;
