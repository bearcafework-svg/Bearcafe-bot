// src/features/coinGacha/index.js
// ตัวจัดการ Event Interaction สำหรับระบบหมีโยนเหรียญ (Coin Gacha)

const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require("discord.js");
const {
  DEFAULT_REWARDS_TEXT,
  DEFAULT_SPONSOR_IMAGES,
  buildMainMachinePayload,
  buildRollModeSelectPayload,
  buildRollingAnimationPayload,
  buildResultPayload,
  buildMultiResultPayload,
  buildCheckCoinPayload,
  buildHistoryPayload
} = require("./coinGachaPayloads");
const {
  executeCoinRoll,
  executeCoinRollMulti,
  getUserCoins,
  getUserRollHistory
} = require("./coinGachaService");
const { CUSTOM_IDS, EDIT_PANEL_ROLE_ID, FLAG_V2_EPHEMERAL } = require("./coinGachaConfig");
const { getRandomCoinGachaAd } = require("../../commands/coinGachaAdsManager");

async function runSingleRollFlow(interaction) {
  const result = await executeCoinRoll(interaction.user, interaction.member);
  if (!result.success) {
    return interaction.editReply({
      flags: FLAG_V2_EPHEMERAL,
      components: [
        {
          type: 17,
          components: [{ type: 10, content: `### ❌ ไม่สามารถสุ่มรางวัลได้ค่ะ\n- ${result.message}` }]
        }
      ]
    }).catch(() => {});
  }

  await interaction.editReply(buildRollingAnimationPayload(result.rollData.tier)).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 5000));

  const ad = await getRandomCoinGachaAd().catch(() => null);
  const payload = buildResultPayload({
    userId: interaction.user.id,
    rewardName: result.rollData.reward_name,
    rewardType: result.rollData.reward_type,
    expiryTimestamp: result.expiryTimestamp,
    fallbackNotice: result.fallbackNotice,
    remainingCoins: result.remainingCoins ?? 0,
    ad
  });
  return interaction.editReply(payload).catch(() => {});
}

async function runMultiRollFlow(interaction, count = 5) {
  const result = await executeCoinRollMulti(interaction.user, interaction.member, count);
  if (!result.success) {
    return interaction.editReply({
      flags: FLAG_V2_EPHEMERAL,
      components: [
        {
          type: 17,
          components: [{ type: 10, content: `### ❌ ไม่สามารถสุ่มรางวัลได้ค่ะ\n- ${result.message}` }]
        }
      ]
    }).catch(() => {});
  }

  await interaction.editReply(buildRollingAnimationPayload(result.highestTier)).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 5000));

  const ad = await getRandomCoinGachaAd().catch(() => null);
  const payload = buildMultiResultPayload({
    userId: interaction.user.id,
    rolls: result.rolls,
    summaryNotices: result.summaryNotices,
    remainingCoins: result.remainingCoins ?? 0,
    ad
  });
  return interaction.editReply(payload).catch(() => {});
}

/**
 * ติดตั้ง Event Listener ดักจับการกดปุ่มของตู้สุ่มเหรียญ
 * @param {import('discord.js').Client} client
 */
