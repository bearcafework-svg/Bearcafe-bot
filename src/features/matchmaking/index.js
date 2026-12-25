// src/features/matchmaking/index.js
// ระบบลงหาคู่ (Matchmaking Private Voice Room 2 คน)
// 1. สมาชิกเข้าห้อง Lobby (1585631109092216964) -> สร้างห้องเสียงส่วนตัว 2 คนในหมวดหมู่ (1549346989609721916) ซิงค์สิทธิ์ตามหมวดหมู่
// 2. ชื่อห้อง: 💞︲หมีหาคู่ {ลำดับ}
// 3. แผงตั้งค่า Component V2 (เฉพาะเจ้าของห้อง):
//    - หน้า 1: เลือกความสนใจแบบ Single-select (เทา=ยังไม่เลือก, เขียว=เลือกแล้ว, กดซ้ำเพื่อยกเลิก) + ปุ่ม "ถัดไป"
//    - หน้า 2: ปุ่ม "กรอกข้อความ" (Modal 0-50 ตัวอักษร, จำค่าเดิมได้), ปุ่ม "ย้อนกลับ", ปุ่ม "เริ่มหาคู่"
// 4. กด "เริ่มหาคู่" (ได้ 1 ครั้ง/ห้อง): ลบแผงตั้งค่าเดิม -> ส่งข้อความใหม่พร้อมแท็กยศที่เลือก (allowedMentions) -> ตั้ง Voice Status
// 5. Anti-spam: role_blacklist, 1 คน=1 ห้อง, คูลดาวน์สร้างห้อง 60 วิ, กรองลิงก์/คำต้องห้าม (banned_words)
// 6. ลบห้องอัตโนมัติเมื่อห้องว่างเหลือ 0 คนเท่านั้น (+ ล้างห้องว่างค้างตอนรีสตาร์ท)

