// ===================================================
// src/akari/commands/pointsCommands.js
// ระบบคำสั่งเช็กแต้ม (/points) และกระดานจัดอันดับ (/leaderboard) ของ Akari Bot
// ออกแบบตามมาตรฐาน Discord Component V2 (flags: 32768, Container type 17)
// ===================================================

const { MessageFlags, PermissionFlagsBits } = require("discord.js");
const {
  getTenantLeaderboard,
  getUserTenantRank,
  flushTenantPoints,
  invalidateLeaderboardCache,
} = require("../minigames/minigamesEngine");
const { getTenantStoreConfig } = require("../store/storeEngine");
const {
  safeDeferReply,
  safeDeferUpdate,
  safeEditReply,
  safeRespond,
  formatInteractionContext,
} = require("../../../utils/discordSafety");

const {
  FLAG_V2,
  KUMA_EMOJIS,
  KUMA_ASSETS,
  KUMA_EMOJI_OBJECTS,
  buildKumaNoticeCard,
} = require("../config/kumaDesignSystem");

const DEFAULT_CURRENCY_EMOJI = KUMA_EMOJIS.STRAWBERRY;
const BEE_HEADER_EMOJI = KUMA_EMOJIS.BEAR_FACE;

const TOP_EMOJIS = {
  1: "<a:top_one:1150848398774247564>",
  2: "<a:top_two:1150848396190568448>",
  3: "<a:top_three:1150849072299769896>",
  4: "4️⃣",
  5: "5️⃣",
  6: "6️⃣",
  7: "7️⃣",
  8: "8️⃣",
  9: "9️⃣",
  10: "🔟",
};

/**
 * ดึง Rank Emoji สำหรับหน้าเช็กแต้ม (1-3 ใช้ไอคอนเคลื่อนไหว, อันดับอื่นใช้ 🏅)
 */
function getRankEmojiForPoints(rank) {
  if (rank === 1) return TOP_EMOJIS[1];
  if (rank === 2) return TOP_EMOJIS[2];
  if (rank === 3) return TOP_EMOJIS[3];
  return "🏅";
}

/**
 * สร้าง Component V2 สำหรับหน้าเช็กแต้มผู้เล่น (/points)
 */
function buildUserPointsPayload(targetUser, scoreData, currencyEmoji) {
  const avatarUrl =
    targetUser.displayAvatarURL({ extension: "png", size: 256, forceStatic: false }) ||
    targetUser.defaultAvatarURL;

  const rank = scoreData.rank ?? "-";
  const totalPlayers = scoreData.totalPlayers || 0;
  const points = Number(scoreData.points || 0);
  const wins = Number(scoreData.wins || 0);

  const rankDisplay =
    rank === "-"
      ? "ยังไม่มีอันดับ"
      : `#${rank} (จาก ${totalPlayers.toLocaleString()} คน)`;

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `## ${KUMA_EMOJIS.BEAR_FACE}︲__\` 𝖴𝗌𝖾𝗋 𝗉𝗈𝗂𝗇𝗍𝗌 ₊ ข้อมูลคะแนนผู้เล่น 𓂃 \`__\n` +
                  `- <@${targetUser.id}> ปัจจุบันอันดับ **__${rankDisplay}__**\n` +
                  `  - สถิติชนะมินิเกม︰${KUMA_EMOJIS.TROPHY} **__${wins.toLocaleString()}__** ครั้ง\n` +
                  `  - แต้มสะสมปัจจุบัน︰${currencyEmoji} **__${points.toLocaleString()}__** แต้ม`,
              },
            ],
            accessory: {
              type: 11,
              media: {
                url: avatarUrl,
              },
            },
          },
        ],
      },
    ],
  };
}

/**
 * สร้าง Component V2 สำหรับหน้ากระดานจัดอันดับ (/อันดับ)
 */
