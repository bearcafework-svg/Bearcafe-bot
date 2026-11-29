// =============================================================================
// src/akari/config/kumaDesignSystem.js
// Single Source of Truth สำหรับ Custom Emojis, URLs, Canvas Themes, Typography
// และ Component V2 Builders ของ Kuma Bot (ดึงจากโค้ดที่ใช้งานจริงทั้งหมด)
// =============================================================================

const { MessageFlags } = require("discord.js");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;

/**
 * แปลง Raw Discord Emoji (<:name:id> หรือ <a:name:id>) เป็น Object สำหรับ Button / SelectMenu
 * @param {string} raw
 * @returns {{ id?: string, name: string, animated?: boolean }}
 */
function parseDiscordEmoji(raw) {
  if (!raw || typeof raw !== "string") return { name: "🎁" };
  const trimmed = raw.trim();
  const match = trimmed.match(/^<(a)?:([a-zA-Z0-9_]+):([0-9]+)>$/);
  if (match) {
    return {
      id: match[3],
      name: match[2],
      animated: Boolean(match[1]),
    };
  }
  return { name: trimmed || "🎁" };
}

/**
 * คลัง Custom Emojis หลักทั้งหมดของ Kuma Bot (Verified IDs จากระบบจริง)
 */
const KUMA_EMOJIS = Object.freeze({
  // ── 1. Brand, Headers & Decorations ────────────────────────────────────────
  BEE_HEADER: "<:bee20000:1256669436350562355>",
  CUTE_PLANT: "<:cuteplant:1152834055528783872>",
  CLOCK: "<a:7596clock:1160230591892029510>",
  PINK_LOADING: "<a:pinkloading:1562052463878602802>",
  HEART: "<a:28457gameoverheart:1372833851092504637>",
  HI_SPEECH: "<a:27073hispeechbubble:1518217054711189644>",
  EXCLAMATION_BUBBLE: "<a:3602exclamationmarkbubble:1372837492205555812>",
  DISCORD_CLYDE: "<:discordclyde:1566469689188556821>",
  BEARCAFE_STAR: "<:bearcafe_star:1212856675053346897>",

  // ── 2. Status, Alerts & Connection ─────────────────────────────────────────
  CHECKMARK: "<:50121checkmark:1358584609087946867>",
  LOW_WARNING: "<:lowwarning:1548772721679278180>",
  WARNING_ALT: "<:warning_1:1562067612135981217>",
  ERROR_X: "<:68440x:1358584606911369226>",
  CONN_GOOD: "<:goodconektion:1548760301762121801>",
  CONN_OKAY: "<:conektionokay:1548760281675599964>",
  CONN_BAD: "<:conektionbad:1548760143192260689>",

  // ── 3. Currency, Premium & Ranks ───────────────────────────────────────────
  STRAWBERRY: "<:strawberryv2:1548976664090779650>",
  STRAWBERRY_LEGACY_FALLBACK: "<:strawberryv2:1520439075100688614>",
  DIAMOND: "<:618492diamond:1521245223311769673>",
  GIFT: "<:68492gift:1276130500410605609>",
  TOP_1: "<a:top_one:1150848398774247564>",
  TOP_2: "<a:top_two:1150848396190568448>",
  TOP_3: "<a:top_three:1150849072299769896>",

  // ── 4. Store & Item System ─────────────────────────────────────────────────
  STORE_SEVLEV: "<a:643900sevlev:1548947725133942824>",
  SHOPPING_CART: "<a:shoppingcart:1567249451477901465>",
  KUMA_PENCIL: "<a:kumapencil:1573216098285912094>",
  SLOT_1: "<:minecraft1yellow:1548948434982141993>",
  SLOT_2: "<:minecraft2yellow:1548948476182798416>",
  SLOT_3: "<:minecraft3yellow:1548948499846926346>",
});

/**
 * ไอคอนประจำมินิเกมแต่ละเกม (ใช้ใน Dropdown /setting-games & /setup-games)
 */
const KUMA_GAME_EMOJIS = Object.freeze({
  3: "<:game3:1566435114437705858>",
  4: "<:game4:1566435284005159022>",
  5: "<:game5:1566435307635609630>",
  6: "<:game6:1566435330129793176>",
  7: "<:game7:1566435348882530388>",
  8: "<:game8:1566435368213938317>",
  9: "<:game9:1566435385708511272>",
  10: "<:game10:1566435414867320972>",
  11: "<:game11:1566435436568641638>",
  12: "<:game12:1566435456718078052>",
  13: "<:game13:1566435476741685259>",
  15: "<:game14:1566435496438145094>",
  16: "<:game15:1566435515790528552>",
});

