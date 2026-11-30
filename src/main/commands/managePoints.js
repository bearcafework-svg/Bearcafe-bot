// src/main/commands/managePoints.js
// ระบบจัดการแต้ม (Points), เค้ก (Cakes) และเหรียญกาชา (gacha_coins) ในตาราง user_points บน Supabase 2
// สิทธิ์: Server Owner, Bot Owner หรือทีมงานยศที่ได้รับอนุญาต
// การแสดงผล: Component 1 & 2 เป็น Ephemeral ส่วน Component 3 ส่งลงห้องปัจจุบันแบบสาธารณะ

const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require("discord.js");
const { createClient } = require("@supabase/supabase-js");
const {
  registerCommand,
  registerSelectMenu,
  registerButton,
  registerModal,
} = require("../interactions/router");
const { addPointsWithCap, withUserPointLock } = require("../utils/pointManager");

const FLAG_V2 = 32768;
const FLAG_EPHEMERAL = 64;

const SELECT_TYPE_PREFIX = "p_374520426799304705";
const BTN_ADD_PREFIX = "p_374521503808491522";
const BTN_REMOVE_PREFIX = "p_374521728514134019";
const MODAL_AMOUNT_PREFIX = "mp_modal";

const TYPE_MAP = {
  "6ff7wiJK49": {
    key: "point",
    label: "แต้มกิจกรรม",
    emojiText: "<:strawberryv2:1520439075100688614>",
    emojiObj: { id: "1520439075100688614", name: "strawberryv2", animated: false },
    unit: "แต้ม",
  },
  "HOCSEvImGX": {
    key: "cake",
    label: "เค้ก",
    emojiText: "<:cake_point:1522152896035033098>",
    emojiObj: { id: "1522152896035033098", name: "cake_point", animated: false },
    unit: "ชิ้น",
  },
  "0TgB062mEw": {
    key: "gacha_coin",
    label: "เหรียญ",
    emojiText: "<:GachaCoin_bearcafe:1292889186403090482>",
    emojiObj: { id: "1292889186403090482", name: "GachaCoin_bearcafe", animated: false },
    unit: "เหรียญ",
  },
};

const SUPABASE_2_URL =
  process.env.POINTS_SUPABASE_URL ||
  process.env.HEALJAI_SUPABASE_URL ||
  process.env.SUPABASE_URL ||
  "https://fqzhcpzxdlnvhvlqspgc.supabase.co";

const SUPABASE_2_KEY =
  process.env.POINTS_SUPABASE_SERVICE_ROLE_KEY ||
  process.env.HEALJAI_SUPABASE_SERVICE_ROLE_KEY ||
  process.env.SUPABASE_SERVICE_ROLE_KEY;

