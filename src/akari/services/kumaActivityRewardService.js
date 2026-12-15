// =============================================================================
// src/akari/services/kumaActivityRewardService.js
// ระบบ Kuma Active-to-Earn Premium & Web 3-Day Bump Boost (Zero-Touch)
// - RAM Buffer + Batch Flush ทุก 5 นาที (ไม่ยิง DB ทุกข้อ ประหยัด Egress)
// - Anti-Farm: >= 5 คนไม่ซ้ำ (ตอบถูก >= 2 ข้อ/คน) + รวม >= 30 ข้อ/วัน (สูงสุด 10 ข้อ/คน)
// - Account Age Guard: ไม่นับบัญชี Discord ที่อายุต่ำกว่า 7 วัน
// - Monetization-Safe: Rolling Cap 3 วัน + โควตาฟรีสูงสุด 14 วัน/เดือน
// =============================================================================

const { MessageFlags } = require("discord.js");
const { isExcludedGuild } = require("../filters/guildIgnoreFilter");
const { invalidateEntitlementCache, getServerEntitlement } = require("./entitlementService");

const ACTIVITY_REWARD_ENABLED = false; // ปิดระบบชั่วคราว (ตั้งเป็น true เพื่อเปิดใช้งานอีกครั้ง)
const FLUSH_INTERVAL_MS = 5 * 60 * 1000; // ทุก 5 นาที
const EXPIRY_WARN_INTERVAL_MS = 6 * 60 * 60 * 1000; // ทุก 6 ชั่วโมง
const MIN_ACCOUNT_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 วัน
const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const WEB_BASE_URL = (process.env.BEARCAFE_WEB_URL || "https://bearcafe4commu.vercel.app").replace(/\/$/, "");
const SUPPORT_SERVER_URL = "https://discord.gg/bearcafe";

const REWARD_RULES = Object.freeze({
  MIN_QUALIFIED_PLAYERS: 5,
  MIN_WINS_PER_PLAYER: 2,
  MAX_COUNTED_WINS_PER_PLAYER: 10,
  MIN_COUNTED_WINS: 30,
  ROLLING_CAP_DAYS: 3,
  MONTHLY_EARNED_QUOTA: 14,
});

let clientRef = null;
let supabaseRef = null;
let flushTimer = null;
let expiryWarnTimer = null;
let isFlushing = false;

// key: `${statDate}|${guildId}` -> Map<userId, deltaWins>
const pendingActivityBuffer = new Map();

function getBangkokDateStr(date = new Date()) {
  const bangkok = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return bangkok.toISOString().slice(0, 10);
}

/**
 * บันทึกการตอบมินิเกมถูกที่ผ่านเงื่อนไข Anti-Bot & Account Age Guard
 * @param {import('discord.js').Guild|null} guild
 * @param {import('discord.js').User|null} user
 */
function recordValidMinigameWin(guild, user) {
  if (!ACTIVITY_REWARD_ENABLED) return;
  if (!guild?.id || !user?.id) return;
  if (user.bot) return;
  if (isExcludedGuild(guild.id)) return;

  // Anti-Alt Guard: ไม่นับบัญชี Discord ที่สร้างใหม่น้อยกว่า 7 วัน
  if (typeof user.createdTimestamp === "number" && Date.now() - user.createdTimestamp < MIN_ACCOUNT_AGE_MS) {
    return;
  }

  const statDate = getBangkokDateStr();
  const key = `${statDate}|${guild.id}`;
  let guildMap = pendingActivityBuffer.get(key);
  if (!guildMap) {
    guildMap = new Map();
    pendingActivityBuffer.set(key, guildMap);
  }
  const uid = String(user.id);
  guildMap.set(uid, (guildMap.get(uid) || 0) + 1);
}

/**
 * ส่ง DM แจ้งเจ้าของเซิร์ฟเวอร์เมื่อปลดล็อกรางวัลประจำวัน (Components V2)
 */
