// ===================================================
// kumaPresenceService.js — ระบบหมุนเวียน Status / Presence สำหรับ Kuma Bot
// หมุนเวียนสถานะอัตโนมัติ 5 รูปแบบตามลำดับ พร้อม Rate Limit Cooldown Protection
// ===================================================

const { ActivityType } = require("discord.js");

// หมุนสถานะทุกๆ 30 วินาที (ปลอดภัยจาก Discord Gateway Rate Limit 5 ครั้ง / 20 วินาที)
const ROTATION_INTERVAL_MS = 30 * 1000;
// ดึงข้อมูลสถิติจาก Supabase ทุกๆ 30 นาทีผ่าน RPC (~80 bytes/ครั้ง แทนการสแกนทั้งตาราง)
const STATS_REFRESH_INTERVAL_MS = 30 * 60 * 1000;

const GAME_NAMES = {
  1: "เติมคำศัพท์-ไทย",
  2: "เติมคำศัพท์-อังกฤษ",
  3: "สุ่มโจทย์คณิต",
  4: "ทายคำจากคำใบ้",
  5: "ฟังเสียงตอบ-อังกฤษ",
  6: "พิมพ์ตามคำ-ไทย",
  7: "พิมพ์ตามคำ-อังกฤษ",
  8: "ทายคำแปล-อังกฤษ",
  9: "ทายคำแปล-ไทย",
  10: "เกมต่อคำ",
  11: "ฟังเสียงตอบ-ไทย",
  12: "จริงหรือเท็จ",
  13: "เรียงประโยค-อังกฤษ",
  15: "ทายธงประเทศ",
  16: "นับจำนวนอีโมจิ",
  17: "แก้สมการ & ลำดับคณิต",
  18: "สำนวนไทย & สุภาษิต",
  19: "ทายจังหวัดไทย",
  20: "ทายสีจากการผสม",
};

const cachedStats = {
  playerCount: 156,
  totalWins: 13250,
  popularGame: "สุ่มโจทย์คณิต",
};

let currentStatusIndex = 0;
let rotationTimer = null;
let statsTimer = null;

/**
 * ดึงสถิติจริงจาก Supabase ผ่าน RPC get_kuma_public_stats() (1 query ~80 bytes แทนการดึงทั้งตาราง)
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 */
async function refreshStatsFromDb(supabase) {
  if (!supabase) return;
  try {
    const { data, error } = await supabase.rpc("get_kuma_public_stats");
    if (error) {
      console.warn("⚠️ [KumaBot:Presence] ดึง get_kuma_public_stats ไม่สำเร็จ:", error.message);
      return;
    }

    if (data && typeof data === "object") {
      const playerCount = Number(data.player_count);
      const totalWins = Number(data.total_wins);
      const popularGameId = Number(data.popular_game_id);

      if (Number.isFinite(playerCount) && playerCount > 0) {
        cachedStats.playerCount = playerCount;
      }
      if (Number.isFinite(totalWins) && totalWins > 0) {
        cachedStats.totalWins = totalWins;
      }
      if (Number.isFinite(popularGameId) && GAME_NAMES[popularGameId]) {
        cachedStats.popularGame = GAME_NAMES[popularGameId];
      }
    }
  } catch (err) {
    console.warn("⚠️ [KumaBot:Presence] ไม่สามารถอัปเดตสถิติจาก DB ได้:", err.message);
  }
}

/**
 * สร้างรายการข้อความสถานะ 5 รูปแบบตามที่กำหนด
 * @param {import('discord.js').Client} client
 */
function getStatusList(client) {
  const serverCount = client.guilds?.cache?.size || 0;
  const memberCount = client.guilds?.cache?.reduce(
    (acc, g) => acc + (g.memberCount || 0),
    0
  ) || 0;

  return [
    // Status 1: บอทมินิเกมอันดับ #1 (ตัด — พัฒนาโดย Bear Cafe ครับ)
    "🎮 บอทมินิเกมอันดับ #1",

    // Status 2: กำลังเล่นอยู่ xx เซิร์ฟเวอร์ — xx คน
    `🟢 กำลังเล่นอยู่ ${serverCount.toLocaleString()} เซิร์ฟเวอร์ — ${memberCount.toLocaleString()} คน`,

    // Status 3: กำลังเล่นอยู่ xx คน (จำนวนผู้เล่นสะสม)
    `🟢 กำลังเล่นอยู่ ${cachedStats.playerCount.toLocaleString()} คน`,

    // Status 4: ยอดรอบชนะรวม xx รอบ
    `🟢 ยอดเล่นชนะรวม ${cachedStats.totalWins.toLocaleString()} รอบ`,

    // Status 5: เกมยอดนิยม {ชื่อเกม}
    `🎉 เกมยอดนิยม ${cachedStats.popularGame}`,
  ];
}

/**
 * อัปเดตสถานะของบอทไปยัง Discord Gateway
 * @param {import('discord.js').Client} client
 */
function updatePresence(client) {
  if (!client.user) return;

  const statuses = getStatusList(client);
  const statusText = statuses[currentStatusIndex % statuses.length];

  try {
    client.user.setPresence({
      activities: [
        {
          name: "custom",
          type: ActivityType.Custom,
          state: statusText,
        },
      ],
      status: "online",
    });
  } catch (err) {
    console.warn("⚠️ [KumaBot:Presence] อัปเดตสถานะไม่สำเร็จ:", err.message);
  }

  // เลื่อนไปสถานะถัดไป
  currentStatusIndex = (currentStatusIndex + 1) % statuses.length;
}

/**
 * ติดตั้งระบบหมุนเวียนสถานะสำหรับ Kuma Bot
 * @param {import('discord.js').Client} client
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 * @param {object} [options]
 * @param {boolean} [options.isDev]
 */
function setupKumaPresence(client, supabase, options = {}) {
  const isDev = Boolean(options.isDev);

  if (isDev) {
    // โหมด Dev: ยกเลิกการตั้งค่าและหมุนเวียน Status ของบอท
    if (rotationTimer) {
      clearInterval(rotationTimer);
      rotationTimer = null;
    }
    if (statsTimer) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
    console.log("⚡ [KumaBot:Presence] Dev Mode: ยกเลิกการตั้งค่า Status ของบอท");
    return;
  }

  // ดึงสถิติครั้งแรก
  refreshStatsFromDb(supabase).then(() => {
    updatePresence(client);
  });

  // ตั้งเวลาหมุนสถานะทุกๆ 30 วินาที
  if (rotationTimer) clearInterval(rotationTimer);
  rotationTimer = setInterval(() => {
    updatePresence(client);
  }, ROTATION_INTERVAL_MS);

  // ตั้งเวลาดึงสถิติใหม่จาก Supabase ทุกๆ 30 นาที
  if (statsTimer) clearInterval(statsTimer);
  statsTimer = setInterval(() => {
    refreshStatsFromDb(supabase);
  }, STATS_REFRESH_INTERVAL_MS);

  console.log("🎮 [KumaBot:Presence] เริ่มระบบหมุนเวียนสถานะ 5 รูปแบบเรียบร้อยแล้ว (เปลี่ยนทุก 30s)");
}

module.exports = {
  setupKumaPresence,
  getStatusList,
};
