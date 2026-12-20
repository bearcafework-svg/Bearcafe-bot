// src/commands/welcomeButtonsManager.js
// คำสั่ง /จัดการปุ่มต้อนรับ — จัดการปุ่มลิงก์ใต้การ์ดต้อนรับ Component V2 (เพิ่ม / แก้ไข / ลบ)
// เก็บข้อมูลใน Supabase (public.welcome_link_buttons) + แคชใน RAM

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
const ALLOWED_USER_ID = "1584187038029189262";
const MAX_BUTTONS = 25;

// Fallback หากฐานข้อมูลขัดข้องชั่วคราว
const DEFAULT_WELCOME_BUTTON_ROWS = [
  {
    id: -1,
    label: "︲ซื้อยศลิมิเต็ด 2026",
    url: "https://discord.com/channels/1144251788493602848/1542161645243998392",
    emoji_raw: "<:Limited_26:1542162263253848164>",
    emoji_id: "1542162263253848164",
    emoji_name: "Limited_26",
    emoji_animated: false,
  },
  {
    id: -2,
    label: "︲สินค้าคาเฟ่เริ่มต้น 15 บาท",
    url: "https://discord.com/channels/1144251788493602848/1524124124836790294",
    emoji_raw: "<a:643900sevlev:1548947725133942824>",
    emoji_id: "1548947725133942824",
    emoji_name: "643900sevlev",
    emoji_animated: true,
  },
  {
    id: -3,
    label: "︲ดูดวงกับบอทฟรี",
    url: "https://discord.com/channels/1144251788493602848/1524122936183754893",
    emoji_raw: "<:58991purpleween:1428305761783517204>",
    emoji_id: "1428305761783517204",
    emoji_name: "58991purpleween",
    emoji_animated: false,
  },
  {
    id: -4,
    label: "︲หาคนรับฟังอยู่ใช่มั้ยคะ คลิกเลย!",
    url: "https://discord.gg/EbH2m6PBvy",
    emoji_raw: "<a:184293bunnywave:1531390206614311033>",
    emoji_id: "1531390206614311033",
    emoji_name: "184293bunnywave",
    emoji_animated: true,
  },
];

let cachedRows = null;

function invalidateWelcomeButtonsCache() {
  cachedRows = null;
}

function isAuthorizedUser(interaction) {
  return interaction?.user?.id === ALLOWED_USER_ID;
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

function isValidHttpUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

function toDiscordLinkButton(row) {
  const btn = {
    type: 2,
    style: 5,
    label: String(row.label || "ลิงก์").slice(0, 80),
    url: String(row.url),
  };
  if (row.emoji_id) {
    btn.emoji = {
      id: String(row.emoji_id),
      name: String(row.emoji_name || "emoji"),
      animated: Boolean(row.emoji_animated),
    };
  } else if (row.emoji_name) {
    btn.emoji = { name: String(row.emoji_name) };
  }
  return btn;
}

async function getWelcomeButtonRows(supabaseOverride = null, forceRefresh = false) {
  if (!forceRefresh && Array.isArray(cachedRows)) {
    return cachedRows;
  }

  const sb = supabaseOverride || getSupabaseClient();
  if (!sb) {
    return DEFAULT_WELCOME_BUTTON_ROWS;
  }

  try {
    const { data, error } = await sb
      .from("welcome_link_buttons")
      .select("id, label, url, emoji_raw, emoji_id, emoji_name, emoji_animated")
      .order("id", { ascending: true });

    if (error) {
      console.error("[welcomeButtons] Failed to fetch welcome_link_buttons:", error.message);
      return Array.isArray(cachedRows) ? cachedRows : DEFAULT_WELCOME_BUTTON_ROWS;
    }

    cachedRows = Array.isArray(data) ? data : [];
    return cachedRows;
  } catch (err) {
    console.error("[welcomeButtons] Exception fetching welcome_link_buttons:", err.message);
    return Array.isArray(cachedRows) ? cachedRows : DEFAULT_WELCOME_BUTTON_ROWS;
  }
}

/**
 * สุ่มปุ่มลิงก์สำหรับแนบใต้การ์ดต้อนรับหลังลงทะเบียนสำเร็จ
 * @param {object} [supabaseOverride]
 * @param {number} [count=2]
 * @returns {Promise<Array>}
 */
async function getRandomWelcomeButtons(supabaseOverride = null, count = 2) {
  const rows = await getWelcomeButtonRows(supabaseOverride, false);
  if (!rows || rows.length === 0) return [];
  const shuffled = [...rows].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count).map(toDiscordLinkButton);
}

