// =============================================================================
// src/akari/services/entitlementService.js
// Unified Server Entitlement Resolver (Single Source of Truth ร่วมกับ bear-cafe-web)
// อ่านจาก View public.v_server_entitlements (มี Fallback ไปที่ tenant_configs อัตโนมัติ)
// พร้อม RAM Cache 60 วินาทีเพื่อประหยัด Supabase Egress
// =============================================================================

const ENTITLEMENT_CACHE_TTL_MS = 5 * 60 * 1000; // 5 นาที (ประหยัด Supabase Egress)
const entitlementCache = new Map();
const inFlightEntitlementRequests = new Map(); // guildId -> Promise

const DEFAULT_STANDARD_ENTITLEMENT = Object.freeze({
  plan: "standard",
  isPremium: false,
  premiumSource: "none", // 'paid' | 'earned' | 'lifetime' | 'none'
  expiresAt: null,
  paidExpiresAt: null,
  earnedExpiresAt: null,
  earnedDaysMonthKey: null,
  earnedDaysThisMonth: 0,
  lastEarnedRewardDate: null,
  activeStreakDays: 0,
  kumaBoostExpiresAt: null,
  isKumaBoostActive: false,
  planDisplayName: "Standard",
  maxMinigames: 5,
  allowHeavyGames: false,
  maxStoreItems: 10,
  maxCalendarEvents: 1,
  allowEventReminders: false,
  allowEventSpotlight: false,
  allowLiveVoiceRooms: false,
  allowCustomSlug: false,
  bumpCooldownDays: 7,
  extraFeatures: {},
  status: "active",
});

function buildPremiumDefaults(partial = {}) {
  return {
    ...DEFAULT_STANDARD_ENTITLEMENT,
    plan: "premium",
    isPremium: true,
    planDisplayName: "Bear Café Premium",
    maxMinigames: 99,
    allowHeavyGames: true,
    maxStoreItems: 30,
    maxCalendarEvents: 3,
    allowEventReminders: true,
    allowEventSpotlight: true,
    allowLiveVoiceRooms: true,
    allowCustomSlug: true,
    bumpCooldownDays: 3,
    ...partial,
  };
}

function normalizeViewRow(row) {
  if (!row) return { ...DEFAULT_STANDARD_ENTITLEMENT };
  const isPremium = Boolean(row.is_premium);
  return {
    plan: row.effective_plan || (isPremium ? "premium" : "standard"),
    isPremium,
    premiumSource: row.premium_source || (isPremium ? "paid" : "none"),
    expiresAt: row.effective_expires_at || null,
    paidExpiresAt: row.paid_expires_at || null,
    earnedExpiresAt: row.earned_expires_at || null,
    earnedDaysMonthKey: row.earned_days_month_key || null,
    earnedDaysThisMonth: Number(row.earned_days_this_month) || 0,
    lastEarnedRewardDate: row.last_earned_reward_date || null,
    activeStreakDays: Number(row.active_streak_days) || 0,
    kumaBoostExpiresAt: row.kuma_boost_expires_at || null,
    isKumaBoostActive: Boolean(row.is_kuma_boost_active),
    planDisplayName: row.plan_display_name || (isPremium ? "Bear Café Premium" : "Standard"),
    maxMinigames: Number(row.max_minigames) || (isPremium ? 99 : 5),
    allowHeavyGames: Boolean(row.allow_heavy_games),
    maxStoreItems: Number(row.max_store_items) || (isPremium ? 30 : 10),
    maxCalendarEvents: Number(row.max_calendar_events) || (isPremium ? 3 : 1),
    allowEventReminders: Boolean(row.allow_event_reminders),
    allowEventSpotlight: Boolean(row.allow_event_spotlight),
    allowLiveVoiceRooms: Boolean(row.allow_live_voice_rooms),
    allowCustomSlug: Boolean(row.allow_custom_slug),
    bumpCooldownDays: Number(row.effective_bump_cooldown_days) || (isPremium ? 3 : 7),
    extraFeatures: row.extra_features && typeof row.extra_features === "object" ? row.extra_features : {},
    status: isPremium ? "active" : row.effective_expires_at ? "expired" : "active",
  };
}

/**
 * ดึงสิทธิ์การใช้งาน (Entitlement) ของเซิร์ฟเวอร์จาก Unified View
 * @param {string} guildId
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {boolean} [force=false]
 */
