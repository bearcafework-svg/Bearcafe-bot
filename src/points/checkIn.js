// points/checkIn.js
// ระบบเช็กอินรับแต้มแบบใหม่

const { createClient } = require('@supabase/supabase-js');
const { MessageFlags } = require('discord.js');
const cfg = require('./settingCheckIn.json');
const sharedConfig = require('../sharedSettings.json');
cfg.role_blacklist = sharedConfig.role_blacklist;
cfg.point_icon = sharedConfig.point_icon;
const { blacklistPayload, cooldownContent } = require('../features/shared/tarotComponents');

// ─── Cooldown store (in-memory) ───────────────────────────────────────────────
const { getCooldown, setCooldown } = require('../utils/cooldownManager');
const { addPointsWithCap } = require('../utils/pointManager');

const FLAG_V2 = MessageFlags.IsComponentsV2; // 32768
const FLAG_EPHEMERAL = MessageFlags.Ephemeral; // 64
const STREAK_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 ชั่วโมง

function getThaiDateKey(date = new Date()) {
  const thaiTime = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  return thaiTime.toISOString().slice(0, 10);
}

/**
 * คำนวณ Streak จากข้อมูลล่าสุดของสมาชิก (ไม่แก้ DB จนกว่าจะแจกแต้มสำเร็จ)
 */
async function calculateCheckInStreak(supabase, userId, nowMs) {
  const todayKey = getThaiDateKey(new Date(nowMs));
  const fallback = {
    newStreak: 1,
    previousStreak: 0,
    wasReset: false,
    streakIncremented: true,
    streakBonusPoints: 0,
    milestoneCoinAwarded: 0,
    currentCoins: 0,
    streakExpiryTimestamp: Math.floor((nowMs + STREAK_EXPIRY_MS) / 1000),
    todayKey
  };

  if (!supabase) return fallback;

  try {
    const { data, error } = await supabase
      .from('user_points')
      .select('checkin_streak, last_checkin_at, last_checkin_date, gacha_coins')
      .eq('discord_id', userId)
      .maybeSingle();

    if (error) {
      console.error('[checkIn] Streak fetch error:', error.message);
      return fallback;
    }

    const currentStreak = Number(data?.checkin_streak || 0);
    const currentCoins = Number(data?.gacha_coins || 0);
    const lastCheckinMs = data?.last_checkin_at ? new Date(data.last_checkin_at).getTime() : 0;
    const lastCheckinDate = data?.last_checkin_date || null;

    let newStreak = 1;
    let wasReset = false;
    let streakIncremented = true;

    if (!lastCheckinMs) {
      newStreak = 1;
    } else if (nowMs - lastCheckinMs > STREAK_EXPIRY_MS) {
      wasReset = currentStreak > 0;
      newStreak = 1;
    } else if (lastCheckinDate === todayKey) {
      newStreak = Math.max(1, currentStreak);
      streakIncremented = false;
    } else {
      newStreak = Math.max(0, currentStreak) + 1;
    }

    // วันแรก (รวมถึงวันที่เริ่มนับใหม่หลังเสียไฟ) จะยังไม่ได้แต้มโบนัส
    const streakBonusPoints = newStreak <= 1 ? 0 : Math.min(newStreak * 10, 100);
    const milestoneCoinAwarded = streakIncremented && newStreak > 0 && newStreak % 7 === 0 ? 1 : 0;

    return {
      newStreak,
      previousStreak: currentStreak,
      wasReset,
      streakIncremented,
      streakBonusPoints,
      milestoneCoinAwarded,
      currentCoins,
      streakExpiryTimestamp: Math.floor((nowMs + STREAK_EXPIRY_MS) / 1000),
      todayKey
    };
  } catch (err) {
    console.error('[checkIn] Streak calculation exception:', err.message);
    return fallback;
  }
}