function buildLeaderboardPayload(guild, leaderboardList, sortBy = "points", currencyEmoji) {
  const nowTs = Math.floor(Date.now() / 1000);

  let listContent = "";
  if (!leaderboardList || leaderboardList.length === 0) {
    listContent = "- *ยังไม่มีข้อมูลคะแนนในเซิร์ฟเวอร์นี้ มาร่วมเล่นมินิเกมสะสมแต้มเป็นคนแรกกันเถอะ!*";
  } else {
    // แสดงเฉพาะจำนวนคนที่มีข้อมูลจริงในฐานข้อมูล (ไม่สร้างบรรทัดว่างเผื่อ)
    const lines = leaderboardList.map((row, index) => {
      const position = index + 1;
      const emoji = TOP_EMOJIS[position] || `**#${position}**`;
      const pts = Number(row.points || 0).toLocaleString();
      const wins = Number(row.wins || 0).toLocaleString();
      return `${emoji}︰<@${row.user_id}> — ${KUMA_EMOJIS.TROPHY} **__${wins}__** ${currencyEmoji} **__${pts}__**`;
    });
    listContent = lines.join("\n");
  }

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 12,
            items: [
              {
                media: {
                  url: KUMA_ASSETS.LEADERBOARD_BANNER_URL,
                },
              },
            ],
          },
          {
            type: 10,
            content:
              `## ${KUMA_EMOJIS.BEAR_FACE}︲__\` 𝖫𝖾𝖺𝖽𝖾𝗋𝖻𝗈𝖺𝗋𝖽 ₊ กระดานจัดอันดับมินิเกม 𓂃 \`__\n` +
              `-# ข้อมูลอันดับล่าสุด — <t:${nowTs}:F>`,
          },
          {
            type: 14,
            spacing: 2,
            divider: true,
          },
          {
            type: 10,
            content: listContent,
          },
          {
            type: 14,
            spacing: 1,
            divider: false,
          },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 2,
                custom_id: "kuma_lb_by_points",
                label: "︲อันดับของฉัน",
                emoji: { ...KUMA_EMOJI_OBJECTS.TROPHY },
              },
              {
                type: 2,
                style: 1,
                custom_id: "kuma_lb_refresh",
                label: "︲รีเฟรช",
                emoji: {
                  name: "🔄",
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

// ─── Command Handlers ────────────────────────────────────────────────────────

/**
 * จัดการคำสั่ง /points
 */
async function handlePointsCommand(interaction, supabase) {
  const deferred = await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: false });
  if (!deferred) return;

  const guildId = interaction.guildId;
  const targetUser =
    interaction.options.getUser("ผู้เล่น") ||
    interaction.options.getUser("user") ||
    interaction.user;

  try {
    // Flush แต้มที่อาจค้างอยู่ใน RAM ก่อนเพื่อความแม่นยำ 100% เรียลไทม์
    if (typeof flushTenantPoints === "function" && supabase) {
      await flushTenantPoints(supabase, guildId, targetUser.id, 0, 0).catch(() => {});
    }

    const [scoreData, storeConfig] = await Promise.all([
      getUserTenantRank(supabase, guildId, targetUser.id),
      getTenantStoreConfig(supabase, guildId),
    ]);

    const currencyEmoji = storeConfig?.currency_emoji || DEFAULT_CURRENCY_EMOJI;
    const payload = buildUserPointsPayload(targetUser, scoreData, currencyEmoji);

    await safeEditReply(interaction, payload);
  } catch (err) {
    console.error(`[kuma-points] handlePointsCommand error ${formatInteractionContext(interaction)}:`, err.message);
    await safeRespond(
      interaction,
      buildKumaNoticeCard({
        variant: "warning",
        title: `คุมะไม่สามารถดึงข้อมูลคะแนนได้ครับ เพราะ ${err.message}`,
        withSupportButton: true,
        ephemeral: true,
      })
    );
  }
}

/**
 * จัดการคำสั่ง /leaderboard
 */
async function handleLeaderboardCommand(interaction, supabase, sortBy = "points") {
  const deferred = await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: false });
  if (!deferred) return;

  const guildId = interaction.guildId;

  try {
    const [leaderboardList, storeConfig] = await Promise.all([
      getTenantLeaderboard(supabase, guildId, 10, true, sortBy), // force = true สำหรับคำสั่ง slash command เพื่อดึงอันดับสดใหม่ล่าสุดเสมอ
      getTenantStoreConfig(supabase, guildId),
    ]);

    const currencyEmoji = storeConfig?.currency_emoji || DEFAULT_CURRENCY_EMOJI;
    const payload = buildLeaderboardPayload(interaction.guild, leaderboardList, sortBy, currencyEmoji);

    await safeEditReply(interaction, payload);
  } catch (err) {
    console.error(`[kuma-points] handleLeaderboardCommand error ${formatInteractionContext(interaction)}:`, err.message);
    await safeRespond(
      interaction,
      buildKumaNoticeCard({
        variant: "warning",
        title: `ไม่สามารถดึงกระดานจัดอันดับได้ เนื่องจาก ${err.message}`,
        ephemeral: true,
      })
    );
  }
}

