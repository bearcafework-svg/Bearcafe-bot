// =============================================================================
// src/akari/commands/kumaMinigameFlowsV2.js
// ระบบ Flow ใหม่สำหรับ /ติดตั้งเกม (Carousel Wizard), /ตั้งค่าเกม (Single-Entry Panel)
// และ Quick-Install จาก /ดูเฉลย ตามดีไซน์ Component V2 ล่าสุดของ Kuma Bot
// =============================================================================

const {
  ChannelType,
  PermissionFlagsBits,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require("discord.js");

const {
  FLAG_V2,
  KUMA_EMOJIS,
  KUMA_EMOJI_OBJECTS,
  KUMA_ASSETS,
  KUMA_GAME_PREVIEW_IMAGES,
  formatKumaTips,
  buildKumaNoticeCard,
} = require("../config/kumaDesignSystem");

const {
  getTenantPlan,
  spawnQuestion,
  clearActiveTenantSession,
  invalidateSettingsCache,
} = require("../minigames/minigamesEngine");

const { getTenantStoreConfig } = require("../store/storeEngine");
const { trackPremiumView, trackLifecycleEvent } = require("../services/kumaAnalyticsService");
const { safeDeferReply, safeDeferUpdate, safeEditReply, safeFollowUp, safeRespond } = require("../../../utils/discordSafety");

// เรียงลำดับ 13 เกมตาม example.md
const WIZARD_GAMES_CATALOG = Object.freeze([
  { id: 18, value: "thIdiom18K", name: "สำนวนไทย & สุภาษิต", menuLabel: "สำนวนไทย & สุภาษิต (🔔ใหม่)", desc: "ทายความหมายของสำนวน สุภาษิต และคำพังเพยไทย จากตัวเลือก 3 ข้อ", emoji: "📜", emojiObj: { name: "📜" }, isPremium: true, defaultChannelName: "📜︰สำนวนไทย-สุภาษิต" },
  { id: 19, value: "thProv19K", name: "ทายจังหวัดไทย", menuLabel: "ทายจังหวัดไทย (🔔ใหม่)", desc: "สุ่มคำใบ้สถานที่ ของขึ้นชื่อ หรือคำขวัญ แล้วทายจังหวัด", emoji: "📍", emojiObj: { name: "📍" }, isPremium: true, defaultChannelName: "📍︰ทายจังหวัดไทย" },
  { id: 20, value: "colorMix20K", name: "ทายสีจากการผสม", menuLabel: "ทายสีจากการผสม (🔔ใหม่)", desc: "ดูภาพผสมสี 2–3 สี แล้วเลือกสีผลลัพธ์ที่ถูกต้อง", emoji: "🎨", emojiObj: { name: "🎨" }, isPremium: true, defaultChannelName: "🎨︰ทายสีจากการผสม" },
  { id: 17, value: "eq17MathSeqK", name: "แก้สมการ & ลำดับคณิต", menuLabel: "แก้สมการ & ลำดับคณิต (🔔ใหม่)", desc: "แก้สมการหาค่า x และเติมตัวเลขในลำดับอนุกรม", emoji: "🧮", emojiObj: { name: "🧮" }, isPremium: false, defaultChannelName: "🧮︰แก้สมการ-คณิต" },
  { id: 3, value: "4fgpXxYeed", name: "สุ่มโจทย์คณิตศาสตร์", desc: "แก้โจทย์บวก ลบ คูณ ให้ถูกต้องและรวดเร็ว", emoji: "<:game3:1566435114437705858>", emojiObj: { id: "1566435114437705858", name: "game3", animated: false }, isPremium: false, defaultChannelName: "🎲︰สุ่มโจทย์คณิต" },
  { id: 4, value: "jZCcBoveOM", name: "ทายคำจากคำใบ้", desc: "อ่านคำใบ้ 3 ข้อ แล้วทายคำตอบให้ถูกต้อง", emoji: "<:game4:1566435284005159022>", emojiObj: { id: "1566435284005159022", name: "game4", animated: false }, isPremium: false, defaultChannelName: "💡︰ทายคำจากคำใบ้" },
  { id: 11, value: "k2qUFE5oKJ", name: "ฟังเสียงแล้วพิมพ์ตอบ (ไทย)", desc: "ฟังเสียงภาษาไทยแล้วพิมพ์คำศัพท์ที่ได้ยิน", emoji: "<:game11:1566435436568641638>", emojiObj: { id: "1566435436568641638", name: "game11", animated: false }, isPremium: true, defaultChannelName: "🔊︰ฟังเสียงตอบ-ไทย" },
  { id: 5, value: "OR0JJEio3T", name: "ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ)", desc: "ฟังเสียงภาษาอังกฤษแล้วพิมพ์คำศัพท์ที่ได้ยิน", emoji: "<:game5:1566435307635609630>", emojiObj: { id: "1566435307635609630", name: "game5", animated: false }, isPremium: true, defaultChannelName: "🔊︰ฟังเสียงตอบ-อังกฤษ" },
  { id: 6, value: "BeEwG69L39", name: "พิมพ์คำต่อไปนี้ (ไทย)", desc: "แข่งพิมพ์คำหรือประโยคภาษาไทยตามภาพโจทย์", emoji: "<:game6:1566435330129793176>", emojiObj: { id: "1566435330129793176", name: "game6", animated: false }, isPremium: true, defaultChannelName: "✏️︰พิมพ์ตามคำ-ไทย" },
  { id: 7, value: "NwXktr4n5S", name: "พิมพ์คำต่อไปนี้ (อังกฤษ)", desc: "แข่งพิมพ์คำหรือประโยคภาษาอังกฤษตามภาพโจทย์", emoji: "<:game7:1566435348882530388>", emojiObj: { id: "1566435348882530388", name: "game7", animated: false }, isPremium: true, defaultChannelName: "✏️︰พิมพ์ตามคำ-อังกฤษ" },
  { id: 9, value: "59oWjpExQ5", name: "ทายคำแปลภาษาไทย", desc: "เลือกคำศัพท์ภาษาอังกฤษที่ตรงกับคำภาษาไทย", emoji: "<:game9:1566435385708511272>", emojiObj: { id: "1566435385708511272", name: "game9", animated: false }, isPremium: false, defaultChannelName: "🔤︰ทายคำแปล-ไทย" },
  { id: 8, value: "9tmdhK25Dj", name: "ทายคำแปลภาษาอังกฤษ", desc: "เลือกคำแปลภาษาไทยที่ตรงกับคำศัพท์ภาษาอังกฤษ", emoji: "<:game8:1566435368213938317>", emojiObj: { id: "1566435368213938317", name: "game8", animated: false }, isPremium: false, defaultChannelName: "🔤︰ทายคำแปล-อังกฤษ" },
  { id: 10, value: "dNMFmLLoQn", name: "เกมต่อคำ", desc: "เลือกคำมาต่อกับคำตั้งต้นให้เกิดเป็นคำที่มีความหมาย", emoji: "<:game10:1566435414867320972>", emojiObj: { id: "1566435414867320972", name: "game10", animated: false }, isPremium: false, defaultChannelName: "🔀︰เกมต่อคำ" },
  { id: 12, value: "uOpyD7sATl", name: "จริงหรือเท็จ", desc: "อ่านข้อความแล้วเลือกว่าข้อความนั้นจริงหรือเท็จ", emoji: "<:game12:1566435456718078052>", emojiObj: { id: "1566435456718078052", name: "game12", animated: false }, isPremium: false, defaultChannelName: "⚖️︰จริงหรือเท็จ" },
  { id: 13, value: "EgerlsN3Qi", name: "เรียงประโยคภาษาอังกฤษ", desc: "เรียงคำศัพท์ให้เป็นประโยคภาษาอังกฤษที่ถูกต้อง", emoji: "<:game13:1566435476741685259>", emojiObj: { id: "1566435476741685259", name: "game13", animated: false }, isPremium: true, defaultChannelName: "🧩︰เรียงประโยค-อังกฤษ" },
  { id: 15, value: "p6uH7vTg5i", name: "ทายธงประเทศ", desc: "ดูภาพธงชาติแล้วเลือกชื่อประเทศให้ถูกต้อง", emoji: "<:game14:1566435496438145094>", emojiObj: { id: "1566435496438145094", name: "game14", animated: false }, isPremium: false, defaultChannelName: "🚩︰ทายธงประเทศ" },
  { id: 16, value: "jS7PO64zKX", name: "นับจำนวนอีโมจิ", desc: "นับอีโมจิเป้าหมายในตารางแล้วเลือกจำนวนที่ถูกต้อง", emoji: "<:game15:1566435515790528552>", emojiObj: { id: "1566435515790528552", name: "game15", animated: false }, isPremium: false, defaultChannelName: "🔢︰นับจำนวนอีโมจิ" },
]);

const DIFFICULTY_GAME_IDS = new Set([3, 4, 5, 6, 7, 8, 9, 11, 13, 17]);
const DIFFICULTY_MODE_LABELS = {
  all: "สุ่มทุกระดับ",
  easy: "ง่าย",
  medium: "ปานกลาง",
  hard: "ยาก",
};

const GAME_BY_ID = Object.fromEntries(WIZARD_GAMES_CATALOG.map((g) => [g.id, g]));
const DEFAULT_CATEGORY_NAME = "🎮︰มินิเกม";
const DEFAULT_GAME_CHANNEL_TOPIC = "🔥 โปรโมทดิสคอร์ดง่าย ๆ ฟรี! (𝐅𝐑𝐄𝐄)\nhttps://bearcafe4commu.vercel.app/";

// In-Memory Sessions (15 min TTL)
const setupSessions = new Map(); // msgId -> session
const settingMainMessages = new Map(); // msgId -> { message, guildId }
const SESSION_TTL_MS = 15 * 60 * 1000;

function cleanupExpiredSessions() {
  const now = Date.now();
  for (const [k, v] of setupSessions.entries()) {
    if (now - (v.updatedAt || 0) > SESSION_TTL_MS) setupSessions.delete(k);
  }
  for (const [k, v] of settingMainMessages.entries()) {
    if (now - (v.updatedAt || 0) > SESSION_TTL_MS) settingMainMessages.delete(k);
  }
}

function hasAdminPerm(member) {
  return Boolean(
    member?.permissions?.has(PermissionFlagsBits.ManageChannels) ||
    member?.permissions?.has(PermissionFlagsBits.Administrator)
  );
}

function buildPremiumUpsellV2() {
  return {
    flags: FLAG_V2 | MessageFlags.Ephemeral,
    components: [
      {
        type: 17,
        components: [
          {
            type: 12,
            items: [{ media: { url: KUMA_ASSETS.PREMIUM_BANNER_URL } }],
          },
          {
            type: 10,
            content:
              `## ${KUMA_EMOJIS.BEAR_FACE}︲__\` 𝖯𝗋𝗈𝗆𝗈𝗍𝗂𝗈𝗇 ₊ ข้อเสนอจากทางเรา! 𓂃 \`__\n` +
              "-# การปลดล็อกมินิเกมจะช่วยให้เธอเข้าถึงเกมและความสามารถพิเศษต่าง ๆ ของคุมะได้มากยิ่งขึ้น อย่าพลาดโอกาสที่จะปลดล็อกความสนุกและฟีเจอร์ใหม่ ๆ มาเพิ่มสีสันให้เซิร์ฟเวอร์ของเธอ เริ่มปลดล็อกได้เลย!",
          },
          { type: 14, spacing: 2, divider: true },
          {
            type: 10,
            content:
              `## ${KUMA_EMOJIS.GIFT}︲สิทธิพิเศษเมื่อปลดล็อค:\n` +
              "1. **ปลดล็อกเกมทั้งหมด** รวมถึงมินิเกมใหม่ ๆ ที่จะเพิ่มเข้ามาในอนาคต\n" +
              "2. **ปรับแต่งระบบคะแนน** กำหนดจำนวนแต้มที่สมาชิกจะได้รับจากการเล่นเกมได้ตามต้องการ\n" +
              "3. **ระบบติดตามสมาชิกแบบเรียลไทม์** ดูสถานะการเข้าห้องของสมาชิกผ่านระบบโปรโมทเซิร์ฟเวอร์ (Beta)\n" +
              "4. **ปลดล็อกร้านค้าเซิร์ฟเวอร์** สร้างไอเทมสำหรับแลกยศและของรางวัลได้สูงสุด 30 รายการ (แผนฟรี 10 รายการ)\n" +
              "5. **รับฟีเจอร์ใหม่ในอนาคต** พร้อมสิทธิ์เข้าถึงการอัปเดตและความสามารถใหม่ ๆ ที่จะทยอยเพิ่มเข้ามา\n\n" +
              "***ปลดล็อกครั้งเดียว เปิดประสบการณ์ความสนุกและเครื่องมือจัดการเซิร์ฟเวอร์ได้เต็มรูปแบบ!***",
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 5,
                url: KUMA_ASSETS.SUPPORT_SERVER_URL,
                label: "︲สนใจปลดล็อคพรีเมี่ยม",
                emoji: { ...KUMA_EMOJI_OBJECTS.CHECKMARK },
              },
            ],
          },
        ],
      },
    ],
  };
}

