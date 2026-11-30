-- ==============================================================================
-- sql/kuma_bot/fix_kuma_audit_schema_and_rls.sql
-- Migration ปิดจุดโหว่และเพิ่มคอลัมน์ที่ขาดหายทั้งหมดของ Kuma Bot (Idempotent)
-- รันไฟล์นี้ใน Supabase SQL Editor (Project ของ Kuma Bot)
-- ==============================================================================

-- 1. เพิ่มคอลัมน์ที่ขาดหายบน tenant_configs
ALTER TABLE IF EXISTS public.tenant_configs
  ADD COLUMN IF NOT EXISTS guild_name TEXT,
  ADD COLUMN IF NOT EXISTS status VARCHAR(16) DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS plan VARCHAR(16) DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS currency_name TEXT,
  ADD COLUMN IF NOT EXISTS currency_emoji TEXT DEFAULT '<:strawberryv2:1548976664090779650>',
  ADD COLUMN IF NOT EXISTS wrong_cooldown_seconds INT DEFAULT 5,
  ADD COLUMN IF NOT EXISTS wrong_penalty_points INT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS penalty_message_template TEXT,
  ADD COLUMN IF NOT EXISTS voice_display_categories JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 2. เพิ่มคอลัมน์ที่ขาดหายบน tenant_minigame_channels
ALTER TABLE IF EXISTS public.tenant_minigame_channels
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 3. เพิ่มคอลัมน์ที่ขาดหายบน tenant_store_configs
ALTER TABLE IF EXISTS public.tenant_store_configs
  ADD COLUMN IF NOT EXISTS log_channel_id VARCHAR(32) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS currency_emoji TEXT DEFAULT '<:strawberryv2:1548976664090779650>',
  ADD COLUMN IF NOT EXISTS is_enabled BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS market_channel_id VARCHAR(32) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS market_message_ids JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS banner_url TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS role_discounts JSONB DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS custom_layout_json JSONB DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

-- 4. สร้าง/เพิ่มคอลัมน์ที่ขาดหายบน tenant_store_items_v2 และ tenant_store_redemptions
CREATE TABLE IF NOT EXISTS public.tenant_store_items_v2 (
  id BIGSERIAL PRIMARY KEY,
  guild_id VARCHAR(32) NOT NULL,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  points_cost INT NOT NULL DEFAULT 100,
  reward_type VARCHAR(16) NOT NULL DEFAULT 'role',
  role_id VARCHAR(32) NOT NULL,
  stock INT NOT NULL DEFAULT -1,
  emoji TEXT DEFAULT '🎁',
  is_active BOOLEAN DEFAULT true,
  wins_required INT NOT NULL DEFAULT 0,
  required_role_id VARCHAR(32) DEFAULT NULL,
  sort_order INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tenant_items_v2_guild ON public.tenant_store_items_v2 (guild_id, is_active);

ALTER TABLE IF EXISTS public.tenant_store_items_v2
  ADD COLUMN IF NOT EXISTS wins_required INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS required_role_id VARCHAR(32) DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS stock INT NOT NULL DEFAULT -1,
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT true,
  ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

ALTER TABLE IF EXISTS public.tenant_store_redemptions
  ADD COLUMN IF NOT EXISTS item_id BIGINT,
  ADD COLUMN IF NOT EXISTS role_id VARCHAR(32);

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tenant_store_redemptions' AND column_name = 'slot'
  ) THEN
    ALTER TABLE public.tenant_store_redemptions ALTER COLUMN slot SET DEFAULT 0;
    ALTER TABLE public.tenant_store_redemptions ALTER COLUMN slot DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'tenant_store_redemptions' AND column_name = 'reward_type'
  ) THEN
    ALTER TABLE public.tenant_store_redemptions ALTER COLUMN reward_type SET DEFAULT 'role';
    ALTER TABLE public.tenant_store_redemptions ALTER COLUMN reward_type DROP NOT NULL;
  END IF;
END $$;

-- 5. ป้องกันแต้ม/จำนวนชนะติดลบ และจำกัดสิทธิ์เรียก RPC increment_tenant_score เฉพาะ service_role
CREATE OR REPLACE FUNCTION public.increment_tenant_score(
  p_guild_id TEXT,
  p_user_id TEXT,
  p_points INT,
  p_wins INT
) RETURNS VOID AS $$
BEGIN
  INSERT INTO public.tenant_minigame_scores (guild_id, user_id, points, wins, updated_at)
  VALUES (
    p_guild_id,
    p_user_id,
    GREATEST(0, COALESCE(p_points, 0)),
    GREATEST(0, COALESCE(p_wins, 0)),
    NOW()
  )
  ON CONFLICT (guild_id, user_id)
  DO UPDATE SET
    points = GREATEST(0, COALESCE(public.tenant_minigame_scores.points, 0) + COALESCE(p_points, 0)),
    wins = GREATEST(0, COALESCE(public.tenant_minigame_scores.wins, 0) + COALESCE(p_wins, 0)),
    updated_at = NOW();
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.increment_tenant_score(TEXT, TEXT, INT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_tenant_score(TEXT, TEXT, INT, INT) TO service_role;

-- 6. ปิด Public Select บนตารางที่อันตรายต่อการโกง / ข้อมูลส่วนตัว / บรอดแคสต์
DO $$
DECLARE
  has_admin_helpers BOOLEAN;
  t TEXT;
  restricted_tables TEXT[] := ARRAY[
    'tenant_minigame_active_sessions',
    'tenant_store_configs',
    'tenant_store_items',
    'tenant_store_items_v2',
    'tenant_store_redemptions',
    'tenant_welcome_configs',
    'kuma_news_deliveries',
    'kuma_minigame_questions'
  ];
BEGIN
  SELECT (
    to_regprocedure('public.is_admin_or_owner()') IS NOT NULL
    AND to_regprocedure('public.has_page_access(text)') IS NOT NULL
  ) INTO has_admin_helpers;

  FOREACH t IN ARRAY restricted_tables LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS "Public select %1$s" ON public.%1$I', t);
      EXECUTE format('DROP POLICY IF EXISTS "Service role full %1$s" ON public.%1$I', t);
      EXECUTE format('CREATE POLICY "Service role full %1$s" ON public.%1$I FOR ALL TO service_role USING (true) WITH CHECK (true)', t);

      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated, public', t);
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);

      IF has_admin_helpers AND t <> 'kuma_news_deliveries' AND t <> 'kuma_minigame_questions' THEN
        EXECUTE format('DROP POLICY IF EXISTS "Admin manage %1$s" ON public.%1$I', t);
        EXECUTE format(
          'CREATE POLICY "Admin manage %1$s" ON public.%1$I FOR ALL TO authenticated USING (public.is_admin_or_owner() OR public.has_page_access(''kuma-tenants'')) WITH CHECK (public.is_admin_or_owner() OR public.has_page_access(''kuma-tenants''))',
          t
        );
        EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', t);
      END IF;
    END IF;
  END LOOP;
END $$;

-- 7. ตั้งค่า security_invoker ให้กับ VIEW akari_minigame_questions (หากมีอยู่)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.views
    WHERE table_schema = 'public' AND table_name = 'akari_minigame_questions'
  ) THEN
    ALTER VIEW public.akari_minigame_questions SET (security_invoker = true);
    REVOKE ALL ON public.akari_minigame_questions FROM anon, authenticated, public;
    GRANT ALL ON public.akari_minigame_questions TO service_role;
  END IF;
END $$;

-- 8. รีโหลด Schema Cache ของ PostgREST ทันทีหลัง Migration
NOTIFY pgrst, 'reload schema';
