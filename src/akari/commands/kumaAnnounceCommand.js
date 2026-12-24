// src/akari/commands/kumaAnnounceCommand.js
// คำสั่งเฉพาะเจ้าของบอทคุมะ: /ประกาศอัปเดต
// เลือกห้องที่คนเห็นแน่ๆ 1 ห้องต่อ 1 เซิร์ฟเวอร์แบบฉลาด + แท็กเจ้าของเซิร์ฟในท้ายการ์ด

const { MessageFlags, PermissionFlagsBits, ChannelType } = require("discord.js");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const BEAR_EMOJI = "<a:bearface:1578424936374992998>";

const HIGH_VISIBILITY_KEYWORDS = /ประกาศ|ข่าวสาร|อัปเดต|announce|news|update|พูดคุย|แชท|ทั่วไป|chat|general|main|lobby|lounge/i;

function isOwner(userId, client) {
  if (!userId) return false;
  const adminIds = (process.env.KUMA_ADMIN_IDS || process.env.AKARI_ADMIN_IDS || process.env.OWNER_ID || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (adminIds.includes(userId)) return true;

  const appOwner = client?.application?.owner;
  if (appOwner) {
    if (appOwner.id === userId) return true;
    if (appOwner.members && typeof appOwner.members.has === "function" && appOwner.members.has(userId)) {
      return true;
    }
  }
  return false;
}

function canBotSend(channel, me) {
  if (!channel || !me) return false;
  if (channel.type !== ChannelType.GuildText && channel.type !== ChannelType.GuildAnnouncement) return false;
  const perms = channel.permissionsFor(me);
  return Boolean(perms && perms.has(PermissionFlagsBits.ViewChannel) && perms.has(PermissionFlagsBits.SendMessages));
}

function isEveryoneReadable(channel, guild) {
  const everyone = guild?.roles?.everyone;
  if (!everyone) return false;
  const perms = channel.permissionsFor(everyone);
  return Boolean(perms && perms.has(PermissionFlagsBits.ViewChannel));
}

/**
 * Smart Channel Picker — เลือก 1 ห้องที่คนเห็นแน่ๆ ต่อ 1 เซิร์ฟเวอร์
 * ลำดับความสำคัญ:
 * 1) ห้องที่มีชื่อแนวแชทหลัก/ประกาศ/ทั่วไป ที่ทุกคนมองเห็นได้ (และมีข้อความล่าสุด)
 * 2) System Channel ของเซิร์ฟเวอร์ (ถ้าส่งได้)
 * 3) ห้องมินิเกมที่เปิดใช้งานล่าสุด (จาก DB)
 * 4) ห้องข้อความใดก็ได้ที่ @everyone มองเห็นและบอทส่งได้
 * 5) ห้องข้อความใดก็ได้ที่บอทส่งได้
 */
function pickSmartAnnouncementChannel(guild, me, preferredMinigameChannelId = null) {
  if (!guild || !me) return null;

  const sendable = Array.from(guild.channels.cache.values()).filter((ch) => canBotSend(ch, me));
  if (sendable.length === 0) return null;

  // Sort by most recently active message (Snowflake ID desc) as tie-breaker
  const byRecent = (a, b) => {
    const la = BigInt(a.lastMessageId || "0");
    const lb = BigInt(b.lastMessageId || "0");
    return lb > la ? 1 : lb < la ? -1 : 0;
  };

  // 1) High-visibility public chat / announcement channels
  const highVisPublic = sendable
    .filter((ch) => HIGH_VISIBILITY_KEYWORDS.test(ch.name || "") && isEveryoneReadable(ch, guild))
    .sort(byRecent);
  if (highVisPublic.length > 0) return highVisPublic[0];

  // 2) Guild system channel
  if (guild.systemChannel && canBotSend(guild.systemChannel, me)) {
    return guild.systemChannel;
  }

  // 3) Preferred active minigame channel
  if (preferredMinigameChannelId) {
    const mgCh = sendable.find((ch) => ch.id === preferredMinigameChannelId);
    if (mgCh) return mgCh;
  }

  // 4) Most recently active public readable channel
  const publicRecent = sendable.filter((ch) => isEveryoneReadable(ch, guild)).sort(byRecent);
  if (publicRecent.length > 0) return publicRecent[0];

  // 5) Any sendable channel
  return sendable.sort(byRecent)[0];
}

function buildAnnouncementPayload(title, bodyText, ownerId = null) {
  const safeTitle = String(title || "อัปเดตใหม่จากคุมะ!").trim();
  const safeBody = String(bodyText || "").replace(/\\n/g, "\n").trim();
  const ownerTagLine = ownerId ? `\n-# 👑 แจ้งถึงเจ้าของเซิร์ฟเวอร์: <@${ownerId}>` : "";
  return {
    flags: FLAG_V2,
    allowedMentions: ownerId ? { users: [ownerId] } : { parse: [] },
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `### ${BEAR_EMOJI}︲__\` 𝖴𝗉𝖽𝖺𝗍𝖾 ₊ ${safeTitle} 𓂃 \`__\n` +
              `${safeBody}\n` +
              `-# แอดมินสามารถใช้คำสั่ง /ติดตั้งเกม หรือ /ตั้งค่าเกม เพื่อลองเล่นได้เลยครับ` +
              ownerTagLine,
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 5,
                label: "︲ติดตั้งข่าวสาร / ทดลองใช้ระบบ",
                emoji: {
                  id: "1578424936374992998",
                  name: "bearface",
                  animated: true,
                },
                url: "https://discord.gg/EHHybsbHxD",
              },
            ],
          },
        ],
      },
    ],
  };
}

