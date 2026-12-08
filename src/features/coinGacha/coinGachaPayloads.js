// src/features/coinGacha/coinGachaPayloads.js
// ตัวสร้าง Component V2 JSON สำหรับระบบหมีโยนเหรียญ (คงโครงสร้างเดิม 100%)

const { MEDIA, CHANNELS, CUSTOM_IDS, FLAG_V2_PUBLIC, FLAG_V2_EPHEMERAL } = require("./coinGachaConfig");

const DEFAULT_REWARDS_TEXT =
  "### อัตราการออก 0.07%\n" +
  "1. <@&0> มูลค่า <:bankmoney:1567217849968234658> **__2,999 บาท__**\n" +
  "2. RoV <:couponrov:1570451865903046887> **__110 คูปอง__**\n" +
  "3. เงินรางวัล <:bankmoney:1567217849968234658> **__20 บาท__**\n" +
  "4. เหรียญสุ่มรางวัล <:GachaCoin_bearcafe:1292889186403090482> **__50 เหรียญ__**\n" +
  "5. <a:bearg20:1396016014197657700> **__น้ำยามหาเทพหมี__** (+1,000/วัน, +5,000 กระเป๋า 7 วัน)\n" +
  "### อัตราการออก 1%\n" +
  "1. ยศเปลี่ยนสีชื่อมูลค่า <:bankmoney:1567217849968234658> **__49 บาท__**\n" +
  "2. ห้องส่วนตัว 1 เดือน มูลค่า <:bankmoney:1567217849968234658> **__39 บาท__**\n" +
  "3. เหรียญสุ่มรางวัล <:GachaCoin_bearcafe:1292889186403090482> **__10 เหรียญ__**\n" +
  "4. <a:bearg24:1396016000251723846> **__น้ำยาหมีติดสปีด__** (+500/วัน, +2,000 กระเป๋า 5 วัน)\n" +
  "### อัตราการออก 45%\n" +
  "1. ยศตกแต่งแบบสุ่ม มูลค่า <:bankmoney:1567217849968234658> **__15 บาท__**\n" +
  "2. ห้องส่วนตัว 3 วัน \n" +
  "3. ห้องส่วนตัว 7 วัน \n" +
  "4. <a:rabbitdance:1578422653365133342> **__น้ำยากระต่ายดึบ ๆ__** (+150/วัน 1 วัน)\n" +
  "5. <a:bearg1:1396016097777422386> **__น้ำยาหมีเด้งก้น__** (+300/วัน 3 วัน)\n" +
  "6. <:bagpack_icon:1522154708200849449> **__น้ำยาขยายกระเป๋า__** (+1,500 กระเป๋า 7 วัน)";

/**
 * 1. แผงหน้าตู้สุ่มหลักสำหรับคำสั่ง /send-component options: ตู้สุ่มโยนเหรียญ (Coin Machine)
 */
