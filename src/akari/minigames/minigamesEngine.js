// ===================================================
// src/akari/minigames/minigamesEngine.js
// ระบบมินิเกม Multi-Tenant สำหรับ Akari Bot (Public Engine)
// สไตล์การตกแต่ง ข้อความ หัวเรื่อง และอิโมจิ ถอดแบบจาก Bear Cafe Bot (บอทหลัก) 100%
// แยกฐานข้อมูลอย่างเด็ดขาด (ใช้ Akari Supabase / RAM Fallback)
// พร้อม Hybrid Anti-Multiplatform Concurrency Guard ป้องกันการเล่นหลายจอ
// ===================================================

const {
  MessageFlags,
  AttachmentBuilder,
  EmbedBuilder,
  PermissionFlagsBits,
} = require('discord.js');
const googleTTS = require('google-tts-api');
const {
  getNextQuestion,
  maskWord,
  scrambleWord,
  generateHint,
  normalizeThaiProvinceName,
} = require('../../features/minigames/questionBank');
const { createTextImageBuffer, createSentenceBuilderImageBuffer, createColorMixImageBuffer } = require('../../features/minigames/canvasGenerator');
const { trackGameWin, trackGameWrong } = require('../services/kumaAnalyticsService');
const { getServerEntitlement, preloadEntitlements, invalidateEntitlementCache } = require('../services/entitlementService');
const { recordValidMinigameWin } = require('../services/kumaActivityRewardService');
const {
  GAME_TYPES,
  GAME_TYPE_MAP,
  TRANSITION_MIN_MS,
} = require('../../shared/minigames/concurrencyGuard');
const {
  safeDeferReply,
  safeRespond,
  safeUpdate,
  withTransientRetry,
  formatInteractionContext,
} = require('../../../utils/discordSafety');
const { isExcludedGuild } = require('../filters/guildIgnoreFilter');

// ─── ภาวะแวดล้อม / Emojis / Config (ตรงตามบอทหลัก 100%) ──────────────

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;

const BEE_EMOJI_STR = '<:bee20000:1256669436350562355>';
const CHECKMARK_EMOJI_ID = '1358584609087946867';
const POINT_EMOJI = {
  id: '1548976664090779650',
  name: 'strawberryv2',
  animated: false,
};
const GIFT_EMOJI = {
  id: '1276130500410605609',
  name: '68492gift',
  animated: false,
};

// ─── Hybrid Anti-Multiplatform Concurrency Guard (นำเข้าจาก src/shared/minigames/concurrencyGuard.js) ───
// State สำหรับเก็บคำที่ผู้เล่นกดไปแล้วในมินิเกมเรียงประโยค (Game 13)
const userSentenceProgress = new Map();

// เก็บประวัติการเล่นล่าสุดของผู้ใช้ (userId -> { channelId, gameId, timestamp })
const userLastMinigameAction = new Map();
// ล็อกกันการยิงคำตอบซ้อนกันในระดับ millisecond เดียวกัน (In-Flight Concurrency Mutex)
const userInFlightProcessing = new Set();
const userWrongPenaltyLock = new Set();

// เก็บสถานะคูลดาวน์เมื่อตอบผิดของผู้เล่น (Global Scope Per User: userId -> expireTimestamp)
const userWrongCooldowns = new Map();

// ล้างข้อมูลผู้เล่นที่ไม่มีกิจกรรมเกิน 1 นาที เพื่อไม่ให้กินหน่วยความจำ
setInterval(() => {
  const now = Date.now();
  for (const [uid, record] of userLastMinigameAction.entries()) {
    if (now - record.timestamp > 60000) {
      userLastMinigameAction.delete(uid);
    }
  }
  for (const [uid, expire] of userWrongCooldowns.entries()) {
    if (expire <= now) {
      userWrongCooldowns.delete(uid);
    }
  }
  if (userSentenceProgress.size > 200) {
    // ลบเฉพาะรายการที่เซสชันจบไปแล้ว เพื่อไม่ให้กระทบผู้เล่นที่กำลังต่อประโยคอยู่
    const activeMsgIds = new Set(Array.from(activeTenantSessions.values()).map((s) => s.messageId).filter(Boolean));
    for (const key of userSentenceProgress.keys()) {
      const msgId = key.split(':')[2];
      if (!activeMsgIds.has(msgId)) {
        userSentenceProgress.delete(key);
      }
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * ตรวจสอบว่าผู้เล่นกำลังติดคูลดาวน์จากการตอบผิดหรือไม่ (Global Scope)
 * @param {string} userId Discord User ID
 * @returns {{ inCooldown: boolean, expireTs: number }}
 */
function checkUserWrongCooldown(userId) {
  const expire = userWrongCooldowns.get(userId);
  if (expire && expire > Date.now()) {
    return { inCooldown: true, expireTs: Math.ceil(expire / 1000) };
  }
  if (expire) {
    userWrongCooldowns.delete(userId);
  }
  return { inCooldown: false, expireTs: 0 };
}

/**
 * สร้าง Component V2 เมื่อผู้เล่นตอบผิดและถูกหักแต้ม (บอทคุมะ)
 * @param {string} userId
 * @param {number} penalty
 * @param {number} endTs
 * @param {string} template
 * @param {string} currencyEmoji
 * @returns {object}
 */
function buildKumaPenaltyPayload(userId, penalty, endTs, template, currencyEmoji) {
  const emoji = currencyEmoji || '<:strawberryv2:1548976664090779650>';
  const defaultTpl = '## <:68440x:1358584606911369226> {user} ตอบไม่ถูก โดนหัก {emoji} **{point}** ติดคูลดาวน์ {cooldown}';
  const rawTpl = template || defaultTpl;

  const renderedHeader = rawTpl
    .replace(/\{user\}/g, `<@${userId}>`)
    .replace(/\{emoji\}/g, emoji)
    .replace(/\{point\}/g, `-${penalty}`)
    .replace(/\{cooldown\}/g, `<t:${endTs}:R>`);

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: renderedHeader,
          },
          {
            type: 14,
            spacing: 2,
          },
          {
            type: 10,
            content: '-# เมื่อท่านตอบผิดจะติดดูลดาวน์ทุกเกม เพื่อป้องกันการสลับห้องสแปม',
          },
        ],
      },
    ],
  };
}

/**
 * บันทึก Log ข้อผิดพลาดของ Interaction พร้อม Context (Server/Channel/User)
 */
function logKumaInteractionError(context, err, interaction = null) {
  if (!err) return;
  const code = err.code ?? err.rawError?.code;
  if (code === 10062 || code === 40060 || code === 10008) return;
  const ctx = interaction ? ` ${formatInteractionContext(interaction)}` : '';
  const msg = String(err.message || err || '');
  const status = err.status ?? err.httpStatus ?? err.rawError?.status;
  const isTransient =
    (typeof status === 'number' && status >= 500 && status < 600) ||
    err.name === 'AbortError' ||
    err.code === 'ABORT_ERR' ||
    msg.includes('Service Unavailable') ||
    msg.includes('Bad Gateway') ||
    msg.includes('Gateway Timeout') ||
    msg.includes('This operation was aborted');
  if (isTransient) {
    console.warn(`[kuma-minigames] ${context} (Transient)${ctx}:`, msg);
    return;
  }
  console.error(`[kuma-minigames] ${context}${ctx}:`, msg);
}
const logAkariInteractionError = logKumaInteractionError;

/**
 * ตอบกลับหรืออัปเดตข้อความ Ephemeral อย่างปลอดภัย (ถอด flags ออกเมื่อเป็นการ update และ retry อัตโนมัติเมื่อ Discord 503)
 */
async function respondKumaEphemeralSafe(interaction, payload, isUpdate = false) {
  if (isUpdate) {
    const { flags, ...cleanPayload } = payload;
    return withTransientRetry(() => interaction.update(cleanPayload)).catch((err) =>
      logKumaInteractionError('interaction.update failed', err, interaction)
    );
  }
  const replyFlags = payload.flags ? (payload.flags | MessageFlags.Ephemeral) : MessageFlags.Ephemeral;
  return safeRespond(interaction, { ...payload, flags: replyFlags });
}
const respondAkariEphemeralSafe = respondKumaEphemeralSafe;

/**
 * ตรวจสอบความสมเหตุสมผลของการสลับห้องเล่นมินิเกม (Cross-Channel Feasibility Guard)
 */
function checkCrossChannelFeasibility(userId, targetChannelId, targetGameId) {
  if (userInFlightProcessing.has(userId)) {
    return {
      allowed: false,
      reason: 'IN_FLIGHT_CONFLICT',
    };
  }

  const lastAction = userLastMinigameAction.get(userId);
  if (!lastAction) {
    return { allowed: true };
  }

  if (lastAction.channelId === targetChannelId) {
    return { allowed: true };
  }

  const now = Date.now();
  const elapsed = now - lastAction.timestamp;
  const targetGameType = GAME_TYPE_MAP[targetGameId] || GAME_TYPES.TEXT;
  const requiredMs = TRANSITION_MIN_MS[targetGameType] || 2000;

  if (elapsed < requiredMs) {
    return {
      allowed: false,
      reason: 'CROSS_CHANNEL_TOO_FAST',
      elapsed,
      requiredMs,
      fromGameId: lastAction.gameId,
      toGameId: targetGameId,
    };
  }

  return { allowed: true };
}

function recordUserAction(userId, channelId, gameId) {
  userLastMinigameAction.set(userId, {
    channelId,
    gameId,
    timestamp: Date.now(),
  });
}

// ─── Freemium Tier Management ─────────────────────────────────────────
const DISABLED_MINIGAME_IDS = [1, 2];
const LIGHTWEIGHT_GAMES = [3, 4, 8, 9, 10, 12, 15, 16, 17, 18, 19];
const HEAVYWEIGHT_GAMES = [5, 6, 7, 11, 13, 20];
const FREE_QUOTA_LIMIT = 5;
const channelSkipCooldowns = new Map(); // sessionKey -> timestamp (ms)
const knownBoundChannels = new Map(); // channelId -> { guildId, gameId } (ลด DELETE ยิง DB และรองรับ Lazy-Load)
const inFlightSessionLoads = new Map(); // sessionKey -> Promise<session|null>
const HOT_SESSION_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // โหลดเข้า RAM ตอน Startup เฉพาะเซสชันที่มีกิจกรรมใน 7 วันล่าสุด
const IDLE_SESSION_EVICT_MS = 6 * 60 * 60 * 1000; // พักเซสชันที่เงียบเกิน 6 ชม. ออกจาก RAM (ข้อมูลยังอยู่ใน DB)
let hasLoadedBoundChannels = false;

/**
 * ดึงข้อมูลจาก Supabase แบบแบ่งหน้า (Pagination) ปลดล็อกเพดาน 1,000 แถว
 */
async function fetchAllPaginated(queryFactory, pageSize = 1000) {
  const allRows = [];
  let from = 0;
  while (true) {
    const { data, error } = await queryFactory(from, from + pageSize - 1);
    if (error) {
      console.warn('[kuma-minigames] fetchAllPaginated error:', error.message);
      break;
    }
    if (!Array.isArray(data) || data.length === 0) break;
    allRows.push(...data);
    if (data.length < pageSize) break;
    from += pageSize;
  }
  return allRows;
}

/**
 * ปลุกเซสชันจาก Supabase DB กลับเข้า RAM แบบ On-Demand (Lazy Restore + In-Flight Dedup)
 */
async function ensureSessionLoaded(guildId, channelId, supabase) {
  const sessionKey = `${guildId}:${channelId}`;
  const existing = activeTenantSessions.get(sessionKey);
  if (existing) {
    existing.lastActivityAt = Date.now();
    return existing;
  }
  if (!supabase) return null;
  if (inFlightSessionLoads.has(sessionKey)) {
    return inFlightSessionLoads.get(sessionKey);
  }

  const loadPromise = (async () => {
    try {
      const { data: row, error } = await supabase
        .from('tenant_minigame_active_sessions')
        .select('guild_id, channel_id, game_id, session_data')
        .eq('guild_id', guildId)
        .eq('channel_id', channelId)
        .maybeSingle();

      if (error || !row?.session_data) return null;

      let sessionData = row.session_data;
      if (typeof sessionData === 'string') {
        try { sessionData = JSON.parse(sessionData); } catch (_) { sessionData = null; }
      }
      const hasAnswer = sessionData && String(sessionData?.answer || sessionData?.displayAnswer || '').trim() !== '';
      if (!hasAnswer) return null;

      const planInfo = await getTenantPlan(guildId, supabase);
      sessionData.isPremium = planInfo.isPremium;
      sessionData.lastActivityAt = Date.now();
      activeTenantSessions.set(sessionKey, sessionData);

      const resolvedGameId = Number(row.game_id || sessionData.gameId);
      if (channelId && resolvedGameId) {
        knownBoundChannels.set(channelId, { guildId, gameId: resolvedGameId });
      }
      return sessionData;
    } catch (err) {
      console.warn(`[kuma-minigames] ensureSessionLoaded error (${sessionKey}):`, err.message);
      return null;
    }
  })();

  inFlightSessionLoads.set(sessionKey, loadPromise);
  try {
    return await loadPromise;
  } finally {
    inFlightSessionLoads.delete(sessionKey);
  }
}

/**
 * พักเซสชันที่ไม่มีการใช้งานเกิน 6 ชม. ออกจาก RAM เพื่อลดหน่วยความจำ (ข้อมูลยังคงอยู่ใน DB)
 */
function evictIdleSessionsFromRam(now = Date.now()) {
  let evicted = 0;
  const evictedMsgIds = new Set();
  for (const [key, sess] of activeTenantSessions.entries()) {
    const lastActive = Number(sess?.lastActivityAt || sess?.createdAt || 0);
    if (lastActive > 0 && now - lastActive > IDLE_SESSION_EVICT_MS) {
      if (sess?.messageId) evictedMsgIds.add(sess.messageId);
      activeTenantSessions.delete(key);
      evicted++;
    }
  }
  if (evictedMsgIds.size > 0) {
    for (const k of userSentenceProgress.keys()) {
      const msgId = k.split(':')[2];
      if (evictedMsgIds.has(msgId)) {
        userSentenceProgress.delete(k);
      }
    }
  }
  if (evicted > 0) {
    console.log(`[kuma-minigames] 💤 [Hibernation] พักเซสชันที่เงียบเกิน 6 ชม. ออกจาก RAM จำนวน ${evicted} ห้อง (คงเหลือใน RAM ${activeTenantSessions.size} ห้อง)`);
  }
  return evicted;
}

// Cache สำหรับเก็บข้อมูลแผนสมาชิกของแต่ละ Guild: guildId -> { plan, expiresAt, status, cachedAt }
const tenantPlanCache = new Map();
const PLAN_CACHE_TTL_MS = 60 * 1000; // 60 วินาที

/**
 * ดึงสถานะแผนสมาชิกของแต่ละ Guild (Unified Entitlements: Standard vs Premium)
 * อ่านจาก entitlementService.js เพื่อให้ Bot และ Web ใช้สิทธิ์เดียวกัน 100%
 */
async function getTenantPlan(guildId, supabase, force = false) {
  return getServerEntitlement(guildId, supabase, force);
}

function invalidateTenantPlanCache(guildId) {
  tenantPlanCache.clear();
  invalidateEntitlementCache(guildId);
}

/**
 * ตรวจสอบสิทธิ์การเปิด/เล่นมินิเกมตามระดับสมาชิก (Tier Validation - Data Driven)
 */
