// src/features/coinGacha/coinGachaService.js
// Business Logic และ Database Service สำหรับระบบหมีโยนเหรียญ

const { getSupabaseClient } = require("../../services/supabaseClient");
const { sendRollLogWebhook } = require("./coinGachaWebhook");
const { ROLL_COOLDOWN_MS, ROLE_DUPLICATE_POINTS, ALLOWED_CLAIM_ROLES } = require("./coinGachaConfig");
const { addPointsWithCap } = require("../../utils/pointManager");

// In-Memory Cooldown Tracking (4 วินาที ป้องกันการสแปมปุ่ม)
const rollCooldowns = new Map();

// เคลียร์ RAM ทุก 10 นาที เพื่อป้องกัน Memory Leak
setInterval(() => {
  const now = Date.now();
  for (const [userId, ts] of rollCooldowns.entries()) {
    if (now - ts > 60000) {
      rollCooldowns.delete(userId);
    }
  }
}, 600000).unref();

/**
 * 1. ตรวจสอบคูลดาวน์ของผู้ใช้
 */
function checkRollCooldown(userId) {
  const now = Date.now();
  const lastTime = rollCooldowns.get(userId) || 0;
  if (now - lastTime < ROLL_COOLDOWN_MS) {
    const waitSec = Math.ceil((ROLL_COOLDOWN_MS - (now - lastTime)) / 1000);
    return { onCooldown: true, waitSec };
  }
  return { onCooldown: false, waitSec: 0 };
}

/**
 * 2. บันทึกเวลาเริ่มสุ่มของผู้ใช้
 */
function setRollCooldown(userId) {
  rollCooldowns.set(userId, Date.now());
}

/**
 * 3. ตรวจสอบสถานะการรับแต้มครั้งแรกของผู้ใช้
 */
async function getUserFirstTimeStatus(userId) {
  try {
    const sb = getSupabaseClient();
    if (!sb) return false;

    // ดึงเฉพาะ column ที่ต้องการ เพื่อลด Supabase Egress
    const { data, error } = await sb
      .from("user_points")
      .select("has_claimed_gacha_first_time")
      .eq("discord_id", userId)
      .maybeSingle();

    if (error) {
      console.error("[coinGachaService] getUserFirstTimeStatus error:", error.message);
      return false;
    }

    return !!(data && data.has_claimed_gacha_first_time);
  } catch (err) {
    console.error("[coinGachaService] getUserFirstTimeStatus exception:", err.message);
    return false;
  }
}

/**
 * 4. เช็กยอดเหรียญคงเหลือของผู้ใช้
 */
async function getUserCoins(userId) {
  try {
    const sb = getSupabaseClient();
    if (!sb) return 0;

    // ดึงเฉพาะ column gacha_coins เพื่อลด Supabase Egress
    const { data, error } = await sb
      .from("user_points")
      .select("gacha_coins")
      .eq("discord_id", userId)
      .maybeSingle();

    if (error) {
      console.error("[coinGachaService] getUserCoins error:", error.message);
      return 0;
    }

    return (data && data.gacha_coins) ? Number(data.gacha_coins) : 0;
  } catch (err) {
    console.error("[coinGachaService] getUserCoins exception:", err.message);
    return 0;
  }
}

/**
 * 5. ประมวลผลการโยนเหรียญสุ่มรางวัล
 */