const {
  ChannelType,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require("discord.js");
const sharedSettings = require("../../sharedSettings.json");
const { getSupabaseClient } = require("../../services/supabaseClient");
const { registerButton, registerModal } = require("../../interactions/router");
const { safeDeleteChannel, safeMoveMember } = require("../../../utils/discordSafety");
const { sendRoomLog } = require("../../../utils/roomLogger");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const FLAG_V2_EPHEMERAL = FLAG_V2 | MessageFlags.Ephemeral;

const LOBBY_CHANNEL_ID = "1585631109092216964";
const CATEGORY_ID = "1549346989609721916";
const ROOM_NAME_PREFIX = "💞︲หมีหาคู่ ";
const CREATE_COOLDOWN_MS = 60 * 1000;
const BANNED_WORDS_CACHE_TTL_MS = 5 * 60 * 1000;

const INTEREST_OPTIONS = [
  {
    key: "male_female",
    label: "ชายรักหญิง",
    emoji: { id: "1585326586171883611", name: "11_heterosexual", animated: false },
    roleIds: ["1230902111072555119", "1585327441537409044"],
  },
  {
    key: "male_male",
    label: "ชายรักชาย",
    emoji: { id: "1585326611128000654", name: "12_gay", animated: false },
    roleIds: ["1230902115036041280"],
  },
  {
    key: "female_female",
    label: "หญิงรักหญิง",
    emoji: { id: "1585326641905934417", name: "13_lesbian", animated: false },
    roleIds: ["1465700608920256688"],
  },
  {
    key: "any_gender",
    label: "รักได้ทุกเพศ",
    emoji: { id: "1585326669508378674", name: "14_love_all", animated: false },
    roleIds: ["1465700613064097855"],
  },
];

const HEART_EMOJI = "<a:valentinespinkheart:1206540253326872716>";
const CHECKMARK_EMOJI = "<:50121checkmark:1358584609087946867>";

// In-memory state
const activeRooms = new Map(); // channelId -> { channelId, guildId, ownerId, number, panelMsgId, selectedKey, messageText, started, createdAt }
const ownerToChannel = new Map(); // ownerId -> channelId
const createCooldowns = new Map(); // userId -> expiresAtMs
const creatingUsers = new Set(); // prevent rapid join race condition

// Banned words cache from Supabase
let bannedWordsCache = { words: [], expiresAt: 0 };

// Periodic RAM cleanup
setInterval(() => {
  const now = Date.now();
  for (const [uid, ts] of createCooldowns.entries()) {
    if (now > ts) createCooldowns.delete(uid);
  }
}, 10 * 60 * 1000).unref();

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getInterestByKey(key) {
  return INTEREST_OPTIONS.find((opt) => opt.key === key) || null;
}

function getNextRoomNumber() {
  const used = new Set();
  for (const room of activeRooms.values()) {
    if (room.number) used.add(room.number);
  }
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

function isBlacklisted(member) {
  const list = Array.isArray(sharedSettings.role_blacklist) ? sharedSettings.role_blacklist : [];
  if (!member?.roles?.cache) return false;
  return list.some((roleId) => member.roles.cache.has(roleId));
}

function containsLinkOrInvite(text) {
  if (!text) return false;
  const linkRegex = /(https?:\/\/|www\.|discord\.gg\/|discord(?:app)?\.com\/invite\/)/i;
  return linkRegex.test(text);
}

async function getBannedWords() {
  const now = Date.now();
  if (bannedWordsCache.expiresAt > now) {
    return bannedWordsCache.words;
  }

  const sb = getSupabaseClient();
  if (!sb) return bannedWordsCache.words;

  try {
    const { data, error } = await sb.from("banned_words").select("word");
    if (error) {
      console.error("[matchmaking] Failed to fetch banned_words:", error.message);
      return bannedWordsCache.words;
    }
    const words = (data || [])
      .map((row) => String(row.word || "").trim())
      .filter(Boolean);
    bannedWordsCache = {
      words,
      expiresAt: now + BANNED_WORDS_CACHE_TTL_MS,
    };
    return words;
  } catch (err) {
    console.error("[matchmaking] banned_words exception:", err.message);
    return bannedWordsCache.words;
  }
}

async function findBannedWord(text) {
  if (!text) return null;
  const words = await getBannedWords();
  const normalized = text.toLowerCase();
  for (const w of words) {
    const target = w.toLowerCase();
    if (!target) continue;
    if (/^[a-z0-9_]+$/i.test(target)) {
      const rx = new RegExp(`\\b${escapeRegex(target)}\\b`, "i");
      if (rx.test(text)) return w;
    } else if (normalized.includes(target)) {
      return w;
    }
  }
  return null;
}

async function setVoiceStatus(client, channelId, statusText) {
  try {
    const safeStatus = String(statusText || "").slice(0, 500);
    await client.rest.put(`/channels/${channelId}/voice-status`, {
      body: { status: safeStatus },
    });
  } catch (err) {
    console.warn(`[matchmaking] Failed to set voice status for ${channelId}:`, err.message);
  }
}

function getNonBotMemberCount(channel) {
  if (!channel?.members) return 0;
  let count = 0;
  for (const m of channel.members.values()) {
    if (!m.user?.bot) count++;
  }
  return count;
}

function cleanupRoomTracking(channelId) {
  const room = activeRooms.get(channelId);
  if (room && ownerToChannel.get(room.ownerId) === channelId) {
    ownerToChannel.delete(room.ownerId);
  }
  activeRooms.delete(channelId);
}

// ─── Component V2 Builders ───────────────────────────────────────────────────
function buildStep1Payload(room) {
  const selected = getInterestByKey(room.selectedKey);
  const statusText = selected
    ? `> ${CHECKMARK_EMOJI} เลือกแล้ว︰**${selected.label}**`
    : "> *กรุณากดเลือกความสนใจ 1 ตัวเลือกด้านล่าง (กดซ้ำเพื่อยกเลิก)*";

  const interestButtons = INTEREST_OPTIONS.map((opt) => ({
    type: 2,
    style: room.selectedKey === opt.key ? 3 : 2, // Green when selected, gray otherwise
    custom_id: `mm_sel:${room.channelId}:${opt.key}`,
    label: opt.label,
    emoji: opt.emoji,
  }));

  interestButtons.push({
    type: 2,
    style: 1,
    custom_id: `mm_next:${room.channelId}`,
    label: "ถัดไป ▶️",
    disabled: !room.selectedKey,
  });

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
                  `## ${HEART_EMOJI}︲__\` หมีหาคู่ ₊ เลือกความสนใจของคุณ \`__\n` +
                  `-# ห้องของ <@${room.ownerId}>`,
              },
            ],
            accessory: {
              type: 2,
              style: 2,
              custom_id: `mm_step_badge:${room.channelId}:1`,
              label: "1/2",
              disabled: true,
            },
          },
          { type: 14, spacing: 2, divider: true },
          {
            type: 10,
            content: statusText,
          },
          { type: 14, divider: false },
          {
            type: 1,
            components: interestButtons,
          },
        ],
      },
    ],
  };
}

