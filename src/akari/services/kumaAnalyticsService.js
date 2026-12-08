// =============================================================================
// src/akari/services/kumaAnalyticsService.js
// ระบบเก็บสถิติการใช้งาน Kuma Bot แบบ RAM Buffer + Batch Flush ทุก 5 นาที
// - ตาราง 1: kuma_daily_metrics (คำสั่ง, เกม, ร้านค้า, พรีเมียม, error)
// - ตาราง 2: kuma_guild_daily_stats (สถิติรายเซิร์ฟเวอร์ + Active Users)
// - ตาราง 3: kuma_lifecycle_events (guild_join, guild_leave, setup_completed)
// =============================================================================

const FLUSH_INTERVAL_MS = 5 * 60 * 1000; // 5 นาที

let supabaseRef = null;
let flushTimer = null;
let isFlushing = false;

// key: `${date}|${metricType}|${metricKey}` -> count
const dailyMetricsBuffer = new Map();

// key: `${date}|${guildId}` -> { stat_date, guild_id, guild_name, commands_used, games_played, items_redeemed, users: Set<string> }
const guildStatsBuffer = new Map();

// เก็บรายชื่อ unique users ของแต่ละวัน+กิลด์เพื่อไม่ให้นับซ้ำข้ามรอบ flush ในวันเดียวกัน
const guildDailyUsersCache = new Map(); // `${date}|${guildId}` -> Set<string>

function getBangkokDateStr(date = new Date()) {
  // แปลงเป็นวันที่ตามเวลาประเทศไทย (UTC+7) รูปแบบ YYYY-MM-DD
  const bangkok = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return bangkok.toISOString().slice(0, 10);
}

function getOrCreateGuildEntry(statDate, guildId, guildName = null) {
  const key = `${statDate}|${guildId}`;
  let entry = guildStatsBuffer.get(key);
  if (!entry) {
    entry = {
      stat_date: statDate,
      guild_id: String(guildId),
      guild_name: guildName || null,
      commands_used: 0,
      games_played: 0,
      items_redeemed: 0,
    };
    guildStatsBuffer.set(key, entry);
  } else if (guildName && !entry.guild_name) {
    entry.guild_name = guildName;
  }
  return entry;
}

function recordActiveUser(statDate, guildId, userId) {
  if (!guildId || !userId) return;
  const key = `${statDate}|${guildId}`;
  let userSet = guildDailyUsersCache.get(key);
  if (!userSet) {
    // ล้างแคชวันเก่าออกเพื่อไม่ให้ RAM โตไม่จำกัด
    for (const oldKey of guildDailyUsersCache.keys()) {
      if (!oldKey.startsWith(`${statDate}|`)) {
        guildDailyUsersCache.delete(oldKey);
      }
    }
    userSet = new Set();
    guildDailyUsersCache.set(key, userSet);
  }
  userSet.add(String(userId));
}

function incrementDailyMetric(metricType, metricKey, delta = 1) {
  if (!metricType || !metricKey || delta <= 0) return;
  const statDate = getBangkokDateStr();
  const key = `${statDate}|${metricType}|${metricKey}`;
  dailyMetricsBuffer.set(key, (dailyMetricsBuffer.get(key) || 0) + delta);
}

/**
 * บันทึกการเรียกใช้ Slash Command
 */
function trackCommand(commandName, guild = null, userId = null) {
  if (!commandName) return;
  const statDate = getBangkokDateStr();
  incrementDailyMetric("command", String(commandName), 1);
  if (guild?.id) {
    const entry = getOrCreateGuildEntry(statDate, guild.id, guild.name || null);
    entry.commands_used += 1;
    recordActiveUser(statDate, guild.id, userId);
  }
}

/**
 * บันทึกเมื่อผู้เล่นตอบมินิเกมถูก
 */
function trackGameWin(gameId, guild = null, userId = null) {
  const statDate = getBangkokDateStr();
  incrementDailyMetric("game_win", `game_${gameId}`, 1);
  if (guild?.id) {
    const entry = getOrCreateGuildEntry(statDate, guild.id, guild.name || null);
    entry.games_played += 1;
    recordActiveUser(statDate, guild.id, userId);
  }
}

/**
 * บันทึกเมื่อผู้เล่นตอบมินิเกมผิด
 */
function trackGameWrong(gameId, guild = null, userId = null) {
  const statDate = getBangkokDateStr();
  incrementDailyMetric("game_wrong", `game_${gameId}`, 1);
  if (guild?.id) {
    const entry = getOrCreateGuildEntry(statDate, guild.id, guild.name || null);
    entry.games_played += 1;
    recordActiveUser(statDate, guild.id, userId);
  }
}

/**
 * บันทึกเมื่อมีผู้เล่นแลกไอเทมในร้านค้าสำเร็จ
 */
function trackStoreRedeem(guild = null, userId = null, itemName = null) {
  const statDate = getBangkokDateStr();
  incrementDailyMetric("store_redeem", "item_redeem", 1);
  if (guild?.id) {
    const entry = getOrCreateGuildEntry(statDate, guild.id, guild.name || null);
    entry.items_redeemed += 1;
    recordActiveUser(statDate, guild.id, userId);
  }
}

