// =============================================================================
// src/akari/commands/premiumMissionCommands.js
// คำสั่ง /ภารกิจพรีเมียม — แสดงความคืบหน้าภารกิจ Active-to-Earn รายวัน,
// สถานะสิทธิ์พรีเมียมกลาง (Unified Entitlements), คูลดาวน์ดันเซิร์ฟบนเว็บ และโควตาปฏิทิน
// =============================================================================

const { MessageFlags } = require("discord.js");
const { getGuildActivityProgress } = require("../services/kumaActivityRewardService");
const { safeDeferReply, safeRespond } = require("../../../utils/discordSafety");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const WEB_BASE_URL = (process.env.BEARCAFE_WEB_URL || "https://bearcafe4commu.vercel.app").replace(/\/$/, "");
const SUPPORT_SERVER_URL = "https://discord.gg/bearcafe";

function renderProgressBar(current, target, width = 10) {
  const ratio = Math.max(0, Math.min(1, target > 0 ? current / target : 0));
  const filled = Math.round(ratio * width);
  return "▰".repeat(filled) + "▱".repeat(Math.max(0, width - filled));
}

async function handlePremiumMissionCommand(interaction, supabase) {
  if (!interaction.guildId) {
    return safeRespond(interaction, {
      content: "คำสั่งนี้ใช้ได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  await safeDeferReply(interaction, { flags: FLAG_V2 | MessageFlags.Ephemeral });

  const progress = await getGuildActivityProgress(interaction.guildId, supabase);
  const ent = progress.entitlement;
  const rules = progress.rules;

  const sourceLabel =
    ent.premiumSource === "lifetime"
      ? "👑 **Premium ถาวร (Lifetime)**"
      : ent.premiumSource === "paid"
      ? "💎 **Paid Premium (แพ็กเกจรายเดือน)**"
      : ent.premiumSource === "earned"
      ? "🎁 **Earned Premium (ฟรีจากกิจกรรม)**"
      : "🌱 **Standard (แผนฟรี)**";

  const expLine = ent.expiresAt
    ? `<t:${Math.floor(new Date(ent.expiresAt).getTime() / 1000)}:F> (<t:${Math.floor(
        new Date(ent.expiresAt).getTime() / 1000
      )}:R>)`
    : ent.isPremium
    ? "ไม่มีวันหมดอายุ"
    : "—";

  const webStatusLine = progress.isApprovedOnWeb
    ? `<:50121checkmark:1358584609087946867> โปรโมตและผ่านการอนุมัติแล้ว (**${progress.server?.name || interaction.guild?.name}**)`
    : "<:68440x:1358584606911369226> **ยังไม่ได้โปรโมต (หรือรออนุมัติ)** — ต้องโปรโมตบน bear-cafe-web ก่อนจึงจะได้รับรางวัลอัตโนมัติ";

  const playersBar = renderProgressBar(progress.qualifiedPlayers, rules.MIN_QUALIFIED_PLAYERS);
  const winsBar = renderProgressBar(progress.countedWins, rules.MIN_COUNTED_WINS);

  const todayStatus =
    progress.rewardStatus === "granted_premium_and_boost"
      ? "<:50121checkmark:1358584609087946867> **ผ่านภารกิจวันนี้แล้ว!** ได้รับพรีเมียมฟรี +1 วัน และดันเซิร์ฟ 3 วันเรียบร้อย"
      : progress.rewardStatus === "boost_only_monthly_cap"
      ? "🔥 **ผ่านภารกิจวันนี้แล้ว!** ต่อสิทธิ์ดันเซิร์ฟ 3 วันเรียบร้อย *(โควตาพรีเมียมฟรีเดือนนี้ครบ 14/14 วันแล้ว)*"
      : progress.rewardStatus === "not_promoted"
      ? "⚠️ **ยอดเล่นวันนี้ครบแล้ว!** แต่ยังไม่ได้โปรโมตเซิร์ฟเวอร์บน bear-cafe-web"
      : "⏳ **กำลังสะสมความคืบหน้าวันนี้** (ระบบตรวจสอบอัตโนมัติทุก 5 นาที)";

  const buttons = [
    {
      type: 2,
      style: 5,
      label: progress.isApprovedOnWeb ? "︲ไปหน้า Bear Café" : "︲โปรโมตเซิร์ฟฟรี",
      emoji: { id: "1578424936374992998", name: "bearface", animated: true },
      url: `${WEB_BASE_URL}/`,
    },
    // Temporarily hidden: /calendar button
    // {
    //   type: 2,
    //   style: 5,
    //   label: "︲ปฏิทินกิจกรรม",
    //   emoji: { id: "1569807842242728026", name: "391906fire", animated: true },
    //   url: `${WEB_BASE_URL}/calendar`,
    // },
    {
      type: 2,
      style: 5,
      label: "︲อัปเกรด Paid Premium",
      emoji: { id: "1358584609087946867", name: "50121checkmark", animated: false },
      url: SUPPORT_SERVER_URL,
    },
  ];

  const payload = {
    flags: FLAG_V2 | MessageFlags.Ephemeral,
    components: [
      {
        type: 17,
        accent_color: ent.isPremium ? 15509584 : 7506394,
        components: [
          {
            type: 10,
            content:
              "## <:bee20000:1256669436350562355>︰__`𝖯𝗋𝖾𝗆𝗂𝗎𝗆 𝖬𝗂𝗌𝗌𝗂𝗈𝗇 ₊ ภารกิจรับพรีเมียมฟรี & บูสต์เว็บ 𓂃 `__",
          },
          { type: 14, spacing: 2 },
          {
            type: 10,
            content:
              `### 📊 สถานะแพ็กเกจเซิร์ฟเวอร์ปัจจุบัน\n` +
              `- แพ็กเกจ︰${sourceLabel}\n` +
              `- หมดอายุ︰${expLine}\n` +
              `- โควตาพรีเมียมฟรีเดือนนี้︰**${ent.earnedDaysThisMonth}/${rules.MONTHLY_EARNED_QUOTA} วัน** *(สะสมล่วงหน้าได้สูงสุด ${rules.ROLLING_CAP_DAYS} วัน • Streak ${ent.activeStreakDays} วัน)*\n` +
              `- สิทธิ์ปัจจุบัน︰มินิเกม **${ent.maxMinigames >= 99 ? "ไม่จำกัด" : `${ent.maxMinigames} เกม`}** • ร้านค้า **${ent.maxStoreItems} ชิ้น** • ดันเซิร์ฟทุก **${ent.bumpCooldownDays} วัน**`,
          },
          { type: 14, spacing: 2 },
          {
            type: 10,
            content:
              `### 🎯 ความคืบหน้าภารกิจวันนี้ (\`${progress.statDate}\`)\n` +
              `- การโปรโมตบนเว็บ︰${webStatusLine}\n` +
              `- ผู้เล่นไม่ซ้ำ (≥ ${rules.MIN_WINS_PER_PLAYER} ข้อ/คน)︰\`${playersBar}\` **${progress.qualifiedPlayers}/${rules.MIN_QUALIFIED_PLAYERS} คน**\n` +
              `- ยอดตอบถูกนับรวม (สูงสุด ${rules.MAX_COUNTED_WINS_PER_PLAYER} ข้อ/คน)︰\`${winsBar}\` **${progress.countedWins}/${rules.MIN_COUNTED_WINS} ข้อ**\n` +
              `- สถานะ︰${todayStatus}\n\n` +
              `-# กติกาป้องกันการปั๊ม: ไม่นับบอทและบัญชี Discord ที่อายุต่ำกว่า 7 วัน • เปลี่ยนวันเวลา 00:00 น. (เวลาไทย)`,
          },
          { type: 14, spacing: 1, divider: false },
          { type: 1, components: buttons },
        ],
      },
    ],
  };

  return safeRespond(interaction, payload);
}

module.exports = {
  handlePremiumMissionCommand,
};