async function sendOwnerRewardUnlockedDm(client, reward) {
  if (!client || !reward?.owner_discord_id) return;

  try {
    const ownerUser = await client.users.fetch(reward.owner_discord_id).catch(() => null);
    if (!ownerUser) return;

    const serverName = reward.server_name || `เซิร์ฟเวอร์ ${reward.guild_id}`;
    const isMonthlyCap = reward.reward_status === "boost_only_monthly_cap";
    const earnedExpTs = reward.earned_expires_at
      ? Math.floor(new Date(reward.earned_expires_at).getTime() / 1000)
      : null;
    const boostExpTs = reward.boost_expires_at
      ? Math.floor(new Date(reward.boost_expires_at).getTime() / 1000)
      : null;

    const header = isMonthlyCap
      ? "## <a:19097stary:1578903645888708818>︰__`𝖠𝖼𝗍𝗂𝗏𝖾 𝖡𝗈𝗈𝗌𝗍 ₊ เซิร์ฟเวอร์ผ่านภารกิจประจำวันแล้ว! 𓂃 `__"
      : "## <:50121checkmark:1358584609087946867>︰__`𝖥𝗋𝖾𝖾 𝖯𝗋𝖾𝗆𝗂𝗎𝗆 ₊ ปลดล็อกพรีเมียมฟรี + บูสต์เว็บสำเร็จ! 𓂃 `__";

    const bodyLines = isMonthlyCap
      ? [
          `- เซิร์ฟเวอร์︰**__${serverName}__**`,
          `- ยอดกิจกรรมวันนี้︰ผู้เล่นผ่านเกณฑ์ **${reward.qualified_players} คน** • ตอบถูกนับรวม **${reward.counted_wins} ข้อ** (Streak **${reward.streak_days} วัน**)`,
          `- สิทธิ์ดันเซิร์ฟบนเว็บ︰**ลดคูลดาวน์เหลือ 3 วัน** ${boostExpTs ? `(ถึง <t:${boostExpTs}:R>)` : ""}`,
          `- โควตาพรีเมียมฟรีเดือนนี้︰ใช้ครบแล้ว (**${reward.earned_days_this_month}/${reward.monthly_quota} วัน**)`,
          "",
          `-# ต้องการเปิดพรีเมียมต่อเนื่องครบ 30 วันแบบไม่สะดุด? อัปเกรดเป็น Paid Premium ได้เลยครับ!`,
        ]
      : [
          `- เซิร์ฟเวอร์︰**__${serverName}__**`,
          `- ยอดกิจกรรมวันนี้︰ผู้เล่นผ่านเกณฑ์ **${reward.qualified_players} คน** • ตอบถูกนับรวม **${reward.counted_wins} ข้อ** (Streak **${reward.streak_days} วัน**)`,
          `- พรีเมียมบอทคุมะ︰**+1 วัน** ${earnedExpTs ? `(หมดอายุ <t:${earnedExpTs}:F> / <t:${earnedExpTs}:R>)` : ""}`,
          `- โควตาฟรีเดือนนี้︰**${reward.earned_days_this_month}/${reward.monthly_quota} วัน** *(สะสมล่วงหน้าได้สูงสุด ${REWARD_RULES.ROLLING_CAP_DAYS} วัน)*`,
          `- สิทธิ์บนเว็บ Bear Café︰**ดันเซิร์ฟได้ทุก 3 วัน**`,
          "",
          `-# 💡 เคล็ดลับ: ใช้คำสั่ง \`/ไอเทม เพิ่ม\` เพื่อตั้งของรางวัลให้สมาชิกครับ!`,
        ];

    const buttons = [
      // Temporarily hidden: /calendar button
      // {
      //   type: 2,
      //   style: 5,
      //   label: "︲ไปหน้าปฏิทินกิจกรรม",
      //   emoji: { id: "1569807842242728026", name: "391906fire", animated: true },
      //   url: `${WEB_BASE_URL}/calendar`,
      // },
      {
        type: 2,
        style: 5,
        label: "︲ดันเซิร์ฟบน Bear Café",
        emoji: { id: "1578424936374992998", name: "bearface", animated: true },
        url: `${WEB_BASE_URL}/`,
      },
    ];

    if (isMonthlyCap) {
      buttons.push({
        type: 2,
        style: 5,
        label: "︲อัปเกรด Paid Premium",
        emoji: { id: "1358584609087946867", name: "50121checkmark", animated: false },
        url: SUPPORT_SERVER_URL,
      });
    }

    await ownerUser.send({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          accent_color: isMonthlyCap ? 15509584 : 2278750,
          components: [
            { type: 10, content: header },
            { type: 14, spacing: 2 },
            { type: 10, content: bodyLines.join("\n") },
            { type: 14, spacing: 1, divider: false },
            { type: 1, components: buttons },
          ],
        },
      ],
    });
  } catch (err) {
    // เจ้าของเซิร์ฟเวอร์อาจปิด DM ไม่ถือเป็น error ร้ายแรง
    console.warn(`[kumaActivityReward] ส่ง DM แจ้งรางวัลให้ ${reward.owner_discord_id} ไม่สำเร็จ:`, err.message);
  }
}

