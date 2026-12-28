// src/commands/coinGachaAdsManager.js
// คำสั่ง /จัดการโฆษณากาชา — จัดการภาพโฆษณาและปุ่มลิงก์โฆษณาใต้การ์ดผลรางวัลโยนเหรียญ (ทั้ง 1 และ 5 เหรียญ)
// เก็บข้อมูลใน Supabase (public.coin_gacha_ads) + แคชใน RAM

const {
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require("discord.js");
const { getSupabaseClient } = require("../services/supabaseClient");
const {
  registerCommand,
  registerButton,
  registerSelectMenu,
  registerModal,
} = require("../interactions/router");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const FLAG_V2_EPHEMERAL = FLAG_V2 | MessageFlags.Ephemeral;
const ALLOWED_USER_ID = "944920660759707658";
const MAX_ADS = 25;

const DEFAULT_AD_LABEL = "︲โฆษณา";
const DEFAULT_AD_EMOJI_RAW = "<a:391906fire:1569807842242728026>";

let cachedRows = null;

function invalidateCoinGachaAdsCache() {
  cachedRows = null;
}

function isAuthorizedUser(interaction) {
  return interaction?.user?.id === ALLOWED_USER_ID;
}

function isValidHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function parseEmojiInput(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return {
      emoji_raw: null,
      emoji_id: null,
      emoji_name: null,
      emoji_animated: false,
    };
  }
  const customMatch = trimmed.match(/^<(a)?:([a-zA-Z0-9_]+):(\d+)>$/);
  if (customMatch) {
    return {
      emoji_raw: trimmed,
      emoji_id: customMatch[3],
      emoji_name: customMatch[2],
      emoji_animated: Boolean(customMatch[1]),
    };
  }
  return {
    emoji_raw: trimmed,
    emoji_id: null,
    emoji_name: trimmed,
    emoji_animated: false,
  };
}

function formatEmojiDisplay(row) {
  if (row.emoji_id) {
    return row.emoji_animated
      ? `<a:${row.emoji_name || "e"}:${row.emoji_id}>`
      : `<:${row.emoji_name || "e"}:${row.emoji_id}>`;
  }
  return row.emoji_name || "🔥";
}

function toDiscordAdObject(row) {
  if (!row || !row.image_url) return null;
  let button = null;
  if (row.button_url && isValidHttpUrl(row.button_url)) {
    button = {
      type: 2,
      style: 5,
      url: String(row.button_url).trim(),
      label: String(row.button_label || DEFAULT_AD_LABEL).slice(0, 80),
    };
    if (row.emoji_id) {
      button.emoji = {
        id: String(row.emoji_id),
        name: String(row.emoji_name || "emoji"),
        animated: Boolean(row.emoji_animated),
      };
    } else if (row.emoji_name) {
      button.emoji = { name: String(row.emoji_name) };
    }
  }
  return {
    id: row.id,
    imageUrl: String(row.image_url).trim(),
    button,
  };
}

async function getCoinGachaAdRows(supabaseOverride = null, forceRefresh = false) {
  if (!forceRefresh && Array.isArray(cachedRows)) {
    return cachedRows;
  }

  const sb = supabaseOverride || getSupabaseClient();
  if (!sb) return Array.isArray(cachedRows) ? cachedRows : [];

  try {
    const { data, error } = await sb
      .from("coin_gacha_ads")
      .select("id, image_url, button_url, button_label, emoji_raw, emoji_id, emoji_name, emoji_animated")
      .order("id", { ascending: true });

    if (error) {
      console.error("[coinGachaAds] Failed to fetch coin_gacha_ads:", error.message);
      return Array.isArray(cachedRows) ? cachedRows : [];
    }

    cachedRows = Array.isArray(data) ? data : [];
    return cachedRows;
  } catch (err) {
    console.error("[coinGachaAds] Exception fetching coin_gacha_ads:", err.message);
    return Array.isArray(cachedRows) ? cachedRows : [];
  }
}

/**
 * สุ่มโฆษณา 1 รายการสำหรับแสดงในหน้าผลรางวัลโยนเหรียญ (คืน null หากไม่มีโฆษณา)
 */
async function getRandomCoinGachaAd(supabaseOverride = null) {
  const rows = await getCoinGachaAdRows(supabaseOverride, false);
  if (!rows || rows.length === 0) return null;
  const picked = rows[Math.floor(Math.random() * rows.length)];
  return toDiscordAdObject(picked);
}