async function validateGameAccess(guildId, targetGameId, supabase, currentEnabledCount = null) {
  const planInfo = await getTenantPlan(guildId, supabase);

  if (planInfo.isPremium && planInfo.allowHeavyGames && (planInfo.maxMinigames || 99) >= 99) {
    return { allowed: true, plan: planInfo.plan || 'premium' };
  }

  const numTargetGameId = Number(targetGameId);
  const maxQuota = Number(planInfo.maxMinigames) || FREE_QUOTA_LIMIT;

  // 1. Feature-Gating Check: ไม่อนุญาต Heavyweight Games หากแผนไม่รองรับ
  if (!planInfo.allowHeavyGames && HEAVYWEIGHT_GAMES.includes(numTargetGameId)) {
    return {
      allowed: false,
      reason: 'FEATURE_GATED',
      plan: planInfo.plan || 'standard',
      message: 'มินิเกมนี้เป็นเกมพิเศษ (มีรูปภาพการ์ด/ไฟล์เสียง) สำหรับสมาชิก Premium เท่านั้น',
    };
  }

  // 2. Quota Check: ตรวจสอบโควตาจำนวนเกมตามแผนใน server_plan_definitions
  if (currentEnabledCount !== null) {
    if (currentEnabledCount >= maxQuota) {
      return {
        allowed: false,
        reason: 'QUOTA_EXCEEDED',
        plan: planInfo.plan || 'standard',
        message: `เซิร์ฟเวอร์เปิดใช้งานมินิเกมครบโควตาแล้ว (${maxQuota}/${maxQuota} เกม) กรุณาอัปเกรดเป็น Premium หรือปิดบางเกมก่อน`,
      };
    }
  } else if (supabase) {
    try {
      // ใช้ Cache ของ getTenantSettings และ getTenantChannels เพื่อไม่ให้ยิง DB ทุกครั้งที่สปอว์นโจทย์
      const [settingsMap, channels] = await Promise.all([
        getTenantSettings(supabase, guildId),
        getTenantChannels(supabase, guildId),
      ]);

      const disabledGameIds = new Set(
        Object.entries(settingsMap || {})
          .filter(([, s]) => s && s.enabled === false)
          .map(([gid]) => Number(gid))
      );

      if (Array.isArray(channels) && channels.length > 0) {
        // กรองเฉพาะเกมที่เปิดใช้งานอยู่จริง (ไม่ถูกปิด)
        const activeChannels = channels.filter((c) => !disabledGameIds.has(Number(c.game_id)));

        // กรองเฉพาะเกม Lightweight และหยิบตามโควตาฟรี
        const allowedGameIds = activeChannels
          .map((c) => Number(c.game_id))
          .filter((gid) => LIGHTWEIGHT_GAMES.includes(gid))
          .slice(0, FREE_QUOTA_LIMIT);

        const isExistingInAllowed = allowedGameIds.includes(numTargetGameId);
        const totalActiveCount = activeChannels.length;

        // ถ้าเป็นเกมใหม่ที่จะเพิ่มเข้ามา หรือเป็นห้องที่เกินโควตา 5 ห้องแรก (เฉพาะเมื่อจำนวนห้องที่เปิดอยู่รวมเต็มหรือเกินโควตาฟรีแล้ว)
        if (!isExistingInAllowed && totalActiveCount >= FREE_QUOTA_LIMIT) {
          return {
            allowed: false,
            reason: 'QUOTA_EXCEEDED',
            plan: 'standard',
            message: `เซิร์ฟเวอร์เปิดใช้งานมินิเกมครบโควตาฟรีแล้ว (สูงสุด ${FREE_QUOTA_LIMIT} เกม) หรือหมดอายุการใช้งาน Premium แล้ว`,
          };
        }
      }
    } catch (_) {}
  }

  return { allowed: true, plan: 'standard' };
}

// ─── Memory Cache / Sessions (Multi-Tenant Isolated) ───────────────

const activeTenantSessions = new Map();
const processingChannels = new Set();
const ttsAudioCache = new Map();

const guildSettingsCache = new Map(); // guildId -> { gameId: { enabled, points_per_win }, ... }
const guildChannelsCache = new Map(); // guildId -> { data: [{ game_id, created_at }], expiresAt }
const CHANNELS_CACHE_TTL_MS = 5 * 60 * 1000; // แคชรายการห้องเกม 5 นาที
const guildLeaderboardCache = new Map(); // guildId -> [{ user_id, points, wins }, ... ]
const guildScoreBuffer = new Map(); // guildId:user_id -> { points_accumulated, wins_accumulated }

async function getTenantChannels(supabase, guildId) {
  const now = Date.now();
  const cached = guildChannelsCache.get(guildId);
  if (cached && now < cached.expiresAt) {
    return cached.data;
  }
  if (!supabase) return [];

  const { data, error } = await supabase
    .from('tenant_minigame_channels')
    .select('game_id, created_at')
    .eq('guild_id', guildId)
    .order('created_at', { ascending: true });

  if (error || !Array.isArray(data)) {
    return cached?.data || [];
  }
  guildChannelsCache.set(guildId, { data, expiresAt: now + CHANNELS_CACHE_TTL_MS });
  return data;
}

/**
 * ดึง settings ของ guild จาก cache หรือ DB (Akari Isolated)
 */
async function getTenantSettings(supabase, guildId) {
  if (guildSettingsCache.has(guildId)) {
    return guildSettingsCache.get(guildId);
  }

  const ALL_MINIGAME_IDS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15, 16, 17, 18, 19, 20];

  if (!supabase) {
    const defaults = {};
    for (const i of ALL_MINIGAME_IDS) {
      defaults[i] = { enabled: true, points_per_win: 10, difficulty_mode: 'all' };
    }
    guildSettingsCache.set(guildId, defaults);
    return defaults;
  }

  try {
    let { data, error } = await supabase
      .from('tenant_minigame_settings')
      .select('game_id, enabled, points_per_win, points_per_win_max, difficulty_mode')
      .eq('guild_id', guildId);

    if (error && /(points_per_win_max|difficulty_mode)/i.test(error.message || '')) {
      const retry = await supabase
        .from('tenant_minigame_settings')
        .select('game_id, enabled, points_per_win')
        .eq('guild_id', guildId);
      data = retry.data;
      error = retry.error;
    }

    if (error) {
      console.warn(`[kuma-minigames] fetch settings error for guild ${guildId}:`, error.message);
      const defaults = {};
      for (const i of ALL_MINIGAME_IDS) {
        defaults[i] = { enabled: true, points_per_win: 10, points_per_win_max: 15, difficulty_mode: 'all' };
      }
      guildSettingsCache.set(guildId, defaults);
      return defaults;
    }

    const map = {};
    for (const i of ALL_MINIGAME_IDS) {
      map[i] = { enabled: true, points_per_win: 10, points_per_win_max: 15, difficulty_mode: 'all' };
    }

    if (data && Array.isArray(data)) {
      for (const row of data) {
        const minPts = row.points_per_win != null ? Number(row.points_per_win) : 10;
        const maxPts =
          row.points_per_win_max != null && Number(row.points_per_win_max) >= minPts
            ? Number(row.points_per_win_max)
            : Math.max(minPts, 15);
        map[row.game_id] = {
          enabled: row.enabled !== false,
          points_per_win: minPts,
          points_per_win_max: maxPts,
          difficulty_mode: row.difficulty_mode || 'all',
        };
      }
    }
    guildSettingsCache.set(guildId, map);
    return map;
  } catch (e) {
    console.warn(`[kuma-minigames] settings cache fallback for guild ${guildId}:`, e.message);
    const defaults = {};
    for (const i of ALL_MINIGAME_IDS) {
      defaults[i] = { enabled: true, points_per_win: 10, difficulty_mode: 'all' };
    }
    guildSettingsCache.set(guildId, defaults);
    return defaults;
  }
}

function setTenantSettingsInCache(guildId, gameId, settings) {
  const guildCache = guildSettingsCache.get(guildId) || {};
  guildCache[gameId] = settings;
  guildSettingsCache.set(guildId, guildCache);
}

function invalidateSettingsCache(guildId) {
  if (guildId) {
    guildSettingsCache.delete(guildId);
    guildChannelsCache.delete(guildId);
  } else {
    guildSettingsCache.clear();
    guildChannelsCache.clear();
  }
}

function invalidateLeaderboardCache(guildId) {
  if (guildId) {
    guildLeaderboardCache.delete(guildId);
    guildLeaderboardCache.delete(`${guildId}:points`);
    guildLeaderboardCache.delete(`${guildId}:wins`);
    for (const key of guildLeaderboardCache.keys()) {
      if (key.startsWith(`${guildId}:`)) {
        guildLeaderboardCache.delete(key);
      }
    }
  } else {
    guildLeaderboardCache.clear();
  }
}

/**
 * ดึง leaderboard ของแต่ละ Guild จาก Akari DB
 */
async function getTenantLeaderboard(supabase, guildId, limit = 10, force = false, sortBy = 'points') {
  const cacheKey = `${guildId}:${sortBy}`;
  const now = Date.now();
  if (!force && guildLeaderboardCache.has(cacheKey)) {
    const cached = guildLeaderboardCache.get(cacheKey);
    if (cached) {
      if (Array.isArray(cached)) return cached;
      if (cached.expiresAt && now < cached.expiresAt) return cached.data;
    }
  }

  if (!supabase) {
    guildLeaderboardCache.set(cacheKey, { data: [], expiresAt: now + 30000 });
    return [];
  }

  try {
    if (force) {
      await flushAllTenantPoints(supabase, guildId).catch(() => {});
    }
    const orderColumn = sortBy === 'wins' ? 'wins' : 'points';
    const secondaryColumn = sortBy === 'wins' ? 'points' : 'wins';

    const { data, error } = await supabase
      .from('tenant_minigame_scores')
      .select('user_id, points, wins')
      .eq('guild_id', guildId)
      .order(orderColumn, { ascending: false })
      .order(secondaryColumn, { ascending: false })
      .limit(limit);

    if (error) {
      console.error('[kuma-minigames] Leaderboard fetch error:', error.message);
      return [];
    }
    const result = data || [];
    guildLeaderboardCache.set(cacheKey, { data: result, expiresAt: now + 30000 });
    return result;
  } catch (e) {
    console.error('[kuma-minigames] DB Leaderboard error:', e.message);
    return [];
  }
}

/**
 * ดึงอันดับและข้อมูลคะแนนของผู้ใช้ใน Guild
 */
async function getUserTenantRank(supabase, guildId, userId) {
  if (!supabase || !guildId || !userId) {
    return { rank: "-", totalPlayers: 0, points: 0, wins: 0 };
  }

  try {
    const { data: userData, error: userError } = await supabase
      .from('tenant_minigame_scores')
      .select('points, wins')
      .eq('guild_id', guildId)
      .eq('user_id', userId)
      .maybeSingle();

    const { count: totalPlayers } = await supabase
      .from('tenant_minigame_scores')
      .select('*', { count: 'exact', head: true })
      .eq('guild_id', guildId);

    if (userError || !userData) {
      return { rank: "-", totalPlayers: totalPlayers || 0, points: 0, wins: 0 };
    }

    const points = Number(userData.points) || 0;
    const wins = Number(userData.wins) || 0;

    const { count: higherCount } = await supabase
      .from('tenant_minigame_scores')
      .select('*', { count: 'exact', head: true })
      .eq('guild_id', guildId)
      .gt('points', points);

    const rank = (higherCount || 0) + 1;

    return {
      rank,
      totalPlayers: totalPlayers || 1,
      points,
      wins,
    };
  } catch (err) {
    console.error('[kuma-minigames] getUserTenantRank error:', err.message);
    return { rank: "-", totalPlayers: 0, points: 0, wins: 0 };
  }
}

/**
 * เก็บคะแนนลง buffer ใน memory เพื่อประหยัด Supabase Egress
 * (เฉพาะเซิร์ฟเวอร์ที่เป็น Premium เท่านั้น)
 */
function bufferTenantPoints(guildId, userId, pointsToAdd = 10, winsToAdd = 1) {
  if (!guildId || !userId) return;
  const key = `${guildId}:${userId}`;
  const existing = guildScoreBuffer.get(key) || { points_accumulated: 0, wins_accumulated: 0 };
  existing.points_accumulated += pointsToAdd;
  existing.wins_accumulated += winsToAdd;
  guildScoreBuffer.set(key, existing);
}

const scoreFlushLocks = new Map(); // bufferKey -> Promise (per-user mutex)

/**
 * Flush คะแนนที่สะสมใน memory ลง Akari DB
 * (รองรับทุกเซิร์ฟเวอร์ทั้งแผน Standard และ Premium)
 */
async function flushTenantPoints(supabase, guildId, userId, pointsToAdd = 0, winsToAdd = 0) {
  if (!supabase || !guildId || !userId) return;

  const bufferKey = `${guildId}:${userId}`;
  const prevLock = scoreFlushLocks.get(bufferKey) || Promise.resolve();

  const currentTask = prevLock.catch(() => {}).then(async () => {
    const buffered = guildScoreBuffer.get(bufferKey) || { points_accumulated: 0, wins_accumulated: 0 };
    const totalPoints = pointsToAdd + buffered.points_accumulated;
    const totalWins = winsToAdd + buffered.wins_accumulated;

    if (totalPoints === 0 && totalWins === 0) {
      if (buffered.points_accumulated === 0 && buffered.wins_accumulated === 0) {
        guildScoreBuffer.delete(bufferKey);
      }
      return;
    }

    // Snapshot ปริมาณแต้มและจำนวนชนะใน Buffer ก่อนส่ง RPC เพื่อป้องกัน Race Condition ลบแต้มใหม่ทิ้ง
    const flushedPoints = buffered.points_accumulated;
    const flushedWins = buffered.wins_accumulated;

    const subtractFlushedFromBuffer = () => {
      const current = guildScoreBuffer.get(bufferKey);
      if (!current) return;
      current.points_accumulated -= flushedPoints;
      current.wins_accumulated -= flushedWins;
      if (current.points_accumulated === 0 && current.wins_accumulated === 0) {
        guildScoreBuffer.delete(bufferKey);
      } else {
        guildScoreBuffer.set(bufferKey, current);
      }
    };

    try {
      // 1. ลองใช้ Atomic RPC เพื่อประหยัด Supabase Egress และป้องกัน Race Conditions
      const { error: rpcError } = await supabase.rpc('increment_tenant_score', {
        p_guild_id: String(guildId),
        p_user_id: String(userId),
        p_points: Number(totalPoints),
        p_wins: Number(totalWins),
      });

      if (!rpcError) {
        subtractFlushedFromBuffer();
        invalidateLeaderboardCache(guildId);
        return;
      }

      // 2. Fallback สู่ 2-step SELECT + UPSERT กรณี RPC เกิดข้อผิดพลาด
      const { data, error: selectError } = await supabase
        .from('tenant_minigame_scores')
        .select('points, wins')
        .eq('guild_id', guildId)
        .eq('user_id', userId)
        .maybeSingle();

      if (selectError) {
        console.error('[kuma-minigames] Score select error (buffer preserved):', selectError.message);
        return;
      }

      const currentPoints = data?.points || 0;
      const currentWins = data?.wins || 0;

      const { error: upsertError } = await supabase.from('tenant_minigame_scores').upsert(
        {
          guild_id: guildId,
          user_id: userId,
          points: Math.max(0, currentPoints + totalPoints),
          wins: Math.max(0, currentWins + totalWins),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'guild_id,user_id' }
      );

      if (upsertError) {
        console.error('[kuma-minigames] Score upsert fallback error (buffer preserved):', upsertError.message);
        return;
      }

      subtractFlushedFromBuffer();
      invalidateLeaderboardCache(guildId);
    } catch (e) {
      console.error('[kuma-minigames] Score upsert error:', e.message);
    }
  });

  scoreFlushLocks.set(bufferKey, currentTask);
  try {
    await currentTask;
  } finally {
    if (scoreFlushLocks.get(bufferKey) === currentTask) {
      scoreFlushLocks.delete(bufferKey);
    }
  }
}