function formatEmojiDisplay(row) {
  if (row.emoji_id) {
    return row.emoji_animated
      ? `<a:${row.emoji_name || "e"}:${row.emoji_id}>`
      : `<:${row.emoji_name || "e"}:${row.emoji_id}>`;
  }
  return row.emoji_name || "🔗";
}

function buildDashboardPayload(rows, notice = null) {
  const listText =
    rows.length === 0
      ? "> *ยังไม่มีปุ่มลิงก์ในระบบค่ะ (การ์ดต้อนรับจะซ่อนแถวปุ่มอัตโนมัติ)*"
      : rows
          .map(
            (r, i) =>
              `${i + 1}. ${formatEmojiDisplay(r)} **${r.label}**\n   └ <${r.url}>`
          )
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
              `## 🔗︲__\` จัดการปุ่มลิงก์ต้อนรับหลังลงทะเบียน (${rows.length}/${MAX_BUTTONS}) \`__\n` +
              `-# ระบบจะสุ่มแสดง **2 ปุ่ม** จากรายการด้านล่างใต้การ์ดต้อนรับ (หากมี 1 ปุ่มแสดง 1 ปุ่ม, 0 ปุ่มจะซ่อนแถวปุ่ม)\n\n` +
              `${listText}${noticeBlock}`,
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 3,
                custom_id: "wb_btn_add",
                label: "➕ เพิ่มปุ่ม",
                disabled: rows.length >= MAX_BUTTONS,
              },
              {
                type: 2,
                style: 1,
                custom_id: "wb_btn_edit_pick",
                label: "✏️ แก้ไขปุ่ม",
                disabled: rows.length === 0,
              },
              {
                type: 2,
                style: 4,
                custom_id: "wb_btn_delete_pick",
                label: "🗑️ ลบปุ่ม",
                disabled: rows.length === 0,
              },
              {
                type: 2,
                style: 2,
                custom_id: "wb_btn_refresh",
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
    label: `${i + 1}. ${r.label}`.slice(0, 100),
    value: String(r.id),
    description: String(r.url).slice(0, 100),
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
              ? `## ✏️︲__\` เลือกปุ่มลิงก์ที่ต้องการแก้ไข \`__\n-# เลือก 1 รายการจากเมนูด้านล่างเพื่อเปิดฟอร์มแก้ไขค่ะ`
              : `## 🗑️︲__\` เลือกปุ่มลิงก์ที่ต้องการลบ \`__\n-# เลือกได้ตั้งแต่ 1 รายการขึ้นไปเพื่อลบออกจากระบบทันทีค่ะ`,
          },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: isEdit ? "wb_select_edit" : "wb_select_delete",
                placeholder: isEdit ? "เลือกปุ่มที่ต้องการแก้ไข" : "เลือกปุ่มที่ต้องการลบ",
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
                custom_id: "wb_btn_back",
                label: "◀️ กลับหน้าจัดการ",
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildButtonModal(customId, title, initial = {}) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title);

  const labelInput = new TextInputBuilder()
    .setCustomId("btn_label")
    .setLabel("ข้อความบนปุ่ม (สูงสุด 80 ตัวอักษร)")
    .setPlaceholder("เช่น ︲ดูดวงกับบอทฟรี")
    .setStyle(TextInputStyle.Short)
    .setMaxLength(80)
    .setRequired(true);
  if (initial.label) labelInput.setValue(String(initial.label).slice(0, 80));

  const urlInput = new TextInputBuilder()
    .setCustomId("btn_url")
    .setLabel("ลิงก์ปลายทาง (ต้องขึ้นต้นด้วย https://)")
    .setPlaceholder("เช่น https://discord.com/channels/...")
    .setStyle(TextInputStyle.Short)
    .setRequired(true);
  if (initial.url) urlInput.setValue(String(initial.url));

  const emojiInput = new TextInputBuilder()
    .setCustomId("btn_emoji")
    .setLabel("อิโมจิบนปุ่ม (ไม่บังคับ — วาง <:name:id> หรือ Emoji)")
    .setPlaceholder("เช่น <:Limited_26:1542162263253848164> หรือ 🎁 (เว้นว่างได้)")
    .setStyle(TextInputStyle.Short)
    .setRequired(false);
  if (initial.emoji_raw) emojiInput.setValue(String(initial.emoji_raw));

  modal.addComponents(
    new ActionRowBuilder().addComponents(labelInput),
    new ActionRowBuilder().addComponents(urlInput),
    new ActionRowBuilder().addComponents(emojiInput)
  );
  return modal;
}