/**
 * ส่งข้อมูลสะสมใน RAM ขึ้น Supabase เพื่อประมวลผลและปลดล็อกรางวัลอัตโนมัติ
 */
async function flushActivityRewards() {
  if (!ACTIVITY_REWARD_ENABLED || !supabaseRef || isFlushing || pendingActivityBuffer.size === 0) return;

  isFlushing = true;
  const batch = [];
  const snapshot = new Map();

  for (const [key, guildMap] of pendingActivityBuffer.entries()) {
    const [stat_date, guild_id] = key.split("|");
    const player_deltas = {};
    for (const [uid, count] of guildMap.entries()) {
      if (count > 0) player_deltas[uid] = count;
    }
    if (Object.keys(player_deltas).length > 0) {
      batch.push({ stat_date, guild_id, player_deltas });
      snapshot.set(key, guildMap);
    }
  }
  pendingActivityBuffer.clear();

  if (batch.length === 0) {
    isFlushing = false;
    return;
  }

  try {
    const { data: unlocked, error } = await supabaseRef.rpc("process_kuma_daily_activity_batch", {
      p_batch: batch,
    });

    if (error) {
      throw new Error(error.message);
    }

    if (Array.isArray(unlocked) && unlocked.length > 0) {
      console.log(`🎉 [kumaActivityReward] ปลดล็อกรางวัลกิจกรรมสำเร็จ ${unlocked.length} เซิร์ฟเวอร์`);
      for (const reward of unlocked) {
        invalidateEntitlementCache(reward.guild_id);
        await sendOwnerRewardUnlockedDm(clientRef, reward);
      }
    }
  } catch (err) {
    console.warn(`[kumaActivityReward] flush failed (restoring ${batch.length} guilds):`, err.message);
    // คืนข้อมูลกลับเข้า buffer เพื่อลองใหม่รอบถัดไป
    for (const [key, guildMap] of snapshot.entries()) {
      let existing = pendingActivityBuffer.get(key);
      if (!existing) {
        existing = new Map();
        pendingActivityBuffer.set(key, existing);
      }
      for (const [uid, count] of guildMap.entries()) {
        existing.set(uid, (existing.get(uid) || 0) + count);
      }
    }
  } finally {
    isFlushing = false;
  }
}

/**
 * แจ้งเตือน Owner ล่วงหน้าเมื่อ Earned Premium เหลือน้อยกว่า 24 ชั่วโมง (และไม่ได้ถือ Paid Premium อยู่)
 */