function buildMainMachinePayload(rewardsContent = DEFAULT_REWARDS_TEXT) {
  return {
    flags: FLAG_V2_PUBLIC,
    components: [
      {
        type: 17,
        components: [
          {
            type: 12,
            items: [
              {
                media: {
                  url: MEDIA.MAIN_PANEL_IMAGE
                }
              }
            ]
          },
          {
            type: 10,
            content: "## <:bee20000:1256669436350562355>︲__` 𝖡𝖾𝖺𝗋 𝗀𝖺𝖼𝗁𝖺 ₊ โยนเหรียญสุ่มรางวัล 𓂃 `__\n-# มูลค่าของรางวัลที่ระบุเป็นเพียงมูลค่าประกอบการแสดงผล ไม่สามารถแลกเปลี่ยนหรือทดแทนเป็นเงินสดได้ <:cuteplant:1152834055528783872>"
          },
          {
            type: 14,
            spacing: 2,
            divider: true
          },
          {
            type: 10,
            content: rewardsContent || DEFAULT_REWARDS_TEXT
          },
          {
            type: 14,
            divider: false
          },
          {
            type: 1,
            components: [
              {
                style: 3,
                type: 2,
                custom_id: CUSTOM_IDS.ROLL,
                label: "︲โยนเหรียญสุ่มรางวัล",
                emoji: {
                  id: "1572475322165633124",
                  name: "flowingstar",
                  animated: true
                }
              },
              {
                style: 1,
                type: 2,
                custom_id: `${CUSTOM_IDS.HISTORY_PREFIX}1`,
                label: "︲กระเป๋า",
                emoji: {
                  id: "1572475350519259269",
                  name: "bearcase",
                  animated: true
                }
              },
              {
                style: 4,
                type: 2,
                custom_id: CUSTOM_IDS.EDIT_PANEL,
                label: "แก้ไข (เฉพาะทีมงาน)"
              }
            ]
          }
        ]
      },
      {
        type: 17,
        components: [
          {
            type: 10,
            content: "## <a:bearg23:1396016002818506754> ผู้สนับสนุนรางวัล:\n- หากต้องการสนับสนุนของรางวัลให้น้อง ๆ ติดต่อ <@944920660759707658> ผ่านแชทส่วนตัวได้เลยค่ะ ขอบคุณค่ะ *!*"
          },
          {
            type: 12,
            items: [
              {
                media: {
                  url: MEDIA.SPONSOR_BANNER_1
                }
              },
              {
                media: {
                  url: MEDIA.SPONSOR_BANNER_2
                }
              }
            ]
          }
        ]
      }
    ]
  };
}

/**
 * 1.5 การ์ดเลือกจำนวนการสุ่ม (แสดงเมื่อมีเหรียญ >= 5 เหรียญ)
 */
function buildRollModeSelectPayload(coins = 5) {
  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## <:GachaCoin_bearcafe:1292889186403090482>︲__\` เลือกรูปแบบการโยนเหรียญ \`__\n- คุณมีเหรียญคงเหลือ **${coins.toLocaleString()} เหรียญ**\n- สามารถเลือกสุ่มแบบ **1 ครั้ง** หรือ **5 ครั้งรวด** ได้เลยค่ะ`
          },
          {
            type: 14,
            spacing: 1,
            divider: false
          },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 3,
                custom_id: CUSTOM_IDS.ROLL_1,
                label: "︲สุ่ม 1 ครั้ง (1 เหรียญ)",
                emoji: {
                  id: "1572475322165633124",
                  name: "flowingstar",
                  animated: true
                }
              },
              {
                type: 2,
                style: 1,
                custom_id: CUSTOM_IDS.ROLL_5,
                label: "︲สุ่ม 5 ครั้ง (5 เหรียญ)",
                emoji: {
                  id: "1292889186403090482",
                  name: "GachaCoin_bearcafe",
                  animated: false
                }
              }
            ]
          }
        ]
      }
    ]
  };
}

/**
 * 2. แอนิเมชันกำลังสุ่มรางวัล (Animation Step)
 * @param {string} tier - god, epic, rare, common
 */
function buildRollingAnimationPayload(tier = "common") {
  const tierUrl = MEDIA.TIERS[tier.toLowerCase()] || MEDIA.TIERS.common;
  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [
      {
        type: 17,
        components: [
          {
            type: 12,
            items: [
              {
                media: {
                  url: tierUrl
                }
              }
            ]
          },
          {
            type: 10,
            content: "# <a:flowingstar:1572475322165633124>︲__` กำลังสุ่มรางวัล . . . `__"
          }
        ]
      }
    ]
  };
}

/**
 * 3. การ์ดแสดงผลลัพธ์ของรางวัล (Result Card)
 * @param {Object} params
 * @param {string} [params.userId] - Discord User ID
 * @param {string} params.rewardName - ชื่อของรางวัล
 * @param {string} params.rewardType - 'auto' หรือ 'manual'
 * @param {boolean} params.hasClaimedFirstTime - สมาชิกเคยรับแต้มครั้งแรกหรือไม่
 * @param {number|null} params.expiryTimestamp - Unix Timestamp วันหมดเขต (กรณี manual)
 * @param {string|null} params.fallbackNotice - ข้อความแจ้งเตือนกรณีแปลงยศเป็นแต้มสำรอง
 * @param {number} [params.remainingCoins=0] - จำนวนเหรียญคงเหลือ
 */