/**
 * อิโมจิสำหรับมินิเกม #16 (นับจำนวนอีโมจิในตาราง)
 */
const KUMA_COUNTING_EMOJIS = Object.freeze({
  CHESTNUT: "<:game_chestnut:1564989988712620113>",
  SQUIRREL: "<:game_squirrel:1564990016885620827>",
  PINE: "<:game_pine:1564990058375815189>",
  PUMPKIN: "<:game_pumpkin:1564990088465883146>",
  APPLE_BASKET: "<:game_applebasket:1564990119084163204>",
  LATTE: "<:game_latte:1564990179129692180>",
  PIE: "<:game_pie:1564990207877587065>",
  LEAF: "<:game_leaf:1564990233152585800>",
  SNAIL: "<:game_snail:1564990257412440124>",
  MUSHROOM: "<:game_mushroom:1564990282133409902>",
});

/**
 * รูปแบบ Object พร้อมส่งเข้า Button `emoji` หรือ SelectOption `emoji`
 */
const KUMA_EMOJI_OBJECTS = Object.freeze(
  Object.fromEntries(
    Object.entries(KUMA_EMOJIS).map(([key, raw]) => [key, Object.freeze(parseDiscordEmoji(raw))])
  )
);

/**
 * ลิงก์และภาพแบนเนอร์ที่ใช้ในระบบ Kuma Bot
 */
const KUMA_ASSETS = Object.freeze({
  WELCOME_BANNER_URL:
    "https://media.discordapp.net/attachments/1566075967334518915/1566423425004732538/MainbannerKuma.png?ex=6ae87cff&is=6ae72b7f&hm=d9f7133a1e1df4ac1066753ab5c406c6d4711c907eb1948fefc71013bef259c7&=&format=webp&quality=lossless",
  HELP_BANNER_URL:
    "https://cdn.discordapp.com/attachments/1566075967334518915/1566479361874333736/tohelp.png?ex=6ae8b117&is=6ae75f97&hm=98e249723fa6a48ce84e4a575f4929278a4e2d64e8fd0fa9a450a585e52465ae&",
  DEFAULT_AVATAR_URL: "https://cdn.discordapp.com/embed/avatars/0.png",
  BOT_INVITE_URL: "https://discord.com/oauth2/authorize?client_id=1538896195253178409",
  SUPPORT_SERVER_URL: "https://discord.gg/EHHybsbHxD",
  PREMIUM_CONTACT_URL: "https://discord.gg/2XqGPgYDN8",
});

/**
 * สี Embed ในส่วนที่ยังใช้ Embed (เช่น discoveryNotifyService.js)
 */
const KUMA_EMBED_COLORS = Object.freeze({
  BEARCAFE_WARM: 0xc88a4b,
  SUCCESS_GREEN: 0x22c55e,
  JOIN_BLUE: 0x3b82f6,
  REVIEW_AMBER: 0xf59e0b,
});

/**
 * แปลงตัวอักษร ASCII (A-Z, a-z, 0-9) เป็น Unicode Mathematical Sans-Serif
 * เช่น "Warning" -> "𝖶𝖺𝗋𝗇𝗂𝗇𝗀"
 * @param {string} text
 * @returns {string}
 */
