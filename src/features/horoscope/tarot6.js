// Horoscope/tarot6.js
// คำสั่ง "รูนประจำตัว" — สุ่มรูนทาโรต์ + ระบบ Mission

const { createClient } = require('@supabase/supabase-js');
const { safeRespond } = require("../../../utils/discordSafety");
const { MessageFlags }  = require('discord.js');
const cfg        = require('./settingtarot.json');
const sharedConfig = require('../../sharedSettings.json');
cfg.role_blacklist = sharedConfig.role_blacklist;
cfg.point_icon = sharedConfig.point_icon;
const infotarot4 = require('./Infotarot4.json');
const { blacklistPayload, cooldownContent, otherCommandsPayload } = require('../shared/tarotComponents');
const { processTriggerEvent } = require('../dailyQuest/questEngine');

// ─── Cooldown store (in-memory) ───────────────────────────────────────────────
const { getCooldown, setCooldown } = require('../../utils/cooldownManager');

// ─── Flag constants ───────────────────────────────────────────────────────────
const FLAG_V2        = MessageFlags.IsComponentsV2;  // 32768
const FLAG_EPHEMERAL = MessageFlags.Ephemeral;        // 64
const FLAG_V2_EPH    = FLAG_V2 | FLAG_EPHEMERAL;      // Component v2 + ephemeral
const OTHER_COMMANDS_ID = 'tarot6_other_commands';
const MISSION_CLAIM_ID  = 'tarot6_mission_claim';

// ─── Helper: random int ───────────────────────────────────────────────────────
function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// ─── Helper: สุ่มค่า stat จาก [min, max] ─────────────────────────────────────
function randStat(range) {
  return randInt(range[0], range[1]);
}

// ─── Helper: ดึง user row จาก user_points ────────────────────────────────────
async function getUserRow(supabase, userId) {
  const { data, error } = await supabase
    .from('user_points')
    .select('points, tarot_point, mission_claimed')
    .eq('discord_id', userId)
    .single();
  if (error) {
    if (error.code === 'PGRST116') return { points: 0, tarot_point: 0, mission_claimed: false };
    console.error('[tarot6] getUserRow error:', error.message);
    return { points: 0, tarot_point: 0, mission_claimed: false };
  }
  return data ?? { points: 0, tarot_point: 0, mission_claimed: false };
}

const { withUserPointLock, addPointsWithCap } = require('../../utils/pointManager');

// ─── Helper: เพิ่มแต้มผ่าน addPointsWithCap (ติด Daily Cap + Overflow Cap) และอัปเดต tarot_point ───
async function addPoints(supabase, userId, pointsDelta, tarotPointDelta = 0, member = null) {
  return withUserPointLock(userId, async () => {
    let newPoints = 0;
    if (pointsDelta > 0) {
      const pointRes = await addPointsWithCap(supabase, member, userId, pointsDelta);
      newPoints = pointRes?.points ?? 0;
    } else {
      const row = await getUserRow(supabase, userId);
      newPoints = row.points ?? 0;
    }

    let newTarotPoint = 0;
    if (tarotPointDelta !== 0) {
      const { data, error } = await supabase.rpc('add_tarot_points', {
        p_discord_id: userId,
        p_points_delta: 0,
        p_tarot_delta: tarotPointDelta,
      });
      if (error) {
        console.error('[tarot6] addTarotPoint RPC error:', error.message);
        const row = await getUserRow(supabase, userId);
        newTarotPoint = (row.tarot_point ?? 0) + tarotPointDelta;
        await supabase.from('user_points').upsert(
          { discord_id: userId, tarot_point: newTarotPoint },
          { onConflict: 'discord_id' }
        );
      } else {
        const rpcRow = data?.[0] ?? { new_tarot_point: 0 };
        newTarotPoint = rpcRow.new_tarot_point ?? rpcRow.tarot_point ?? 0;
      }
    } else {
      const row = await getUserRow(supabase, userId);
      newTarotPoint = row.tarot_point ?? 0;
    }

    return { newPoints, newTarotPoint };
  });
}