// =============================================================================
// PART 1: /ติดตั้งเกม (Carousel Wizard V2)
// =============================================================================

function buildSetupHeaderBlocks(guild, isPremium, maxGames) {
  const guildIcon = guild.iconURL({ extension: "png", size: 256 }) || KUMA_ASSETS.DEFAULT_AVATAR_URL;
  const planLine = isPremium
    ? `Premium (พรีเมียม) — \` ${maxGames} เกม \``
    : `Standard (ฟรี) — \` ${maxGames} เกม \``;
  return [
    { type: 12, items: [{ media: { url: KUMA_ASSETS.SETUP_BANNER_URL } }] },
    {
      type: 10,
      content:
        `## ${KUMA_EMOJIS.BEAR_FACE}︲__\` 𝖨𝗇𝗌𝗍𝖺𝗅𝗅𝖺𝗍𝗂𝗈𝗇 𝖲𝗍𝖾𝗉𝗌 ₊ เลือกเกมที่ต้องการติดตั้ง 𓂃 \`__\n` +
        `-# เลือกมินิเกมที่ต้องการติดตั้งลงในเซิร์ฟเวอร์ของเธอได้ตามต้องการ เมื่อติดตั้งเรียบร้อยแล้ว สามารถปรับเปลี่ยนการตั้งค่า เปิด-ปิดเกม หรือจัดการรูปแบบการเล่นได้ทุกเมื่อ ${KUMA_EMOJIS.CUTE_PLANT}`,
    },
    { type: 14, divider: true, spacing: 2 },
    {
      type: 9,
      components: [
        {
          type: 10,
          content:
            `- **\` 🧩 สถานะเซิร์ฟเวอร์ \` *!***\n` +
            `  - ชื่อเซิร์ฟเวอร์︰${guild.name}\n` +
            `  - แพ็กเกจเซิร์ฟเวอร์︰${planLine}`,
        },
      ],
      accessory: { type: 11, media: { url: guildIcon } },
    },
    { type: 14, divider: true, spacing: 2 },
  ];
}

function buildSetupWizardPayload(guild, session) {
  const header = buildSetupHeaderBlocks(guild, session.isPremium, session.maxGames);
  const selectedList = [...session.selectedIds].map((id) => GAME_BY_ID[id]).filter(Boolean);

  // Step 1: Carousel เลือกเกม
  if (session.step === 1) {
    const idx = Math.max(0, Math.min(WIZARD_GAMES_CATALOG.length - 1, session.index || 0));
    const game = WIZARD_GAMES_CATALOG[idx];
    const isLocked = game.isPremium && !session.isPremium;
    const isSelected = session.selectedIds.has(game.id);
    const imgUrl = KUMA_GAME_PREVIEW_IMAGES[game.id] || KUMA_ASSETS.SETUP_BANNER_URL;

    const combinedSelectedCount = new Set([...(session.existingActiveIds || []), ...session.selectedIds]).size;
    const tipText = session.isPremium
      ? `เธอสามารถเลือกติดตั้งมินิเกมได้สูงสุด **__${session.maxGames} เกม__** คุมะเห็นว่าเธอมีพรีเมียม เลยสามารถเล่นเกมทั้งหมดได้ สุดยอดไปเลย! (ใช้โควตา **__${combinedSelectedCount}/${session.maxGames}__**)`
      : `เธอสามารถเลือกติดตั้งมินิเกมได้สูงสุด **__${session.maxGames} เกม__** (ใช้โควตา **__${combinedSelectedCount}/${session.maxGames}__** รวมเกมที่เปิดอยู่แล้ว)`;

    const centerBtn = isLocked
      ? {
        style: 1,
        type: 2,
        custom_id: "kuma_setupv2_locked",
        label: "︲ต้องปลดพรีเมียม",
        emoji: { ...KUMA_EMOJI_OBJECTS.DIAMOND },
      }
      : {
        style: isSelected ? 4 : 3,
        type: 2,
        custom_id: "kuma_setupv2_toggle",
        label: isSelected ? "ยกเลิกเลือกเกมนี้" : "เลือกเกมนี้",
      };

    return {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            ...header,
            {
              type: 10,
              content: `## ► \` เลือกมินิเกม \` (${idx + 1}/${WIZARD_GAMES_CATALOG.length})\n  - ***Tips ʕ≧ᴥ≦ʔ** ${tipText}*`,
            },
            { type: 10, content: `***${game.emoji}︰__${game.name}__***` },
            { type: 12, items: [{ media: { url: imgUrl } }] },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 2,
                  type: 2,
                  custom_id: "kuma_setupv2_prev",
                  emoji: { ...KUMA_EMOJI_OBJECTS.NAV_LEFT },
                  disabled: idx === 0,
                },
                centerBtn,
                {
                  style: 2,
                  type: 2,
                  custom_id: "kuma_setupv2_next_game",
                  emoji: { ...KUMA_EMOJI_OBJECTS.NAV_RIGHT },
                  disabled: idx === WIZARD_GAMES_CATALOG.length - 1,
                },
                {
                  style: 2,
                  type: 2,
                  custom_id: "kuma_setupv2_jump_menu",
                  label: "ไปดูเกมอื่น",
                },
                {
                  style: 1,
                  type: 2,
                  custom_id: "kuma_setupv2_step2",
                  label: "ถัดไป",
                  disabled: session.selectedIds.size === 0,
                },
              ],
            },
            ...(session.isPremium
              ? (() => {
                  const remainingCount = WIZARD_GAMES_CATALOG.filter((g) => !session.existingActiveIds?.has(g.id)).length;
                  if (remainingCount === 0) return [];
                  return [
                    {
                      type: 1,
                      components: [
                        {
                          style: 3,
                          type: 2,
                          custom_id: "kuma_setupv2_select_all",
                          label: `︲ติดตั้งเกมที่เหลือทั้งหมด (${remainingCount} เกม)`,
                          emoji: { ...KUMA_EMOJI_OBJECTS.CROWN },
                        },
                      ],
                    },
                  ];
                })()
              : []),
          ],
        },
      ],
    };
  }

  // Step 2: เลือกหมวดหมู่
  if (session.step === 2) {
    const catLabel = session.categoryId ? `📁 ${session.categoryName}` : "สร้างหมวดหมู่ใหม่อัตโนมัติ (🎮︲มินิเกม)";
    return {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            ...header,
            {
              type: 10,
              content:
                `## ► \` เลือกหมวดหมู่ \`\n` +
                `  - ***Tips ʕ≧ᴥ≦ʔ** เธอไม่จำเป็นต้องเลือกหมวดหมู่ก็ได้นะครับ เพราะเดี๋ยวผมจะสร้างให้เองเลย!*`,
            },
            { type: 10, content: `***${catLabel}***` },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  type: 8,
                  custom_id: "kuma_setupv2_cat_select",
                  channel_types: [ChannelType.GuildCategory],
                  min_values: 1,
                  max_values: 1,
                  placeholder: "📂︲เลือกหมวดหมู่ . . .",
                },
              ],
            },
            {
              type: 1,
              components: [
                { style: 1, type: 2, custom_id: "kuma_setupv2_back1", label: "ย้อนกลับ" },
                { style: 1, type: 2, custom_id: "kuma_setupv2_step3", label: "ถัดไป" },
              ],
            },
          ],
        },
      ],
    };
  }

  // Step 3: ยืนยันความถูกต้อง
  const catText = session.categoryId ? session.categoryName : "สร้างใหม่";
  const namesStr = selectedList.map((g) => g.name).join(", ") || "-";
  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          ...header,
          {
            type: 10,
            content:
              `## ► \` ยืนยันความถูกต้อง \`\n` +
              `- ***Tips ʕ≧ᴥ≦ʔ** ยังไงรบกวนเธอเช็กความถูกต้องก่อนกดยืนยันสร้างนะครับ!*\n` +
              `  - หมวดหมู่︰${catText}\n` +
              `  - จำนวนเกม︰**__${selectedList.length} เกม__**\n` +
              `  - รายชื่อเกม︰${namesStr}`,
          },
          { type: 14, divider: false, spacing: 1 },
          {
            type: 1,
            components: [
              { style: 2, type: 2, custom_id: "kuma_setupv2_step2", label: "ย้อนกลับ" },
              { style: 3, type: 2, custom_id: "kuma_setupv2_confirm", label: "ยืนยันการสร้าง" },
            ],
          },
        ],
      },
    ],
  };
}

function buildSetupInstallingPayload(guild, session, doneCount, totalCount, logLines) {
  const header = buildSetupHeaderBlocks(guild, session.isPremium, session.maxGames);
  const catText = session.categoryId ? session.categoryName : DEFAULT_CATEGORY_NAME;
  const namesStr = [...session.selectedIds].map((id) => GAME_BY_ID[id]?.name).filter(Boolean).join(", ");
  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          ...header,
          {
            type: 10,
            content:
              `## ► \` สถานะการสร้าง \`\n` +
              `- ***Tips ʕ≧ᴥ≦ʔ** รอสักครู่นะครับ คุมะกำลังติดตั้งเกมให้เธอ!*\n` +
              `  - หมวดหมู่︰${catText}\n` +
              `  - จำนวนเกม︰**__${doneCount}/${totalCount} เกม__**\n` +
              `  - รายชื่อเกม︰${namesStr}\n` +
              `\`\`\`\n${logLines.join("\n")}\n\`\`\``,
          },
          { type: 14, divider: false, spacing: 1 },
          {
            type: 1,
            components: [
              {
                style: 2,
                type: 2,
                custom_id: "kuma_setupv2_installing_disabled",
                label: "︲กำลังติดตั้งเกม",
                emoji: { ...KUMA_EMOJI_OBJECTS.BLOADING },
                disabled: true,
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildSetupFinishedPayload(guild, session, catName, createdList) {
  const header = buildSetupHeaderBlocks(guild, session.isPremium, session.maxGames);
  const lines = createdList
    .map((c, idx) => `${idx + 1}. ${c.emoji} **__${c.name}__**︰<#${c.channelId}>`)
    .join("\n");
  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          ...header,
          {
            type: 10,
            content:
              `## ► \` สถานะการสร้าง \`\n` +
              `- ***Tips ʕ≧ᴥ≦ʔ** ติดตั้งเกมเสร็จเรียบร้อยครับ พร้อมเล่นได้เลย!*\n` +
              `  - หมวดหมู่︰${catName}\n` +
              `  - จำนวนเกม︰**__${createdList.length}/${session.selectedIds.size} เกม__**\n\n` +
              `${lines}`,
          },
          { type: 14, divider: false, spacing: 1 },
          {
            type: 1,
            components: [
              {
                style: 3,
                type: 2,
                custom_id: "kuma_setupv2_done_disabled",
                label: "︲ติดตั้งเสร็จสิ้น",
                emoji: { ...KUMA_EMOJI_OBJECTS.CHECKMARK },
                disabled: true,
              },
              {
                type: 2,
                style: 5,
                url: KUMA_ASSETS.PROMOTE_DISCORD_URL,
                label: "︲โปรโมตดิสคอร์ด (𝐅𝐑𝐄𝐄)",
                emoji: { ...KUMA_EMOJI_OBJECTS.FIRE },
              },
            ],
          },
        ],
      },
    ],
  };
}

