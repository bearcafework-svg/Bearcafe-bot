// ===================================================
// src/akari/store/storePayloads.js
// ตัวสร้างโครงสร้างข้อความและ UI Component V2 สำหรับระบบร้านค้าบอทคุมะ (Kuma Bot)
// สอดคล้องตามมาตรฐาน Component V2 (flags: 32768, Container type 17) 100%
// ===================================================

const { MessageFlags } = require("discord.js");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;

const STRAWBERRY_EMOJI = "<:strawberryv2:1548976664090779650>";
const WARNING_EMOJI = "<:lowwarning:1548772721679278180>";
const GIFT_EMOJI = "<:68492gift:1276130500410605609>";

const SLOT_EMOJIS = {
  1: { id: "1548948434982141993", name: "minecraft1yellow" },
  2: { id: "1548948476182798416", name: "minecraft2yellow" },
  3: { id: "1548948499846926346", name: "minecraft3yellow" },
};

const STATUS_EMOJIS = {
  bad: "<:conektionbad:1548760143192260689>",
  good: "<:goodconektion:1548760301762121801>",
  okay: "<:conektionokay:1548760281675599964>",
};

const DEFAULT_ACCESSORY = {
  type: 2,
  style: 5,
  label: "︲เชิญบอทฟรี",
  emoji: {
    id: "1276130500410605609",
    name: "68492gift",
    animated: false,
  },
  url: "https://discord.com/oauth2/authorize?client_id=1538896195253178409",
};

/**
 * สร้างการ์ดแจ้งเตือนสำหรับเซิร์ฟเวอร์ที่ยังไม่ได้เป็น Premium
 */