function buildResultPayload({ userId, rewardName, rewardType, hasClaimedFirstTime, expiryTimestamp, fallbackNotice, remainingCoins = 0 }) {
  const userMention = userId ? `<@${userId}>` : "คุณ";
  let contentText = `### ${userMention} ได้รับ ${rewardName}\n`;

  if (rewardType === "auto") {
    if (fallbackNotice) {
      contentText += `- ${fallbackNotice}\n`;
    } else {
      contentText += `- ระบบทำการเพิ่มของรางวัลให้คุณเรียบร้อยแล้วค่ะ\n`;
    }
  } else {
    // manual รับกับทีมงาน
    const expiryStr = expiryTimestamp ? `<t:${expiryTimestamp}:R>` : "1 เดือน";
    contentText += `- ติดต่อรับรางวัลผ่านห้อง <#${CHANNELS.STAFF_CLAIM}> ควรรับภายใน ${expiryStr}\n`;
  }

  const containerComponents = [];

  // หากยังไม่เคยรับแต้มครั้งแรก ให้เพิ่มข้อความแจ้งและแบนเนอร์ด้านล่าง
  if (!hasClaimedFirstTime) {
    contentText += `- แคปหน้านี้แล้วอวดที่ห้อง <#1524124134387224828> หลังจากนั้นจากนั้นแคปส่งที่ <#${CHANNELS.FIRST_TIME_CLAIM}> เพื่อรับรางวัล (ได้ครั้งเดียว)`;

    containerComponents.push(
      {
        type: 10,
        content: contentText
      },
      {
        type: 14,
        divider: false
      },
      {
        type: 12,
        items: [
          {
            media: {
              url: MEDIA.FIRST_TIME_BANNER
            }
          }
        ]
      }
    );
  } else {
    // หากเคยรับแต้มครั้งแรกแล้ว แสดงเฉพาะข้อความ ไม่แสดงแบนเนอร์
    containerComponents.push({
      type: 10,
      content: contentText.trim()
    });
  }

  // ปุ่มกดอีกครั้งตามจำนวนเหรียญคงเหลือ:
  // - 0 เหรียญ: ไม่แสดงปุ่ม
  // - 1–4 เหรียญ: แสดงปุ่มโยนอีกครั้ง (1 เหรียญ)
  // - >= 5 เหรียญ: แสดงปุ่มโยนอีกครั้ง (1 เหรียญ) และ (5 เหรียญ)
  if (remainingCoins > 0) {
    const repeatButtons = [
      {
        type: 2,
        style: 3,
        custom_id: CUSTOM_IDS.ROLL_AGAIN_1,
        label: "︲โยนอีกครั้ง (1 เหรียญ)",
        emoji: {
          id: "1572475322165633124",
          name: "flowingstar",
          animated: true
        }
      }
    ];
    if (remainingCoins >= 5) {
      repeatButtons.push({
        type: 2,
        style: 1,
        custom_id: CUSTOM_IDS.ROLL_AGAIN_5,
        label: "︲โยนอีกครั้ง (5 เหรียญ)",
        emoji: {
          id: "1292889186403090482",
          name: "GachaCoin_bearcafe",
          animated: false
        }
      });
    }

    containerComponents.push(
      {
        type: 14,
        spacing: 1,
        divider: false
      },
      {
        type: 1,
        components: repeatButtons
      }
    );
  }

  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [
      {
        type: 17,
        components: containerComponents
      }
    ]
  };
}

/**
 * 3.5 การ์ดแสดงผลลัพธ์แบบหลายครั้ง (Multi-Roll Result Card)
 */