async function saveCheckInStreak(supabase, userId, nowMs, streakInfo) {
  if (!supabase || !streakInfo) return;
  try {
    const updatePayload = {
      checkin_streak: streakInfo.newStreak,
      last_checkin_at: new Date(nowMs).toISOString(),
      last_checkin_date: streakInfo.todayKey,
      updated_at: new Date(nowMs).toISOString()
    };
    if (streakInfo.milestoneCoinAwarded > 0) {
      updatePayload.gacha_coins = streakInfo.currentCoins + streakInfo.milestoneCoinAwarded;
    }
    const { error } = await supabase
      .from('user_points')
      .update(updatePayload)
      .eq('discord_id', userId);

    if (error) {
      console.error('[checkIn] Streak save error:', error.message);
    }
  } catch (err) {
    console.error('[checkIn] Streak save exception:', err.message);
  }
}

// ─── Random Reward ────────────────────────────────────────────────────────────
function rollReward() {
  const totalWeight = cfg.tiers.reduce((sum, t) => sum + Math.max(0, Number(t.rate || 0)), 0);
  if (totalWeight <= 0) return cfg.tiers[0];
  const roll = Math.random() * totalWeight;
  let cumulative = 0;
  for (const tier of cfg.tiers) {
    cumulative += Math.max(0, Number(tier.rate || 0));
    if (roll <= cumulative) {
      return tier;
    }
  }
  return cfg.tiers[0]; // Fallback to common
}

function getMaxPoints(member) {
  let maxPoints = cfg.DEFAULT_CAP || 750;
  if (!member || !member.roles) return maxPoints;
  for (const [roleId, cap] of Object.entries(cfg.ROLE_CAPS || {})) {
    if (member.roles.cache.has(roleId)) {
      if (cap > maxPoints) maxPoints = cap;
    }
  }
  const limitedRoleId = cfg?.limited_role?.role_id || '1383998275711012956';
  const bonusCap = cfg?.limited_role?.bonus_max_cap ?? 15000;
  if (member.roles.cache.has(limitedRoleId)) {
    maxPoints += bonusCap;
  }
  return maxPoints;
}

// ─── Payloads ─────────────────────────────────────────────────────────────────
function buildLoadingPayload(randomMessage) {
  const containerComponents = [];
  if (cfg.loading_gif) {
    containerComponents.push({ type: 12, items: [{ media: { url: cfg.loading_gif } }] });
    containerComponents.push({ type: 14, spacing: 2 });
  }

  containerComponents.push({
    type: 10,
    content: `## <a:rollingstar:1150845686628229151>︲__\` 𝖱𝖾𝗐𝖺𝗋𝖽 𝖱𝗈𝗎𝗅𝖾𝗍𝗍𝖾 ₊ กำลังสุ่มรางวัล . . . \`__\n> **Tips ʕ≧ᴥ≦ʔ** *${randomMessage}* <:cuteplant:1152834055528783872>`
  });

  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: containerComponents
    }]
  };
}

