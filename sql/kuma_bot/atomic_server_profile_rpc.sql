-- ==============================================================================
-- sql/kuma_bot/atomic_server_profile_rpc.sql
-- Atomic JSONB merge RPC สำหรับอัปเดตสถานะ Live Voice / Activity บน discord_servers
-- ป้องกัน Lost Update เมื่อบอทหลัก, บอทคุมะ และ bear-cafe-web แก้ไข server_profile พร้อมกัน
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.merge_discord_server_activity(
  p_discord_id TEXT,
  p_live_voice_count INT DEFAULT NULL,
  p_weekly_joins_count INT DEFAULT NULL,
  p_has_akari_bot BOOLEAN DEFAULT NULL,
  p_profile_patch JSONB DEFAULT NULL,
  p_remove_keys TEXT[] DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.discord_servers
  SET
    live_voice_count = COALESCE(p_live_voice_count, live_voice_count),
    weekly_joins_count = COALESCE(p_weekly_joins_count, weekly_joins_count),
    has_akari_bot = COALESCE(p_has_akari_bot, has_akari_bot),
    server_profile = (
      CASE
        WHEN p_profile_patch IS NULL AND (p_remove_keys IS NULL OR array_length(p_remove_keys, 1) IS NULL)
          THEN server_profile
        ELSE (
          (
            COALESCE(server_profile, '{}'::jsonb)
            - COALESCE(p_remove_keys, ARRAY[]::TEXT[])
          ) || COALESCE(p_profile_patch, '{}'::jsonb)
        )
      END
    ),
    activity_synced_at = NOW()
  WHERE discord_id = p_discord_id;
END;
$$;

REVOKE ALL ON FUNCTION public.merge_discord_server_activity(TEXT, INT, INT, BOOLEAN, JSONB, TEXT[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.merge_discord_server_activity(TEXT, INT, INT, BOOLEAN, JSONB, TEXT[]) TO service_role;