/**
 * Flush คะแนนทั้งหมดของ Guild หรือทุก Guild (ตอน Shutdown)
 */
async function flushAllTenantPoints(supabase, guildId = null) {
  if (!supabase) return;
  const keys = guildId
    ? [...guildScoreBuffer.keys()].filter((key) => key.startsWith(`${guildId}:`))
    : [...guildScoreBuffer.keys()];

  for (const key of keys) {
    const [gid, uid] = key.split(':');
    // ส่ง 0, 0 เพราะ flushTenantPoints จะอ่านยอดสะสมจาก guildScoreBuffer ให้อัตโนมัติ (กันบวกเบิ้ล 2x)
    await flushTenantPoints(supabase, gid, uid, 0, 0);
  }
}

// ─── TTS Audio Buffer Helper ──────────────────────────────────────────

const MAX_TTS_CACHE_SIZE = 150;

function setBoundedTTSCache(key, buffer) {
  if (ttsAudioCache.size >= MAX_TTS_CACHE_SIZE && !ttsAudioCache.has(key)) {
    const oldestKey = ttsAudioCache.keys().next().value;
    if (oldestKey) ttsAudioCache.delete(oldestKey);
  }
  ttsAudioCache.set(key, buffer);
}

async function getTTSAudioBuffer(word, lang = 'th') {
  const cacheKey = `${lang}:${String(word).trim()}`;
  if (ttsAudioCache.has(cacheKey)) return ttsAudioCache.get(cacheKey);

  try {
    const base64Audio = await googleTTS.getAudioBase64(String(word).trim(), {
      lang,
      slow: false,
      host: 'https://translate.google.com',
      timeout: 10000,
    });
    const buffer = Buffer.from(base64Audio, 'base64');
    setBoundedTTSCache(cacheKey, buffer);
    return buffer;
  } catch (err) {
    console.warn(`[kuma-minigames] TTS Error for "${cacheKey}", retrying once...`, err.message);
    try {
      const retry = await googleTTS.getAudioBase64(String(word).trim(), {
        lang,
        slow: false,
        host: 'https://translate.google.com',
        timeout: 10000,
      });
      const buffer = Buffer.from(retry, 'base64');
      setBoundedTTSCache(cacheKey, buffer);
      return buffer;
    } catch (_) {
      return null;
    }
  }
}

// ─── Component V2 Generator (สไตล์ตรงตามบอทหลัก 100%) ────────────────

/**
 * สร้าง Component V2 Payload สำหรับโจทย์มินิเกม ถอดแบบจาก src/features/minigames/minigames.js
 */
function buildKumaGamePayload(gameId, questionData, rewardPoints = 10, isPremium = true, skipCost = 10) {
  const BEAR_EMOJI_STR = '<a:bearface:1578424936374992998>';
  const inviteBotButton = {
    type: 2,
    style: 5,
    label: '︲เชิญบอทฟรี',
    emoji: {
      id: '1578903645888708818',
      name: '19097stary',
      animated: true,
    },
    url: 'https://discord.com/oauth2/authorize?client_id=1538896195253178409',
  };

  const rewardInfoButton = {
    type: 2,
    style: 1,
    label: `︲รางวัล +${rewardPoints}`,
    emoji: {
      id: '1548976664090779650',
      name: 'strawberryv2',
      animated: false,
    },
    custom_id: `kuma_mg_reward_info_${gameId}`,
    disabled: true,
  };

  let contentText = '';
  let mediaItem = null;

  switch (gameId) {
    case 1: { // เติมคำศัพท์ไทย
      const categoryLabel = questionData.category || 'คำทั่วไป';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ เกมเติมคำศัพท์ (ไทย) 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - หมวดหมู่: ${categoryLabel}`;
      break;
    }
    case 2: { // เติมคำศัพท์อังกฤษ
      const categoryLabel = questionData.category || 'คำทั่วไป';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ เกมเติมคำศัพท์ (อังกฤษ) 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - หมวดหมู่: ${categoryLabel}`;
      break;
    }
    case 3: { // สุ่มโจทย์คณิตฯ
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ สุ่มโจทย์คณิตฯ 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 4: { // ทายคำจากคำใบ้
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      const hintsText = Array.isArray(questionData.hints) && questionData.hints.length > 0
        ? questionData.hints.map(h => `# ${h}`).join('\n')
        : '# ไม่มีคำใบ้';

      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายคำจากคำใบ้ 𓂃 \`__\n` +
        `${hintsText}\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 5: { // ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ) 𓂃 \`__\n` +
        `# 🔊 จงฟังไฟล์เสียงในข้อความด้านบน แล้วพิมพ์คำตอบภาษาอังกฤษให้ถูกต้อง\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = null;
      break;
    }
    case 6: { // พิมพ์คำต่อไปนี้ (ไทย)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ พิมพ์คำต่อไปนี้ (ไทย) 𓂃 \`__\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = { media: { url: 'attachment://text_image.png' } };
      break;
    }
    case 7: { // พิมพ์คำต่อไปนี้ (อังกฤษ)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ พิมพ์คำต่อไปนี้ (อังกฤษ) 𓂃 \`__\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = { media: { url: 'attachment://text_image.png' } };
      break;
    }
    case 8: { // ทายคำแปลภาษาอังกฤษ
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายคำแปลภาษาอังกฤษ 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 9: { // ทายคำแปลภาษาไทย
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายคำแปลภาษาไทย 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 10: { // เกมต่อคำ
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ เกมต่อคำ 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}`;
      break;
    }
    case 11: { // ฟังเสียงแล้วพิมพ์ตอบ (ไทย)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ฟังเสียงแล้วพิมพ์ตอบ (ไทย) 𓂃 \`__\n` +
        `# 🔊 จงฟังไฟล์เสียงในข้อความด้านบน แล้วพิมพ์คำตอบภาษาไทยให้ถูกต้อง\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = null;
      break;
    }
    case 12: { // จริงหรือเท็จ
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ จริงหรือเท็จ 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}`;
      break;
    }
    case 13: { // เรียงประโยคภาษาอังกฤษ (Sentence Builder)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ เรียงประโยคภาษาอังกฤษ 𓂃 \`__\n` +
        `- ***Tips ʕ≧ᴥ≦ʔ** กดปุ่มคำศัพท์ด้านล่างตามลำดับให้ครบประโยค ใครต่อเสร็จคนแรกชนะ!*\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = { media: { url: 'attachment://sentence_card.png' } };
      break;
    }
    case 15: { // ทายธงประเทศ
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ธงในรูปนี้คือประเทศอะไร? 𓂃 \`__\n` +
        `- ***Tips ʕ≧ᴥ≦ʔ** เลือกทายชื่อประเทศจากภาพธงด้านบน ใครตอบถูกคนแรกชนะ!*`;
      const flagUrl = questionData.imageUrl || questionData.flagUrl;
      mediaItem = flagUrl ? { media: { url: flagUrl } } : null;
      break;
    }
    case 16: { // นับจำนวนอีโมจิ
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ นับจำนวนอีโมจิ 𓂃 \`__\n` +
        `- ***Tips ʕ≧ᴥ≦ʔ** ดูตารางอีโมจิด้านล่าง แล้วนับจำนวนของอีโมจิเป้าหมาย ใครตอบถูกคนแรกชนะ!*`;
      if (questionData.wordOrQuestion) {
        contentText += `\n${questionData.wordOrQuestion}`;
      }
      mediaItem = null;
      break;
    }
    case 17: { // แก้สมการ & ลำดับคณิต
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ แก้สมการ & ลำดับคณิต 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 18: { // สำนวนไทย & สุภาษิต (CV2 Section + ตัวเลือก 1-3 + ปุ่มอีโมจิ 1/2/3)
      const opts = Array.isArray(questionData.options) ? questionData.options : [];
      const optLines = opts.slice(0, 3).map((opt, idx) => `${idx + 1}. ***__\`${String(opt || '').trim()}\`__***`).join('\n');
      const headerContent = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ สำนวนไทย & สุภาษิต 𓂃 \`__\n# " ${questionData.wordOrQuestion} "\n`;
      const headerComponent = skipCost > 0
        ? {
            type: 9,
            components: [{ type: 10, content: headerContent }],
            accessory: {
              style: 4,
              type: 2,
              custom_id: `kuma_mg_skip:18`,
              label: 'ข้าม',
            },
          }
        : { type: 10, content: headerContent };

      const numEmojis = [
        { id: '1585624248519491746', name: '99034one', animated: false },
        { id: '1585624267691794562', name: '32475two', animated: false },
        { id: '1585624289078415430', name: '17611three', animated: false },
      ];
      const ts = Date.now();
      return {
        flags: FLAG_V2,
        components: [{
          type: 17,
          components: [
            headerComponent,
            { type: 10, content: optLines || '1. -' },
            { type: 14, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 1,
                  type: 2,
                  custom_id: `kuma_mg_reward_info_18`,
                  emoji: { id: '1548976664090779650', name: 'strawberryv2', animated: false },
                  label: `︲รางวัล +${rewardPoints}`,
                  disabled: true,
                },
                ...numEmojis.map((em, idx) => ({
                  style: 2,
                  type: 2,
                  custom_id: `kuma_mg_opt_18_${idx}_${ts}`,
                  emoji: em,
                })),
                inviteBotButton,
              ],
            },
          ],
        }],
      };
    }
    case 19: { // ทายจังหวัดไทย (CV2 Section + คำใบ้สุ่ม + พิมพ์ตอบ)
      const categoryLabel = questionData.category || 'ประเทศไทย';
      const headerContent = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายจังหวัดไทย 𓂃 \`__\n# 📍 ${questionData.wordOrQuestion}\n-# - หมวดหมู่: ${categoryLabel} • พิมพ์ชื่อจังหวัดตอบได้เลย`;
      const headerComponent = skipCost > 0
        ? {
            type: 9,
            components: [{ type: 10, content: headerContent }],
            accessory: {
              style: 4,
              type: 2,
              custom_id: `kuma_mg_skip:19`,
              label: 'ข้าม',
            },
          }
        : { type: 10, content: headerContent };

      return {
        flags: FLAG_V2,
        components: [{
          type: 17,
          components: [
            headerComponent,
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 1,
                  type: 2,
                  custom_id: `kuma_mg_reward_info_19`,
                  label: `︲รางวัล +${rewardPoints}`,
                  disabled: true,
                  emoji: { id: '1548976664090779650', name: 'strawberryv2', animated: false },
                },
                inviteBotButton,
              ],
            },
          ],
        }],
      };
    }
    case 20: { // ทายสีจากการผสม (Canvas 800x300 + ปุ่มอีโมจิ 1/2/3)
      const headerContent = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายสีจากการผสม 𓂃 \`__`;
      const headerComponent = skipCost > 0
        ? {
            type: 9,
            components: [{ type: 10, content: headerContent }],
            accessory: {
              style: 4,
              type: 2,
              custom_id: `kuma_mg_skip:20`,
              label: 'ข้าม',
            },
          }
        : { type: 10, content: headerContent };

      const numEmojis = [
        { id: '1585624248519491746', name: '99034one', animated: false },
        { id: '1585624267691794562', name: '32475two', animated: false },
        { id: '1585624289078415430', name: '17611three', animated: false },
      ];
      const ts = Date.now();
      return {
        flags: FLAG_V2,
        components: [{
          type: 17,
          components: [
            headerComponent,
            { type: 12, items: [{ media: { url: 'attachment://color_mix.png' } }] },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 1,
                  type: 2,
                  custom_id: `kuma_mg_reward_info_20`,
                  emoji: { id: '1548976664090779650', name: 'strawberryv2', animated: false },
                  label: `︲รางวัล +${rewardPoints}`,
                  disabled: true,
                },
                ...numEmojis.map((em, idx) => ({
                  style: 2,
                  type: 2,
                  custom_id: `kuma_mg_opt_20_${idx}_${ts}`,
                  emoji: em,
                })),
                inviteBotButton,
              ],
            },
          ],
        }],
      };
    }
  }

  const headerComponent = skipCost > 0
    ? {
        type: 9,
        components: [{ type: 10, content: contentText }],
        accessory: {
          style: 4,
          type: 2,
          custom_id: `kuma_mg_skip:${gameId}`,
          label: 'ข้าม',
        },
      }
    : { type: 10, content: contentText };

  const containerComponents = [headerComponent];

  // Media Component อยู่ใต้หัวข้อ (สำหรับเกม 6, 7, 13, 15)
  if (mediaItem) {
    if (mediaItem.type === 13) {
      containerComponents.push(mediaItem);
    } else {
      containerComponents.push({ type: 12, items: [mediaItem] });
    }
  }

  containerComponents.push({ type: 14, spacing: 1, divider: false });

  // Choice Buttons (สำหรับเกม 8, 9, 10, 12, 13, 15, 16)
  if ([8, 9, 10, 12, 13, 15, 16].includes(gameId) && Array.isArray(questionData.options) && questionData.options.length > 0) {
    let buttonComponents = [];
    if (gameId === 15 || gameId === 16) {
      const choiceStyles = [1, 4, 3];
      buttonComponents = questionData.options.map((optionLabel, idx) => ({
        style: choiceStyles[idx % choiceStyles.length],
        type: 2,
        label: String(optionLabel || ' ').slice(0, 80),
        custom_id: `kuma_mg_opt_${gameId}_${idx}_${Date.now()}`,
      }));
    } else if (gameId === 12) {
      buttonComponents = questionData.options.map((optionLabel, idx) => {
        const isTrueBtn = String(optionLabel).trim() === 'จริง';
        return {
          style: isTrueBtn ? 3 : 4,
          type: 2,
          label: String(optionLabel || ' ').slice(0, 80),
          custom_id: `kuma_mg_opt_${gameId}_${idx}_${Date.now()}`,
        };
      });
    } else if (gameId === 13) {
      buttonComponents = questionData.options.map((optionLabel, idx) => ({
        style: 1,
        type: 2,
        label: String(optionLabel || ' ').slice(0, 80),
        custom_id: `kuma_mg_sb_${gameId}_${idx}_${Date.now()}`,
      }));
    } else {
      const choiceStyles = [1, 4, 3, 2];
      buttonComponents = questionData.options.map((optionLabel, idx) => ({
        style: choiceStyles[idx % choiceStyles.length],
        type: 2,
        label: String(optionLabel || ' ').slice(0, 80),
        custom_id: `kuma_mg_opt_${gameId}_${idx}_${Date.now()}`,
      }));
    }

    for (let i = 0; i < buttonComponents.length; i += 5) {
      containerComponents.push({
        type: 1,
        components: buttonComponents.slice(i, i + 5),
      });
    }
  }

  // Footer ActionRow (มาตรฐานเดียวกับเกม 18–20: รางวัล + เชิญบอทฟรี)
  containerComponents.push({
    type: 1,
    components: [rewardInfoButton, inviteBotButton],
  });

  // ปิดท้าย Container อย่างสะอาด ไร้ Trailing Separator
  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: containerComponents,
    }],
  };
}

const buildAkariGamePayload = buildKumaGamePayload;

/**
 * สร้าง Component V2 Payload เมื่อมีผู้ชนะ ถอดแบบจากบอทหลัก 100%
 */
