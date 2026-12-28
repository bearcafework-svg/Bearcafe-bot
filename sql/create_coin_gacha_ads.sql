-- Table for Coin Gacha result card advertisements (banner + link button)
CREATE TABLE IF NOT EXISTS public.coin_gacha_ads (
  id BIGSERIAL PRIMARY KEY,
  image_url TEXT NOT NULL,
  button_url TEXT DEFAULT NULL,
  button_label TEXT NOT NULL DEFAULT '︲โฆษณา',
  emoji_raw TEXT DEFAULT '<a:391906fire:1569807842242728026>',
  emoji_id TEXT DEFAULT '1569807842242728026',
  emoji_name TEXT DEFAULT '391906fire',
  emoji_animated BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
