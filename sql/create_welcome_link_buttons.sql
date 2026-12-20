-- Table for post-registration welcome Component V2 link buttons
CREATE TABLE IF NOT EXISTS public.welcome_link_buttons (
  id BIGSERIAL PRIMARY KEY,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  emoji_raw TEXT DEFAULT NULL,
  emoji_id TEXT DEFAULT NULL,
  emoji_name TEXT DEFAULT NULL,
  emoji_animated BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed initial 4 buttons only if the table is empty
INSERT INTO public.welcome_link_buttons (label, url, emoji_raw, emoji_id, emoji_name, emoji_animated)
SELECT v.label, v.url, v.emoji_raw, v.emoji_id, v.emoji_name, v.emoji_animated
FROM (
  VALUES
    ('︲ซื้อยศลิมิเต็ด 2026', 'https://discord.com/channels/1144251788493602848/1542161645243998392', '<:Limited_26:1542162263253848164>', '1542162263253848164', 'Limited_26', false),
    ('︲สินค้าคาเฟ่เริ่มต้น 15 บาท', 'https://discord.com/channels/1144251788493602848/1524124124836790294', '<a:643900sevlev:1548947725133942824>', '1548947725133942824', '643900sevlev', true),
    ('︲ดูดวงกับบอทฟรี', 'https://discord.com/channels/1144251788493602848/1524122936183754893', '<:58991purpleween:1428305761783517204>', '1428305761783517204', '58991purpleween', false),
    ('︲หาคนรับฟังอยู่ใช่มั้ยคะ คลิกเลย!', 'https://discord.gg/EbH2m6PBvy', '<a:184293bunnywave:1531390206614311033>', '1531390206614311033', '184293bunnywave', true)
) AS v(label, url, emoji_raw, emoji_id, emoji_name, emoji_animated)
WHERE NOT EXISTS (SELECT 1 FROM public.welcome_link_buttons);
