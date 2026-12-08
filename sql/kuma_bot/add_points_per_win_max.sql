-- =============================================================================
-- sql/kuma_bot/add_points_per_win_max.sql
-- เพิ่มคอลัมน์ points_per_win_max สำหรับสุ่มแต้มรางวัลต่อข้อ (Min - Max) เฉพาะ Premium
-- =============================================================================

ALTER TABLE IF EXISTS public.tenant_minigame_settings
  ADD COLUMN IF NOT EXISTS points_per_win_max INTEGER NOT NULL DEFAULT 15;