const SETUP_REQUIRED_BOT_PERMS = [
  { flag: PermissionFlagsBits.ViewChannel, label: "View Channels (ดูช่องแชท)" },
  { flag: PermissionFlagsBits.ManageChannels, label: "Manage Channels (จัดการช่องแชท)" },
  { flag: PermissionFlagsBits.SendMessages, label: "Send Messages (ส่งข้อความ)" },
  { flag: PermissionFlagsBits.EmbedLinks, label: "Embed Links (แนบลิงก์และการ์ด)" },
  { flag: PermissionFlagsBits.AttachFiles, label: "Attach Files (แนบไฟล์รูปและเสียงโจทย์)" },
  { flag: PermissionFlagsBits.ReadMessageHistory, label: "Read Message History (อ่านประวัติข้อความ)" },
];

function getMissingSetupBotPerms(perms) {
  if (!perms) return SETUP_REQUIRED_BOT_PERMS.map((p) => p.label);
  return SETUP_REQUIRED_BOT_PERMS.filter((p) => !perms.has(p.flag)).map((p) => p.label);
}

async function handleSetupGamesV2(interaction, supabase) {
  cleanupExpiredSessions();
  const { guild, member } = interaction;
  if (!guild || !member) return;

  if (!hasAdminPerm(member)) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "คำสั่งนี้คุมะจะให้เฉพาะแอดมินเท่านั้นที่ใช้ได้ครับ",
        description: "**/ติดตั้งเกม** — ผู้ที่มีสิทธิ์ Manage Channels หรือ Administrator",
        withSupportButton: true,
        ephemeral: true,
      })
    );
  }

  const botMember = guild.members.me || (await guild.members.fetchMe().catch(() => null));
  const missingGuildPerms = getMissingSetupBotPerms(botMember?.permissions);
  if (missingGuildPerms.length > 0) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "สิทธิ์ยศของบอทคุมะยังไม่ครบครับ",
        description:
          "กรุณาเปิดสิทธิ์ต่อไปนี้ให้ยศของบอทคุมะใน **Server Settings → Roles** ก่อนใช้ `/ติดตั้งเกม` นะครับ:\n" +
          missingGuildPerms.map((p) => `- **${p}**`).join("\n"),
        withSupportButton: true,
        ephemeral: true,
      })
    );
  }

  const deferred = await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: false });
  if (!deferred) return;

  const state = await fetchGuildMinigameState(guild, supabase);
  const isPremium = state.isPremium;
  const maxGames = state.maxGames;
  const existingActiveIds = new Set();
  for (const g of WIZARD_GAMES_CATALOG) {
    const r = state.channelMap.get(g.id);
    if (r && r.is_active && r.channel_id && guild.channels.cache.has(r.channel_id)) {
      existingActiveIds.add(g.id);
    }
  }

  const session = {
    step: 1,
    index: 0,
    selectedIds: new Set(),
    existingActiveIds,
    categoryId: null,
    categoryName: "สร้างใหม่",
    isPremium,
    maxGames,
    updatedAt: Date.now(),
    mainMessage: null,
  };

  const payload = buildSetupWizardPayload(guild, session);
  const sent = await safeEditReply(interaction, payload);
  if (sent) {
    const msg = await interaction.fetchReply().catch(() => null);
    if (msg?.id) {
      session.mainMessage = msg;
      setupSessions.set(msg.id, session);
    }
  }
}

async function handleSetupV2Interaction(interaction, supabase, client) {
  cleanupExpiredSessions();
  const customId = interaction.customId;
  const guild = interaction.guild;
  if (!guild || !hasAdminPerm(interaction.member)) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "คำสั่งนี้คุมะจะให้เฉพาะแอดมินเท่านั้นที่ใช้ได้ครับ",
        ephemeral: true,
      })
    );
  }

  // ปุ่มต้องปลดพรีเมียม -> ส่งหน้า premium-upsell แบบซ่อน
  if (customId === "kuma_setupv2_locked") {
    trackPremiumView("setup_wizard_locked", guild, interaction.user?.id);
    return interaction.reply(buildPremiumUpsellV2());
  }

  // ปุ่มไปดูเกมอื่น -> ส่ง Dropdown แบบซ่อน
  if (customId === "kuma_setupv2_jump_menu") {
    const msgId = interaction.message?.id;
    const session = setupSessions.get(msgId);
    if (!session) {
      return interaction.reply(
        buildKumaNoticeCard({ variant: "warning", title: "เซสชันหมดอายุแล้ว ลองพิมพ์ /ติดตั้งเกม ใหม่อีกครั้งนะครับ", ephemeral: true })
      );
    }
    const options = [];
    if (session.isPremium) {
      options.push({
        label: "ติดตั้งทั้งหมด (พรีเมียม)",
        value: "all_premium",
        emoji: { ...KUMA_EMOJI_OBJECTS.DIAMOND },
      });
    }
    const currentGameId = WIZARD_GAMES_CATALOG[session.index]?.id;
    for (const g of WIZARD_GAMES_CATALOG) {
      const isPicked = session.selectedIds.has(g.id);
      options.push({
        label: g.menuLabel || g.name,
        value: String(g.id),
        description: (isPicked ? `✅ เลือกแล้ว • ${g.desc}` : g.desc).slice(0, 100),
        emoji: g.emojiObj,
        default: g.id === currentGameId,
      });
    }
    return interaction.reply({
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [
        {
          type: 17,
          components: [
            {
              type: 1,
              components: [
                {
                  type: 3,
                  custom_id: `kuma_setupv2_jump_select:${msgId}`,
                  placeholder: "📂︲เลือกมินิเกม . . .",
                  min_values: 1,
                  max_values: 1,
                  options,
                },
              ],
            },
          ],
        },
      ],
    });
  }

  // ปุ่มลัด "ติดตั้งเกมที่เหลือทั้งหมด" (เฉพาะ Premium และเลือกเฉพาะเกมที่ยังไม่ติดตั้ง)
  if (customId === "kuma_setupv2_select_all") {
    const session = setupSessions.get(interaction.message.id);
    if (!session || !session.isPremium) {
      return interaction.reply(
        buildKumaNoticeCard({
          variant: "warning",
          title: "ปุ่มนี้สำหรับเซิร์ฟเวอร์แผน Premium เท่านั้นครับ",
          ephemeral: true,
        })
      );
    }
    const remainingIds = WIZARD_GAMES_CATALOG
      .filter((g) => !session.existingActiveIds?.has(g.id))
      .map((g) => g.id);
    if (remainingIds.length === 0) {
      return interaction.reply(
        buildKumaNoticeCard({
          variant: "info",
          title: "เซิร์ฟเวอร์นี้ติดตั้งครบทุกเกมแล้วครับ 🎉",
          ephemeral: true,
        })
      );
    }
    session.selectedIds = new Set(remainingIds);
    session.step = 2;
    session.updatedAt = Date.now();
    return interaction.update(buildSetupWizardPayload(guild, session));
  }

  // เลือกจาก Dropdown ไปดูเกมอื่น (ephemeral -> แก้การ์ดหลักเดิม)
  if (customId.startsWith("kuma_setupv2_jump_select:")) {
    const msgId = customId.split(":")[1];
    const session = setupSessions.get(msgId);
    if (!session || !session.mainMessage) {
      return interaction.update(
        buildKumaNoticeCard({ variant: "warning", title: "เซสชันหมดอายุแล้ว ลองพิมพ์ /ติดตั้งเกม ใหม่อีกครั้งนะครับ", ephemeral: false })
      );
    }
    const val = interaction.values?.[0];
    if (val === "all_premium" && session.isPremium) {
      const remainingIds = WIZARD_GAMES_CATALOG
        .filter((g) => !session.existingActiveIds?.has(g.id))
        .map((g) => g.id);
      if (remainingIds.length === 0) {
        return interaction.update(
          buildKumaNoticeCard({
            variant: "info",
            title: "เซิร์ฟเวอร์นี้ติดตั้งครบทุกเกมแล้วครับ 🎉",
            ephemeral: false,
          })
        );
      }
      session.selectedIds = new Set(remainingIds);
      session.step = 2;
      session.updatedAt = Date.now();
      await session.mainMessage.edit(buildSetupWizardPayload(guild, session)).catch(() => { });
      return interaction.update(
        buildKumaNoticeCard({
          variant: "success",
          title: `เลือกติดตั้งเกมที่เหลือ ${remainingIds.length} เกมแล้ว ข้ามไปหน้าเลือกหมวดหมู่ให้เรียบร้อยครับ`,
          ephemeral: false,
        })
      );
    }
    const targetId = parseInt(val, 10);
    const foundIdx = WIZARD_GAMES_CATALOG.findIndex((g) => g.id === targetId);
    if (foundIdx >= 0) {
      session.index = foundIdx;
      session.step = 1;
      session.updatedAt = Date.now();
      await session.mainMessage.edit(buildSetupWizardPayload(guild, session)).catch(() => { });
      return interaction.update(
        buildKumaNoticeCard({
          variant: "success",
          title: `เปลี่ยนไปดูเกม ${WIZARD_GAMES_CATALOG[foundIdx].name} บนการ์ดหลักแล้วครับ`,
          ephemeral: false,
        })
      );
    }
    return interaction.deferUpdate().catch(() => { });
  }

  // Interaction บนการ์ดหลักของ /ติดตั้งเกม
  const msgId = interaction.message?.id;
  const session = setupSessions.get(msgId);
  if (!session) {
    return interaction.reply(
      buildKumaNoticeCard({ variant: "warning", title: "เซสชันหมดอายุแล้ว ลองพิมพ์ /ติดตั้งเกม ใหม่อีกครั้งนะครับ", ephemeral: true })
    );
  }
  session.updatedAt = Date.now();

  if (customId === "kuma_setupv2_prev") {
    session.index = Math.max(0, session.index - 1);
    return interaction.update(buildSetupWizardPayload(guild, session));
  }
  if (customId === "kuma_setupv2_next_game") {
    session.index = Math.min(WIZARD_GAMES_CATALOG.length - 1, session.index + 1);
    return interaction.update(buildSetupWizardPayload(guild, session));
  }
  if (customId === "kuma_setupv2_toggle") {
    const game = WIZARD_GAMES_CATALOG[session.index];
    if (game.isPremium && !session.isPremium) {
      trackPremiumView("setup_toggle_locked", guild, interaction.user?.id);
      return interaction.reply(buildPremiumUpsellV2());
    }
    if (session.selectedIds.has(game.id)) {
      session.selectedIds.delete(game.id);
    } else {
      const projectedTotal = new Set([...(session.existingActiveIds || []), ...session.selectedIds, game.id]).size;
      if (projectedTotal > session.maxGames) {
        if (!session.isPremium) {
          trackPremiumView("setup_quota_limit", guild, interaction.user?.id);
          return interaction.reply(buildPremiumUpsellV2());
        }
        return interaction.reply(
          buildKumaNoticeCard({
            variant: "warning",
            title: `ครบโควตา ${session.maxGames} เกมแล้วนะครับ`,
            description: "เธอมีเกมครบตามโควตาแล้ว สามารถกดถัดไปหรือปิดเกมเดิมใน `/ตั้งค่าเกม` ก่อนนะครับ",
            ephemeral: true,
          })
        );
      }
      session.selectedIds.add(game.id);
    }
    return interaction.update(buildSetupWizardPayload(guild, session));
  }
  if (customId === "kuma_setupv2_step2") {
    session.step = 2;
    return interaction.update(buildSetupWizardPayload(guild, session));
  }
  if (customId === "kuma_setupv2_back1") {
    session.step = 1;
    return interaction.update(buildSetupWizardPayload(guild, session));
  }
  if (customId === "kuma_setupv2_cat_select") {
    const catId = interaction.values?.[0] || null;
    const catCh = catId
      ? guild.channels.cache.get(catId) || (await guild.channels.fetch(catId).catch(() => null))
      : null;
    session.categoryId = catId;
    session.categoryName = catCh ? catCh.name : DEFAULT_CATEGORY_NAME;
    return interaction.update(buildSetupWizardPayload(guild, session));
  }
  if (customId === "kuma_setupv2_step3") {
    session.step = 3;
    return interaction.update(buildSetupWizardPayload(guild, session));
  }

  // ยืนยันการสร้าง -> แสดงหน้าติดตั้งพร้อม log วิ่งทีละขั้น
  if (customId === "kuma_setupv2_confirm") {
    if (!(await safeDeferUpdate(interaction))) return;

    // ตรวจโควตาล่าสุดจาก DB อีกรอบ (ป้องกันการเปิด /ติดตั้งเกม ซ้อนหรือกดซ้ำเพื่อทะลุโควตา 5 เกม)
    const liveState = await fetchGuildMinigameState(guild, supabase);
    const liveActiveIds = new Set();
    for (const g of WIZARD_GAMES_CATALOG) {
      const r = liveState.channelMap.get(g.id);
      if (r && r.is_active && r.channel_id && guild.channels.cache.has(r.channel_id)) {
        liveActiveIds.add(g.id);
      }
    }
    const gamesToInstall = [];
    for (const id of session.selectedIds) {
      const g = GAME_BY_ID[id];
      if (!g) continue;
      if (g.isPremium && !liveState.isPremium) continue;
      const alreadyActive = liveActiveIds.has(id);
      if (!alreadyActive && liveActiveIds.size + gamesToInstall.filter((x) => !liveActiveIds.has(x.id)).length >= liveState.maxGames) {
        continue;
      }
      gamesToInstall.push(g);
    }

    if (gamesToInstall.length === 0) {
      setupSessions.delete(msgId);
      const limitPayload = !liveState.isPremium
        ? buildKumaNoticeCard({
          variant: "warning",
          title: `เซิร์ฟเวอร์เปิดใช้งานครบโควตา ${liveState.maxGames} เกมแล้วครับ`,
          description: `แผน Standard เปิดได้สูงสุด 5 เกมครับ หากต้องการเปลี่ยนเกม กรุณาปิดเกมเดิมใน \`/ตั้งค่าเกม\` ก่อน หรืออัปเกรดเป็น Premium เพื่อปลดล็อกครบ ${WIZARD_GAMES_CATALOG.length} เกมครับ`,
          withSupportButton: true,
          ephemeral: false,
        })
        : buildKumaNoticeCard({
          variant: "warning",
          title: "ไม่มีเกมที่สามารถติดตั้งเพิ่มเติมได้ในรอบนี้ครับ",
          ephemeral: false,
        });
      const targetMsg = session.mainMessage || interaction.message;
      if (targetMsg && typeof targetMsg.edit === "function") {
        await targetMsg.edit(limitPayload).catch(() => null);
      } else {
        await safeEditReply(interaction, limitPayload);
      }
      return;
    }

    const total = gamesToInstall.length;
    const logs = ["$ kuma install --minigames", "> กำลังเตรียมหมวดหมู่และตรวจสอบสิทธิ์..."];

    // ใช้ Bot Token (message.edit) เป็นหลักสำหรับแผง Public เพื่อหลีกเลี่ยง Invalid Webhook Token (50027) เมื่อเปิดแผงค้างไว้เกิน 15 นาที
    const fallbackMsg = session.mainMessage || interaction.message || null;
    const updateProgress = async (payload) => {
      if (fallbackMsg && typeof fallbackMsg.edit === "function") {
        const edited = await fallbackMsg.edit(payload).catch(() => null);
        if (edited) return true;
      }
      const ok = await safeEditReply(interaction, payload);
      return Boolean(ok);
    };

    await updateProgress(buildSetupInstallingPayload(guild, session, 0, total, logs));

    // เตรียมหมวดหมู่
    let targetCategory = session.categoryId
      ? guild.channels.cache.get(session.categoryId) || (await guild.channels.fetch(session.categoryId).catch(() => null))
      : null;

    if (!targetCategory) {
      targetCategory = await guild.channels
        .create({ name: DEFAULT_CATEGORY_NAME, type: ChannelType.GuildCategory })
        .catch(() => null);
    }

    if (!targetCategory) {
      return updateProgress(
        buildKumaNoticeCard({
          variant: "warning",
          title: "คุมะสร้างหมวดหมู่ไม่สำเร็จครับ",
          description: "ลองเช็กสิทธิ์ Manage Channels ของคุมะแล้วลองใหม่อีกครั้งนะครับ",
          withSupportButton: true,
          ephemeral: false,
        })
      );
    }

    // ตรวจสิทธิ์ของบอทในหมวดหมู่เป้าหมาย (กันกรณีหมวดหมู่ปิด ViewChannel / SendMessages ของบอทไว้)
    const botMemberConfirm = guild.members.me || (await guild.members.fetchMe().catch(() => null));
    const missingCatPerms = getMissingSetupBotPerms(targetCategory.permissionsFor(botMemberConfirm));
    if (missingCatPerms.length > 0) {
      return updateProgress(
        buildKumaNoticeCard({
          variant: "warning",
          title: `สิทธิ์ของบอทในหมวดหมู่ "${targetCategory.name}" ไม่ครบครับ`,
          description:
            "กรุณาเพิ่มสิทธิ์ต่อไปนี้ให้บอทคุมะในหมวดหมู่นี้ (หรือเลือกสร้างหมวดหมู่ใหม่) แล้วกดติดตั้งอีกครั้งนะครับ:\n" +
            missingCatPerms.map((p) => `- **${p}**`).join("\n"),
          withSupportButton: true,
          ephemeral: false,
        })
      );
    }

    logs.push(`✔ เตรียมหมวดหมู่ "${targetCategory.name}" เรียบร้อย`);
    const createdList = [];

    for (let i = 0; i < gamesToInstall.length; i++) {
      const g = gamesToInstall[i];
      logs.push(`> [${i + 1}/${total}] กำลังสร้างห้อง ${g.name}...`);
      await updateProgress(buildSetupInstallingPayload(guild, session, i, total, logs.slice(-8)));

      const newCh = await guild.channels
        .create({
          name: g.defaultChannelName,
          type: ChannelType.GuildText,
          topic: DEFAULT_GAME_CHANNEL_TOPIC,
          parent: targetCategory.id,
        })
        .catch((err) => {
          logs.push(`✖ สร้างห้อง ${g.name} ไม่สำเร็จ: ${err.message}`);
          return null;
        });

      if (newCh) {
        if (supabase) {
          await supabase.from("tenant_minigame_channels").upsert(
            {
              guild_id: guild.id,
              game_id: g.id,
              channel_id: newCh.id,
            },
            { onConflict: "guild_id,game_id" }
          );
          await supabase.from("tenant_minigame_settings").upsert(
            {
              guild_id: guild.id,
              game_id: g.id,
              enabled: true,
              updated_at: new Date().toISOString(),
            },
            { onConflict: "guild_id,game_id" }
          );
        }
        invalidateSettingsCache(guild.id);
        clearActiveTenantSession(guild.id, newCh.id);
        if (typeof spawnQuestion === "function") {
          await spawnQuestion(client, newCh, g.id, guild.id, supabase).catch((e) => {
            console.warn(`[kuma-setupv2] spawnQuestion game ${g.id} error:`, e.message);
          });
        }
        createdList.push({ id: g.id, name: g.name, emoji: g.emoji, channelId: newCh.id });
        logs.push(`✔ ติดตั้ง ${g.name} เสร็จสิ้น (#${newCh.name})`);
      }
    }

    setupSessions.delete(msgId);
    trackLifecycleEvent("setup_completed", guild, {
      games_count: createdList.length,
      category: targetCategory.name,
    }).catch(() => { });
    return updateProgress(buildSetupFinishedPayload(guild, session, targetCategory.name, createdList));
  }
}

