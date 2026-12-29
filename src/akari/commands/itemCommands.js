// ===================================================
// src/akari/commands/itemCommands.js
// ระบบจัดการคำสั่ง /item และปฏิสัมพันธ์ร้านค้าแลกยศของบอท Kuma
// รองรับ:
// - /item create (Wizard 4/6 ขั้นตอน), /item edit, /item info, /item delete
// - /open market [channel] [banner], /reload market
// - Autocomplete ค้นหาไอเทม
// - Modal ป้อนข้อมูล & แก้ไข
// - หน้าร้านค้า Component V2 พร้อม Dropdown และระบบยืนยันแลกยศ
// ===================================================

const {
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  PermissionFlagsBits,
  MessageFlags,
} = require("discord.js");

const {
  getGuildItems,
  getGuildItemById,
  createGuildItem,
  updateGuildItem,
  deleteGuildItem,
  checkItemRedemptionEligibility,
  executeRoleRedemption,
} = require("../store/itemStoreEngine");

const { getTenantStoreConfig, saveTenantStoreConfig } = require("../store/storeEngine");
const { trackStoreRedeem, trackPremiumView } = require("../services/kumaAnalyticsService");
const { buildPremiumUpsellV2 } = require("./kumaMinigameFlowsV2");
const { getTenantPlan, getUserTenantRank, flushTenantPoints } = require("../minigames/minigamesEngine");
const { buildUserPointsPayload } = require("./pointsCommands");

const {
  buildMarketPayloads,
  buildItemRedeemConfirmPayload,
  buildItemInfoPayload,
  buildItemDeleteConfirmPayload,
  buildItemDeleteSuccessPayload,
  buildItemEditDashboardPayload,
  buildItemEditSuccessPayload,
  buildRedeemSuccessPayload,
  buildErrorPayload,
  buildSuccessPayload,
  buildItemCreateWizardPayload,
  buildItemCreateSuccessPayload,
  buildItemRoleSelectPayload,
} = require("../store/itemStorePayloads");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;

// In-Memory Sessions สำหรับ Wizard สร้างไอเทม (/item create)
const itemWizardSessions = new Map(); // sessionId -> sessionData
// In-Memory Sessions สำหรับการแก้ไขไอเทม (/item edit)
const itemEditSessions = new Map(); // sessionId -> sessionData
const WIZARD_TTL_MS = 15 * 60 * 1000; // 15 นาที

function generateWizardSessionId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * ถอด MessageFlags.Ephemeral และ property ephemeral ออกจาก payload ก่อนใช้กับ interaction.update() / editReply()
 */
function withoutEphemeral(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const { ephemeral, ...rest } = payload;
  if (typeof rest.flags === "number") {
    return { ...rest, flags: rest.flags & ~MessageFlags.Ephemeral };
  }
  return rest;
}

/**
 * บังคับให้ Component V2 payload แสดงผลแบบ Ephemeral เฉพาะใน interaction.reply()
 */
function withEphemeralV2(payload) {
  if (!payload || typeof payload !== "object") return payload;
  const { ephemeral, ...rest } = payload;
  const baseFlags = typeof rest.flags === "number" ? rest.flags : FLAG_V2;
  return { ...rest, flags: baseFlags | FLAG_V2 | MessageFlags.Ephemeral };
}