function setupCoinGacha(client) {
  client.on("interactionCreate", async (interaction) => {
    try {
      // ── 0. Modal Submit: แก้ไขข้อความรายการรางวัลบนบอร์ด ────────────────
      if (interaction.isModalSubmit() && interaction.customId.startsWith(`${CUSTOM_IDS.EDIT_PANEL_MODAL}_`)) {
        const hasRole = Boolean(interaction.member?.roles?.cache?.has(EDIT_PANEL_ROLE_ID));
        if (!hasRole) {
          return interaction.reply({
            flags: FLAG_V2_EPHEMERAL,
            components: [{ type: 17, components: [{ type: 10, content: "❌ คุณไม่มีสิทธิ์แก้ไขหน้าตู้สุ่มนี้ค่ะ" }] }]
          }).catch(() => {});
        }

        await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});

        const parts = interaction.customId.replace(`${CUSTOM_IDS.EDIT_PANEL_MODAL}_`, "").split("_");
        const targetChannelId = parts[0];
        const targetMessageId = parts[1];
        const newRewardsContent = interaction.fields.getTextInputValue("rewards_content") || DEFAULT_REWARDS_TEXT;
        const rawSponsorImages = interaction.fields.getTextInputValue("sponsor_images") || "";

        const parsedSponsorUrls = rawSponsorImages
          .split(/[,\r\n]+/)
          .map((line) => line.trim())
          .filter(Boolean);

        if (parsedSponsorUrls.length > 10) {
          return interaction.editReply({
            flags: FLAG_V2_EPHEMERAL,
            components: [{ type: 17, components: [{ type: 10, content: "❌ สามารถใส่ลิงก์ภาพผู้สนับสนุนได้สูงสุด **10 ภาพ** ค่ะ (ตามขีดจำกัดของ Discord Media Gallery)" }] }]
          }).catch(() => {});
        }

        const invalidUrl = parsedSponsorUrls.find((u) => {
          try {
            const parsed = new URL(u);
            return parsed.protocol !== "https:" && parsed.protocol !== "http:";
          } catch {
            return true;
          }
        });

        if (invalidUrl) {
          return interaction.editReply({
            flags: FLAG_V2_EPHEMERAL,
            components: [{ type: 17, components: [{ type: 10, content: `❌ พบลิงก์ภาพที่ไม่ถูกต้องค่ะ:\n\`${invalidUrl.slice(0, 150)}\`\n-# กรุณาใส่ลิงก์ที่ขึ้นต้นด้วย \`https://\` คั่นด้วย \`,\` หรือขึ้นบรรทัดใหม่นะคะ` }] }]
          }).catch(() => {});
        }

        const targetChannel = interaction.guild?.channels?.cache?.get(targetChannelId)
          || await client.channels.fetch(targetChannelId).catch(() => null);
        const targetMessage = targetChannel
          ? await targetChannel.messages.fetch(targetMessageId).catch(() => null)
          : null;

        if (!targetMessage) {
          return interaction.editReply({
            flags: FLAG_V2_EPHEMERAL,
            components: [{ type: 17, components: [{ type: 10, content: "❌ ไม่พบข้อความหน้าตู้สุ่มที่ต้องการแก้ไขแล้วค่ะ" }] }]
          }).catch(() => {});
        }

        await targetMessage.edit(buildMainMachinePayload(newRewardsContent, parsedSponsorUrls));

        return interaction.editReply({
          flags: FLAG_V2_EPHEMERAL,
          components: [{ type: 17, components: [{ type: 10, content: `✅ แก้ไขหน้าตู้สุ่มโยนเหรียญเรียบร้อยแล้วค่ะ! (ภาพผู้สนับสนุน: **${parsedSponsorUrls.length}** ภาพ)` }] }]
        }).catch(() => {});
      }

      if (!interaction.isButton()) return;

      const { customId } = interaction;

      // ── 1. ปุ่มแก้ไข (เฉพาะทีมงาน Role 1144676811838599188) ──────────────
      if (customId === CUSTOM_IDS.EDIT_PANEL || customId === "p_377466212386344961") {
        const hasRole = Boolean(interaction.member?.roles?.cache?.has(EDIT_PANEL_ROLE_ID));
        if (!hasRole) {
          return interaction.reply({
            flags: FLAG_V2_EPHEMERAL,
            components: [{ type: 17, components: [{ type: 10, content: "❌ ปุ่มนี้กดได้เฉพาะทีมงานที่มีบทบาทที่กำหนดเท่านั้นค่ะ" }] }]
          }).catch(() => {});
        }

        const firstContainer = interaction.message?.components?.[0];
        const innerComps = Array.isArray(firstContainer?.components) ? firstContainer.components : [];
        const textDisplays = innerComps.filter((c) => c.type === 10);
        const currentRewardsText = (textDisplays.length >= 2 ? textDisplays[1]?.content : textDisplays[0]?.content) || DEFAULT_REWARDS_TEXT;

        const secondContainer = interaction.message?.components?.[1];
        const secondInnerComps = Array.isArray(secondContainer?.components) ? secondContainer.components : [];
        const sponsorGallery = secondInnerComps.find((c) => c.type === 12);
        const currentSponsorUrls = Array.isArray(sponsorGallery?.items)
          ? sponsorGallery.items.map((item) => item?.media?.url).filter(Boolean)
          : (secondContainer ? [] : DEFAULT_SPONSOR_IMAGES);

        const modal = new ModalBuilder()
          .setCustomId(`${CUSTOM_IDS.EDIT_PANEL_MODAL}_${interaction.channelId}_${interaction.message.id}`)
          .setTitle("แก้ไขหน้าตู้สุ่มโยนเหรียญ");

        const contentInput = new TextInputBuilder()
          .setCustomId("rewards_content")
          .setLabel("ข้อความรายการของรางวัล (type: 10 content)")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(true)
          .setMaxLength(4000)
          .setValue(String(currentRewardsText).slice(0, 4000));

        const sponsorImagesInput = new TextInputBuilder()
          .setCustomId("sponsor_images")
          .setLabel("ลิงก์ภาพผู้สนับสนุน (คั่นด้วย , )")
          .setPlaceholder("เช่น https://img1.png, https://img2.gif (สูงสุด 10 ภาพ, เว้นว่างเพื่อซ่อน)")
          .setStyle(TextInputStyle.Paragraph)
          .setRequired(false)
          .setMaxLength(4000);
        if (currentSponsorUrls.length > 0) {
          sponsorImagesInput.setValue(currentSponsorUrls.join(", ").slice(0, 4000));
        }

        modal.addComponents(
          new ActionRowBuilder().addComponents(contentInput),
          new ActionRowBuilder().addComponents(sponsorImagesInput)
        );
        return interaction.showModal(modal).catch((err) => {
          console.error("[coinGacha] showModal error:", err.message);
        });
      }

      // ── 2. ปุ่มโยนเหรียญสุ่มรางวัลจากหน้าตู้หลัก ─────────────────────────
      if (customId === CUSTOM_IDS.ROLL) {
        await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});
        const coins = await getUserCoins(interaction.user.id);

        if (coins <= 0) {
          return interaction.editReply({
            flags: FLAG_V2_EPHEMERAL,
            components: [{
              type: 17,
              components: [{ type: 10, content: "### ❌ เหรียญกาชาของคุณไม่เพียงพอ\n- พิมพ์คุยหรือลงห้องเสียงเพื่อสะสมเหรียญสุ่มรางวัลได้เลยนะคะ" }]
            }]
          }).catch(() => {});
        }

        if (coins >= 5) {
          return interaction.editReply(buildRollModeSelectPayload(coins)).catch(() => {});
        }

        return runSingleRollFlow(interaction);
      }

      // ── 2.5 ปุ่มเลือกโหมดสุ่ม 1 ครั้ง / 5 ครั้ง และปุ่มโยนอีกครั้ง ─────────
      if (customId === CUSTOM_IDS.ROLL_1 || customId === CUSTOM_IDS.ROLL_AGAIN_1 || customId === CUSTOM_IDS.ROLL_AGAIN) {
        await interaction.deferUpdate().catch(() => {});
        return runSingleRollFlow(interaction);
      }

      if (customId === CUSTOM_IDS.ROLL_5 || customId === CUSTOM_IDS.ROLL_AGAIN_5) {
        await interaction.deferUpdate().catch(() => {});
        return runMultiRollFlow(interaction, 5);
      }

      // ── 2. ปุ่มเช็กเหรียญ ──────────────────────────────────────────────
      if (customId === CUSTOM_IDS.CHECK) {
        await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});

        const coins = await getUserCoins(interaction.user.id);
        const avatarUrl = interaction.user.displayAvatarURL
          ? interaction.user.displayAvatarURL({ extension: "png", size: 256 })
          : null;

        const payload = buildCheckCoinPayload(coins, avatarUrl);
        return interaction.editReply(payload).catch(() => {});
      }

      // ── 3. ปุ่มดูประวัติการสุ่ม (และปุ่มเลื่อนหน้า) ──────────────────────
      if (customId.startsWith(CUSTOM_IDS.HISTORY_PREFIX)) {
        await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});

        const pageStr = customId.replace(CUSTOM_IDS.HISTORY_PREFIX, "");
        const page = parseInt(pageStr, 10) || 1;

        const historyResult = await getUserRollHistory(interaction.user.id, page);
        const payload = buildHistoryPayload(historyResult, page, historyResult.totalPages);

        return interaction.editReply(payload).catch(() => {});
      }
    } catch (err) {
      console.error("[coinGacha] Interaction handler error:", err.message || err);
      try {
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply({
            content: `❌ เกิดข้อผิดพลาดในระบบตู้สุ่มโยนเหรียญ: \`${err.message}\``
          }).catch(() => {});
        } else {
          await interaction.reply({
            content: `❌ เกิดข้อผิดพลาดในระบบตู้สุ่มโยนเหรียญ: \`${err.message}\``,
            flags: FLAG_V2_EPHEMERAL
          }).catch(() => {});
        }
      } catch {}
    }
  });

  console.log("🪙 [coinGacha] ระบบตู้หมีโยนเหรียญ (Coin Gacha System) ติดตั้ง Event Listener เรียบร้อยแล้ว");
}

module.exports = {
  setupCoinGacha,
  buildMainMachinePayload
};