// ─── Helper: Progress Bar ─────────────────────────────────────────────────────
function buildProgressBar(tarotPoint) {
  const pb     = cfg.progress_bar;
  const filled = Math.min(Math.floor((tarotPoint / pb.max_points) * pb.slots), pb.slots);
  let bar = '';
  for (let i = 0; i < pb.slots; i++) {
    const isFill = i < filled;
    if (i === 0)                 bar += isFill ? pb.left_fill   : pb.left_empty;
    else if (i === pb.slots - 1) bar += isFill ? pb.right_fill  : pb.right_empty;
    else                         bar += isFill ? pb.middle_fill : pb.middle_empty;
  }
  return bar;
}

// ─── Helper: point icon emoji string ─────────────────────────────────────────
function pointIconStr() {
  const pi = cfg.point_icon;
  return pi.animated ? `<a:${pi.name}:${pi.id}>` : `<:${pi.name}:${pi.id}>`;
}

// ─── Payload: Loading ─────────────────────────────────────────────────────────
function buildLoadingPayload() {
  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: [
        { type: 14, spacing: 2 },
        { type: 12, items: [{ media: { url: 'https://cdn.discordapp.com/attachments/1524704267015819274/1524719085114490880/6166a23919b0f8ec.gif?ex=6a50c4cd&is=6a4f734d&hm=bc481beb865b1d665971e77be73971776fba968bdb38a425ee64070b57003411&' } }] },
        { type: 14, spacing: 2 },
        {
          type: 10,
          content:
            `## ${cfg.emojis.loading}︲__\` คำทำนายกำลังจะปรากฎ! 𓂃 \`__\n` +
            `คำทำนายนี้เป็นเพียงการคาดการณ์ อาจไม่ตรงกับความเป็นจริง ขอให้ใช้วิจารณญาณในการอ่าน และใช้งานเพื่อความบันเทิงน้า ${cfg.emojis.plant}\n`
        },
        { type: 14, spacing: 2 }
      ]
    }]
  };
}

// ─── Payload: Card Only (กรณีกดรับรางวัลไปแล้ว) ──────────────────────────────
function buildCardPayload(card, stats, earnedPoints) {
  const pi = cfg.point_icon;
  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: [
        { type: 12, items: [{ media: { url: card.img } }] },
        { type: 14, spacing: 2 },
        {
          type: 10,
          content:
            `## <:bee20000:1256669436350562355>︲__\` ${card.name} ₊ ${card.meaning} 𓂃 \`__\n` +
            `-# ${card.prediction} <:cuteplant:1152834055528783872>`
        },
        { type: 14, spacing: 2, divider: true },
        {
          type: 10,
          content:
            `### 🔥⠀ระดับพลังงาน\n` +
            `>>> (💕)︰ความรัก **${stats.love}%**\n` +
            `(🍀)︰โชค **${stats.luck}%**\n` +
            `(💰)︰การเงิน **${stats.money}%**\n` +
            `(✨)︰เสน่ห์ **${stats.charm}%**`
        },
        { type: 14, spacing: 2, divider: true },
        {
          type: 10,
          content: `- 💖⠀**สรุปความรัก**\n  - ${card.summary}`
        },
        {
          type: 10,
          content: `- 💌⠀**ข้อความจากรูน**\n  - "${card.msg}"`
        },
        { type: 14, spacing: 2 },
        {
          type: 1,
          components: [
            {
              type:      2,
              style:     1,
              custom_id: OTHER_COMMANDS_ID,
              label:     '︲ดูดวงแบบอื่น',
              emoji:     { id: '1256669436350562355', name: 'bee20000', animated: false },
              flow:      { actions: [] }
            },
            {
              type:  2,
              style: 5,
              label: '︲ดูดวงฟรี!',
              emoji: { id: "1428305759078187018", name: "19381purpleween", animated: false },
              url:   `https://discord.com/channels/1144251788493602848/${cfg.channels.horoscope_info_channel}`
            }
          ]
        }
      ]
    }]
  };
}

