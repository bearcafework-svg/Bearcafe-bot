// src/akari/commands/kumaAnnounceCommand.js
// คำสั่งเฉพาะเจ้าของบอทคุมะ: /ประกาศอัปเดต
// - เลือกห้องที่คนเห็นแน่ๆ 1 ห้องต่อ 1 เซิร์ฟเวอร์แบบฉลาด + แท็กเจ้าของเซิร์ฟท้ายการ์ด
// - รองรับแนบรูปภาพ (ไม่บังคับ)
// - โหมดทดสอบ (ทดสอบ: True) มีปุ่ม ยืนยันส่งจริงทันที / สลับแจ้ง Telegram / ยกเลิก
// - ติดตามความคืบหน้าผ่าน Telegram (ส่ง 1 ข้อความแล้วแก้ไขความคืบหน้าอัตโนมัติ)

const fs = require("fs");
const path = require("path");
const { MessageFlags, PermissionFlagsBits, ChannelType } = require("discord.js");

const PROGRESS_STATE_PATH = path.join(__dirname, "../../../data/kuma-announce-progress.json");

function saveAnnounceProgressState(state) {
  try {
    const dir = path.dirname(PROGRESS_STATE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(PROGRESS_STATE_PATH, JSON.stringify(state, null, 2), "utf8");
  } catch (err) {
    console.warn("[kumaAnnounce] Failed to save progress state:", err.message);
  }
}

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const BEAR_EMOJI = "<a:bearface:1578424936374992998>";
const HIGH_VISIBILITY_KEYWORDS = /ประกาศ|ข่าวสาร|อัปเดต|announce|news|update|พูดคุย|แชท|ทั่วไป|chat|general|main|lobby|lounge/i;

const pendingAnnouncements = new Map(); // draftId -> { title, message, imageUrl, notifyTelegram, ownerId, createdAt }
const DRAFT_TTL_MS = 15 * 60 * 1000;

function cleanupExpiredDrafts() {
  const now = Date.now();
  for (const [k, v] of pendingAnnouncements.entries()) {
    if (now - (v.createdAt || 0) > DRAFT_TTL_MS) pendingAnnouncements.delete(k);
  }
}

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

// ─── Telegram Live Progress Helper (Single Edited Message) ──────────────────
function hasTelegramConfig() {
  return Boolean((process.env.TELEGRAM_BOT_TOKEN || "").trim() && String(process.env.TELEGRAM_CHAT_ID || "").trim());
}

async function sendTelegramMessage(text) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!token || !chatId) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    });
    const data = await res.json().catch(() => null);
    return data?.ok ? data.result?.message_id || null : null;
  } catch (err) {
    console.warn("[kumaAnnounce] Telegram sendMessage error:", err.message);
    return null;
  }
}

async function editTelegramMessage(messageId, text) {
  const token = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = String(process.env.TELEGRAM_CHAT_ID || "").trim();
  if (!token || !chatId || !messageId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, message_id: messageId, text, disable_web_page_preview: true }),
    });
    const data = await res.json().catch(() => null);
    return Boolean(data?.ok);
  } catch (err) {
    console.warn("[kumaAnnounce] Telegram editMessageText error:", err.message);
    return false;
  }
}

// ─── Smart Channel Picker ────────────────────────────────────────────────────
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

function pickSmartAnnouncementChannel(guild, me, preferredMinigameChannelId = null) {
  if (!guild || !me) return null;

  const sendable = Array.from(guild.channels.cache.values()).filter((ch) => canBotSend(ch, me));
  if (sendable.length === 0) return null;

  const byRecent = (a, b) => {
    const la = BigInt(a.lastMessageId || "0");
    const lb = BigInt(b.lastMessageId || "0");
    return lb > la ? 1 : lb < la ? -1 : 0;
  };

  const highVisPublic = sendable
    .filter((ch) => HIGH_VISIBILITY_KEYWORDS.test(ch.name || "") && isEveryoneReadable(ch, guild))
    .sort(byRecent);
  if (highVisPublic.length > 0) return highVisPublic[0];

  if (guild.systemChannel && canBotSend(guild.systemChannel, me)) {
    return guild.systemChannel;
  }

  if (preferredMinigameChannelId) {
    const mgCh = sendable.find((ch) => ch.id === preferredMinigameChannelId);
    if (mgCh) return mgCh;
  }

  const publicRecent = sendable.filter((ch) => isEveryoneReadable(ch, guild)).sort(byRecent);
  if (publicRecent.length > 0) return publicRecent[0];

  return sendable.sort(byRecent)[0];
}

