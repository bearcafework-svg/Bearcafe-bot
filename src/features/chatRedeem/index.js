// src/features/chatRedeem/index.js
// ระบบรับโค้ดรางวัลจากการพิมพ์ในห้องแชท (เชื่อมต่อตาราง redeem_codes & redeem_logs ร่วมกับ /admin/gift)
// - ใช้ RAM Cache (60 วินาที) ป้องกัน Supabase Traffic Surge จาก messageCreate
// - ตรวจจับโค้ดตรงเป๊ะทั้งข้อความ (ไม่สนตัวพิมพ์เล็ก/ใหญ่)
// - รองรับ channel_id (เว้นว่าง = ทุกห้อง, หรือระบุหลายห้องคั่นด้วย ',')
// - รองรับ reaction_emoji (Emoji ID / <:name:id> / อิโมจิทั่วไป; เว้นว่าง = ไม่ใส่)
// - รองรับ reply_message ({user}, {code}, {points}, {coins}, {role}; เว้นว่าง = ไม่ตอบกลับ; ลบอัตโนมัติหลัง 10 วินาที)
// - หากรับไปแล้ว / หมดอายุ / เต็มโควตา / ปิดใช้งาน / ผิดห้อง -> เงียบไม่มีแอคชันใดๆ

const sharedSettings = require("../../sharedSettings.json");
const { getSupabaseClient } = require("../../services/supabaseClient");
const { addPointsWithCap, getMaxPoints } = require("../../utils/pointManager");

const CACHE_TTL_MS = 60 * 1000; // 60 วินาที
const REPLY_DELETE_MS = 10 * 1000; // ลบข้อความ Reply อัตโนมัติหลัง 10 วินาที

let codeCache = {
  map: new Map(), // UPPERCASE_CODE -> row
  expiresAt: 0,
  fetchingPromise: null,
};

const redeemingLocks = new Set(); // `${userId}:${code}`

function isBlacklisted(member) {
  const list = Array.isArray(sharedSettings.role_blacklist) ? sharedSettings.role_blacklist : [];
  if (!member?.roles?.cache) return false;
  return list.some((roleId) => member.roles.cache.has(roleId));
}

function parseReactionEmoji(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  // รูปแบบ <:name:id> หรือ <a:name:id>
  const customMatch = trimmed.match(/^<a?:[a-zA-Z0-9_]+:(\d+)>$/);
  if (customMatch) return customMatch[1];
  // รูปแบบ Emoji ID ตัวเลขล้วน หรือ Unicode Emoji ทั่วไป
  return trimmed;
}

function isChannelAllowed(channelIdSetting, currentChannelId) {
  const raw = String(channelIdSetting || "").trim();
  if (!raw) return true; // เว้นว่าง = พิมพ์ได้ทุกห้อง
  const allowedIds = raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (allowedIds.length === 0) return true;
  return allowedIds.includes(String(currentChannelId));
}

function renderReplyMessage(template, { userId, code, pointsAdded, gachaCoinsAdded, roleGranted }) {
  return String(template)
    .replace(/\{user\}/gi, `<@${userId}>`)
    .replace(/\{code\}/gi, code)
    .replace(/\{points\}/gi, Number(pointsAdded || 0).toLocaleString())
    .replace(/\{coins\}/gi, Number(gachaCoinsAdded || 0).toLocaleString())
    .replace(/\{role\}/gi, roleGranted ? `<@&${roleGranted}>` : "");
}

