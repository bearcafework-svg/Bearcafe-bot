const { getSupabaseClient } = require('../services/supabaseClient');
const { MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const cfg = require('./settingCheckIn.json');
const sharedConfig = require('../sharedSettings.json');
cfg.role_blacklist = sharedConfig.role_blacklist;
const { blacklistPayload } = require('../features/shared/tarotComponents');

const FLAG_V2 = 32768; // MessageFlags.IsComponentsV2
const FLAG_EPHEMERAL = 64; // MessageFlags.Ephemeral

const { getTodayBangkok, getDailyCap, getOverflowCap, getDailyResetTimestamp, checkAndCleanExpiredOverflow, autoDrainOverflow, withUserPointLock, addPointsWithCap } = require('../utils/pointManager');
const { getActiveCapBuffs, getUserPotionInventory, activateCapPotion, formatPotionEmoji, getPotionButtonEmoji } = require('../utils/potionManager');

const LIMITED_ROLE_ID = cfg?.limited_role?.role_id || '1383998275711012956';
const LIMITED_BONUS_CAP = cfg?.limited_role?.bonus_max_cap ?? 15000;

function getMaxPoints(member) {
  let maxPoints = cfg.DEFAULT_CAP;
  if (!member || !member.roles) return maxPoints;
  for (const [roleId, cap] of Object.entries(cfg.ROLE_CAPS)) {
    if (member.roles.cache.has(roleId)) {
      if (cap > maxPoints) maxPoints = cap;
    }
  }
  if (member.roles.cache.has(LIMITED_ROLE_ID)) {
    maxPoints += LIMITED_BONUS_CAP;
  }
  return maxPoints;
}

async function getUserData(supabase, userId, member = null) {
  // 1. Drain overflow if available
  const drainRes = await autoDrainOverflow(supabase, member, userId);

  // 2. Fetch user data
  const { data } = await supabase
    .from('user_points')
    .select('points, cakes, daily_points, last_reset_date, overflow_points, overflow_expires_at')
    .eq('discord_id', userId)
    .maybeSingle();

  let points = data?.points ?? 0;
  let cakes = data?.cakes ?? 0;
  const today = getTodayBangkok();
  let dailyPoints = (data?.last_reset_date === today) ? (data?.daily_points ?? 0) : 0;
  let overflowPoints = data?.overflow_points ?? 0;
  let overflowExpiresAt = data?.overflow_expires_at ?? null;

  if (member) {
    const maxPoints = getMaxPoints(member);
    await supabase
      .from('user_points')
      .update({ max_cap: maxPoints })
      .eq('discord_id', userId);
  }

  const buffRes = await getActiveCapBuffs(supabase, userId);

  return {
    points,
    cakes,
    dailyPoints,
    overflowPoints,
    overflowExpiresAt,
    drained: drainRes?.drained ?? 0,
    dailyBonus: buffRes.dailyBonus || 0,
    maxBonus: buffRes.maxBonus || 0,
    activeBuffs: buffRes.activeBuffs || []
  };
}

function buildPotionInventoryPayload(activeBuffs = [], inventory = [], statusNotice = null) {
  const containerComponents = [
    {
      type: 10,
      content: "## <:bee20000:1256669436350562355>๏ธฒ__` ๐–ฏ๐—๐—๐—๐—๐—๐— โ เธเธฅเธฑเธเธเธงเธ”เธขเธฒ & เธเธฑเธเธเธญเธเธเธฑเธ ๐“ `__"
    },
    {
      type: 14,
      spacing: 2
    }
  ];

  if (statusNotice) {
    containerComponents.push({
      type: 10,
      content: statusNotice
    });
    containerComponents.push({
      type: 14,
      spacing: 1,
      divider: false
    });
  }

  let activeContent = "### โจ๏ธฒเธเธฑเธเธ—เธตเนเธเธณเธฅเธฑเธเนเธเนเธเธฒเธเธญเธขเธนเน\n";
  if (activeBuffs.length === 0) {
    activeContent += "- เธขเธฑเธเนเธกเนเธกเธตเธเธฑเธเธ—เธตเนเน€เธเธดเธ”เนเธเนเธเธฒเธเธญเธขเธนเนเธเนเธฐ";
  } else {
    for (const buff of activeBuffs) {
      const emojiStr = formatPotionEmoji(buff);
      const expTs = Math.floor(new Date(buff.buff_expires_at).getTime() / 1000);
      const parts = [];
      if (buff.daily_bonus > 0) parts.push(`เน€เธเธดเนเธกเนเธ•เนเธกเธฃเธฑเธเธงเธฑเธเธเธตเน **+${Number(buff.daily_bonus).toLocaleString()}**`);
      if (buff.max_bonus > 0) parts.push(`เน€เธเธดเนเธกเนเธ•เนเธกเธเธฑเธเธเธธเธเธฑเธ **+${Number(buff.max_bonus).toLocaleString()}**`);
      activeContent += `- ${emojiStr} **${buff.potion_name}** โ€” ${parts.join(', ')} (เธซเธกเธ”เธญเธฒเธขเธธ <t:${expTs}:R>)\n`;
    }
    activeContent += "-# เธซเธกเธฒเธขเน€เธซเธ•เธธ: เธซเธฒเธเธเธฑเธเธเธขเธฒเธขเธเธฃเธฐเน€เธเนเธฒเธซเธกเธ”เธญเธฒเธขเธธ เธเธฃเธธเธ“เธฒเนเธเนเนเธ•เนเธกเธเนเธญเธเธซเธกเธ”เน€เธงเธฅเธฒ เธกเธดเธเธฐเธเธฑเนเธเธชเนเธงเธเธ—เธตเนเน€เธเธดเธเน€เธเธ”เธฒเธเธเธเธ•เธดเธเธฐเธ–เธนเธเธเธฃเธฑเธเธฅเธ”เธ•เธฒเธกเธเธ•เธดเธเธฒ";
  }

  containerComponents.push({
    type: 10,
    content: activeContent.trimEnd()
  });

  containerComponents.push({
    type: 14,
    spacing: 2,
    divider: true
  });

  let invContent = "### ๐’๏ธฒเธเธงเธ”เธขเธฒเนเธเธเธฅเธฑเธเธเธญเธเธเธธเธ“ (เน€เธฅเธทเธญเธเธ”เนเธฒเธเธฅเนเธฒเธเน€เธเธทเนเธญเธเธ”เนเธเน)\n";
  if (inventory.length === 0) {
    invContent += "- เธขเธฑเธเนเธกเนเธกเธตเธเธงเธ”เธขเธฒเนเธเธเธฅเธฑเธเธเนเธฐ (เธชเธฒเธกเธฒเธฃเธ–เธชเธธเนเธกเธฅเธธเนเธเธฃเธฑเธเนเธ”เนเธเธฒเธเธ•เธนเนเนเธขเธเน€เธซเธฃเธตเธขเธ)";
  } else {
    inventory.slice(0, 25).forEach((item, idx) => {
      const emojiStr = formatPotionEmoji(item);
      const expText = item.item_expires_at
        ? `เธซเธกเธ”เธญเธฒเธขเธธเธซเธฒเธเนเธกเนเนเธเน <t:${Math.floor(new Date(item.item_expires_at).getTime() / 1000)}:R>`
        : "เนเธกเนเธซเธกเธ”เธญเธฒเธขเธธ";
      invContent += `${idx + 1}. ${emojiStr} **${item.potion_name}** (\`${item.duration_days} เธงเธฑเธ\`) โ€” ${expText}\n`;
    });
    invContent += "-# เนเธเนเธเธฑเธเธ•เนเธฒเธเธเธฃเธฐเน€เธ เธ—เธเธฃเนเธญเธกเธเธฑเธเนเธ”เน เธซเธฒเธเนเธเนเธเธฃเธฐเน€เธ เธ—เน€เธ”เธตเธขเธงเธเธฑเธเธฃเธฐเธเธเธเธฐเธ—เธเน€เธงเธฅเธฒเน€เธเธดเนเธกเนเธซเนเธเนเธฐ";
  }

  containerComponents.push({
    type: 10,
    content: invContent.trimEnd()
  });

  if (inventory.length > 0) {
    const selectOptions = inventory.slice(0, 25).map((item) => {
      const descParts = [];
      if (item.daily_bonus > 0) descParts.push(`+${Number(item.daily_bonus).toLocaleString()} เนเธ•เนเธกเธฃเธฑเธเธงเธฑเธเธเธตเน`);
      if (item.max_bonus > 0) descParts.push(`+${Number(item.max_bonus).toLocaleString()} เธเธทเนเธเธ—เธตเนเธเธฃเธฐเน€เธเนเธฒ`);
      return {
        label: `${item.potion_name} (${item.duration_days} เธงเธฑเธ)`.slice(0, 100),
        value: `potion_${item.id}`,
        description: (descParts.join(', ') || 'เน€เธเธดเธ”เนเธเนเธเธฒเธเธเธฑเธเธเธงเธ”เธขเธฒ').slice(0, 100),
        emoji: getPotionButtonEmoji(item)
      };
    });

    containerComponents.push({
      type: 14,
      spacing: 1,
      divider: false
    });
    containerComponents.push({
      type: 1,
      components: [
        {
          type: 3,
          custom_id: "mypoints_use_potion_select",
          placeholder: "๐งช เน€เธฅเธทเธญเธเธเธงเธ”เธขเธฒเธ—เธตเนเธ•เนเธญเธเธเธฒเธฃเน€เธเธดเธ”เนเธเนเธเธฒเธ...",
          options: selectOptions
        }
      ]
    });
  } else {
    containerComponents.push({
      type: 14,
      spacing: 1,
      divider: false
    });
  }

  containerComponents.push({
    type: 1,
    components: [
      {
        type: 2,
        style: 2,
        custom_id: "mypoints_potions_refresh",
        label: "๐” เธฃเธตเน€เธเธฃเธ"
      }
    ]
  });

  return {
    flags: FLAG_V2 | FLAG_EPHEMERAL,
    components: [
      {
        type: 17,
        components: containerComponents
      }
    ]
  };
}

function buildMainPayload(interaction, points, cakes, maxPoints, page = 1, dailyPoints = 0, overflowPoints = 0, overflowCap = null, overflowExpiresAt = null, drainNotice = null, buffInfo = {}) {
  const avatarUrl = interaction.member?.displayAvatarURL?.({ extension: 'png', size: 128 }) || interaction.user.displayAvatarURL({ extension: 'png', size: 128 });
  const username = interaction.user.displayName || interaction.user.username;
  const cakeUrl = cfg.cake_images[Math.min(cakes, 4)];
  const dailyBonus = Number(buffInfo?.dailyBonus || 0);
  const maxBonus = Number(buffInfo?.maxBonus || 0);
  const effectiveMaxPoints = maxPoints + maxBonus;
  const dailyCap = getDailyCap(maxPoints, interaction.member) + dailyBonus;
  const actualOverflowCap = (overflowCap ?? getOverflowCap(maxPoints, interaction.member)) + dailyBonus;
  const resetTimestamp = getDailyResetTimestamp();

  let expiryText = '';
  if (overflowExpiresAt && overflowPoints > 0) {
    const expirySec = Math.floor(new Date(overflowExpiresAt).getTime() / 1000);
    expiryText = ` (เธซเธกเธ”เธญเธฒเธขเธธ <t:${expirySec}:R>)`;
  }

  let drainNoticeLine = '';
  if (drainNotice) {
    drainNoticeLine = `\n  > \`\`\`${drainNotice}\`\`\``;
  }

  const options = [];
  const rolesList = page === 1 ? cfg.roles_exchange : cfg.roles_exchange_page2;

  for (const role of rolesList) {
    const roleName = interaction.guild?.roles.cache.get(role.id)?.name || 'Unknown Role';
    const hasEmoji = role.emoji_id && (interaction.guild?.emojis.cache.has(role.emoji_id) || interaction.client?.emojis.cache.has(role.emoji_id));
    const emojiObj = hasEmoji
      ? { id: role.emoji_id, name: role.emoji_name, animated: false }
      : { name: "๐€" };

    options.push({
      label: roleName,
      value: role.id,
      emoji: emojiObj
    });
  }

  // add pagination option
  if (page === 1) {
    options.push({
      label: "เธเธฅเธดเธเน€เธเธทเนเธญเธ”เธนเธขเธจเธญเธตเธ 6 . . .",
      value: "next_page",
      emoji: { id: "1150845686628229151", name: "rollingstar", animated: true }
    });
  }

  let claimButton = {};
  if (cakes >= 4) {
    claimButton = {
      type: 2,
      style: 1,
      custom_id: `mypoints_claim_max_${interaction.user.id}`,
      disabled: true,
      label: "๏ธฒเธเธธเธ“เธชเธฒเธกเธฒเธฃเธ–เนเธฅเธเธขเธจเนเธ”เนเนเธฅเนเธง",
      emoji: { name: "โฌ๏ธ" }
    };
  } else if (points < 750) {
    claimButton = {
      type: 2,
      style: 4,
      custom_id: `mypoints_claim_not_enough_${interaction.user.id}`,
      disabled: true,
      label: `๏ธฒเธเธฒเธ”เธญเธตเธ ${(750 - points).toLocaleString()} เนเธ•เนเธกเน€เธเธทเนเธญเนเธฅเธเน€เธเนเธ`,
      emoji: { id: "1358584606911369226", name: "68440x", animated: false }
    };
  } else {
    claimButton = {
      type: 2,
      style: 3,
      custom_id: `mypoints_claim_cake_${interaction.user.id}`,
      disabled: false,
      label: "๏ธฒเธเธฅเธดเธเน€เธเธทเนเธญเนเธฅเธเน€เธเนเธ",
      emoji: { id: "1358584609087946867", name: "50121checkmark", animated: false }
    };
  }

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 14
      },
      {
        type: 17,
        components: [
          {
            type: 12,
            items: [
              {
                media: {
                  url: cakeUrl
                }
              }
            ]
          },
          {
            type: 10,
            content: `##  <:bagpack_icon:1522154708200849449>๏ธฒ__\` ๐–ฌ๐—’ ๐—๐—๐—๐—๐—๐— โ ${username} \`__\n-# เธชเธฐเธชเธกเนเธ•เนเธก **750 เนเธ•เนเธก** เนเธฅเธเธฃเธฑเธเน€เธเนเธ 1 เธเธดเนเธ เธชเธฐเธชเธกเธเธฃเธ **4 เธเธดเนเธ เธฃเธฑเธเธเธฃเธต 1 เธขเธจ** เน€เธฅเธทเธญเธเนเธ”เนเธเธฒเธเธเธฅเธฑเธเธเธงเนเธฒ **30 เธขเธจ** เธเธฃเนเธญเธกเธชเธฐเธชเธกเธ•เนเธญเน€เธเธทเนเธญเธเธฅเธ”เธฅเนเธญเธเธฃเธฒเธเธงเธฑเธฅเธญเธตเธเธกเธฒเธเธกเธฒเธข! <:cuteplant:1152834055528783872>`
          },
          {
            type: 14,
            spacing: 2
          },
          {
            type: 9,
            components: [
              {
                type: 10,
                content: `- **\` ๐’ผ เธเธฃเธฐเน€เธเนเธฒเธเธญเธเธเธธเธ“ \`** *!*\n  - <:strawberryv2:1520439075100688614>๏ธฐเนเธ•เนเธกเธเธฑเธเธเธธเธเธฑเธ \`${points.toLocaleString()}\` / \`${effectiveMaxPoints.toLocaleString()}\`\n  - <a:7596clock:1160230591892029510>๏ธฐเนเธ•เนเธกเธฅเธเธซเนเธญเธเธงเธฑเธเธเธตเน \`${dailyPoints.toLocaleString()}\` / \`${dailyCap.toLocaleString()}\` เนเธ•เนเธก (เธฃเธตเน€เธเนเธ•เนเธ <t:${resetTimestamp}:R>)\n  - <a:59217leaf:1512014878796152862>๏ธฐเธ•เธญเธเธเธตเนเธกเธตเนเธ•เนเธกเธชเนเธงเธเน€เธเธดเธ \`${overflowPoints.toLocaleString()}\` / \`${actualOverflowCap.toLocaleString()}\` เนเธ•เนเธก${expiryText}${(dailyBonus > 0 || maxBonus > 0) ? `\n  - ๐งช๏ธฐเธเธฑเธเธเธงเธ”เธขเธฒเธ—เธณเธเธฒเธเธญเธขเธนเน (${dailyBonus > 0 ? `+${dailyBonus.toLocaleString()} เนเธ•เนเธกเธฅเธเธซเนเธญเธ/เธงเธฑเธ` : ''}${dailyBonus > 0 && maxBonus > 0 ? ', ' : ''}${maxBonus > 0 ? `+${maxBonus.toLocaleString()} เธเธทเนเธเธ—เธตเนเธเธฃเธฐเน€เธเนเธฒ` : ''})` : ''}${drainNoticeLine}\n`
              }
            ],
            accessory: {
              type: 11,
              media: {
                url: avatarUrl
              }
            }
          },
          {
            type: 14,
            spacing: 2,
            divider: false
          },
          {
            type: 1,
            components: [
              claimButton,
              {
                type: 2,
                style: 5,
                label: "๏ธฒเธชเธธเนเธกเธฃเธฒเธเธงเธฑเธฅเน€เธเนเธเธญเธดเธ (เธเธฃเธต)",
                emoji: {
                  id: "1301541277992485005",
                  name: "secret_box",
                  animated: true
                },
                url: "https://discord.com/channels/1144251788493602848/1524122838775238777"
              },
              {
                type: 2,
                style: 2,
                custom_id: `mypoints_potions_${interaction.user.id}`,
                label: "๏ธฒเธเธงเธ”เธขเธฒ & เธเธฑเธ",
                emoji: { name: "๐งช" }
              }
            ]
          },
          {
            type: 14,
            spacing: 1,
            divider: false
          },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: `mypoints_role_select_${interaction.user.id}`,
                placeholder: "๐ป๏ธฒเน€เธฅเธทเธญเธเธขเธจเธ—เธตเนเธ•เนเธญเธเธเธฒเธฃเนเธฅเธ",
                min_values: 1,
                max_values: 1,
                options: options
              }
            ]
          }
        ]
      }
    ]
  };
}