// ─── Payload Builders ────────────────────────────────────────────────────────
function buildAnnouncementPayload(title, bodyText, ownerId = null, imageUrl = null) {
  const safeTitle = String(title || "อัปเดตใหม่จากคุมะ!").trim();
  const safeBody = String(bodyText || "").replace(/\\n/g, "\n").trim();
  const ownerTagLine = ownerId ? `\n-# 👑 แจ้งถึงเจ้าของเซิร์ฟเวอร์: <@${ownerId}>` : "";

  const innerComponents = [
    {
      type: 10,
      content:
        `### ${BEAR_EMOJI}︲__\` 𝖴𝗉𝖽𝖺𝗍𝖾 ₊ ${safeTitle} 𓂃 \`__\n` +
        `${safeBody}` +
        ownerTagLine,
    },
  ];

  if (imageUrl) {
    innerComponents.push({
      type: 12,
      items: [{ media: { url: imageUrl } }],
    });
  }

  innerComponents.push(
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
          url: "https://discord.gg/K6EZkuHfQC",
        },
      ],
    }
  );

  return {
    flags: FLAG_V2,
    allowedMentions: ownerId ? { users: [ownerId] } : { parse: [] },
    components: [{ type: 17, components: innerComponents }],
  };
}

function buildPreviewPayload(draftId, draft, allGuildCount, sendableCount, unsendableCount, sampleOwnerId) {
  const samplePayload = buildAnnouncementPayload(draft.title, draft.message, sampleOwnerId, draft.imageUrl);
  const tgConfigured = hasTelegramConfig();
  const tgLabel = draft.notifyTelegram
    ? "📲 Telegram: เปิดอยู่"
    : "📲 Telegram: ปิดอยู่";

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `### 🧪︲โหมดทดสอบ (ยังไม่ได้ส่งจริง)\n` +
              `> - เซิร์ฟเวอร์ทั้งหมด: **${allGuildCount}** เซิร์ฟเวอร์\n` +
              `> - ส่งได้จริง: **${sendableCount}** เซิร์ฟเวอร์ (1 ห้องที่คนเห็นแน่ๆ ต่อเซิร์ฟ)\n` +
              `> - ข้าม (ขาดสิทธิ์ส่งข้อความ): **${unsendableCount}** เซิร์ฟเวอร์\n` +
              (draft.imageUrl ? `> - รูปภาพแนบ: **มีรูปภาพประกอบ**\n` : "") +
              (tgConfigured
                ? `> - ความคืบหน้า Telegram: **${draft.notifyTelegram ? "เปิด (อัปเดตข้อความเดียวอัตโนมัติ)" : "ปิด"}**\n`
                : `> - ความคืบหน้า Telegram: *ยังไม่ได้ตั้งค่า TELEGRAM_BOT_TOKEN/CHAT_ID*\n`) +
              `\n**ตัวอย่างข้อความที่จะส่ง:**`,
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 3,
                label: "ยืนยันส่งจริงทันที",
                custom_id: `kuma_ann_confirm:${draftId}`,
              },
              {
                type: 2,
                style: draft.notifyTelegram ? 1 : 2,
                label: tgLabel,
                custom_id: `kuma_ann_tg:${draftId}`,
                disabled: !tgConfigured,
              },
              {
                type: 2,
                style: 2,
                label: "ยกเลิก",
                custom_id: `kuma_ann_cancel:${draftId}`,
              },
            ],
          },
        ],
      },
      ...samplePayload.components,
    ],
  };
}

async function resolveTargets(supabase, client) {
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
  const sendableTargets = [];
  let unsendableCount = 0;

  for (const guild of allGuilds) {
    const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
    const picked = pickSmartAnnouncementChannel(guild, me, minigameChannelByGuild.get(guild.id));
    if (picked) {
      sendableTargets.push({ guild, channel: picked });
    } else {
      unsendableCount++;
    }
  }

  return { allGuildCount: allGuilds.length, sendableTargets, unsendableCount };
}