function buildMultiResultPayload({ userId, rolls = [], hasClaimedFirstTime = true, summaryNotices = [], remainingCoins = 0 }) {
  const userMention = userId ? `<@${userId}>` : "คุณ";
  let contentText = `### ${userMention} โยนเหรียญทั้งหมด ${rolls.length} ครั้ง ได้รับรางวัลดังนี้:\n`;

  rolls.forEach((item, idx) => {
    const badge = item.reward_type === "manual"
      ? ` *(ติดต่อรับที่ <#${CHANNELS.STAFF_CLAIM}>)*`
      : "";
    contentText += `${idx + 1}. ${item.reward_name}${badge}\n`;
  });

  if (summaryNotices.length > 0) {
    contentText += `\n${summaryNotices.map((n) => `- ${n}`).join("\n")}\n`;
  }
  contentText += `\n- เหรียญคงเหลือ: **${remainingCoins.toLocaleString()} เหรียญ**\n`;

  const containerComponents = [];
  if (!hasClaimedFirstTime) {
    contentText += `- แคปหน้านี้แล้วอวดที่ห้อง <#1524124134387224828> หลังจากนั้นแคปส่งที่ <#${CHANNELS.FIRST_TIME_CLAIM}> เพื่อรับรางวัล (ได้ครั้งเดียว)`;
    containerComponents.push(
      { type: 10, content: contentText.trim() },
      { type: 14, divider: false },
      { type: 12, items: [{ media: { url: MEDIA.FIRST_TIME_BANNER } }] }
    );
  } else {
    containerComponents.push({ type: 10, content: contentText.trim() });
  }

  if (remainingCoins > 0) {
    const repeatButtons = [
      {
        type: 2,
        style: 3,
        custom_id: CUSTOM_IDS.ROLL_AGAIN_1,
        label: "︲โยนอีกครั้ง (1 เหรียญ)",
        emoji: {
          id: "1572475322165633124",
          name: "flowingstar",
          animated: true
        }
      }
    ];
    if (remainingCoins >= 5) {
      repeatButtons.push({
        type: 2,
        style: 1,
        custom_id: CUSTOM_IDS.ROLL_AGAIN_5,
        label: "︲โยนอีกครั้ง (5 เหรียญ)",
        emoji: {
          id: "1292889186403090482",
          name: "GachaCoin_bearcafe",
          animated: false
        }
      });
    }
    containerComponents.push(
      { type: 14, spacing: 1, divider: false },
      { type: 1, components: repeatButtons }
    );
  }

  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [{ type: 17, components: containerComponents }]
  };
}

/**
 * 4. การ์ดเช็กเหรียญ (Check Coin Card)
 * @param {number} coins - จำนวนเหรียญคงเหลือ
 * @param {string} avatarUrl - รูป Avatar ของผู้ใช้
 */
function buildCheckCoinPayload(coins = 0, avatarUrl) {
  const avatar = avatarUrl || "https://cdn.discordapp.com/embed/avatars/0.png";
  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## <:GachaCoin_bearcafe:1292889186403090482>︲__\` 𝖸𝗈𝗎𝗋 𝖼𝗈𝗂𝗇 ₊ เหรียญของคุณ = ${coins} 𓂃 \`__\n`
          },
          {
            type: 14,
            spacing: 2
          },
          {
            type: 9,
            components: [
              {
                type: 10,
                content: `### วิธีหาเหรียญง่าย ๆ:\n1. พิมพ์หรือลงห้องไหนก็ได้ ไม่กำหนดเวลา บอทจะทำการสุ่มเหรียญให้คุณ\n2. เมื่อได้รับเหรียญจะแจ้งเตือนผ่าน <#${CHANNELS.COIN_DROP_ALERT}> โดยคุณสามารถรับได้ **__5 เหรียญ / วัน__**`
              }
            ],
            accessory: {
              type: 11,
              media: {
                url: avatar
              }
            }
          }
        ]
      }
    ]
  };
}

