-- =============================================================================
-- sql/kuma_bot/add_difficulty_and_skip_cost.sql
-- 1. เพิ่ม difficulty_mode ใน tenant_minigame_settings ('all' | 'easy' | 'medium' | 'hard')
-- 2. เพิ่ม minigame_skip_cost ใน tenant_configs (0 = ปิดปุ่มข้าม, >0 = แต้มที่เสียต่อการข้าม)
-- =============================================================================

ALTER TABLE IF EXISTS public.tenant_minigame_settings
  ADD COLUMN IF NOT EXISTS difficulty_mode TEXT NOT NULL DEFAULT 'all';

ALTER TABLE IF EXISTS public.tenant_configs
  ADD COLUMN IF NOT EXISTS minigame_skip_cost INTEGER NOT NULL DEFAULT 10;
