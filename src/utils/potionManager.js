// src/utils/potionManager.js
// ระบบจัดการขวดยาเพิ่มเพดานแต้ม (Cap Potions: Inventory, Active Buffs, Stacking & Expiry)

const activeBuffCache = new Map(); // userId -> { expiresAtMs, data }
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 นาที (invalidatePotionCache ล้างทันทีเมื่อกดใช้ยา)

function invalidatePotionCache(userId) {
  if (userId) activeBuffCache.delete(userId);
}

/**
 * แปลงข้อมูล Emoji ของขวดยาเป็นสตริงสำหรับแสดงในข้อความ Discord
 */
function formatPotionEmoji(potion) {
  if (!potion || !potion.emoji_id) return '🧪';
  const rawId = String(potion.emoji_id).trim();
  if (/^<a?:[a-zA-Z0-9_]+:\d+>$/.test(rawId)) return rawId;
  if (/^\d+$/.test(rawId)) {
    const name = (potion.emoji_name || 'potion').replace(/[^a-zA-Z0-9_]/g, '') || 'potion';
    return potion.emoji_animated ? `<a:${name}:${rawId}>` : `<:${name}:${rawId}>`;
  }
  return '🧪';
}

/**
 * แปลงข้อมูล Emoji ของขวดยาเป็นออบเจกต์สำหรับปุ่ม / Select Menu บน Discord
 */
function getPotionButtonEmoji(potion) {
  if (!potion || !potion.emoji_id) return { name: '🧪' };
  const rawId = String(potion.emoji_id).trim();
  const fullMatch = rawId.match(/^<(a?):([a-zA-Z0-9_]+):(\d+)>$/);
  if (fullMatch) {
    return { id: fullMatch[3], name: fullMatch[2], animated: fullMatch[1] === 'a' };
  }
  if (/^\d+$/.test(rawId)) {
    const name = (potion.emoji_name || 'potion').replace(/[^a-zA-Z0-9_]/g, '') || 'potion';
    return { id: rawId, name, animated: Boolean(potion.emoji_animated) };
  }
  return { name: '🧪' };
}

/**
 * ดึงบัฟขวดยาที่กำลังเปิดใช้งานอยู่ (ยังไม่หมดอายุ) พร้อม Cache 30 วินาทีเพื่อลด Supabase Egress
 */
async function getActiveCapBuffs(supabase, userId, forceRefresh = false) {
  if (!supabase || !userId) {
    return { dailyBonus: 0, maxBonus: 0, activeBuffs: [] };
  }

  const now = Date.now();
  if (!forceRefresh) {
    const cached = activeBuffCache.get(userId);
    if (cached && cached.expiresAtMs > now) {
      return cached.data;
    }
  }

  try {
    const nowIso = new Date(now).toISOString();
    const { data, error } = await supabase
      .from('user_cap_potions')
      .select('id, potion_id, potion_name, emoji_id, emoji_name, emoji_animated, buff_type, daily_bonus, max_bonus, duration_days, activated_at, buff_expires_at')
      .eq('discord_id', userId)
      .eq('status', 'active')
      .gt('buff_expires_at', nowIso)
      .order('buff_expires_at', { ascending: true });

    if (error) {
      // กรณียังไม่ได้รัน SQL migration ตาราง user_cap_potions ให้ fallback เป็น 0 อย่างปลอดภัย
      return { dailyBonus: 0, maxBonus: 0, activeBuffs: [] };
    }

    const activeBuffs = data || [];
    let dailyBonus = 0;
    let maxBonus = 0;
    for (const buff of activeBuffs) {
      if (buff.buff_type === 'daily_cap' || buff.buff_type === 'both') {
        dailyBonus += Number(buff.daily_bonus || 0);
      }
      if (buff.buff_type === 'max_cap' || buff.buff_type === 'both') {
        maxBonus += Number(buff.max_bonus || 0);
      }
    }

    const result = { dailyBonus, maxBonus, activeBuffs };
    activeBuffCache.set(userId, { expiresAtMs: now + CACHE_TTL_MS, data: result });
    return result;
  } catch {
    return { dailyBonus: 0, maxBonus: 0, activeBuffs: [] };
  }
}

/**
 * ดึงรายการขวดยาที่อยู่ในคลังของผู้เล่น (กรองขวดยาที่หมดอายุแล้วออก)
 */
async function getUserPotionInventory(supabase, userId) {
  if (!supabase || !userId) return [];
  try {
    const { data, error } = await supabase
      .from('user_cap_potions')
      .select('id, potion_id, potion_name, emoji_id, emoji_name, emoji_animated, buff_type, daily_bonus, max_bonus, duration_days, item_expires_at, created_at')
      .eq('discord_id', userId)
      .eq('status', 'inventory')
      .order('created_at', { ascending: true });

    if (error || !data) return [];

    const now = Date.now();
    const validItems = [];
    const expiredIds = [];

    for (const item of data) {
      if (item.item_expires_at && new Date(item.item_expires_at).getTime() <= now) {
        expiredIds.push(item.id);
      } else {
        validItems.push(item);
      }
    }

    if (expiredIds.length > 0) {
      supabase
        .from('user_cap_potions')
        .update({ status: 'expired', updated_at: new Date(now).toISOString() })
        .in('id', expiredIds)
        .then(null, () => {});
    }

    return validItems;
  } catch {
    return [];
  }
}

/**
 * มอบขวดยาจากแม่แบบ cap_potion_templates เข้าคลังของผู้เล่น
 */