/**
 * บันทึกเมื่อมีผู้ใช้กดดูหน้า Premium Upsell
 */
function trackPremiumView(source = "upsell", guild = null, userId = null) {
  const statDate = getBangkokDateStr();
  incrementDailyMetric("premium_view", String(source), 1);
  if (guild?.id) {
    getOrCreateGuildEntry(statDate, guild.id, guild.name || null);
    recordActiveUser(statDate, guild.id, userId);
  }
}

/**
 * บันทึก Error ที่เกิดขึ้น (แยกหมวด error_type)
 */
function trackError(errorType = "interaction_error") {
  incrementDailyMetric("error", String(errorType), 1);
}

/**
 * บันทึก Lifecycle Event สำคัญลงตาราง kuma_lifecycle_events ทันที (เกิดไม่บ่อย)
 * @param {'guild_join'|'guild_leave'|'setup_completed'} eventType
 */
async function trackLifecycleEvent(eventType, guild, metadata = {}) {
  if (!supabaseRef || !eventType || !guild?.id) return;
  try {
    await supabaseRef.from("kuma_lifecycle_events").insert({
      event_type: eventType,
      guild_id: String(guild.id),
      guild_name: guild.name || null,
      member_count: typeof guild.memberCount === "number" ? guild.memberCount : null,
      metadata: metadata || {},
    });
  } catch (err) {
    console.warn(`[kumaAnalytics] trackLifecycleEvent(${eventType}) failed:`, err.message);
  }
}

/**
 * ส่งข้อมูลสะสมใน RAM ขึ้น Supabase ผ่าน RPC flush_kuma_analytics_batch
 */
async function flushKumaAnalytics() {
  if (!supabaseRef || isFlushing) return;
  if (dailyMetricsBuffer.size === 0 && guildStatsBuffer.size === 0) return;

  isFlushing = true;
  // Snapshot & clear buffer ก่อนยิง เพื่อไม่ให้ข้อมูลใหม่ที่เข้ามาระหว่าง await หาย
  const metricsBatch = [];
  for (const [key, delta] of dailyMetricsBuffer.entries()) {
    const [stat_date, metric_type, metric_key] = key.split("|");
    metricsBatch.push({ stat_date, metric_type, metric_key, delta });
  }
  dailyMetricsBuffer.clear();

  const guildBatch = [];
  for (const [key, entry] of guildStatsBuffer.entries()) {
    const userSet = guildDailyUsersCache.get(key);
    guildBatch.push({
      stat_date: entry.stat_date,
      guild_id: entry.guild_id,
      guild_name: entry.guild_name,
      commands_used: entry.commands_used,
      games_played: entry.games_played,
      items_redeemed: entry.items_redeemed,
      active_users_count: userSet ? userSet.size : 0,
    });
  }
  guildStatsBuffer.clear();

  try {
    const { error } = await supabaseRef.rpc("flush_kuma_analytics_batch", {
      p_daily_metrics: metricsBatch,
      p_guild_stats: guildBatch,
    });
    if (error) {
      throw new Error(error.message);
    }
  } catch (err) {
    console.warn(`[kumaAnalytics] flush failed (restoring ${metricsBatch.length} metrics):`, err.message);
    // คืนข้อมูลกลับเข้า buffer เพื่อลองส่งใหม่รอบถัดไป
    for (const m of metricsBatch) {
      const k = `${m.stat_date}|${m.metric_type}|${m.metric_key}`;
      dailyMetricsBuffer.set(k, (dailyMetricsBuffer.get(k) || 0) + m.delta);
    }
    for (const g of guildBatch) {
      const entry = getOrCreateGuildEntry(g.stat_date, g.guild_id, g.guild_name);
      entry.commands_used += g.commands_used;
      entry.games_played += g.games_played;
      entry.items_redeemed += g.items_redeemed;
    }
  } finally {
    isFlushing = false;
  }
}

/**
 * เริ่มต้นระบบเก็บสถิติ Kuma Bot (ผูก Timer 5 นาที + guildCreate / guildDelete)
 */
function setupKumaAnalytics(client, supabase) {
  supabaseRef = supabase;
  if (!supabaseRef) {
    console.warn("⚠️ [kumaAnalytics] Supabase client not available; analytics disabled.");
    return;
  }

  if (flushTimer) clearInterval(flushTimer);
  flushTimer = setInterval(() => {
    flushKumaAnalytics().catch(() => {});
  }, FLUSH_INTERVAL_MS);
  if (typeof flushTimer.unref === "function") flushTimer.unref();

  if (client) {
    client.on("guildCreate", (guild) => {
      trackLifecycleEvent("guild_join", guild).catch(() => {});
    });
    client.on("guildDelete", (guild) => {
      trackLifecycleEvent("guild_leave", guild).catch(() => {});
    });
  }

  console.log("📊 [kumaAnalytics] เริ่มระบบเก็บสถิติ Kuma Bot (RAM Buffer + Flush ทุก 5 นาที)");
}

module.exports = {
  setupKumaAnalytics,
  flushKumaAnalytics,
  trackCommand,
  trackGameWin,
  trackGameWrong,
  trackStoreRedeem,
  trackPremiumView,
  trackError,
  trackLifecycleEvent,
};