const { registerCommand, registerButton, registerSelectMenu, registerModal } = require('../interactions/router');

function setupMyPoints(client) {
  const supabase = getSupabaseClient();

  // โ”€โ”€ เธเธฑเธ”เธเธฒเธฃ Slash Command โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€
  registerCommand('เนเธ•เนเธกเธเธญเธเธเธฑเธ', async (interaction) => {
    if (interaction.channelId !== '1524123727724417276') {
      return interaction.reply({ content: 'เธเธณเธชเธฑเนเธเธเธตเนเนเธเนเนเธ”เนเน€เธเธเธฒเธฐเธซเนเธญเธ <#1524123727724417276> เน€เธ—เนเธฒเธเธฑเนเธเธเธฐเธเธฐ', flags: FLAG_EPHEMERAL }).catch(() => {});
    }

    const isBlacklisted = cfg.role_blacklist.some(id => interaction.member.roles.cache.has(id));
    if (isBlacklisted) {
      return interaction.reply(blacklistPayload(interaction.user.id)).catch(() => {});
    }

    // โก Defer reply เธ—เธฑเธเธ—เธตเน€เธเธทเนเธญเธเนเธญเธเธเธฑเธ 10062 Unknown Interaction (timeout 3 เธงเธดเธเธฒเธ—เธตเธเธญเธ Discord)
    try {
      await interaction.deferReply();
    } catch (e) {
      if (e.code === 10062) return; // Interaction expired, stop early
      console.warn("[myPoints] deferReply failed:", e.message);
      return;
    }

    try {
      const userId = interaction.user.id;
      const { points, cakes, dailyPoints, overflowPoints, overflowExpiresAt, drained, dailyBonus, maxBonus } = await getUserData(supabase, userId, interaction.member);
      const maxPoints = getMaxPoints(interaction.member);
      const overflowCap = getOverflowCap(maxPoints, interaction.member);

      const drainNotice = drained > 0 ? `โ… เธ”เธถเธเนเธ•เนเธกเธชเนเธงเธเน€เธเธดเธเธกเธฒเน€เธ•เธดเธกเนเธเธเธฃเธฐเน€เธเนเธฒ ${drained.toLocaleString()} เนเธ•เนเธก` : null;
      const payload = buildMainPayload(interaction, points, cakes, maxPoints, 1, dailyPoints, overflowPoints, overflowCap, overflowExpiresAt, drainNotice, { dailyBonus, maxBonus });

      await interaction.editReply(payload).catch((e) => {
        if (e.code !== 10062) console.error("[myPoints] editReply failed:", e.message);
      });
    } catch (err) {
      console.error("[myPoints] Error handling /เนเธ•เนเธกเธเธญเธเธเธฑเธ:", err.message);
      await interaction.editReply({ content: `โ เน€เธเธดเธ”เธเนเธญเธเธดเธ”เธเธฅเธฒเธ”เนเธเธเธฒเธฃเนเธซเธฅเธ”เนเธ•เนเธก: ${err.message}` }).catch(() => {});
    }
  });

  // โ”€โ”€ เธเธฑเธ”เธเธฒเธฃเธเธ”เธเธธเนเธกเนเธฅเธเน€เธเนเธ โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€
  registerButton('mypoints_claim_cake_', async (interaction) => {
    const ownerId = interaction.customId.replace('mypoints_claim_cake_', '');
    const userId = interaction.user.id;

    if (userId !== ownerId) {
      return interaction.reply({ content: '## <:bear7:1148271118709436416>๏ธฒเธเธธเนเธกเธเธตเนเธเธ”เนเธ”เนเน€เธเธเธฒเธฐเน€เธเนเธฒเธเธญเธเธเธณเธชเธฑเนเธเน€เธ—เนเธฒเธเธฑเนเธเธเธฐเธเธฐ ๊’ฐโ‘…แต•เผแต•๊’ฑห–โก', flags: FLAG_EPHEMERAL }).catch(() => {});
    }

    // โก Defer update เธ—เธฑเธเธ—เธตเน€เธเธทเนเธญเธเนเธญเธเธเธฑเธ 10062 Unknown Interaction (timeout 3 เธงเธดเธเธฒเธ—เธตเธเธญเธ Discord)
    await interaction.deferUpdate().catch(() => {});

    try {
      await withUserPointLock(userId, async () => {
        let { points, cakes, dailyPoints } = await getUserData(supabase, userId, interaction.member);
        const maxPoints = getMaxPoints(interaction.member);
        const overflowCap = getOverflowCap(maxPoints, interaction.member);

        if (cakes >= 4 || points < 750) {
          return interaction.followUp({ content: "## <:cat5:1297905123498000394> เนเธซเธเธฐ เน€เธซเนเธเธเธฐ เธเธฐเธเธตเนเนเธเธเธซเธฃเธญ เนเธ•เนเธกเน€เธเธญเนเธกเนเธเธญเนเธซเนเนเธฅเธเธเธฐเธเธฐ", flags: FLAG_EPHEMERAL }).catch(() => {});
        }

        const isSuccess = Math.random() < 0.85;

        if (isSuccess) {
          points -= 750;
          cakes += 1;
          await supabase.from('user_points').upsert({ discord_id: userId, points, cakes }, { onConflict: 'discord_id' });

          // Auto drain overflow into newly freed space
          const drainRes = await autoDrainOverflow(supabase, interaction.member, userId);
          const drained = drainRes.drained;
          const currentPoints = drainRes.points;
          const overflowPoints = drainRes.overflow;
          const overflowExpiresAt = drainRes.overflowExpiresAt;

          const buffRes = await getActiveCapBuffs(supabase, userId);
          const drainNotice = drained > 0 ? `โ… เนเธเนเนเธ•เนเธกเธชเธณเน€เธฃเนเธ 750 เนเธ•เนเธก (เธ”เธถเธเนเธ•เนเธกเธชเนเธงเธเน€เธเธดเธเธกเธฒเน€เธ•เธดเธกเนเธเธเธฃเธฐเน€เธเนเธฒ ${drained.toLocaleString()} เนเธ•เนเธก)` : null;
          const payload = buildMainPayload(interaction, currentPoints, cakes, maxPoints, 1, dailyPoints, overflowPoints, overflowCap, overflowExpiresAt, drainNotice, buffRes);
          await interaction.editReply(payload).catch((e) => console.error("[myPoints] editReply claim cake error:", e.message));
        } else {
          // 15% fail
          const refund = Math.floor(Math.random() * (375 - 100 + 1)) + 100;
          points = points - 750 + refund;
          await supabase.from('user_points').upsert({ discord_id: userId, points }, { onConflict: 'discord_id' });

          // Auto drain overflow into newly freed space (750 - refund)
          const drainRes = await autoDrainOverflow(supabase, interaction.member, userId);
          const drained = drainRes.drained;
          const currentPoints = drainRes.points;
          const overflowPoints = drainRes.overflow;
          const overflowExpiresAt = drainRes.overflowExpiresAt;

          const drainNotice = drained > 0
            ? `โ เนเธฅเธเน€เธเนเธเนเธกเนเธชเธณเน€เธฃเนเธ เนเธ”เนเธฃเธฑเธเนเธ•เนเธกเธเธทเธ ${refund.toLocaleString()} เนเธ•เนเธก (เธ”เธถเธเนเธ•เนเธกเธชเนเธงเธเน€เธเธดเธเธกเธฒเน€เธ•เธดเธกเนเธเธเธฃเธฐเน€เธเนเธฒ ${drained.toLocaleString()} เนเธ•เนเธก)`
            : `โ เนเธฅเธเน€เธเนเธเนเธกเนเธชเธณเน€เธฃเนเธ เนเธ•เนเนเธ”เนเธฃเธฑเธเนเธ•เนเธกเธเธทเธ ${refund.toLocaleString()} เนเธ•เนเธก เธฅเธญเธเนเธซเธกเนเธญเธตเธเธเธฃเธฑเนเธเธเธฐ!`;

          const buffRes = await getActiveCapBuffs(supabase, userId);
          let payload = buildMainPayload(interaction, currentPoints, cakes, maxPoints, 1, dailyPoints, overflowPoints, overflowCap, overflowExpiresAt, drainNotice, buffRes);

          // Set fail image
          payload.components[1].components[0].items[0].media.url = "https://cdn.discordapp.com/attachments/1524704267015819274/1524741224517472406/425f72edbda608d3.png";

          await interaction.editReply(payload).catch((e) => console.error("[myPoints] editReply fail cake error:", e.message));
        }
      });
    } catch (err) {
      console.error("[myPoints] Error handling mypoints_claim_cake_:", err.message);
    }
  });

  // โ”€โ”€ เธเธฑเธ”เธเธฒเธฃเน€เธฅเธทเธญเธเธขเธจเธเธฒเธ Select Menu โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€
  registerSelectMenu('mypoints_role_select_', async (interaction) => {
    const ownerId = interaction.customId.replace('mypoints_role_select_', '');
    const userId = interaction.user.id;

    if (userId !== ownerId) {
      return interaction.reply({ content: '## <:bear7:1148271118709436416>๏ธฒเน€เธกเธเธนเธเธตเนเนเธเนเนเธ”เนเน€เธเธเธฒเธฐเน€เธเนเธฒเธเธญเธเธเธณเธชเธฑเนเธเน€เธ—เนเธฒเธเธฑเนเธเธเธฐเธเธฐ ๊’ฐโ‘…แต•เผแต•๊’ฑห–โก', flags: FLAG_EPHEMERAL });
    }

    const selectedValue = interaction.values[0];

    if (selectedValue === 'next_page') {
      const optionsPage2 = [];
      for (const role of cfg.roles_exchange_page2) {
        const roleName = (interaction.guild?.roles.cache.get(role.id)?.name || 'Unknown Role').slice(0, 100);
        const hasEmoji = role.emoji_id && (interaction.guild?.emojis.cache.has(role.emoji_id) || interaction.client?.emojis.cache.has(role.emoji_id));
        const emojiObj = hasEmoji
          ? { id: role.emoji_id, name: role.emoji_name, animated: false }
          : { name: "๐€" };

        optionsPage2.push({
          label: roleName,
          value: role.id,
          emoji: emojiObj
        });
      }
      const payload = {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        components: [{
          type: 17,
          components: [
            { type: 14, spacing: 2 },
            {
              type: 1,
              components: [{
                type: 3,
                custom_id: `mypoints_role_select_${ownerId}`,
                options: optionsPage2,
                placeholder: "๐ป๏ธฒเน€เธฅเธทเธญเธเธขเธจเธ—เธตเนเธ•เนเธญเธเธเธฒเธฃเนเธฅเธ",
                min_values: 1, max_values: 1, disabled: false
              }]
            },
            { type: 14, spacing: 2 }
          ]
        }]
      };
      return interaction.reply(payload).catch(() => {});
    }

    try {
      await interaction.deferReply({ flags: FLAG_V2 | FLAG_EPHEMERAL });
    } catch {
      return;
    }

    try {
      const roleId = selectedValue;
      const { cakes } = await getUserData(supabase, userId);

      if (cakes < 4) {
        return interaction.editReply({
          flags: FLAG_V2,
          components: [{ type: 17, components: [{ type: 10, content: "## <:bear7:1148271118709436416>๏ธฒเน€เธเนเธเธเธญเธเธเธธเธ“เนเธกเนเธเธญ" }] }]
        }).catch(() => {});
      }

      if (interaction.member.roles.cache.has(roleId)) {
        return interaction.editReply({
          flags: FLAG_V2,
          components: [{ type: 17, components: [{ type: 10, content: `## <:bear7:1148271118709436416>๏ธฒเธเธธเธ“เธกเธตเธขเธจ <@&${roleId}> เนเธฅเนเธงเธเนเธฒ เธฅเธญเธเนเธฅเธเธขเธจเธญเธทเนเธเธ”เธนเธเธฐเธเธฐ ๊’ฐโ‘…แต•เผแต•๊’ฑห–โก` }] }]
        }).catch(() => {});
      }

      // Show confirmation prompt
      const confirmPayload = {
        flags: FLAG_V2,
        components: [{
          type: 17,
          components: [
            { type: 14, spacing: 2 },
            {
              type: 10,
              content: `## <:bee20000:1256669436350562355>๏ธฒเธ•เนเธญเธเธเธฒเธฃเนเธฅเธเธขเธจ <@&${roleId}> เธซเธฃเธทเธญเนเธกเน?\nเน€เธกเธทเนเธญเธขเธทเธเธขเธฑเธเธเธฒเธฃเนเธฅเธเนเธฅเนเธงเน€เธเนเธเธ—เธฑเนเธเธซเธกเธ”เธเธญเธเธเธธเธ“เธเธฐเธ–เธนเธเนเธเนเธเธเน€เธซเธฅเธทเธญ **0 เธเธดเนเธ** เนเธฅเธฐเนเธกเนเธชเธฒเธกเธฒเธฃเธ–เธขเธเน€เธฅเธดเธเธซเธฃเธทเธญเธเธญเธเธทเธเนเธ”เน เธเธฃเธธเธ“เธฒเธ•เธฃเธงเธเธชเธญเธเนเธซเนเนเธเนเนเธเธเนเธญเธเธ”เธณเน€เธเธดเธเธเธฒเธฃ <:cuteplant:1152834055528783872>\n`
            },
            { type: 14, spacing: 2 },
            {
              type: 1,
              components: [
                { style: 3, type: 2, custom_id: `mypoints_confirm_${roleId}`, label: "๏ธฒเธขเธทเธเธขเธฑเธ", emoji: { id: "1358584609087946867", name: "50121checkmark", animated: false } },
                { style: 4, type: 2, custom_id: "mypoints_cancel", disabled: true, label: "เธขเธเน€เธฅเธดเธเนเธ”เธขเธเธ”เธเธณเธงเนเธฒ \"เธเธดเธ”เธเนเธญเธเธงเธฒเธก\"" }
              ]
            }
          ]
        }]
      };
      await interaction.editReply(confirmPayload).catch(() => {});
    } catch (err) {
      console.error('[myPoints] Error in mypoints_role_select_:', err.message);
      await interaction.editReply({
        flags: FLAG_V2,
        components: [{ type: 17, components: [{ type: 10, content: "โ เน€เธเธดเธ”เธเนเธญเธเธดเธ”เธเธฅเธฒเธ”เนเธเธเธฒเธฃเนเธซเธฅเธ”เธเนเธญเธกเธนเธฅ เนเธเธฃเธ”เธฅเธญเธเธญเธตเธเธเธฃเธฑเนเธ" }] }]
      }).catch(() => {});
    }
  });

  // โ”€โ”€ เธเธฑเธ”เธเธฒเธฃเธขเธทเธเธขเธฑเธเนเธฅเธเธขเธจ โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€
  registerButton('mypoints_confirm_', async (interaction) => {
    // โก Defer update เธ—เธฑเธเธ—เธตเน€เธเธทเนเธญเธเนเธญเธเธเธฑเธ 10062 Unknown Interaction (timeout 3 เธงเธดเธเธฒเธ—เธตเธเธญเธ Discord)
    await interaction.deferUpdate().catch(() => {});

    const roleId = interaction.customId.replace('mypoints_confirm_', '');
    const userId = interaction.user.id;

    try {
      await withUserPointLock(userId, async () => {
        const { cakes } = await getUserData(supabase, userId);
        if (cakes < 4) {
          return interaction.followUp({ content: "## <:bear7:1148271118709436416>๏ธฒเน€เธเนเธเธเธญเธเธเธธเธ“เนเธกเนเธเธญ", flags: FLAG_EPHEMERAL }).catch(() => {});
        }

        if (interaction.member.roles.cache.has(roleId)) {
          return interaction.followUp({ content: `## <:bear7:1148271118709436416>๏ธฒเธเธธเธ“เธกเธตเธขเธจ <@&${roleId}> เนเธฅเนเธงเธเนเธฒ เธฅเธญเธเนเธฅเธเธขเธจเธญเธทเนเธเธ”เธนเธเธฐเธเธฐ ๊’ฐโ‘…แต•เผแต•๊’ฑห–โก`, flags: FLAG_EPHEMERAL }).catch(() => {});
        }

        await interaction.member.roles.add(roleId);
        const { error: resetCakeErr } = await supabase.from('user_points').update({ cakes: 0 }).eq('discord_id', userId);
        if (resetCakeErr) {
          console.error('[myPoints] Failed to reset cakes after role grant:', resetCakeErr.message);
        }

        const successPayload = {
          flags: FLAG_V2,
          components: [{
            type: 17,
            components: [
              { type: 14, spacing: 2 },
              {
                type: 10,
                content: `## <:bee20000:1256669436350562355>๏ธฒ__\` ๐–ฒ๐—๐–ผ๐–ผ๐–พ๐–พ๐–ฝ โ เนเธฅเธเธขเธจเน€เธฃเธตเธขเธเธฃเนเธญเธข \`__\nเธขเธดเธเธ”เธตเธ”เนเธงเธข! เนเธ”เนเธฃเธฑเธเธขเธจ <@&${roleId}> เน€เธฃเธตเธขเธเธฃเนเธญเธขเนเธฅเนเธง เธญเธขเนเธฒเธฅเธทเธกเน€เธญเธฒเนเธเธญเธงเธ”เน€เธเธทเนเธญเธ เน เธ”เนเธงเธขเธเธฐเธเธฐ เธชเนเธงเธเน€เธเนเธเธ—เธฑเนเธเธซเธกเธ”เธเธญเธเธเธธเธ“ เธซเธกเธตเธเธญเนเธญเธเธซเธขเธดเธเนเธเธเธดเธเธเธเน€เธซเธฅเธทเธญ **0 เธเธดเนเธ** เนเธฅเนเธงเธเนเธฒ~ <:cuteplant:1152834055528783872>`
              },
              { type: 14, spacing: 2 }
            ]
          }]
        };
        await interaction.editReply(successPayload).catch((e) => console.error("[myPoints] editReply confirm role error:", e.message));
      });
    } catch (err) {
      console.error('[myPoints] Error giving role:', err.message);
      await interaction.followUp({ content: "เน€เธเธดเธ”เธเนเธญเธเธดเธ”เธเธฅเธฒเธ”เนเธเธเธฒเธฃเธกเธญเธเธขเธจ เนเธเธฃเธ”เธฅเธญเธเธญเธตเธเธเธฃเธฑเนเธ", flags: FLAG_EPHEMERAL }).catch(() => {});
    }
  });

  // โ”€โ”€ เธเธฑเธ”เธเธฒเธฃเธเธธเนเธกเธเธงเธ”เธขเธฒ & เธเธฑเธ (Ephemeral) โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€
  registerButton('mypoints_potions_', async (interaction) => {
    const userId = interaction.user.id;
    if (interaction.customId === 'mypoints_potions_refresh') {
      await interaction.deferUpdate().catch(() => {});
      const [buffRes, inventory] = await Promise.all([
        getActiveCapBuffs(supabase, userId, true),
        getUserPotionInventory(supabase, userId)
      ]);
      const payload = buildPotionInventoryPayload(buffRes.activeBuffs, inventory);
      const { flags: _f, ...cleanPayload } = payload;
      return interaction.editReply(cleanPayload).catch(() => {});
    }

    const ownerId = interaction.customId.replace('mypoints_potions_', '');
    if (userId !== ownerId) {
      return interaction.reply({
        content: '## <:bear7:1148271118709436416>๏ธฒเธเธธเนเธกเธเธตเนเธเธ”เนเธ”เนเน€เธเธเธฒเธฐเน€เธเนเธฒเธเธญเธเธเธณเธชเธฑเนเธเน€เธ—เนเธฒเธเธฑเนเธเธเธฐเธเธฐ ๊’ฐโ‘…แต•เผแต•๊’ฑห–โก',
        flags: FLAG_EPHEMERAL
      }).catch(() => {});
    }

    await interaction.deferReply({ flags: FLAG_V2 | FLAG_EPHEMERAL }).catch(() => {});
    const [buffRes, inventory] = await Promise.all([
      getActiveCapBuffs(supabase, userId, true),
      getUserPotionInventory(supabase, userId)
    ]);
    const payload = buildPotionInventoryPayload(buffRes.activeBuffs, inventory);
    return interaction.editReply(payload).catch(() => {});
  });

  // โ”€โ”€ เธเธฑเธ”เธเธฒเธฃเน€เธฅเธทเธญเธเนเธเนเธเธงเธ”เธขเธฒเธเธฒเธเธเธฅเธฑเธ โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€โ”€
  registerSelectMenu('mypoints_use_potion_select', async (interaction) => {
    await interaction.deferUpdate().catch(() => {});
    const userId = interaction.user.id;
    const selectedVal = interaction.values?.[0] || '';
    const userPotionId = Number(selectedVal.replace('potion_', ''));

    const res = await activateCapPotion(supabase, userId, userPotionId);
    const [buffRes, inventory] = await Promise.all([
      getActiveCapBuffs(supabase, userId, true),
      getUserPotionInventory(supabase, userId)
    ]);

    let notice = null;
    if (res.success) {
      const emojiStr = formatPotionEmoji(res.potion);
      const expTs = Math.floor(new Date(res.buffExpiresAt).getTime() / 1000);
      notice = res.extended
        ? `โ… เธ—เธเน€เธงเธฅเธฒเธเธฑเธ ${emojiStr} **${res.potion.potion_name}** เธชเธณเน€เธฃเนเธ! (เธซเธกเธ”เธญเธฒเธขเธธเนเธซเธกเน <t:${expTs}:R>)`
        : `โ… เน€เธเธดเธ”เนเธเนเธเธฒเธ ${emojiStr} **${res.potion.potion_name}** เธชเธณเน€เธฃเนเธ! (เธซเธกเธ”เธญเธฒเธขเธธ <t:${expTs}:R>)`;
    } else {
      notice = `โ ๏ธ ${res.message}`;
    }

    const payload = buildPotionInventoryPayload(buffRes.activeBuffs, inventory, notice);
    const { flags: _f, ...cleanPayload } = payload;
    return interaction.editReply(cleanPayload).catch(() => {});
  });
}

module.exports = { setupMyPoints };