async function grantCapPotion(supabase, userId, potionId) {
  if (!supabase || !userId || !potionId) return null;
  try {
    const { data: tpl, error: tplErr } = await supabase
      .from('cap_potion_templates')
      .select('*')
      .eq('id', potionId)
      .maybeSingle();

    if (tplErr || !tpl) {
      console.error(`[potionManager] Template #${potionId} not found:`, tplErr?.message);
      return null;
    }

    const now = Date.now();
    const itemExpiresAt = tpl.item_expire_days
      ? new Date(now + Number(tpl.item_expire_days) * 24 * 60 * 60 * 1000).toISOString()
      : null;

    const { data: inserted, error: insErr } = await supabase
      .from('user_cap_potions')
      .insert({
        discord_id: userId,
        potion_id: tpl.id,
        potion_name: tpl.name,
        emoji_id: tpl.emoji_id || null,
        emoji_name: tpl.emoji_name || null,
        emoji_animated: Boolean(tpl.emoji_animated),
        buff_type: tpl.buff_type,
        daily_bonus: Number(tpl.daily_bonus || 0),
        max_bonus: Number(tpl.max_bonus || 0),
        duration_days: Number(tpl.duration_days || 3),
        status: 'inventory',
        item_expires_at: itemExpiresAt,
        created_at: new Date(now).toISOString(),
        updated_at: new Date(now).toISOString()
      })
      .select('*')
      .single();

    if (insErr) {
      console.error('[potionManager] grantCapPotion insert error:', insErr.message);
      return null;
    }
    return inserted;
  } catch (err) {
    console.error('[potionManager] grantCapPotion error:', err.message);
    return null;
  }
}

/**
 * กดใช้งานขวดยาจากคลัง:
 * - หากมีบัฟประเภทเดียวกัน (buff_type เดียวกัน) เปิดอยู่แล้ว -> ทบเวลาเพิ่ม (และคงค่าบวกที่สูงกว่า)
 * - หากต่างประเภท -> เปิดใช้งานควบคู่กันได้หลายอันพร้อมกัน
 */
async function activateCapPotion(supabase, userId, userPotionId) {
  if (!supabase || !userId || !userPotionId) {
    return { success: false, message: 'ข้อมูลขวดยาไม่ถูกต้อง' };
  }

  try {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    const { data: item, error: itemErr } = await supabase
      .from('user_cap_potions')
      .select('*')
      .eq('id', userPotionId)
      .eq('discord_id', userId)
      .eq('status', 'inventory')
      .maybeSingle();

    if (itemErr || !item) {
      return { success: false, message: 'ไม่พบขวดยานี้ในคลังของคุณ หรือถูกใช้งานไปแล้วค่ะ' };
    }

    if (item.item_expires_at && new Date(item.item_expires_at).getTime() <= now) {
      await supabase
        .from('user_cap_potions')
        .update({ status: 'expired', updated_at: nowIso })
        .eq('id', item.id);
      return { success: false, message: 'ขวดยานี้หมดอายุการใช้งานไปแล้วค่ะ' };
    }

    const durationMs = Math.max(1, Number(item.duration_days || 1)) * 24 * 60 * 60 * 1000;

    // ตรวจสอบว่ามีบัฟประเภทเดียวกัน (buff_type) กำลังทำงานอยู่หรือไม่
    const { data: existingActive } = await supabase
      .from('user_cap_potions')
      .select('*')
      .eq('discord_id', userId)
      .eq('status', 'active')
      .eq('buff_type', item.buff_type)
      .gt('buff_expires_at', nowIso)
      .order('buff_expires_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existingActive) {
      // ประเภทเดียวกัน -> ทบเวลาเพิ่ม + เก็บค่าโบนัสที่สูงกว่า
      const baseExpiryMs = Math.max(now, new Date(existingActive.buff_expires_at).getTime());
      const newExpiresAt = new Date(baseExpiryMs + durationMs).toISOString();

      await supabase
        .from('user_cap_potions')
        .update({
          daily_bonus: Math.max(Number(existingActive.daily_bonus || 0), Number(item.daily_bonus || 0)),
          max_bonus: Math.max(Number(existingActive.max_bonus || 0), Number(item.max_bonus || 0)),
          buff_expires_at: newExpiresAt,
          updated_at: nowIso
        })
        .eq('id', existingActive.id);

      await supabase
        .from('user_cap_potions')
        .update({
          status: 'consumed',
          activated_at: nowIso,
          updated_at: nowIso
        })
        .eq('id', item.id);

      invalidatePotionCache(userId);
      return {
        success: true,
        extended: true,
        potion: item,
        buffExpiresAt: newExpiresAt
      };
    }

    // ต่างประเภท -> เปิดใช้งานควบคู่กันได้เลย
    const newExpiresAt = new Date(now + durationMs).toISOString();
    await supabase
      .from('user_cap_potions')
      .update({
        status: 'active',
        activated_at: nowIso,
        buff_expires_at: newExpiresAt,
        updated_at: nowIso
      })
      .eq('id', item.id);

    invalidatePotionCache(userId);
    return {
      success: true,
      extended: false,
      potion: item,
      buffExpiresAt: newExpiresAt
    };
  } catch (err) {
    console.error('[potionManager] activateCapPotion error:', err.message);
    return { success: false, message: 'เกิดข้อผิดพลาดในการเปิดใช้งานขวดยา กรุณาลองใหม่อีกครั้งค่ะ' };
  }
}

module.exports = {
  invalidatePotionCache,
  formatPotionEmoji,
  getPotionButtonEmoji,
  getActiveCapBuffs,
  getUserPotionInventory,
  grantCapPotion,
  activateCapPotion
};