async function checkExpiringEarnedPremiums() {
  if (!clientRef || !supabaseRef) return;

  try {
    const now = new Date();
    const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
    const warnCutoff = new Date(now.getTime() - 20 * 60 * 60 * 1000).toISOString();

    const { data: tenants, error } = await supabaseRef
      .from("tenant_configs")
      .select("guild_id, guild_name, owner_id, earned_expires_at, paid_expires_at, earned_days_this_month, last_expiry_warn_at")
      .gt("earned_expires_at", now.toISOString())
      .lte("earned_expires_at", in24h)
      .limit(30);

    if (error || !Array.isArray(tenants) || tenants.length === 0) return;

    for (const t of tenants) {
      // ข้ามถ้ายังมี Paid Premium คลุมอยู่
      if (t.paid_expires_at && new Date(t.paid_expires_at).getTime() > now.getTime()) continue;
      // ข้ามถ้าเพิ่งเตือนไปในรอบ 20 ชั่วโมงล่าสุด
      if (t.last_expiry_warn_at && t.last_expiry_warn_at > warnCutoff) continue;
      if (!t.owner_id) continue;

      const expTs = Math.floor(new Date(t.earned_expires_at).getTime() / 1000);
      const user = await clientRef.users.fetch(t.owner_id).catch(() => null);
      if (user) {
        await user
          .send({
            flags: FLAG_V2,
            components: [
              {
                type: 17,
                accent_color: 15509584,
                components: [
                  {
                    type: 10,
                    content:
                      "## <a:420497bell:1579507331820159036>︰__`𝖯𝗋𝖾𝗆𝗂𝗎𝗆 𝖱𝖾𝗆𝗂𝗇𝖽𝖾𝗋 ₊ พรีเมียมฟรีใกล้หมดอายุแล้ว! 𓂃 `__",
                  },
                  { type: 14, spacing: 2 },
                  {
                    type: 10,
                    content:
                      `- เซิร์ฟเวอร์︰**__${t.guild_name || t.guild_id}__**\n` +
                      `- หมดอายุใน︰<t:${expTs}:R> (<t:${expTs}:F>)\n` +
                      `- โควตาฟรีเดือนนี้︰**${Number(t.earned_days_this_month) || 0}/${REWARD_RULES.MONTHLY_EARNED_QUOTA} วัน**\n\n` +
                      `-# ชวนสมาชิกมาเล่นมินิเกมคุมะวันนี้ให้ครบ **${REWARD_RULES.MIN_QUALIFIED_PLAYERS} คน / ${REWARD_RULES.MIN_COUNTED_WINS} ข้อ** เพื่อต่ออายุพรีเมียมฟรีอัตโนมัติ หรืออัปเกรด Paid Premium เพื่อใช้งานต่อเนื่องทั้งเดือนครับ!`,
                  },
                  { type: 14, spacing: 1, divider: false },
                  {
                    type: 1,
                    components: [
                      {
                        type: 2,
                        style: 5,
                        label: "︲อัปเกรด Paid Premium",
                        emoji: { id: "1358584609087946867", name: "50121checkmark", animated: false },
                        url: SUPPORT_SERVER_URL,
                      },
                      // Temporarily hidden: /calendar button
                      // {
                      //   type: 2,
                      //   style: 5,
                      //   label: "︲เปิดปฏิทินกิจกรรม",
                      //   emoji: { id: "1569807842242728026", name: "391906fire", animated: true },
                      //   url: `${WEB_BASE_URL}/calendar`,
                      // },
                    ],
                  },
                ],
              },
            ],
          })
          .catch(() => {});
      }

      await supabaseRef
        .from("tenant_configs")
        .update({ last_expiry_warn_at: now.toISOString() })
        .eq("guild_id", t.guild_id);
    }
  } catch (err) {
    console.warn("[kumaActivityReward] checkExpiringEarnedPremiums error:", err.message);
  }
}

/**
 * ดึงความคืบหน้าภารกิจพรีเมียมประจำวันแบบ Real-time (DB + RAM Buffer) สำหรับคำสั่ง /ภารกิจพรีเมียม
 */