function buildClaimPayload(tier, nextCooldownTimestamp, premiumRoleInfo, streakInfo, userId) {
  const bonusPoints = streakInfo?.streakBonusPoints || 0;
  const totalPoints = tier.points + bonusPoints;
  const currentStreak = streakInfo?.newStreak || 1;

  let headerContent = `## <:68492gift:1276130500410605609>︲__\` 𝖢𝗅𝖺𝗂𝗆 𝖱𝖾𝗐𝖺𝗋𝖽 ₊ ยินดีด้วยคุณได้รับ ${totalPoints.toLocaleString()} 𓂃 \`__\n`;
  if (premiumRoleInfo) {
    headerContent += `-# สุดยอด! ${premiumRoleInfo.emoji}**︲\`@${premiumRoleInfo.name}\`** ปลดล็อกความสามารถสุดพิเศษ ทำให้เวลาในการเช็กอินลดลงแบบเห็นได้ชัด!\n`;
  }

  let tipLine;
  if (streakInfo?.wasReset) {
    tipLine = `> **𝖶𝖺𝗋𝗇𝗂𝗇𝗀 ʕ≧ᴥ≦ʔ** *ไฟเดิม (${streakInfo.previousStreak} วัน) หมดอายุแล้ว — เริ่มนับใหม่ **1 วัน***`;
  } else if (bonusPoints > 0) {
    tipLine = `> **Tips ʕ≧ᴥ≦ʔ** *เช็กอินต่อเนื่องรับโบนัส <:strawberryv2:1520439075100688614> __+${bonusPoints.toLocaleString()} แต้ม__*`;
  } else {
    tipLine = `> **Tips ʕ≧ᴥ≦ʔ** *จุดไฟวันแรกแล้ว! เช็กอินต่อพรุ่งนี้เพื่อรับโบนัส <:strawberryv2:1520439075100688614> __+20 แต้ม__*`;
  }

  let coinLine;
  if (streakInfo?.milestoneCoinAwarded > 0) {
    coinLine = `<:line:1144701793989840997> <:GachaCoin_bearcafe:1292889186403090482>︰**ครบ ${currentStreak} วัน!** รับฟรี **__+${streakInfo.milestoneCoinAwarded} เหรียญ__** เรียบร้อยแล้ว!`;
  } else {
    const daysUntilCoin = 7 - (currentStreak % 7);
    coinLine = `<:line:1144701793989840997> <:GachaCoin_bearcafe:1292889186403090482>︰เช็กอินอีก **${daysUntilCoin} วัน** รับฟรี **__1 เหรียญ__**`;
  }

  const sectionContent =
    `${tipLine}\n\n` +
    `${coinLine}\n` +
    `<:line:1144701793989840997> <:cuteplant:1152834055528783872>︰รักษาไฟ ก่อน <t:${streakInfo?.streakExpiryTimestamp || nextCooldownTimestamp}:R> (หากเกิน 24 ชม. จะรีเซ็ต)\n` +
    `<:line:1144701793989840997> <a:7596clock:1160230591892029510>︰กลับมาเช็กอินได้ใน <t:${nextCooldownTimestamp}:R> `;

  const containerComponents = [
    { type: 12, items: [{ media: { url: tier.url } }] },
    { type: 10, content: headerContent },
    { type: 14, spacing: 2 },
    {
      type: 9,
      components: [{ type: 10, content: sectionContent }],
      accessory: {
        type: 2,
        style: 2,
        custom_id: `checkin_fire_badge_${userId}`,
        disabled: true,
        label: String(currentStreak),
        emoji: {
          id: "1569807842242728026",
          name: "391906fire",
          animated: true
        }
      }
    },
    { type: 14, spacing: 1, divider: false },
    {
      type: 1,
      components: [
        {
          type: 2,
          style: 5,
          label: "︲เช็กแต้ม / แลกยศ",
          emoji: { id: "1522154708200849449", name: "bagpack_icon", animated: false },
          url: "https://discord.com/channels/1144251788493602848/1524123727724417276"
        }
      ]
    }
  ];

  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: containerComponents
    }]
  };
}