function toMathSans(text) {
  if (!text || typeof text !== "string") return "";
  let out = "";
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) {
      out += String.fromCodePoint(0x1d5a0 + (code - 65));
    } else if (code >= 97 && code <= 122) {
      out += String.fromCodePoint(0x1d5ba + (code - 97));
    } else if (code >= 48 && code <= 57) {
      out += String.fromCodePoint(0x1d7e2 + (code - 48));
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * ฟอร์แมตหัวข้อหลักสไตล์ Kuma Bot:
 * `## <emoji>︲__` 𝖤𝗇𝗀𝗅𝗂𝗌𝗁 ₊ หัวข้อภาษาไทย 𓂃 `__`
 * (หรือ `###` เมื่อกำหนด level = 3 เช่น การ์ดมินิเกม)
 */
function formatKumaHeader(emoji, enTitle, thTitle = "", { level = 2, convertMathSans = true } = {}) {
  const prefix = level === 3 ? "###" : "##";
  const enPart = convertMathSans ? toMathSans(String(enTitle || "").trim()) : String(enTitle || "").trim();
  const titleBody = thTitle ? `${enPart} ₊ ${thTitle}` : enPart;
  return `${prefix} ${emoji}︲__\` ${titleBody} 𓂃 \`__`;
}

/**
 * ฟอร์แมตหัวข้อหมวดหมู่แบบ Bullet ของ Kuma Bot:
 * `- **` 🎮 ชื่อหมวดหมู่ `** *!*`
 */
function formatKumaBulletSection(icon, title, subItems = []) {
  const head = `- **\` ${icon ? `${icon} ` : ""}${title} \`** *!*`;
  if (!Array.isArray(subItems) || subItems.length === 0) return head;
  return `${head}\n${subItems.map((line) => `  - ${line}`).join("\n")}`;
}

/**
 * ฟอร์แมตบรรทัดข้อมูลสไตล์ Field Badge:
 * `**`[🏷️]`**  label : value`
 */
function formatKumaField(badgeEmoji, label, value) {
  return `**\`[${badgeEmoji}]\`**  ${label} : ${value}`;
}

/**
 * ฟอร์แมตหมายเหตุท้ายการ์ด (Footnote):
 * `-# ข้อความ <:cuteplant:1152834055528783872>`
 */
function formatKumaFootnote(text, trailingEmoji = KUMA_EMOJIS.CUTE_PLANT) {
  return `-# ${text}${trailingEmoji ? ` ${trailingEmoji}` : ""}`;
}

/**
 * สร้าง Separator (`type: 14`) ตามมาตรฐาน Component V2
 */
function kumaDivider(divider = true, spacing = divider ? 2 : 1) {
  return divider ? { type: 14, spacing } : { type: 14, spacing, divider: false };
}

/**
 * ประกอบ Component V2 Payload พร้อมตัด Trailing Separator ท้าย Container ออกอัตโนมัติ
 * ป้องกัน Discord API error และแยกจัดการ Ephemeral flag ให้ปลอดภัย
 */
function buildKumaCard(innerComponents = [], { ephemeral = false, accentColor = null } = {}) {
  const cleaned = [...innerComponents];
  while (cleaned.length > 0 && cleaned[cleaned.length - 1]?.type === 14) {
    cleaned.pop();
  }

  const container = {
    type: 17,
    components: cleaned,
  };
  if (typeof accentColor === "number" && Number.isFinite(accentColor)) {
    container.accent_color = accentColor;
  }

  return {
    flags: ephemeral ? (FLAG_V2 | MessageFlags.Ephemeral) : FLAG_V2,
    components: [container],
  };
}

/**
 * สร้างการ์ดแจ้งเตือนมาตรฐานตามโทนของ Kuma Bot (warning | error | success | info | loading)
 */
function buildKumaNoticeCard({
  variant = "warning",
  enTitle,
  thTitle,
  description,
  footnote = null,
  ephemeral = true,
} = {}) {
  const presets = {
    warning: { emoji: KUMA_EMOJIS.LOW_WARNING, defaultEn: "Warning" },
    error: { emoji: KUMA_EMOJIS.ERROR_X, defaultEn: "Error" },
    success: { emoji: KUMA_EMOJIS.CHECKMARK, defaultEn: "Success" },
    info: { emoji: KUMA_EMOJIS.BEE_HEADER, defaultEn: "Notice" },
    loading: { emoji: KUMA_EMOJIS.PINK_LOADING, defaultEn: "Loading" },
  };
  const preset = presets[variant] || presets.warning;
  const header = formatKumaHeader(preset.emoji, enTitle || preset.defaultEn, thTitle || "");
  const parts = [header];
  if (description) parts.push(`> ${description}`);
  if (footnote) parts.push(formatKumaFootnote(footnote));

  return buildKumaCard([{ type: 10, content: parts.join("\n") }], { ephemeral });
}

module.exports = {
  FLAG_V2,
  KUMA_EMOJIS,
  KUMA_GAME_EMOJIS,
  KUMA_COUNTING_EMOJIS,
  KUMA_EMOJI_OBJECTS,
  KUMA_ASSETS,
  KUMA_EMBED_COLORS,
  parseDiscordEmoji,
  toMathSans,
  formatKumaHeader,
  formatKumaBulletSection,
  formatKumaField,
  formatKumaFootnote,
  kumaDivider,
  buildKumaCard,
  buildKumaNoticeCard,
};
