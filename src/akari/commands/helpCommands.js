// ===================================================
// src/akari/commands/helpCommands.js
// ระบบแสดงคู่มือการใช้งานและคำสั่งทั้งหมดสำหรับ Kuma Bot (/help)
// รองรับ Discord Component V2 (Type 17 Container) ตามสไตล์ KUMA_COMPONENT_V2.md
// ===================================================

const { MessageFlags } = require("discord.js");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;

const BEAR_HEADER_EMOJI = "<a:bearface:1578424936374992998>";
const CUTE_PLANT_EMOJI = "<:cuteplant:1152834055528783872>";
const GIFT_EMOJI_ID = "1276130500410605609";
const DEV_STAR_EMOJI_ID = "1212856675053346897";

const BANNER_URL =
  "https://cdn.discordapp.com/attachments/1565840974737973428/1579484854075129988/kumaonDiscord.png?ex=6b180166&is=6b16afe6&hm=62a954c16afd5254a301dc0f4431de10d8800606058d5d28b6ea9914b508807b&";

const HELP_SLASH_COMMANDS = [
  {
    name: "คู่มือ",
    description: "ดูวิธีใช้งานและรายการคำสั่งทั้งหมดของน้องคุมะ 🧸",
  },
];

/**
 * สร้าง Discord Component V2 Payload สำหรับคำสั่ง /help
 */
function buildHelpPayload(client, guild = null) {
  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 12,
            items: [
              {
                media: {
                  url: BANNER_URL,
                },
              },
            ],
          },
          {
            type: 10,
            content:
              `## ${BEAR_HEADER_EMOJI}︲__\` 𝖧𝖾𝗅𝗉 ₊ คู่มือและคำสั่งทั้งหมด 𓂃 \`__\n` +
              `-# บอทคุมะ บอทมินิเกมอัตโนมัติ เพิ่มสีสันและความคึกคักให้กับเซิร์ฟเวอร์ของเธอ เล่นสนุกตลอด 24 ชั่วโมง โดยไม่ต้องคอยคุมห้อง ${CUTE_PLANT_EMOJI}`,
          },
          {
            type: 14,
            spacing: 2,
            divider: true,
          },
          {
            type: 10,
            content:
              "- **` 🎮 ระบบมินิเกม `** *!*\n" +
              "  - `/ติดตั้งเกม`︰เลือกเกมและสร้างหมวดหมู่/ห้องเล่นมินิเกมให้อัตโนมัติทันที\n" +
              "  - `/ตั้งค่าเกม`︰แผงควบคุมเปิด/ปิดเกม เลือกห้อง สร้างห้องอัตโนมัติ ปรับแต้ม สกุลเงิน คูลดาวน์ และรีเซ็ตโจทย์\n" +
              "  - `/ดูตัวอย่างเกม`︰ลองดูหน้าตาการ์ดมินิเกมแต่ละเกมก่อนเปิดใช้งานจริง\n\n" +
              "- **` 🏆 ระบบแต้ม จัดอันดับ & ร้านค้า `** *!*\n" +
              "  - `/แต้มของฉัน`︰เช็กแต้มสะสม อันดับ และสถิติชนะมินิเกมของเธอหรือเพื่อน\n" +
              "  - `/อันดับ`︰ดูตารางอันดับ Top 10 คนเก่งมินิเกมประจำเซิร์ฟเวอร์\n" +
              "  - `/จัดการแต้ม`︰เพิ่ม ลด หรือตั้งค่าแต้มมินิเกมให้สมาชิก (สำหรับแอดมิน)\n" +
              "  - `/ไอเทม เพิ่ม|แก้ไข|ข้อมูล|ลบ|ห้องใบเสร็จ`︰จัดการไอเทมแลกยศและห้องส่งใบเสร็จ\n" +
              "  - `/เปิด ร้านค้า` · `/รีเฟรช ร้านค้า`︰ส่งและอัปเดตหน้าร้านค้าแลกยศในเซิร์ฟเวอร์\n\n" +
              "- **` 👋 ระบบต้อนรับ & คอมมูนิตี้ `** *!*\n" +
              "  - `/ตั้งค่า ต้อนรับ` · `/ตั้งค่า อำลา`︰ตั้งค่าข้อความต้อนรับและอำลาสมาชิกใหม่\n" +
              "  - `/ขอกำลังใจ`︰สุ่มรับข้อความฮีลใจและพลังบวกจากเพื่อน ๆ ในคอมมูนิตี้\n" +
              "  - `/คู่มือ`︰ดูคู่มือและรายการคำสั่งทั้งหมดของคุมะ",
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
                type: 2,
                style: 5,
                label: "︲เข้าร่วมเซิร์ฟเวอร์บอท",
                emoji: {
                  id: "1566469689188556821",
                  name: "discordclyde",
                  animated: false,
                },
                url: "https://discord.gg/EHHybsbHxD",
              },
              {
                type: 2,
                style: 5,
                label: "︲โปรโมตดิสคอร์ด (𝐅𝐑𝐄𝐄)",
                emoji: {
                  id: "1569807842242728026",
                  name: "391906fire",
                  animated: true,
                },
                url: "https://bearcafe4commu.vercel.app/",
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * จัดการคำสั่ง /help
 */
async function handleHelpCommand(interaction, client) {
  const payload = buildHelpPayload(client, interaction.guild);
  if (interaction.deferred || interaction.replied) {
    return await interaction.editReply(payload);
  } else {
    return await interaction.reply(payload);
  }
}

module.exports = {
  HELP_SLASH_COMMANDS,
  buildHelpPayload,
  handleHelpCommand,
};