/**
 * 5. การ์ดประวัติการสุ่ม (History Card)
 * @param {Array|Object} historyData - รายการประวัติ หรือ Object ที่มี pendingItems / claimedItems
 * @param {number} currentPage - หน้าปัจจุบัน
 * @param {number} totalPages - จำนวนหน้าทั้งหมด
 */
function buildHistoryPayload(historyData = [], currentPage = 1, totalPages = 1) {
  let pendingItems = [];
  let claimedItems = [];

  if (Array.isArray(historyData)) {
    pendingItems = historyData.filter((item) => item.reward_type === "manual" && !item.is_claimed);
    claimedItems = historyData.filter((item) => item.reward_type === "auto" || item.is_claimed);
  } else if (historyData && typeof historyData === "object") {
    pendingItems = historyData.pendingItems || [];
    claimedItems = historyData.claimedItems || [];
    if (historyData.currentPage) currentPage = historyData.currentPage;
    if (historyData.totalPages) totalPages = historyData.totalPages;
  }

  // 1. หัวข้อหลัก (Title Header)
  const containerComponents = [
    {
      type: 10,
      content: "## <a:bearcase:1572475350519259269>︲__` 𝖣𝗋𝖺𝗐 𝗁𝗂𝗌𝗍𝗈𝗋𝗒 ₊ รางวัลที่รอการรับ 𓂃 `__"
    },
    {
      type: 14,
      spacing: 2
    }
  ];

  // กรณีไม่มีรางวัลที่รอการรับ
  if (pendingItems.length === 0) {
    containerComponents.push({
      type: 10,
      content: "ยังไม่มีรางวัลที่รอการรับในระบบค่ะ 🍃"
    });
  } else {
    let pendingContent = "";
    pendingItems.forEach((item, index) => {
      const num = (currentPage - 1) * 15 + index + 1;
      const name = (item.history_name || item.reward_name || "ของรางวัล").slice(0, 80);
      const createdTs = Math.floor(new Date(item.created_at || Date.now()).getTime() / 1000);
      const expiryTs = item.expires_at
        ? Math.floor(new Date(item.expires_at).getTime() / 1000)
        : createdTs + 2592000;
      pendingContent += `\n${num}. __\`${name}\`__ — <t:${createdTs}:s> หมดเขตรับ <t:${expiryTs}:R>`;
    });

    containerComponents.push({
      type: 10,
      content: pendingContent
    });
  }

  // 5. แถบปุ่มเลื่อนหน้า (Pagination Controls ถ้ามีมากกว่า 1 หน้า)
  if (totalPages > 1) {
    const actionRowButtons = [];

    if (currentPage > 1) {
      actionRowButtons.push({
        type: 2,
        style: 2,
        custom_id: `${CUSTOM_IDS.HISTORY_PREFIX}${currentPage - 1}`,
        label: "◀ หน้าก่อนหน้า"
      });
    }

    actionRowButtons.push({
      type: 2,
      style: 2,
      disabled: true,
      custom_id: "coin_gacha_page_indicator",
      label: `หน้า ${currentPage} / ${totalPages}`
    });

    if (currentPage < totalPages) {
      actionRowButtons.push({
        type: 2,
        style: 2,
        custom_id: `${CUSTOM_IDS.HISTORY_PREFIX}${currentPage + 1}`,
        label: "หน้าถัดไป ▶"
      });
    }

    containerComponents.push({
      type: 14,
      spacing: 1,
      divider: false
    });

    containerComponents.push({
      type: 1,
      components: actionRowButtons
    });
  }

  return {
    flags: FLAG_V2_EPHEMERAL,
    components: [
      {
        type: 17,
        components: containerComponents
      }
    ]
  };
}

module.exports = {
  DEFAULT_REWARDS_TEXT,
  buildMainMachinePayload,
  buildRollModeSelectPayload,
  buildRollingAnimationPayload,
  buildResultPayload,
  buildMultiResultPayload,
  buildCheckCoinPayload,
  buildHistoryPayload
};