// =============================================================================
// PART 2: /ตั้งค่าเกม (Single-Entry Panel V2)
// =============================================================================

async function fetchGuildMinigameState(guild, supabase) {
  const [plan, storeConfig, channelsRes, pointsRes, penaltyCfg] = await Promise.all([
    getTenantPlan(guild.id, supabase),
    getTenantStoreConfig(supabase, guild.id).catch(() => null),
    supabase ? supabase.from("tenant_minigame_channels").select("*").eq("guild_id", guild.id) : { data: [] },
    supabase
      ? supabase
        .from("tenant_minigame_settings")
        .select("game_id, enabled, points_per_win, points_per_win_max, difficulty_mode")
        .eq("guild_id", guild.id)
        .then(async (res) => {
          if (res.error && /(points_per_win_max|difficulty_mode)/i.test(res.error.message || "")) {
            return supabase
              .from("tenant_minigame_settings")
              .select("game_id, enabled, points_per_win")
              .eq("guild_id", guild.id);
          }
          return res;
        })
      : { data: [] },
    (() => {
      try {
        const { getTenantPenaltyConfig } = require("./minigamesCommands");
        return typeof getTenantPenaltyConfig === "function"
          ? getTenantPenaltyConfig(supabase, guild.id).catch(() => null)
          : null;
      } catch {
        return null;
      }
    })(),
  ]);

  const isPremium = Boolean(plan?.isPremium);
  const maxGames = isPremium ? WIZARD_GAMES_CATALOG.length : 5;
  const currencyEmoji = storeConfig?.currency_emoji || KUMA_EMOJIS.STRAWBERRY;
  const rawCooldownStr = penaltyCfg?.cooldownStr || "10s";
  const cooldownDisplay = rawCooldownStr.endsWith("m")
    ? `${parseInt(rawCooldownStr, 10) || 1} นาที`
    : `${parseInt(rawCooldownStr, 10) || 10} วินาที`;
  const skipCost = typeof penaltyCfg?.skipCost === "number" ? penaltyCfg.skipCost : 10;

  const enabledMap = new Map();
  const pointsMap = new Map();
  const difficultyMap = new Map();
  for (const row of pointsRes?.data || []) {
    const gid = Number(row.game_id);
    enabledMap.set(gid, row.enabled !== false);
    const min = row.points_per_win != null ? Number(row.points_per_win) : 10;
    const max =
      row.points_per_win_max != null && Number(row.points_per_win_max) >= min
        ? Number(row.points_per_win_max)
        : Math.max(min, 15);
    pointsMap.set(gid, { min, max });
    difficultyMap.set(gid, row.difficulty_mode || "all");
  }

  const channelMap = new Map();
  for (const row of channelsRes?.data || []) {
    const gid = Number(row.game_id);
    const isEnabled = enabledMap.has(gid) ? enabledMap.get(gid) : true;
    channelMap.set(gid, { ...row, is_active: isEnabled });
  }

  let activeCount = 0;
  for (const g of WIZARD_GAMES_CATALOG) {
    const r = channelMap.get(g.id);
    if (r && r.is_active && r.channel_id && guild.channels.cache.has(r.channel_id)) {
      activeCount++;
    }
  }

  return {
    isPremium,
    expiresAt: plan?.expiresAt || null,
    maxGames,
    currencyEmoji,
    cooldownDisplay,
    skipCost,
    channelMap,
    pointsMap,
    difficultyMap,
    activeCount,
  };
}