function buildDashboardPayload(rows, notice = null) {
  const listText =
    rows.length === 0
      ? "> *ยังไม่มีโฆษณาในระบบค่ะ (หน้าผลรางวัลกาชาจะซ่อนภาพและปุ่มโฆษณาอัตโนมัติ)*"
      : rows
          .map((r, i) => {
            const btnInfo = r.button_url
              ? `${formatEmojiDisplay(r)} **${r.button_label || DEFAULT_AD_LABEL}** → <${r.button_url}>`
              : "*(ไม่มีปุ่มลิงก์ — แสดงเฉพาะภาพ)*";
            return `${i + 1}. ${btnInfo}\n   └ ภาพ: <${r.image_url}>`;
          })
          .join("\n");

  const noticeBlock = notice ? `\n\n> ${notice}` : "";

  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `## 📢︲__\` จัดการโฆษณาหน้าผลรางวัลกาชา (${rows.length}/${MAX_ADS}) \`__\n` +
              `-# ระบบจะสุ่มแสดง **1 โฆษณา** ทุกครั้งที่สมาชิกโยนเหรียญ (ทั้ง 1 และ 5 เหรียญ) หากมี 0 รายการจะซ่อนอัตโนมัติ\n\n` +
              `${listText}${noticeBlock}`,
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 3,
                custom_id: "cga_btn_add",
                label: "➕ เพิ่มโฆษณา",
                disabled: rows.length >= MAX_ADS,
              },
              {
                type: 2,
                style: 1,
                custom_id: "cga_btn_edit_pick",
                label: "✏️ แก้ไขโฆษณา",
                disabled: rows.length === 0,
              },
              {
                type: 2,
                style: 4,
                custom_id: "cga_btn_delete_pick",
                label: "🗑️ ลบโฆษณา",
                disabled: rows.length === 0,
              },
              {
                type: 2,
                style: 2,
                custom_id: "cga_btn_refresh",
                label: "🔄 รีเฟรช",
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildPickerPayload(rows, mode) {
  const isEdit = mode === "edit";
  const options = rows.slice(0, 25).map((r, i) => ({
    label: `${i + 1}. ${r.button_label || DEFAULT_AD_LABEL}`.slice(0, 100),
    value: String(r.id),
    description: String(r.button_url || r.image_url).slice(0, 100),
  }));

  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: isEdit
              ? `## ✏️︲__\` เลือกโฆษณาที่ต้องการแก้ไข \`__\n-# เลือก 1 รายการจากเมนูด้านล่างเพื่อเปิดฟอร์มแก้ไขค่ะ`
              : `## 🗑️︲__\` เลือกโฆษณาที่ต้องการลบ \`__\n-# เลือกได้ตั้งแต่ 1 รายการขึ้นไปเพื่อลบออกจากระบบทันทีค่ะ`,
          },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: isEdit ? "cga_select_edit" : "cga_select_delete",
                placeholder: isEdit ? "เลือกโฆษณาที่ต้องการแก้ไข" : "เลือกโฆษณาที่ต้องการลบ",
                min_values: 1,
                max_values: isEdit ? 1 : options.length,
                options,
              },
            ],
          },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 2,
                custom_id: "cga_btn_back",
                label: "◀️ กลับหน้าจัดการ",
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildAdModal(customId, title, initial = {}) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);

  const imageInput = new TextInputBuilder()
    .setCustomId("ad_image_url")
    .setLabel("ลิงก์ภาพโฆษณา (https://...)")
    .setPlaceholder("เช่น https://media.discordapp.net/attachments/...")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);
  if (initial.image_url) imageInput.setValue(String(initial.image_url));

  const buttonUrlInput = new TextInputBuilder()
    .setCustomId("ad_button_url")
    .setLabel("ลิงก์ปุ่มโฆษณา (ไม่บังคับ)")
    .setPlaceholder("เช่น https://discord.gg/... (เว้นว่าง = แสดงเฉพาะภาพ)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);
  if (initial.button_url) buttonUrlInput.setValue(String(initial.button_url));

  const labelInput = new TextInputBuilder()
    .setCustomId("ad_button_label")
    .setLabel("ชื่อปุ่มโฆษณา (ค่าเริ่มต้น ︲โฆษณา)")
    .setPlaceholder("เช่น ︲โฆษณา")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(80)
    .setRequired(false);
  if (initial.button_label) {
    labelInput.setValue(String(initial.button_label).slice(0, 80));
  } else if (!initial.id) {
    labelInput.setValue(DEFAULT_AD_LABEL);
  }

  const emojiInput = new TextInputBuilder()
    .setCustomId("ad_emoji")
    .setLabel("อิโมจิบนปุ่ม (ไม่บังคับ)")
    .setPlaceholder("เช่น <a:391906fire:1569807842242728026> หรือ 🔥")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);
  if (initial.emoji_raw) {
    emojiInput.setValue(String(initial.emoji_raw));
  } else if (!initial.id) {
    emojiInput.setValue(DEFAULT_AD_EMOJI_RAW);
  }

  modal.addComponents(
    new ActionRowBuilder().addComponents(imageInput),
    new ActionRowBuilder().addComponents(buttonUrlInput),
    new ActionRowBuilder().addComponents(labelInput),
    new ActionRowBuilder().addComponents(emojiInput)
  );
  return modal;
}