async function runBroadcast({ interaction, supabase, client, title, message, imageUrl, notifyTelegram }) {
  const { allGuildCount, sendableTargets, unsendableCount } = await resolveTargets(supabase, client);
  const total = sendableTargets.length;

  let tgMsgId = null;
  const startedAt = new Date().toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour12: false });
  const startedAtIso = new Date().toISOString();

  saveAnnounceProgressState({
    status: total === 0 ? "completed" : "running",
    title,
    done: 0,
    total,
    allGuildCount,
    sent: 0,
    failed: 0,
    unsendableCount,
    startedAt,
    startedAtIso,
    updatedAt: startedAt,
    updatedAtIso: startedAtIso,
  });

  if (notifyTelegram && hasTelegramConfig()) {
    tgMsgId = await sendTelegramMessage(
      `📣 [Kuma Announce] กำลังเริ่มส่งประกาศ\n` +
      `หัวข้อ: ${title}\n` +
      `เวลาเริ่ม: ${startedAt}\n` +
      `ความคืบหน้า: 0 / ${total} เซิร์ฟเวอร์ (0%)\n` +
      `สำเร็จ: 0 | ล้มเหลว: 0 | ข้าม (ขาดสิทธิ์): ${unsendableCount}`
    );
  }

  let sent = 0;
  let failed = 0;

  for (let i = 0; i < sendableTargets.length; i++) {
    const { guild, channel } = sendableTargets[i];
    try {
      const payload = buildAnnouncementPayload(title, message, guild.ownerId || null, imageUrl);
      await channel.send(payload);
      sent++;
    } catch (err) {
      failed++;
      console.warn(`[kumaAnnounce] Failed guild=${guild.id} ch=${channel.id}:`, err.message);
    }

    const done = i + 1;
    if (done % 3 === 0 || done === total) {
      const nowTime = new Date().toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour12: false });
      saveAnnounceProgressState({
        status: done === total ? "completed" : "running",
        title,
        done,
        total,
        allGuildCount,
        sent,
        failed,
        unsendableCount,
        startedAt,
        startedAtIso,
        updatedAt: nowTime,
        updatedAtIso: new Date().toISOString(),
      });
    }

    if (tgMsgId && (done % 5 === 0 || done === total)) {
      const pct = total > 0 ? Math.round((done / total) * 100) : 100;
      const statusText = done === total ? "✅ ส่งประกาศเสร็จสิ้น" : "📣 [Kuma Announce] กำลังส่งประกาศ...";
      await editTelegramMessage(
        tgMsgId,
        `${statusText}\n` +
        `หัวข้อ: ${title}\n` +
        `เวลาเริ่ม: ${startedAt}\n` +
        `ความคืบหน้า: ${done} / ${total} เซิร์ฟเวอร์ (${pct}%)\n` +
        `สำเร็จ: ${sent} | ล้มเหลว: ${failed} | ข้าม (ขาดสิทธิ์): ${unsendableCount}`
      );
    }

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
              `> - เป้าหมายที่ส่งได้: **${total}** / ${allGuildCount} เซิร์ฟเวอร์\n` +
              `> - ส่งสำเร็จ: **${sent}**\n` +
              `> - ข้าม (ขาดสิทธิ์): **${unsendableCount}**\n` +
              `> - ล้มเหลว: **${failed}**` +
              (tgMsgId ? `\n> - 📲 อัปเดตความคืบหน้าเข้า Telegram เรียบร้อยแล้ว` : ""),
          },
        ],
      },
    ],
  });
}