function buildSettingHomePayload(guild, state) {
  let planText = "Standard (ฟรี)";
  if (state.isPremium) {
    const expMs = state.expiresAt ? new Date(state.expiresAt).getTime() : NaN;
    const expUnix = Number.isFinite(expMs) ? Math.floor(expMs / 1000) : null;
    planText = expUnix ? `Premium (พรีเมียม) — <t:${expUnix}:R>` : "Premium (พรีเมียม) — ถาวร";
  }
  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          { type: 12, items: [{ media: { url: KUMA_ASSETS.SETTING_BANNER_URL } }] },
          {
            type: 10,
            content:
              `## ${KUMA_EMOJIS.BEAR_FACE}︲__\` 𝖲𝖾𝗍𝗍𝗂𝗇𝗀𝗌 ₊ แผงควบคุมมินิเกม 𓂃 \`__\n` +
              `-# จัดการคุมะได้แล้วผ่าน "แผงควบคุม" ใช้ง่าย คนน่ารักอย่างเธอก็ใช้ได้ ${KUMA_EMOJIS.CUTE_PLANT}`,
          },
          { type: 14, spacing: 2, divider: true },
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `- **\` ☕ ข้อมูลเซิร์ฟเวอร์ \` *!***\n` +
                  `  - ชื่อเซิร์ฟเวอร์︰${guild.name}\n` +
                  `  - แพ็กเกจ︰${planText}\n` +
                  `  - โควตาที่ใช้︰${state.activeCount}/${state.maxGames} เกม\n` +
                  `  - สกุลแต้ม︰${state.currencyEmoji}`,
              },
            ],
            accessory: {
              style: 1,
              type: 2,
              custom_id: "kuma_setting_currency_btn",
              label: "︲ตั้งค่าสกุลเงินแต้ม",
              emoji: { ...KUMA_EMOJI_OBJECTS.KUMA_PENCIL },
            },
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: "kuma_setv2_nav",
                placeholder: "📂︲หน้าตั้งค่ามินิเกมของคุมะ",
                min_values: 1,
                max_values: 1,
                options: [
                  {
                    label: "จัดการเกมทั้งหมดในเซิร์ฟเวอร์",
                    value: "manage_games",
                    description: "เปิด/ปิดเกม, เลือกห้อง , ปรับแต้ม",
                    emoji: { ...KUMA_EMOJI_OBJECTS.BOOKS },
                  },
                  {
                    label: "ปรับพฤติกรรมและแก้ปัญหาเกม",
                    value: "behavior",
                    description: "คูลดาวน์, ข้อความแจ้งเตือน, รีเซ็ตโจทย์",
                    emoji: { ...KUMA_EMOJI_OBJECTS.ALARM_CLOCK },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildSettingGamesListPayload(guild, state) {
  const inactiveCount = WIZARD_GAMES_CATALOG.length - state.activeCount;
  const options = WIZARD_GAMES_CATALOG.map((g) => {
    const row = state.channelMap.get(g.id);
    const ch = row?.channel_id ? guild.channels.cache.get(row.channel_id) : null;
    const isLocked = g.isPremium && !state.isPremium;
    let desc = "ปิดใช้งาน";
    if (isLocked) desc = "🔒 ต้องปลดพรีเมียม";
    else if (row?.is_active && ch) desc = `เปิดใช้งานที่ #${ch.name}`;
    else if (ch) desc = `ปิดใช้งาน (ห้อง #${ch.name})`;
    return {
      label: g.name,
      value: String(g.id),
      description: desc.slice(0, 100),
      emoji: g.emojiObj,
    };
  });

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          { type: 10, content: `## ${KUMA_EMOJIS.BOOKS}︲__\` จัดการเกมทั้งหมดในเซิร์ฟเวอร์ \`__` },
          { type: 14, spacing: 2, divider: true },
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `- **\` 🧩 สถานะมินิเกม \` *!***\n` +
                  `  - เกมที่เปิดใช้งาน︰${KUMA_EMOJIS.CHECKMARK} **__${state.activeCount} เกม__**\n` +
                  `  - เกมที่ปิดใช้งาน︰${KUMA_EMOJIS.ERROR_X} **__${inactiveCount} เกม__**`,
              },
            ],
            accessory: {
              style: 2,
              type: 2,
              custom_id: "kuma_setv2_back:home",
              emoji: { ...KUMA_EMOJI_OBJECTS.NAV_LEFT },
            },
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: "kuma_setv2_pick_game",
                placeholder: "✏️︲เลือกเกมที่ต้องการจัดการ",
                min_values: 1,
                max_values: 1,
                options,
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildSettingGameDetailPayload(guild, state, gameId) {
  const game = GAME_BY_ID[gameId];
  if (!game) return buildSettingGamesListPayload(guild, state);

  const isLocked = game.isPremium && !state.isPremium;
  if (isLocked) {
    return {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 9,
              components: [
                {
                  type: 10,
                  content:
                    `## ${KUMA_EMOJIS.KUMA_PENCIL}︲__\` 𝖬𝖺𝗇𝖺𝗀𝖾 𝗀𝖺𝗆𝖾 ₊ ${game.name} 𓂃\`__\n` +
                    `- สถานะเกม︰ปิดใช้งาน\n` +
                    `- ห้องเล่น︰-\n` +
                    `- แต้มที่ได้รับ︰-\n\n` +
                    formatKumaTips("เธอต้องปลดพรีเมียมนะครับ แต่เธอจ่ายแค่ **__59 บาท / เดือน__** ก็ปลดได้ทุกเกมของคุมะเลย"),
                },
              ],
              accessory: {
                style: 2,
                type: 2,
                custom_id: "kuma_setv2_back:games_list",
                emoji: { ...KUMA_EMOJI_OBJECTS.NAV_LEFT },
              },
            },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 2,
                  type: 2,
                  custom_id: `kuma_setv2_locked:${gameId}`,
                  label: "︲ต้องปลดพรีเมียม",
                  emoji: { ...KUMA_EMOJI_OBJECTS.LOCKED },
                  disabled: true,
                },
                {
                  style: 3,
                  type: 2,
                  custom_id: "kuma_setting_promo_59",
                  label: "︲สนใจปลดพรีเมียม",
                  emoji: { ...KUMA_EMOJI_OBJECTS.CROWN },
                },
              ],
            },
          ],
        },
      ],
    };
  }

  const row = state.channelMap.get(gameId);
  const ch = row?.channel_id ? guild.channels.cache.get(row.channel_id) : null;
  const isActive = Boolean(row?.is_active && ch);
  const ptsObj = state.isPremium ? state.pointsMap.get(gameId) || { min: 10, max: 15 } : { min: 10, max: 10 };
  const ptsDisplay = ptsObj.min === ptsObj.max ? `${ptsObj.min} แต้ม` : `${ptsObj.min}–${ptsObj.max} แต้ม`;
  const hasDifficulty = DIFFICULTY_GAME_IDS.has(gameId);
  const diffMode = state.difficultyMap?.get(gameId) || "all";
  const diffDisplay = DIFFICULTY_MODE_LABELS[diffMode] || "สุ่มทุกระดับ";

  const detailActionButtons = [
    {
      style: isActive ? 4 : 3,
      type: 2,
      custom_id: `kuma_setv2_toggle:${gameId}`,
      label: isActive ? "ปิดใช้งาน" : "เปิดใช้งาน",
    },
    {
      style: 1,
      type: 2,
      custom_id: `kuma_setv2_bind:${gameId}`,
      label: "เลือกห้องใหม่",
    },
    {
      style: 2,
      type: 2,
      custom_id: `kuma_setv2_autocreate:${gameId}`,
      label: "สร้างห้องอัตโนมัติ",
    },
    {
      style: 2,
      type: 2,
      custom_id: `kuma_setv2_points:${gameId}`,
      label: "แก้ไขแต้มรางวัล",
    },
  ];
  if (hasDifficulty) {
    detailActionButtons.push({
      style: 2,
      type: 2,
      custom_id: `kuma_setv2_diff:${gameId}`,
      label: "ปรับระดับความยาก",
    });
  }

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `## ${KUMA_EMOJIS.KUMA_PENCIL}︲__\` 𝖬𝖺𝗇𝖺𝗀𝖾 𝗀𝖺𝗆𝖾 ₊ ${game.name} 𓂃\`__\n` +
                  `- สถานะเกม︰${isActive ? "เปิดใช้งาน" : "ปิดใช้งาน"}\n` +
                  `- ห้องเล่น︰${ch ? `<#${ch.id}>` : "-"}\n` +
                  `- แต้มที่ได้รับ︰${state.currencyEmoji} **__${ptsDisplay}__**\n` +
                  (hasDifficulty ? `- ระดับความยาก︰**__${diffDisplay}__**\n` : "") +
                  `\n` +
                  formatKumaTips(
                  hasDifficulty
                    ? "เธอสามารถเปลี่ยนสถานะ ห้องเล่น หรือระดับความยากของเกมนี้ได้นะครับ"
                    : "เธอสามารถเปลี่ยนสถานะ ห้องเล่น หรือแต้มรางวัลของเกมนี้ได้นะครับ"
                ),
              },
            ],
            accessory: {
              style: 2,
              type: 2,
              custom_id: "kuma_setv2_back:games_list",
              emoji: { ...KUMA_EMOJI_OBJECTS.NAV_LEFT },
            },
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: detailActionButtons,
          },
        ],
      },
    ],
  };
}

function buildSettingBehaviorPayload(guild, state) {
  const resetOptions = [
    {
      label: "รีเซ็ตทุกเกมที่เปิดอยู่ตอนนี้",
      value: "reset_all",
      emoji: { ...KUMA_EMOJI_OBJECTS.BOMB },
    },
  ];
  for (const g of WIZARD_GAMES_CATALOG) {
    const row = state.channelMap.get(g.id);
    const ch = row?.channel_id ? guild.channels.cache.get(row.channel_id) : null;
    if (row?.is_active && ch) {
      resetOptions.push({
        label: g.name,
        value: `reset_${g.id}`,
        description: `รีเซ็ตโจทย์ใน #${ch.name}`.slice(0, 100),
        emoji: g.emojiObj,
      });
    }
  }

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          { type: 10, content: `## ${KUMA_EMOJIS.ALARM_CLOCK}︲__\` ปรับพฤติกรรมและแก้ปัญหาเกม \`__` },
          { type: 14, spacing: 2, divider: true },
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `- **\` ⏰ ตั้งค่าคูลดาวน์ & การข้ามโจทย์ \` *!***\n` +
                  `  - ระยะเวลาคูลดาวน์ปัจจุบัน︰**__${state.cooldownDisplay}__**\n` +
                  `  - แต้มที่ใช้ข้ามโจทย์ปัจจุบัน︰**__${state.skipCost > 0 ? `${state.skipCost} แต้ม` : "ปิดใช้งาน"}__**\n` +
                  "```\n{user} : แสดงแท็กสมาชิก Discord เพื่อให้สามารถกดเรียกหรือแจ้งเตือนสมาชิกได้\n{emoji} : แสดงสกุลเงินของมินิเกม\n{point} : แสดงจำนวนแต้มที่ถูกหัก\n{cooldown} : แสดงเวลาคูลดาวน์```",
              },
            ],
            accessory: {
              style: 2,
              type: 2,
              custom_id: "kuma_setv2_back:home",
              emoji: { ...KUMA_EMOJI_OBJECTS.NAV_LEFT },
            },
          },
          { type: 14, divider: false, spacing: 1 },
          {
            type: 1,
            components: [
              {
                style: 1,
                type: 2,
                custom_id: "kuma_setting_cooldown_btn",
                label: "︲แก้ไขคูลดาวน์และข้อความ",
                emoji: { ...KUMA_EMOJI_OBJECTS.KUMA_PENCIL },
              },
              {
                style: 2,
                type: 2,
                custom_id: "kuma_setv2_skip_btn",
                label: "︲ตั้งค่าแต้มข้ามโจทย์",
                emoji: { name: "⏭️" },
              },
            ],
          },
          { type: 14, divider: true, spacing: 2 },
          {
            type: 10,
            content:
              `- **\` ⚠️ กรณีเกมค้าง โจทย์ไม่เปลี่ยน หรือบอทไม่ส่งโจทย์ใหม่ \` *!***\n` +
              `  - ***Tips ʕ≧ᴥ≦ʔ** หากคุมะไม่ส่งเกมใหม่ให้เธอ หรือแสดงโจทย์ที่ไม่ตรงกับคำตอบ สามารถคลิกเกมด้านล่างเพื่อรีเซ็ตเกมใหม่ได้ทันที* ${KUMA_EMOJIS.CUTE_PLANT}`,
          },
          { type: 14, divider: false, spacing: 1 },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: "kuma_setv2_reset_select",
                placeholder: "📂︲เลือกมินิเกมที่ต้องการรีเซ็ต . . .",
                min_values: 1,
                max_values: 1,
                options: resetOptions.slice(0, 25),
              },
            ],
          },
        ],
      },
    ],
  };
}

async function handleSettingGamesV2(interaction, supabase) {
  cleanupExpiredSessions();
  const { guild, member } = interaction;
  if (!guild || !member) return;

  if (!hasAdminPerm(member)) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "คำสั่งนี้คุมะจะให้เฉพาะแอดมินเท่านั้นที่ใช้ได้ครับ",
        description: "**/ตั้งค่าเกม** — ผู้ที่มีสิทธิ์ Manage Channels หรือ Administrator",
        withSupportButton: true,
        ephemeral: true,
      })
    );
  }

  const deferred = await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: false });
  if (!deferred) return;

  const state = await fetchGuildMinigameState(guild, supabase);
  const sent = await safeEditReply(interaction, buildSettingHomePayload(guild, state));
  if (sent) {
    const msg = await interaction.fetchReply().catch(() => null);
    if (msg?.id) {
      settingMainMessages.set(msg.id, { message: msg, guildId: guild.id, updatedAt: Date.now() });
    }
  }
}