/**
 * โหลดและอัปเดตหน้า Leaderboard จากปุ่มกดอย่างปลอดภัย
 */
async function updateLeaderboardFromButton(interaction, supabase, sortBy, force = false, label = "leaderboard_btn") {
  const deferred = await safeDeferUpdate(interaction);
  if (!deferred) return;

  const guildId = interaction.guildId;
  try {
    const [leaderboardList, storeConfig] = await Promise.all([
      getTenantLeaderboard(supabase, guildId, 10, force, sortBy),
      getTenantStoreConfig(supabase, guildId),
    ]);

    const currencyEmoji = storeConfig?.currency_emoji || DEFAULT_CURRENCY_EMOJI;
    const payload = buildLeaderboardPayload(interaction.guild, leaderboardList, sortBy, currencyEmoji);

    await safeEditReply(interaction, payload);
  } catch (err) {
    console.error(`[kuma-points] ${label} error ${formatInteractionContext(interaction)}:`, err.message);
  }
}

/**
 * จัดการปุ่มกดทั้งหมดของระบบ Points และ Leaderboard
 */
async function handlePointsButtonInteraction(interaction, supabase) {
  const customId = interaction.customId;
  const normalizedId = customId.startsWith("akari_")
    ? customId.replace("akari_", "kuma_")
    : customId;

  // 1. ปุ่มดูกระดานจัดอันดับจากการ์ดเช็กแต้ม
  if (normalizedId === "kuma_view_leaderboard") {
    return updateLeaderboardFromButton(interaction, supabase, "points", false, "kuma_view_leaderboard");
  }

  // 2. ปุ่ม "อันดับของฉัน" บนกระดานจัดอันดับ -> แสดงการ์ดแต้มของผู้กดแบบ Ephemeral
  if (normalizedId === "kuma_lb_by_points") {
    const deferred = await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: true });
    if (!deferred) return;

    const guildId = interaction.guildId;
    try {
      if (typeof flushTenantPoints === "function" && supabase) {
        await flushTenantPoints(supabase, guildId, interaction.user.id, 0, 0).catch(() => {});
      }
      const [scoreData, storeConfig] = await Promise.all([
        getUserTenantRank(supabase, guildId, interaction.user.id),
        getTenantStoreConfig(supabase, guildId),
      ]);
      const currencyEmoji = storeConfig?.currency_emoji || DEFAULT_CURRENCY_EMOJI;
      const payload = buildUserPointsPayload(interaction.user, scoreData, currencyEmoji);
      return await safeEditReply(interaction, payload);
    } catch (err) {
      console.error(`[kuma-points] kuma_lb_by_points error ${formatInteractionContext(interaction)}:`, err.message);
      return await safeRespond(interaction, {
        flags: FLAG_V2 | MessageFlags.Ephemeral,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content: `**<:warning_1:1562067612135981217>︰\`คุมะไม่สามารถดึงข้อมูลคะแนนได้ครับ เพราะ ${err.message}\`**`,
              },
            ],
          },
        ],
      });
    }
  }

  // 3. ปุ่มสลับเรียงตามจำนวนชนะ
  if (normalizedId === "kuma_lb_by_wins") {
    return updateLeaderboardFromButton(interaction, supabase, "wins", false, "kuma_lb_by_wins");
  }

  // 4. ปุ่มรีเฟรชกระดานจัดอันดับ
  if (normalizedId === "kuma_lb_refresh") {
    const extractTextContent = (comp) => {
      if (!comp) return "";
      let out = typeof comp.content === "string" ? comp.content + "\n" : "";
      if (Array.isArray(comp.components)) {
        out += comp.components.map(extractTextContent).join("\n");
      }
      return out;
    };
    const currentContent = (interaction.message?.components || []).map(extractTextContent).join("\n");
    const isWins = currentContent.includes("จำนวนชนะสูงสุด");
    const sortBy = isWins ? "wins" : "points";
    return updateLeaderboardFromButton(interaction, supabase, sortBy, true, "kuma_lb_refresh");
  }
}

