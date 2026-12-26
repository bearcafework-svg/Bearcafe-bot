// src/commands/kumaSlashCommands.js
// รวมคำสั่ง Slash Commands ทั้งหมดของบอทคุมะ (Kuma Bot / Akari)

const { PermissionFlagsBits, ChannelType } = require("discord.js");
const { POINTS_SLASH_COMMANDS } = require("../akari/commands/pointsCommands");
const { HELP_SLASH_COMMANDS } = require("../akari/commands/helpCommands");
const { PREVIEW_SLASH_COMMANDS } = require("../akari/commands/previewCommands");
const { SET_SLASH_COMMAND, WELCOME_ALLOWED_GUILD_ID } = require("../akari/services/memberWelcomeService");

const KUMA_GAME_NAMES = {
  1: "🎮︲เติมคำศัพท์-ไทย",
  2: "🎮︲เติมคำศัพท์-อังกฤษ",
  3: "🎲︲สุ่มโจทย์คณิต",
  4: "💡︲ทายคำจากคำใบ้",
  5: "🔊︲ฟังเสียงตอบ-อังกฤษ",
  6: "✏️︲พิมพ์ตามคำ-ไทย",
  7: "✏️︲พิมพ์ตามคำ-อังกฤษ",
  8: "🔤︲ทายคำแปล-อังกฤษ",
  9: "🔤︲ทายคำแปล-ไทย",
  10: "🔀︲เกมต่อคำ",
  11: "🔊︲ฟังเสียงตอบ-ไทย",
  12: "⚖️︲จริงหรือเท็จ",
  13: "🧩︲เรียงประโยค-อังกฤษ",
  15: "🚩︲ทายธงประเทศ",
  16: "🔢︲นับจำนวนอีโมจิ",
  17: "🧮︲แก้สมการ & ลำดับคณิต",
  18: "📜︲สำนวนไทย & สุภาษิต",
  19: "📍︲ทายจังหวัดไทย",
  20: "🎨︲ทายสีจากการผสม",
};

const AKARI_GAME_NAMES = KUMA_GAME_NAMES;

const TEMPORARY_DISABLED_GAME_IDS = [1, 2];