async function executeCoinRoll(user, member) {
  try {
    const userId = user.id;

    // เช็กคูลดาวน์ 4 วินาที
    const cd = checkRollCooldown(userId);
    if (cd.onCooldown) {
      return {
        success: false,
        error: "COOLDOWN",
        message: `⏳ กรุณารอสักครู่ (${cd.waitSec} วินาที) ก่อนกดโยนเหรียญใหม่อีกครั้งนะคะ`
      };
    }

    setRollCooldown(userId);

    const sb = getSupabaseClient();
    if (!sb) {
      return {
        success: false,
        error: "DATABASE_UNAVAILABLE",
        message: "❌ ไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้ กรุณาลองใหม่อีกครั้งค่ะ"
      };
    }

    // เรียกใช้ Atomic RPC Function (ประมวลผลบน Postgres ทั้งหมด ส่งออกเฉพาะ JSON ลด Egress)
    const { data: rollResult, error: rpcError } = await sb.rpc("fn_roll_coin_gacha", {
      p_discord_id: userId
    });

    if (rpcError) {
      console.error("[coinGachaService] RPC Error:", rpcError.message);
      return {
        success: false,
        error: "RPC_ERROR",
        message: `❌ เกิดข้อผิดพลาดในระบบตู้สุ่ม: ${rpcError.message}`
      };
    }

    if (!rollResult || !rollResult.success) {
      return {
        success: false,
        error: rollResult?.error || "ROLL_FAILED",
        message: rollResult?.message || "เกิดข้อผิดพลาดในการสุ่ม",
        remainingCoins: rollResult?.remaining_coins ?? 0
      };
    }

    // ดึงสถานะรับแต้มครั้งแรก (มี try...catch ภายใน)
    const hasClaimedFirstTime = await getUserFirstTimeStatus(userId);

    let fallbackNotice = null;

    // จัดการกรณีรางวัลแบบอัตโนมัติ (auto)
    if (rollResult.reward_type === "auto") {
      // ก) กรณีให้ยศ (role_id)
      if (rollResult.role_id) {
        const targetRoleId = rollResult.role_id;
        const alreadyHasRole = member?.roles?.cache?.has(targetRoleId);

        if (alreadyHasRole) {
          // ผู้เล่นมียศนี้อยู่แล้ว -> แปลงเป็นแต้มสำรองตามที่ตั้งค่าไว้ในของรางวัลชิ้นนี้
          const compPoints = Number(rollResult.duplicate_compensation_points) || ROLE_DUPLICATE_POINTS;
          fallbackNotice = `คุณมียศนี้อยู่แล้ว ระบบจึงแปลงเป็นแต้มโบนัส +${compPoints} แต้มให้แทนค่ะ`;

          try {
            if (typeof addPointsWithCap === "function") {
              await addPointsWithCap(sb, member, userId, compPoints);
            } else {
              const { data: cur } = await sb.from("user_points").select("points").eq("discord_id", userId).maybeSingle();
              const curPoints = (cur && cur.points) ? Number(cur.points) : 0;
              await sb.from("user_points").update({
                points: curPoints + compPoints,
                updated_at: new Date().toISOString()
              }).eq("discord_id", userId);
            }
          } catch (compErr) {
            console.error(`[coinGachaService] Failed to award duplicate compensation points to ${userId}:`, compErr.message);
          }
        } else if (member && member.roles) {
          // มอบยศให้ทันที ดักจับ error ไม่ให้ระบบล่มหากบอทขาด Permission
          try {
            await member.roles.add(targetRoleId);
          } catch (roleErr) {
            console.error(`[coinGachaService] Failed to add role ${targetRoleId} to ${userId}:`, roleErr.message);
          }
        }
      }

      // ข) กรณีให้แต้ม (points_reward)
      if (rollResult.points_reward && rollResult.points_reward > 0) {
        const pts = Number(rollResult.points_reward);
        try {
          if (typeof addPointsWithCap === "function") {
            await addPointsWithCap(sb, member, userId, pts);
          } else {
            const { data: cur } = await sb.from("user_points").select("points").eq("discord_id", userId).maybeSingle();
            const curPoints = (cur && cur.points) ? Number(cur.points) : 0;
            await sb.from("user_points").update({
              points: curPoints + pts,
              updated_at: new Date().toISOString()
            }).eq("discord_id", userId);
          }
        } catch (ptsErr) {
          console.error(`[coinGachaService] Failed to award points reward to ${userId}:`, ptsErr.message);
        }
      }

      // ค) กรณีให้ขวดยาเพิ่มเพดาน (potion_id) -> ส่งเข้าคลังขวดยาใน /แต้มของฉัน
      if (rollResult.potion_id) {
        try {
          const { grantCapPotion } = require("../../utils/potionManager");
          const grantedPotion = await grantCapPotion(sb, userId, rollResult.potion_id);
          if (grantedPotion) {
            const potionMsg = `🧪 ขวดยา **${grantedPotion.potion_name}** ถูกเก็บเข้าคลังแล้ว สามารถกดเปิดใช้ได้ที่ \`/แต้มของฉัน\` ค่ะ`;
            fallbackNotice = fallbackNotice ? `${fallbackNotice}\n${potionMsg}` : potionMsg;
          }
        } catch (potionErr) {
          console.error(`[coinGachaService] Failed to grant cap potion #${rollResult.potion_id} to ${userId}:`, potionErr.message);
        }
      }
    }

    // ส่ง Log Real-time Webhook แบบ Asynchronous (ไม่บล็อกการตอบกลับและดักจับ error)
    sendRollLogWebhook({
      discordId: userId,
      userAvatar: user.displayAvatarURL ? user.displayAvatarURL({ extension: "png", size: 256 }) : null,
      tier: rollResult.tier,
      rewardName: rollResult.reward_name,
      timestamp: Math.floor(Date.now() / 1000)
    }).catch(() => {});

    const expiryTimestamp = rollResult.expires_at ? Math.floor(new Date(rollResult.expires_at).getTime() / 1000) : null;

    return {
      success: true,
      rollData: rollResult,
      hasClaimedFirstTime,
      fallbackNotice,
      expiryTimestamp,
      remainingCoins: rollResult.remaining_coins ?? 0
    };
  } catch (fatalErr) {
    console.error("[coinGachaService] executeCoinRoll fatal exception:", fatalErr.message);
    return {
      success: false,
      error: "INTERNAL_ERROR",
      message: `❌ เกิดข้อผิดพลาดภายในระบบ: ${fatalErr.message}`
    };
  }
}