async function getEnabledCodesMap(supabase, forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && codeCache.expiresAt > now) {
    return codeCache.map;
  }

  if (codeCache.fetchingPromise) {
    return codeCache.fetchingPromise;
  }

  codeCache.fetchingPromise = (async () => {
    try {
      const { data, error } = await supabase
        .from("redeem_codes")
        .select("code, reward_type, points, gacha_coins, role_id, max_uses, used_count, is_enabled, start_at, end_at, channel_id, reply_message, reaction_emoji")
        .eq("is_enabled", true);

      if (error) {
        console.error("[chatRedeem] Failed to refresh redeem_codes cache:", error.message);
        codeCache.expiresAt = Date.now() + 15 * 1000;
        return codeCache.map;
      }

      const nextMap = new Map();
      for (const row of data || []) {
        const key = String(row.code || "").trim().toUpperCase();
        if (key) nextMap.set(key, row);
      }

      codeCache.map = nextMap;
      codeCache.expiresAt = Date.now() + CACHE_TTL_MS;
      return nextMap;
    } catch (err) {
      console.error("[chatRedeem] Exception refreshing redeem_codes cache:", err.message);
      codeCache.expiresAt = Date.now() + 15 * 1000;
      return codeCache.map;
    } finally {
      codeCache.fetchingPromise = null;
    }
  })();

  return codeCache.fetchingPromise;
}