/**
 * จัดการคำสั่ง /จัดการแต้ม (สำหรับ Owner / แอดมินที่มีสิทธิ์ ManageGuild)
 */
async function handleManagePointsCommand(interaction, supabase) {
  if (!interaction.guildId || !interaction.guild) {
    return interaction.reply({
      content: "❌ คำสั่งนี้ใช้ได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  const isGuildOwner = interaction.guild.ownerId === interaction.user.id;
  const hasPerm =
    isGuildOwner ||
    interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) ||
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator);

  if (!hasPerm) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "คำสั่งนี้คุมะจะให้เฉพาะแอดมินเท่านั้นที่ใช้ได้ครับ",
        description: "**/จัดการแต้ม** — ผู้ที่มีสิทธิ์ Manage Server, Administrator",
        withSupportButton: true,
        ephemeral: true,
      })
    );
  }

  const targetUser =
    interaction.options.getUser("สมาชิก") ||
    interaction.options.getUser("user", true);
  const action =
    interaction.options.getString("รูปแบบ") ||
    interaction.options.getString("action", true);
  const amount =
    interaction.options.getInteger("จำนวน") ??
    interaction.options.getInteger("amount", true);

  if (targetUser.bot) {
    return interaction.reply({
      content: "❌ ไม่สามารถจัดการแต้มให้กับบัญชีบอทได้ครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  if ((action === "add" || action === "remove") && amount <= 0) {
    return interaction.reply({
      content: "⚠️ กรุณาระบุจำนวนแต้มตั้งแต่ `1` ขึ้นไปสำหรับการเพิ่มหรือลดแต้มครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  const MAX_SAFE_POINTS = 100_000_000;

  if (amount < 0) {
    return interaction.reply({
      content: "⚠️ จำนวนแต้มต้องไม่ติดลบครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (amount > MAX_SAFE_POINTS) {
    return interaction.reply({
      content: `⚠️ จำนวนแต้มต้องไม่เกิน \`${MAX_SAFE_POINTS.toLocaleString()}\` ครับ`,
      flags: MessageFlags.Ephemeral,
    });
  }

  const deferred = await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: true });
  if (!deferred) return;

  if (!supabase) {
    return safeEditReply(
      interaction,
      buildKumaNoticeCard({
        variant: "warning",
        title: "คุมะไม่สามารถเชื่อมต่อฐานข้อมูลได้ตอนนี้ ลองใหม่อีกครั้งนะครับ",
        withSupportButton: true,
        ephemeral: false,
      })
    );
  }

  const guildId = interaction.guildId;

  try {
    // Flush แต้มที่อาจค้างใน RAM Buffer ก่อน เพื่อความแม่นยำ 100%
    if (typeof flushTenantPoints === "function") {
      await flushTenantPoints(supabase, guildId, targetUser.id, 0, 0).catch(() => {});
    }

    const [{ data: existingRow, error: fetchErr }, storeConfig] = await Promise.all([
      supabase
        .from("tenant_minigame_scores")
        .select("points, wins")
        .eq("guild_id", guildId)
        .eq("user_id", targetUser.id)
        .maybeSingle(),
      getTenantStoreConfig(supabase, guildId),
    ]);

    if (fetchErr) {
      throw new Error(fetchErr.message);
    }

    const currentPoints = Number(existingRow?.points || 0);
    const currentWins = Number(existingRow?.wins || 0);

    let newPoints = currentPoints;
    let actionLabel = "";
    if (action === "add") {
      newPoints = Math.min(MAX_SAFE_POINTS, currentPoints + amount);
      actionLabel = `**+${amount.toLocaleString()}**`;
    } else if (action === "remove") {
      newPoints = Math.max(0, currentPoints - amount);
      actionLabel = `**-${amount.toLocaleString()}**`;
    } else if (action === "set") {
      newPoints = Math.min(MAX_SAFE_POINTS, Math.max(0, amount));
      actionLabel = `**${newPoints.toLocaleString()}**`;
    }

    const { error: upsertErr } = await supabase.from("tenant_minigame_scores").upsert(
      {
        guild_id: guildId,
        user_id: targetUser.id,
        points: newPoints,
        wins: currentWins,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "guild_id,user_id" }
    );

    if (upsertErr) {
      throw new Error(upsertErr.message);
    }

    if (typeof invalidateLeaderboardCache === "function") {
      invalidateLeaderboardCache(guildId);
    }

    const currencyEmoji = storeConfig?.currency_emoji || DEFAULT_CURRENCY_EMOJI;
    const avatarUrl =
      targetUser.displayAvatarURL({ extension: "png", size: 256, forceStatic: false }) ||
      targetUser.defaultAvatarURL;

    await safeEditReply(interaction, {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content: "## <a:bearface:1578424936374992998>︲__` 𝖬𝖺𝗇𝖺𝗀𝖾 𝗉𝗈𝗂𝗇𝗍𝗌 ₊ จัดการแต้มสำเร็จ 𓂃 `__",
            },
            {
              type: 14,
              spacing: 2,
              divider: true,
            },
            {
              type: 9,
              components: [
                {
                  type: 10,
                  content:
                    `- **\`👤 สมาชิก\`**︰<@${targetUser.id}> (\`${targetUser.username}\`)\n` +
                    `- **\`🏷️ รายการ\`**︰${actionLabel} ${currencyEmoji}\n` +
                    `- **\`📊 ยอดเดิม\`**︰${currentPoints.toLocaleString()} ${currencyEmoji}\n` +
                    `- **\`✨ ยอดคงเหลือใหม่\`**︰**${newPoints.toLocaleString()}** ${currencyEmoji}\n` +
                    `- **\`👑 ผู้ทำรายการ\`**︰<@${interaction.user.id}>`,
                },
              ],
              accessory: {
                type: 11,
                media: { url: avatarUrl },
              },
            },
          ],
        },
      ],
    });
  } catch (err) {
    console.error(`[kuma-points] handleManagePointsCommand error ${formatInteractionContext(interaction)}:`, err.message);
    await safeEditReply(interaction, {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 9,
              components: [
                {
                  type: 10,
                  content: "## <:warning_1:1562067612135981217>︰`คุมะไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้ กรุณาลองอีกครั้งนะครับ`",
                },
              ],
              accessory: {
                type: 2,
                style: 5,
                label: "︲ติดต่อผู้พัฒนา",
                emoji: {
                  id: "1566469689188556821",
                  name: "discordclyde",
                  animated: false,
                },
                url: "https://discord.gg/EHHybsbHxD",
              },
            },
          ],
        },
      ],
    });
  }
}

