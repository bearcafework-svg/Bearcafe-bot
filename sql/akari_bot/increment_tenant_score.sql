-- ====================================================================
-- sql/akari_bot/increment_tenant_score.sql
-- Atomic Score Increment RPC for Kuma / Akari Minigames (Multi-Tenant)
-- ป้องกันแต้มติดลบ (Floor = 0) และจำกัดสิทธิ์เรียกเฉพาะ service_role เท่านั้น
-- ====================================================================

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

REVOKE ALL ON FUNCTION public.increment_tenant_score(TEXT, TEXT, INT, INT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.increment_tenant_score(TEXT, TEXT, INT, INT) FROM anon;
REVOKE ALL ON FUNCTION public.increment_tenant_score(TEXT, TEXT, INT, INT) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.increment_tenant_score(TEXT, TEXT, INT, INT) TO service_role;
