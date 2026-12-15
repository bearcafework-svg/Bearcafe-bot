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
  BEAR_FACE: "<a:bearface:1578424936374992998>",
  BEE_HEADER: "<:bee20000:1256669436350562355>",
  CUTE_PLANT: "<:cuteplant:1152834055528783872>",
  CLOCK: "<a:7596clock:1160230591892029510>",
  PINK_LOADING: "<a:pinkloading:1562052463878602802>",
  BLOADING: "<a:bloading:1578789749181911050>",
  HEART: "<a:28457gameoverheart:1372833851092504637>",
  HI_SPEECH: "<a:27073hispeechbubble:1518217054711189644>",
  EXCLAMATION_BUBBLE: "<a:3602exclamationmarkbubble:1372837492205555812>",
  DISCORD_CLYDE: "<:discordclyde:1566469689188556821>",
  BEARCAFE_STAR: "<:bearcafe_star:1212856675053346897>",
  BOOKS: "<a:40790books:1578814750337400974>",
  ALARM_CLOCK: "<a:572217alarmclock:1578814774089613493>",
  BALLOT_BOX: "<a:508077ballotbox:1578814796298723348>",
  CROWN: "<a:293484crown:1578820772024164482>",
  LOCKED: "<a:146102locked:1578820126478958712>",
  NAV_LEFT: "<:81985left:1578823561932447874>",
  NAV_RIGHT: "<:61991right:1579085673871450152>",
  BOMB: "<a:761571bomb:1578832110825902241>",
  FIRE: "<a:391906fire:1569807842242728026>",
  PACKAGE: "<a:567680package:1579471559234556034>",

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
  TROPHY: "<:15394trophy:1567879322537164820>",
  TOP_1: "<a:top_one:1150848398774247564>",
  TOP_2: "<a:top_two:1150848396190568448>",
  TOP_3: "<a:top_three:1150849072299769896>",
  GOLD_MEDAL: "<a:575980goldmedal:1579119061680529468>",
  SILVER_MEDAL: "<a:670322silvermedal:1579119114524295358>",
  BRONZE_MEDAL: "<a:720507bronzemedal:1579119137068814379>",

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
    "https://cdn.discordapp.com/attachments/1565840974737973428/1579484854075129988/kumaonDiscord.png?ex=6b180166&is=6b16afe6&hm=62a954c16afd5254a301dc0f4431de10d8800606058d5d28b6ea9914b508807b&",
  HELP_BANNER_URL:
    "https://cdn.discordapp.com/attachments/1565840974737973428/1579484854075129988/kumaonDiscord.png?ex=6b180166&is=6b16afe6&hm=62a954c16afd5254a301dc0f4431de10d8800606058d5d28b6ea9914b508807b&",
  LEADERBOARD_BANNER_URL:
    "https://cdn.discordapp.com/attachments/1578424581478285362/1578427391204925551/message1.png?ex=6b14d14f&is=6b137fcf&hm=57ea54c4f38478ec9ee6c8724dcd9403d463387cae0c619f69c145f6f1b2e12a&",
  SETTING_BANNER_URL:
    "https://cdn.discordapp.com/attachments/1578424581478285362/1578812220131905717/message3.png?ex=6b158ef6&is=6b143d76&hm=2f18338c4abae70ef01dcc55f78122ff0084e4b746bef85ac721c38490e72819&",
  SETUP_BANNER_URL:
    "https://media.discordapp.net/attachments/1578424581478285362/1578841136510926910/message4.png?ex=6b15a9e4&is=6b145864&hm=e627129a9609da764bfa45de5251be949a17a9aa5631df9e54fdf7de178eed75&format=webp&quality=lossless",
  PREMIUM_BANNER_URL:
    "https://cdn.discordapp.com/attachments/1566090110775328788/1566090183181598823/59_.png?ex=6ae746a4&is=6ae5f524&hm=2cabd14a51b04c031887d55ac6ec94a255e1aab5f90491775e6a5923819661ca&",
  DEFAULT_AVATAR_URL: "https://cdn.discordapp.com/embed/avatars/0.png",
  BOT_INVITE_URL: "https://discord.com/oauth2/authorize?client_id=1538896195253178409",
  SUPPORT_SERVER_URL: "https://discord.gg/EHHybsbHxD",
  PREMIUM_CONTACT_URL: "https://discord.gg/2XqGPgYDN8",
  PROMOTE_DISCORD_URL: "https://bearcafe4commu.vercel.app/",
});

/**
 * ภาพตัวอย่างมินิเกมแต่ละเกมสำหรับ Wizard /ติดตั้งเกม (เรียงตาม example.md)
 */