// ==============================================================================
// 🐻 KUMA BOT GLOBAL SLASH COMMANDS
// ==============================================================================
const KUMA_SLASH_COMMANDS = [
  // 1. /ติดตั้งเกม (setup-games)
  {
    name: "ติดตั้งเกม",
    description: "สร้างหมวดหมู่และห้องเล่นมินิเกมให้อัตโนมัติ พร้อมเล่นทันที 🎮",
    dm_permission: false,
    default_member_permissions: PermissionFlagsBits.ManageChannels.toString(),
  },

  // 2. /ตั้งค่าเกม (setting-games)
  {
    name: "ตั้งค่าเกม",
    description: "แผงควบคุมเปิด/ปิดเกม รีเซ็ตโจทย์ ปรับแต้ม สกุลเงิน และคูลดาวน์",
    dm_permission: false,
    default_member_permissions: PermissionFlagsBits.ManageChannels.toString(),
  },

  // 3. ระบบคะแนน (/แต้มของฉัน, /อันดับ, /จัดการแต้ม)
  ...POINTS_SLASH_COMMANDS.map((c) => ({ dm_permission: false, ...c })),

  // 6. /คู่มือ & /ดูตัวอย่างเกม
  ...HELP_SLASH_COMMANDS,
  ...PREVIEW_SLASH_COMMANDS,

  // 7. /ขอกำลังใจ (Healing Message)
  {
    name: "ขอกำลังใจ",
    description: "สุ่มรับข้อความฮีลใจและพลังบวกจากเพื่อนๆ ในคอมมูนิตี้ 🧸💛",
  },

  // 8. /ตั้งค่า (ต้อนรับ / อำลา)
  { dm_permission: false, ...SET_SLASH_COMMAND },

  // 10. /ไอเทม (เพิ่ม, แก้ไข, ข้อมูล, ลบ, ห้องใบเสร็จ)
  {
    name: "ไอเทม",
    description: "จัดการไอเทมแลกยศในร้านค้าของเซิร์ฟเวอร์",
    dm_permission: false,
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    options: [
      {
        name: "เพิ่ม",
        description: "สร้างไอเทมแลกยศใหม่เข้าร้านค้าของเซิร์ฟเวอร์",
        type: 1, // SUB_COMMAND
        options: [
          {
            name: "ชื่อไอเทม",
            description: "ตั้งชื่อไอเทมที่ต้องการสร้าง",
            type: 3, // STRING
            required: true,
          },
        ],
      },
      {
        name: "แก้ไข",
        description: "แก้ไขชื่อ ราคา ยศ หรือจำนวนจำกัดของไอเทมที่มีอยู่",
        type: 1, // SUB_COMMAND
        options: [
          {
            name: "ไอเทม",
            description: "เลือกไอเทมที่ต้องการแก้ไข",
            type: 3, // STRING
            required: true,
            autocomplete: true,
          },
        ],
      },
      {
        name: "ข้อมูล",
        description: "ดูรายละเอียด สถิติคนแลก และเปิด/ปิดการขายไอเทม",
        type: 1, // SUB_COMMAND
        options: [
          {
            name: "ไอเทม",
            description: "เลือกไอเทมที่ต้องการดูข้อมูล",
            type: 3, // STRING
            required: true,
            autocomplete: true,
          },
        ],
      },
      {
        name: "ลบ",
        description: "ลบไอเทมออกจากร้านค้าของเซิร์ฟเวอร์",
        type: 1, // SUB_COMMAND
        options: [
          {
            name: "ไอเทม",
            description: "เลือกไอเทมที่ต้องการลบ",
            type: 3, // STRING
            required: true,
            autocomplete: true,
          },
        ],
      },
      {
        name: "ห้องใบเสร็จ",
        description: "ตั้งค่าห้องส่งใบเสร็จเมื่อมีคนแลกไอเทม (ไม่เลือกห้อง = ปิดแจ้งเตือน)",
        type: 1, // SUB_COMMAND
        options: [
          {
            name: "ห้อง",
            description: "เลือกห้องข้อความสำหรับรับใบเสร็จ (เว้นว่างเพื่อปิดการส่งใบเสร็จ)",
            type: 7, // CHANNEL
            channel_types: [ChannelType.GuildText],
            required: false,
          },
        ],
      },
    ],
  },

  // 11. /เปิด ร้านค้า
  {
    name: "เปิด",
    description: "เปิดใช้งานและส่งการ์ดหน้าร้านค้าในเซิร์ฟเวอร์",
    dm_permission: false,
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    options: [
      {
        name: "ร้านค้า",
        description: "ส่งหน้าร้านค้าไอเทมแลกยศลงในห้องที่เลือก",
        type: 1, // SUB_COMMAND
        options: [
          {
            name: "ห้อง",
            description: "เลือกห้องข้อความที่จะส่งหน้าร้านค้า (ไม่เลือก = ห้องนี้)",
            type: 7, // CHANNEL
            channel_types: [ChannelType.GuildText],
            required: false,
          },
          {
            name: "แบนเนอร์",
            description: "แนบรูปภาพหัวร้านค้า (เฉพาะเซิร์ฟเวอร์ Premium)",
            type: 11, // ATTACHMENT
            required: false,
          },
        ],
      },
    ],
  },

  // 12. /รีเฟรช ร้านค้า
  {
    name: "รีเฟรช",
    description: "อัปเดตข้อมูลระบบร้านค้าของบอทคุมะให้เป็นล่าสุด",
    dm_permission: false,
    default_member_permissions: PermissionFlagsBits.ManageGuild.toString(),
    options: [
      {
        name: "ร้านค้า",
        description: "อัปเดตข้อมูลและสต็อกไอเทมหน้าร้านค้าให้เป็นล่าสุด",
        type: 1, // SUB_COMMAND
      },
    ],
  },

  // Temporarily disabled: /ภารกิจพรีเมียม (linked to /calendar)
  // 13. /ภารกิจพรีเมียม
  // {
  //   name: "ภารกิจพรีเมียม",
  //   description: "เช็กความคืบหน้าภารกิจรับพรีเมียมฟรี บูสต์ดันเซิร์ฟ 3 วัน และโควตาปฏิทินกิจกรรม 🏆",
  //   dm_permission: false,
  // },
];