async function getGuildActivityProgress(guildId, supabase) {
  const statDate = getBangkokDateStr();
  const key = `${statDate}|${guildId}`;

  const [entitlement, dbActivityRes, serverRes] = await Promise.all([
    getServerEntitlement(guildId, supabase, true),
    supabase
      ? supabase
          .from("kuma_guild_daily_activity")
          .select("player_wins, qualified_players, counted_wins, goal_reached, reward_granted, reward_status")
          .eq("stat_date", statDate)
          .eq("guild_id", String(guildId))
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      ? supabase
          .from("discord_servers")
          .select("id, name, status, custom_slug, kuma_boost_expires_at")
          .eq("discord_id", String(guildId))
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const mergedWins = { ...(dbActivityRes?.data?.player_wins || {}) };
  const bufferedMap = pendingActivityBuffer.get(key);
  if (bufferedMap) {
    for (const [uid, delta] of bufferedMap.entries()) {
      mergedWins[uid] = (Number(mergedWins[uid]) || 0) + delta;
    }
  }

  let qualifiedPlayers = 0;
  let countedWins = 0;
  let totalParticipants = 0;
  for (const val of Object.values(mergedWins)) {
    const n = Number(val) || 0;
    if (n > 0) totalParticipants++;
    if (n >= REWARD_RULES.MIN_WINS_PER_PLAYER) qualifiedPlayers++;
    countedWins += Math.min(n, REWARD_RULES.MAX_COUNTED_WINS_PER_PLAYER);
  }

  return {
    statDate,
    entitlement,
    server: serverRes?.data || null,
    isApprovedOnWeb: serverRes?.data?.status === "approved",
    qualifiedPlayers,
    totalParticipants,
    countedWins,
    goalReached: Boolean(dbActivityRes?.data?.goal_reached) || (
      qualifiedPlayers >= REWARD_RULES.MIN_QUALIFIED_PLAYERS &&
      countedWins >= REWARD_RULES.MIN_COUNTED_WINS
    ),
    rewardGranted: Boolean(dbActivityRes?.data?.reward_granted),
    rewardStatus: dbActivityRes?.data?.reward_status || "pending",
    rules: REWARD_RULES,
  };
}

function setupKumaActivityReward(client, supabase) {
  if (!ACTIVITY_REWARD_ENABLED) {
    console.log("⏸️ [kumaActivityReward] ปิดระบบ Active-to-Earn Premium & 3-Day Web Boost ชั่วคราว");
    return () => {};
  }

  clientRef = client;
  supabaseRef = supabase;

  if (!supabaseRef) {
    console.warn("⚠️ [kumaActivityReward] ข้ามการติดตั้งระบบ Active-to-Earn (ไม่พบ Supabase Client)");
    return () => {};
  }

  if (flushTimer) clearInterval(flushTimer);
  flushTimer = setInterval(() => {
    flushActivityRewards().catch(() => {});
  }, FLUSH_INTERVAL_MS);
  if (typeof flushTimer.unref === "function") flushTimer.unref();

  if (expiryWarnTimer) clearInterval(expiryWarnTimer);
  expiryWarnTimer = setInterval(() => {
    checkExpiringEarnedPremiums().catch(() => {});
  }, EXPIRY_WARN_INTERVAL_MS);
  if (typeof expiryWarnTimer.unref === "function") expiryWarnTimer.unref();

  console.log("🏆 [kumaActivityReward] เปิดระบบ Active-to-Earn Premium & 3-Day Web Boost (Flush ทุก 5 นาที)");

  return () => {
    if (flushTimer) clearInterval(flushTimer);
    if (expiryWarnTimer) clearInterval(expiryWarnTimer);
  };
}

module.exports = {
  REWARD_RULES,
  setupKumaActivityReward,
  recordValidMinigameWin,
  flushActivityRewards,
  getGuildActivityProgress,
};