function buildStep2Payload(room) {
  const selected = getInterestByKey(room.selectedKey);
  const defaultMsg = selected ? `${selected.label}มานี่มา` : "-";
  const msgPreview = room.messageText
    ? `> 💬 **ข้อความแนะนำตัว**︰${room.messageText}`
    : `> 💬 **ข้อความแนะนำตัว**︰*(ไม่ได้ระบุ — จะใช้ "${defaultMsg}")*`;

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
                  `## ${HEART_EMOJI}︲__\` หมีหาคู่ ₊ ระบุข้อความ \`__\n` +
                  `-# ห้องของ <@${room.ownerId}> — *ระบุข้อความให้สุภาพ น่ารัก และตรงประเด็นเพื่อให้สมาชิกที่จะเข้ามาทราบความต้องการ* <:cuteplant:1152834055528783872>`,
              },
            ],
            accessory: {
              type: 2,
              style: 2,
              custom_id: `mm_step_badge:${room.channelId}:2`,
              label: "2/2",
              disabled: true,
            },
          },
          { type: 14, spacing: 2, divider: true },
          {
            type: 10,
            content:
              `> ${CHECKMARK_EMOJI} เลือกแล้ว︰**${selected ? selected.label : "-"}**\n` +
              `${msgPreview}\n\n` +
              `-# กดปุ่ม **เริ่มหาคู่** เพื่อส่งประกาศแท็กยศในห้องแชทนี้ (กดได้ **1 ครั้ง/ห้อง** เท่านั้น)`,
          },
          { type: 14, divider: false },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 1,
                custom_id: `mm_back:${room.channelId}`,
                label: "◀️ ย้อนกลับ",
                disabled: false,
              },
              {
                type: 2,
                style: 2,
                custom_id: `mm_msg:${room.channelId}`,
                label: room.messageText ? "✏️ แก้ไขข้อความ" : "📝 กรอกข้อความ",
              },
              {
                type: 2,
                style: 3,
                custom_id: `mm_start:${room.channelId}`,
                label: "💞 เริ่มหาคู่",
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildAnnouncementPayload(room, interest) {
  const roleMentions = interest.roleIds.map((id) => `<@&${id}>`).join(" ");
  const displayMsg = room.messageText || `${interest.label}มานี่มา`;
  const roomUrl = `https://discord.com/channels/${room.guildId}/${room.channelId}`;

  return {
    flags: FLAG_V2,
    allowedMentions: {
      roles: interest.roleIds,
      users: [room.ownerId],
    },
    components: [
      {
        type: 10,
        content: `${displayMsg} ${roleMentions} โพสต์โดย <@${room.ownerId}>`,
      },
      {
        type: 1,
        components: [
          {
            type: 2,
            style: 5,
            url: roomUrl,
            label: "กดเข้าห้องพูดคุย",
            emoji: {
              id: "1585326477359063223",
              name: "09_love_search",
              animated: false,
            },
          },
        ],
      },
    ],
  };
}

async function handleLobbyJoin(client, newState) {
  const member = newState.member;
  const guild = newState.guild;
  if (!member || member.user?.bot || !guild) return;

  const userId = member.id;
  if (creatingUsers.has(userId)) return;

  // 1. Check blacklist
  if (isBlacklisted(member)) {
    await member.voice?.disconnect("Blacklisted role in matchmaking lobby").catch(() => {});
    return;
  }

  // 2. If user already owns an active matchmaking room, move them back to it
  const existingChannelId = ownerToChannel.get(userId);
  if (existingChannelId) {
    const existingChannel = guild.channels.cache.get(existingChannelId);
    if (existingChannel) {
      await safeMoveMember(member, existingChannel, "Return to existing matchmaking room");
      return;
    }
    cleanupRoomTracking(existingChannelId);
  }

  // 3. Anti-spam cooldown (60s)
  const now = Date.now();
  const cdExpiry = createCooldowns.get(userId) || 0;
  if (now < cdExpiry) {
    await member.voice?.disconnect("Matchmaking create cooldown").catch(() => {});
    return;
  }

  creatingUsers.add(userId);
  try {
    const category =
      guild.channels.cache.get(CATEGORY_ID) ||
      (await guild.channels.fetch(CATEGORY_ID).catch(() => null));

    if (!category) {
      console.error(`[matchmaking] Category ${CATEGORY_ID} not found.`);
      return;
    }

    const roomNum = getNextRoomNumber();
    const roomName = `${ROOM_NAME_PREFIX}${roomNum}`;

    // Create 2-person voice channel synced with category permissions
    const createdChannel = await guild.channels.create({
      name: roomName,
      type: ChannelType.GuildVoice,
      parent: CATEGORY_ID,
      userLimit: 2,
      reason: `Matchmaking room created for ${member.user.tag} (${userId})`,
    });

    // Explicitly lock permissions to category just to be sure
    await createdChannel.lockPermissions().catch(() => {});

    const room = {
      channelId: createdChannel.id,
      guildId: guild.id,
      ownerId: userId,
      number: roomNum,
      panelMsgId: null,
      selectedKey: null,
      messageText: "",
      started: false,
      createdAt: now,
    };

    activeRooms.set(createdChannel.id, room);
    ownerToChannel.set(userId, createdChannel.id);
    createCooldowns.set(userId, now + CREATE_COOLDOWN_MS);

    await safeMoveMember(member, createdChannel, "Move to new matchmaking room");

    // Send Step 1 Component V2 setup panel into the voice channel's text chat
    const panelMsg = await createdChannel.send(buildStep1Payload(room)).catch((err) => {
      console.error(`[matchmaking] Failed to send setup panel in ${createdChannel.id}:`, err.message);
      return null;
    });

    if (panelMsg) {
      room.panelMsgId = panelMsg.id;
    }

    try {
      sendRoomLog("create", member, createdChannel);
    } catch {}
  } catch (err) {
    console.error("[matchmaking] Failed to create matchmaking room:", err.message);
  } finally {
    creatingUsers.delete(userId);
  }
}

async function handlePotentialEmptyRoom(oldState) {
  const channel = oldState.channel;
  if (!channel) return;
  if (channel.parentId !== CATEGORY_ID) return;
  if (channel.id === LOBBY_CHANNEL_ID) return;

  const isTracked = activeRooms.has(channel.id);
  const isNamedMatchmaking = String(channel.name || "").startsWith(ROOM_NAME_PREFIX);
  if (!isTracked && !isNamedMatchmaking) return;

  if (getNonBotMemberCount(channel) === 0) {
    cleanupRoomTracking(channel.id);
    await safeDeleteChannel(channel, "Matchmaking room empty (0 members)");
  }
}

function validateRoomAccess(interaction, channelId) {
  const room = activeRooms.get(channelId);
  if (!room) {
    return { ok: false, message: "⏳ ไม่พบข้อมูลห้องหาคู่นี้แล้วค่ะ (อาจถูกลบหรือบอทรีสตาร์ทไปแล้ว)" };
  }
  if (room.ownerId !== interaction.user.id) {
    return { ok: false, message: "⛔ เฉพาะเจ้าของห้องหาคู่นี้เท่านั้นที่กดตั้งค่าได้ค่ะ" };
  }
  if (room.started) {
    return { ok: false, message: "ℹ️ ห้องนี้เริ่มประกาศหาคู่ไปแล้วค่ะ (กดได้ 1 ครั้งต่อห้อง)" };
  }
  return { ok: true, room };
}

function setupMatchmaking(client) {
  // 1. Clean up orphaned empty matchmaking rooms on startup
  client.once("ready", async () => {
    try {
      const category = await client.channels.fetch(CATEGORY_ID).catch(() => null);
      const guild = category?.guild;
      if (!guild) return;

      for (const ch of guild.channels.cache.values()) {
        if (
          ch.parentId === CATEGORY_ID &&
          ch.id !== LOBBY_CHANNEL_ID &&
          ch.type === ChannelType.GuildVoice &&
          String(ch.name || "").startsWith(ROOM_NAME_PREFIX) &&
          getNonBotMemberCount(ch) === 0
        ) {
          await safeDeleteChannel(ch, "Cleanup orphaned empty matchmaking room on startup");
        }
      }
    } catch (err) {
      console.warn("[matchmaking] Startup cleanup warning:", err.message);
    }
  });

  // 2. Voice State Listener
  client.on("voiceStateUpdate", async (oldState, newState) => {
    try {
      if (oldState.channelId && oldState.channelId !== newState.channelId) {
        await handlePotentialEmptyRoom(oldState);
      }

      if (newState.channelId === LOBBY_CHANNEL_ID && oldState.channelId !== LOBBY_CHANNEL_ID) {
        await handleLobbyJoin(client, newState);
      }
    } catch (err) {
      console.error("[matchmaking] voiceStateUpdate error:", err.message);
    }
  });

  // 3. Button Handlers (mm_*)
  registerButton("mm_", async (interaction) => {
    const parts = interaction.customId.split(":");
    const action = parts[0];
    const channelId = parts[1];
    const arg = parts[2];

    const check = validateRoomAccess(interaction, channelId);
    if (!check.ok) {
      return interaction.reply({ content: check.message, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const { room } = check;

    if (action === "mm_sel") {
      const opt = getInterestByKey(arg);
      if (!opt) return interaction.deferUpdate().catch(() => {});

      // Single-select: toggle off if clicking the same button again
      room.selectedKey = room.selectedKey === opt.key ? null : opt.key;
      return interaction.update(buildStep1Payload(room)).catch(() => {});
    }

    if (action === "mm_next") {
      if (!room.selectedKey) {
        return interaction.reply({
          content: "⚠️ กรุณาเลือกความสนใจ 1 ตัวเลือกก่อนกดถัดไปค่ะ",
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      return interaction.update(buildStep2Payload(room)).catch(() => {});
    }

    if (action === "mm_back") {
      // Keep room.selectedKey and room.messageText intact
      return interaction.update(buildStep1Payload(room)).catch(() => {});
    }

    if (action === "mm_msg") {
      const modal = new ModalBuilder()
        .setCustomId(`mm_modal_msg:${room.channelId}`)
        .setTitle("กรอกข้อความหาคู่ (ไม่บังคับ)");

      const input = new TextInputBuilder()
        .setCustomId("mm_message_input")
        .setLabel("ข้อความแนะนำตัว (0–50 ตัวอักษร)")
        .setPlaceholder("เช่น หาเพื่อนคุยชิลๆ ฟังเพลงด้วยกัน (เว้นว่างได้)")
        .setStyle(TextInputStyle.Short)
        .setMinLength(0)
        .setMaxLength(50)
        .setRequired(false);

      if (room.messageText) {
        input.setValue(room.messageText.slice(0, 50));
      }

      modal.addComponents(new ActionRowBuilder().addComponents(input));
      return interaction.showModal(modal).catch((err) => {
        console.error("[matchmaking] showModal error:", err.message);
      });
    }

    if (action === "mm_start") {
      const interest = getInterestByKey(room.selectedKey);
      if (!interest) {
        return interaction.reply({
          content: "⚠️ กรุณาย้อนกลับไปเลือกความสนใจก่อนเริ่มหาคู่ค่ะ",
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }

      // Lock immediately to prevent double-click / role-ping spam
      room.started = true;
      await interaction.deferUpdate().catch(() => {});

      const voiceChannel =
        interaction.guild?.channels?.cache?.get(room.channelId) ||
        (await client.channels.fetch(room.channelId).catch(() => null));

      if (!voiceChannel) {
        cleanupRoomTracking(room.channelId);
        return;
      }

      // Delete the setup panel first, then send a brand-new message so Discord pings the role(s)
      if (interaction.message?.deletable) {
        await interaction.message.delete().catch(() => {});
      } else if (room.panelMsgId) {
        const oldMsg = await voiceChannel.messages.fetch(room.panelMsgId).catch(() => null);
        if (oldMsg) await oldMsg.delete().catch(() => {});
      }

      await voiceChannel.send(buildAnnouncementPayload(room, interest)).catch((err) => {
        console.error(`[matchmaking] Failed to send announcement in ${room.channelId}:`, err.message);
      });

      const voiceStatus = `${HEART_EMOJI} ${room.messageText || `${interest.label}มานี่มา`}`;
      await setVoiceStatus(client, room.channelId, voiceStatus);
    }
  });

  // 4. Modal Submit Handler (mm_modal_msg:<channelId>)
  registerModal("mm_modal_msg:", async (interaction) => {
    const channelId = interaction.customId.split(":")[1];
    const check = validateRoomAccess(interaction, channelId);
    if (!check.ok) {
      return interaction.reply({ content: check.message, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    const { room } = check;

    const rawText = String(interaction.fields.getTextInputValue("mm_message_input") || "")
      .replace(/[\r\n]+/g, " ")
      .trim()
      .slice(0, 50);

    if (rawText) {
      if (containsLinkOrInvite(rawText)) {
        return interaction.reply({
          flags: FLAG_V2_EPHEMERAL,
          components: [{
            type: 17,
            components: [{
              type: 10,
              content: "❌ ไม่อนุญาตให้ใส่ลิงก์หรือคำเชิญ Discord ในข้อความหาคู่ค่ะ",
            }],
          }],
        }).catch(() => {});
      }

      const matchedBad = await findBannedWord(rawText);
      if (matchedBad) {
        return interaction.reply({
          flags: FLAG_V2_EPHEMERAL,
          components: [{
            type: 17,
            components: [{
              type: 10,
              content: "❌ ข้อความมีคำต้องห้ามที่ไม่เหมาะสม กรุณาแก้ไขแล้วลองใหม่อีกครั้งค่ะ",
            }],
          }],
        }).catch(() => {});
      }
    }

    room.messageText = rawText;

    // Update the panel message to reflect the saved message
    if (interaction.isFromMessage && interaction.isFromMessage()) {
      return interaction.update(buildStep2Payload(room)).catch(() => {});
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});
    if (room.panelMsgId) {
      const ch = await client.channels.fetch(room.channelId).catch(() => null);
      const panelMsg = ch ? await ch.messages.fetch(room.panelMsgId).catch(() => null) : null;
      if (panelMsg) await panelMsg.edit(buildStep2Payload(room)).catch(() => {});
    }
    return interaction.editReply({
      content: rawText ? `✅ บันทึกข้อความเรียบร้อยแล้วค่ะ: **${rawText}**` : "✅ ล้างข้อความแนะนำตัวเรียบร้อยแล้วค่ะ",
    }).catch(() => {});
  });

  console.log("💞 [matchmaking] ระบบลงหาคู่ (ห้องเสียงส่วนตัว 2 คน) พร้อมใช้งานแล้ว");
}

module.exports = { setupMatchmaking };