const KUMA_GAME_PREVIEW_IMAGES = Object.freeze({
  3: "https://cdn.discordapp.com/attachments/1566090110775328788/1579083048211849308/game1.png?ex=6b168b30&is=6b1539b0&hm=b5b977c6e39cf97125426605cb232ae82da2e705f440ad3addd1f47e3a5d2017&",
  4: "https://cdn.discordapp.com/attachments/1566090110775328788/1579098514112254044/game2.png?ex=6b169997&is=6b154817&hm=800065eb5b24c9a23a989b1565f123a6500f28ea6c4f606afa78c6e3cdf9132c&",
  11: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116617617383474/3.png?ex=6b16aa74&is=6b1558f4&hm=52f6792b7b7f56bb762ed9e5276930b1f927544d96aaf8639e64e62603317527&",
  5: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116617894199336/4.png?ex=6b16aa74&is=6b1558f4&hm=2fd47627d12196ac3f1c2c02e939d3ef996565025410dfadc6bd00988ae56ec&",
  6: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116618141798481/5.png?ex=6b16aa74&is=6b1558f4&hm=52944d0eedf0ab1cc4c1e72be2a28364841204a789552c3499055a388d57f170&",
  7: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116618376675408/6.png?ex=6b16aa74&is=6b1558f4&hm=74fe9fb2397e59ebafeb3a3d61a5bd4cb7d8b6308d2f5eb9e7329c00d5aa9c28&",
  9: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116618615889930/7.png?ex=6b16aa74&is=6b1558f4&hm=1ce8735e685dc097d7e2061ba5f9fb066835f9aa8243e31a8fc234b9a8bbbb6d&",
  8: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116618959560804/8.png?ex=6b16aa74&is=6b1558f4&hm=67dff12d33842317b872330aa33f6e17a37b9d42e8d1f89fae9835e72f912c94&",
  10: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116619295101008/9.png?ex=6b16aa74&is=6b1558f4&hm=f399ec42011aa6620557cdfd1c8d2eff6ef5b611a2bd042bb3033c46b9749dc9&",
  12: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116619605737603/10.png?ex=6b16aa74&is=6b1558f4&hm=db29e453e5344886cc68cf992e8032731ac9872abe9fec53003c0c30dab9f565&",
  13: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116619840626800/11.png?ex=6b16aa74&is=6b1558f4&hm=686ecbb61b68419183c3d0d9daa5fa41a02168fef4639221d85d6b5c95ecb596&",
  15: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116620196872283/12.png?ex=6b16aa74&is=6b1558f4&hm=b56b40676f22aa52139101d611630b0e81cbef0a87039e18146f4dd61b927ad7&",
  16: "https://cdn.discordapp.com/attachments/1566090110775328788/1579116650182217882/13.png?ex=6b16aa7b&is=6b1558fb&hm=100e49a22c49bf475634adca28b0a5a8720ee09ef345f7ac6c4849ff3633f63b&",
  17: "https://media.discordapp.net/attachments/1566090110775328788/1582527009572134963/game14.png?ex=6b2312a1&is=6b21c121&hm=42252c49fb352c2943a77a427cefbb2677b3d5b81b44e4b58139c8d347af22e9&format=webp&quality=lossless&width=1250&height=663",
});

/**
 * ปุ่มลิงก์ติดต่อผู้พัฒนาสำหรับวางเป็น Accessory ใน Section แจ้งเตือน Error/สิทธิ์
 */
const KUMA_SUPPORT_ACCESSORY = Object.freeze({
  type: 2,
  style: 5,
  label: "︲ติดต่อผู้พัฒนา",
  emoji: Object.freeze({
    id: "1566469689188556821",
    name: "discordclyde",
    animated: false,
  }),
  url: KUMA_ASSETS.SUPPORT_SERVER_URL,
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
 * ฟอร์แมตข้อความ Tips สไตล์คุมะ
 */
function formatKumaTips(text) {
  return `> ***Tips ʕ≧ᴥ≦ʔ** ${text}* ${KUMA_EMOJIS.CUTE_PLANT}`;
}

/**
 * สร้างการ์ดแจ้งเตือนมาตรฐานตามโทนใหม่ของ Kuma Bot (warning | error | success | info | loading)
 */
function buildKumaNoticeCard({
  variant = "warning",
  enTitle,
  thTitle,
  title,
  description,
  footnote = null,
  withSupportButton = false,
  ephemeral = true,
} = {}) {
  const presets = {
    warning: { emoji: KUMA_EMOJIS.WARNING_ALT },
    error: { emoji: KUMA_EMOJIS.WARNING_ALT },
    success: { emoji: KUMA_EMOJIS.CHECKMARK },
    info: { emoji: KUMA_EMOJIS.BEAR_FACE },
    loading: { emoji: KUMA_EMOJIS.BLOADING },
  };
  const preset = presets[variant] || presets.warning;
  const headingText = title || thTitle || enTitle || "แจ้งเตือน";
  const parts = [`## ${preset.emoji}︰\`${headingText}\``];
  if (description) {
    const descLines = String(description)
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => (l.startsWith("-") || l.startsWith(">") ? l : `- ${l}`));
    parts.push(...descLines);
  }
  if (footnote) parts.push(formatKumaFootnote(footnote));

  const content = parts.join("\n");
  if (withSupportButton) {
    return buildKumaCard(
      [
        {
          type: 9,
          components: [{ type: 10, content }],
          accessory: { ...KUMA_SUPPORT_ACCESSORY },
        },
      ],
      { ephemeral }
    );
  }
  return buildKumaCard([{ type: 10, content }], { ephemeral });
}

module.exports = {
  FLAG_V2,
  KUMA_EMOJIS,
  KUMA_GAME_EMOJIS,
  KUMA_COUNTING_EMOJIS,
  KUMA_EMOJI_OBJECTS,
  KUMA_ASSETS,
  KUMA_GAME_PREVIEW_IMAGES,
  KUMA_SUPPORT_ACCESSORY,
  KUMA_EMBED_COLORS,
  parseDiscordEmoji,
  toMathSans,
  formatKumaHeader,
  formatKumaBulletSection,
  formatKumaField,
  formatKumaFootnote,
  formatKumaTips,
  kumaDivider,
  buildKumaCard,
  buildKumaNoticeCard,
};