function setupCoinGachaAdsManager() {
  // 1. Slash Command: /จัดการโฆษณากาชา
  registerCommand("จัดการโฆษณากาชา", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});
    const rows = await getCoinGachaAdRows(null, true);
    return interaction.editReply(buildDashboardPayload(rows)).catch(() => {});
  });

  // 2. Buttons: cga_btn_*
  registerButton("cga_btn_", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const cid = interaction.customId;

    if (cid === "cga_btn_add") {
      const modal = buildAdModal("cga_modal_add", "➕ เพิ่มโฆษณาหน้าผลกาชา");
      return interaction.showModal(modal);
    }

    if (cid === "cga_btn_refresh" || cid === "cga_btn_back") {
      await interaction.deferUpdate().catch(() => {});
      const rows = await getCoinGachaAdRows(null, cid === "cga_btn_refresh");
      const notice = cid === "cga_btn_refresh" ? "🔄 รีเฟรชข้อมูลล่าสุดจากฐานข้อมูลแล้วค่ะ" : null;
      return interaction.editReply(buildDashboardPayload(rows, notice)).catch(() => {});
    }

    if (cid === "cga_btn_edit_pick" || cid === "cga_btn_delete_pick") {
      await interaction.deferUpdate().catch(() => {});
      const rows = await getCoinGachaAdRows(null, true);
      if (rows.length === 0) {
        return interaction.editReply(buildDashboardPayload(rows, "⚠️ ไม่มีโฆษณาให้จัดการในขณะนี้ค่ะ")).catch(() => {});
      }
      const mode = cid === "cga_btn_edit_pick" ? "edit" : "delete";
      return interaction.editReply(buildPickerPayload(rows, mode)).catch(() => {});
    }
  });

  // 3. Select Menus: cga_select_*
  registerSelectMenu("cga_select_", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const cid = interaction.customId;

    if (cid === "cga_select_edit") {
      const targetId = Number(interaction.values?.[0]);
      const rows = await getCoinGachaAdRows(null, false);
      const target = rows.find((r) => Number(r.id) === targetId);
      if (!target) {
        return interaction.update(buildDashboardPayload(rows, "⚠️ ไม่พบโฆษณาที่เลือกค่ะ")).catch(() => {});
      }
      const modal = buildAdModal(`cga_modal_edit:${target.id}`, "✏️ แก้ไขโฆษณาหน้าผลกาชา", target);
      return interaction.showModal(modal);
    }

    if (cid === "cga_select_delete") {
      await interaction.deferUpdate().catch(() => {});
      const idsToDelete = (interaction.values || [])
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0);

      const sb = getSupabaseClient();
      if (!sb || idsToDelete.length === 0) {
        const rows = await getCoinGachaAdRows(null, true);
        return interaction.editReply(buildDashboardPayload(rows, "❌ ไม่สามารถลบข้อมูลได้ในขณะนี้ค่ะ")).catch(() => {});
      }

      const { error } = await sb.from("coin_gacha_ads").delete().in("id", idsToDelete);
      if (error) {
        const rows = await getCoinGachaAdRows(null, true);
        return interaction.editReply(buildDashboardPayload(rows, `❌ ลบไม่สำเร็จ: ${error.message}`)).catch(() => {});
      }

      invalidateCoinGachaAdsCache();
      const rows = await getCoinGachaAdRows(sb, true);
      return interaction
        .editReply(buildDashboardPayload(rows, `🗑️ ลบโฆษณาสำเร็จ **${idsToDelete.length}** รายการค่ะ`))
        .catch(() => {});
    }
  });

  // 4. Modals: cga_modal_*
  registerModal("cga_modal_", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferUpdate().catch(async () => {
      await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});
    });

    const imageUrl = interaction.fields.getTextInputValue("ad_image_url")?.trim() || "";
    const buttonUrl = interaction.fields.getTextInputValue("ad_button_url")?.trim() || "";
    const buttonLabel = (interaction.fields.getTextInputValue("ad_button_label")?.trim() || DEFAULT_AD_LABEL).slice(0, 80);
    const emojiInput = interaction.fields.getTextInputValue("ad_emoji")?.trim() || "";

    if (!isValidHttpUrl(imageUrl)) {
      const rows = await getCoinGachaAdRows(null, false);
      return interaction
        .editReply(buildDashboardPayload(rows, "❌ ลิงก์ภาพโฆษณาไม่ถูกต้องค่ะ (ต้องขึ้นต้นด้วย `https://`)"))
        .catch(() => {});
    }

    if (buttonUrl && !isValidHttpUrl(buttonUrl)) {
      const rows = await getCoinGachaAdRows(null, false);
      return interaction
        .editReply(buildDashboardPayload(rows, "❌ ลิงก์ปุ่มโฆษณาไม่ถูกต้องค่ะ (ต้องขึ้นต้นด้วย `https://` หรือเว้นว่าง)"))
        .catch(() => {});
    }

    const sb = getSupabaseClient();
    if (!sb) {
      const rows = await getCoinGachaAdRows(null, false);
      return interaction
        .editReply(buildDashboardPayload(rows, "❌ ไม่สามารถเชื่อมต่อฐานข้อมูล Supabase ได้ค่ะ"))
        .catch(() => {});
    }

    const parsedEmoji = parseEmojiInput(emojiInput);
    const nowIso = new Date().toISOString();

    if (interaction.customId === "cga_modal_add") {
      const { error } = await sb.from("coin_gacha_ads").insert({
        image_url: imageUrl,
        button_url: buttonUrl || null,
        button_label: buttonLabel,
        ...parsedEmoji,
        created_at: nowIso,
        updated_at: nowIso,
      });

      if (error) {
        const rows = await getCoinGachaAdRows(sb, true);
        return interaction.editReply(buildDashboardPayload(rows, `❌ เพิ่มโฆษณาไม่สำเร็จ: ${error.message}`)).catch(() => {});
      }

      invalidateCoinGachaAdsCache();
      const rows = await getCoinGachaAdRows(sb, true);
      return interaction
        .editReply(buildDashboardPayload(rows, `✅ เพิ่มโฆษณา **${buttonLabel}** เรียบร้อยแล้วค่ะ`))
        .catch(() => {});
    }

    if (interaction.customId.startsWith("cga_modal_edit:")) {
      const targetId = Number(interaction.customId.split(":")[1]);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        const rows = await getCoinGachaAdRows(sb, true);
        return interaction.editReply(buildDashboardPayload(rows, "❌ รหัสโฆษณาไม่ถูกต้องค่ะ")).catch(() => {});
      }

      const { error } = await sb
        .from("coin_gacha_ads")
        .update({
          image_url: imageUrl,
          button_url: buttonUrl || null,
          button_label: buttonLabel,
          ...parsedEmoji,
          updated_at: nowIso,
        })
        .eq("id", targetId);

      if (error) {
        const rows = await getCoinGachaAdRows(sb, true);
        return interaction.editReply(buildDashboardPayload(rows, `❌ แก้ไขโฆษณาไม่สำเร็จ: ${error.message}`)).catch(() => {});
      }

      invalidateCoinGachaAdsCache();
      const rows = await getCoinGachaAdRows(sb, true);
      return interaction
        .editReply(buildDashboardPayload(rows, `✅ แก้ไขโฆษณา **${buttonLabel}** เรียบร้อยแล้วค่ะ`))
        .catch(() => {});
    }
  });

  console.log("📢 [coinGachaAdsManager] ลงทะเบียนคำสั่ง /จัดการโฆษณากาชา เรียบร้อยแล้ว");
}

module.exports = {
  setupCoinGachaAdsManager,
  getRandomCoinGachaAd,
  getCoinGachaAdRows,
  invalidateCoinGachaAdsCache,
};
