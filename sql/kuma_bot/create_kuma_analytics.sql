-- =============================================================================
-- sql/kuma_bot/create_kuma_analytics.sql
-- ระบบเก็บสถิติการใช้งาน Kuma Bot (3 ตาราง + Atomic Batch Flush RPC + RLS)
-- 1. kuma_daily_metrics      : สรุปรายวันระดับทั้งบอท (คำสั่ง, เกม, ร้านค้า, พรีเมียม, error)
-- 2. kuma_guild_daily_stats  : สรุปรายวันระดับเซิร์ฟเวอร์ (Top Active Servers & Active Users)
-- 3. kuma_lifecycle_events   : เหตุการณ์สำคัญ (guild_join, guild_leave, setup_completed)
-- =============================================================================

-- 1. ตารางสรุปรายวันระดับทั้งบอท
CREATE TABLE IF NOT EXISTS public.kuma_daily_metrics (
  stat_date DATE NOT NULL,
  metric_type TEXT NOT NULL, -- 'command' | 'game_win' | 'game_wrong' | 'store_redeem' | 'premium_view' | 'error'
  metric_key TEXT NOT NULL,  -- เช่น 'อันดับ', 'game_8', 'item_redeem', 'premium_upsell'
  total_count BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (stat_date, metric_type, metric_key)
);

CREATE INDEX IF NOT EXISTS idx_kuma_daily_metrics_date
  ON public.kuma_daily_metrics (stat_date DESC, metric_type);

-- 2. ตารางสรุปรายวันระดับเซิร์ฟเวอร์
CREATE TABLE IF NOT EXISTS public.kuma_guild_daily_stats (
  stat_date DATE NOT NULL,
  guild_id TEXT NOT NULL,
  guild_name TEXT,
  commands_used BIGINT NOT NULL DEFAULT 0,
  games_played BIGINT NOT NULL DEFAULT 0,
  items_redeemed BIGINT NOT NULL DEFAULT 0,
  active_users_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (stat_date, guild_id)
);

CREATE INDEX IF NOT EXISTS idx_kuma_guild_daily_stats_date
  ON public.kuma_guild_daily_stats (stat_date DESC, games_played DESC);

-- 3. ตารางเหตุการณ์สำคัญ (Lifecycle Events)
CREATE TABLE IF NOT EXISTS public.kuma_lifecycle_events (
  id BIGSERIAL PRIMARY KEY,
  event_type TEXT NOT NULL, -- 'guild_join' | 'guild_leave' | 'setup_completed'
  guild_id TEXT NOT NULL,
  guild_name TEXT,
  member_count INTEGER,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kuma_lifecycle_events_created
  ON public.kuma_lifecycle_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_kuma_lifecycle_events_type
  ON public.kuma_lifecycle_events (event_type, created_at DESC);

-- =============================================================================
-- Atomic Batch Upsert RPC (เรียก 1 ครั้งต่อ 5 นาทีจากบอท เพื่อลด Egress และป้องกัน Race Condition)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.flush_kuma_analytics_batch(
  p_daily_metrics JSONB DEFAULT '[]'::jsonb,
  p_guild_stats JSONB DEFAULT '[]'::jsonb
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- 1. บวกสะสม kuma_daily_metrics
  INSERT INTO public.kuma_daily_metrics (stat_date, metric_type, metric_key, total_count, updated_at)
  SELECT
    (item->>'stat_date')::DATE,
    item->>'metric_type',
    item->>'metric_key',
    GREATEST(0, COALESCE((item->>'delta')::BIGINT, 0)),
    NOW()
  FROM jsonb_array_elements(COALESCE(p_daily_metrics, '[]'::jsonb)) AS item
  WHERE item->>'stat_date' IS NOT NULL
    AND item->>'metric_type' IS NOT NULL
    AND item->>'metric_key' IS NOT NULL
  ON CONFLICT (stat_date, metric_type, metric_key)
  DO UPDATE SET
    total_count = public.kuma_daily_metrics.total_count + EXCLUDED.total_count,
    updated_at = NOW();

  -- 2. บวกสะสม kuma_guild_daily_stats
  INSERT INTO public.kuma_guild_daily_stats (
    stat_date, guild_id, guild_name,
    commands_used, games_played, items_redeemed, active_users_count, updated_at
  )
  SELECT
    (item->>'stat_date')::DATE,
    item->>'guild_id',
    NULLIF(item->>'guild_name', ''),
    GREATEST(0, COALESCE((item->>'commands_used')::BIGINT, 0)),
    GREATEST(0, COALESCE((item->>'games_played')::BIGINT, 0)),
    GREATEST(0, COALESCE((item->>'items_redeemed')::BIGINT, 0)),
    GREATEST(0, COALESCE((item->>'active_users_count')::INTEGER, 0)),
    NOW()
  FROM jsonb_array_elements(COALESCE(p_guild_stats, '[]'::jsonb)) AS item
  WHERE item->>'stat_date' IS NOT NULL
    AND item->>'guild_id' IS NOT NULL
  ON CONFLICT (stat_date, guild_id)
  DO UPDATE SET
    guild_name = COALESCE(EXCLUDED.guild_name, public.kuma_guild_daily_stats.guild_name),
    commands_used = public.kuma_guild_daily_stats.commands_used + EXCLUDED.commands_used,
    games_played = public.kuma_guild_daily_stats.games_played + EXCLUDED.games_played,
    items_redeemed = public.kuma_guild_daily_stats.items_redeemed + EXCLUDED.items_redeemed,
    active_users_count = GREATEST(public.kuma_guild_daily_stats.active_users_count, EXCLUDED.active_users_count),
    updated_at = NOW();
END;
$$;

-- =============================================================================
-- Row Level Security (RLS)
-- อนุญาตให้ Service Role (บอท) เขียน/อ่านได้ และอนุญาตให้ Admin อ่านได้ผ่านเว็บ
-- =============================================================================
ALTER TABLE public.kuma_daily_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kuma_guild_daily_stats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kuma_lifecycle_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "kuma_daily_metrics_admin_read" ON public.kuma_daily_metrics;
CREATE POLICY "kuma_daily_metrics_admin_read"
  ON public.kuma_daily_metrics
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'owner', 'superadmin')
    )
  );

DROP POLICY IF EXISTS "kuma_guild_daily_stats_admin_read" ON public.kuma_guild_daily_stats;
CREATE POLICY "kuma_guild_daily_stats_admin_read"
  ON public.kuma_guild_daily_stats
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'owner', 'superadmin')
    )
  );

DROP POLICY IF EXISTS "kuma_lifecycle_events_admin_read" ON public.kuma_lifecycle_events;
CREATE POLICY "kuma_lifecycle_events_admin_read"
  ON public.kuma_lifecycle_events
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND p.role IN ('admin', 'owner', 'superadmin')
    )
  );