async function handleSettingV2Interaction(interaction, supabase, client) {
  cleanupExpiredSessions();
  const customId = interaction.customId;
  const guild = interaction.guild;
  if (!guild || !hasAdminPerm(interaction.member)) {
    return interaction.reply(
      buildKumaNoticeCard({ variant: "warning", title: "คำสั่งนี้คุมะจะให้เฉพาะแอดมินเท่านั้นที่ใช้ได้ครับ", ephemeral: true })
    );
  }

  if (interaction.message?.id) {
    settingMainMessages.set(interaction.message.id, {
      message: interaction.message,
      guildId: guild.id,
      updatedAt: Date.now(),
    });
  }

  // นำทางจากหน้าหลัก
  if (customId === "kuma_setv2_nav") {
    const target = interaction.values?.[0];
    await safeDeferUpdate(interaction);
    const state = await fetchGuildMinigameState(guild, supabase);
    if (target === "manage_games") {
      return safeEditReply(interaction, buildSettingGamesListPayload(guild, state));
    }
    if (target === "behavior") {
      return safeEditReply(interaction, buildSettingBehaviorPayload(guild, state));
    }
    return;
  }

  // ปุ่มย้อนกลับตามลำดับหน้า
  if (customId.startsWith("kuma_setv2_back:")) {
    const dest = customId.split(":")[1];
    await safeDeferUpdate(interaction);
    const state = await fetchGuildMinigameState(guild, supabase);
    if (dest === "games_list") {
      return safeEditReply(interaction, buildSettingGamesListPayload(guild, state));
    }
    return safeEditReply(interaction, buildSettingHomePayload(guild, state));
  }

  // เลือกเกมจาก Dropdown
  if (customId === "kuma_setv2_pick_game") {
    const gameId = parseInt(interaction.values?.[0], 10);
    await safeDeferUpdate(interaction);
    const state = await fetchGuildMinigameState(guild, supabase);
    return safeEditReply(interaction, buildSettingGameDetailPayload(guild, state, gameId));
  }

  // เปิด/ปิดใช้งานเกม
  if (customId.startsWith("kuma_setv2_toggle:")) {
    const gameId = parseInt(customId.split(":")[1], 10);
    const game = GAME_BY_ID[gameId];
    const state = await fetchGuildMinigameState(guild, supabase);
    if (game?.isPremium && !state.isPremium) {
      trackPremiumView("setting_toggle_locked", guild, interaction.user?.id);
      return interaction.reply(buildPremiumUpsellV2());
    }
    const row = state.channelMap.get(gameId);
    const ch = row?.channel_id ? guild.channels.cache.get(row.channel_id) : null;

    if (!ch) {
      // ยังไม่มีห้อง -> เปิดเมนูเลือกห้องแบบซ่อน
      return interaction.reply({
        flags: FLAG_V2 | MessageFlags.Ephemeral,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content: `## ${KUMA_EMOJIS.WARNING_ALT}︰\`เกมนี้ยังไม่ได้ผูกห้องครับ\`\n- ลองเลือกห้องข้อความด้านล่างเพื่อผูกและเปิดใช้งานทันทีได้เลย`,
              },
              { type: 14, spacing: 1, divider: false },
              {
                type: 1,
                components: [
                  {
                    type: 8,
                    custom_id: `kuma_setv2_bind_select:${gameId}:${interaction.message?.id || ""}`,
                    channel_types: [ChannelType.GuildText, ChannelType.GuildForum, ChannelType.PublicThread],
                    min_values: 1,
                    max_values: 1,
                    placeholder: "💬︲เลือกห้องข้อความ / ฟอรั่ม / โพสต์ที่จะเปิดเล่นเกมนี้ . . .",
                  },
                ],
              },
            ],
          },
        ],
      });
    }

    const nextActive = !row.is_active;
    if (nextActive && state.activeCount >= state.maxGames) {
      if (!state.isPremium) {
        trackPremiumView("setting_quota_limit", guild, interaction.user?.id);
        return interaction.reply(buildPremiumUpsellV2());
      }
      return interaction.reply(
        buildKumaNoticeCard({
          variant: "warning",
          title: `เปิดครบโควตา ${state.maxGames} เกมแล้วครับ`,
          ephemeral: true,
        })
      );
    }

    await safeDeferUpdate(interaction);
    if (supabase) {
      await supabase.from("tenant_minigame_settings").upsert(
        {
          guild_id: guild.id,
          game_id: gameId,
          enabled: nextActive,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "guild_id,game_id" }
      );
    }
    invalidateSettingsCache(guild.id);
    clearActiveTenantSession(guild.id, ch.id);
    if (nextActive && typeof spawnQuestion === "function") {
      await spawnQuestion(client, ch, gameId, guild.id, supabase).catch((e) => {
        console.warn(`[kuma-setv2] toggle spawnQuestion game ${gameId} error:`, e.message);
      });
    }

    const updatedState = await fetchGuildMinigameState(guild, supabase);
    return safeEditReply(interaction, buildSettingGameDetailPayload(guild, updatedState, gameId));
  }

  // ปุ่มเลือกห้องใหม่ -> ส่ง ChannelSelectMenu แบบซ่อน
  if (customId.startsWith("kuma_setv2_bind:")) {
    const gameId = parseInt(customId.split(":")[1], 10);
    const game = GAME_BY_ID[gameId];
    const plan = await getTenantPlan(guild.id, supabase);
    if (game?.isPremium && !plan?.isPremium) {
      trackPremiumView("setting_bind_locked", guild, interaction.user?.id);
      return interaction.reply(buildPremiumUpsellV2());
    }
    return interaction.reply({
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content: `## ${KUMA_EMOJIS.KUMA_PENCIL}︲__\` เลือกห้องใหม่ ₊ ${game?.name || `เกม #${gameId}`} \`__\n- เลือกห้องข้อความ, ฟอรั่ม (Forum) หรือโพสต์ (Thread) ที่ต้องการให้คุมะส่งโจทย์เกมนี้ด้านล่างเลยครับ`,
            },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  type: 8,
                  custom_id: `kuma_setv2_bind_select:${gameId}:${interaction.message?.id || ""}`,
                  channel_types: [ChannelType.GuildText, ChannelType.GuildForum, ChannelType.PublicThread],
                  min_values: 1,
                  max_values: 1,
                  placeholder: "💬︲เลือกห้องข้อความ / ฟอรั่ม / โพสต์ . . .",
                },
              ],
            },
          ],
        },
      ],
    });
  }

  // เลือกห้องจาก ChannelSelectMenu (ephemeral -> ผูกห้อง & Edit การ์ดหลัก)
  if (customId.startsWith("kuma_setv2_bind_select:")) {
    const [, gameIdStr, mainMsgId] = customId.split(":");
    const gameId = parseInt(gameIdStr, 10);
    const game = GAME_BY_ID[gameId];
    const plan = await getTenantPlan(guild.id, supabase);
    if (game?.isPremium && !plan?.isPremium) {
      trackPremiumView("setting_bind_locked", guild, interaction.user?.id);
      return interaction.reply(buildPremiumUpsellV2());
    }
    if (!(await safeDeferUpdate(interaction))) return;
    const channelId = interaction.values?.[0];
    const selectedCh = channelId
      ? guild.channels.cache.get(channelId) || (await guild.channels.fetch(channelId).catch(() => null))
      : null;
    if (!selectedCh) {
      return safeEditReply(
        interaction,
        buildKumaNoticeCard({ variant: "warning", title: "คุมะไม่พบห้องที่เลือกครับ ลองเลือกใหม่อีกครั้งนะครับ", ephemeral: false })
      );
    }

    const prevState = await fetchGuildMinigameState(guild, supabase);
    if (game?.isPremium && !prevState.isPremium) {
      trackPremiumView("setting_bind_locked", guild, interaction.user?.id);
      return safeEditReply(interaction, buildKumaNoticeCard({
        variant: "warning",
        title: "เกมนี้ต้องใช้แผน Premium ครับ",
        description: `อัปเกรดเป็น Premium เพื่อปลดล็อกเกมทั้งหมด ${WIZARD_GAMES_CATALOG.length} เกมครับ`,
        withSupportButton: true,
        ephemeral: false,
      }));
    }
    const existingBindRow = prevState.channelMap.get(gameId);
    const alreadyActiveBind = Boolean(
      existingBindRow?.is_active && existingBindRow?.channel_id && guild.channels.cache.has(existingBindRow.channel_id)
    );
    if (!alreadyActiveBind && prevState.activeCount >= prevState.maxGames) {
      if (!prevState.isPremium) {
        trackPremiumView("setting_bind_quota_limit", guild, interaction.user?.id);
      }
      return safeEditReply(interaction, buildKumaNoticeCard({
        variant: "warning",
        title: `เปิดครบโควตา ${prevState.maxGames} เกมแล้วครับ`,
        description: !prevState.isPremium
          ? "แผน Standard เปิดได้สูงสุด 5 เกมครับ กรุณาปิดเกมเดิมก่อนเลือกห้องให้เกมใหม่ หรืออัปเกรดเป็น Premium ครับ"
          : "เปิดครบทุกเกมตามโควตาแล้วครับ",
        withSupportButton: !prevState.isPremium,
        ephemeral: false,
      }));
    }

    let targetCh = selectedCh;
    // ถ้าเลือก Forum Channel -> สร้างโพสต์ (Thread) ใหม่ใน Forum ให้อัตโนมัติแล้วผูกกับโพสต์นั้น
    if (selectedCh.type === ChannelType.GuildForum) {
      const createdThread = await selectedCh.threads
        .create({
          name: game?.defaultChannelName || `🎮︰เกม-${gameId}`,
          message: {
            content: `🎮 **ห้องเล่นมินิเกม ${game?.name || `#${gameId}`}** — สามารถเล่นและตอบคำถามในโพสต์นี้ได้เลยครับ!`,
          },
        })
        .catch((err) => {
          console.warn(`[kuma-setv2] create forum post error:`, err.message);
          return null;
        });

      if (!createdThread) {
        return safeEditReply(
          interaction,
          buildKumaNoticeCard({
            variant: "warning",
            title: "คุมะสร้างโพสต์ในฟอรั่มไม่สำเร็จครับ",
            description: "ลองเช็กสิทธิ์ **Create Public Threads** / **Send Messages in Threads** ในฟอรั่มนั้นแล้วลองใหม่อีกครั้งนะครับ",
            withSupportButton: true,
            ephemeral: false,
          })
        );
      }
      targetCh = createdThread;
    }

    const prevChannelId = existingBindRow?.channel_id;
    if (prevChannelId && prevChannelId !== targetCh.id) {
      clearActiveTenantSession(guild.id, prevChannelId);
    }

    if (supabase) {
      await supabase.from("tenant_minigame_channels").upsert(
        {
          guild_id: guild.id,
          game_id: gameId,
          channel_id: targetCh.id,
        },
        { onConflict: "guild_id,game_id" }
      );
      await supabase.from("tenant_minigame_settings").upsert(
        {
          guild_id: guild.id,
          game_id: gameId,
          enabled: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "guild_id,game_id" }
      );
    }
    invalidateSettingsCache(guild.id);
    clearActiveTenantSession(guild.id, targetCh.id);
    if (typeof spawnQuestion === "function") {
      await spawnQuestion(client, targetCh, gameId, guild.id, supabase).catch((e) => {
        console.warn(`[kuma-setv2] bind spawnQuestion game ${gameId} error:`, e.message);
      });
    }

    const mainEntry = settingMainMessages.get(mainMsgId);
    if (mainEntry?.message) {
      const updatedState = await fetchGuildMinigameState(guild, supabase);
      await mainEntry.message.edit(buildSettingGameDetailPayload(guild, updatedState, gameId)).catch(() => { });
    }

    return safeEditReply(
      interaction,
      buildKumaNoticeCard({
        variant: "success",
        title: `ผูกเกม ${GAME_BY_ID[gameId]?.name || `#${gameId}`} กับห้อง <#${targetCh.id}> และส่งโจทย์ให้แล้วครับ`,
        ephemeral: false,
      })
    );
  }

  // ปุ่มสร้างห้องอัตโนมัติสำหรับเกมนั้น (ไม่ถามซ้ำ: ถ้ามีหมวดเกมเดิมอยู่ใส่หมวดเดิม ถ้าไม่มีให้สร้างแค่ห้องให้ย้ายเอง)
  if (customId.startsWith("kuma_setv2_autocreate:")) {
    const gameId = parseInt(customId.split(":")[1], 10);
    const game = GAME_BY_ID[gameId];
    if (!game) return interaction.deferUpdate().catch(() => {});

    // Defer ทันทีภายใน 3 วินาที ก่อนยิง DB / Discord API ป้องกัน Unknown interaction
    if (!(await safeDeferUpdate(interaction))) return;

    const state = await fetchGuildMinigameState(guild, supabase);
    if (game.isPremium && !state.isPremium) {
      trackPremiumView("setting_autocreate_locked", guild, interaction.user?.id);
      return safeFollowUp(interaction, buildPremiumUpsellV2());
    }

    const existingRow = state.channelMap.get(gameId);
    const alreadyActive = Boolean(
      existingRow?.is_active && existingRow?.channel_id && guild.channels.cache.has(existingRow.channel_id)
    );
    if (!alreadyActive && state.activeCount >= state.maxGames) {
      if (!state.isPremium) {
        trackPremiumView("setting_autocreate_quota_limit", guild, interaction.user?.id);
        return safeFollowUp(interaction, buildPremiumUpsellV2());
      }
      return safeFollowUp(
        interaction,
        buildKumaNoticeCard({
          variant: "warning",
          title: `เปิดครบโควตา ${state.maxGames} เกมแล้วครับ`,
          ephemeral: true,
        })
      );
    }

    const botMember = guild.members.me || (await guild.members.fetchMe().catch(() => null));
    if (!botMember?.permissions?.has(PermissionFlagsBits.ManageChannels)) {
      return safeFollowUp(
        interaction,
        buildKumaNoticeCard({
          variant: "warning",
          title: "สิทธิ์บอทไม่เพียงพอ",
          description: "คุมะไม่มีสิทธิ์ **Manage Channels** จึงไม่สามารถสร้างห้องอัตโนมัติได้ครับ",
          withSupportButton: true,
          ephemeral: true,
        })
      );
    }

    // หาหมวดหมู่จากห้องเกมอื่นที่มีอยู่แล้วในเซิร์ฟ (ถ้าไม่มีให้สร้างแค่ห้องเปล่าๆ ไม่สร้างหมวดใหม่)
    let targetParentId = null;
    for (const row of state.channelMap.values()) {
      if (!row?.channel_id) continue;
      const ch = guild.channels.cache.get(row.channel_id);
      if (ch?.parentId) {
        targetParentId = ch.parentId;
        break;
      }
    }

    const createOpts = {
      name: game.defaultChannelName,
      type: ChannelType.GuildText,
      topic: DEFAULT_GAME_CHANNEL_TOPIC,
    };
    if (targetParentId) {
      createOpts.parent = targetParentId;
    }

    const newCh = await guild.channels.create(createOpts).catch((err) => {
      console.warn(`[kuma-setv2] autocreate channel error:`, err.message);
      return null;
    });

    if (!newCh) {
      return safeFollowUp(
        interaction,
        buildKumaNoticeCard({
          variant: "warning",
          title: "คุมะสร้างห้องไม่สำเร็จครับ",
          description: "ลองเช็กสิทธิ์ Manage Channels หรือตำแหน่งยศของคุมะแล้วลองใหม่อีกครั้งนะครับ",
          withSupportButton: true,
          ephemeral: true,
        })
      );
    }

    if (existingRow?.channel_id && existingRow.channel_id !== newCh.id) {
      clearActiveTenantSession(guild.id, existingRow.channel_id);
    }

    if (supabase) {
      await supabase.from("tenant_minigame_channels").upsert(
        {
          guild_id: guild.id,
          game_id: gameId,
          channel_id: newCh.id,
        },
        { onConflict: "guild_id,game_id" }
      );
      await supabase.from("tenant_minigame_settings").upsert(
        {
          guild_id: guild.id,
          game_id: gameId,
          enabled: true,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "guild_id,game_id" }
      );
    }

    invalidateSettingsCache(guild.id);
    clearActiveTenantSession(guild.id, newCh.id);
    if (typeof spawnQuestion === "function") {
      await spawnQuestion(client, newCh, gameId, guild.id, supabase).catch((e) => {
        console.warn(`[kuma-setv2] autocreate spawnQuestion game ${gameId} error:`, e.message);
      });
    }

    const updatedState = await fetchGuildMinigameState(guild, supabase);
    const updatedPayload = buildSettingGameDetailPayload(guild, updatedState, gameId);
    let panelUpdated = false;
    if (interaction.message && typeof interaction.message.edit === "function") {
      const edited = await interaction.message.edit(updatedPayload).catch(() => null);
      if (edited) panelUpdated = true;
    }
    if (!panelUpdated) {
      await safeEditReply(interaction, updatedPayload);
    }
    return safeFollowUp(
      interaction,
      buildKumaNoticeCard({
        variant: "success",
        title: `สร้างห้อง <#${newCh.id}> สำหรับเกม ${game.name} และส่งโจทย์แรกให้แล้วครับ`,
        ephemeral: true,
      })
    );
  }

  // ปุ่มแก้ไขแต้มรางวัล -> เปิด Modal (Min - Max ค่าเริ่มต้น 10 - 15)
  if (customId.startsWith("kuma_setv2_points:")) {
    const gameId = parseInt(customId.split(":")[1], 10);
    const plan = await getTenantPlan(guild.id, supabase);
    if (!plan?.isPremium) {
      trackPremiumView("setting_points_locked", guild, interaction.user?.id);
      return interaction.reply(buildPremiumUpsellV2());
    }
    const state = await fetchGuildMinigameState(guild, supabase);
    const curPts = state.pointsMap.get(gameId) || { min: 10, max: 15 };
    const game = GAME_BY_ID[gameId];
    const modal = new ModalBuilder()
      .setCustomId(`kuma_setv2_points_modal:${gameId}:${interaction.message?.id || ""}`)
      .setTitle(`แก้ไขแต้ม: ${(game?.name || `เกม #${gameId}`).slice(0, 32)}`);
    const minInput = new TextInputBuilder()
      .setCustomId("points_min")
      .setLabel("แต้มต่ำสุดต่อข้อ (Min: 1 - 1,000)")
      .setStyle(TextInputStyle.Short)
      .setValue(String(curPts.min))
      .setPlaceholder("เช่น 10 (ห้ามกรอก 0)")
      .setMinLength(1)
      .setMaxLength(4)
      .setRequired(true);
    const maxInput = new TextInputBuilder()
      .setCustomId("points_max")
      .setLabel("แต้มสูงสุดต่อข้อ (Max: 1 - 1,000)")
      .setStyle(TextInputStyle.Short)
      .setValue(String(curPts.max))
      .setPlaceholder("เช่น 15 (ต้องมากกว่าหรือเท่ากับ Min)")
      .setMinLength(1)
      .setMaxLength(4)
      .setRequired(true);
    modal.addComponents(
      new ActionRowBuilder().addComponents(minInput),
      new ActionRowBuilder().addComponents(maxInput)
    );
    return interaction.showModal(modal);
  }

  // ปุ่มปรับระดับความยากรายเกม -> เปิด SelectMenu
  if (customId.startsWith("kuma_setv2_diff:")) {
    const gameId = parseInt(customId.split(":")[1], 10);
    if (!DIFFICULTY_GAME_IDS.has(gameId)) {
      return interaction.reply(buildKumaNoticeCard({ variant: "warning", title: "เกมนี้ยังไม่รองรับการเลือกระดับความยากครับ", ephemeral: true }));
    }
    const deferred = await safeDeferReply(interaction, { flags: FLAG_V2 | MessageFlags.Ephemeral });
    if (!deferred) return;

    let curMode = "all";
    if (supabase) {
      const { data: diffRow } = await supabase
        .from("tenant_minigame_settings")
        .select("difficulty_mode")
        .eq("guild_id", guild.id)
        .eq("game_id", gameId)
        .maybeSingle();
      if (diffRow?.difficulty_mode) curMode = diffRow.difficulty_mode;
    }
    const game = GAME_BY_ID[gameId];
    const mainMsgId = interaction.message?.id || "";

    return safeEditReply(interaction, {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content:
                `### 🎚️︲เลือกระดับความยาก: ${game?.name || `เกม #${gameId}`}\n` +
                `> ปัจจุบัน: **${DIFFICULTY_MODE_LABELS[curMode] || "สุ่มทุกระดับ"}**\n` +
                `-# ใช้ได้ฟรีทุกแพ็กเกจ (แต้มรางวัลต่อข้อยังคงเดิมตามที่ตั้งไว้ครับ)`,
            },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  type: 3,
                  custom_id: `kuma_setv2_diff_select:${gameId}:${mainMsgId}`,
                  placeholder: "เลือกระดับความยากที่ต้องการ...",
                  options: [
                    { label: "🎲 สุ่มทุกระดับ (แนะนำ)", value: "all", description: "สุ่มโจทย์ทั้งง่าย ปานกลาง และยากปนกัน", default: curMode === "all" },
                    { label: "🟢 ง่าย", value: "easy", description: "เฉพาะโจทย์ระดับง่าย", default: curMode === "easy" },
                    { label: "🟡 ปานกลาง", value: "medium", description: "เฉพาะโจทย์ระดับปานกลาง", default: curMode === "medium" },
                    { label: "🔴 ยาก", value: "hard", description: "เฉพาะโจทย์ระดับยาก", default: curMode === "hard" },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
  }

  // บันทึกระดับความยากที่เลือก
  if (customId.startsWith("kuma_setv2_diff_select:")) {
    const [, gameIdStr, mainMsgId] = customId.split(":");
    const gameId = parseInt(gameIdStr, 10);
    const selectedMode = interaction.values?.[0] || "all";
    const validMode = ["all", "easy", "medium", "hard"].includes(selectedMode) ? selectedMode : "all";

    const deferred = await safeDeferUpdate(interaction);
    if (!deferred) return;

    if (supabase) {
      await supabase
        .from("tenant_minigame_settings")
        .upsert(
          { guild_id: guild.id, game_id: gameId, difficulty_mode: validMode },
          { onConflict: "guild_id,game_id" }
        );
    }
    invalidateSettingsCache(guild.id);

    if (mainMsgId && interaction.channel) {
      const mainMsg = await interaction.channel.messages.fetch(mainMsgId).catch(() => null);
      if (mainMsg) {
        const state = await fetchGuildMinigameState(guild, supabase);
        await mainMsg.edit(buildSettingGameDetailPayload(guild, state, gameId)).catch(() => {});
      }
    }

    return safeEditReply(
      interaction,
      buildKumaNoticeCard({
        variant: "success",
        title: `ตั้งค่าระดับความยากเป็น "${DIFFICULTY_MODE_LABELS[validMode]}" เรียบร้อยแล้วครับ`,
        description: "โจทย์ใหม่ที่ส่งในครั้งถัดไปจะใช้ระดับความยากนี้ทันทีครับ",
        ephemeral: false,
      })
    );
  }

  // ปุ่มตั้งค่าแต้มข้ามโจทย์ -> เปิด Modal
  if (customId === "kuma_setv2_skip_btn") {
    let currentSkipCost = 10;
    try {
      const { getTenantPenaltyConfig } = require("./minigamesCommands");
      if (typeof getTenantPenaltyConfig === "function") {
        const penaltyCfg = await getTenantPenaltyConfig(supabase, guild.id).catch(() => null);
        if (typeof penaltyCfg?.skipCost === "number") currentSkipCost = penaltyCfg.skipCost;
      }
    } catch {}
    const modal = new ModalBuilder()
      .setCustomId(`kuma_setv2_skip_modal:${interaction.message?.id || ""}`)
      .setTitle("ตั้งค่าแต้มข้ามโจทย์");
    const skipInput = new TextInputBuilder()
      .setCustomId("skip_cost")
      .setLabel("แต้มข้ามโจทย์ (0 = ปิด, สูงสุด 10,000)")
      .setStyle(TextInputStyle.Short)
      .setValue(String(currentSkipCost))
      .setPlaceholder("เช่น 10 (ใส่ 0 เพื่อปิดปุ่มข้ามโจทย์)")
      .setMinLength(1)
      .setMaxLength(5)
      .setRequired(true);
    modal.addComponents(new ActionRowBuilder().addComponents(skipInput));
    return interaction.showModal(modal);
  }

  // รีเซ็ตโจทย์ (รายเกม หรือ รีเซ็ตทุกเกมที่เปิดอยู่)
  if (customId === "kuma_setv2_reset_select") {
    const val = interaction.values?.[0];
    const deferred = await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: true });
    if (!deferred) return;

    const state = await fetchGuildMinigameState(guild, supabase);
    const targets = [];
    if (val === "reset_all") {
      for (const g of WIZARD_GAMES_CATALOG) {
        const r = state.channelMap.get(g.id);
        const ch = r?.channel_id ? guild.channels.cache.get(r.channel_id) : null;
        if (r?.is_active && ch) targets.push({ gameId: g.id, name: g.name, channel: ch });
      }
    } else if (val?.startsWith("reset_")) {
      const gid = parseInt(val.replace("reset_", ""), 10);
      const r = state.channelMap.get(gid);
      const ch = r?.channel_id ? guild.channels.cache.get(r.channel_id) : null;
      if (ch) targets.push({ gameId: gid, name: GAME_BY_ID[gid]?.name || `#${gid}`, channel: ch });
    }

    if (targets.length === 0) {
      return safeEditReply(
        interaction,
        buildKumaNoticeCard({ variant: "warning", title: "ไม่พบห้องเกมที่เปิดใช้งานอยู่ให้รีเซ็ตครับ", ephemeral: false })
      );
    }

    for (const t of targets) {
      clearActiveTenantSession(guild.id, t.channel.id);
      if (typeof spawnQuestion === "function") {
        await spawnQuestion(client, t.channel, t.gameId, guild.id, supabase).catch((e) => {
          console.warn(`[kuma-setv2] reset spawnQuestion game ${t.gameId} error:`, e.message);
        });
      }
    }

    const summary =
      val === "reset_all"
        ? `คุมะรีเซ็ตและส่งโจทย์ใหม่ให้ครบทั้ง ${targets.length} เกมเรียบร้อยแล้วครับ`
        : `คุมะรีเซ็ตเกม ${targets[0].name} และส่งโจทย์ใหม่เข้าห้อง <#${targets[0].channel.id}> เรียบร้อยแล้วครับ`;

    return safeEditReply(interaction, buildKumaNoticeCard({ variant: "success", title: summary, ephemeral: false }));
  }
}