/**
 * 5.5 ประมวลผลการโยนเหรียญสุ่มรางวัลหลายครั้งพร้อมกัน (เช่น 5 ครั้ง)
 */
async function executeCoinRollMulti(user, member, count = 5) {
  try {
    const userId = user.id;

    const cd = checkRollCooldown(userId);
    if (cd.onCooldown) {
      return {
        success: false,
        error: "COOLDOWN",
        message: `⏳ กรุณารอสักครู่ (${cd.waitSec} วินาที) ก่อนกดโยนเหรียญใหม่อีกครั้งนะคะ`
      };
    }

    setRollCooldown(userId);

    const sb = getSupabaseClient();
    if (!sb) {
      return {
        success: false,
        error: "DATABASE_UNAVAILABLE",
        message: "❌ ไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้ กรุณาลองใหม่อีกครั้งค่ะ"
      };
    }

    const { data: rpcRes, error: rpcError } = await sb.rpc("fn_roll_coin_gacha_multi", {
      p_discord_id: userId,
      p_count: count
    });

    if (rpcError) {
      console.error("[coinGachaService] Multi RPC Error:", rpcError.message);
      return {
        success: false,
        error: "RPC_ERROR",
        message: `❌ เกิดข้อผิดพลาดในระบบตู้สุ่ม: ${rpcError.message}`
      };
    }

    if (!rpcRes || !rpcRes.success || !Array.isArray(rpcRes.rolls)) {
      return {
        success: false,
        error: rpcRes?.error || "ROLL_FAILED",
        message: rpcRes?.message || "เกิดข้อผิดพลาดในการสุ่ม",
        remainingCoins: rpcRes?.remaining_coins ?? 0
      };
    }

    const rolls = rpcRes.rolls;
    const hasClaimedFirstTime = await getUserFirstTimeStatus(userId);
    const summaryNotices = [];

    let totalPointsToAdd = 0;
    let duplicateCompCount = 0;
    let duplicateCompTotal = 0;
    const grantedRolesInBatch = new Set();
    const grantedPotions = [];

    const { grantCapPotion } = require("../../utils/potionManager");

    for (const r of rolls) {
      if (r.reward_type === "auto") {
        // ก) ยศ
        if (r.role_id) {
          const alreadyHasRole = Boolean(member?.roles?.cache?.has(r.role_id)) || grantedRolesInBatch.has(r.role_id);
          if (alreadyHasRole) {
            const compPts = Number(r.duplicate_compensation_points) || ROLE_DUPLICATE_POINTS;
            totalPointsToAdd += compPts;
            duplicateCompCount += 1;
            duplicateCompTotal += compPts;
          } else if (member && member.roles) {
            try {
              await member.roles.add(r.role_id);
              grantedRolesInBatch.add(r.role_id);
            } catch (roleErr) {
              console.error(`[coinGachaService] Multi failed to add role ${r.role_id}:`, roleErr.message);
            }
          }
        }

        // ข) แต้ม
        if (r.points_reward && Number(r.points_reward) > 0) {
          totalPointsToAdd += Number(r.points_reward);
        }

        // ค) ขวดยา
        if (r.potion_id) {
          try {
            const granted = await grantCapPotion(sb, userId, r.potion_id);
            if (granted) grantedPotions.push(granted.potion_name);
          } catch (potionErr) {
            console.error(`[coinGachaService] Multi failed to grant potion #${r.potion_id}:`, potionErr.message);
          }
        }
      }
    }

    if (totalPointsToAdd > 0) {
      try {
        if (typeof addPointsWithCap === "function") {
          const pointRes = await addPointsWithCap(sb, member, userId, totalPointsToAdd);
          const awarded = pointRes?.awarded ?? 0;
          if (awarded < totalPointsToAdd) {
            summaryNotices.push(`ได้รับแต้มเข้ากระเป๋าจริง **+${awarded.toLocaleString()} แต้ม** (จำกัดตามเพดานต่อวัน/กระเป๋า)`);
          }
        }
      } catch (ptsErr) {
        console.error(`[coinGachaService] Multi failed to award total points to ${userId}:`, ptsErr.message);
      }
    }

    if (duplicateCompCount > 0) {
      summaryNotices.push(`มียศซ้ำ ${duplicateCompCount} รายการ ระบบแปลงเป็นแต้มสำรองรวม +${duplicateCompTotal.toLocaleString()} แต้ม`);
    }
    if (grantedPotions.length > 0) {
      summaryNotices.push(`🧪 ได้รับขวดยา **${grantedPotions.length} ขวด** เข้าคลังแล้ว กดเปิดใช้ได้ที่ \`/แต้มของฉัน\``);
    }

    // หา Tier สูงสุดสำหรับเล่นแอนิเมชัน
    const tierRank = { god: 4, epic: 3, rare: 2, common: 1 };
    let highestTier = "common";
    for (const r of rolls) {
      const t = String(r.tier || "common").toLowerCase();
      if ((tierRank[t] || 0) > (tierRank[highestTier] || 0)) {
        highestTier = t;
      }
    }

    // ส่ง Log Webhook แบบ Async
    const avatarUrl = user.displayAvatarURL ? user.displayAvatarURL({ extension: "png", size: 256 }) : null;
    const nowSec = Math.floor(Date.now() / 1000);
    for (const r of rolls) {
      sendRollLogWebhook({
        discordId: userId,
        userAvatar: avatarUrl,
        tier: r.tier,
        rewardName: r.reward_name,
        timestamp: nowSec
      }).catch(() => {});
    }

    return {
      success: true,
      rolls,
      highestTier,
      hasClaimedFirstTime,
      summaryNotices,
      remainingCoins: rpcRes.remaining_coins ?? 0
    };
  } catch (fatalErr) {
    console.error("[coinGachaService] executeCoinRollMulti fatal exception:", fatalErr.message);
    return {
      success: false,
      error: "INTERNAL_ERROR",
      message: `❌ เกิดข้อผิดพลาดภายในระบบ: ${fatalErr.message}`
    };
  }
}