// ─── Slash Commands Definition ───────────────────────────────────────────────

const POINTS_SLASH_COMMANDS = [
  {
    name: "แต้มของฉัน",
    description: "เช็กแต้มสะสม อันดับ และสถิติชนะมินิเกมของคุณหรือเพื่อน",
    options: [
      {
        name: "ผู้เล่น",
        description: "เลือกเพื่อนที่อยากดูแต้ม (ไม่เลือก = ดูของตัวเอง)",
        type: 6, // USER
        required: false,
      },
    ],
  },
  {
    name: "อันดับ",
    description: "ดูตารางอันดับ Top 10 คนเก่งมินิเกมประจำเซิร์ฟเวอร์ 🏆",
  },
  {
    name: "จัดการแต้ม",
    description: "เพิ่ม ลด หรือตั้งค่าแต้มมินิเกมให้สมาชิกในเซิร์ฟเวอร์ (สำหรับแอดมิน)",
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    options: [
      {
        name: "สมาชิก",
        description: "เลือกสมาชิกที่ต้องการจัดการแต้ม",
        type: 6, // USER
        required: true,
      },
      {
        name: "รูปแบบ",
        description: "เลือกวิธีจัดการแต้ม (เพิ่ม / ลด / ตั้งค่า)",
        type: 3, // STRING
        required: true,
        choices: [
          { name: "➕ เพิ่มแต้ม", value: "add" },
          { name: "➖ ลดแต้ม", value: "remove" },
          { name: "🎯 ตั้งค่าแต้ม", value: "set" },
        ],
      },
      {
        name: "จำนวน",
        description: "จำนวนแต้มที่ต้องการจัดการ",
        type: 4, // INTEGER
        required: true,
        min_value: 0,
        max_value: 100000000,
      },
    ],
  },
];

module.exports = {
  POINTS_SLASH_COMMANDS,
  handlePointsCommand,
  handleLeaderboardCommand,
  handleManagePointsCommand,
  handlePointsButtonInteraction,
  buildUserPointsPayload,
  buildLeaderboardPayload,
};