// ─── Payload: Mission + Card รวมกัน (ส่ง reply เดียว) ────────────────────────
function buildCombinedPayload(card, stats, earnedPoints, tarotPoint, isComplete) {
  const pi = cfg.point_icon;
  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: [
        // ── Mission block ──────────────────────────────────────────────────────
        { type: 14, spacing: 2 },
        {
          type: 9,
          components: [{
            type: 10,
            content:
              `## ${cfg.emojis.gift}︲__\` 𝖬𝗂𝗌𝗌𝗂𝗈𝗇 ₊ ภารกิจรับยศฟรี! 𓂃 \`__\n` +
              `- **ภารกิจของเธอ:** เพียงใช้คำสั่งดูดวง คำสั่งไหนก็ได้รวมกัน ${cfg.mission_target} ครั้ง ก็รับยศพิเศษจากคาเฟ่หมีไปเลย ${cfg.emojis.sparkles}\n` +
              `- **ยศที่คุณจะได้รับ:** **\`@ヽเจ้าหมีสายมู ✱\` + ${pointIconStr()} ${cfg.mission_reward_points}**\n\n` +
              `**ความคืบหน้า ${tarotPoint}/${cfg.mission_target}**\n` +
              `## ${buildProgressBar(tarotPoint)}`
          }],
          accessory: {
            type: 11,
            media: { url: 'https://cdn.discordapp.com/attachments/1524704267015819274/1524727868662480976/64603-purpleween.png?ex=6a50ccfb&is=6a4f7b7b&hm=d76a4fa4455b54b794b5879e1aeaaccc3370dff4facfaf1362a71299d413161f&' }
          }
        },
        { type: 14, spacing: 1, divider: false },
        {
          type: 1,
          components: [{
            type:      2,
            style:     isComplete ? 3 : 1,
            custom_id: MISSION_CLAIM_ID,
            label:     '︲กดรับรางวัล',
            emoji:     { id: "1358584609087946867", name: "50121checkmark", animated: false },
            disabled:  !isComplete,
            flow:      { actions: [] }
          }]
        },
        // ── Separator ─────────────────────────────────────────────────────────
        { type: 14, spacing: 2 },
        // ── Card block ────────────────────────────────────────────────────────
        { type: 12, items: [{ media: { url: card.img } }] },
        { type: 14, spacing: 2 },
        {
          type: 10,
          content:
            `## <:bee20000:1256669436350562355>︲__\` ${card.name} ₊ ${card.meaning} 𓂃 \`__\n` +
            `-# ${card.prediction} <:cuteplant:1152834055528783872>`
        },
        { type: 14, spacing: 2, divider: true },
        {
          type: 10,
          content:
            `### 🔥⠀ระดับพลังงาน\n` +
            `>>> (💕)︰ความรัก **${stats.love}%**\n` +
            `(🍀)︰โชค **${stats.luck}%**\n` +
            `(💰)︰การเงิน **${stats.money}%**\n` +
            `(✨)︰เสน่ห์ **${stats.charm}%**`
        },
        { type: 14, spacing: 2, divider: true },
        {
          type: 10,
          content: `- 💖⠀**สรุปความรัก**\n  - ${card.summary}`
        },
        {
          type: 10,
          content: `- 💌⠀**ข้อความจากรูน**\n  - "${card.msg}"`
        },
        { type: 14, spacing: 2 },
        {
          type: 1,
          components: [
            {
              type:      2,
              style:     1,
              custom_id: OTHER_COMMANDS_ID,
              label:     '︲ดูดวงแบบอื่น',
              emoji:     { id: '1256669436350562355', name: 'bee20000', animated: false },
              flow:      { actions: [] }
            },
            {
              type:  2,
              style: 5,
              label: '︲ดูดวงฟรี!',
              emoji: { id: "1428305759078187018", name: "19381purpleween", animated: false },
              url:   `https://discord.com/channels/1144251788493602848/${cfg.channels.horoscope_info_channel}`
            }
          ]
        }
      ]
    }]
  };
}

