-- Add chat-based redeem code trigger columns to public.redeem_codes
ALTER TABLE IF EXISTS public.redeem_codes
ADD COLUMN IF NOT EXISTS channel_id TEXT DEFAULT NULL,
ADD COLUMN IF NOT EXISTS reply_message TEXT DEFAULT NULL,
ADD COLUMN IF NOT EXISTS reaction_emoji TEXT DEFAULT NULL;