function buildKumaWinnerPayload(gameId, questionData, winnerDisplayName, rewardPoints = 10, isPremium = true) {
  const BEAR_EMOJI_STR = '<a:bearface:1578424936374992998>';
  const inviteBotButton = {
    type: 2,
    style: 5,
    label: '︲เชิญบอทฟรี',
    emoji: {
      id: '1578903645888708818',
      name: '19097stary',
      animated: true,
    },
    url: 'https://discord.com/oauth2/authorize?client_id=1538896195253178409',
  };

  const titleMap = {
    1: 'เกมเติมคำศัพท์ (ไทย)',
    2: 'เกมเติมคำศัพท์ (อังกฤษ)',
    3: 'สุ่มโจทย์คณิตฯ',
    4: 'ทายคำจากคำใบ้',
    5: 'ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ)',
    6: 'พิมพ์คำต่อไปนี้ (ไทย)',
    7: 'พิมพ์คำต่อไปนี้ (อังกฤษ)',
    8: 'ทายคำแปลภาษาอังกฤษ',
    9: 'ทายคำแปลภาษาไทย',
    10: 'เกมต่อคำ',
    11: 'ฟังเสียงแล้วพิมพ์ตอบ (ไทย)',
    12: 'จริงหรือเท็จ',
    13: 'เรียงประโยคภาษาอังกฤษ',
    15: 'ธงในรูปนี้คือประเทศอะไร?',
    16: 'นับจำนวนอีโมจิ',
    17: 'แก้สมการ & ลำดับคณิต',
    18: 'สำนวนไทย & สุภาษิต',
    19: 'ทายจังหวัดไทย',
    20: 'ทายสีจากการผสม',
  };
  const titleText = titleMap[gameId] || `มินิเกม #${gameId}`;

  let contentText = '';
  if (gameId === 10) {
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion || ''}${questionData.answer}`;
  } else if (gameId === 11 || gameId === 12) {
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion || ''}\n` +
      `-# เฉลย: ${questionData.answer}`;
  } else if (gameId === 13) {
    const template = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : '') || '';
    const correctWords = questionData.correctWords || String(questionData.answer || '').split(/[,|]/).map((s) => s.trim());
    let fullSentence = template;
    correctWords.forEach((word, idx) => {
      fullSentence = fullSentence.replace(new RegExp(`\\{${idx + 1}\\}`, 'g'), `**${word}**`);
    });
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion}\n` +
      `> 🔤 ${fullSentence}`;
  } else if (gameId === 15) {
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ธงในรูปนี้คือประเทศอะไร? 𓂃 \`__\n` +
      `# 🏳️ ธงนี้คือประเทศ: ${questionData.answer}\n` +
      `- ***Tips ʕ≧ᴥ≦ʔ** เลือกทายชื่อประเทศจากภาพธงด้านบน ใครตอบถูกคนแรกชนะ!*`;
  } else if (gameId === 16) {
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ นับจำนวนอีโมจิ 𓂃 \`__\n` +
      `- ***Tips ʕ≧ᴥ≦ʔ** ดูตารางอีโมจิด้านล่าง แล้วนับจำนวนของอีโมจิเป้าหมาย ใครตอบถูกคนแรกชนะ!*`;
    if (questionData.wordOrQuestion) {
      const winnerWordOrQuestion = questionData.wordOrQuestion.includes('=')
        ? questionData.wordOrQuestion
        : questionData.wordOrQuestion.replace(
          /(> \*\*เป้าหมายที่ต้องนับ:\*\* [^\n]+)/,
          `$1 = ${questionData.answer}`
        );
      contentText += `\n${winnerWordOrQuestion}`;
    }
  } else if (gameId === 18) {
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ สำนวนไทย & สุภาษิต 𓂃 \`__\n` +
      `# " ${questionData.wordOrQuestion || ''} "\n` +
      `-# เฉลย: ${questionData.answer || ''}`;
  } else if (gameId === 19) {
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายจังหวัดไทย 𓂃 \`__\n` +
      `# 📍 เฉลย: จังหวัด${questionData.answer || ''}\n` +
      `-# คำใบ้: ${questionData.wordOrQuestion || ''}`;
  } else if (gameId === 20) {
    const colorLabel = questionData.colorName ? `${questionData.colorName} (ข้อ ${questionData.answer})` : `ข้อ ${questionData.answer}`;
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายสีจากการผสม 𓂃 \`__\n` +
      `# 🎨 เฉลย: ${colorLabel}`;
  } else {
    contentText = `### ${BEAR_EMOJI_STR}︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion || ''} = ${questionData.answer}`;
  }

  const winnerBtnLabel = `@${winnerDisplayName} ตอบถูก (+${rewardPoints} แต้ม)`.slice(0, 80);

  const winnerContainer = [
    { type: 10, content: contentText },
  ];

  const flagUrl = questionData.imageUrl || questionData.flagUrl;
  if (gameId === 15 && flagUrl) {
    winnerContainer.push({
      type: 12,
      items: [{ media: { url: flagUrl } }],
    });
  }

  const winnerButtons = [
    {
      style: 3,
      type: 2,
      label: winnerBtnLabel,
      custom_id: `kuma_mg_winner_disabled_${Date.now()}`,
      disabled: true,
    },
    inviteBotButton,
  ];

  winnerContainer.push({ type: 14, spacing: 1, divider: false });
  winnerContainer.push({
    type: 1,
    components: winnerButtons,
  });

  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: winnerContainer,
    }],
  };
}

const buildAkariWinnerPayload = buildKumaWinnerPayload;

// ─── สปอว์นคำถาม (Spawn Question) ───────────────────────────────────

async function spawnQuestion(client, channel, gameId, guildId, supabase, _ttsRetryCount = 0) {
  const numGameId = Number(gameId);
  if (!channel || channel.deleted) return null;
  if (DISABLED_MINIGAME_IDS.includes(numGameId)) return null;
  if (isExcludedGuild(guildId)) return null;

  // ตรวจสอบสิทธิ์ของบอทในช่องปลายทางก่อนดำเนินการใดๆ (รองรับทั้ง Text Channel และ Thread/Forum Post)
  const isThread = typeof channel.isThread === "function" && channel.isThread();
  if (isThread && channel.archived) {
    await channel.setArchived(false).catch(() => {});
  }
  const botMember = channel.guild?.members?.me || (channel.client?.user ? channel.guild?.members?.cache?.get(channel.client.user.id) : null);
  const permissions = channel.permissionsFor?.(botMember || client?.user);
  if (permissions) {
    const sendPerm = isThread ? PermissionFlagsBits.SendMessagesInThreads : PermissionFlagsBits.SendMessages;
    const hasView = permissions.has(PermissionFlagsBits.ViewChannel);
    const hasSend = permissions.has(sendPerm);
    const hasEmbed = permissions.has(PermissionFlagsBits.EmbedLinks);
    if (!hasView || !hasSend || !hasEmbed) {
      const missing = [];
      if (!hasView) missing.push("ViewChannel");
      if (!hasSend) missing.push(isThread ? "SendMessagesInThreads" : "SendMessages");
      if (!hasEmbed) missing.push("EmbedLinks");
      console.warn(
        `[kuma-minigames] ⚠️ ข้ามการสปอว์นโจทย์เกม #${gameId} บนห้อง #${channel.name || channel.id} (Guild ${guildId}): บอทขาดสิทธิ์ ${missing.join(", ")}`
      );
      return null;
    }
  }

  // ตรวจสอบสิทธิ์การใช้งานตามระดับสมาชิก (Freemium & Quota Guard)
  const access = await validateGameAccess(guildId, gameId, supabase);
  if (!access.allowed) {
    console.log(
      `[kuma-minigames] 🔒 ข้ามการสปอว์นโจทย์เกม #${gameId} บน Guild ${guildId} (${access.reason})`
    );
    try {
      await channel.send({
        flags: FLAG_V2,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content:
                  "## <:lowwarning:1548772721679278180>︲__` 𝖶𝖺𝗋𝗇𝗂𝗇𝗀  ₊ พักการส่งโจทย์ชั่วคราว 𓂃 `__\n" +
                  "# เซิร์ฟเวอร์นี้ใช้งานเกินโควตาฟรี หรือเกมนี้สำหรับ Premium เท่านั้น\n" +
                  `> 📦⠀**แผนปัจจุบัน:** Standard (ฟรี - สูงสุด ${FREE_QUOTA_LIMIT} เกมทั่วไป)\n` +
                  "> 💡⠀**วิธีดำเนินการ:** แอดมินสามารถใช้ `/ตั้งค่าเกม` เพื่อปรับเปลี่ยนเกม หรือติดต่อผู้พัฒนาเพื่ออัปเกรด Premium ครับ\n\n" +
                  "-# <<< ข้อมูลคะแนนและประวัติห้องยังคงปลอดภัยครบถ้วนครับ >>>",
              },
              {
                type: 14,
                spacing: 2,
              },
              {
                type: 1,
                components: [
                  {
                    type: 2,
                    style: 5,
                    label: "︲ติดต่อผู้พัฒนา",
                    emoji: {
                      id: "1212856675053346897",
                      name: "bearcafe_star",
                      animated: false,
                    },
                    url: "https://discord.gg/K6EZkuHfQC",
                  },
                ],
              },
            ],
          },
        ],
      });
    } catch (_) {}
    return null;
  }

  const settingsMap = await getTenantSettings(supabase, guildId);
  const gameSettings = settingsMap[gameId];
  if (!gameSettings || gameSettings.enabled === false) {
    console.log(
      `[kuma-minigames] ⏭️ ข้ามการสปอว์นโจทย์เกม #${gameId} บน Guild ${guildId} (สถานะ: ปิดใช้งาน)`
    );
    return null;
  }

  if (channel?.id) knownBoundChannels.set(channel.id, { guildId, gameId: Number(gameId) });
  const sessionKey = `${guildId}:${channel.id}`;
  // ส่งคำขอโจทย์ไปยัง minigame_questions บน Main Supabase
  const questionObj = await getNextQuestion(supabase, gameId, gameSettings, { tableName: 'minigame_questions' });
  if (!questionObj) return null;

  const rawAnswer = String(questionObj.answer).trim();
  let wordOrQuestion = String(questionObj.word_or_question || questionObj.wordOrQuestion || '').trim();
  let ttsBuffer = null;

  if (gameId === 1 || gameId === 2) {
    if (gameId === 1 && questionObj.pre_validated_mask) {
      wordOrQuestion = questionObj.pre_validated_mask;
    } else {
      const maskedObj = maskWord(rawAnswer, gameId === 1);
      wordOrQuestion = typeof maskedObj === 'object' ? maskedObj.maskedStr : String(maskedObj);
    }
  } else if (gameId === 5) {
    ttsBuffer = await getTTSAudioBuffer(rawAnswer, 'en');
  } else if (gameId === 11) {
    ttsBuffer = await getTTSAudioBuffer(rawAnswer, 'th');
  }

  // ป้องกันกรณี Google TTS ล้มเหลวสำหรับเกมฟังเสียง (เกม 5 และ 11)
  // หากไม่มีไฟล์เสียง จะไม่ส่งการ์ดโจทย์ที่ไร้เสียง แต่จะหน่วงเวลา 5 วินาทีแล้วลองสปอว์นข้อใหม่ (สูงสุด 1 ครั้ง และเช็กว่าห้องยังผูกเกมอยู่)
  if ((gameId === 5 || gameId === 11) && !ttsBuffer) {
    if (_ttsRetryCount >= 1) {
      console.warn(`[kuma-minigames] ⚠️ TTS buffer generation failed twice for Game ${gameId} on ${channel.id}. Skipping retry.`);
      return null;
    }
    console.warn(`[kuma-minigames] ⚠️ TTS buffer generation failed for Game ${gameId} ("${rawAnswer}"). Rescheduling spawn in 5s...`);
    setTimeout(async () => {
      try {
        if (!channel || channel.deleted) return;
        if (supabase) {
          const { data: bound } = await supabase
            .from("tenant_minigame_channels")
            .select("channel_id")
            .eq("guild_id", guildId)
            .eq("channel_id", channel.id)
            .maybeSingle();
          if (!bound) return;
        }
        await spawnQuestion(client, channel, gameId, guildId, supabase, _ttsRetryCount + 1);
      } catch (_) {}
    }, 5000);
    return null;
  }

  const isPremium = access.plan === 'premium';
  // ค่าเริ่มต้นแต้มมินิเกม: Standard = 10 คงที่, Premium = สุ่มช่วง Min-Max (ค่าเริ่มต้น 10-15)
  let pointsPerWin = 10;
  if (isPremium) {
    const minPts =
      typeof gameSettings.points_per_win === 'number' && gameSettings.points_per_win > 0
        ? gameSettings.points_per_win
        : 10;
    const maxPts =
      typeof gameSettings.points_per_win_max === 'number' && gameSettings.points_per_win_max >= minPts
        ? gameSettings.points_per_win_max
        : minPts;
    pointsPerWin = maxPts > minPts
      ? Math.floor(Math.random() * (maxPts - minPts + 1)) + minPts
      : minPts;
  } else {
    pointsPerWin = 10;
  }

  const questionData = {
    wordOrQuestion,
    answer: rawAnswer,
    category: questionObj.category,
    difficulty: questionObj.difficulty,
    hints: questionObj.hints,
    options: questionObj.options,
    englishTemplate: questionObj.englishTemplate,
    correctWords: questionObj.correctWords,
    imageUrl: questionObj.imageUrl || questionObj.flagUrl,
    flagUrl: questionObj.flagUrl || questionObj.imageUrl,
    countryCode: questionObj.countryCode,
    sources: questionObj.sources,
    choices: questionObj.choices,
    colorName: questionObj.colorName,
    colorHex: questionObj.colorHex,
    rewardPoints: pointsPerWin,
  };

  let skipCost = 10;
  try {
    const { getTenantPenaltyConfig } = require('../commands/minigamesCommands');
    const penaltyCfg = await getTenantPenaltyConfig(supabase, guildId);
    if (typeof penaltyCfg?.skipCost === 'number') {
      skipCost = penaltyCfg.skipCost;
    }
  } catch {}

  const payload = buildKumaGamePayload(gameId, questionData, pointsPerWin, isPremium, skipCost);

  const attachments = [];
  if (gameId === 6 || gameId === 7) {
    try {
      const buffer = await createTextImageBuffer(wordOrQuestion);
      attachments.push(new AttachmentBuilder(buffer, { name: 'text_image.png' }));
    } catch (imgErr) {
      console.error(`[kuma-minigames] Text image buffer create error:`, imgErr.message);
    }
  } else if (gameId === 13) {
    try {
      const template = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : questionData.hints) || '';
      const buffer = await createSentenceBuilderImageBuffer(wordOrQuestion, template);
      attachments.push(new AttachmentBuilder(buffer, { name: 'sentence_card.png' }));
    } catch (imgErr) {
      console.error(`[kuma-minigames] Sentence builder image buffer error:`, imgErr.message);
    }
  } else if (gameId === 20) {
    try {
      const buffer = await createColorMixImageBuffer(questionData.sources || [], questionData.choices || []);
      attachments.push(new AttachmentBuilder(buffer, { name: 'color_mix.png' }));
    } catch (imgErr) {
      console.error(`[kuma-minigames] Color mix image buffer error:`, imgErr.message);
    }
  }

  let sentAudioMsg = null;
  if (ttsBuffer) {
    try {
      const audioFile = new AttachmentBuilder(ttsBuffer, { name: 'audio.mp3' });
      sentAudioMsg = await channel.send({ files: [audioFile] });
      questionData.audioMessageId = sentAudioMsg.id;
    } catch (audioErr) {
      console.error(`[kuma-minigames] TTS audio send error for Game ${gameId}:`, audioErr.message);
      // ห้ามส่งการ์ดโจทย์เสียงหากส่งไฟล์เสียงไม่สำเร็จ
      return null;
    }
  }

  let sentMsg = null;
  try {
    if (!channel || channel.deleted) {
      activeTenantSessions.delete(sessionKey);
      if (supabase) {
        try {
          await supabase.from("tenant_minigame_channels").delete().eq("channel_id", channel?.id || "");
        } catch (_) {}
      }
      return null;
    }
    sentMsg = await channel.send({ ...payload, files: attachments });
  } catch (sendErr) {
    if (sentAudioMsg) {
      sentAudioMsg.delete().catch(() => {});
    }
    if (sendErr.code === 10003 || sendErr.code === 50001 || sendErr.message?.includes("Unknown Channel")) {
      console.log(`[kuma-minigames] 🧹 ตรวจพบช่องมินิเกม #${gameId} ถูกลบใน Discord (${channel?.id}) — ล้างข้อมูลออกจากระบบให้อัตโนมัติ`);
      activeTenantSessions.delete(sessionKey);
      if (supabase) {
        try {
          await supabase.from("tenant_minigame_channels").delete().eq("channel_id", channel.id);
        } catch (_) {}
      }
    } else if (sendErr.code === 50013 || sendErr.message?.includes("Missing Permissions")) {
      console.warn(`[kuma-minigames] ⚠️ บอทไม่มีสิทธิ์ส่งข้อความในห้อง #${channel?.name || channel?.id} (Game #${gameId}) — ขาดสิทธิ์ SendMessages หรือ EmbedLinks`);
    } else {
      console.error(`[kuma-minigames] Send game payload error for Game ${gameId}:`, sendErr.message);
    }
    return null;
  }

  const session = {
    guildId,
    gameId,
    questionObj,
    questionData,
    answer: rawAnswer.toLowerCase(),
    displayAnswer: rawAnswer,
    hintStep: 0,
    messageId: sentMsg.id,
    channelId: channel.id,
    isPremium,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
  };

  activeTenantSessions.set(sessionKey, session);

  if (supabase) {
    try {
      const { error: upsertErr } = await supabase.from('tenant_minigame_active_sessions').upsert(
        {
          guild_id: guildId,
          channel_id: channel.id,
          game_id: gameId,
          session_data: session,
          created_at: new Date().toISOString(),
        },
        { onConflict: 'guild_id,channel_id' }
      );
      if (upsertErr) {
        console.warn(`[kuma-minigames] ⚠️ บันทึกเซสชันลง DB ไม่สำเร็จ (${sessionKey}):`, upsertErr.message);
      }
    } catch (upsertEx) {
      console.warn(`[kuma-minigames] ⚠️ บันทึกเซสชันลง DB เกิดข้อยกเว้น (${sessionKey}):`, upsertEx.message);
    }
  }

  return session;
}