function buildPremiumStoreWarningPayload() {
  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## ${WARNING_EMOJI}︲__\` 𝖶𝖺𝗋𝗇𝗂𝗇𝗀 ₊ ฟีเจอร์นี้สำหรับเซิร์ฟเวอร์ Premium 𓂃 \`__\n` +
              `> ระบบร้านค้าแลกของรางวัล (**Kuma Store**) สงวนสิทธิ์เฉพาะเซิร์ฟเวอร์ระดับ **Premium** เท่านั้นนะครับ!\n\n` +
              `✨ **สิทธิประโยชน์ระดับ Premium:**\n` +
              `- 🛍️ เปิดระบบร้านค้าแลกของรางวัลมินิเกมได้สูงสุด 3 ไอเทม\n` +
              `- 👑 แจกยศ Discord หรือของรางวัลจริงให้อัตโนมัติ\n` +
              `- 🎮 เล่นมินิเกมได้ครบทุกเกมแบบไม่จำกัดโควตา\n` +
              `- 🎨 ปรับแต่งสีและสไตล์การ์ดเกมได้อย่างอิสระ\n\n` +
              `-# สนใจอัปเกรด ติดต่อสอบถามทีมงานได้ตลอด 24 ชม. ครับ <:cuteplant:1152834055528783872>`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างแดชบอร์ดตั้งค่าร้านค้าสำหรับ Admin (/setting-store) ตามดีไซน์ใหม่ล่าสุด
 */
function buildStoreSettingsDashboard(guild, storeConfig, items) {
  const logChannelText = storeConfig?.log_channel_id
    ? `<#${storeConfig.log_channel_id}>`
    : "*(ยังไม่ได้ตั้งค่า)*";

  const containerComponents = [
    {
      type: 10,
      content: "## <a:643900sevlev:1548947725133942824>︲__` 𝖲𝗍𝗈𝗋𝖾 𝗌𝖾𝗍𝗍𝗂𝗇𝗀 ₊ จัดการร้านค้าแลกของรางวัล 𓂃 `__\n-# ตั้งค่าของรางวัลที่ผู้เล่นสามารถนำแต้มสะสมจากการเล่นมินิเกมมาแลกรับได้ <:cuteplant:1152834055528783872> ",
    },
    {
      type: 14,
      spacing: 2,
      divider: true,
    },
    {
      type: 10,
      content: `### ห้องส่งประวัติการแลก: ${logChannelText}\n\n `,
    },
    {
      type: 1,
      components: [
        {
          type: 8, // ChannelSelectMenu
          flow: {
            actions: [],
          },
          custom_id: "kuma_store_log_channel_select",
          placeholder: "เลือกห้องแจ้งเตือน...",
          min_values: 1,
          max_values: 1,
        },
      ],
    },
    {
      type: 14,
      spacing: 1,
      divider: false,
    },
  ];

  const currEmoji = storeConfig?.currency_emoji || "<:strawberryv2:1548976664090779650>";

  // วนลูปสร้างรายละเอียดไอเทม Slot 1, 2, 3 แต่ละช่องเป็น Section (Type 9) พร้อมปุ่ม 📝 (Accessory Type 2)
  [1, 2, 3].forEach((s) => {
    const item = items.find((i) => i.slot === s);
    const isConfigured = Boolean(item?.is_configured && item?.name && item?.name.trim() !== "");
    const slotEmoji = `<:${SLOT_EMOJIS[s].name}:${SLOT_EMOJIS[s].id}>`;

    let itemContent = "";
    if (!isConfigured) {
      itemContent = `### ${slotEmoji}︲__\` ว่าง — ยังไม่ได้ตั้งค่า \`__\n` +
        `> ${STATUS_EMOJIS.bad}⠀**สถานะ:** ยังไม่มีข้อมูลของรางวัล\n` +
        `> 💡 *กดเลือกเมนูด้านล่างเพื่อเริ่มสร้างของรางวัลช่องนี้*`;
    } else {
      const statusText = item.is_active
        ? `${STATUS_EMOJIS.good}⠀**สถานะ:** เปิดใช้งาน`
        : `${STATUS_EMOJIS.okay}⠀**สถานะ:** ปิดใช้งาน`;
      const rewardText = item.reward_type === "role"
        ? (item.role_id ? `ยศ <@&${item.role_id}>` : "ยศ *(ยังไม่ระบุ)*")
        : "ของรางวัลจริง / สิทธิ์พิเศษ";
      const limitText = item.reward_type === "role"
        ? "(ตรวจยศซ้ำอัตโนมัติ)"
        : (item.limit_type === "once_per_user" ? "(จำกัด 1 ครั้ง/คน)" : "(แลกได้ไม่จำกัด)");
      const winsLine = item.wins_required > 0 ? `\n> 🎯⠀**ชนะขั้นต่ำ:** ${item.wins_required.toLocaleString()} ครั้ง` : "";

      let stockText = "ไม่จำกัด";
      if (typeof item.stock === "number") {
        if (item.stock === 0) stockText = "❌ สินค้าหมด (0 ชิ้น)";
        else if (item.stock > 0) stockText = `${item.stock.toLocaleString()} ชิ้น`;
      }

      itemContent = `### ${slotEmoji}︲__\` ${item.name} \`__\n` +
        `> ${statusText}\n` +
        `> ${currEmoji}⠀**ราคา:** ${item.points_cost.toLocaleString()} แต้ม${winsLine}\n` +
        `> 🎁⠀**ของรางวัล:** ${rewardText} ${limitText}\n` +
        `> 📦⠀**สต็อกคงเหลือ:** ${stockText}\n` +
        `> 📝⠀**คำอธิบาย:** ${item.description || "ไม่พบคำอธิบาย"}`;
    }

    containerComponents.push({
      type: 9, // Section with Button Accessory
      components: [
        {
          type: 10,
          content: itemContent,
        },
      ],
      accessory: {
        type: 2, // Button
        style: 2, // Secondary
        custom_id: `kuma_store_edit_modal_${s}`,
        emoji: {
          name: "📝",
        },
      },
    });

    containerComponents.push({
      type: 14,
      spacing: 2,
      divider: true,
    });
  });

  // ActionRow 1: Select Menu สำหรับสลับสถานะเปิด / ปิด การใช้งาน
  const toggleOptions = [1, 2, 3].map((s) => {
    const item = items.find((i) => i.slot === s);
    const isConfigured = Boolean(item?.is_configured && item?.name && item?.name.trim() !== "");
    if (!isConfigured) {
      return {
        label: `รางวัล ${s}: (ยังไม่ได้ตั้งค่า)`,
        value: String(s),
        description: "ยังไม่มีข้อมูลของรางวัล ไม่สามารถเปิดใช้งานได้",
        emoji: { id: "1548760143192260689", name: "conektionbad" },
      };
    }
    return {
      label: `รางวัล ${s}: ${item.name} (${item.is_active ? "เปิดอยู่" : "ปิดอยู่"})`.slice(0, 100),
      value: String(s),
      description: item.is_active ? "คลิกเพื่อสลับเป็น ปิดใช้งาน" : "คลิกเพื่อสลับเป็น เปิดใช้งาน",
      emoji: item.is_active
        ? { id: "1548760301762121801", name: "goodconektion" }
        : { id: "1548760281675599964", name: "conektionokay" },
    };
  });

  containerComponents.push({
    type: 1, // ActionRow 1
    components: [
      {
        type: 3, // StringSelectMenu
        custom_id: "kuma_store_toggle_select",
        placeholder: "⚡︲สลับสถานะเปิด / ปิด การใช้งานของรางวัล...",
        options: toggleOptions,
      },
    ],
  });

  // ตัวคั่นก่อนปุ่ม Row 2
  containerComponents.push({
    type: 14,
    divider: false,
  });

  // ActionRow 2: ปุ่มกดสำหรับผูกยศ และ จำกัด 1 ครั้ง/คน (2 ปุ่ม)
  // ActionRow 2: ปุ่มกดสำหรับผูกยศ, จำกัด 1 ครั้ง/คน, และ ธีมหน้าร้าน (Custom JSON)
  const isCustomThemeActive = Boolean(storeConfig?.custom_layout_json);
  containerComponents.push({
    type: 1, // ActionRow 2
    components: [
      {
        type: 2,
        style: 1, // Primary (Blurple)
        label: "︲ผูกยศ Discord",
        custom_id: "kuma_store_role_select_btn",
        emoji: {
          name: "🎖️",
        },
      },
      {
        type: 2,
        style: 2, // Secondary (Grey)
        label: "︲จำกัด 1 ครั้ง/คน",
        custom_id: "kuma_store_limit_select_btn",
        emoji: {
          name: "🔒",
        },
      },
      {
        type: 2,
        style: isCustomThemeActive ? 3 : 2, // Green (Success) if active, Grey (Secondary) if default
        label: isCustomThemeActive ? "︲ธีม: กำหนดเอง (Custom)" : "︲ธีมหน้าร้าน (Discohook)",
        custom_id: "kuma_store_theme_btn",
        emoji: {
          name: "🎨",
        },
      },
    ],
  });

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: containerComponents,
      },
    ],
  };
}