// ==============================================================================
// 🔒 GUILD-SCOPED EXCLUSIVE COMMANDS FOR KUMA BOT
// ==============================================================================
const KUMA_CLEAR_ALLOWED_GUILD_ID = "1038378858958815272";
const KUMA_CLEAR_SLASH_COMMAND = {
  name: "ล้างหมวดหมู่",
  description: "ลบทุกห้องในหมวดหมู่ที่เลือก (เฉพาะนักพัฒนาบอทคุมะ)",
  dm_permission: false,
  default_member_permissions: "0",
  options: [
    {
      name: "หมวดหมู่",
      description: "เลือกหมวดหมู่ (Category) ที่ต้องการลบห้องข้างใน",
      type: 7, // CHANNEL
      channel_types: [ChannelType.GuildCategory],
      required: true,
    },
  ],
};

const KUMA_REVEAL_ALLOWED_GUILD_ID = "1493110432347459627";
const KUMA_REVEAL_SLASH_COMMAND = {
  name: "ดูเฉลย",
  description: "แอบดูเฉลยของมินิเกมที่เปิดเล่นอยู่ในห้องนี้ 🔍",
  dm_permission: false,
  default_member_permissions: PermissionFlagsBits.ManageChannels.toString(),
};

const KUMA_STORE_ALLOWED_GUILD_ID = "1493110432347459627";
const KUMA_STORE_SLASH_COMMANDS = [];

const KUMA_ANNOUNCE_SLASH_COMMAND = {
  name: "ประกาศอัปเดต",
  description: "ส่งประกาศอัปเดต/เกมใหม่ไปยังทุกเซิร์ฟเวอร์ (1 ห้องต่อเซิร์ฟเวอร์ — เฉพาะเจ้าของบอท)",
  dm_permission: false,
  default_member_permissions: "0",
  options: [
    {
      name: "ข้อความ",
      description: "ข้อความประกาศ (ใช้ \\n เพื่อขึ้นบรรทัดใหม่)",
      type: 3, // STRING
      required: true,
    },
    {
      name: "หัวข้อ",
      description: "หัวข้อประกาศ (ค่าเริ่มต้น: อัปเดตมินิเกมใหม่!)",
      type: 3, // STRING
      required: false,
    },
    {
      name: "รูปภาพ",
      description: "แนบรูปภาพประกอบประกาศ (ไม่บังคับ)",
      type: 11, // ATTACHMENT
      required: false,
    },
    {
      name: "ทดสอบ",
      description: "True = ดูตัวอย่างและกดยืนยันส่งทีหลังได้ทันที (ค่าเริ่มต้น: True)",
      type: 5, // BOOLEAN
      required: false,
    },
  ],
};

module.exports = {
  KUMA_SLASH_COMMANDS,
  AKARI_SLASH_COMMANDS: KUMA_SLASH_COMMANDS,
  KUMA_CLEAR_SLASH_COMMAND,
  KUMA_REVEAL_SLASH_COMMAND,
  KUMA_ANNOUNCE_SLASH_COMMAND,
  KUMA_STORE_SLASH_COMMANDS,
  SET_SLASH_COMMAND,
  KUMA_CLEAR_ALLOWED_GUILD_ID,
  KUMA_REVEAL_ALLOWED_GUILD_ID,
  KUMA_STORE_ALLOWED_GUILD_ID,
  WELCOME_ALLOWED_GUILD_ID,
  KUMA_GAME_NAMES,
  AKARI_GAME_NAMES,
  TEMPORARY_DISABLED_GAME_IDS,
};
