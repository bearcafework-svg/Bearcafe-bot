// ===================================================
// src/akari/store/itemStorePayloads.js
// ตัวสร้างโครงสร้างข้อความและ UI Component V2 สำหรับระบบร้านค้าแลกยศบอทคุมะ (Kuma Bot)
// มาตรฐาน Component V2 (flags: 32768, Container type 17) 100%
// ===================================================

const { MessageFlags } = require("discord.js");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;

const DEFAULT_CURRENCY_EMOJI = "<:strawberryv2:1548976664090779650>";
const GIFT_EMOJI = "🛍️";
const WARNING_EMOJI = "<:warning_1:1562067612135981217>";
const SUCCESS_EMOJI = "🎉";
const INFO_EMOJI = "📦";

/**
 * แปลง emoji string ให้เป็น object ที่เข้ากันได้กับ Discord Select Menu
 * @param {string} emojiStr
 * @returns {object} { name, id?, animated? }
 */
function parseEmojiForDiscord(emojiStr, client = null) {
  const fallback = { id: "1548976664090779650", name: "strawberryv2", animated: false };
  if (!emojiStr || typeof emojiStr !== "string") {
    return fallback;
  }
  const trimmed = emojiStr.trim();
  if (!trimmed) return fallback;

  // 1. รองรับทั้งกรณีที่เป็น custom emoji ล้วน หรือมีข้อความต่อท้าย (เช่น "<:coin:123> เหรียญ")
  const customMatch = trimmed.match(/<(a)?:([a-zA-Z0-9_]+):([0-9]+)>/);
  if (customMatch) {
    const emojiId = customMatch[3];
    // ถ้ามี client และบอทไม่เห็นอิโมจินี้ในแคช (ถูกลบหรืออยู่คนละเซิร์ฟ) -> fallback
    if (client?.emojis?.cache && !client.emojis.cache.has(emojiId)) {
      return fallback;
    }
    return {
      name: customMatch[2],
      id: emojiId,
      animated: Boolean(customMatch[1]),
    };
  }

  // 2. ดึงเฉพาะ Unicode Emoji ตัวแรก (ป้องกันข้อความล้วน เช่น "แต้ม", "เหรียญ" ทำให้ Discord ตอบ COMPONENT_INVALID_EMOJI)
  const unicodeMatch = trimmed.match(/\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/u);
  if (unicodeMatch) {
    return { name: unicodeMatch[0] };
  }

  return fallback;
}

/**
 * สร้างชุดการ์ดหน้าร้านค้าไอเทม (Market Component V2)
 * รองรับการแบ่ง Chunk หากข้อความเกิน 3,500 ตัวอักษร หรือเกิน 25 ไอเทม
 * Chunk แรกจะมี Header (ยินดีต้อนรับ) ส่วน Chunk ถัดไปจะไม่มี Header
 * @param {object} guild
 * @param {Array} items รายการไอเทมทั้งหมดที่เปิดใช้งาน
 * @param {string} currencyEmoji สัญลักษณ์สกุลเงิน
 * @returns {Array<object>} Array ของ message payloads ที่ต้องส่ง
 */