async function handleKumaAnnounceCommand(interaction, supabase, client) {
  cleanupExpiredDrafts();
  if (!isOwner(interaction.user.id, client)) {
    return interaction.reply({
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [
        {
          type: 17,
          components: [{ type: 10, content: "### 🚫︲คำสั่งนี้ใช้ได้เฉพาะเจ้าของบอทคุมะเท่านั้นครับ" }],
        },
      ],
    });
  }

  const title = interaction.options.getString("หัวข้อ") || "อัปเดตมินิเกมใหม่!";
  const message = interaction.options.getString("ข้อความ", true);
  const imageAtt = interaction.options.getAttachment("รูปภาพ");
  const imageUrl = imageAtt && String(imageAtt.contentType || "").startsWith("image/") ? imageAtt.url : null;
  const dryRun = interaction.options.getBoolean("ทดสอบ") ?? true;

  if (imageAtt && !imageUrl) {
    return interaction.reply({
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [
        {
          type: 17,
          components: [{ type: 10, content: "### ⚠️︲ไฟล์ที่แนบต้องเป็นรูปภาพเท่านั้นครับ (PNG / JPG / WEBP / GIF)" }],
        },
      ],
    });
  }

  await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

  if (dryRun) {
    const { allGuildCount, sendableTargets, unsendableCount } = await resolveTargets(supabase, client);
    const draftId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const draft = {
      title,
      message,
      imageUrl,
      notifyTelegram: hasTelegramConfig(),
      ownerId: interaction.user.id,
      allGuildCount,
      sendableCount: sendableTargets.length,
      unsendableCount,
      createdAt: Date.now(),
    };
    pendingAnnouncements.set(draftId, draft);

    return interaction.editReply(
      buildPreviewPayload(
        draftId,
        draft,
        allGuildCount,
        sendableTargets.length,
        unsendableCount,
        interaction.guild?.ownerId || interaction.user.id
      )
    );
  }

  return runBroadcast({
    interaction,
    supabase,
    client,
    title,
    message,
    imageUrl,
    notifyTelegram: hasTelegramConfig(),
  });
}

async function handleKumaAnnounceButton(interaction, supabase, client) {
  cleanupExpiredDrafts();
  if (!isOwner(interaction.user.id, client)) {
    return interaction.reply({
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [
        {
          type: 17,
          components: [{ type: 10, content: "### 🚫︲ปุ่มนี้ใช้ได้เฉพาะเจ้าของบอทคุมะเท่านั้นครับ" }],
        },
      ],
    });
  }

  const [action, draftId] = String(interaction.customId || "").split(":");
  const draft = pendingAnnouncements.get(draftId);
  if (!draft) {
    return interaction.update({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [{ type: 10, content: "### ⏳︲เซสชันตัวอย่างหมดอายุแล้วครับ\n> กรุณาเรียกคำสั่ง `/ประกาศอัปเดต` ใหม่อีกครั้งนะครับ" }],
        },
      ],
    });
  }

  if (action === "kuma_ann_cancel") {
    pendingAnnouncements.delete(draftId);
    return interaction.update({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [{ type: 10, content: "### ✋︲ยกเลิกการส่งประกาศแล้วครับ" }],
        },
      ],
    });
  }

  if (action === "kuma_ann_tg") {
    draft.notifyTelegram = !draft.notifyTelegram;
    draft.createdAt = Date.now();
    return interaction.update(
      buildPreviewPayload(
        draftId,
        draft,
        draft.allGuildCount,
        draft.sendableCount,
        draft.unsendableCount,
        interaction.guild?.ownerId || interaction.user.id
      )
    );
  }

  if (action === "kuma_ann_confirm") {
    pendingAnnouncements.delete(draftId);
    await interaction.update({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content:
                `### ⏳︲กำลังทยอยส่งประกาศไปยัง **${draft.sendableCount}** เซิร์ฟเวอร์ครับ...\n` +
                (draft.notifyTelegram && hasTelegramConfig()
                  ? `> 📲 คุณสามารถติดตามความคืบหน้าแบบสดได้ใน **Telegram** ครับ`
                  : `> กรุณารอสักครู่ ระบบจะสรุปผลที่ข้อความนี้เมื่อส่งเสร็จครับ`),
            },
          ],
        },
      ],
    });

    return runBroadcast({
      interaction,
      supabase,
      client,
      title: draft.title,
      message: draft.message,
      imageUrl: draft.imageUrl,
      notifyTelegram: draft.notifyTelegram,
    });
  }
}

module.exports = {
  handleKumaAnnounceCommand,
  handleKumaAnnounceButton,
  buildAnnouncementPayload,
  pickSmartAnnouncementChannel,
};