let supabase2Instance = null;
function getSupabase2Client() {
  if (!supabase2Instance) {
    supabase2Instance = createClient(SUPABASE_2_URL, SUPABASE_2_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
  }
  return supabase2Instance;
}

const ALLOWED_STAFF_ROLE_IDS = [
  "1144697989986791576",
  "1144698080239829092",
];

/**
 * ตรวจสอบสิทธิ์ว่ามีสิทธิ์จัดการแต้มหรือไม่ (Owner หรือ Staff ยศที่กำหนด)
 */
function canManagePoints(interaction) {
  const userId = interaction.user?.id;
  if (!userId) return false;

  const botOwnerId = process.env.OWNER_ID || "944920660759707658";
  const guildOwnerId = interaction.guild?.ownerId;

  if (userId === botOwnerId || (Boolean(guildOwnerId) && userId === guildOwnerId)) {
    return true;
  }

  const member = interaction.member;
  if (member?.roles) {
    if (member.roles.cache && typeof member.roles.cache.some === "function") {
      if (member.roles.cache.some((r) => ALLOWED_STAFF_ROLE_IDS.includes(r.id))) return true;
    } else if (Array.isArray(member.roles)) {
      if (member.roles.some((rId) => ALLOWED_STAFF_ROLE_IDS.includes(rId))) return true;
    }
  }

  return false;
}

function buildWalletContainer(targetUser, rowData, selectedTypeValue = null) {
  const username = targetUser?.displayName || targetUser?.username || "สมาชิก";
  const userId = targetUser?.id || "0";
  const avatarUrl =
    targetUser?.displayAvatarURL?.({ extension: "png", size: 256 }) ||
    "https://cdn.discordapp.com/embed/avatars/0.png";

  const currentPoints = Number(rowData?.points || 0).toLocaleString("en-US");
  const currentCakes = Number(rowData?.cakes || 0).toLocaleString("en-US");
  const currentCoins = Number(rowData?.gacha_coins || 0).toLocaleString("en-US");

  const options = Object.entries(TYPE_MAP).map(([value, info]) => ({
    label: info.label,
    value,
    emoji: info.emojiObj,
    default: selectedTypeValue === value,
  }));

  return {
    type: 17,
    components: [
      {
        type: 9,
        components: [
          {
            type: 10,
            content:
              `- **\` 💼 กระเป๋าของ ${username} \`** *!*\n` +
              `  - <:bee20000:1256669436350562355>︰<@${userId}>\n` +
              `  - <:strawberryv2:1520439075100688614>︰แต้มปัจจุบัน \`${currentPoints}\`\n` +
              `  - <:cake_point:1522152896035033098>︰เค้กปัจจุบัน \`${currentCakes}\`\n` +
              `  - <:GachaCoin_bearcafe:1292889186403090482>︰เหรียญปัจจุบัน \`${currentCoins}\``,
          },
        ],
        accessory: {
          type: 11,
          media: { url: avatarUrl },
        },
      },
      {
        type: 14,
        spacing: 2,
      },
      {
        type: 1,
        components: [
          {
            type: 3,
            custom_id: `${SELECT_TYPE_PREFIX}:${userId}`,
            options,
            min_values: 1,
            max_values: 1,
            placeholder: "✏️︲จัดการแต้มของสมาชิก . . .",
          },
        ],
      },
    ],
  };
}

function buildActionContainer(targetUserId, typeValue) {
  const typeInfo = TYPE_MAP[typeValue];
  return {
    type: 17,
    components: [
      {
        type: 10,
        content: `### ${typeInfo.emojiText}︲${typeInfo.label}:`,
      },
      {
        type: 1,
        components: [
          {
            style: 2,
            type: 2,
            custom_id: `${BTN_ADD_PREFIX}:${targetUserId}:${typeValue}`,
            label: "เพิ่ม (add)",
            emoji: { name: "⬆️" },
          },
          {
            style: 2,
            type: 2,
            custom_id: `${BTN_REMOVE_PREFIX}:${targetUserId}:${typeValue}`,
            label: "ลด (remove)",
            emoji: { name: "⬇️" },
          },
        ],
      },
    ],
  };
}

function buildResultContainer({ targetUserId, typeInfo, oldVal, changeText, newVal, operatorId }) {
  return {
    type: 17,
    components: [
      {
        type: 10,
        content: "## :open_file_folder:︲__` 𝖬𝖺𝗇𝖺𝗀𝖾 𝗉𝗈𝗂𝗇𝗍𝗌 ₊ จัดการแต้มสำเร็จ 𓂃 `__\n",
      },
      {
        type: 14,
        spacing: 2,
      },
      {
        type: 10,
        content:
          `- **\`👤 สมาชิก\`**︰<@${targetUserId}>\n` +
          `- **\`🏷️ รายการ\`**︰${typeInfo.emojiText} ${typeInfo.label}\n` +
          `- **\`📊 ยอดเดิม\`**︰${oldVal.toLocaleString("en-US")} ${typeInfo.unit}\n` +
          `- **\`🔄 การปรับปรุง\`**︰${changeText} ${typeInfo.unit}\n` +
          `- **\`✨ ยอดคงเหลือใหม่\`**︰${newVal.toLocaleString("en-US")} ${typeInfo.unit}\n` +
          `- **\`👑 ผู้ดำเนินการ\`**︰<@${operatorId}>`,
      },
    ],
  };
}

async function fetchUserPointsRow(supabase, userId) {
  const { data, error } = await supabase
    .from("user_points")
    .select("discord_id, points, cakes, gacha_coins")
    .eq("discord_id", userId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  return data || { discord_id: userId, points: 0, cakes: 0, gacha_coins: 0 };
}

/**
 * ติดตั้งระบบจัดการแต้ม
 * @param {import("discord.js").Client} client 
 */
function setupManagePoints(client) {
  // 1. Slash Command: /จัดการแต้ม user:@สมาชิก
  registerCommand("จัดการแต้ม", async (interaction) => {
    if (!canManagePoints(interaction)) {
      return interaction.reply({
        content: "❌ ขออภัยค่ะ เฉพาะ **Server Owner** หรือ **ทีมงานที่ได้รับอนุญาต** เท่านั้นที่สามารถใช้คำสั่งนี้ได้",
        flags: FLAG_EPHEMERAL,
      });
    }

    try {
      await interaction.deferReply({ flags: FLAG_V2 | FLAG_EPHEMERAL });
    } catch {
      return;
    }

    const targetUser = interaction.options.getUser("user");
    if (!targetUser) {
      return interaction.editReply({
        flags: FLAG_V2,
        components: [{ type: 17, components: [{ type: 10, content: "⚠️ กรุณาระบุสมาชิกที่ต้องการจัดการค่ะ" }] }],
      }).catch(() => {});
    }

    const supabase = getSupabase2Client();
    if (!supabase) {
      return interaction.editReply({
        flags: FLAG_V2,
        components: [{ type: 17, components: [{ type: 10, content: "❌ ไม่สามารถเชื่อมต่อฐานข้อมูล Supabase 2 ได้" }] }],
      }).catch(() => {});
    }

    try {
      const targetMember =
        interaction.guild?.members.cache.get(targetUser.id) ||
        (await interaction.guild?.members.fetch(targetUser.id).catch(() => null));
      const displayTarget = targetMember || targetUser;

      const row = await fetchUserPointsRow(supabase, targetUser.id);
      const container1 = buildWalletContainer(displayTarget, row);

      await interaction.editReply({
        flags: FLAG_V2,
        components: [container1],
      });
    } catch (err) {
      console.error("[managePoints] Command error:", err.message);
      await interaction.editReply({
        flags: FLAG_V2,
        components: [{ type: 17, components: [{ type: 10, content: `❌ เกิดข้อผิดพลาดในการโหลดข้อมูล: ${err.message}` }] }],
      }).catch(() => {});
    }
  });

  // 2. Select Menu: เลือกประเภท (แต้มกิจกรรม / เค้ก / เหรียญ)
  registerSelectMenu(`${SELECT_TYPE_PREFIX}:`, async (interaction) => {
    if (!canManagePoints(interaction)) {
      return interaction.reply({
        content: "❌ ขออภัยค่ะ เฉพาะ **Server Owner** หรือ **ทีมงานที่ได้รับอนุญาต** เท่านั้นที่สามารถใช้งานได้",
        flags: FLAG_EPHEMERAL,
      });
    }

    const targetUserId = interaction.customId.split(":")[1];
    const typeValue = interaction.values?.[0];
    if (!targetUserId || !TYPE_MAP[typeValue]) {
      return interaction.reply({ content: "⚠️ ข้อมูลตัวเลือกไม่ถูกต้องค่ะ", flags: FLAG_EPHEMERAL });
    }

    try {
      await interaction.deferUpdate();
    } catch {
      return;
    }

    const supabase = getSupabase2Client();
    if (!supabase) return;

    try {
      const targetMember =
        interaction.guild?.members.cache.get(targetUserId) ||
        (await interaction.guild?.members.fetch(targetUserId).catch(() => null));
      const targetUser = targetMember || (await client.users.fetch(targetUserId).catch(() => ({ id: targetUserId })));

      const row = await fetchUserPointsRow(supabase, targetUserId);
      const container1 = buildWalletContainer(targetUser, row, typeValue);
      const container2 = buildActionContainer(targetUserId, typeValue);

      await interaction.editReply({
        flags: FLAG_V2,
        components: [container1, container2],
      });
    } catch (err) {
      console.error("[managePoints] Select error:", err.message);
    }
  });

  // 3. Button: ⬆️ เพิ่ม (add) / ⬇️ ลด (remove) -> เปิด Modal
  const handleActionButton = async (interaction, action) => {
    if (!canManagePoints(interaction)) {
      return interaction.reply({
        content: "❌ ขออภัยค่ะ เฉพาะ **Server Owner** หรือ **ทีมงานที่ได้รับอนุญาต** เท่านั้นที่สามารถใช้งานได้",
        flags: FLAG_EPHEMERAL,
      });
    }

    const [, targetUserId, typeValue] = interaction.customId.split(":");
    const typeInfo = TYPE_MAP[typeValue];
    if (!targetUserId || !typeInfo) {
      return interaction.reply({ content: "⚠️ ข้อมูลปุ่มไม่ถูกต้องค่ะ", flags: FLAG_EPHEMERAL });
    }

    const actionText = action === "add" ? "เพิ่ม" : "ลด";
    const modal = new ModalBuilder()
      .setCustomId(`${MODAL_AMOUNT_PREFIX}:${action}:${targetUserId}:${typeValue}`)
      .setTitle(`${actionText}${typeInfo.label} (${typeInfo.unit})`);

    const amountInput = new TextInputBuilder()
      .setCustomId("amount_input")
      .setLabel(`จำนวนที่ต้องการ${actionText} (${typeInfo.unit})`)
      .setStyle(TextInputStyle.Short)
      .setPlaceholder("ระบุตัวเลขจำนวนเต็มบวก เช่น 100")
      .setMinLength(1)
      .setMaxLength(10)
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(amountInput));
    await interaction.showModal(modal);
  };

  registerButton(`${BTN_ADD_PREFIX}:`, (interaction) => handleActionButton(interaction, "add"));
  registerButton(`${BTN_REMOVE_PREFIX}:`, (interaction) => handleActionButton(interaction, "remove"));

  // 4. Modal Submit: อัปเดต DB -> อัปเดต Component 1, 2 (ซ่อน) -> ส่ง Component 3 ลงห้อง (สาธารณะ)
  registerModal(`${MODAL_AMOUNT_PREFIX}:`, async (interaction) => {
    if (!canManagePoints(interaction)) {
      return interaction.reply({
        content: "❌ ขออภัยค่ะ เฉพาะ **Server Owner** หรือ **ทีมงานที่ได้รับอนุญาต** เท่านั้นที่สามารถใช้งานได้",
        flags: FLAG_EPHEMERAL,
      });
    }

    const [, action, targetUserId, typeValue] = interaction.customId.split(":");
    const typeInfo = TYPE_MAP[typeValue];
    if (!targetUserId || !typeInfo || (action !== "add" && action !== "remove")) {
      return interaction.reply({ content: "⚠️ ข้อมูลฟอร์มไม่ถูกต้องค่ะ", flags: FLAG_EPHEMERAL });
    }

    const rawAmount = interaction.fields.getTextInputValue("amount_input")?.trim();
    if (!/^\d+$/.test(rawAmount)) {
      return interaction.reply({
        content: "⚠️ กรุณาระบุจำนวนเป็นตัวเลขจำนวนเต็มบวกเท่านั้นค่ะ (เช่น 100)",
        flags: FLAG_EPHEMERAL,
      });
    }

    const amount = Number.parseInt(rawAmount, 10);
    if (!Number.isInteger(amount) || amount <= 0) {
      return interaction.reply({
        content: "⚠️ จำนวนต้องมากกว่า 0 ค่ะ",
        flags: FLAG_EPHEMERAL,
      });
    }

    try {
      await interaction.deferUpdate();
    } catch {
      return;
    }

    const supabase = getSupabase2Client();
    if (!supabase) {
      return interaction.followUp({ content: "❌ ไม่สามารถเชื่อมต่อฐานข้อมูล Supabase 2 ได้", flags: FLAG_EPHEMERAL }).catch(() => {});
    }

    try {
      const targetMember =
        interaction.guild?.members.cache.get(targetUserId) ||
        (await interaction.guild?.members.fetch(targetUserId).catch(() => null));
      const targetUser = targetMember || (await client.users.fetch(targetUserId).catch(() => ({ id: targetUserId })));

      const result = await withUserPointLock(targetUserId, async () => {
        const row = await fetchUserPointsRow(supabase, targetUserId);
        const currentPoints = Number(row.points || 0);
        const currentCakes = Number(row.cakes || 0);
        const currentCoins = Number(row.gacha_coins || 0);

        let newPoints = currentPoints;
        let newCakes = currentCakes;
        let newCoins = currentCoins;
        let changeText = "";
        let oldVal = 0;
        let newVal = 0;

        if (typeInfo.key === "point") {
          oldVal = currentPoints;
          if (action === "add") {
            const pointRes = await addPointsWithCap(supabase, targetMember, targetUserId, amount, {
              ignoreDailyCap: true,
              allowOverflowExceedCap: true,
            });
            newPoints = pointRes.points;
            newVal = newPoints;
            changeText = `+${amount.toLocaleString("en-US")}`;
            if (pointRes.toOverflow > 0) {
              changeText += ` (เข้ากระเป๋า ${pointRes.toWallet.toLocaleString("en-US")}, เข้าแต้มส่วนเกิน ${pointRes.toOverflow.toLocaleString("en-US")})`;
            }
          } else {
            newPoints = Math.max(0, currentPoints - amount);
            newVal = newPoints;
            changeText = `-${amount.toLocaleString("en-US")}`;
            const { error: upsertErr } = await supabase
              .from("user_points")
              .upsert(
                {
                  discord_id: targetUserId,
                  points: newPoints,
                  cakes: newCakes,
                  gacha_coins: newCoins,
                  updated_at: new Date().toISOString(),
                },
                { onConflict: "discord_id" }
              );
            if (upsertErr) throw new Error(upsertErr.message);
          }
        } else if (typeInfo.key === "cake") {
          oldVal = currentCakes;
          newCakes = action === "add" ? currentCakes + amount : Math.max(0, currentCakes - amount);
          newVal = newCakes;
          changeText = `${action === "add" ? "+" : "-"}${amount.toLocaleString("en-US")}`;
          const { error: upsertErr } = await supabase
            .from("user_points")
            .upsert(
              {
                discord_id: targetUserId,
                points: newPoints,
                cakes: newCakes,
                gacha_coins: newCoins,
                updated_at: new Date().toISOString(),
              },
              { onConflict: "discord_id" }
            );
          if (upsertErr) throw new Error(upsertErr.message);
        } else {
          oldVal = currentCoins;
          newCoins = action === "add" ? currentCoins + amount : Math.max(0, currentCoins - amount);
          newVal = newCoins;
          changeText = `${action === "add" ? "+" : "-"}${amount.toLocaleString("en-US")}`;
          const { error: upsertErr } = await supabase
            .from("user_points")
            .upsert(
              {
                discord_id: targetUserId,
                points: newPoints,
                cakes: newCakes,
                gacha_coins: newCoins,
                updated_at: new Date().toISOString(),
              },
              { onConflict: "discord_id" }
            );
          if (upsertErr) throw new Error(upsertErr.message);
        }

        return {
          row: { points: newPoints, cakes: newCakes, gacha_coins: newCoins },
          oldVal,
          newVal,
          changeText,
        };
      });

      // อัปเดต Component 1 & 2 (หน้าต่าง Ephemeral ของทีมงาน) ด้วยยอดใหม่ล่าสุด
      const container1 = buildWalletContainer(targetUser, result.row, typeValue);
      const container2 = buildActionContainer(targetUserId, typeValue);
      await interaction.editReply({
        flags: FLAG_V2,
        components: [container1, container2],
      }).catch(() => {});

      // ส่ง Component 3 ลงห้องปัจจุบันแบบสาธารณะ (ไม่ซ่อน)
      const container3 = buildResultContainer({
        targetUserId,
        typeInfo,
        oldVal: result.oldVal,
        changeText: result.changeText,
        newVal: result.newVal,
        operatorId: interaction.user.id,
      });

      if (interaction.channel && typeof interaction.channel.send === "function") {
        await interaction.channel
          .send({
            flags: FLAG_V2,
            components: [container3],
          })
          .catch(async (sendErr) => {
            console.warn("[managePoints] Failed to send public result to channel:", sendErr.message);
            await interaction.followUp({
              flags: FLAG_V2 | FLAG_EPHEMERAL,
              components: [container3],
            }).catch(() => {});
          });
      }

      console.log(
        `[managePoints] 👑 User ${interaction.user.tag || interaction.user.id} ${action} ${amount} ${typeInfo.key} for ${targetUserId} (${result.oldVal} -> ${result.newVal})`
      );
    } catch (err) {
      console.error("[managePoints] Modal submit error:", err.message);
      await interaction.followUp({
        content: `❌ เกิดข้อผิดพลาดในการบันทึกข้อมูล: ${err.message}`,
        flags: FLAG_EPHEMERAL,
      }).catch(() => {});
    }
  });

  console.log("[managePoints] ✅ ลงทะเบียนคำสั่ง /จัดการแต้ม (Component V2 Panel) เรียบร้อย");
}

module.exports = { setupManagePoints };