function buildMarketPayloads(guild, items = [], currencyEmoji = DEFAULT_CURRENCY_EMOJI, bannerUrl = null) {
  const serverName = guild?.name || "Server";
  const totalItems = items.length;
  const strawberryEmoji = parseEmojiForDiscord(currencyEmoji || DEFAULT_CURRENCY_EMOJI, guild?.client || null);
  const safeBannerUrl =
    typeof bannerUrl === "string" && /^https?:\/\/\S+$/i.test(bannerUrl.trim())
      ? bannerUrl.trim()
      : null;

  if (totalItems === 0) {
    const emptyComponents = [];
    if (safeBannerUrl) {
      emptyComponents.push({
        type: 12,
        items: [
          {
            media: {
              url: safeBannerUrl,
            },
          },
        ],
      });
      emptyComponents.push({
        type: 14,
        spacing: 2,
      });
    }
    emptyComponents.push(
      {
        type: 10,
        content: `## <a:shoppingcart:1567249451477901465>︲__\` 𝖬𝖺𝗋𝗄𝖾𝗍 𝖨𝗍𝖾𝗆 ₊ ร้านค้าไอเทม 𓂃 \`__\n-# ยินดีต้อนร้อนเข้าสู่ร้านค้าของ **${serverName}** ที่นี่เรามีไอเทมมากมายให้คุณได้เลิอกซื้อ มากถึง **__0 ชิ้น__** <:cuteplant:1152834055528783872>`,
      },
      {
        type: 14,
        spacing: 2,
      },
      {
        type: 10,
        content: "*ขณะนี้ร้านค้ายังไม่มีไอเทมเปิดให้แลก กรุณารอทีมงานเปิดจำหน่ายนะครับ 🍃*",
      }
    );

    const emptyPayload = {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: emptyComponents,
        },
      ],
    };
    return [emptyPayload];
  }

  // 1. แบ่งรายการไอเทมเป็น Chunks (จำกัดความยาวไม่เกิน ~3,500 ตัวอักษร หรือ 25 ไอเทมต่อ 1 เมนู)
  const MAX_CHARS_PER_CHUNK = 3500;
  const MAX_ITEMS_PER_CHUNK = 25;
  const chunks = [];
  let currentChunk = [];
  let currentLength = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const itemNumber = i + 1;
    const stockText =
      item.stock === 0
        ? "❌ **สินค้าหมดสต็อก**"
        : item.stock > 0
        ? `**${item.stock.toLocaleString()} ชิ้น**`
        : "♾️ **ไม่จำกัด**";

    let reqLine = "";
    if (item.wins_required && item.wins_required > 0) {
      reqLine += `\n**\`[🏆]\`**  เงื่อนไข : ชนะมินิเกมอย่างน้อย **${item.wins_required.toLocaleString()}** ครั้ง`;
    }
    if (item.required_role_id) {
      reqLine += `\n**\`[🔒]\`**  ยศที่ต้องมี : <@&${item.required_role_id}>`;
    }

    const block =
      `### ไอเทม #${itemNumber}\n` +
      `**\`[🏷️]\`**  ชื่อไอเทม : **${item.name}**\n` +
      `**\`[💰]\`**  ราคาไอเทม : ${currencyEmoji} **${Number(item.points_cost).toLocaleString()}**\n` +
      `**\`[👑]\`**  ยศที่จะได้รับ : <@&${item.role_id}>\n` +
      `**\`[📦]\`**  ไอเทมคงเหลือ : ${stockText}` +
      reqLine;

    const blockLen = block.length + 2;

    if (
      currentChunk.length > 0 &&
      (currentLength + blockLen > MAX_CHARS_PER_CHUNK || currentChunk.length >= MAX_ITEMS_PER_CHUNK)
    ) {
      chunks.push(currentChunk);
      currentChunk = [];
      currentLength = 0;
    }

    currentChunk.push({ item, itemNumber, block });
    currentLength += blockLen;
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  // 2. สร้าง Payload สำหรับแต่ละ Chunk
  const payloads = chunks.map((chunk, chunkIndex) => {
    const containerComponents = [];

    // Header เฉพาะ Chunk แรกสุดเท่านั้น!
    if (chunkIndex === 0) {
      if (safeBannerUrl) {
        containerComponents.push({
          type: 12,
          items: [
            {
              media: {
                url: safeBannerUrl,
              },
            },
          ],
        });
        containerComponents.push({
          type: 14,
          spacing: 2,
        });
      }
      containerComponents.push({
        type: 10,
        content: `## <a:shoppingcart:1567249451477901465>︲__\` 𝖬𝖺𝗋𝗄𝖾𝗍 𝖨𝗍𝖾𝗆 ₊ ร้านค้าไอเทม 𓂃 \`__\n-# ยินดีต้อนร้อนเข้าสู่ร้านค้าของ **${serverName}** ที่นี่เรามีไอเทมมากมายให้คุณได้เลิอกซื้อ มากถึง **__${totalItems} ชิ้น__** <:cuteplant:1152834055528783872>`,
      });
      containerComponents.push({
        type: 14,
        spacing: 2,
      });
    }

    // Items Block
    const itemsContent = chunk.map((c) => c.block).join("\n");
    containerComponents.push({
      type: 10,
      content: itemsContent,
    });

    // Divider
    containerComponents.push({
      type: 14,
      divider: false,
    });

    // Select Menu สำหรับไอเทมใน Chunk นี้ (เอาชื่อไอเทมขึ้นบรรทัดหลักเพื่อให้อ่านง่าย)
    const options = chunk.map((c) => {
      const stockDesc =
        c.item.stock === 0
          ? "❌ สินค้าหมด"
          : c.item.stock > 0
          ? `เหลือ ${Number(c.item.stock).toLocaleString()} ชิ้น`
          : "ไม่จำกัด";
      return {
        label: `#${c.itemNumber} ${c.item.name}`.slice(0, 100),
        value: String(c.item.id),
        description: `💰 ${Number(c.item.points_cost).toLocaleString()} แต้ม • ${stockDesc}`.slice(0, 100),
        emoji: strawberryEmoji,
      };
    });

    containerComponents.push({
      type: 1,
      components: [
        {
          type: 3,
          custom_id: "item_store_select_redeem",
          placeholder: "🎁︲เลือกไอเทมที่ต้องการแลก",
          min_values: 1,
          max_values: 1,
          options: options,
        },
      ],
    });

    containerComponents.push({
      type: 14,
      spacing: 1,
      divider: false,
    });

    containerComponents.push({
      type: 1,
      components: [
        {
          type: 2,
          style: 2,
          custom_id: "item_store_check_points",
          label: "︲เช็กแต้มของฉัน",
          emoji: strawberryEmoji,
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
  });

  return payloads;
}

/**
 * สร้างการ์ดยืนยันการแลกยศ (Ephemeral Component V2)
 */
function buildItemRedeemConfirmPayload(guild, member, item, currentPoints, currencyEmoji = DEFAULT_CURRENCY_EMOJI, discountInfo = null) {
  const originalCost = Number(item.points_cost) || 0;
  const finalCost = discountInfo?.finalCost ?? originalCost;
  const avatarUrl =
    member?.displayAvatarURL?.({ extension: "png", size: 256, forceStatic: false }) ||
    member?.user?.displayAvatarURL?.({ extension: "png", size: 256, forceStatic: false }) ||
    "https://cdn.discordapp.com/embed/avatars/0.png";

  let costDisplay = `${currencyEmoji} **__-${finalCost.toLocaleString()}__**`;
  if (discountInfo && discountInfo.maxDiscount > 0) {
    const roleMention = discountInfo.discountRoleId ? `<@&${discountInfo.discountRoleId}>` : "ยศพิเศษ";
    costDisplay = `~~${originalCost.toLocaleString()}~~ ➔ ${currencyEmoji} **__-${finalCost.toLocaleString()}__** *(ลด **${discountInfo.maxDiscount}%** จาก ${roleMention})*`;
  }

  let extraText = "";
  if (typeof item.stock === "number" && item.stock > 0) {
    extraText += `\n  - สต็อกคงเหลือ︰**__${item.stock.toLocaleString()} ชิ้น__**`;
  }
  if (item.wins_required && item.wins_required > 0) {
    extraText += `\n  - เงื่อนไขชนะมินิเกม︰ผ่านแล้ว (อย่างน้อย ${item.wins_required} ครั้ง)`;
  }
  if (item.required_role_id) {
    extraText += `\n  - เงื่อนไขยศที่ต้องมี︰ผ่านแล้ว (<@&${item.required_role_id}>)`;
  }

  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              "## <a:shoppingcart:1567249451477901465>︲__` 𝖱𝖾𝖽𝖾𝖾𝗆 ₊ ยืนยันการแลกยศ 𓂃 `__\n" +
              "-# ลองเช็กข้อมูลให้เรียบร้อยก่อนกดยืนยัน ระบบจะหักแต้มและมอบยศทันทีครับ",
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
                  `- **__${item.name}__**\n` +
                  `  - บทบาทยศที่จะได้รับ︰<@&${item.role_id}>\n` +
                  `  - ตอนนี้คุณมีแต้ม︰${currencyEmoji} **__${currentPoints.toLocaleString()}__**\n` +
                  `  - ค่าใช้จ่าย︰${costDisplay}` +
                  extraText,
              },
            ],
            accessory: {
              type: 11,
              media: {
                url: avatarUrl,
              },
            },
          },
          {
            type: 14,
            divider: false,
          },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 3,
                label: "ยืนยันการแลกยศ",
                custom_id: `item_redeem_confirm:${item.id}`,
              },
              {
                type: 2,
                style: 4,
                label: "ยกเลิก",
                custom_id: "item_redeem_cancel",
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ดข้อมูลไอเทมสำหรับ /item info (Component V2)
 */
function buildItemInfoPayload(item, itemNumber = 1, redemptionCount = 0, currencyEmoji = DEFAULT_CURRENCY_EMOJI) {
  const stockText =
    item.stock === -1
      ? "👥 **ไม่จำกัดคน**"
      : item.stock === 0
      ? "❌ **สินค้าหมด (0 คน)**"
      : `👥 **${item.stock.toLocaleString()} คน**`;

  const statusText = item.is_active ? "🟢 เปิดให้แลกอยู่" : "🔴 ปิดการแลกชั่วคราว";
  const toggleLabel = item.is_active ? "ปิดการแลกชั่วคราว" : "เปิดให้แลก";

  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: "## <a:shoppingcart:1567249451477901465>︲__` 𝖨𝗍𝖾𝗆 𝗂𝗇𝖿𝗈 ₊ ข้อมูลไอเทม 𓂃 `__",
          },
          {
            type: 14,
            spacing: 2,
            divider: true,
          },
          {
            type: 10,
            content:
              `### ข้อมูลไอเทม #${itemNumber}\n` +
              `**\`[🏷️]\`** ​ ชื่อไอเทม︰**${item.name}**\n` +
              `**\`[💰]\`** ​ ราคาไอเทม︰${currencyEmoji} **${item.points_cost.toLocaleString()}**\n` +
              `**\`[👑]\`** ​ ยศที่จะได้รับ︰<@&${item.role_id}>\n` +
              `**\`[👥]\`** ​ สต็อกคงเหลือ︰${stockText}\n` +
              `**\`[📊]\`** ​ สถิติการแลก︰มีคนแลกไปแล้ว **${redemptionCount.toLocaleString()}** ครั้ง\n` +
              `**\`[⚙️]\`** ​ สถานะในไอเทม︰${statusText}`,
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
                style: 1,
                type: 2,
                custom_id: `item_info_quick_edit:${item.id}`,
                label: "︲แก้ไขข้อมูล",
                emoji: { id: "1573216098285912094", name: "kumapencil", animated: true },
              },
              {
                style: 4,
                type: 2,
                custom_id: `item_info_toggle_active:${item.id}`,
                label: toggleLabel,
              },
              {
                style: 4,
                type: 2,
                custom_id: `item_info_quick_delete:${item.id}`,
                label: "ลบไอเทม",
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ดยืนยันการลบไอเทมสำหรับ /item delete (Component V2)
 */
function buildItemDeleteConfirmPayload(item, itemNumber = 1, currencyEmoji = DEFAULT_CURRENCY_EMOJI) {
  const stockText =
    item.stock === -1
      ? "👥 **ไม่จำกัดคน**"
      : item.stock === 0
      ? "❌ **สินค้าหมด (0 คน)**"
      : `👥 **${item.stock.toLocaleString()} คน**`;

  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              "## ⚠️︲__` 𝖣𝖾𝗅𝖾𝗍𝖾 𝗂𝗍𝖾𝗆 ₊ ยืนยันการลบไอเทม 𓂃 `__\n" +
              "-# คุณแน่ใจหรือไม่ว่าต้องการลบไอเทมนี้ออกจากร้านค้าของเซิร์ฟเวอร์?",
          },
          {
            type: 14,
            spacing: 2,
          },
          {
            type: 10,
            content:
              `### รายละเอียดไอเทมที่จะลบ\n` +
              `**\`[🏷️]\`** ​ ชื่อไอเทม : **${item.name}**\n` +
              `**\`[💰]\`** ​ ราคาไอเทม : ${currencyEmoji} **${item.points_cost.toLocaleString()}**\n` +
              `**\`[👑]\`** ​ ยศที่จะได้รับ : <@&${item.role_id}>\n` +
              `**\`[👥]\`** ​ จำกัดการแลก : ${stockText}\n\n` +
              `> ⚠️ **คำเตือน:** เมื่อลบแล้ว สมาชิกจะไม่สามารถแลกไอเทมนี้ได้อีก ข้อมูลที่ลบจะไม่สามารถกู้คืนได้`,
          },
          {
            type: 14,
            divider: false,
          },
          {
            type: 1,
            components: [
              {
                style: 4, // Danger
                type: 2,
                custom_id: `item_delete_confirm:${item.id}`,
                label: "🗑️ ยืนยันการลบไอเทม",
              },
              {
                style: 2, // Secondary
                type: 2,
                custom_id: `item_delete_cancel:${item.id}`,
                label: "ยกเลิก",
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ดแจ้งลบไอเทมสำเร็จ (Component V2)
 */
function buildItemDeleteSuccessPayload(itemName) {
  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `## <:50121checkmark:1358584609087946867>︲__\` 𝖨𝗍𝖾𝗆 𝖽𝖾𝗅𝖾𝗍𝖾𝖽 𝗌𝗎𝖼𝖼𝖾𝗌𝗌𝖿𝗎𝗅𝗅𝗒 ₊ ลบไอเทมเรียบร้อย 𓂃 \`__\n` +
              `> ลบไอเทม **${itemName}** ออกจากร้านค้าของเซิร์ฟเวอร์เรียบร้อยแล้วครับ\n\n` +
              `-# หลังจากนั้นใช้คำสั่ง /รีเฟรช ร้านค้า เพื่อส่งข้อมูลไอเทมใหม่ขึ้นร้านค้าของเซิร์ฟเวอร์คุณ <:cuteplant:1152834055528783872>`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ด Interactive Field Dashboard สำหรับ /item edit
 */
function buildItemEditDashboardPayload(session, itemNumber = 1, currencyEmoji = DEFAULT_CURRENCY_EMOJI) {
  const stockText =
    session.stock === -1
      ? "👥 **ไม่จำกัดคน**"
      : session.stock === 0
      ? "❌ **สินค้าหมด (0 คน)**"
      : `👥 **${session.stock.toLocaleString()} คน**`;

  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              "## <a:kumapencil:1573216098285912094>︲__` 𝖤𝖽𝗂𝗍 𝗂𝗍𝖾𝗆 ₊ แก้ไขไอเทม 𓂃 `__\n" +
              "-# กดเลือกปุ่มด้านล่างเพื่อแก้ไขข้อมูลเฉพาะจุดที่ต้องการ แล้วกด 'บันทึกการแก้ไข'",
          },
          {
            type: 14,
            spacing: 2,
          },
          {
            type: 10,
            content:
              `### ข้อมูลไอเทม #${itemNumber}\n` +
              `**\`[✅]\`** ​ ชื่อไอเทม : **${session.name}**\n` +
              `**\`[✅]\`** ​ ราคาไอเทม : ${currencyEmoji} **${session.points.toLocaleString()}**\n` +
              `**\`[✅]\`** ​ ยศที่จะได้รับ : <@&${session.roleId}>\n` +
              `**\`[✅]\`** ​ จำกัดการแลก : ${stockText}`,
          },
          {
            type: 14,
            divider: false,
          },
          {
            type: 1,
            components: [
              {
                style: 2,
                type: 2,
                custom_id: `item_edit_field_name:${session.id}`,
                label: "✏️ ชื่อไอเทม",
              },
              {
                style: 2,
                type: 2,
                custom_id: `item_edit_field_points:${session.id}`,
                label: "💰 ราคาไอเทม",
              },
              {
                style: 2,
                type: 2,
                custom_id: `item_edit_field_role:${session.id}`,
                label: "👑 ยศที่จะได้รับ",
              },
              {
                style: 2,
                type: 2,
                custom_id: `item_edit_field_stock:${session.id}`,
                label: "👥 จำกัดการแลก",
              },
            ],
          },
          {
            type: 1,
            components: [
              {
                style: 3, // Success (Green)
                type: 2,
                custom_id: `item_edit_save:${session.id}`,
                label: "💾 บันทึกการแก้ไข",
              },
              {
                style: 2, // Secondary
                type: 2,
                custom_id: `item_edit_cancel:${session.id}`,
                label: "❌ ยกเลิก",
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ดแจ้งอัปเดตไอเทมสำเร็จ (Component V2)
 */
function buildItemEditSuccessPayload(session, itemNumber = 1, currencyEmoji = DEFAULT_CURRENCY_EMOJI) {
  const stockText =
    session.stock === -1
      ? "👥 **ไม่จำกัดคน**"
      : session.stock === 0
      ? "❌ **สินค้าหมด (0 คน)**"
      : `👥 **${session.stock.toLocaleString()} คน**`;

  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              "## <:50121checkmark:1358584609087946867>︲__` 𝖨𝗍𝖾𝗆 𝗎𝗉𝖽𝖺𝗍𝖾𝖽 𝗌𝗎𝖼𝖼𝖾𝗌𝗌𝖿𝗎𝗅𝗅𝗒 ₊ อัปเดตไอเทมเรียบร้อย 𓂃 `__\n" +
              "-# คุมะนำไอเทมนี้ไปอัปเดตหน้าร้านค้าให้แล้วนะครับ เธอจะได้ไม่ต้องเหนื่อยไปอัปเดตเอง!",
          },
          {
            type: 14,
            spacing: 2,
            divider: true,
          },
          {
            type: 10,
            content:
              `### ข้อมูลไอเทม #${itemNumber}\n` +
              `**\`[✅]\`** ​ ชื่อไอเทม︰**${session.name}**\n` +
              `**\`[✅]\`** ​ ราคาไอเทม︰${currencyEmoji} **${session.points.toLocaleString()}**\n` +
              `**\`[✅]\`** ​ ยศที่จะได้รับ︰<@&${session.roleId}>\n` +
              `**\`[✅]\`** ​ จำกัดการแลก︰${stockText}`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ดใบเสร็จส่งเข้า Log Channel เมื่อมีการแลกสำเร็จ
 */
function buildStoreReceiptPayload(member, item, remainingPoints, currencyEmoji = DEFAULT_CURRENCY_EMOJI, finalCost = null) {
  const spent = finalCost !== null && finalCost !== undefined ? finalCost : item.points_cost;
  const nowTs = Math.floor(Date.now() / 1000);
  const avatarUrl =
    member?.displayAvatarURL?.({ extension: "png", size: 256, forceStatic: false }) ||
    member?.user?.displayAvatarURL?.({ extension: "png", size: 256, forceStatic: false }) ||
    "https://cdn.discordapp.com/embed/avatars/0.png";

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: "## <a:567680package:1579471559234556034>︰__`𝖨𝗍𝖾𝗆 𝗉𝗎𝗋𝖼𝗁𝖺𝗌𝖾 𝗁𝗂𝗌𝗍𝗈𝗋𝗒 ₊ ประวัติการซื้อไอเทม 𓂃 `__",
          },
          {
            type: 14,
            spacing: 2,
          },
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `- ผู้แลกรางวัล︰<@${member.id}> — \`${member.id}\`\n` +
                  `- ไอเทมที่แลก︰**__${item.name}__**\n` +
                  `- บทบาทยศที่ได้รับ︰<@&${item.role_id}>\n` +
                  `- แต้มที่ใช้ไป︰${currencyEmoji} **__-${Number(spent).toLocaleString()}__**\n` +
                  `- แต้มคงเหลือปัจจุบัน︰${currencyEmoji} **__${Number(remainingPoints).toLocaleString()}__**\n` +
                  `- เวลาที่ทำรายการ︰<t:${nowTs}:F> <t:${nowTs}:R>`,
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
 * สร้างการ์ดแจ้งเตือนแลกยศสำเร็จ (Ephemeral Component V2)
 */
function buildRedeemSuccessPayload(member, item, newPoints, currencyEmoji = DEFAULT_CURRENCY_EMOJI, finalCost = null) {
  const spent = finalCost !== null && finalCost !== undefined ? finalCost : item.points_cost;
  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `## ${SUCCESS_EMOJI}︰\`แลกรับยศสำเร็จ!\`\n` +
              `- ขอแสดงความยินดีด้วยครับ! เธอได้รับบทบาทยศ **<@&${item.role_id}>** เรียบร้อยแล้ว\n` +
              `  - ไอเทม︰**__${item.name}__**\n` +
              `  - แต้มที่หัก︰${currencyEmoji} **__-${spent.toLocaleString()}__**\n` +
              `  - แต้มสะสมคงเหลือ︰${currencyEmoji} **__${newPoints.toLocaleString()}__**`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ด Error ทั่วไป (Component V2)
 */
function buildErrorPayload(title, description) {
  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## ${WARNING_EMOJI}︰\`${title}\`\n- ${description}`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ด Success ทั่วไป (Component V2)
 */
function buildSuccessPayload(title, description) {
  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## ${SUCCESS_EMOJI}︰\`${title}\`\n- ${description}`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ด Wizard สร้างไอเทม (/ไอเทม เพิ่ม)
 */
function buildItemCreateWizardPayload(step, session, currencyEmoji = DEFAULT_CURRENCY_EMOJI) {
  const name = session.name || "ไม่มีชื่อ";
  const hasPoints = Boolean(session.points && session.points > 0);
  const hasRole = Boolean(session.roleId);
  const effectiveStock = session.stock === undefined || session.stock === null ? -1 : session.stock;

  const pointsStr = hasPoints ? `${currencyEmoji} **${session.points.toLocaleString()}**` : "*ยังไม่ได้กำหนด*";
  const roleStr = hasRole ? `<@&${session.roleId}>` : "*ยังไม่ได้เลือก*";
  const stockStr =
    effectiveStock === -1
      ? "👥 **ไม่จำกัดคน**"
      : effectiveStock === 0
      ? "❌ **0 คน**"
      : `👥 **${effectiveStock.toLocaleString()} คน**`;

  const itemInfoContent =
    `### ข้อมูลไอเทม\n` +
    `**\`[✅]\`** ​ ชื่อไอเทม︰**${name}**\n` +
    `**\`[${hasPoints ? "✅" : "❌"}]\`** ​ ราคาไอเทม︰${pointsStr}\n` +
    `**\`[${hasRole ? "✅" : "❌"}]\`** ​ ยศที่จะได้รับ︰${roleStr}\n` +
    `**\`[✅]\`** ​ จำกัดการแลก︰${stockStr}`;

  const mainButtons = [
    {
      style: hasPoints ? 2 : 1,
      type: 2,
      custom_id: `item_wiz_price_stock:${session.id}`,
      label: hasPoints ? "︲แก้ราคา / สต็อก" : "︲กำหนดราคา & สต็อก",
      emoji: { id: "1578814796298723348", name: "508077ballotbox", animated: true },
    },
    {
      style: hasRole ? 2 : 1,
      type: 2,
      custom_id: `item_wiz_role:${session.id}`,
      label: hasRole ? "︲เปลี่ยนยศ" : "︲เลือกยศที่จะได้รับ",
      emoji: { id: "1578820772024164482", name: "293484crown", animated: true },
    },
    {
      style: 3, // Success / Green
      type: 2,
      custom_id: `item_wiz_confirm:${session.id}`,
      label: "ยืนยันสร้างไอเทม",
      disabled: !(hasPoints && hasRole),
    },
  ];

  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              "## <a:shoppingcart:1567249451477901465>︲__` 𝖠𝖽𝖽 𝗂𝗍𝖾𝗆 ₊ เพิ่มไอเทม 𓂃 `__\n" +
              "-# กำหนดราคาและเลือกยศให้ครบ แล้วกด **ยืนยันสร้างไอเทม** ได้ทันทีครับ",
          },
          {
            type: 14,
            spacing: 2,
            divider: true,
          },
          {
            type: 10,
            content: itemInfoContent,
          },
          {
            type: 14,
            spacing: 1,
            divider: false,
          },
          {
            type: 1,
            components: mainButtons,
          },
        ],
      },
    ],
  };
}

/**
 * สร้างการ์ดแจ้งเพิ่มไอเทมสำเร็จ (Component V2)
 */
function buildItemCreateSuccessPayload(session, itemNumber, currencyEmoji = DEFAULT_CURRENCY_EMOJI) {
  const name = session.name || "ไม่มีชื่อ";
  const pointsStr = session.points ? `${currencyEmoji} **${session.points.toLocaleString()}**` : "";
  const roleStr = session.roleId ? `<@&${session.roleId}>` : "";
  const stockStr =
    session.stock === undefined || session.stock === null || session.stock === -1
      ? "👥 **ไม่จำกัดคน**"
      : `👥 **${session.stock} คน**`;

  return {
    flags: FLAG_V2 | (MessageFlags.Ephemeral || 64),
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              "## <:50121checkmark:1358584609087946867>︲__` 𝖨𝗍𝖾𝗆 𝖺𝖽𝖽𝖾𝖽 𝗌𝗎𝖼𝖼𝖾𝗌𝗌𝖿𝗎𝗅𝗅𝗒 ₊ เพิ่มไอเทมเรียบร้อย 𓂃 `__\n" +
              "-# คุมะนำไอเทมนี้ไปอัปเดตหน้าร้านค้าให้แล้วนะครับ เธอจะได้ไม่ต้องเหนื่อยไปอัปเดตเอง!",
          },
          {
            type: 14,
            spacing: 2,
            divider: true,
          },
          {
            type: 10,
            content:
              `### ข้อมูลไอเทม #${itemNumber}\n` +
              `**\`[✅]\`** ​ ชื่อไอเทม︰**${name}**\n` +
              `**\`[✅]\`** ​ ราคาไอเทม︰${pointsStr}\n` +
              `**\`[✅]\`** ​ ยศที่จะได้รับ︰${roleStr}\n` +
              `**\`[✅]\`** ​ จำกัดการแลก︰${stockStr}`,
          },
        ],
      },
    ],
  };
}

/**
 * สร้าง RoleSelectMenu แบบซ่อนเพียวๆ (Ephemeral) ไม่ต้องมีข้อความประกอบ
 */
function buildItemRoleSelectPayload(sessionId, customIdOverride = null) {
  return {
    flags: MessageFlags.Ephemeral || 64,
    components: [
      {
        type: 1,
        components: [
          {
            type: 6, // RoleSelectMenu
            custom_id: customIdOverride || `item_wiz_select_role:${sessionId}`,
            placeholder: "เลือกยศ Discord ที่สมาชิกจะได้รับเมื่อแลก...",
            min_values: 1,
            max_values: 1,
          },
        ],
      },
    ],
  };
}

module.exports = {
  buildMarketPayloads,
  buildItemStoreShowPayload: buildMarketPayloads,
  buildItemRedeemConfirmPayload,
  buildItemInfoPayload,
  buildItemDeleteConfirmPayload,
  buildItemDeleteSuccessPayload,
  buildItemEditDashboardPayload,
  buildItemEditSuccessPayload,
  buildStoreReceiptPayload,
  buildRedeemSuccessPayload,
  buildErrorPayload,
  buildSuccessPayload,
  buildItemCreateWizardPayload,
  buildItemCreateSuccessPayload,
  buildItemRoleSelectPayload,
  parseEmojiForDiscord,
};