function hasManageGuild(interaction) {
  return Boolean(interaction.guild && interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
}

async function getBotMember(guild) {
  if (!guild) return null;
  return guild.members.me || (await guild.members.fetchMe().catch(() => null));
}

/**
 * ตรวจสอบความพร้อมของยศที่จะมอบให้สมาชิกเมื่อแลกไอเทม
 * ปฏิเสธ @everyone, ยศของบอท/Integration (managed), และยศที่สูงกว่าหรือเท่ากับบอท
 */
function validateRewardRole(guild, me, role) {
  if (!role) return "❌ ไม่พบยศที่เลือกในเซิร์ฟเวอร์ครับ กรุณาเลือกใหม่อีกครั้ง";
  if (role.id === guild.id) return "❌ ไม่สามารถเลือก `@everyone` เป็นยศที่จะได้รับได้ครับ";
  if (role.managed) {
    return `❌ ไม่สามารถเลือกยศ <@&${role.id}> ได้ เนื่องจากเป็นยศอัตโนมัติของบอทหรือระบบ Integration`;
  }
  if (!me || !me.permissions?.has(PermissionFlagsBits.ManageRoles)) {
    return "❌ บอทไม่มีสิทธิ์ `Manage Roles` ในเซิร์ฟเวอร์นี้ครับ กรุณาให้สิทธิ์บอทก่อน";
  }
  if (me.roles.highest.position <= role.position) {
    return (
      `❌ บอทไม่สามารถมอบยศ <@&${role.id}> ได้ เนื่องจากยศนี้อยู่สูงกว่าหรือเท่ากับยศสูงสุดของบอท\n` +
      "> กรุณาลากตำแหน่งยศของบอทให้อยู่สูงกว่ายศที่ต้องการมอบใน Server Settings -> Roles ครับ"
    );
  }
  return null;
}

// Cleanup sessions ที่หมดอายุทุก 5 นาที
setInterval(() => {
  const now = Date.now();
  for (const [id, sess] of itemWizardSessions.entries()) {
    if (now - sess.createdAt > WIZARD_TTL_MS) {
      itemWizardSessions.delete(id);
    }
  }
  for (const [id, sess] of itemEditSessions.entries()) {
    if (now - sess.createdAt > WIZARD_TTL_MS) {
      itemEditSessions.delete(id);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * จัดการคำสั่งหลัก /item
 */
async function handleItemCommand(interaction, supabase) {
  if (!interaction.guild) {
    return interaction.reply({
      content: "❌ คำสั่งนี้สามารถใช้งานได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  const subcommand = interaction.options.getSubcommand();

  // 1. /ไอเทม เพิ่ม (create)
  if (subcommand === "เพิ่ม" || subcommand === "create") {
    if (!hasManageGuild(interaction)) {
      return interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถสร้างไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const name =
      interaction.options.getString("ชื่อไอเทม") ??
      interaction.options.getString("name");
    if (!name || !name.trim()) {
      return interaction.reply({
        content: "❌ กรุณาระบุชื่อไอเทมที่ต้องการสร้างครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

    // ตรวจสอบโควตาจาก Unified Entitlements (ค่าเริ่มต้น: Standard 10 ชิ้น / Premium 30 ชิ้น)
    const planInfo = await getTenantPlan(interaction.guildId, supabase);
    const maxQuota = Number(planInfo.maxStoreItems) || (planInfo.isPremium ? 30 : 10);
    const existingItems = await getGuildItems(supabase, interaction.guildId, false);

    if (existingItems.length >= maxQuota) {
      if (!planInfo.isPremium) {
        trackPremiumView("store_create_quota_limit", interaction.guild, interaction.user?.id);
        return interaction.editReply(withoutEphemeral(buildPremiumUpsellV2()));
      }
      return interaction.editReply(
        withoutEphemeral(
          buildErrorPayload(
            "โควตาไอเทมเต็มแล้ว",
            `เซิร์ฟเวอร์ของคุณมีไอเทมครบตามโควตาสูงสุดแล้ว (${existingItems.length}/${maxQuota} ชิ้น)`
          )
        )
      );
    }

    // สร้าง Session สำหรับ Wizard 4 ขั้นตอน (Standard) หรือ 6 ขั้นตอน (Premium)
    const sessionId = generateWizardSessionId();
    const session = {
      id: sessionId,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      name: name.trim(),
      points: null,
      roleId: null,
      stock: null,
      winsRequired: 0,
      requiredRoleId: null,
      isPremium: planInfo.isPremium,
      mainInteraction: interaction,
      createdAt: Date.now(),
    };
    itemWizardSessions.set(sessionId, session);

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const payload = buildItemCreateWizardPayload(1, session, storeConfig?.currency_emoji, session.isPremium);

    return await interaction.editReply(withoutEphemeral(payload));
  }

  // 2. /ไอเทม แก้ไข (edit)
  if (subcommand === "แก้ไข" || subcommand === "edit") {
    if (!hasManageGuild(interaction)) {
      return interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

    const itemId =
      interaction.options.getString("ไอเทม") ??
      interaction.options.getString("item");
    const item = await getGuildItemById(supabase, interaction.guildId, itemId, true);

    if (!item) {
      return interaction.editReply(
        withoutEphemeral(
          buildErrorPayload("ไม่พบไอเทม", "ไม่พบข้อมูลไอเทมที่ต้องการแก้ไข (อาจถูกลบไปแล้ว)")
        )
      );
    }

    const allItems = await getGuildItems(supabase, interaction.guildId, false);
    const itemIndex = allItems.findIndex((i) => String(i.id) === String(item.id));
    const itemNumber = itemIndex >= 0 ? itemIndex + 1 : 1;

    const sessionId = generateWizardSessionId();
    const session = {
      id: sessionId,
      itemId: item.id,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      name: item.name,
      points: item.points_cost,
      roleId: item.role_id,
      stock: item.stock,
      itemNumber,
      mainInteraction: interaction,
      createdAt: Date.now(),
    };
    itemEditSessions.set(sessionId, session);

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const payload = buildItemEditDashboardPayload(session, itemNumber, storeConfig?.currency_emoji);
    return await interaction.editReply(withoutEphemeral(payload));
  }

  // 3. /ไอเทม ข้อมูล (info)
  if (subcommand === "ข้อมูล" || subcommand === "info") {
    if (!hasManageGuild(interaction)) {
      return interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถดูข้อมูลจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

    const itemId =
      interaction.options.getString("ไอเทม") ??
      interaction.options.getString("item");
    const item = await getGuildItemById(supabase, interaction.guildId, itemId, true);

    if (!item) {
      return interaction.editReply(
        withoutEphemeral(buildErrorPayload("ไม่พบไอเทม", "ไม่พบข้อมูลไอเทมที่เลือกครับ"))
      );
    }

    let redemptionCount = 0;
    if (supabase) {
      try {
        const { count, error } = await supabase
          .from("tenant_store_redemptions")
          .select("id", { count: "exact", head: true })
          .eq("guild_id", interaction.guildId)
          .eq("item_id", item.id);

        if (!error && typeof count === "number") {
          redemptionCount = count;
        }
      } catch (err) {
        console.warn(`[itemCommands] redemptionCount error:`, err.message);
      }
    }

    const allItems = await getGuildItems(supabase, interaction.guildId, false, true);
    const itemIndex = allItems.findIndex((i) => String(i.id) === String(item.id));
    const itemNumber = itemIndex >= 0 ? itemIndex + 1 : 1;

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const payload = buildItemInfoPayload(item, itemNumber, redemptionCount, storeConfig?.currency_emoji);
    return await interaction.editReply(withoutEphemeral(payload));
  }

  // 4. /ไอเทม ลบ (delete)
  if (subcommand === "ลบ" || subcommand === "delete") {
    if (!hasManageGuild(interaction)) {
      return interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถลบไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

    const itemId =
      interaction.options.getString("ไอเทม") ??
      interaction.options.getString("item");
    const item = await getGuildItemById(supabase, interaction.guildId, itemId, true);

    if (!item) {
      return interaction.editReply(
        withoutEphemeral(buildErrorPayload("ไม่พบไอเทม", "ไม่พบข้อมูลไอเทมที่ต้องการลบครับ"))
      );
    }

    const allItems = await getGuildItems(supabase, interaction.guildId, false);
    const itemIndex = allItems.findIndex((i) => String(i.id) === String(item.id));
    const itemNumber = itemIndex >= 0 ? itemIndex + 1 : 1;

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const payload = buildItemDeleteConfirmPayload(item, itemNumber, storeConfig?.currency_emoji);
    return await interaction.editReply(withoutEphemeral(payload));
  }

  // 5. /ไอเทม ห้องใบเสร็จ [ห้อง]
  if (subcommand === "ห้องใบเสร็จ") {
    if (!hasManageGuild(interaction)) {
      return interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถตั้งค่าห้องใบเสร็จได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

    const targetChannel = interaction.options.getChannel("ห้อง") || interaction.options.getChannel("channel");
    if (!targetChannel) {
      await saveTenantStoreConfig(supabase, interaction.guildId, { log_channel_id: null });
      return await interaction.editReply(
        withoutEphemeral(
          buildSuccessPayload(
            "ปิดการส่งใบเสร็จร้านค้าแล้ว",
            "ระบบจะไม่ส่งใบเสร็จแจ้งเตือนเมื่อมีคนแลกไอเทม หากต้องการเปิดใหม่ให้ระบุห้องใน `/ไอเทม ห้องใบเสร็จ ห้อง:<เลือกห้อง>` ครับ"
          )
        )
      );
    }

    const me = await getBotMember(interaction.guild);
    const perms = me && typeof targetChannel.permissionsFor === "function" ? targetChannel.permissionsFor(me) : null;
    if (
      !perms ||
      !perms.has(PermissionFlagsBits.ViewChannel) ||
      !perms.has(PermissionFlagsBits.SendMessages)
    ) {
      return await interaction.editReply(
        withoutEphemeral(
          buildErrorPayload(
            "บอทไม่มีสิทธิ์ส่งข้อความ",
            `บอทไม่มีสิทธิ์ \`View Channel\` หรือ \`Send Messages\` ในห้อง <#${targetChannel.id}> ครับ`
          )
        )
      );
    }

    await saveTenantStoreConfig(supabase, interaction.guildId, { log_channel_id: targetChannel.id });
    return await interaction.editReply(
      withoutEphemeral(
        buildSuccessPayload(
          "ตั้งค่าห้องใบเสร็จสำเร็จ!",
          `เมื่อมีสมาชิกแลกไอเทมในร้านค้า บอทจะส่งใบเสร็จแจ้งเตือนไปยังห้อง <#${targetChannel.id}> อัตโนมัติครับ`
        )
      )
    );
  }
}

/**
 * ฟังก์ชันซิงค์ข้อความหน้าร้านค้าในดิสคอร์ดแบบอัตโนมัติ (Background Realtime Sync)
 * อัปเดตสต็อกคงเหลือลงในการ์ดหน้าร้านทันทีเมื่อมีสมาชิกกดแลกหรือแก้ไขไอเทม
 */
async function syncMarketMessages(guild, supabase) {
  if (!guild || !supabase) return;
  try {
    const storeConfig = await getTenantStoreConfig(supabase, guild.id);
    const marketChannelId = storeConfig?.market_channel_id;
    const messageIds = Array.isArray(storeConfig?.market_message_ids) ? storeConfig.market_message_ids : [];

    if (!marketChannelId || messageIds.length === 0) return;

    const channel =
      guild.channels.cache.get(marketChannelId) ||
      (await guild.channels.fetch(marketChannelId).catch(() => null));
    if (!channel || typeof channel.send !== "function") return;

    const existingMessages = [];
    for (const msgId of messageIds) {
      const msg = await channel.messages.fetch(msgId).catch(() => null);
      if (msg) existingMessages.push(msg);
    }
    if (existingMessages.length === 0) return;

    const items = await getGuildItems(supabase, guild.id, true, true);
    let payloads = buildMarketPayloads(
      guild,
      items,
      storeConfig?.currency_emoji,
      storeConfig?.banner_url || null
    );
    let fallbackPayloads = null;

    const updatedMessageIds = [];
    const maxLen = Math.max(existingMessages.length, payloads.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < payloads.length && i < existingMessages.length) {
        try {
          await existingMessages[i].edit(payloads[i]);
        } catch (err) {
          if (String(err?.message || "").includes("COMPONENT_INVALID_EMOJI")) {
            if (!fallbackPayloads) {
              fallbackPayloads = buildMarketPayloads(guild, items, null, storeConfig?.banner_url || null);
            }
            if (fallbackPayloads[i]) {
              await existingMessages[i].edit(fallbackPayloads[i]).catch((fbErr) =>
                console.warn(`[syncMarketMessages] Fallback edit failed for msg ${existingMessages[i].id}:`, fbErr.message)
              );
            }
          } else {
            console.warn(`[syncMarketMessages] Failed to edit msg ${existingMessages[i].id}:`, err.message);
          }
        }
        updatedMessageIds.push(existingMessages[i].id);
      } else if (i < payloads.length && i >= existingMessages.length) {
        const newMsg = await channel.send(payloads[i]).catch(() => null);
        if (newMsg) updatedMessageIds.push(newMsg.id);
      } else if (i >= payloads.length && i < existingMessages.length) {
        await existingMessages[i].delete().catch(() => {});
      }
    }

    if (
      updatedMessageIds.length !== messageIds.length ||
      updatedMessageIds.some((id, idx) => id !== messageIds[idx])
    ) {
      await saveTenantStoreConfig(supabase, guild.id, {
        market_message_ids: updatedMessageIds,
      }).catch(() => {});
    }
  } catch (syncErr) {
    console.warn(`[syncMarketMessages] Background sync error:`, syncErr.message);
  }
}

/**
 * จัดการคำสั่ง /open market [channel] [banner]
 * ส่งหน้าร้านค้า Component V2 ลงในห้องที่กำหนด โดยไม่ติดคำสั่ง /slash
 */
async function handleOpenMarketCommand(interaction, supabase) {
  if (!interaction.guild) {
    return interaction.reply({
      content: "❌ คำสั่งนี้สามารถใช้งานได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!hasManageGuild(interaction)) {
    return interaction.reply({
      content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถส่งหน้าร้านค้าได้ครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const targetChannel =
    interaction.options.getChannel("ห้อง") ||
    interaction.options.getChannel("channel") ||
    interaction.channel;
  if (!targetChannel || typeof targetChannel.send !== "function") {
    return await interaction.editReply({
      content: "❌ ห้องปลายทางไม่ถูกต้อง หรือไม่สามารถส่งข้อความในห้องดังกล่าวได้ครับ",
    });
  }

  const me = await getBotMember(interaction.guild);
  const permsInTarget = me ? targetChannel.permissionsFor(me) : null;
  if (
    !permsInTarget ||
    !permsInTarget.has(PermissionFlagsBits.ViewChannel) ||
    !permsInTarget.has(PermissionFlagsBits.SendMessages)
  ) {
    return await interaction.editReply({
      content: `❌ บอทไม่มีสิทธิ์ \`View Channel\` หรือ \`Send Messages\` ในห้อง <#${targetChannel.id}> ครับ`,
    });
  }

  const planInfo = await getTenantPlan(interaction.guildId, supabase);
  const bannerAttachment =
    interaction.options.getAttachment("แบนเนอร์") ||
    interaction.options.getAttachment("banner");
  const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
  let bannerUrl = storeConfig?.banner_url || null;

  if (bannerAttachment) {
    if (!planInfo.isPremium) {
      return await interaction.editReply({
        content:
          "👑 **ฟีเจอร์พรีเมียม (Market Header Banner)**\n" +
          "> การแนบรูปภาพแบนเนอร์ส่วนหัวของร้านค้า สงวนสิทธิ์เฉพาะเซิร์ฟเวอร์ระดับ **Premium** เท่านั้นครับ 🌟\n" +
          "> คุณสามารถใช้คำสั่ง `/เปิด ร้านค้า` โดยไม่ต้องแนบรูปภาพ เพื่อเปิดร้านค้าตามปกติได้ครับ",
      });
    }
    if (bannerAttachment.contentType && !bannerAttachment.contentType.startsWith("image/")) {
      return await interaction.editReply({
        content: "❌ ไฟล์แบนเนอร์ที่แนบต้องเป็นไฟล์รูปภาพเท่านั้นครับ (เช่น PNG, JPG, WEBP, GIF)",
      });
    }
    bannerUrl = bannerAttachment.url;
    await saveTenantStoreConfig(supabase, interaction.guildId, { banner_url: bannerUrl });
  }

  const items = await getGuildItems(supabase, interaction.guildId, true, true);
  const payloads = buildMarketPayloads(interaction.guild, items, storeConfig?.currency_emoji, bannerUrl);

  try {
    const sentMessageIds = [];
    for (const p of payloads) {
      const sentMsg = await targetChannel.send(p);
      sentMessageIds.push(sentMsg.id);
    }

    await saveTenantStoreConfig(supabase, interaction.guildId, {
      market_channel_id: targetChannel.id,
      market_message_ids: sentMessageIds,
    });

    // ลบ Ephemeral Reply ทิ้งเพื่อให้ไม่มีแถบ /open market ตกค้าง
    return await interaction.deleteReply().catch(() => {});
  } catch (sendErr) {
    console.error(`[handleOpenMarketCommand] Failed to send market messages:`, sendErr);
    return await interaction.editReply({
      content: `❌ ไม่สามารถส่งการ์ดหน้าร้านค้าได้: ${sendErr.message}`,
    });
  }
}

/**
 * จัดการคำสั่ง /reload market
 * ดึงข้อมูลไอเทมล่าสุดแล้วนำไปอัปเดต (edit) ข้อความหน้าร้านค้าเดิมทุกข้อความ
 */
async function handleReloadMarketCommand(interaction, supabase) {
  if (!interaction.guild) {
    return interaction.reply({
      content: "❌ คำสั่งนี้สามารถใช้งานได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!hasManageGuild(interaction)) {
    return interaction.reply({
      content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถรีโหลดร้านค้าได้ครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
  const marketChannelId = storeConfig?.market_channel_id;
  const oldMessageIds = Array.isArray(storeConfig?.market_message_ids) ? storeConfig.market_message_ids : [];

  if (!marketChannelId || oldMessageIds.length === 0) {
    return await interaction.editReply({
      content: "⚠️ ยังไม่พบข้อความหน้าร้านค้าในระบบ กรุณาใช้คำสั่ง `/เปิด ร้านค้า` เพื่อเปิดหน้าร้านค้าก่อนครับ",
    });
  }

  const channel =
    interaction.guild.channels.cache.get(marketChannelId) ||
    (await interaction.guild.channels.fetch(marketChannelId).catch(() => null));

  if (!channel || typeof channel.send !== "function") {
    return await interaction.editReply({
      content: "⚠️ ไม่พบห้องที่เคยส่งหน้าร้านค้าไว้ (อาจถูกลบไปแล้ว) แนะนำให้ใช้คำสั่ง `/เปิด ร้านค้า` เพื่อส่งหน้าร้านค้าใหม่อีกครั้งครับ",
    });
  }

  const existingMessages = [];
  for (const id of oldMessageIds) {
    const msg = await channel.messages.fetch(id).catch(() => null);
    if (msg) existingMessages.push(msg);
  }

  if (existingMessages.length === 0) {
    return await interaction.editReply({
      content: "⚠️ ไม่พบข้อความหน้าร้านค้าเดิม (อาจถูกลบไปแล้ว) แนะนำให้ใช้คำสั่ง `/เปิด ร้านค้า` เพื่อส่งหน้าร้านค้าใหม่อีกครั้งครับ",
    });
  }

  const items = await getGuildItems(supabase, interaction.guildId, true, true);
  const payloads = buildMarketPayloads(
    interaction.guild,
    items,
    storeConfig?.currency_emoji,
    storeConfig?.banner_url || null
  );

  const updatedMessageIds = [];
  try {
    const maxLen = Math.max(existingMessages.length, payloads.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < payloads.length && i < existingMessages.length) {
        await existingMessages[i].edit(payloads[i]);
        updatedMessageIds.push(existingMessages[i].id);
      } else if (i < payloads.length && i >= existingMessages.length) {
        const newMsg = await channel.send(payloads[i]);
        updatedMessageIds.push(newMsg.id);
      } else if (i >= payloads.length && i < existingMessages.length) {
        await existingMessages[i].delete().catch(() => {});
      }
    }

    await saveTenantStoreConfig(supabase, interaction.guildId, {
      market_message_ids: updatedMessageIds,
    });

    return await interaction.editReply({
      content: `✅ อัปเดตข้อมูลหน้าร้านค้าทั้งหมด (${updatedMessageIds.length} ข้อความ) เรียบร้อยแล้วครับ!`,
    });
  } catch (err) {
    console.error(`[handleReloadMarketCommand] Failed to reload market:`, err);
    return await interaction.editReply({
      content: `❌ เกิดข้อผิดพลาดในการอัปเดตหน้าร้านค้า: ${err.message}`,
    });
  }
}

/**
 * แนะนำรายการไอเทมใน Autocomplete
 */
async function handleItemAutocomplete(interaction, supabase) {
  try {
    if (!interaction.guildId) return;
    const focused = interaction.options.getFocused(true);
    if (!focused || (focused.name !== "ไอเทม" && focused.name !== "item")) return;

    const query = (focused.value || "").toLowerCase().trim();
    const items = await getGuildItems(supabase, interaction.guildId, false);

    const filtered = items
      .filter((item) => {
        if (!query) return true;
        return (
          item.name.toLowerCase().includes(query) ||
          String(item.id) === query ||
          (item.emoji && item.emoji.includes(query))
        );
      })
      .slice(0, 25);

    const choices = filtered.map((item) => ({
      name: `${item.emoji || "🎁"} ${item.name} (${item.points_cost.toLocaleString()} แต้ม)`.slice(0, 100),
      value: String(item.id),
    }));

    return await interaction.respond(choices);
  } catch (err) {
    console.warn(`[itemCommands] Autocomplete error:`, err.message);
  }
}

/**
 * จัดการเมื่อส่ง Modal (สร้าง/แก้ไขไอเทม/ส่วนลด)
 */
async function handleItemModalSubmit(interaction, supabase) {
  if (!interaction.guild) {
    return await interaction.reply({
      content: "❌ คำสั่งนี้สามารถใช้งานได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!hasManageGuild(interaction)) {
    return await interaction.reply({
      content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมหรือส่วนลดได้ครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  const customId = interaction.customId;

  // 0.5 Submit Modal Wizard รวม: กำหนดราคา + สต็อกในหน้าเดียว
  if (customId.startsWith("item_wiz_price_stock_modal:")) {
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const MAX_ITEM_POINTS = 10_000_000;
    const MAX_ITEM_STOCK = 1_000_000;
    const pointsRaw = interaction.fields.getTextInputValue("item_points")?.trim() || "";
    const points = /^\d+$/.test(pointsRaw) ? parseInt(pointsRaw, 10) : NaN;
    if (isNaN(points) || points <= 0 || points > MAX_ITEM_POINTS) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("ข้อมูลไม่ถูกต้อง", "กรุณาระบุราคาไอเทมเป็นตัวเลขจำนวนเต็มระหว่าง 1 ถึง 10,000,000 ครับ")
        )
      );
    }

    const stockRaw = interaction.fields.getTextInputValue("item_stock")?.trim() || "";
    const stockNum = /^\d+$/.test(stockRaw) ? parseInt(stockRaw, 10) : NaN;
    session.points = points;
    session.stock = !stockRaw || isNaN(stockNum) || stockNum <= 0 ? -1 : Math.min(MAX_ITEM_STOCK, stockNum);

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const updatedPayload = buildItemCreateWizardPayload(1, session, storeConfig?.currency_emoji, session.isPremium);
    return await interaction.update(withoutEphemeral(updatedPayload));
  }

  // 1. Submit Modal Wizard: กำหนดราคาไอเทม (Step 1 -> 2)
  if (customId.startsWith("item_wiz_price_modal:")) {
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const pointsRaw = interaction.fields.getTextInputValue("item_points")?.trim() || "";
    const points = /^\d+$/.test(pointsRaw) ? parseInt(pointsRaw, 10) : NaN;

    if (isNaN(points) || points <= 0 || points > 10_000_000) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("ข้อมูลไม่ถูกต้อง", "กรุณาระบุราคาไอเทมเป็นตัวเลขจำนวนเต็มระหว่าง 1 ถึง 10,000,000 ครับ")
        )
      );
    }

    session.points = points;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step2Payload = buildItemCreateWizardPayload(2, session, storeConfig?.currency_emoji, session.isPremium);

    return await interaction.update(withoutEphemeral(step2Payload));
  }

  // 2. Submit Modal Wizard: กำหนดการจำกัดการแลก (Step 3 -> 4)
  if (customId.startsWith("item_wiz_stock_modal:")) {
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const stockRaw = interaction.fields.getTextInputValue("item_stock")?.trim() || "";
    const stockNum = /^\d+$/.test(stockRaw) ? parseInt(stockRaw, 10) : NaN;

    if (isNaN(stockNum) || stockNum <= 0) {
      session.stock = -1; // ไม่จำกัดคน
    } else {
      session.stock = Math.min(1_000_000, stockNum);
    }

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step4Payload = buildItemCreateWizardPayload(4, session, storeConfig?.currency_emoji, session.isPremium);

    return await interaction.update(withoutEphemeral(step4Payload));
  }

  // 2.5 Submit Modal Wizard: กำหนดจำนวนชนะมินิเกมขั้นต่ำ (Step 5 -> 6, Premium Only)
  if (customId.startsWith("item_wiz_wins_modal:")) {
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const winsRaw = interaction.fields.getTextInputValue("item_wins")?.trim() || "";
    const winsNum = /^\d+$/.test(winsRaw) ? parseInt(winsRaw, 10) : NaN;
    session.winsRequired = isNaN(winsNum) || winsNum <= 0 ? 0 : Math.min(1_000_000, winsNum);

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step6Payload = buildItemCreateWizardPayload(6, session, storeConfig?.currency_emoji, true);

    return await interaction.update(withoutEphemeral(step6Payload));
  }

  // 3. Submit Modal แก้ไขไอเทม (ฟอร์มเดี่ยวเดิม)
  if (customId.startsWith("item_edit_modal:")) {
    const itemId = customId.split(":")[1];

    const name = (interaction.fields.getTextInputValue("item_name") || "").trim();
    const pointsRaw = (interaction.fields.getTextInputValue("item_points") || "").trim();
    const description = (interaction.fields.getTextInputValue("item_desc") || "").trim().slice(0, 200);
    const emoji = (interaction.fields.getTextInputValue("item_emoji") || "🎁").trim() || "🎁";
    const stockRaw = (interaction.fields.getTextInputValue("item_stock") || "-1").trim();

    if (!name || name.length > 100) {
      return await interaction.reply(
        withEphemeralV2(buildErrorPayload("ชื่อไอเทมไม่ถูกต้อง", "กรุณาระบุชื่อไอเทมความยาว 1 ถึง 100 ตัวอักษรครับ"))
      );
    }

    const isCustomItemEmoji = /^<a?:[a-zA-Z0-9_]+:\d+>$/.test(emoji);
    const isUnicodeItemEmoji =
      /^\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|[\u{1F3FB}-\u{1F3FF}])?)*$/u.test(emoji);
    if (!isCustomItemEmoji && !isUnicodeItemEmoji) {
      return await interaction.reply(
        withEphemeralV2(buildErrorPayload("รูปแบบอิโมจิไม่ถูกต้อง", "กรุณาใส่อิโมจิเดี่ยว 1 ตัว (เช่น 🎁, 👑) หรือ Custom Emoji แบบเต็มครับ"))
      );
    }

    const pointsCost = /^\d+$/.test(pointsRaw) ? parseInt(pointsRaw, 10) : NaN;
    if (isNaN(pointsCost) || pointsCost <= 0 || pointsCost > 10000000) {
      return await interaction.reply(
        withEphemeralV2(buildErrorPayload("ข้อมูลไม่ถูกต้อง", "จำนวนแต้มที่ต้องใช้ต้องเป็นตัวเลขระหว่าง 1 ถึง 10,000,000 ครับ"))
      );
    }

    let stock = /^-?\d+$/.test(stockRaw) ? parseInt(stockRaw, 10) : -1;
    if (isNaN(stock) || stock < -1) stock = -1;
    else if (stock > 1_000_000) stock = 1_000_000;

    const result = await updateGuildItem(supabase, interaction.guildId, itemId, {
      name,
      points_cost: pointsCost,
      description,
      emoji,
      stock,
    });

    if (!result.success) {
      return await interaction.reply(
        withEphemeralV2(buildErrorPayload("แก้ไขไอเทมไม่สำเร็จ", result.error || "เกิดข้อผิดพลาดในการบันทึก"))
      );
    }

    syncMarketMessages(interaction.guild, supabase).catch(() => {});

    return await interaction.reply(
      withEphemeralV2(
        buildSuccessPayload(
          "แก้ไขไอเทมเรียบร้อยแล้ว!",
          `อัปเดตข้อมูลไอเทม **${result.item.emoji} ${result.item.name}** สำเร็จ\n> 💰 **ราคาใหม่:** **${result.item.points_cost.toLocaleString()}** แต้ม\n> 📦 **สต็อกใหม่:** ${result.item.stock === -1 ? "ไม่จำกัด" : `${result.item.stock.toLocaleString()} ชิ้น`}`
        )
      )
    );
  }

  // 4. Submit Modal Edit Field: ชื่อไอเทม
  if (customId.startsWith("item_edit_name_modal:")) {
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const name = interaction.fields.getTextInputValue("item_name")?.trim().slice(0, 100);
    if (name) session.name = name;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const updatedPayload = buildItemEditDashboardPayload(session, session.itemNumber, storeConfig?.currency_emoji);
    return await interaction.update(withoutEphemeral(updatedPayload));
  }

  // 5. Submit Modal Edit Field: ราคาไอเทม
  if (customId.startsWith("item_edit_points_modal:")) {
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const pointsRaw = interaction.fields.getTextInputValue("item_points")?.trim() || "";
    const pointsCost = /^\d+$/.test(pointsRaw) ? parseInt(pointsRaw, 10) : NaN;
    if (isNaN(pointsCost) || pointsCost <= 0 || pointsCost > 10_000_000) {
      return await interaction.reply(
        withEphemeralV2(buildErrorPayload("ข้อมูลไม่ถูกต้อง", "กรุณาระบุราคาไอเทมเป็นตัวเลขจำนวนเต็มระหว่าง 1 ถึง 10,000,000 ครับ"))
      );
    }
    session.points = pointsCost;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const updatedPayload = buildItemEditDashboardPayload(session, session.itemNumber, storeConfig?.currency_emoji);
    return await interaction.update(withoutEphemeral(updatedPayload));
  }

  // 6. Submit Modal Edit Field: จำกัดการแลก
  if (customId.startsWith("item_edit_stock_modal:")) {
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const stockRaw = interaction.fields.getTextInputValue("item_stock")?.trim() || "";
    const stockNum = /^\d+$/.test(stockRaw) ? parseInt(stockRaw, 10) : NaN;
    if (isNaN(stockNum) || stockNum <= 0) {
      session.stock = -1;
    } else {
      session.stock = Math.min(1_000_000, stockNum);
    }
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const updatedPayload = buildItemEditDashboardPayload(session, session.itemNumber, storeConfig?.currency_emoji);
    return await interaction.update(withoutEphemeral(updatedPayload));
  }
}

/**
 * จัดการ Interactions (Select Menu, Buttons สำหรับการแลกและแอดมิน)
 */
async function handleItemInteraction(interaction, supabase, client) {
  if (!interaction.guild) {
    return await interaction.reply({
      content: "❌ ระบบนี้สามารถใช้งานได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  const customId = interaction.customId;

  // ── WIZARD /item create INTERACTIONS ───────────────────────────────────────
  // W0. กดปุ่ม 'กำหนดราคา & สต็อก' (Modal รวม 2 ช่อง)
  if (interaction.isButton() && customId.startsWith("item_wiz_price_stock:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`item_wiz_price_stock_modal:${sessionId}`)
      .setTitle("กำหนดราคาและจำนวนจำกัด");

    const pointsInput = new TextInputBuilder()
      .setCustomId("item_points")
      .setLabel("ราคาไอเทม (จำนวนแต้มที่ต้องใช้)")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("กรอกตัวเลข 1 ขึ้นไป เช่น 150")
      .setValue(session.points ? String(session.points) : "")
      .setRequired(true)
      .setMaxLength(10);

    const stockInput = new TextInputBuilder()
      .setCustomId("item_stock")
      .setLabel("จำกัดการแลก (0 หรือเว้นว่าง = ไม่จำกัด)")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("เช่น 10 หรือ 0 (ไม่จำกัด)")
      .setValue(session.stock && session.stock > 0 ? String(session.stock) : "0")
      .setRequired(false)
      .setMaxLength(8);

    modal.addComponents(
      new ActionRowBuilder().addComponents(pointsInput),
      new ActionRowBuilder().addComponents(stockInput)
    );
    return await interaction.showModal(modal);
  }

  // W1. กดปุ่ม 'ราคาไอเทม' (Step 1 -> Modal)
  if (interaction.isButton() && customId.startsWith("item_wiz_price:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`item_wiz_price_modal:${sessionId}`)
      .setTitle("กำหนดราคาไอเทม");

    const pointsInput = new TextInputBuilder()
      .setCustomId("item_points")
      .setLabel("ราคาไอเทม (จำนวนแต้มที่ต้องใช้)")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("กรอกจำนวนแต้ม 1 ขึ้นไป เช่น 150")
      .setValue(session.points ? String(session.points) : "")
      .setRequired(true)
      .setMaxLength(10);

    modal.addComponents(new ActionRowBuilder().addComponents(pointsInput));
    return await interaction.showModal(modal);
  }

  // W2. กดปุ่ม 'ยศที่จะได้รับ' (Step 2 -> Ephemeral RoleSelectMenu เพียวๆ)
  if (interaction.isButton() && customId.startsWith("item_wiz_role:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const me = await getBotMember(interaction.guild);
    if (!me || !me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("บอทไม่มีสิทธิ์", "บอทไม่มีสิทธิ์ `Manage Roles` ในเซิร์ฟเวอร์นี้ครับ กรุณาให้สิทธิ์บอทก่อน")
        )
      );
    }

    const roleSelectPayload = buildItemRoleSelectPayload(sessionId);
    return await interaction.reply(roleSelectPayload);
  }

  // W3. เลือกยศจาก RoleSelectMenu (Step 2 -> 3)
  if (interaction.isRoleSelectMenu() && customId.startsWith("item_wiz_select_role:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const roleId = interaction.values[0];
    const role =
      interaction.guild.roles.cache.get(roleId) ||
      (await interaction.guild.roles.fetch(roleId).catch(() => null));
    const me = await getBotMember(interaction.guild);
    const roleErr = validateRewardRole(interaction.guild, me, role);

    if (roleErr) {
      return await interaction.reply(withEphemeralV2(buildErrorPayload("ไม่สามารถเลือกยศนี้ได้", roleErr)));
    }

    session.roleId = roleId;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step3Payload = buildItemCreateWizardPayload(3, session, storeConfig?.currency_emoji, session.isPremium);

    // ปิดเมนูเลือกยศ ephemeral (non-V2 message)
    await interaction.update({
      content: `> ✅ เลือกยศ <@&${roleId}> เรียบร้อยแล้วครับ`,
      components: [],
    });

    // อัปเดตการ์ด Wizard หลักไปยัง Step 3
    if (session.mainInteraction) {
      await session.mainInteraction.editReply(withoutEphemeral(step3Payload)).catch((err) => {
        console.warn("[itemCommands] editReply step 3 warning:", err.message);
      });
    }
    return;
  }

  // W4. กดปุ่ม 'จำกัดการแลก' (Step 3 -> Modal)
  if (interaction.isButton() && customId.startsWith("item_wiz_stock:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`item_wiz_stock_modal:${sessionId}`)
      .setTitle("กำหนดการจำกัดการแลก");

    const stockInput = new TextInputBuilder()
      .setCustomId("item_stock")
      .setLabel("จำกัดการแลก (0 = ไม่จำกัดคน)")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("กรอก 0 เพื่อไม่จำกัดคน หรือใส่ตัวเลขจำนวนคน")
      .setValue(
        session.stock !== null && session.stock !== undefined
          ? session.stock === -1
            ? "0"
            : String(session.stock)
          : "0"
      )
      .setRequired(true)
      .setMaxLength(8);

    modal.addComponents(new ActionRowBuilder().addComponents(stockInput));
    return await interaction.showModal(modal);
  }

  // W4.5 กดปุ่ม 'ถัดไป: เงื่อนไขชนะ (พรีเมียม)' (Step 4 -> Step 5, Premium Only)
  if (interaction.isButton() && customId.startsWith("item_wiz_to_step5:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step5Payload = buildItemCreateWizardPayload(5, session, storeConfig?.currency_emoji, true);
    return await interaction.update(withoutEphemeral(step5Payload));
  }

  // W5. กดปุ่ม 'กำหนดจำนวนชนะ' (Step 5 -> Modal, Premium Only)
  if (interaction.isButton() && customId.startsWith("item_wiz_wins_btn:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`item_wiz_wins_modal:${sessionId}`)
      .setTitle("กำหนดจำนวนชนะมินิเกมขั้นต่ำ");

    const winsInput = new TextInputBuilder()
      .setCustomId("item_wins")
      .setLabel("จำนวนครั้งที่ชนะขั้นต่ำ (0 = ไม่จำกัด)")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("เช่น 10, 20, 50 (กรอก 0 เพื่อไม่จำกัด)")
      .setValue(String(session.winsRequired || 0))
      .setRequired(true)
      .setMaxLength(6);

    modal.addComponents(new ActionRowBuilder().addComponents(winsInput));
    return await interaction.showModal(modal);
  }

  // W5.5 กดปุ่ม 'ข้าม (ไม่จำกัด)' ของเงื่อนไขชนะ (Step 5 -> Step 6, Premium Only)
  if (interaction.isButton() && customId.startsWith("item_wiz_skip_wins:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    session.winsRequired = 0;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step6Payload = buildItemCreateWizardPayload(6, session, storeConfig?.currency_emoji, true);
    return await interaction.update(withoutEphemeral(step6Payload));
  }

  // W6. กดปุ่ม 'เลือกยศที่ต้องมี' (Step 6 -> Ephemeral RoleSelectMenu, Premium Only)
  if (interaction.isButton() && customId.startsWith("item_wiz_req_role_btn:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const selectPayload = buildItemRoleSelectPayload(sessionId, `item_wiz_select_req_role:${sessionId}`);
    return await interaction.reply(selectPayload);
  }

  // W6.1 เลือกยศที่ต้องมีจาก RoleSelectMenu (Step 6 -> Step 7 Final, Premium Only)
  if (interaction.isRoleSelectMenu() && customId.startsWith("item_wiz_select_req_role:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const selectedRoleId = interaction.values[0];
    if (selectedRoleId === interaction.guild.id) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("ไม่สามารถเลือก @everyone ได้", "กรุณาเลือกบทบาทยศเฉพาะ หรือกดปุ่ม `ข้าม (ไม่จำกัด)` ครับ")
        )
      );
    }

    session.requiredRoleId = selectedRoleId;

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step7Payload = buildItemCreateWizardPayload(7, session, storeConfig?.currency_emoji, true);

    await interaction.update({
      content: `> ✅ เลือกยศที่ต้องมีก่อนแลก <@&${selectedRoleId}> เรียบร้อยแล้วครับ`,
      components: [],
    });

    if (session.mainInteraction) {
      await session.mainInteraction.editReply(withoutEphemeral(step7Payload)).catch(() => {});
    }
    return;
  }

  // W6.5 กดปุ่ม 'ข้าม (ไม่จำกัด)' ของยศที่ต้องมี (Step 6 -> Step 7 Final, Premium Only)
  if (interaction.isButton() && customId.startsWith("item_wiz_skip_req_role:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    session.requiredRoleId = null;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const step7Payload = buildItemCreateWizardPayload(7, session, storeConfig?.currency_emoji, true);
    return await interaction.update(withoutEphemeral(step7Payload));
  }

  // W7. กดปุ่มสีเขียว 'ยืนยัน' (Final -> บันทึก DB & สำเร็จ)
  if (interaction.isButton() && customId.startsWith("item_wiz_confirm:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemWizardSessions.get(sessionId);

    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "ขั้นตอนการตั้งค่าหมดอายุแล้ว กรุณาเริ่มใช้คำสั่ง /ไอเทม เพิ่ม ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่สร้างรายการนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!session.name || !session.points || !session.roleId) {
      return await interaction.reply(
        withEphemeralV2(buildErrorPayload("ข้อมูลไม่ครบถ้วน", "กรุณากำหนดราคาและเลือกยศก่อนกดยืนยันครับ"))
      );
    }
    if (session.stock === null || session.stock === undefined) {
      session.stock = -1;
    }

    // ตรวจสอบโควตาจาก Unified Entitlements อีกครั้งก่อนบันทึกจริง
    const planInfo = await getTenantPlan(interaction.guildId, supabase);
    const maxQuota = Number(planInfo.maxStoreItems) || (planInfo.isPremium ? 30 : 10);
    const existingItems = await getGuildItems(supabase, interaction.guildId, false);

    if (existingItems.length >= maxQuota) {
      itemWizardSessions.delete(sessionId);
      if (!planInfo.isPremium) {
        trackPremiumView("store_confirm_quota_limit", interaction.guild, interaction.user?.id);
        return await interaction.reply(buildPremiumUpsellV2());
      }
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload(
            "โควตาไอเทมเต็มแล้ว",
            `เซิร์ฟเวอร์ของคุณมีไอเทมครบตามโควตาสูงสุดแล้ว (${existingItems.length}/${maxQuota} ชิ้น)`
          )
        )
      );
    }

    const result = await createGuildItem(supabase, interaction.guildId, {
      name: session.name,
      description: "",
      points_cost: session.points,
      role_id: session.roleId,
      emoji: "🎁",
      stock: session.stock,
      wins_required: session.winsRequired || 0,
      required_role_id: session.requiredRoleId || null,
      is_active: true,
    });

    if (!result.success) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("สร้างไอเทมไม่สำเร็จ", result.error || "เกิดข้อผิดพลาดในการบันทึก")
        )
      );
    }

    const allItems = await getGuildItems(supabase, interaction.guildId, false);
    const itemNumber = allItems.length || 1;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const successPayload = buildItemCreateSuccessPayload(
      session,
      itemNumber,
      storeConfig?.currency_emoji
    );

    itemWizardSessions.delete(sessionId);
    await interaction.update(withoutEphemeral(successPayload));
    syncMarketMessages(interaction.guild, supabase).catch(() => {});
    return;
  }

  // 0. ปุ่มเช็กแต้มของฉันบนการ์ดหน้าร้านค้า
  if (interaction.isButton() && customId === "item_store_check_points") {
    await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

    if (typeof flushTenantPoints === "function" && supabase) {
      await flushTenantPoints(supabase, interaction.guildId, interaction.user.id, 0, 0).catch(() => {});
    }

    const [scoreData, storeConfig] = await Promise.all([
      getUserTenantRank(supabase, interaction.guildId, interaction.user.id),
      getTenantStoreConfig(supabase, interaction.guildId),
    ]);

    const payload = buildUserPointsPayload(
      interaction.user,
      scoreData,
      storeConfig?.currency_emoji || "<:strawberryv2:1548976664090779650>"
    );
    return await interaction.editReply(withoutEphemeral(payload));
  }

  // 1. ผู้ใช้เลือกยศจาก Dropdown หน้าร้านค้า (/เปิด ร้านค้า)
  if (
    interaction.isStringSelectMenu() &&
    (customId === "item_store_select_redeem" || customId === "p_370842049311674369")
  ) {
    if (!interaction.member) {
      return await interaction.reply({
        content: "❌ ไม่พบข้อมูลสมาชิกในเซิร์ฟเวอร์ครับ กรุณาลองใหม่อีกครั้ง",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2 | MessageFlags.Ephemeral });

    // รีเซ็ตตัวเลือก SelectMenu บนข้อความหน้าร้านในเบื้องหลัง เพื่อไม่ให้ค้างอยู่ที่ตัวเลือกเดิม
    if (interaction.message && typeof interaction.message.edit === "function" && Array.isArray(interaction.message.components)) {
      const resetComponents = interaction.message.components.map((c) =>
        typeof c.toJSON === "function" ? c.toJSON() : c
      );
      interaction.message.edit({ flags: FLAG_V2, components: resetComponents }).catch(() => {});
    }

    const itemId = interaction.values[0];
    const item = await getGuildItemById(supabase, interaction.guildId, itemId, true);

    if (!item || !item.is_active) {
      return await interaction.editReply(
        withoutEphemeral(
          buildErrorPayload(
            "ไม่สามารถแลกได้",
            "ขออภัยครับ ไอเทมดังกล่าวได้ถูกลบหรือปิดการจำหน่ายไปแล้ว กรุณาติดต่อทีมงานให้ใช้คำสั่ง `/รีเฟรช ร้านค้า` เพื่ออัปเดตหน้าร้านค้าครับ"
          )
        )
      );
    }

    // ห้ามให้ผู้ที่มีบทบาทอยู่แล้วแลก
    if (item.role_id && interaction.member.roles?.cache?.has(item.role_id)) {
      return await interaction.editReply(
        withoutEphemeral(
          buildErrorPayload("มีบทบาทนี้อยู่แล้ว", `คุณมีบทบาท <@&${item.role_id}> อยู่แล้ว ไม่สามารถแลกซ้ำได้ครับ`)
        )
      );
    }

    const eligibility = await checkItemRedemptionEligibility(
      supabase,
      interaction.guild,
      interaction.member,
      item
    );

    if (!eligibility.eligible) {
      return await interaction.editReply(
        withoutEphemeral(buildErrorPayload("ยังไม่ผ่านเงื่อนไขการแลก", eligibility.reason))
      );
    }

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);

    // หาก message หน้าร้านนี้ยังไม่ถูกบันทึกไว้ใน market_message_ids (เช่น เปิดร้านก่อนรัน migration) ให้บันทึกอัตโนมัติ
    if (
      interaction.message?.id &&
      interaction.channelId &&
      (storeConfig?.market_channel_id !== interaction.channelId ||
        !Array.isArray(storeConfig?.market_message_ids) ||
        !storeConfig.market_message_ids.includes(interaction.message.id))
    ) {
      await saveTenantStoreConfig(supabase, interaction.guildId, {
        market_channel_id: interaction.channelId,
        market_message_ids: [interaction.message.id],
      }).catch(() => {});
    }

    const confirmPayload = buildItemRedeemConfirmPayload(
      interaction.guild,
      interaction.member,
      item,
      eligibility.currentPoints,
      storeConfig?.currency_emoji,
      eligibility
    );

    return await interaction.editReply(withoutEphemeral(confirmPayload));
  }

  // 2. ปุ่มกดยืนยันการแลกยศ
  if (interaction.isButton() && customId.startsWith("item_redeem_confirm:")) {
    if (!interaction.member) {
      return await interaction.reply({
        content: "❌ ไม่พบข้อมูลสมาชิกในเซิร์ฟเวอร์ครับ กรุณาลองใหม่อีกครั้ง",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferUpdate();

    const itemId = customId.split(":")[1];
    const item = await getGuildItemById(supabase, interaction.guildId, itemId, true);

    if (!item || !item.is_active) {
      return await interaction.editReply({
        flags: FLAG_V2,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content:
                  "## <:warning_1:1562067612135981217>︰`คุมะไม่พบรายการไอเทมนี้แล้ว อาจถูกลบหรือปิดการจำหน่ายไปแล้ว ยังไงลองติดต่อทีมงานดูนะครับ`",
              },
            ],
          },
        ],
      });
    }

    // ห้ามให้ผู้ที่มีบทบาทอยู่แล้วแลก (ตรวจสอบซ้ำป้องกันแย่งกันกด)
    if (item.role_id && interaction.member.roles?.cache?.has(item.role_id)) {
      return await interaction.editReply({
        flags: FLAG_V2,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content:
                  "## ❌︲__` ไม่สามารถแลกได้ 𓂃 `__\n" +
                  `> คุณมีบทบาท <@&${item.role_id}> อยู่แล้ว ไม่สามารถแลกซ้ำได้ครับ`,
              },
            ],
          },
        ],
      });
    }

    const redemptionResult = await executeRoleRedemption(
      client,
      supabase,
      interaction.guild,
      interaction.member,
      item
    );

    if (!redemptionResult.success) {
      return await interaction.editReply({
        flags: FLAG_V2,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content:
                  "## <:warning_1:1562067612135981217>︰`แลกรับยศไม่สำเร็จครับ`\n" +
                  `- *${redemptionResult.error}*`,
              },
            ],
          },
        ],
      });
    }

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const successPayload = buildRedeemSuccessPayload(
      interaction.member,
      item,
      redemptionResult.newPoints,
      storeConfig?.currency_emoji,
      redemptionResult.finalCost
    );

    await interaction.editReply(withoutEphemeral(successPayload));
    trackStoreRedeem(interaction.guild, interaction.user?.id, item?.name);

    // Realtime Auto-Update สต็อกคงเหลือบนการ์ดหน้าร้านทันที!
    await syncMarketMessages(interaction.guild, supabase);
    return;
  }

  // 3. ปุ่มยกเลิกการแลก
  if (interaction.isButton() && customId === "item_redeem_cancel") {
    return await interaction.update({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content: "## <:50121checkmark:1358584609087946867>︰`คุมะทำการยกเลิกการแลกของรางวัลเรียบร้อยแล้วครับ`",
            },
          ],
        },
      ],
    });
  }

  // 4. ปุ่มเปิด/ปิดการแลกชั่วคราว จาก /item info
  if (interaction.isButton() && customId.startsWith("item_info_toggle_active:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถเปลี่ยนสถานะไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const itemId = customId.split(":")[1];
    const item = await getGuildItemById(supabase, interaction.guildId, itemId);
    if (!item) {
      return await interaction.reply({
        content: "❌ ไม่พบข้อมูลไอเทมนี้ในระบบ (อาจถูกลบไปแล้ว)",
        flags: MessageFlags.Ephemeral,
      });
    }

    const newActiveStatus = !item.is_active;
    const updateRes = await updateGuildItem(supabase, interaction.guildId, itemId, {
      is_active: newActiveStatus,
    });

    if (!updateRes.success) {
      return await interaction.reply({
        content: `❌ เกิดข้อผิดพลาดในการเปลี่ยนสถานะ: ${updateRes.error}`,
        flags: MessageFlags.Ephemeral,
      });
    }

    let redemptionCount = 0;
    if (supabase) {
      try {
        const { count, error } = await supabase
          .from("tenant_store_redemptions")
          .select("id", { count: "exact", head: true })
          .eq("guild_id", interaction.guildId)
          .eq("item_id", item.id);
        if (!error && typeof count === "number") redemptionCount = count;
      } catch (err) {}
    }

    const allItems = await getGuildItems(supabase, interaction.guildId, false);
    const itemIndex = allItems.findIndex((i) => String(i.id) === String(item.id));
    const itemNumber = itemIndex >= 0 ? itemIndex + 1 : 1;

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const updatedPayload = buildItemInfoPayload(
      updateRes.item,
      itemNumber,
      redemptionCount,
      storeConfig?.currency_emoji
    );

    await interaction.update(withoutEphemeral(updatedPayload));
    syncMarketMessages(interaction.guild, supabase).catch(() => {});
    return;
  }

  // 5. ปุ่มแก้ไขข้อมูล จาก /item info
  if (interaction.isButton() && customId.startsWith("item_info_quick_edit:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const itemId = customId.split(":")[1];
    const item = await getGuildItemById(supabase, interaction.guildId, itemId);
    if (!item) {
      return await interaction.reply({
        content: "❌ ไม่พบข้อมูลไอเทมที่ต้องการแก้ไข (อาจถูกลบไปแล้ว)",
        flags: MessageFlags.Ephemeral,
      });
    }

    const allItems = await getGuildItems(supabase, interaction.guildId, false);
    const itemIndex = allItems.findIndex((i) => String(i.id) === String(item.id));
    const itemNumber = itemIndex >= 0 ? itemIndex + 1 : 1;

    const sessionId = generateWizardSessionId();
    const session = {
      id: sessionId,
      itemId: item.id,
      guildId: interaction.guildId,
      userId: interaction.user.id,
      name: item.name,
      points: item.points_cost,
      roleId: item.role_id,
      stock: item.stock,
      itemNumber,
      mainInteraction: interaction,
      createdAt: Date.now(),
    };
    itemEditSessions.set(sessionId, session);

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const payload = buildItemEditDashboardPayload(session, itemNumber, storeConfig?.currency_emoji);
    return await interaction.update(withoutEphemeral(payload));
  }

  // 6. ปุ่มลบไอเทม จาก /item info
  if (interaction.isButton() && customId.startsWith("item_info_quick_delete:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถลบไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const itemId = customId.split(":")[1];
    const item = await getGuildItemById(supabase, interaction.guildId, itemId);
    if (!item) {
      return await interaction.reply({
        content: "❌ ไม่พบข้อมูลไอเทมที่ต้องการลบครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const allItems = await getGuildItems(supabase, interaction.guildId, false);
    const itemIndex = allItems.findIndex((i) => String(i.id) === String(item.id));
    const itemNumber = itemIndex >= 0 ? itemIndex + 1 : 1;

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const payload = buildItemDeleteConfirmPayload(item, itemNumber, storeConfig?.currency_emoji);
    return await interaction.update(withoutEphemeral(payload));
  }

  // 7. ปุ่มแก้ไขฟิลด์: ชื่อไอเทม (/item edit)
  if (interaction.isButton() && customId.startsWith("item_edit_field_name:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`item_edit_name_modal:${sessionId}`)
      .setTitle("แก้ไขชื่อไอเทม");

    const nameInput = new TextInputBuilder()
      .setCustomId("item_name")
      .setLabel("ชื่อไอเทม")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("ระบุชื่อไอเทม (1 - 100 ตัวอักษร)")
      .setRequired(true)
      .setMaxLength(100);
    // Discord TextInputStyle.Short ไม่อนุญาต \r/\n หรือ control chars และห้ามตัดกลาง surrogate pair ของอีโมจิ
    const cleanedName = String(session.name || "")
      .replace(/[\r\n\t\x00-\x1F\x7F]+/g, " ")
      .replace(/\s{2,}/g, " ")
      .trim();
    const safeNameVal = Array.from(cleanedName).slice(0, 100).join("").trim();
    if (safeNameVal) {
      nameInput.setValue(safeNameVal);
    }

    modal.addComponents(new ActionRowBuilder().addComponents(nameInput));
    return await interaction.showModal(modal);
  }

  // 8. ปุ่มแก้ไขฟิลด์: ราคาไอเทม (/item edit)
  if (interaction.isButton() && customId.startsWith("item_edit_field_points:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`item_edit_points_modal:${sessionId}`)
      .setTitle("แก้ไขราคาไอเทม");

    const pointsInput = new TextInputBuilder()
      .setCustomId("item_points")
      .setLabel("ราคาไอเทม (จำนวนแต้มที่ต้องใช้)")
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("เช่น 100")
      .setRequired(true)
      .setMaxLength(10);
    const safePointsVal = session.points != null && session.points !== "" ? String(session.points).slice(0, 10) : "";
    if (safePointsVal) {
      pointsInput.setValue(safePointsVal);
    }

    modal.addComponents(new ActionRowBuilder().addComponents(pointsInput));
    return await interaction.showModal(modal);
  }

  // 9. ปุ่มแก้ไขฟิลด์: ยศที่จะได้รับ (/item edit)
  if (interaction.isButton() && customId.startsWith("item_edit_field_role:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const me = await getBotMember(interaction.guild);
    if (!me || !me.permissions.has(PermissionFlagsBits.ManageRoles)) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("บอทไม่มีสิทธิ์", "บอทไม่มีสิทธิ์ `Manage Roles` ในเซิร์ฟเวอร์นี้ครับ กรุณาให้สิทธิ์บอทก่อน")
        )
      );
    }

    const roleSelectPayload = buildItemRoleSelectPayload(sessionId, `item_edit_select_role:${sessionId}`);
    return await interaction.reply(roleSelectPayload);
  }

  // 10. เลือกยศจาก RoleSelectMenu ใน /item edit
  if (interaction.isRoleSelectMenu() && customId.startsWith("item_edit_select_role:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const roleId = interaction.values[0];
    const role =
      interaction.guild.roles.cache.get(roleId) ||
      (await interaction.guild.roles.fetch(roleId).catch(() => null));
    const me = await getBotMember(interaction.guild);
    const roleErr = validateRewardRole(interaction.guild, me, role);

    if (roleErr) {
      return await interaction.reply(withEphemeralV2(buildErrorPayload("ไม่สามารถเลือกยศนี้ได้", roleErr)));
    }

    session.roleId = roleId;
    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const updatedPayload = buildItemEditDashboardPayload(session, session.itemNumber, storeConfig?.currency_emoji);

    await interaction.update({
      content: `> ✅ เปลี่ยนยศเป็น <@&${roleId}> เรียบร้อยแล้วครับ`,
      components: [],
    });

    if (session.mainInteraction) {
      await session.mainInteraction.editReply(withoutEphemeral(updatedPayload)).catch((err) => {
        console.warn("[itemCommands] editReply role warning:", err.message);
      });
    }
    return;
  }

  // 11. ปุ่มแก้ไขฟิลด์: จำกัดการแลก (/item edit)
  if (interaction.isButton() && customId.startsWith("item_edit_field_stock:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const modal = new ModalBuilder()
      .setCustomId(`item_edit_stock_modal:${sessionId}`)
      .setTitle("แก้ไขการจำกัดการแลก");

    const stockInput = new TextInputBuilder()
      .setCustomId("item_stock")
      .setLabel("จำกัดการแลก (0 = ไม่จำกัดคน)")
      .setStyle(TextInputStyle.Short)
      .setValue(
        session.stock !== null && session.stock !== undefined
          ? session.stock === -1
            ? "0"
            : String(session.stock)
          : "0"
      )
      .setRequired(true)
      .setMaxLength(8);

    modal.addComponents(new ActionRowBuilder().addComponents(stockInput));
    return await interaction.showModal(modal);
  }

  // 12. ปุ่มบันทึกการแก้ไขไอเทม (/item edit)
  if (interaction.isButton() && customId.startsWith("item_edit_save:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (!session) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("เซสชันหมดอายุ", "เซสชันการแก้ไขหมดอายุแล้ว กรุณาใช้คำสั่ง /ไอเทม แก้ไข ใหม่ครับ")
        )
      );
    }
    if (interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const result = await updateGuildItem(supabase, interaction.guildId, session.itemId, {
      name: session.name,
      points_cost: session.points,
      role_id: session.roleId,
      stock: session.stock,
    });

    if (!result.success) {
      return await interaction.reply(
        withEphemeralV2(
          buildErrorPayload("แก้ไขไอเทมไม่สำเร็จ", result.error || "เกิดข้อผิดพลาดในการบันทึก")
        )
      );
    }

    const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
    const successPayload = buildItemEditSuccessPayload(session, session.itemNumber, storeConfig?.currency_emoji);

    itemEditSessions.delete(sessionId);
    await interaction.update(withoutEphemeral(successPayload));
    syncMarketMessages(interaction.guild, supabase).catch(() => {});
    return;
  }

  // 13. ปุ่มยกเลิกการแก้ไขไอเทม (/item edit)
  if (interaction.isButton() && customId.startsWith("item_edit_cancel:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถแก้ไขไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sessionId = customId.split(":")[1];
    const session = itemEditSessions.get(sessionId);
    if (session && interaction.user.id !== session.userId) {
      return await interaction.reply({
        content: "❌ เฉพาะแอดมินที่เปิดการแก้ไขนี้เท่านั้นที่สามารถดำเนินการได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    itemEditSessions.delete(sessionId);

    // หากเปิดมาจาก /item info หรือมี itemId ให้พากลับไปยังการ์ด item info เดิม
    if (session && session.itemId) {
      const item = await getGuildItemById(supabase, interaction.guildId, session.itemId);
      if (item) {
        const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
        let redemptionCount = 0;
        if (supabase) {
          try {
            const { count, error } = await supabase
              .from("tenant_store_redemptions")
              .select("id", { count: "exact", head: true })
              .eq("guild_id", interaction.guildId)
              .eq("item_id", item.id);
            if (!error && typeof count === "number") redemptionCount = count;
          } catch (err) {}
        }

        return await interaction.update(
          withoutEphemeral(
            buildItemInfoPayload(item, session.itemNumber || 1, redemptionCount, storeConfig?.currency_emoji)
          )
        );
      }
    }

    return await interaction.update({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content: "## <:50121checkmark:1358584609087946867>︰`คุมะทำการยกเลิกการแก้ไขไอเทมเรียบร้อยแล้วครับ`",
            },
          ],
        },
      ],
    });
  }

  // 14. ปุ่มยืนยันการลบไอเทม (/item delete)
  if (interaction.isButton() && customId.startsWith("item_delete_confirm:")) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถลบไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const itemId = customId.split(":")[1];
    const item = await getGuildItemById(supabase, interaction.guildId, itemId);
    const itemName = item ? item.name : "ไอเทม";
    const deleted = await deleteGuildItem(supabase, interaction.guildId, itemId);

    if (deleted) {
      syncMarketMessages(interaction.guild, supabase).catch(() => {});
      return await interaction.update(withoutEphemeral(buildItemDeleteSuccessPayload(itemName)));
    }
    return await interaction.update({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content: "## <:warning_1:1562067612135981217>︰`คุมะไม่สามารถลบไอเทมได้ กรุณาลองใหม่อีกครั้งครับ`",
            },
          ],
        },
      ],
    });
  }

  // 15. ปุ่มยกเลิกการลบไอเทม
  if (interaction.isButton() && (customId === "item_delete_cancel" || customId.startsWith("item_delete_cancel:"))) {
    if (!hasManageGuild(interaction)) {
      return await interaction.reply({
        content: "❌ คุณต้องมีสิทธิ์ `Manage Server` ขึ้นไปจึงจะสามารถจัดการไอเทมได้ครับ",
        flags: MessageFlags.Ephemeral,
      });
    }
    const itemId = customId.includes(":") ? customId.split(":")[1] : null;
    if (itemId) {
      const item = await getGuildItemById(supabase, interaction.guildId, itemId);
      if (item) {
        const storeConfig = await getTenantStoreConfig(supabase, interaction.guildId);
        let redemptionCount = 0;
        if (supabase) {
          try {
            const { count, error } = await supabase
              .from("tenant_store_redemptions")
              .select("id", { count: "exact", head: true })
              .eq("guild_id", interaction.guildId)
              .eq("item_id", item.id);
            if (!error && typeof count === "number") redemptionCount = count;
          } catch (err) {}
        }
        const allItems = await getGuildItems(supabase, interaction.guildId, false);
        const itemIndex = allItems.findIndex((i) => String(i.id) === String(item.id));
        const itemNumber = itemIndex >= 0 ? itemIndex + 1 : 1;
        return await interaction.update(
          withoutEphemeral(
            buildItemInfoPayload(item, itemNumber, redemptionCount, storeConfig?.currency_emoji)
          )
        );
      }
    }

    return await interaction.update({
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content: "## <:50121checkmark:1358584609087946867>︰`คุมะยกเลิกการลบไอเทมเรียบร้อยแล้วครับ`",
            },
          ],
        },
      ],
    });
  }
}

module.exports = {
  handleItemCommand,
  handleOpenMarketCommand,
  handleReloadMarketCommand,
  syncMarketMessages,
  handleItemAutocomplete,
  handleItemModalSubmit,
  handleItemInteraction,
};