/**
 * ฟื้นฟูเซสชันเดิมตอนบอทรีสตาร์ต (Smart Restoration)
 * @param {import('discord.js').Client} client
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {object} [options]
 * @param {boolean} [options.isDev]
 */
async function restoreTenantChannelsOnStartup(client, supabase, options = {}) {
  if (!supabase || !client) return;

  const isDev = Boolean(options.isDev);
  const devGuildId = process.env.DEV_GUILD_ID || "1493110432347459627";

  try {
    // 1. โหลดรายชื่อห้องเกมทั้งหมดแบบ Paginated (ปลดล็อกเพดาน 1,000 แถว)
    const channels = await fetchAllPaginated((from, to) =>
      supabase
        .from('tenant_minigame_channels')
        .select('guild_id, game_id, channel_id, created_at')
        .order('created_at', { ascending: true })
        .order('channel_id', { ascending: true })
        .range(from, to)
    );

    const activeGuildIds = new Set(client.guilds.cache.keys());
    const validChannelKeys = new Set();
    const byGuild = new Map();

    if (channels.length > 0) {
      const cacheExpiry = Date.now() + CHANNELS_CACHE_TTL_MS;
      for (const ch of channels) {
        if (!ch?.guild_id || !ch?.channel_id) continue;
        if (isExcludedGuild(ch.guild_id)) continue;
        if (isDev && ch.guild_id !== devGuildId) continue;
        // ข้ามเซิร์ฟเวอร์ที่บอทไม่ได้อยู่แล้ว (ลดโหลด RAM และ API)
        if (activeGuildIds.size > 0 && !activeGuildIds.has(ch.guild_id)) continue;

        knownBoundChannels.set(ch.channel_id, { guildId: ch.guild_id, gameId: Number(ch.game_id) });
        validChannelKeys.add(`${ch.guild_id}:${ch.channel_id}`);
        if (!byGuild.has(ch.guild_id)) byGuild.set(ch.guild_id, []);
        byGuild.get(ch.guild_id).push({ game_id: ch.game_id, created_at: ch.created_at });
      }
      for (const [gId, list] of byGuild.entries()) {
        guildChannelsCache.set(gId, { data: list, expiresAt: cacheExpiry });
      }
      await preloadEntitlements(supabase, [...byGuild.keys()]);
    }
    hasLoadedBoundChannels = true;

    // 2. โหลดเฉพาะ Hot Sessions (ที่มีการเล่นใน 7 วันล่าสุด) แบบ Paginated เข้า RAM
    // ส่วนห้องที่เงียบเกิน 7 วันจะถูกปลุกอัตโนมัติแบบ Lazy-Load ทันทีที่มีคนกดปุ่มหรือพิมพ์ตอบ
    const hotCutoffIso = new Date(Date.now() - HOT_SESSION_WINDOW_MS).toISOString();
    const dbSessions = await fetchAllPaginated((from, to) =>
      supabase
        .from('tenant_minigame_active_sessions')
        .select('guild_id, channel_id, game_id, session_data, created_at')
        .gte('created_at', hotCutoffIso)
        .order('created_at', { ascending: false })
        .range(from, to)
    );

    for (const row of dbSessions) {
      if (!row?.guild_id || !row?.channel_id || !row?.session_data) continue;
      const sessionKey = `${row.guild_id}:${row.channel_id}`;
      if (!validChannelKeys.has(sessionKey)) continue;

      let sessionData = row.session_data;
      if (typeof sessionData === 'string') {
        try { sessionData = JSON.parse(sessionData); } catch (_) { sessionData = null; }
      }
      const hasAnswer = sessionData && String(sessionData?.answer || sessionData?.displayAnswer || '').trim() !== '';
      if (!hasAnswer) continue;

      const planInfo = await getTenantPlan(row.guild_id, supabase);
      sessionData.isPremium = planInfo.isPremium;
      sessionData.lastActivityAt = row.created_at ? new Date(row.created_at).getTime() : Date.now();
      activeTenantSessions.set(sessionKey, sessionData);
    }

    console.log(
      `[kuma-minigames] ⚡ Cold Boot สำเร็จ: โหลด ${knownBoundChannels.size} ห้องเกม (${byGuild.size} กิลด์ที่ออนไลน์) ` +
      `และ ${activeTenantSessions.size} Hot Sessions เข้า RAM (ห้องที่เงียบจะ Lazy-Load อัตโนมัติเมื่อมีคนเล่น)`
    );
  } catch (err) {
    console.error('[kuma-minigames] Startup restoration error:', err.message);
  }
}

// ─── Setup Event Listeners ─────────────────────────────────────────────

let scoreFlushTimer = null;
let idleEvictTimer = null;