/**
 * 6. ดึงประวัติการสุ่มของผู้ใช้ (แยกรางวัลรอรับ และแบ่งหน้ารางวัลที่รับแล้ว)
 */
async function getUserRollHistory(userId, page = 1) {
  try {
    const sb = getSupabaseClient();
    if (!sb) return { pendingItems: [], claimedItems: [], items: [], totalPages: 1, currentPage: 1 };

    const PAGE_SIZE = 15;
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const from = (pageNum - 1) * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;

    // 1. ดึงรางวัลที่รอการรับทั้งหมด (Pending manual rewards)
    const { data: pendingItems, error: pendingErr } = await sb
      .from("gacha_coin_rolls")
      .select("id, tier, reward_name, history_name, reward_type, is_claimed, expires_at, created_at")
      .eq("discord_id", userId)
      .eq("reward_type", "manual")
      .eq("is_claimed", false)
      .order("created_at", { ascending: false });

    if (pendingErr) {
      console.error("[coinGachaService] Error fetching pending roll history:", pendingErr.message);
    }

    // 2. นับจำนวนรางวัลที่รับเรียบร้อยแล้วทั้งหมด เพื่อคำนวณจำนวนหน้า
    const { count: claimedCount, error: countErr } = await sb
      .from("gacha_coin_rolls")
      .select("*", { count: "exact", head: true })
      .eq("discord_id", userId)
      .or("reward_type.eq.auto,is_claimed.eq.true");

    if (countErr) {
      console.error("[coinGachaService] Error counting claimed roll history:", countErr.message);
    }

    const totalCount = claimedCount || 0;
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

    // 3. ดึงรายการที่รับเรียบร้อยแล้วตามหน้าที่เลือก (Claimed items)
    const { data: claimedItems, error: claimedErr } = await sb
      .from("gacha_coin_rolls")
      .select("id, tier, reward_name, history_name, reward_type, is_claimed, expires_at, created_at")
      .eq("discord_id", userId)
      .or("reward_type.eq.auto,is_claimed.eq.true")
      .order("created_at", { ascending: false })
      .range(from, to);

    if (claimedErr) {
      console.error("[coinGachaService] Error fetching claimed roll history:", claimedErr.message);
    }

    const pItems = pendingItems || [];
    const cItems = claimedItems || [];

    return {
      pendingItems: pItems,
      claimedItems: cItems,
      items: [...pItems, ...cItems],
      totalPages,
      currentPage: pageNum
    };
  } catch (err) {
    console.error("[coinGachaService] getUserRollHistory exception:", err.message);
    return { pendingItems: [], claimedItems: [], items: [], totalPages: 1, currentPage: 1 };
  }
}