async function handleKumaAnnounceCommand(interaction, supabase, client) {
  if (!isOwner(interaction.user.id, client)) {
    return interaction.reply({
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content: "### 🚫︲คำสั่งนี้ใช้ได้เฉพาะเจ้าของบอทคุมะเท่านั้นครับ",
            },
          ],
        },
      ],
    });
  }

  const title = interaction.options.getString("หัวข้อ") || "อัปเดตมินิเกมใหม่!";
  const message = interaction.options.getString("ข้อความ", true);
  const dryRun = interaction.options.getBoolean("ทดสอบ") ?? true;

  await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

  // Load most recently updated active minigame channel per guild (used as priority #3)
  const minigameChannelByGuild = new Map();
  if (supabase) {
    const { data: rows } = await supabase
      .from("tenant_minigame_channels")
      .select("guild_id, channel_id, updated_at")
      .eq("is_active", true)
      .order("updated_at", { ascending: false });

    for (const row of rows || []) {
      if (!row?.guild_id || !row?.channel_id) continue;
      if (!minigameChannelByGuild.has(row.guild_id)) {
        minigameChannelByGuild.set(row.guild_id, row.channel_id);
      }
    }
  }

  const allGuilds = Array.from(client.guilds.cache.values());
  const previewTargets = [];
  let unsendableCount = 0;

  for (const guild of allGuilds) {
    const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
    const picked = pickSmartAnnouncementChannel(guild, me, minigameChannelByGuild.get(guild.id));
    if (picked) {
      previewTargets.push({ guild, channel: picked });
    } else {
      unsendableCount++;
    }
  }

  if (dryRun) {
    const samplePayload = buildAnnouncementPayload(title, message, interaction.guild?.ownerId || interaction.user.id);
    return interaction.editReply({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content:
                `### 🧪︲โหมดทดสอบ (ยังไม่ได้ส่งจริง)\n` +
                `> พบเซิร์ฟเวอร์ทั้งหมด **${allGuilds.length}** เซิร์ฟเวอร์\n` +
                `> ส่งได้จริง: **${previewTargets.length}** เซิร์ฟเวอร์ (เลือก 1 ห้องที่คนเห็นแน่ๆ ต่อเซิร์ฟ)\n` +
                `> ข้าม (ขาดสิทธิ์ส่งข้อความ): **${unsendableCount}** เซิร์ฟเวอร์\n` +
                `> เมื่อพร้อมยิงจริง ให้รันคำสั่งเดิมโดยตั้ง **\`ทดสอบ: False\`** ครับ\n\n` +
                `**ตัวอย่างข้อความ:**`,
            },
          ],
        },
        ...samplePayload.components,
      ],
    });
  }

  let sent = 0;
  let failed = 0;

  for (const { guild, channel } of previewTargets) {
    try {
      const payload = buildAnnouncementPayload(title, message, guild.ownerId || null);
      await channel.send(payload);
      sent++;
    } catch (err) {
      failed++;
      console.warn(`[kumaAnnounce] Failed guild=${guild.id} ch=${channel.id}:`, err.message);
    }

    // Smooth rate-limit pacing
    await new Promise((r) => setTimeout(r, 500));
  }

  return interaction.editReply({
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `### 📣︲ส่งประกาศอัปเดตเรียบร้อยแล้ว\n` +
              `> - เป้าหมายที่ส่งได้: **${previewTargets.length}** / ${allGuilds.length} เซิร์ฟเวอร์\n` +
              `> - ส่งสำเร็จ: **${sent}**\n` +
              `> - ข้าม (ขาดสิทธิ์): **${unsendableCount}**\n` +
              `> - ล้มเหลว: **${failed}**`,
          },
        ],
      },
    ],
  });
}

module.exports = {
  handleKumaAnnounceCommand,
  buildAnnouncementPayload,
  pickSmartAnnouncementChannel,
};