function setupKumaMinigames(client, supabase, options = {}) {
  if (supabase && !scoreFlushTimer) {
    scoreFlushTimer = setInterval(() => {
      flushAllTenantPoints(supabase).catch((err) =>
        console.error('[kuma-minigames] Periodic flushAllTenantPoints error:', err.message)
      );
    }, 60000);
    if (typeof scoreFlushTimer.unref === 'function') {
      scoreFlushTimer.unref();
    }
  }

  if (!idleEvictTimer) {
    idleEvictTimer = setInterval(() => {
      evictIdleSessionsFromRam();
    }, 30 * 60 * 1000);
    if (typeof idleEvictTimer.unref === 'function') {
      idleEvictTimer.unref();
    }
  }

  const onReady = async () => {
    await restoreTenantChannelsOnStartup(client, supabase, options);
  };

  if (client.isReady && typeof client.isReady === 'function' && client.isReady()) {
    onReady();
  } else {
    client.once('clientReady', onReady);
  }

  // ── Event listener: ดักฟังเมื่อมีการลบช่องใน Discord (Channel Delete Self-Healing) ──
  client.on('channelDelete', async (channel) => {
    if (!channel || !channel.guild) return;
    const guildId = channel.guild.id;
    const sessionKey = `${guildId}:${channel.id}`;

    // ข้ามการยิง DELETE ไป Supabase หากทราบแน่นอนว่าไม่ใช่ห้องมินิเกมที่ผูกไว้
    if (hasLoadedBoundChannels && !activeTenantSessions.has(sessionKey) && !knownBoundChannels.has(channel.id)) {
      return;
    }
    knownBoundChannels.delete(channel.id);
    guildChannelsCache.delete(guildId);

    if (activeTenantSessions.has(sessionKey)) {
      activeTenantSessions.delete(sessionKey);
      console.log(`[kuma-minigames] 🧹 [channelDelete] ลบ RAM Session ของช่องมินิเกม (${channel.id}) เรียบร้อยแล้ว`);
    }
    for (const k of userSentenceProgress.keys()) {
      if (k.startsWith(`${channel.id}:`)) {
        userSentenceProgress.delete(k);
      }
    }

    if (supabase) {
      try {
        await supabase
          .from('tenant_minigame_active_sessions')
          .delete()
          .eq('guild_id', guildId)
          .eq('channel_id', channel.id);

        const { data } = await supabase
          .from('tenant_minigame_channels')
          .delete()
          .eq('guild_id', guildId)
          .eq('channel_id', channel.id)
          .select('game_id');

        if (data && data.length > 0) {
          for (const row of data) {
            await supabase
              .from('tenant_minigame_settings')
              .delete()
              .eq('guild_id', guildId)
              .eq('game_id', row.game_id);
          }
          invalidateSettingsCache(guildId);
          console.log(`[kuma-minigames] 🧹 [channelDelete] ล้างข้อมูลช่องที่ถูกลบออกจาก Supabase DB เรียบร้อยแล้ว (Guild: ${guildId}, Channel: ${channel.id})`);
        }
      } catch (err) {
        console.error(`[kuma-minigames] DB channelDelete cleanup error:`, err.message);
      }
    }
  });

  // ── Message handler: ตรวจคำตอบเกมพิมพ์ตอบ พร้อม Concurrency Guard ───
  client.on('messageCreate', async (message) => {
    if (!message.guild || message.author.bot) return;

    const guildId = message.guild.id;
    const sessionKey = `${guildId}:${message.channel.id}`;
    let session = activeTenantSessions.get(sessionKey);
    if (!session) {
      const boundInfo = knownBoundChannels.get(message.channel.id);
      if (!boundInfo || [8, 9, 10, 12, 13, 15, 16].includes(boundInfo.gameId)) return;
      session = await ensureSessionLoaded(guildId, message.channel.id, supabase);
      if (!session) {
        if (!processingChannels.has(sessionKey)) {
          processingChannels.add(sessionKey);
          try {
            const access = await validateGameAccess(guildId, boundInfo.gameId, supabase);
            if (access.allowed) {
              await spawnQuestion(client, message.channel, boundInfo.gameId, guildId, supabase);
            }
          } finally {
            processingChannels.delete(sessionKey);
          }
        }
        return;
      }
    }
    session.lastActivityAt = Date.now();

    // ข้ามเกมที่ตอบด้วยปุ่ม (เกม 8, 9, 10, 12, 13, 15, 16, 18, 20)
    if ([8, 9, 10, 12, 13, 15, 16, 18, 20].includes(session.gameId)) return;

    const userText = message.content.trim();
    if (!userText) return;

    const answerStr = String(session.answer || session.displayAnswer || '').trim();
    if (!answerStr) {
      console.warn(`[kuma-minigames] ⚠️ Session for Game ${session.gameId} (${message.channel.id}) missing answer. Auto-healing with fresh question...`);
      spawnQuestion(client, message.channel, session.gameId, guildId, supabase).catch(() => {});
      return;
    }

    const isThaiGame = session.gameId === 1 || session.gameId === 4 || session.gameId === 6 || session.gameId === 11;
    const isCorrect = session.gameId === 19
      ? normalizeThaiProvinceName(userText) === normalizeThaiProvinceName(session.displayAnswer || session.answer || '')
      : isThaiGame
        ? userText.trim() === String(session.displayAnswer || '').trim()
        : userText.trim().toLowerCase() === String(session.answer || '').trim().toLowerCase();

    const userId = message.author.id;

    // ── Global Wrong Cooldown Check ─────────────────────────────────
    const cooldownCheck = checkUserWrongCooldown(userId);
    if (cooldownCheck.inCooldown) {
      message.delete().catch(() => {});
      message.channel.send({
        content: `${message.author} ⏳ คุณกำลังติดคูลดาวน์จากการตอบผิด กรุณารออีก <t:${cooldownCheck.expireTs}:R> ก่อนพิมพ์ใหม่นะครับ`
      }).then((warnMsg) => {
        setTimeout(() => warnMsg.delete().catch(() => {}), 5000);
      }).catch(() => {});
      return;
    }

    // หากรอบนี้กำลังประมวลผลผู้ชนะอยู่ ไม่ต้องหักแต้ม/ปรับ cooldown ผู้ที่ตอบช้ากว่า
    if (processingChannels.has(sessionKey)) {
      if (!isCorrect) message.delete().catch(() => {});
      return;
    }

    // ── Cross-Channel Feasibility Guard ─────────────────────────────
    const feasibility = checkCrossChannelFeasibility(userId, message.channel.id, session.gameId);
    if (!feasibility.allowed) {
      message.delete().catch(() => {});
      if (feasibility.reason === 'CROSS_CHANNEL_TOO_FAST') {
        console.log(`[kuma-minigames] 🛡️ Blocked concurrent attempt by User: ${message.author.tag || message.author.username} (${userId}) (from Game ${feasibility.fromGameId} to Game ${feasibility.toGameId} in ${feasibility.elapsed}ms, required >= ${feasibility.requiredMs}ms)`);
      }
      return;
    }

    recordUserAction(userId, message.channel.id, session.gameId);

    if (!isCorrect) {
      // ป้องกันการหักแต้มซ้อนจากการพิมพ์ตอบผิดรัวๆ ในระดับ ms ก่อน await DB เสร็จ
      if (userWrongPenaltyLock.has(userId) || checkUserWrongCooldown(userId).inCooldown) {
        message.delete().catch(() => {});
        return;
      }
      userWrongPenaltyLock.add(userId);
      // ❌ ตอบผิด: ลบข้อความผิดทิ้ง, หักแต้ม, ติดคูลดาวน์ และส่งข้อความเตือน Component V2
      message.delete().catch(() => {});

      try {
        const planInfo = await getTenantPlan(guildId, supabase);
        const isPremium = planInfo.isPremium;

        let penaltyConfig = { cooldownMs: 10000, penaltyTemplate: '' };
        try {
          const { getTenantPenaltyConfig } = require('../commands/minigamesCommands');
          penaltyConfig = await getTenantPenaltyConfig(supabase, guildId);
        } catch (e) {
          console.warn('[kuma-minigames] Error getting penalty config:', e.message);
        }

        const cooldownMs = penaltyConfig.cooldownMs || 10000;
        const endTs = Math.ceil((Date.now() + cooldownMs) / 1000);
        userWrongCooldowns.set(userId, Date.now() + cooldownMs);

        const penalty = isPremium ? (Math.floor(Math.random() * 11) + 5) : 10;
        bufferTenantPoints(guildId, userId, -penalty, 0);
        trackGameWrong(session.gameId, message.guild, userId);

        let currencyEmoji = '<:strawberryv2:1548976664090779650>';
        try {
          const { getTenantStoreConfig } = require('../store/storeEngine');
          const storeConfig = await getTenantStoreConfig(supabase, guildId);
          if (storeConfig?.currency_emoji) currencyEmoji = storeConfig.currency_emoji;
        } catch {}

        const penaltyPayload = buildKumaPenaltyPayload(
          userId,
          penalty,
          endTs,
          penaltyConfig.penaltyTemplate,
          currencyEmoji
        );

        message.channel.send(penaltyPayload).then((penaltyMsg) => {
          setTimeout(() => penaltyMsg.delete().catch(() => {}), 5000);
        }).catch(() => {});
      } finally {
        userWrongPenaltyLock.delete(userId);
      }
      return;
    }

    const planInfo = await getTenantPlan(guildId, supabase);

    if (isCorrect) {
      if (processingChannels.has(sessionKey)) return;
      processingChannels.add(sessionKey);
      userInFlightProcessing.add(userId);

      const safetyTimeout = setTimeout(() => {
        userInFlightProcessing.delete(userId);
        processingChannels.delete(sessionKey);
      }, 10000);

      try {
        // 1. แอด Reaction ด้วยอิโมจิ Custom ของ Bear Cafe (1358584609087946867) แบบเดียวกับบอทหลัก
        await message.react(CHECKMARK_EMOJI_ID).catch(() => {
          return message.react('✅').catch(() => {});
        });

        const pointsPerWin = session.questionData?.rewardPoints || 10;
        bufferTenantPoints(guildId, message.author.id, pointsPerWin, 1);
        trackGameWin(session.gameId, message.guild, message.author.id);
        recordValidMinigameWin(message.guild, message.author);

        // 2. สำหรับเกมฟังเสียง (เกม 5 และ 11): ลบการ์ด Component V2 ทิ้ง (เหลือข้อความไฟล์เสียง MP3 ไว้) แบบเดียวกับบอทหลัก
        if ((session.gameId === 5 || session.gameId === 11) && session.messageId) {
          message.channel.messages.delete(session.messageId).catch(() => {});
        }
        // 3. สำหรับเกมพิมพ์ตอบอื่นๆ (เช่น เกม 1, 2, 3, 4, 6, 7): ไม่ต้องแก้ไขการ์ดเดิม ปล่อยให้คงอยู่ตามปกติแบบเดียวกับบอทหลัก!

        activeTenantSessions.delete(sessionKey);
        if (supabase) {
          Promise.resolve(
            supabase
              .from('tenant_minigame_active_sessions')
              .delete()
              .eq('guild_id', guildId)
              .eq('channel_id', message.channel.id)
          ).catch(() => {});
        }

        await new Promise((r) => setTimeout(r, 700));
        await spawnQuestion(client, message.channel, session.gameId, guildId, supabase);
      } finally {
        clearTimeout(safetyTimeout);
        userInFlightProcessing.delete(userId);
        processingChannels.delete(sessionKey);
      }
    }
  });

  // ── Interaction handler: Choice Buttons, Hint, Skip, Leaderboard ──────
  client.on('interactionCreate', async (interaction) => {
    if ((!interaction.isButton() && !interaction.isStringSelectMenu()) || !interaction.guild) return;
    const { customId, guild, user } = interaction;
    const channelId = interaction.channel?.id || interaction.channelId;
    if (!channelId) return;

    if (!customId.startsWith('akari_mg_') && !customId.startsWith('kuma_mg_') && !customId.startsWith('mg_opt_')) return;

    const channel = interaction.channel || await guild.channels.fetch(channelId).catch(() => null);
    if (!channel) return;

    const normalizedId = customId.startsWith('akari_mg_')
      ? customId.replace('akari_mg_', 'kuma_mg_')
      : customId;

    const guildId = guild.id;
    const sessionKey = `${guildId}:${channelId}`;
    let session = activeTenantSessions.get(sessionKey);

    // ── ปุ่ม Leaderboard ──────────────────────────────────────
    if (normalizedId.startsWith('kuma_mg_top')) {
      const deferred = await safeDeferReply(interaction, { flags: MessageFlags.Ephemeral | FLAG_V2 });
      if (!deferred) return;

      try {
        const { buildLeaderboardPayload } = require('../commands/pointsCommands');
        const { getTenantStoreConfig } = require('../store/storeEngine');

        const [leaderboardList, storeConfig] = await Promise.all([
          getTenantLeaderboard(supabase, guildId, 10, false, 'points'),
          getTenantStoreConfig(supabase, guildId).catch(() => null),
        ]);

        const currencyEmoji = storeConfig?.currency_emoji || '<:strawberryv2:1548976664090779650>';
        const payload = buildLeaderboardPayload(guild, leaderboardList, 'points', currencyEmoji);

        return safeRespond(interaction, payload);
      } catch (err) {
        console.error('[kuma-minigames] Error showing leaderboard from game button:', err.message);
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: `## <:68440x:1358584606911369226>︲เกิดข้อผิดพลาดในการดึงกระดานจัดอันดับ\n> ${err.message}`,
                },
              ],
            },
          ],
        });
      }
    }

    // ── ปุ่มส่งโจทย์เกมทันที (Admin-only, เมื่อไม่พบเซสชัน) ──────
    if (normalizedId.startsWith('kuma_mg_respawn')) {
      const hasAdmin =
        interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels) ||
        interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);
      if (!hasAdmin) {
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: '### 🔒︲ไม่มีสิทธิ์ใช้งาน\n> เฉพาะแอดมินที่มีสิทธิ์ **Manage Channels** หรือ **Administrator** เท่านั้นที่สามารถส่งโจทย์เกมใหม่ได้ครับ',
                },
              ],
            },
          ],
        });
      }

      const deferred = await safeDeferReply(interaction, { flags: FLAG_V2 | MessageFlags.Ephemeral });
      if (!deferred) return;

      if (activeTenantSessions.has(sessionKey) || processingChannels.has(sessionKey)) {
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: '### ⚠️︲มีโจทย์กำลังเล่นอยู่ในช่องนี้แล้ว\n> พบเซสชันที่ยังทำงานอยู่หรือกำลังโหลดโจทย์ใหม่อยู่ครับ',
                },
              ],
            },
          ],
        });
      }

      if (!supabase) {
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: '### ❌︲ไม่พบการเชื่อมต่อฐานข้อมูล\n> ไม่สามารถตรวจสอบการตั้งค่าห้องเกมได้ในขณะนี้ครับ',
                },
              ],
            },
          ],
        });
      }

      const { data: bound, error: boundErr } = await supabase
        .from('tenant_minigame_channels')
        .select('game_id')
        .eq('guild_id', guildId)
        .eq('channel_id', channel.id)
        .maybeSingle();

      if (boundErr || !bound?.game_id) {
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: '### ⚠️︲ช่องนี้ยังไม่ได้ผูกกับมินิเกมใดๆ\n> กรุณาใช้คำสั่ง `/ตั้งค่าเกม` เพื่อผูกช่องก่อนครับ',
                },
              ],
            },
          ],
        });
      }

      const targetGameId = Number(bound.game_id);
      const access = await validateGameAccess(guildId, targetGameId, supabase);
      if (!access.allowed) {
        let reasonText = 'ไม่สามารถเปิดใช้งานเกมนี้ได้ในขณะนี้ครับ';
        if (access.reason === 'DISABLED_BY_TENANT') {
          reasonText = 'เกมนี้ถูกปิดใช้งานอยู่ กรุณาเปิดใช้งานใน `/ตั้งค่าเกม` ก่อนครับ';
        } else if (access.reason === 'PREMIUM_REQUIRED') {
          reasonText = 'เกมนี้ต้องใช้แผน **Premium** เท่านั้นครับ (ตรวจสอบสิทธิ์ได้ที่ `/พรีเมียม`)';
        } else if (access.reason === 'QUOTA_EXCEEDED') {
          reasonText = `เซิร์ฟเวอร์แผน Free เปิดใช้งานครบโควต้า **${FREE_QUOTA_LIMIT} เกม** แล้วครับ`;
        } else if (access.reason === 'TEMPORARILY_DISABLED') {
          reasonText = 'เกมนี้ถูกปิดปรับปรุงชั่วคราวครับ';
        }
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: `### 🚫︲ไม่สามารถส่งโจทย์ได้\n> ${reasonText}`,
                },
              ],
            },
          ],
        });
      }

      processingChannels.add(sessionKey);
      try {
        const spawned = await spawnQuestion(client, channel, targetGameId, guildId, supabase);
        if (!spawned) {
          return safeRespond(interaction, {
            flags: FLAG_V2 | MessageFlags.Ephemeral,
            components: [
              {
                type: 17,
                components: [
                  {
                    type: 10,
                    content: '### ⚠️︲ส่งโจทย์ไม่สำเร็จ\n> บอทอาจไม่มีสิทธิ์ส่งข้อความในช่องนี้ หรือระบบสร้างโจทย์ขัดข้องชั่วคราวครับ',
                  },
                ],
              },
            ],
          });
        }
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: '### ✅︲ส่งโจทย์เกมใหม่เรียบร้อยแล้วครับ!\n> สามารถเริ่มเล่นได้ทันทีเลยครับ 🐻',
                },
              ],
            },
          ],
        });
      } finally {
        processingChannels.delete(sessionKey);
      }
    }

    if (!session) {
      session = await ensureSessionLoaded(guildId, channel.id, supabase);
    }

    if (!session) {
      return respondKumaEphemeralSafe(
        interaction,
        {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content:
                    '### ⚠️︲ไม่พบเซสชันมินิเกมที่กำลังเล่นอยู่ในช่องนี้\n' +
                    '> โจทย์ข้อนี้อาจจบไปแล้ว หรือบอทเพิ่งรีสตาร์ทระบบครับ\n' +
                    '-# แอดมินสามารถกดปุ่มด้านล่างเพื่อส่งโจทย์เกมใหม่ได้ทันทีครับ',
                },
                { type: 14, spacing: 1, divider: false },
                {
                  type: 1,
                  components: [
                    {
                      type: 2,
                      style: 1,
                      label: '︲ส่งโจทย์เกมทันที',
                      emoji: { name: '🎮' },
                      custom_id: 'kuma_mg_respawn',
                    },
                  ],
                },
              ],
            },
          ],
        },
        false
      );
    }

    // ── ยกเลิกการข้ามโจทย์ ──────────────────────────────────────
    if (normalizedId.startsWith('kuma_mg_skip_cancel:')) {
      return safeUpdate(interaction, {
        flags: FLAG_V2 | MessageFlags.Ephemeral,
        components: [
          {
            type: 17,
            components: [
              { type: 10, content: '### ✋︲ยกเลิกการข้ามโจทย์แล้วครับ\n> ยังไม่ได้หักแต้มของคุณครับ 🐻' },
            ],
          },
        ],
      });
    }

    // ── ยืนยันการข้ามโจทย์ (หักแต้ม + เปลี่ยนโจทย์) ──────────────
    if (normalizedId.startsWith('kuma_mg_skip_confirm:')) {
      const parts = normalizedId.split(':');
      const expectedMsgId = parts[2] || null;

      if (expectedMsgId && session.messageId && expectedMsgId !== session.messageId) {
        return safeUpdate(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### ⚠️︲โจทย์ข้อนี้จบไปแล้วครับ\n> ยังไม่ได้หักแต้มของคุณนะครับ' },
              ],
            },
          ],
        });
      }

      if (processingChannels.has(sessionKey)) {
        return safeUpdate(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### ⏳︲กำลังเปลี่ยนโจทย์ข้อใหม่ครับ\n> กรุณารอสักครู่นะครับ' },
              ],
            },
          ],
        });
      }

      const lastSkipAt = channelSkipCooldowns.get(sessionKey) || 0;
      const skipCdRemainingMs = 10000 - (Date.now() - lastSkipAt);
      if (skipCdRemainingMs > 0) {
        const waitSec = Math.ceil(skipCdRemainingMs / 1000);
        return safeUpdate(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: `### ⏳︲กรุณารอสักครู่\n> สามารถกดข้ามโจทย์ได้อีกครั้งในอีก **${waitSec} วินาที** ครับ` },
              ],
            },
          ],
        });
      }

      let skipCost = 10;
      try {
        const { getTenantPenaltyConfig } = require('../commands/minigamesCommands');
        const penaltyCfg = await getTenantPenaltyConfig(supabase, guildId);
        if (typeof penaltyCfg?.skipCost === 'number') {
          skipCost = penaltyCfg.skipCost;
        }
      } catch {}

      if (skipCost <= 0) {
        return safeUpdate(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### 🚫︲เซิร์ฟเวอร์นี้ปิดใช้งานการข้ามโจทย์ครับ' },
              ],
            },
          ],
        });
      }

      let dbPoints = 0;
      if (supabase) {
        const { data: scoreRow } = await supabase
          .from('tenant_minigame_scores')
          .select('points')
          .eq('guild_id', guildId)
          .eq('user_id', user.id)
          .maybeSingle();
        dbPoints = Number(scoreRow?.points || 0);
      }
      const bufferedPts = guildScoreBuffer.get(`${guildId}:${user.id}`)?.points_accumulated || 0;
      const totalPoints = dbPoints + bufferedPts;

      if (totalPoints < skipCost) {
        return safeUpdate(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content:
                    `### <:strawberryv2:1548976664090779650>︲แต้มไม่พอสำหรับข้ามโจทย์\n` +
                    `> ต้องใช้ **${skipCost} แต้ม** แต่คุณมี **${totalPoints} แต้ม** ครับ`,
                },
              ],
            },
          ],
        });
      }

      channelSkipCooldowns.set(sessionKey, Date.now());
      processingChannels.add(sessionKey);
      try {
        bufferTenantPoints(guildId, user.id, -skipCost, 0);

        const skipperName = interaction.member?.displayName || user.username;
        const skippedAnswer = session.answer || session.questionData?.answer || '-';

        if (session.messageId) {
          channel.messages
            .fetch(session.messageId)
            .then((msg) =>
              msg.edit({
                flags: FLAG_V2,
                components: [
                  {
                    type: 17,
                    components: [
                      {
                        type: 10,
                        content:
                          `### ⏭️︲ข้ามโจทย์เรียบร้อยแล้ว\n` +
                          `> **เฉลย:** \`${skippedAnswer}\`\n` +
                          `-# ข้ามโดย **${skipperName}** (หัก ${skipCost} แต้ม)`,
                      },
                    ],
                  },
                ],
              })
            )
            .catch(() => {});
        }
        if (session.audioMessageId) {
          channel.messages.delete(session.audioMessageId).catch(() => {});
        }

        activeTenantSessions.delete(sessionKey);
        if (supabase) {
          Promise.resolve(
            supabase
              .from('tenant_minigame_active_sessions')
              .delete()
              .eq('guild_id', guildId)
              .eq('channel_id', channel.id)
          ).catch(() => {});
        }

        await safeUpdate(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: `### ⏭️︲ข้ามโจทย์เรียบร้อยแล้ว (หัก ${skipCost} แต้ม)\n> กำลังส่งโจทย์ข้อใหม่ลงในช่องครับ 🐻`,
                },
              ],
            },
          ],
        });

        await new Promise((r) => setTimeout(r, 700));
        await spawnQuestion(client, channel, session.gameId, guildId, supabase);
      } finally {
        processingChannels.delete(sessionKey);
      }
      return;
    }

    // ── ปุ่มข้ามโจทย์ ขั้นที่ 1 (เช็กแต้มก่อน -> ส่งหน้ายืนยัน) ───
    if (normalizedId.startsWith('kuma_mg_skip:')) {
      if (session.messageId && interaction.message?.id !== session.messageId) {
        return respondKumaEphemeralSafe(
          interaction,
          {
            flags: FLAG_V2 | MessageFlags.Ephemeral,
            components: [
              {
                type: 17,
                components: [
                  { type: 10, content: '### ⚠️︲โจทย์ข้อนี้จบไปแล้วครับ\n> กรุณาเล่นโจทย์ข้อล่าสุดด้านล่างนะครับ' },
                ],
              },
            ],
          },
          false
        );
      }

      if (processingChannels.has(sessionKey)) {
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### ⏳︲กำลังเปลี่ยนโจทย์ข้อใหม่ครับ\n> กรุณารอสักครู่นะครับ' },
              ],
            },
          ],
        });
      }

      const lastSkipAt = channelSkipCooldowns.get(sessionKey) || 0;
      const skipCdRemainingMs = 10000 - (Date.now() - lastSkipAt);
      if (skipCdRemainingMs > 0) {
        const waitSec = Math.ceil(skipCdRemainingMs / 1000);
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: `### ⏳︲กรุณารอสักครู่\n> สามารถกดข้ามโจทย์ได้อีกครั้งในอีก **${waitSec} วินาที** ครับ` },
              ],
            },
          ],
        });
      }

      const deferred = await safeDeferReply(interaction, { flags: FLAG_V2 | MessageFlags.Ephemeral });
      if (!deferred) return;

      let skipCost = 10;
      try {
        const { getTenantPenaltyConfig } = require('../commands/minigamesCommands');
        const penaltyCfg = await getTenantPenaltyConfig(supabase, guildId);
        if (typeof penaltyCfg?.skipCost === 'number') {
          skipCost = penaltyCfg.skipCost;
        }
      } catch {}

      if (skipCost <= 0) {
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### 🚫︲เซิร์ฟเวอร์นี้ปิดใช้งานการข้ามโจทย์ครับ' },
              ],
            },
          ],
        });
      }

      let dbPoints = 0;
      if (supabase) {
        const { data: scoreRow } = await supabase
          .from('tenant_minigame_scores')
          .select('points')
          .eq('guild_id', guildId)
          .eq('user_id', user.id)
          .maybeSingle();
        dbPoints = Number(scoreRow?.points || 0);
      }
      const bufferedPts = guildScoreBuffer.get(`${guildId}:${user.id}`)?.points_accumulated || 0;
      const totalPoints = dbPoints + bufferedPts;

      if (totalPoints < skipCost) {
        return safeRespond(interaction, {
          flags: FLAG_V2 | MessageFlags.Ephemeral,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content:
                    `### <:strawberryv2:1548976664090779650>︲แต้มไม่พอสำหรับข้ามโจทย์\n` +
                    `> ต้องใช้ **${skipCost} แต้ม** แต่คุณมี **${totalPoints} แต้ม** ครับ`,
                },
              ],
            },
          ],
        });
      }

      const remainingAfter = totalPoints - skipCost;
      return safeRespond(interaction, {
        flags: FLAG_V2 | MessageFlags.Ephemeral,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content:
                  `### ⏭️︲ยืนยันการข้ามโจทย์\n` +
                  `> ต้องการใช้ **${skipCost} แต้ม** เพื่อข้ามโจทย์ข้อนี้ใช่ไหมครับ?\n` +
                  `> - แต้มปัจจุบัน: **${totalPoints}** แต้ม\n` +
                  `> - หักค่าข้าม: **-${skipCost}** แต้ม\n` +
                  `> - คงเหลือหลังข้าม: **${remainingAfter}** แต้ม`,
              },
              { type: 14, spacing: 1, divider: false },
              {
                type: 1,
                components: [
                  {
                    type: 2,
                    style: 4,
                    label: `ยืนยัน (-${skipCost} แต้ม)`,
                    custom_id: `kuma_mg_skip_confirm:${session.gameId}:${session.messageId || ''}`,
                  },
                  {
                    type: 2,
                    style: 2,
                    label: 'ยกเลิก',
                    custom_id: `kuma_mg_skip_cancel:${session.gameId}`,
                  },
                ],
              },
            ],
          },
        ],
      });
    }

    // ── ปุ่มเรียงประโยค: เกม 13 (Sentence Builder) ───────────────
    if (normalizedId.startsWith('kuma_mg_sb_') || normalizedId.startsWith('kuma_mg_sb_reset_')) {
      const isReset = normalizedId.startsWith('kuma_mg_sb_reset_');
      const parts = normalizedId.split('_');
      // For reset: kuma_mg_sb_reset_{gameId}_{msgIdOrTs} -> parts[4] is gameId, parts[5] is msgIdOrTs
      // For choice: kuma_mg_sb_{gameId}_{choiceIndex}_{msgIdOrTs} -> parts[3] is gameId, parts[4] is choiceIndex, parts[5] is msgIdOrTs
      const targetGameId = parseInt(isReset ? parts[4] : parts[3], 10);
      if (targetGameId !== 13) return;

      const isEphemeralInteraction = Boolean(
        interaction.message &&
        (interaction.message.flags?.has(MessageFlags.Ephemeral) || (interaction.message.flags?.bitfield & 64))
      );
      const roundMsgId = parts[5] && parts[5].length >= 17 ? parts[5] : null;
      const isPublicStaleMsg = !isEphemeralInteraction && session.messageId && interaction.message?.id !== session.messageId;

      if (session.gameId !== targetGameId || (roundMsgId && session.messageId && roundMsgId !== session.messageId) || isPublicStaleMsg) {
        return respondKumaEphemeralSafe(
          interaction,
          {
            content: '⚠️ ข้อความนี้เป็นโจทย์ข้อเก่าหรือจบไปแล้วนะครับ กรุณากดเล่นที่ข้อความล่าสุดในช่องครับ 🎮',
            components: [],
          },
          isEphemeralInteraction
        );
      }

      if (processingChannels.has(sessionKey)) {
        return safeRespond(interaction, {
          content: 'กำลังเปลี่ยนโจทย์ข้อใหม่ครับ กรุณารอสักครู่นะครับ',
          flags: MessageFlags.Ephemeral,
        });
      }

      const userId = user.id;
      const feasibility = checkCrossChannelFeasibility(userId, channel.id, targetGameId);
      if (!feasibility.allowed) {
        if (feasibility.reason === 'IN_FLIGHT_CONFLICT') {
          return safeRespond(interaction, {
            content: '⚠️ กำลังประมวลผลคำตอบจากเกมอื่นอยู่ กรุณารอสักครู่นะครับ 🐻',
            flags: MessageFlags.Ephemeral,
          });
        }
        return safeRespond(interaction, {
          content: '⚠️ ตรวจพบการเล่นหลายเกมพร้อมกัน กรุณารอสักครู่แล้วลองใหม่อีกครั้งนะครับ (เล่นทีละเกมนะครับ 🐻)',
          flags: MessageFlags.Ephemeral,
        });
      }
      recordUserAction(userId, channel.id, targetGameId);

      const questionData = session.questionData;
      const correctWords = questionData.correctWords || String(questionData.answer || '').split(/[,|]/).map(s => s.trim()).filter(Boolean);
      const allOptions = questionData.options || [];
      const userKey = `${channel.id}:${userId}:${session.messageId}`;
      const roundTag = session.messageId || Date.now();

      // ── Reset Button ──
      if (isReset) {
        userSentenceProgress.delete(userKey);

        const btnRows = [];
        const btnStyles = [2, 1, 2, 1, 2, 1];
        const buttons = allOptions.map((optLabel, idx) => ({
          style: btnStyles[idx % btnStyles.length],
          type: 2,
          label: String(optLabel || ' ').slice(0, 80),
          custom_id: `kuma_mg_sb_${targetGameId}_${idx}_${roundTag}`,
        }));
        for (let i = 0; i < buttons.length; i += 5) {
          btnRows.push({ type: 1, components: buttons.slice(i, i + 5) });
        }

        const templateStr = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : '') || '';
        let maskedPreview = templateStr;
        for (let i = 1; i <= correctWords.length; i++) {
          maskedPreview = maskedPreview.replace(new RegExp(`\\{${i}\\}`, 'g'), '`[ ___ ]`');
        }

        const resetPayload = {
          content: `🔄 **รีเซ็ตประโยคเรียบร้อยแล้วครับ!**\n> 📝 โจทย์: **${questionData.wordOrQuestion}**\n> 🔤 กำลังต่อ: ${maskedPreview}\n\n👉 เลือกคำแรกด้านล่างได้เลยครับ:`,
          components: btnRows,
        };

        return respondKumaEphemeralSafe(interaction, resetPayload, isEphemeralInteraction);
      }

      // ── Global Wrong Cooldown Check ──
      const cooldownCheck = checkUserWrongCooldown(user.id);
      if (cooldownCheck.inCooldown) {
        return safeRespond(interaction, {
          content: `⏳ คุณกำลังติดคูลดาวน์จากการตอบผิด กรุณารออีก <t:${cooldownCheck.expireTs}:R> ก่อนกดใหม่อีกครั้งนะครับ`,
          flags: MessageFlags.Ephemeral,
        });
      }

      // ── Word Choice Click ──
      // akari_mg_sb_{gameId}_{choiceIndex}_{msgIdOrTs} -> parts[4] is choiceIndex
      const choiceIndex = parseInt(parts[4], 10);
      const clickedWord = allOptions[choiceIndex];

      let progress = userSentenceProgress.get(userKey) || { pickedIndices: [], pickedWords: [] };

      if (progress.pickedIndices.includes(choiceIndex)) {
        return safeRespond(interaction, {
          content: `คุณได้เลือกคำว่า **"${clickedWord}"** ไปแล้วครับ กรุณาเลือกคำถัดไปนะครับ!`,
          flags: MessageFlags.Ephemeral,
        });
      }

      const nextExpectedWord = correctWords[progress.pickedWords.length];
      const isCorrectWord = String(clickedWord || '').trim().toLowerCase() === String(nextExpectedWord || '').trim().toLowerCase();

      // Case 1: Wrong word / Wrong order -> Immediate penalty & cooldown
      if (!isCorrectWord) {
        userSentenceProgress.delete(userKey);
        if (userWrongPenaltyLock.has(user.id)) {
          return safeRespond(interaction, {
            content: '⏳ กำลังประมวลผลการตอบผิด กรุณารอสักครู่ครับ',
            flags: MessageFlags.Ephemeral,
          });
        }
        userWrongPenaltyLock.add(user.id);
        try {
          if (!isEphemeralInteraction) {
            await safeDeferReply(interaction, { flags: FLAG_V2 | MessageFlags.Ephemeral });
          }

          let penaltyConfig = { cooldownMs: 10000, penaltyTemplate: '' };
          try {
            const { getTenantPenaltyConfig } = require('../commands/minigamesCommands');
            penaltyConfig = await getTenantPenaltyConfig(supabase, guildId);
          } catch {}

          const cooldownMs = penaltyConfig.cooldownMs || 10000;
          const endTs = Math.ceil((Date.now() + cooldownMs) / 1000);
          userWrongCooldowns.set(user.id, Date.now() + cooldownMs);

          const planInfo = await getTenantPlan(guildId, supabase);
          const isPremium = planInfo.isPremium;
          const penalty = isPremium ? (Math.floor(Math.random() * 11) + 5) : 10;
          bufferTenantPoints(guildId, user.id, -penalty, 0);
          trackGameWrong(targetGameId, interaction.guild, user.id);

          let currencyEmoji = '<:strawberryv2:1548976664090779650>';
          try {
            const { getTenantStoreConfig } = require('../store/storeEngine');
            const storeConfig = await getTenantStoreConfig(supabase, guildId);
            if (storeConfig?.currency_emoji) currencyEmoji = storeConfig.currency_emoji;
          } catch {}

          if (isEphemeralInteraction) {
            // อัปเดตข้อความ Ephemeral เดิมด้วย Text format เพื่อไม่ให้ขัดแย้งกับ FLAG_V2 ของ Discord API
            return respondKumaEphemeralSafe(
              interaction,
              {
                content: `<:68440x:1358584606911369226> <@${user.id}> ตอบไม่ถูก โดนหัก ${currencyEmoji} **-${penalty}** ติดคูลดาวน์ <t:${endTs}:R>\n-# เมื่อท่านตอบผิดจะติดคูลดาวน์ทุกเกม เพื่อป้องกันการสลับห้องสแปม`,
                components: [],
              },
              true
            );
          }

          const penaltyPayload = buildKumaPenaltyPayload(
            user.id,
            penalty,
            endTs,
            penaltyConfig.penaltyTemplate,
            currencyEmoji
          );

          return respondKumaEphemeralSafe(interaction, penaltyPayload, false);
        } finally {
          userWrongPenaltyLock.delete(user.id);
        }
      }

      // Case 2: Correct word!
      progress.pickedIndices.push(choiceIndex);
      progress.pickedWords.push(clickedWord);

      const isCompleted = progress.pickedWords.length >= correctWords.length;

      if (!isCompleted) {
        if (userSentenceProgress.size > 300) {
          const oldestKey = userSentenceProgress.keys().next().value;
          userSentenceProgress.delete(oldestKey);
        }
        userSentenceProgress.set(userKey, progress);

        const remainingButtons = [];
        allOptions.forEach((optLabel, idx) => {
          if (!progress.pickedIndices.includes(idx)) {
            remainingButtons.push({
              style: 1,
              type: 2,
              label: String(optLabel || ' ').slice(0, 80),
              custom_id: `kuma_mg_sb_${targetGameId}_${idx}_${roundTag}`,
            });
          }
        });

        // Add Reset button
        remainingButtons.push({
          style: 4,
          type: 2,
          label: '︲เริ่มใหม่',
          emoji: { name: '🔄' },
          custom_id: `kuma_mg_sb_reset_${targetGameId}_${roundTag}`,
        });

        const btnRows = [];
        for (let i = 0; i < remainingButtons.length; i += 5) {
          btnRows.push({ type: 1, components: remainingButtons.slice(i, i + 5) });
        }

        const templateStr = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : '') || '';
        let previewStr = templateStr;
        for (let i = 1; i <= correctWords.length; i++) {
          if (i <= progress.pickedWords.length) {
            previewStr = previewStr.replace(new RegExp(`\\{${i}\\}`, 'g'), `**${progress.pickedWords[i - 1]}**`);
          } else {
            previewStr = previewStr.replace(new RegExp(`\\{${i}\\}`, 'g'), '`[ ___ ]`');
          }
        }

        const stepPayload = {
          content: `✅ ถูกต้อง! ต่อคำถัดไปได้เลยครับ (เหลืออีก **${correctWords.length - progress.pickedWords.length}** คำ)\n> 📝 โจทย์: **${questionData.wordOrQuestion}**\n> 🔤 กำลังต่อ: ${previewStr}`,
          components: btnRows,
        };

        return respondKumaEphemeralSafe(interaction, stepPayload, isEphemeralInteraction);
      }

      // Case 3: Completed & WINNER!
      for (const key of userSentenceProgress.keys()) {
        if (key.startsWith(`${channel.id}:`)) {
          userSentenceProgress.delete(key);
        }
      }

      if (processingChannels.has(sessionKey) || userInFlightProcessing.has(userId)) {
        return respondKumaEphemeralSafe(
          interaction,
          {
            content: 'คุณต่อคำได้ถูกต้องแล้วครับ แต่มีผู้เล่นคนอื่นตอบเสร็จก่อนหน้าไปเสี้ยววินาที! 🎮',
            components: [],
          },
          isEphemeralInteraction
        );
      }

      processingChannels.add(sessionKey);
      userInFlightProcessing.add(userId);

      const safetyTimeout = setTimeout(() => {
        userInFlightProcessing.delete(userId);
        processingChannels.delete(sessionKey);
      }, 10000);

      try {
        const planInfo = await getTenantPlan(guildId, supabase);
        const isPremium = planInfo.isPremium;
        const pointsPerWin = questionData.rewardPoints || 10;
        bufferTenantPoints(guildId, user.id, pointsPerWin, 1);
        trackGameWin(targetGameId, interaction.guild, user.id);
        recordValidMinigameWin(interaction.guild, user);

        const winnerDisplayName = interaction.member?.displayName || user.username;
        const winnerPayload = buildKumaWinnerPayload(
          targetGameId,
          questionData,
          winnerDisplayName,
          pointsPerWin,
          isPremium
        );

        if (isEphemeralInteraction) {
          await respondKumaEphemeralSafe(
            interaction,
            {
              content: '🎉 **ยินดีด้วยครับ! คุณเรียงประโยคสำเร็จเป็นคนแรก!** 🏆',
              components: [],
            },
            true
          );
          if (session.messageId) {
            const originalMsg = await channel.messages.fetch(session.messageId).catch(() => null);
            if (originalMsg) {
              await originalMsg.edit(winnerPayload).catch((err) => logKumaInteractionError('Game 13 originalMsg.edit failed', err, interaction));
            } else {
              await channel.send(winnerPayload).catch((err) => logKumaInteractionError('Game 13 winner fallback send failed', err, interaction));
            }
          } else {
            await channel.send(winnerPayload).catch((err) => logKumaInteractionError('Game 13 winner send failed', err, interaction));
          }
        } else {
          let updated = false;
          try {
            await withTransientRetry(() => interaction.update(winnerPayload));
            updated = true;
          } catch (updErr) {
            logKumaInteractionError('Game 13 winner interaction.update failed', updErr, interaction);
          }
          if (!updated && session.messageId && channel) {
            const fallbackMsg = await channel.messages.fetch(session.messageId).catch(() => null);
            if (fallbackMsg) {
              await fallbackMsg.edit(winnerPayload).catch((e) => logKumaInteractionError('Game 13 fallback edit failed', e, interaction));
            }
          }
        }

        activeTenantSessions.delete(sessionKey);
        if (supabase) {
          Promise.resolve(
            supabase
              .from('tenant_minigame_active_sessions')
              .delete()
              .eq('guild_id', guildId)
              .eq('channel_id', channel.id)
          ).catch(() => {});
        }

        await new Promise((r) => setTimeout(r, 700));
        await spawnQuestion(client, channel, targetGameId, guildId, supabase);
      } finally {
        clearTimeout(safetyTimeout);
        userInFlightProcessing.delete(userId);
        processingChannels.delete(sessionKey);
      }
      return;
    }

    // ── ปุ่ม/ช้อยส์เลือกคำตอบ (Option Buttons) ───────────────
    if (normalizedId.startsWith('kuma_mg_opt_') || customId.startsWith('mg_opt_')) {
      const isShort = customId.startsWith('mg_opt_');
      const parts = (isShort ? customId : normalizedId).split('_');
      const gameId = parseInt(parts[isShort ? 2 : 3], 10);
      const optIdx = parseInt(parts[isShort ? 3 : 4], 10);

      if (session.gameId !== gameId) {
        return safeRespond(interaction, {
          content: '⚠️ ข้อความนี้เป็นโจทย์ข้อเก่าแล้วนะครับ 🎮',
          flags: MessageFlags.Ephemeral,
        });
      }

      if (session.messageId && interaction.message?.id !== session.messageId) {
        return safeRespond(interaction, {
          content: '⚠️ ข้อความนี้เป็นโจทย์ข้อเก่าแล้วนะครับ กรุณาตอบที่ข้อความล่าสุดในช่องครับ 🎮',
          flags: MessageFlags.Ephemeral,
        });
      }

      const selectedOption = session.questionData?.options?.[optIdx];
      const isCorrect = gameId === 20
        ? String(optIdx + 1) === String(session.answer || '').trim()
        : selectedOption && String(selectedOption).trim().toLowerCase() === session.answer;
      const userId = user.id;

      // ── Global Wrong Cooldown Check ─────────────────────────────────
      const cooldownCheck = checkUserWrongCooldown(userId);
      if (cooldownCheck.inCooldown) {
        return safeRespond(interaction, {
          content: `⏳ คุณกำลังติดคูลดาวน์จากการตอบผิด กรุณารออีก <t:${cooldownCheck.expireTs}:R> ก่อนกดใหม่อีกครั้งนะครับ`,
          flags: MessageFlags.Ephemeral,
        });
      }

      if (processingChannels.has(sessionKey)) {
        return safeRespond(interaction, {
          content: 'กำลังเปลี่ยนโจทย์ข้อใหม่ครับ กรุณารอสักครู่นะครับ',
          flags: MessageFlags.Ephemeral,
        });
      }

      // ── Cross-Channel Feasibility Guard ─────────────────────────────
      const feasibility = checkCrossChannelFeasibility(userId, channel.id, session.gameId);
      if (!feasibility.allowed) {
        if (feasibility.reason === 'IN_FLIGHT_CONFLICT') {
          return safeRespond(interaction, {
            content: '⚠️ กำลังประมวลผลคำตอบจากเกมอื่นอยู่ กรุณารอสักครู่นะครับ 🐻',
            flags: MessageFlags.Ephemeral,
          });
        }
        console.log(`[kuma-minigames] 🛡️ Blocked concurrent attempt by User: ${user.tag || user.username} (${userId}) (from Game ${feasibility.fromGameId} to Game ${feasibility.toGameId} in ${feasibility.elapsed}ms, required >= ${feasibility.requiredMs}ms)`);
        return safeRespond(interaction, {
          content: '⚠️ ตรวจพบการเล่นหลายเกมพร้อมกัน กรุณารอสักครู่แล้วลองใหม่อีกครั้งนะครับ (เล่นทีละเกมนะครับ 🐻)',
          flags: MessageFlags.Ephemeral,
        });
      }

      recordUserAction(userId, channel.id, session.gameId);

      if (!isCorrect) {
        if (userWrongPenaltyLock.has(userId)) {
          return safeRespond(interaction, {
            content: '⏳ กำลังประมวลผลการตอบผิด กรุณารอสักครู่ครับ',
            flags: MessageFlags.Ephemeral,
          });
        }
        userWrongPenaltyLock.add(userId);
        try {
          await safeDeferReply(interaction, { flags: FLAG_V2 | MessageFlags.Ephemeral });

          const planInfo = await getTenantPlan(guildId, supabase);
          const isPremium = planInfo.isPremium;

          let penaltyConfig = { cooldownMs: 10000, penaltyTemplate: '' };
          try {
            const { getTenantPenaltyConfig } = require('../commands/minigamesCommands');
            penaltyConfig = await getTenantPenaltyConfig(supabase, guildId);
          } catch {}

          const cooldownMs = penaltyConfig.cooldownMs || 10000;
          const endTs = Math.ceil((Date.now() + cooldownMs) / 1000);
          userWrongCooldowns.set(userId, Date.now() + cooldownMs);

          const penalty = isPremium ? (Math.floor(Math.random() * 11) + 5) : 10;
          bufferTenantPoints(guildId, user.id, -penalty, 0);
          trackGameWrong(session.gameId, interaction.guild, user.id);

          let currencyEmoji = '<:strawberryv2:1548976664090779650>';
          try {
            const { getTenantStoreConfig } = require('../store/storeEngine');
            const storeConfig = await getTenantStoreConfig(supabase, guildId);
            if (storeConfig?.currency_emoji) currencyEmoji = storeConfig.currency_emoji;
          } catch {}

          const penaltyPayload = buildKumaPenaltyPayload(
            user.id,
            penalty,
            endTs,
            penaltyConfig.penaltyTemplate,
            currencyEmoji
          );

          return safeRespond(interaction, {
            ...penaltyPayload,
            flags: FLAG_V2 | MessageFlags.Ephemeral,
          });
        } finally {
          userWrongPenaltyLock.delete(userId);
        }
      }

      const planInfo = await getTenantPlan(guildId, supabase);
      const isPremium = planInfo.isPremium;

      processingChannels.add(sessionKey);
      userInFlightProcessing.add(userId);

      const safetyTimeout = setTimeout(() => {
        userInFlightProcessing.delete(userId);
        processingChannels.delete(sessionKey);
      }, 10000);

      try {
        const pointsPerWin = session.questionData?.rewardPoints || 10;
        bufferTenantPoints(guildId, user.id, pointsPerWin, 1);
        trackGameWin(session.gameId, interaction.guild, user.id);
        recordValidMinigameWin(interaction.guild, user);

        const winnerDisplayName = interaction.member?.displayName || user.username;
        const winnerPayload = buildKumaWinnerPayload(
          session.gameId,
          session.questionData,
          winnerDisplayName,
          pointsPerWin,
          isPremium
        );

        let updated = false;
        let updateErr = null;
        try {
          await withTransientRetry(() => interaction.update(winnerPayload));
          updated = true;
        } catch (updErr) {
          updateErr = updErr;
        }
        if (!updated && session.messageId && channel) {
          const fallbackMsg = await channel.messages.fetch(session.messageId).catch(() => null);
          if (fallbackMsg) {
            await fallbackMsg
              .edit(winnerPayload)
              .then(() => {
                updated = true;
              })
              .catch((e) => logKumaInteractionError('choice winner fallback edit failed', e, interaction));
          }
        }
        if (!updated && updateErr) {
          logKumaInteractionError('choice winner interaction.update failed', updateErr, interaction);
        }

        activeTenantSessions.delete(sessionKey);
        if (supabase) {
          Promise.resolve(
            supabase
              .from('tenant_minigame_active_sessions')
              .delete()
              .eq('guild_id', guildId)
              .eq('channel_id', channel.id)
          ).catch(() => {});
        }

        await new Promise((r) => setTimeout(r, 700));
        await spawnQuestion(client, channel, session.gameId, guildId, supabase);
      } finally {
        clearTimeout(safetyTimeout);
        userInFlightProcessing.delete(userId);
        processingChannels.delete(sessionKey);
      }
      return;
    }

    // ── Select Menu คำใบ้ (เกม 5 และ 11) ──────────────────────
    if (normalizedId.startsWith('kuma_mg_hint_select_')) {
      const selectVal = interaction.values?.[0];
      const hintLevel = selectVal === 'hint_1' ? 1 : 2;
      const hintRes = generateHint(
        session.gameId,
        { ...(session.questionData || {}), answer: session.displayAnswer },
        hintLevel,
        session.hintData || null
      );
      if (hintRes?.updatedHintData) {
        session.hintData = hintRes.updatedHintData;
      }
      const hintText = hintRes?.hintText || hintRes?.error || 'ไม่มีคำใบ้สำหรับเกมนี้ครับ';

      return safeRespond(interaction, {
        content: `💡 **คำใบ้:** ${hintText}`,
        flags: MessageFlags.Ephemeral,
      });
    }

    // ── ปุ่ม Hint ──────────────────────────────────────────────
    if (normalizedId.startsWith('kuma_mg_hint')) {
      const nextStep = (session.hintStep || 0) + 1;
      const hintRes = generateHint(
        session.gameId,
        { ...(session.questionData || {}), answer: session.displayAnswer },
        nextStep >= 2 ? 2 : 1,
        session.hintData || null
      );
      session.hintStep = nextStep;
      if (hintRes?.updatedHintData) {
        session.hintData = hintRes.updatedHintData;
      }
      const hintMsg = hintRes?.hintText || hintRes?.error || 'ไม่มีคำใบ้สำหรับเกมนี้ครับ';

      return safeRespond(interaction, {
        content: `💡 **คำใบ้ที่ ${session.hintStep}:** ${hintMsg}`,
        flags: MessageFlags.Ephemeral,
      });
    }

    // ── ปุ่ม Skip ──────────────────────────────────────────────
    if (normalizedId.startsWith('kuma_mg_skip')) {
      if (processingChannels.has(sessionKey)) {
        return safeRespond(interaction, {
          content: '⏳ กำลังเปลี่ยนโจทย์ข้อใหม่ครับ กรุณารอสักครู่',
          flags: MessageFlags.Ephemeral,
        });
      }
      processingChannels.add(sessionKey);
      try {
        await safeDeferReply(interaction, { ephemeral: false });

        await safeRespond(interaction, {
          content: `⏭️ <@${user.id}> กดข้ามข้อนี้! คำตอบที่ถูกต้องคือ: **${session.displayAnswer}**`,
        });

        activeTenantSessions.delete(sessionKey);
        if (supabase) {
          await supabase
            .from('tenant_minigame_active_sessions')
            .delete()
            .eq('guild_id', guildId)
            .eq('channel_id', channel.id);
        }
        await new Promise((r) => setTimeout(r, 700));
        await spawnQuestion(client, channel, session.gameId, guildId, supabase);
      } finally {
        processingChannels.delete(sessionKey);
      }
    }
  });

  console.log('🐻 [KumaMinigames] ระบบมินิเกม Component V2 (สไตล์บอทหลัก 100% + Anti-Cheat Guard) พร้อมใช้งานแล้ว!');
}