// ─── Setup ───────────────────────────────────────────────────────────────────
function setupTarot6(client) {
  const { getSupabaseClient } = require('../../services/supabaseClient');
  const supabase = getSupabaseClient();

  // ── Listener: ข้อความ "รูนประจำตัว" ────────────────────────────────────
  client.on('messageCreate', async (message) => {
    if (!message.guild)     return;
    if (message.author.bot) return;
    if (message.channel.id !== cfg.channel_id) return;
    if (message.content.trim() !== 'รูนประจำตัว') return;

    const member = message.member;
    const userId = message.author.id;

    // ── ตรวจ Blacklist Role ─────────────────────────────────────────────────
    const isBlacklisted = cfg.role_blacklist.some(id => member.roles.cache.has(id));
    if (isBlacklisted) {
      const sent = await message.reply(blacklistPayload(userId));
      setTimeout(() => sent.delete().catch(() => {}), 5000);
      return;
    }

    // ── ตรวจ Cooldown ────────────────────────────────────────────────────────
    const isPremium  = cfg.role_premium.some(id => member.roles.cache.has(id));
    const cdDuration = isPremium ? cfg.cooldown_premium_ms : cfg.cooldown_normal_ms;
    const now        = Date.now();
    const cdExpiry   = await getCooldown(supabase, userId, 'tarot6');

    if (now < cdExpiry) {
      await message.reply({ content: cooldownContent(userId, Math.floor(cdExpiry / 1000)) });
      return;
    }
    await setCooldown(supabase, userId, 'tarot6', now + cdDuration);

    // ── ส่ง Loading reply ────────────────────────────────────────────────────
    const loadingMsg = await message.reply(buildLoadingPayload());

    // ── เตรียมข้อมูลทั้งหมดระหว่างรอ 5 วินาที ────────────────────────────────
    const [userRow] = await Promise.all([
      getUserRow(supabase, userId),
      new Promise(r => setTimeout(r, 5000))
    ]);
    const tarotPoint = userRow.tarot_point ?? 0;

    // ── สุ่มรูน (1–24) จาก Infotarot4.json + สุ่ม stats + แต้ม ─────────────
    const cardId       = String(randInt(1, 24));
    const card         = infotarot4.cards[cardId];
    const tpl          = infotarot4.statsTemplate;
    const stats = {
      love:  randStat(tpl.love),
      luck:  randStat(tpl.luck),
      money: randStat(tpl.money),
      charm: randStat(tpl.charm),
    };
    const earnedPoints = randInt(cfg.point_reward_min, cfg.point_reward_max);

    // ── ตรวจว่ากดรับรางวัลไปแล้วหรือยัง ──────────────────────────────────────
    const alreadyClaimed = userRow.mission_claimed === true;

    // ── บันทึกแต้มลง Supabase (atomic) ──────────────────────────────────────
    const tarotDelta        = alreadyClaimed ? 0 : Math.min(1, cfg.mission_target - tarotPoint);
    const { newTarotPoint } = await addPoints(supabase, userId, 0, tarotDelta);
    const missionComplete   = newTarotPoint >= cfg.mission_target;

    // ── บันทึกความคืบหน้า Daily Quest (horoscope_usage) ──────────────────────
    processTriggerEvent(client, supabase, message.author, 'horoscope_usage', {
      channelId: message.channel.id,
      parentId: message.channel.parentId,
      tarotType: 'tarot6',
      commandName: 'รูนประจำตัว',
      member: message.member,
      amount: 1
    }).catch(err => console.error('[tarot6] processTriggerEvent error:', err.message));

    // ── ลบ loading + ส่ง result พร้อมกัน ─────────────────────────────────────
    const deletePromise = loadingMsg.deletable
      ? loadingMsg.delete().catch(err => console.error('[tarot6] delete loading error:', err.message))
      : Promise.resolve();

    const sendPromise = alreadyClaimed
      ? message.reply(buildCardPayload(card, stats, earnedPoints))
      : message.reply(buildCombinedPayload(card, stats, earnedPoints, newTarotPoint, missionComplete));

    await Promise.all([deletePromise, sendPromise]);
  });

  // ── Listener: Interaction (ปุ่ม) ────────────────────────────────────────────
  client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton()) return;

    const { customId, user, member } = interaction;

    // ── ปุ่ม: ดูดวงแบบอื่น ─────────────────────────────────────────────────
    if (customId === OTHER_COMMANDS_ID) {
      const payload = otherCommandsPayload();
      await safeRespond(interaction, {
        flags:      FLAG_V2_EPH,
        components: payload.components
      });
      return;
    }

    // ── ปุ่ม: กดรับรางวัล Mission ─────────────────────────────────────────
    if (customId === MISSION_CLAIM_ID) {
      try {
        await interaction.deferUpdate();

        const userRow    = await getUserRow(supabase, user.id);
        const tarotPoint = userRow.tarot_point ?? 0;

        if (tarotPoint < cfg.mission_target) {
          await interaction.followUp({
            flags:   FLAG_EPHEMERAL,
            content: '❌ แต้มดูดวงของคุณยังไม่ครบนะคะ!'
          });
          return;
        }

        if (userRow.mission_claimed === true) {
          await interaction.followUp({
            flags:   FLAG_EPHEMERAL,
            content: '✅ คุณรับรางวัลภารกิจนี้ไปแล้วนะคะ!'
          });
          return;
        }

        const { data: claimedRow, error: claimErr } = await supabase
          .from('user_points')
          .update({ mission_claimed: true })
          .eq('discord_id', user.id)
          .or('mission_claimed.is.null,mission_claimed.eq.false')
          .select('discord_id')
          .maybeSingle();

        if (claimErr || !claimedRow) {
          await interaction.followUp({
            flags:   FLAG_EPHEMERAL,
            content: '✅ คุณรับรางวัลภารกิจนี้ไปแล้วนะคะ!'
          });
          return;
        }

        // เพิ่ม Role
        try {
          if (!member.roles.cache.has(cfg.mission_reward_role)) {
            await member.roles.add(cfg.mission_reward_role);
          }
        } catch (err) {
          console.error('[tarot6] addRole error:', err.message);
        }

        // เพิ่มแต้มรางวัล
        await addPoints(supabase, user.id, cfg.mission_reward_points, 0);

        // อัปเดตปุ่ม (Recursive)
        const updateButtonDeep = (components) => {
          return components.map(c => {
            let comp = typeof c.toJSON === 'function' ? c.toJSON() : { ...c };

            if (comp.custom_id === MISSION_CLAIM_ID) {
              return {
                ...comp,
                label:    '︲รับรางวัลเรียบร้อย!',
                emoji:    { id: '1358584609087946867', name: '50121checkmark', animated: false },
                disabled: true,
                style:    1
              };
            }

            if (comp.components) {
              comp.components = updateButtonDeep(comp.components);
            }
            return comp;
          });
        };

        const updatedComponents = updateButtonDeep(interaction.message.components);

        await interaction.editReply({
          flags:      FLAG_V2,
          components: updatedComponents
        });

      } catch (error) {
        if (error.code !== 40060 && error.code !== 10062) {
          console.error('[tarot6] Mission Claim Error:', error);
        }
      }
    }
  });

  console.log('[tarot6] ✅ ระบบดูดวง tarot6 พร้อมใช้งาน');
}

module.exports = { setupTarot6 };
