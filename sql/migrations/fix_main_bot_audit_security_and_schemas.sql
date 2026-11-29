-- ==============================================================================
-- sql/migrations/fix_main_bot_audit_security_and_schemas.sql
-- แก้ไข Schema Mismatch, SECURITY DEFINER RPCs และ RLS Policies ของบอทหลัก
-- ==============================================================================

-- 1. แก้ไข Schema ของ guild_structure_backups ให้รองรับ backup_data JSONB จาก backupManager.js
ALTER TABLE IF EXISTS public.guild_structure_backups
  ADD COLUMN IF NOT EXISTS backup_data JSONB DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'guild_structure_backups' AND column_name = 'created_by'
  ) THEN
    ALTER TABLE public.guild_structure_backups ALTER COLUMN created_by DROP NOT NULL;
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'guild_structure_backups' AND column_name = 'backup_name'
  ) THEN
    ALTER TABLE public.guild_structure_backups ALTER COLUMN backup_name DROP NOT NULL;
  END IF;
END $$;

-- 2. ปิดสิทธิ์ RPC ที่แก้ไขแต้ม/เหรียญจาก PUBLIC / anon / authenticated (เปิดเฉพาะ service_role)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'add_gacha_coins') THEN
    REVOKE ALL ON FUNCTION public.add_gacha_coins(TEXT, INT, INT, TEXT) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.add_gacha_coins(TEXT, INT, INT, TEXT) TO service_role;
    ALTER FUNCTION public.add_gacha_coins(TEXT, INT, INT, TEXT) SET search_path = public, pg_temp;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'fn_roll_coin_gacha') THEN
    REVOKE ALL ON FUNCTION public.fn_roll_coin_gacha(TEXT) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.fn_roll_coin_gacha(TEXT) TO service_role;
    ALTER FUNCTION public.fn_roll_coin_gacha(TEXT) SET search_path = public, pg_temp;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'increment_main_quest_minutes') THEN
    REVOKE ALL ON FUNCTION public.increment_main_quest_minutes(UUID, TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.increment_main_quest_minutes(UUID, TEXT, TEXT, INT) TO service_role;
    ALTER FUNCTION public.increment_main_quest_minutes(UUID, TEXT, TEXT, INT) SET search_path = public, pg_temp;
  END IF;
END $$;

-- 3. เปิด RLS และจำกัดสิทธิ์ Write ของตารางบอทหลักให้เฉพาะ service_role
DO $$
DECLARE
  t TEXT;
  bot_tables TEXT[] := ARRAY[
    'daily_quest_configs', 'daily_quest_daily_pool', 'daily_quest_progress',
    'daily_quest_user_stats', 'daily_quest_logs',
    'bee_system_settings', 'bee_configs', 'user_bee_gacha',
    'minigame_questions', 'minigame_settings', 'minigame_wins', 'minigame_active_sessions',
    'user_cooldowns', 'archived_rent_house_settings', 'loy_krathong_messages',
    'vip_active_rooms', 'rent_house_settings', 'flower_sessions',
    'gacha_coin_rewards', 'gacha_coin_rolls', 'gacha_coin_tier_rates',
    'gachapon_settings', 'gachapon_items', 'gachapon_logs',
    'main_community_quests', 'main_community_quest_participants'
  ];
  pol RECORD;
BEGIN
  FOREACH t IN ARRAY bot_tables LOOP
    IF EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = t) THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon;', t);

      -- ลบ Policy ที่เปิดเขียนสาธารณะ (anon/authenticated/public USING (true) แบบไม่เจาะจง service_role)
      FOR pol IN
        SELECT policyname FROM pg_policies
        WHERE schemaname = 'public' AND tablename = t
          AND cmd IN ('ALL', 'INSERT', 'UPDATE', 'DELETE')
          AND NOT ('service_role' = ANY(roles))
      LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I;', pol.policyname, t);
      END LOOP;

      IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'service_role_full_access'
      ) THEN
        EXECUTE format('CREATE POLICY "service_role_full_access" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);', t);
      END IF;
    END IF;
  END LOOP;
END $$;