async function handleSettingV2PointsModal(interaction, supabase) {
  const [, gameIdStr, mainMsgId] = interaction.customId.split(":");
  const gameId = parseInt(gameIdStr, 10);
  const plan = await getTenantPlan(interaction.guildId, supabase);
  if (!plan?.isPremium) {
    trackPremiumView("setting_points_modal_locked", interaction.guild, interaction.user?.id);
    return interaction.reply(buildPremiumUpsellV2());
  }
  const rawMin = interaction.fields.getTextInputValue("points_min")?.trim() || "";
  const rawMax = interaction.fields.getTextInputValue("points_max")?.trim() || "";

  // ตรวจสอบว่าเป็นตัวเลขจำนวนเต็มบวกเท่านั้น (ห้ามทศนิยม, ตัวอักษร, ช่องว่าง, หรือค่าติดลบ)
  if (!/^\d+$/.test(rawMin) || !/^\d+$/.test(rawMax)) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "กรุณากรอกเฉพาะตัวเลขจำนวนเต็มเท่านั้นนะครับ",
        description: "ห้ามใส่ตัวอักษร ทศนิยม หรือเครื่องหมายติดลบ",
        ephemeral: true,
      })
    );
  }

  const minPts = parseInt(rawMin, 10);
  const maxPts = parseInt(rawMax, 10);

  if (minPts <= 0 || maxPts <= 0) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "ห้ามกรอก 0 นะครับ",
        description: "ทั้งค่า Min และ Max ต้องมีค่าตั้งแต่ **1** ขึ้นไปครับ",
        ephemeral: true,
      })
    );
  }

  if (minPts > 1000 || maxPts > 1000) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "จำนวนแต้มเกินขีดจำกัดครับ",
        description: "สามารถตั้งค่า Min และ Max ได้ไม่เกิน **1,000** แต้มต่อข้อครับ",
        ephemeral: true,
      })
    );
  }

  if (maxPts < minPts) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "ค่า Max น้อยกว่าค่า Min ไม่ได้นะครับ",
        description: `เธอกรอก Min = **${minPts}** แต่ Max = **${maxPts}** (ค่า Max ต้องมากกว่าหรือเท่ากับ Min ครับ)`,
        ephemeral: true,
      })
    );
  }

  if (supabase) {
    const { error: upsertErr } = await supabase.from("tenant_minigame_settings").upsert(
      {
        guild_id: interaction.guildId,
        game_id: gameId,
        points_per_win: minPts,
        points_per_win_max: maxPts,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "guild_id,game_id" }
    );
    if (upsertErr) {
      return interaction.reply(
        buildKumaNoticeCard({
          variant: "warning",
          title: "คุมะบันทึกแต้มรางวัลไม่สำเร็จครับ",
          description: upsertErr.message,
          withSupportButton: true,
          ephemeral: true,
        })
      );
    }
  }
  if (typeof invalidateSettingsCache === "function") {
    invalidateSettingsCache(interaction.guildId);
  }

  const mainEntry = settingMainMessages.get(mainMsgId);
  if (mainEntry?.message && interaction.guild) {
    const updatedState = await fetchGuildMinigameState(interaction.guild, supabase);
    await mainEntry.message.edit(buildSettingGameDetailPayload(interaction.guild, updatedState, gameId)).catch(() => { });
  }

  const rangeText = minPts === maxPts ? `${minPts} แต้ม` : `${minPts}–${maxPts} แต้ม`;
  return interaction.reply(
    buildKumaNoticeCard({
      variant: "success",
      title: `อัปเดตแต้มเกม ${GAME_BY_ID[gameId]?.name || `#${gameId}`} เป็น ${rangeText} เรียบร้อยแล้วครับ`,
      ephemeral: true,
    })
  );
}