/**
 * 7. ให้แต้มครั้งแรกผ่านคำสั่ง /รับแต้มครั้งแรก
 */
async function claimFirstTimeBonus(executorMember, targetUser) {
  try {
    // ตรวจสอบสิทธิ์ผู้ใช้คำสั่ง
    const hasPermission = executorMember?.permissions?.has("Administrator") ||
      executorMember?.roles?.cache?.some((r) => ALLOWED_CLAIM_ROLES.includes(r.id));

    if (!hasPermission) {
      return {
        success: false,
        error: "NO_PERMISSION",
        message: "❌ ขออภัยค่ะ เฉพาะทีมงานที่มีสิทธิ์เท่านั้นที่สามารถใช้คำสั่งนี้ได้นะคะ"
      };
    }

    const sb = getSupabaseClient();
    if (!sb) {
      return {
        success: false,
        error: "DATABASE_UNAVAILABLE",
        message: "❌ ไม่สามารถเชื่อมต่อฐานข้อมูลได้ในขณะนี้"
      };
    }

    const targetId = targetUser.id;

    // ดึงเฉพาะ column ที่จำเป็นเพื่อประหยัด Egress
    const { data: userData, error: fetchErr } = await sb
      .from("user_points")
      .select("points, has_claimed_gacha_first_time")
      .eq("discord_id", targetId)
      .maybeSingle();

    if (fetchErr) {
      console.error("[coinGachaService] claimFirstTimeBonus fetch error:", fetchErr.message);
      return {
        success: false,
        error: "DB_FETCH_ERROR",
        message: `❌ เกิดข้อผิดพลาดในการตรวจสอบข้อมูลผู้ใช้: ${fetchErr.message}`
      };
    }

    if (userData && userData.has_claimed_gacha_first_time) {
      return {
        success: false,
        error: "ALREADY_CLAIMED",
        message: `⚠️ สมาชิก <@${targetId}> เคยได้รับแต้มโบนัสครั้งแรกไปแล้วค่ะ!`
      };
    }

    // เพิ่มแต้มผ่าน pointManager หรือตรงลง DB
    let newPoints = 500;
    try {
      if (typeof addPointsWithCap === "function") {
        const targetMember = await executorMember?.guild?.members?.fetch(targetId).catch(() => null);
        const pointRes = await addPointsWithCap(sb, targetMember, targetId, 500);
        newPoints = pointRes?.points ?? 500;
        await sb
          .from("user_points")
          .update({ has_claimed_gacha_first_time: true, updated_at: new Date().toISOString() })
          .eq("discord_id", targetId);
      } else {
        const curPoints = (userData && userData.points) ? Number(userData.points) : 0;
        newPoints = curPoints + 500;
        if (!userData) {
          await sb.from("user_points").insert({
            discord_id: targetId,
            points: 500,
            has_claimed_gacha_first_time: true,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          });
        } else {
          await sb.from("user_points").update({
            points: newPoints,
            has_claimed_gacha_first_time: true,
            updated_at: new Date().toISOString()
          }).eq("discord_id", targetId);
        }
      }
    } catch (saveErr) {
      console.error("[coinGachaService] claimFirstTimeBonus save error:", saveErr.message);
      return {
        success: false,
        error: "SAVE_ERROR",
        message: `❌ เกิดข้อผิดพลาดในการบันทึกแต้ม: ${saveErr.message}`
      };
    }

    return {
      success: true,
      message: `✅ มอบแต้มโบนัสครั้งแรก **+500 แต้ม** ให้แก่ <@${targetId}> สำเร็จเรียบร้อยแล้วค่ะ! (แต้มรวมปัจจุบัน: ${newPoints} แต้ม)`
    };
  } catch (err) {
    console.error("[coinGachaService] claimFirstTimeBonus exception:", err.message);
    return {
      success: false,
      error: "INTERNAL_ERROR",
      message: `❌ เกิดข้อผิดพลาดในการมอบแต้ม: ${err.message}`
    };
  }
}

module.exports = {
  checkRollCooldown,
  setRollCooldown,
  getUserFirstTimeStatus,
  getUserCoins,
  executeCoinRoll,
  executeCoinRollMulti,
  getUserRollHistory,
  claimFirstTimeBonus
};