/**
 * สร้างการ์ดหน้าร้านค้าสาธารณะ (/open-store) สำหรับส่งลงห้อง
 */
function buildPublicStoreCard(guild, storeConfig, items) {
  // สร้างปุ่มแลกของรางวัลตามจำนวนไอเทมที่เปิดใช้งาน
  const buttonComponents = [];
  items.forEach((item) => {
    if (item.is_active) {
      const isOutOfStock = typeof item.stock === "number" && item.stock === 0;
      const emojiStr = String(item.emoji || "🎁").trim();
      const customMatch = emojiStr.match(/^<(a)?:([a-zA-Z0-9_]+):(\d+)>$/);
      const parsedEmoji = customMatch
        ? { id: customMatch[3], name: customMatch[2], animated: Boolean(customMatch[1]) }
        : { name: emojiStr || "🎁" };

      buttonComponents.push({
        type: 2,
        style: isOutOfStock ? 2 : 1, // Secondary if out of stock, Primary if available
        label: (isOutOfStock
          ? `สินค้าหมด (${item.name})`
          : `แลก ${item.name} (${item.points_cost.toLocaleString()} แต้ม)`).slice(0, 80),
        custom_id: `kuma_store_redeem_btn_${item.slot}`,
        disabled: isOutOfStock,
        emoji: parsedEmoji,
      });
    }
  });

  // 🎨 ตรวจสอบและ Hook & Inject ปุ่มแลกรางวัลลงใน Custom Layout JSON (ถ้ามีการตั้งค่าไว้)
  if (storeConfig?.custom_layout_json) {
    try {
      const customPayload = typeof storeConfig.custom_layout_json === "string"
        ? JSON.parse(storeConfig.custom_layout_json)
        : storeConfig.custom_layout_json;

      if (customPayload && Array.isArray(customPayload.components) && customPayload.components.length > 0) {
        const cloned = JSON.parse(JSON.stringify(customPayload));

        // ค้นหา Container Type 17
        let targetContainer = cloned.components.find((c) => c.type === 17);
        if (!targetContainer && cloned.components.length > 0) {
          targetContainer = cloned.components[0];
        }

        if (targetContainer && Array.isArray(targetContainer.components)) {
          // ล้าง ActionRow ที่อาจมีปุ่มแลกเดิมค้างอยู่
          targetContainer.components = targetContainer.components.filter((comp) => {
            if (comp.type === 1 && Array.isArray(comp.components)) {
              const hasRedeemBtn = comp.components.some((b) => b.custom_id && b.custom_id.includes("store_redeem"));
              return !hasRedeemBtn;
            }
            return true;
          });

          // Inject ปุ่มแลกรางวัลอัจฉริยะต่อท้าย
          if (buttonComponents.length > 0) {
            targetContainer.components.push({
              type: 14, // Separator
              spacing: 2,
              divider: true,
            });
            targetContainer.components.push({
              type: 1, // ActionRow
              components: buttonComponents,
            });
          }

          return {
            flags: customPayload.flags || FLAG_V2,
            components: cloned.components,
          };
        }
      }
    } catch (customErr) {
      console.warn("[kuma-store] Failed to parse custom_layout_json, fallback to default card:", customErr.message);
    }
  }

  const activeItems = items.filter((item) => item.is_active);
  const currEmoji = storeConfig?.currency_emoji || "<:strawberryv2:1548976664090779650>";

  let itemsBody = "";
  if (activeItems.length === 0) {
    itemsBody = `> *ขณะนี้ยังไม่มีของรางวัลเปิดให้แลก กรุณารอทีมงานเปิดร้านค้านะครับ ✨*`;
  } else {
    activeItems.forEach((item) => {
      const rewardDetail = item.reward_type === "role" && item.role_id
        ? `บทบาท <@&${item.role_id}>`
        : "ของรางวัลจริง / สิทธิ์พิเศษ";
      const limitText = item.reward_type === "role"
        ? "*(ตรวจยศซ้ำอัตโนมัติ)*"
        : (item.limit_type === "once_per_user" ? "*(จำกัด 1 ครั้งต่อผู้เล่น)*" : "");
      const winsReq = item.wins_required > 0 ? `\n> 🏆 **จำนวนครั้งที่ชนะขั้นต่ำ:** ${item.wins_required.toLocaleString()} ครั้ง` : "";

      let stockLine = "";
      if (typeof item.stock === "number") {
        if (item.stock === 0) {
          stockLine = `\n> 📦 **สถานะ:** ❌ **สินค้าหมดสต็อก (Out of Stock)**`;
        } else if (item.stock > 0) {
          stockLine = `\n> 📦 **สต็อกคงเหลือ:** เหลืออีก **${item.stock.toLocaleString()}** ชิ้น`;
        }
      }

      itemsBody += `### ${item.emoji}︲__\` ${item.name} 𓂃 \`__\n` +
        `> ${currEmoji} **แต้มที่ต้องใช้:** **${item.points_cost.toLocaleString()}** แต้ม${winsReq}\n` +
        `> 🎁 **ของรางวัลที่จะได้รับ:** ${rewardDetail} ${limitText}${stockLine}\n` +
        `> 📝 *${item.description || "สะสมแต้มเพื่อแลกรับรางวัล"}*\n\n`;
    });
  }

  const containerComponents = [
    {
      type: 10,
      content: `## ${GIFT_EMOJI}︲__\` 𝖲𝗍𝗈𝗋𝖾 ₊ ร้านค้าแลกของรางวัลมินิเกม 𓂃 \`__\n` +
        `> ยินดีต้อนรับสู่ร้านค้าแลกของรางวัล! ร่วมสนุกเล่นมินิเกมสะสมแต้ม แล้วกดปุ่มด้านล่างเพื่อแลกรับของรางวัลได้ทันทีครับ 🛍️✨\n\n` +
        itemsBody +
        `-# 💡 แต้มจะถูกหักทันทีหลังกดยืนยัน และของรางวัลจะถูกส่งมอบให้โดยอัตโนมัติครับ`,
    },
  ];

  if (buttonComponents.length > 0) {
    containerComponents.push({
      type: 14, // Separator
    });
    // ActionRow แยกไม่เกิน 3 ปุ่มต่อแถว
    containerComponents.push({
      type: 1,
      components: buttonComponents,
    });
  }

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: containerComponents,
      },
    ],
  };
}