// ─── Setup ────────────────────────────────────────────────────────────────
function setupCheckIn(client) {
  const { getSupabaseClient } = require('../services/supabaseClient');
  const supabase = getSupabaseClient();

  client.on('messageCreate', async (message) => {
    if (!message.guild) return;
    if (message.author.bot) return;
    if (message.channel.id !== cfg.channel_id) return;
    
    // ต้องพิมพ์คำว่า "เช็กอิน" หรือ "เช็คอิน" เป๊ะๆ
    const contentText = message.content.trim();
    if (contentText !== 'เช็กอิน') return;

    const member = message.member;
    const userId = message.author.id;

    // ── ตรวจ Blacklist Role ─────────────────────────────────────────────────
    const isBlacklisted = cfg.role_blacklist.some(id => member.roles.cache.has(id));
    if (isBlacklisted) {
      const sent = await message.reply(blacklistPayload(userId));
      setTimeout(() => sent.delete().catch(() => {}), 5000);
      return;
    }

    // ── ตรวจสอบ Cooldown ──────────────────────────────────────────────────────
    const has1h = member.roles.cache.has(cfg.roles.premium_1h);
    const has2h = member.roles.cache.has(cfg.roles.premium_2h);
    const has4h = member.roles.cache.has(cfg.roles.premium_4h);
    const has5h = member.roles.cache.has(cfg.roles.premium_5h);
    
    let cdDuration = cfg.cooldown_ms.normal;
    if (has1h) cdDuration = cfg.cooldown_ms.premium_1h;
    else if (has2h) cdDuration = cfg.cooldown_ms.premium_2h;
    else if (has4h) cdDuration = cfg.cooldown_ms.premium_4h;
    else if (has5h) cdDuration = cfg.cooldown_ms.premium_5h;

    const now = Date.now();
    const cdExpiry = await getCooldown(supabase, userId, 'checkIn');
    
    if (now < cdExpiry) {
      const readyTimestamp = Math.floor(cdExpiry / 1000);
      await message.reply({ content: cooldownContent(userId, readyTimestamp) });
      return;
    }

    message.react('1358584609087946867').catch(() => {});

    // ตั้งค่า Cooldown ล่วงหน้า ป้องกันคนสแปมส่งข้อความรัวๆ
    const nextExpiry = now + cdDuration;
    await setCooldown(supabase, userId, 'checkIn', nextExpiry);

    // ── แสดงข้อความ Loading ────────────────────────────────────────────────
    const randomMsgIndex = Math.floor(Math.random() * cfg.random_messages.length);
    const loadingMessageText = cfg.random_messages[randomMsgIndex];
    const loadingPayload = buildLoadingPayload(loadingMessageText);
    
    const sentMsg = await message.reply(loadingPayload);

    // ── หน่วงเวลา 7 วินาที ─────────────────────────────────────────────────
    await new Promise(resolve => setTimeout(resolve, 7000));

    // ── สุ่มรางวัล & คำนวณ Streak + แจกแต้ม ───────────────────────────────────
    const rewardTier = rollReward();
    const streakInfo = await calculateCheckInStreak(supabase, userId, now);
    await addPointsWithCap(supabase, member, userId, rewardTier.points + streakInfo.streakBonusPoints);
    await saveCheckInStreak(supabase, userId, now, streakInfo);

    // ── สร้างข้อความเคลมรางวัลและอัปเดต ──────────────────────────────────────────
    let premiumRoleInfo = null;
    if (has1h) {
      premiumRoleInfo = {
        name: member.guild.roles.cache.get(cfg.roles.premium_1h)?.name || 'Premium',
        emoji: '<:Limited_26:1542162263253848164>'
      };
    } else if (has2h) {
      premiumRoleInfo = {
        name: member.guild.roles.cache.get(cfg.roles.premium_2h)?.name || 'Premium',
        emoji: '<:GoldenBean:1521243296956027041>'
      };
    } else if (has4h) {
      premiumRoleInfo = {
        name: member.guild.roles.cache.get(cfg.roles.premium_4h)?.name || 'Premium',
        emoji: '<:SilverBean:1521243279159591083>'
      };
    } else if (has5h) {
      premiumRoleInfo = {
        name: member.guild.roles.cache.get(cfg.roles.premium_5h)?.name || 'Premium',
        emoji: '<:BronzeBean:1521243258582335508>'
      };
    }
    
    const nextExpiryTimestamp = Math.floor(nextExpiry / 1000);
    const claimPayload = buildClaimPayload(rewardTier, nextExpiryTimestamp, premiumRoleInfo, streakInfo, userId);

    // แก้ไขข้อความ loading เดิมเป็นผลรางวัล (fallback reply หากแก้ไขไม่ได้)
    await sentMsg.edit(claimPayload).catch(async () => {
      await message.reply(claimPayload).catch(() => message.channel.send(claimPayload).catch(() => {}));
    });
  });

  console.log('[checkIn] Module loaded successfully');
}

module.exports = { setupCheckIn };