// =============================================================================
// PART 3: /ดูเฉลย -> Quick-Install เมื่อห้องยังไม่มีเกมและเหลือโควตา
// =============================================================================

async function buildRevealNoGamePayload(guild, supabase) {
  const state = await fetchGuildMinigameState(guild, supabase);
  const hasQuota = state.activeCount < state.maxGames;

  if (!hasQuota) {
    return buildKumaNoticeCard({
      variant: "warning",
      title: "คุมะไม่พบมินิเกมในห้องนี้นะครับ",
      ephemeral: true,
    });
  }

  const options = WIZARD_GAMES_CATALOG.filter((g) => !(g.isPremium && !state.isPremium)).map((g) => ({
    label: g.name,
    value: String(g.id),
    description: g.desc,
    emoji: g.emojiObj,
  }));

  return {
    flags: FLAG_V2 | MessageFlags.Ephemeral,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `## ${KUMA_EMOJIS.WARNING_ALT}︰\`คุมะไม่พบมินิเกมในห้องนี้นะครับ\`\n` +
              "- เธออยากติดตั้งเกมอะไรลงห้องนี้เลยมั้ยครับ เดี๋ยวผมติดตั้งให้เธอภายใน **__5 วินาที__** เลย!",
          },
          { type: 14, spacing: 1, divider: false },
          {
            type: 1,
            components: [
              {
                type: 3,
                custom_id: "kuma_reveal_quick_install",
                placeholder: "🎮︲เลือกเกมที่ต้องการติดตั้ง . . .",
                min_values: 1,
                max_values: 1,
                options: options.slice(0, 25),
              },
            ],
          },
        ],
      },
    ],
  };
}

async function handleRevealQuickInstall(interaction, supabase, client) {
  const { guild, channel, member } = interaction;
  if (!guild || !channel || !hasAdminPerm(member)) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "คำสั่งนี้คุมะจะให้เฉพาะแอดมินเท่านั้นที่ใช้ติดตั้งเกมได้ครับ",
        ephemeral: true,
      })
    );
  }

  const gameId = parseInt(interaction.values?.[0], 10);
  const game = GAME_BY_ID[gameId];
  if (!game) return interaction.deferUpdate().catch(() => { });

  const state = await fetchGuildMinigameState(guild, supabase);
  if ((game.isPremium && !state.isPremium) || (!state.isPremium && state.activeCount >= state.maxGames)) {
    trackPremiumView("reveal_quick_install_locked", guild, interaction.user?.id);
    return interaction.reply(buildPremiumUpsellV2());
  }

  await safeDeferUpdate(interaction);
  if (supabase) {
    await supabase.from("tenant_minigame_channels").upsert(
      {
        guild_id: guild.id,
        game_id: gameId,
        channel_id: channel.id,
      },
      { onConflict: "guild_id,game_id" }
    );
    await supabase.from("tenant_minigame_settings").upsert(
      {
        guild_id: guild.id,
        game_id: gameId,
        enabled: true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "guild_id,game_id" }
    );
  }
  invalidateSettingsCache(guild.id);
  clearActiveTenantSession(guild.id, channel.id);
  if (typeof spawnQuestion === "function") {
    await spawnQuestion(client, channel, gameId, guild.id, supabase).catch((e) => {
      console.warn(`[kuma-reveal] quick install spawnQuestion game ${gameId} error:`, e.message);
    });
  }

  return safeEditReply(
    interaction,
    buildKumaNoticeCard({
      variant: "success",
      title: `ติดตั้งเกม ${game.name} ลงห้องนี้เรียบร้อยแล้วครับ`,
      ephemeral: false,
    })
  );
}

async function handleSettingV2SkipModal(interaction, supabase) {
  const [, mainMsgId] = interaction.customId.split(":");
  const rawCost = interaction.fields.getTextInputValue("skip_cost")?.trim() || "";
  if (!/^\d+$/.test(rawCost)) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "กรุณากรอกเฉพาะตัวเลขจำนวนเต็มเท่านั้นนะครับ",
        description: "ใส่ 0 เพื่อปิดการใช้งานปุ่มข้ามโจทย์ หรือระบุ 1–10,000 แต้มครับ",
        ephemeral: true,
      })
    );
  }
  const skipCost = parseInt(rawCost, 10);
  if (skipCost < 0 || skipCost > 10000) {
    return interaction.reply(
      buildKumaNoticeCard({
        variant: "warning",
        title: "จำนวนแต้มข้ามโจทย์ไม่ถูกต้องครับ",
        description: "สามารถตั้งค่าได้ตั้งแต่ 0 ถึง 10,000 แต้มครับ",
        ephemeral: true,
      })
    );
  }

  const deferred = await safeDeferReply(interaction, { flags: FLAG_V2 | MessageFlags.Ephemeral });
  if (!deferred) return;

  if (supabase) {
    await supabase
      .from("tenant_configs")
      .upsert(
        { guild_id: interaction.guildId, minigame_skip_cost: skipCost },
        { onConflict: "guild_id" }
      );
  }

  try {
    const { invalidateTenantPenaltyConfigCache } = require("./minigamesCommands");
    if (typeof invalidateTenantPenaltyConfigCache === "function") {
      invalidateTenantPenaltyConfigCache(interaction.guildId);
    }
  } catch {}

  if (mainMsgId && interaction.channel) {
    const mainMsg = await interaction.channel.messages.fetch(mainMsgId).catch(() => null);
    if (mainMsg) {
      const state = await fetchGuildMinigameState(interaction.guild, supabase);
      await mainMsg.edit(buildSettingBehaviorPayload(interaction.guild, state)).catch(() => {});
    }
  }

  return safeEditReply(
    interaction,
    buildKumaNoticeCard({
      variant: "success",
      title:
        skipCost === 0
          ? "ปิดใช้งานปุ่มข้ามโจทย์เรียบร้อยแล้วครับ"
          : `ตั้งค่าแต้มข้ามโจทย์เป็น ${skipCost} แต้มเรียบร้อยแล้วครับ`,
      description: "จะมีผลกับโจทย์ข้อใหม่ที่ส่งหลังจากนี้ครับ",
      ephemeral: false,
    })
  );
}

module.exports = {
  WIZARD_GAMES_CATALOG,
  buildPremiumUpsellV2,
  fetchGuildMinigameState,
  buildSettingHomePayload,
  buildSettingBehaviorPayload,
  handleSetupGamesV2,
  handleSetupV2Interaction,
  handleSettingGamesV2,
  handleSettingV2Interaction,
  handleSettingV2PointsModal,
  handleSettingV2SkipModal,
  buildRevealNoGamePayload,
  handleRevealQuickInstall,
};