/**
 * สร้างการ์ด Ephemeral ยืนยันการแลกของรางวัล
 */
function buildRedeemConfirmCard(guild, user, item, userScore) {
  const currentPts = Number(userScore?.points ?? userScore?.currentPoints) || 0;
  const cost = Number(item?.points_cost) || 0;
  const diff = Math.max(0, currentPts - cost);
  const rewardDetail = item.reward_type === "role" && item.role_id
    ? `ยศ Discord <@&${item.role_id}>`
    : "ของรางวัลจริง / สิทธิ์พิเศษ";

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## ${GIFT_EMOJI}︲__\` 𝖱𝖾𝖽𝖾𝖾𝗆 ₊ ยืนยันการแลกของรางวัล 𓂃 \`__\n` +
              `> คุณกำลังจะแลกรับ: **${item.emoji || "🎁"} ${item.name}**\n\n` +
              `💰 **ค่าใช้จ่าย:** **${cost.toLocaleString()}** แต้ม\n` +
              `📊 **แต้มสะสมปัจจุบัน:** ${currentPts.toLocaleString()} แต้ม\n` +
              `✨ **แต้มคงเหลือหลังแลก:** **${diff.toLocaleString()}** แต้ม\n` +
              `🎁 **ของรางวัล:** ${rewardDetail}\n\n` +
              `-# หากแน่ใจแล้ว โปรดกดปุ่มยืนยันด้านล่างเพื่อดำเนินการทันทีครับ`,
          },
          {
            type: 14,
          },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 3, // Success (Green)
                label: "✅ ยืนยันการแลก",
                custom_id: `kuma_store_confirm_${item.slot}`,
              },
              {
                type: 2,
                style: 2, // Secondary
                label: "❌ ยกเลิก",
                custom_id: "kuma_store_cancel",
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ดแจ้งผลการแลกสำเร็จ (Ephemeral)
 */
function buildRedeemSuccessCard(item, newPoints, roleAdded, roleError) {
  let extraNote = "";
  if (item.reward_type === "role") {
    if (roleAdded) {
      extraNote = `\n> 👑 **ระบบได้มอบยศ <@&${item.role_id}> ให้คุณเรียบร้อยแล้วครับ!**`;
    } else if (roleError) {
      extraNote = `\n> ⚠️ **หมายเหตุยศ:** ${roleError} (ระบบได้แจ้งเตือนทีมงานให้ตรวจสอบแล้วครับ)`;
    }
  } else {
    extraNote = `\n> 📩 **ระบบได้ส่งใบเสร็จไปยังทีมงานเรียบร้อยแล้ว โปรดรอการติดต่อมอบของรางวัลนะครับ!**`;
  }

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## ${STRAWBERRY_EMOJI}︲__\` 𝖲𝗎𝖼𝖼𝖾𝗌𝗌 ₊ แลกของรางวัลสำเร็จแล้ว 𓂃 \`__\n` +
              `> 🎉 ยินดีด้วยครับ! คุณได้แลกรับ **${item.emoji} ${item.name}** สำเร็จแล้ว` +
              extraNote + `\n\n` +
              `💰 **แต้มคงเหลือปัจจุบัน:** **${(Number(newPoints) || 0).toLocaleString()}** แต้ม\n` +
              `-# ขอบคุณที่ร่วมสนุกกับมินิเกมบอทคุมะนะครับ ʕ •ᴥ• ʔ ♡`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างใบเสร็จส่งเข้าห้อง Log Channel ของทีมงาน
 */
function buildRedemptionReceiptLog(guild, user, item, oldPoints, newPoints, roleAdded, roleError) {
  const roleText = item.role_id ? `<@&${item.role_id}>` : "ไม่ใช่รางวัลประเภทยศ";
  const roleStatus = roleAdded ? "✅ มอบยศอัตโนมัติสำเร็จ" : (roleError ? `❌ ขัดข้อง (${roleError})` : "➖");
  const safeCost = Number(item?.points_cost) || 0;
  const safeOld = Number(oldPoints) || 0;
  const safeNew = Number(newPoints) || 0;
  const safeStock = typeof item?.stock === "number" && item.stock >= 0 ? `${item.stock.toLocaleString()} ชิ้น` : "ไม่จำกัด";

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## 🧾︲__\` 𝖲𝗍𝗈𝗋𝖾 𝗅𝗈𝗀 ₊ มีผู้เล่นแลกของรางวัลใหม่ 𓂃 \`__\n` +
              `> 👤 **ผู้เล่น:** <@${user.id}> (\`${user.tag || user.username}\`)\n` +
              `> 🎁 **ของรางวัล:** **${item.emoji || "🎁"} ${item.name || "ของรางวัล"}** (ช่องที่ ${item.slot})\n` +
              `> 💰 **แต้มที่ใช้แลก:** **${safeCost.toLocaleString()}** แต้ม\n` +
              `> 📊 **ประวัติแต้ม:** ${safeOld.toLocaleString()} ➔ **${safeNew.toLocaleString()}** แต้ม\n` +
              `> 📦 **สต็อกคงเหลือ:** ${safeStock}\n` +
              `> 👑 **บทบาท Discord:** ${roleText} (${roleStatus})\n` +
              `> 🕒 **เวลา:** <t:${Math.floor(Date.now() / 1000)}:F> (<t:${Math.floor(Date.now() / 1000)}:R>)\n\n` +
              `-# รายการนี้บันทึกอัตโนมัติโดยระบบร้านค้าบอทคุมะ`,
          },
        ],
      },
    ],
  };
}

module.exports = {
  buildPremiumStoreWarningPayload,
  buildStoreSettingsDashboard,
  buildPublicStoreCard,
  buildRedeemConfirmCard,
  buildRedeemSuccessCard,
  buildRedemptionReceiptLog,
};