function setupChatRedeem(client) {
  const supabase = getSupabaseClient();
  if (!supabase) {
    console.warn("[chatRedeem] Supabase unavailable; skipping chat redeem listener.");
    return;
  }

  client.on("messageCreate", async (message) => {
    try {
      if (!message.guild || message.author?.bot) return;
      const rawContent = String(message.content || "").trim();
      if (!rawContent || rawContent.length > 64) return;

      const normalizedCode = rawContent.toUpperCase();
      const codesMap = await getEnabledCodesMap(supabase);
      const cachedCode = codesMap.get(normalizedCode);
      if (!cachedCode) return;

      // ตรวจห้องที่อนุญาต
      if (!isChannelAllowed(cachedCode.channel_id, message.channel.id)) return;

      // ตรวจ Blacklist
      if (isBlacklisted(message.member)) return;

      // ตรวจช่วงเวลาเบื้องต้นจากแคช
      const now = Date.now();
      if (cachedCode.start_at && now < new Date(cachedCode.start_at).getTime()) return;
      if (cachedCode.end_at && now > new Date(cachedCode.end_at).getTime()) return;
      if (cachedCode.max_uses && cachedCode.max_uses > 0 && (cachedCode.used_count ?? 0) >= cachedCode.max_uses) return;

      const userId = message.author.id;
      const lockKey = `${userId}:${cachedCode.code}`;
      if (redeemingLocks.has(lockKey)) return;
      redeemingLocks.add(lockKey);

      try {
        // 1. ดึงข้อมูลโค้ดล่าสุดจาก DB เพื่อความแม่นยำของสถานะและโควตา
        const { data: codeData, error: codeErr } = await supabase
          .from("redeem_codes")
          .select("code, reward_type, points, gacha_coins, role_id, max_uses, used_count, is_enabled, start_at, end_at, channel_id, reply_message, reaction_emoji")
          .eq("code", cachedCode.code)
          .maybeSingle();

        if (codeErr || !codeData || !codeData.is_enabled) return;
        if (!isChannelAllowed(codeData.channel_id, message.channel.id)) return;

        const nowFresh = Date.now();
        if (codeData.start_at && nowFresh < new Date(codeData.start_at).getTime()) return;
        if (codeData.end_at && nowFresh > new Date(codeData.end_at).getTime()) return;
        if (codeData.max_uses && codeData.max_uses > 0 && (codeData.used_count ?? 0) >= codeData.max_uses) return;

        // 2. ตรวจว่าผู้ใช้เคยรับโค้ดนี้ไปแล้วหรือยัง (หากรับไปแล้ว -> เงียบไม่มีแอคชันใดๆ)
        const { data: existingLog } = await supabase
          .from("redeem_logs")
          .select("id")
          .eq("discord_id", userId)
          .eq("code", codeData.code)
          .maybeSingle();

        if (existingLog) return;

        // 3. หักโควตาแบบ Atomic Guard
        if (codeData.max_uses && codeData.max_uses > 0) {
          const { data: updatedCode, error: quotaErr } = await supabase
            .from("redeem_codes")
            .update({ used_count: (codeData.used_count ?? 0) + 1 })
            .eq("code", codeData.code)
            .or(`used_count.is.null,used_count.lt.${codeData.max_uses}`)
            .select("code")
            .maybeSingle();

          if (quotaErr || !updatedCode) return;
        } else {
          await supabase
            .from("redeem_codes")
            .update({ used_count: (codeData.used_count ?? 0) + 1 })
            .eq("code", codeData.code);
        }

        // อัปเดต used_count ในแคช
        cachedCode.used_count = (codeData.used_count ?? 0) + 1;

        // 4. มอบรางวัล (แต้ม / เหรียญกาชา / ยศ)
        const granted = {};
        let pointsAdded = 0;
        let gachaCoinsAdded = 0;
        let roleGranted = null;

        const maxCap = getMaxPoints(message.member);

        if ((codeData.reward_type === "points" || codeData.reward_type === "both") && Number(codeData.points ?? 0) > 0) {
          pointsAdded = Number(codeData.points ?? 0);
          const pointRes = await addPointsWithCap(supabase, message.member, userId, pointsAdded);
          granted.pointsAdded = pointRes?.awarded ?? 0;
        }

        if ((codeData.reward_type === "gacha_coins" || codeData.reward_type === "both") && Number(codeData.gacha_coins ?? 0) > 0) {
          gachaCoinsAdded = Number(codeData.gacha_coins ?? 0);
          const { data: coinRow } = await supabase
            .from("user_points")
            .select("gacha_coins")
            .eq("discord_id", userId)
            .maybeSingle();

          const newCoins = Number(coinRow?.gacha_coins ?? 0) + gachaCoinsAdded;
          if (coinRow) {
            await supabase
              .from("user_points")
              .update({ gacha_coins: newCoins, updated_at: new Date().toISOString() })
              .eq("discord_id", userId);
          } else {
            await supabase
              .from("user_points")
              .insert({
                discord_id: userId,
                points: 0,
                max_cap: maxCap,
                gacha_coins: newCoins,
                updated_at: new Date().toISOString(),
              });
          }
          granted.gachaCoinsAdded = gachaCoinsAdded;
        }

        if ((codeData.reward_type === "role" || codeData.reward_type === "both") && codeData.role_id) {
          roleGranted = codeData.role_id;
          granted.roleGranted = roleGranted;
          try {
            if (message.member && !message.member.roles.cache.has(roleGranted)) {
              await message.member.roles.add(roleGranted, `Chat Redeem Code: ${codeData.code}`);
            }
          } catch (roleErr) {
            console.error(`[chatRedeem] Failed to add role ${roleGranted} to ${userId}:`, roleErr.message);
          }
        }

        // 5. บันทึกประวัติ redeem_logs
        await supabase.from("redeem_logs").insert({
          discord_id: userId,
          code: codeData.code,
          reward_details: granted,
          redeemed_at: new Date().toISOString(),
        });

        // 6. ใส่ Reaction Emoji (ถ้ากำหนดไว้)
        const reactionTarget = parseReactionEmoji(codeData.reaction_emoji);
        if (reactionTarget) {
          await message.react(reactionTarget).catch((err) => {
            console.warn(`[chatRedeem] Failed to react (${reactionTarget}) on code ${codeData.code}:`, err.message);
          });
        }

        // 7. ส่งข้อความ Reply (ถ้ากำหนดไว้) และลบอัตโนมัติหลัง 10 วินาที
        const replyTemplate = String(codeData.reply_message || "").trim();
        if (replyTemplate) {
          const renderedReply = renderReplyMessage(replyTemplate, {
            userId,
            code: codeData.code,
            pointsAdded,
            gachaCoinsAdded,
            roleGranted,
          });
          const replyMsg = await message
            .reply({
              content: renderedReply,
              allowedMentions: { users: [userId], roles: [] },
            })
            .catch(() => null);

          if (replyMsg) {
            setTimeout(() => {
              replyMsg.delete().catch(() => {});
            }, REPLY_DELETE_MS);
          }
        }
      } finally {
        redeemingLocks.delete(lockKey);
      }
    } catch (err) {
      console.error("[chatRedeem] messageCreate error:", err.message);
    }
  });

  console.log("🎁 [chatRedeem] ระบบรับโค้ดรางวัลผ่านห้องแชทพร้อมใช้งานแล้ว (RAM Cache 60s)");
}

module.exports = { setupChatRedeem };