async function getServerEntitlement(guildId, supabase, force = false) {
  if (!guildId) return { ...DEFAULT_STANDARD_ENTITLEMENT };
  const key = String(guildId);

  if (!force && entitlementCache.has(key)) {
    const cached = entitlementCache.get(key);
    if (Date.now() - cached.cachedAt < ENTITLEMENT_CACHE_TTL_MS) {
      // Passive expiry safety check in RAM
      if (
        cached.data.isPremium &&
        cached.data.expiresAt &&
        new Date(cached.data.expiresAt).getTime() < Date.now()
      ) {
        return {
          ...DEFAULT_STANDARD_ENTITLEMENT,
          expiresAt: cached.data.expiresAt,
          status: "expired",
          isKumaBoostActive: Boolean(
            cached.data.kumaBoostExpiresAt &&
              new Date(cached.data.kumaBoostExpiresAt).getTime() > Date.now()
          ),
          bumpCooldownDays:
            cached.data.kumaBoostExpiresAt &&
            new Date(cached.data.kumaBoostExpiresAt).getTime() > Date.now()
              ? 3
              : 7,
        };
      }
      return cached.data;
    }
  }

  if (!supabase) {
    const fallback = { ...DEFAULT_STANDARD_ENTITLEMENT };
    entitlementCache.set(key, { data: fallback, cachedAt: Date.now() });
    return fallback;
  }

  if (!force && inFlightEntitlementRequests.has(key)) {
    return inFlightEntitlementRequests.get(key);
  }

  const fetchPromise = (async () => {
  try {
    // 1. Primary path: read from Unified View v_server_entitlements
    const { data: viewRow, error: viewErr } = await supabase
      .from("v_server_entitlements")
      .select("*")
      .eq("guild_id", key)
      .maybeSingle();

    if (!viewErr) {
      if (viewRow) {
        const normalized = normalizeViewRow(viewRow);
        entitlementCache.set(key, { data: normalized, cachedAt: Date.now() });
        return normalized;
      }

      // Guild not in tenant_configs yet -> check if it has an active web boost
      const { data: srvRow } = await supabase
        .from("discord_servers")
        .select("kuma_boost_expires_at, is_partner")
        .eq("discord_id", key)
        .eq("status", "approved")
        .maybeSingle();

      const hasBoost = Boolean(
        srvRow?.kuma_boost_expires_at &&
          new Date(srvRow.kuma_boost_expires_at).getTime() > Date.now()
      );
      const fallback = {
        ...DEFAULT_STANDARD_ENTITLEMENT,
        kumaBoostExpiresAt: srvRow?.kuma_boost_expires_at || null,
        isKumaBoostActive: hasBoost,
        allowCustomSlug: Boolean(srvRow?.is_partner),
        bumpCooldownDays: hasBoost ? 3 : 7,
      };
      entitlementCache.set(key, { data: fallback, cachedAt: Date.now() });
      return fallback;
    }

    // 2. Fallback path: if v_server_entitlements migration hasn't been applied yet
    const { data: legacyRow, error: legacyErr } = await supabase
      .from("tenant_configs")
      .select("guild_id, plan, expires_at, status")
      .eq("guild_id", key)
      .maybeSingle();

    if (legacyErr || !legacyRow) {
      const fallback = { ...DEFAULT_STANDARD_ENTITLEMENT };
      entitlementCache.set(key, { data: fallback, cachedAt: Date.now() });
      return fallback;
    }

    const isExpired = Boolean(
      legacyRow.expires_at && new Date(legacyRow.expires_at).getTime() < Date.now()
    );
    const isPremium = legacyRow.plan === "premium" && !isExpired;
    const result = isPremium
      ? buildPremiumDefaults({
          expiresAt: legacyRow.expires_at || null,
          paidExpiresAt: legacyRow.expires_at || null,
          premiumSource: legacyRow.expires_at ? "paid" : "lifetime",
          status: legacyRow.status || "active",
        })
      : {
          ...DEFAULT_STANDARD_ENTITLEMENT,
          expiresAt: legacyRow.expires_at || null,
          status: isExpired ? "expired" : legacyRow.status || "active",
        };

    entitlementCache.set(key, { data: result, cachedAt: Date.now() });
    return result;
  } catch (err) {
    console.warn(`[entitlementService] Failed to fetch entitlement for ${key}:`, err.message);
    const fallback = { ...DEFAULT_STANDARD_ENTITLEMENT };
    entitlementCache.set(key, { data: fallback, cachedAt: Date.now() });
    return fallback;
  }
  })();

  if (!force) {
    inFlightEntitlementRequests.set(key, fetchPromise);
  }
  try {
    return await fetchPromise;
  } finally {
    inFlightEntitlementRequests.delete(key);
  }
}

/**
 * โหลดสิทธิ์หลายกิลด์พร้อมกันแบบ Batch (ใช้ตอน Startup เพื่อลด Burst Request)
 */
async function preloadEntitlements(supabase, guildIds = []) {
  if (!supabase || !Array.isArray(guildIds) || guildIds.length === 0) return;
  const uniqueIds = [...new Set(guildIds.map(String).filter(Boolean))];
  const now = Date.now();
  const CHUNK_SIZE = 100;

  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
    try {
      const { data, error } = await supabase
        .from("v_server_entitlements")
        .select("*")
        .in("guild_id", chunk);

      if (error || !Array.isArray(data)) continue;
      const seen = new Set();
      for (const row of data) {
        if (!row?.guild_id) continue;
        const gid = String(row.guild_id);
        seen.add(gid);
        entitlementCache.set(gid, { data: normalizeViewRow(row), cachedAt: now });
      }
      // สำหรับกิลด์ที่ยังไม่มีแถวใน v_server_entitlements ให้ cache default ไว้ชั่วคราว (ไม่ยิงซ้ำทันที)
      for (const gid of chunk) {
        if (!seen.has(gid) && !entitlementCache.has(gid)) {
          entitlementCache.set(gid, { data: { ...DEFAULT_STANDARD_ENTITLEMENT }, cachedAt: now });
        }
      }
    } catch (_) {}
  }
}

function invalidateEntitlementCache(guildId = null) {
  if (guildId) {
    entitlementCache.delete(String(guildId));
  } else {
    entitlementCache.clear();
  }
}

module.exports = {
  DEFAULT_STANDARD_ENTITLEMENT,
  getServerEntitlement,
  preloadEntitlements,
  invalidateEntitlementCache,
};