function setupWelcomeButtonsManager() {
  // 1. Slash Command: /จัดการปุ่มต้อนรับ
  registerCommand("จัดการปุ่มต้อนรับ", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});
    const rows = await getWelcomeButtonRows(null, true);
    return interaction.editReply(buildDashboardPayload(rows)).catch(() => {});
  });

  // 2. Buttons: wb_btn_*
  registerButton("wb_btn_", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const cid = interaction.customId;

    if (cid === "wb_btn_add") {
      const modal = buildButtonModal("wb_modal_add", "➕ เพิ่มปุ่มลิงก์ต้อนรับ");
      return interaction.showModal(modal);
    }

    if (cid === "wb_btn_refresh" || cid === "wb_btn_back") {
      await interaction.deferUpdate().catch(() => {});
      const rows = await getWelcomeButtonRows(null, cid === "wb_btn_refresh");
      const notice = cid === "wb_btn_refresh" ? "🔄 รีเฟรชข้อมูลล่าสุดจากฐานข้อมูลแล้วค่ะ" : null;
      return interaction.editReply(buildDashboardPayload(rows, notice)).catch(() => {});
    }

    if (cid === "wb_btn_edit_pick" || cid === "wb_btn_delete_pick") {
      await interaction.deferUpdate().catch(() => {});
      const rows = await getWelcomeButtonRows(null, true);
      if (rows.length === 0) {
        return interaction.editReply(buildDashboardPayload(rows, "⚠️ ไม่มีปุ่มให้จัดการในขณะนี้ค่ะ")).catch(() => {});
      }
      const mode = cid === "wb_btn_edit_pick" ? "edit" : "delete";
      return interaction.editReply(buildPickerPayload(rows, mode)).catch(() => {});
    }
  });

  // 3. Select Menus: wb_select_*
  registerSelectMenu("wb_select_", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const cid = interaction.customId;

    if (cid === "wb_select_edit") {
      const targetId = Number(interaction.values?.[0]);
      const rows = await getWelcomeButtonRows(null, false);
      const target = rows.find((r) => Number(r.id) === targetId);
      if (!target) {
        return interaction.update(buildDashboardPayload(rows, "⚠️ ไม่พบปุ่มที่เลือกค่ะ")).catch(() => {});
      }
      const modal = buildButtonModal(`wb_modal_edit:${target.id}`, "✏️ แก้ไขปุ่มลิงก์ต้อนรับ", target);
      return interaction.showModal(modal);
    }

    if (cid === "wb_select_delete") {
      await interaction.deferUpdate().catch(() => {});
      const idsToDelete = (interaction.values || [])
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0);

      const sb = getSupabaseClient();
      if (!sb || idsToDelete.length === 0) {
        const rows = await getWelcomeButtonRows(null, true);
        return interaction.editReply(buildDashboardPayload(rows, "❌ ไม่สามารถลบข้อมูลได้ในขณะนี้ค่ะ")).catch(() => {});
      }

      const { error } = await sb.from("welcome_link_buttons").delete().in("id", idsToDelete);
      if (error) {
        const rows = await getWelcomeButtonRows(null, true);
        return interaction.editReply(buildDashboardPayload(rows, `❌ ลบไม่สำเร็จ: ${error.message}`)).catch(() => {});
      }

      invalidateWelcomeButtonsCache();
      const rows = await getWelcomeButtonRows(sb, true);
      return interaction
        .editReply(buildDashboardPayload(rows, `🗑️ ลบปุ่มลิงก์สำเร็จ **${idsToDelete.length}** รายการค่ะ`))
        .catch(() => {});
    }
  });

  // 4. Modals: wb_modal_*
  registerModal("wb_modal_", async (interaction) => {
    if (!isAuthorizedUser(interaction)) {
      return interaction.reply({
        content: "⛔ คำสั่งนี้สงวนสิทธิ์เฉพาะผู้ดูแลที่กำหนดเท่านั้นค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferUpdate().catch(async () => {
      await interaction.deferReply({ flags: FLAG_V2_EPHEMERAL }).catch(() => {});
    });

    const label = interaction.fields.getTextInputValue("btn_label")?.trim() || "";
    const url = interaction.fields.getTextInputValue("btn_url")?.trim() || "";
    const emojiInput = interaction.fields.getTextInputValue("btn_emoji")?.trim() || "";

    if (!label || !isValidHttpUrl(url)) {
      const rows = await getWelcomeButtonRows(null, false);
      return interaction
        .editReply(buildDashboardPayload(rows, "❌ กรุณากรอกข้อความบนปุ่ม และลิงก์ที่ขึ้นต้นด้วย `https://` ให้ถูกต้องค่ะ"))
        .catch(() => {});
    }

    const sb = getSupabaseClient();
    if (!sb) {
      const rows = await getWelcomeButtonRows(null, false);
      return interaction
        .editReply(buildDashboardPayload(rows, "❌ ไม่สามารถเชื่อมต่อฐานข้อมูล Supabase ได้ค่ะ"))
        .catch(() => {});
    }

    const parsedEmoji = parseEmojiInput(emojiInput);
    const nowIso = new Date().toISOString();

    if (interaction.customId === "wb_modal_add") {
      const { error } = await sb.from("welcome_link_buttons").insert({
        label: label.slice(0, 80),
        url,
        ...parsedEmoji,
        created_at: nowIso,
        updated_at: nowIso,
      });

      if (error) {
        const rows = await getWelcomeButtonRows(sb, true);
        return interaction.editReply(buildDashboardPayload(rows, `❌ เพิ่มปุ่มไม่สำเร็จ: ${error.message}`)).catch(() => {});
      }

      invalidateWelcomeButtonsCache();
      const rows = await getWelcomeButtonRows(sb, true);
      return interaction
        .editReply(buildDashboardPayload(rows, `✅ เพิ่มปุ่ม **${label}** เรียบร้อยแล้วค่ะ`))
        .catch(() => {});
    }

    if (interaction.customId.startsWith("wb_modal_edit:")) {
      const targetId = Number(interaction.customId.split(":")[1]);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        const rows = await getWelcomeButtonRows(sb, true);
        return interaction.editReply(buildDashboardPayload(rows, "❌ รหัสปุ่มไม่ถูกต้องค่ะ")).catch(() => {});
      }

      const { error } = await sb
        .from("welcome_link_buttons")
        .update({
          label: label.slice(0, 80),
          url,
          ...parsedEmoji,
          updated_at: nowIso,
        })
        .eq("id", targetId);

      if (error) {
        const rows = await getWelcomeButtonRows(sb, true);
        return interaction.editReply(buildDashboardPayload(rows, `❌ แก้ไขปุ่มไม่สำเร็จ: ${error.message}`)).catch(() => {});
      }

      invalidateWelcomeButtonsCache();
      const rows = await getWelcomeButtonRows(sb, true);
      return interaction
        .editReply(buildDashboardPayload(rows, `✅ แก้ไขปุ่ม **${label}** เรียบร้อยแล้วค่ะ`))
        .catch(() => {});
    }
  });

  console.log("🔗 [welcomeButtonsManager] ลงทะเบียนคำสั่ง /จัดการปุ่มต้อนรับ เรียบร้อยแล้ว");
}

module.exports = {
  setupWelcomeButtonsManager,
  getRandomWelcomeButtons,
  getWelcomeButtonRows,
  invalidateWelcomeButtonsCache,
};