// ─── Utils สำหรับ Commands ─────────────────────────────────────────────

function getBufferedPoints(guildId, userId) {
  const key = `${guildId}:${userId}`;
  return guildScoreBuffer.get(key) || { points_accumulated: 0, wins_accumulated: 0 };
}

function clearBufferedPoints(guildId, userId) {
  const key = `${guildId}:${userId}`;
  guildScoreBuffer.delete(key);
}

function clearActiveTenantSession(guildId, channelId) {
  const sessionKey = `${guildId}:${channelId}`;
  activeTenantSessions.delete(sessionKey);
}

function getActiveTenantSession(guildId, channelId) {
  const sessionKey = `${guildId}:${channelId}`;
  return activeTenantSessions.get(sessionKey) || null;
}

module.exports = {
  setupKumaMinigames,
  setupAkariMinigames: setupKumaMinigames,
  spawnQuestion,
  getTenantSettings,
  setTenantSettingsInCache,
  getTenantLeaderboard,
  getUserTenantRank,
  invalidateLeaderboardCache,
  invalidateSettingsCache,
  flushAllTenantPoints,
  getBufferedPoints,
  clearBufferedPoints,
  clearActiveTenantSession,
  getActiveTenantSession,
  bufferTenantPoints,
  flushTenantPoints,
  buildKumaGamePayload,
  buildAkariGamePayload: buildKumaGamePayload,
  fetchAllPaginated,
  ensureSessionLoaded,
  evictIdleSessionsFromRam,
  buildKumaWinnerPayload,
  buildAkariWinnerPayload: buildKumaWinnerPayload,
  logKumaInteractionError,
  logAkariInteractionError: logKumaInteractionError,
  respondKumaEphemeralSafe,
  respondAkariEphemeralSafe: respondKumaEphemeralSafe,
  getTTSAudioBuffer,
  checkCrossChannelFeasibility,
  recordUserAction,
  getTenantPlan,
  invalidateTenantPlanCache,
  validateGameAccess,
  LIGHTWEIGHT_GAMES,
  HEAVYWEIGHT_GAMES,
  FREE_QUOTA_LIMIT,
};
