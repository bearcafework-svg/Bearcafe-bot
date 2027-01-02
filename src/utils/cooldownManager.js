// src/utils/cooldownManager.js
// จัดการคูลดาวน์คำสั่งร่วมกับ RAM Cache + Fallback เมื่อ Supabase/Cloudflare เกิด Transient 5xx (เช่น 520)

const memoryCooldowns = new Map(); // `${userId}:${commandName}` -> expiresAtMs

// ล้างคูลดาวน์ที่หมดอายุใน RAM ทุก 10 นาที ป้องกัน Memory Leak
setInterval(() => {
  const now = Date.now();
  for (const [k, exp] of memoryCooldowns.entries()) {
    if (now >= exp) memoryCooldowns.delete(k);
  }
}, 10 * 60 * 1000).unref();

function summarizeError(err) {
  const raw = String(err?.message || err || '');
  if (/<!DOCTYPE html>|<html/i.test(raw)) {
    const codeMatch = raw.match(/Error code\s*(\d{3})|<\s*title[^>]*>[^<]*?(\d{3})/i);
    const code = codeMatch ? (codeMatch[1] || codeMatch[2]) : '5xx';
    return `Cloudflare/Supabase transient HTTP ${code} (HTML response omitted)`;
  }
  return raw.slice(0, 240);
}

function isTransientHtmlOr5xx(err) {
  const raw = String(err?.message || err || '');
  const status = Number(err?.status || err?.code || 0);
  return /<!DOCTYPE html>|<html|Error code 52\d|502|503|504/i.test(raw) || (status >= 500 && status < 600);
}

/**
 * ดึงข้อมูลคูลดาวน์ (เช็ก RAM ก่อน หากไม่มีค่อยเช็ก Supabase)
 */
async function getCooldown(supabase, userId, commandName) {
  const key = `${userId}:${commandName}`;
  const now = Date.now();
  const memExp = memoryCooldowns.get(key) || 0;
  if (memExp > now) {
    return memExp;
  }

  if (!supabase) return 0;

  try {
    const { data, error } = await supabase
      .from('user_cooldowns')
      .select('expires_at')
      .eq('discord_id', userId)
      .eq('command', commandName)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return 0;
      const summary = summarizeError(error);
      if (isTransientHtmlOr5xx(error)) {
        console.warn(`[cooldownManager] getCooldown transient warning for ${commandName}: ${summary}`);
      } else {
        console.error(`[cooldownManager] getCooldown error for ${commandName}: ${summary}`);
      }
      return memExp > now ? memExp : 0;
    }

    const dbExp = data?.expires_at ? Number(data.expires_at) : 0;
    if (dbExp > now) {
      memoryCooldowns.set(key, dbExp);
    } else {
      memoryCooldowns.delete(key);
    }
    return dbExp;
  } catch (err) {
    const summary = summarizeError(err);
    if (isTransientHtmlOr5xx(err)) {
      console.warn(`[cooldownManager] getCooldown transient exception for ${commandName}: ${summary}`);
    } else {
      console.error(`[cooldownManager] getCooldown exception for ${commandName}: ${summary}`);
    }
    return memExp > now ? memExp : 0;
  }
}

/**
 * บันทึก/อัปเดตคูลดาวน์ลง RAM ทันที และซิงค์ลง Supabase (พร้อม Retry 1 ครั้งเมื่อเจอ 5xx/520)
 */
async function setCooldown(supabase, userId, commandName, expiresAtMs) {
  const key = `${userId}:${commandName}`;
  memoryCooldowns.set(key, Number(expiresAtMs) || 0);

  if (!supabase) return;

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { error } = await supabase
        .from('user_cooldowns')
        .upsert(
          { discord_id: userId, command: commandName, expires_at: expiresAtMs },
          { onConflict: 'discord_id, command' }
        );

      if (!error) return;

      if (attempt === 0 && isTransientHtmlOr5xx(error)) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }

      const summary = summarizeError(error);
      if (isTransientHtmlOr5xx(error)) {
        console.warn(`[cooldownManager] setCooldown transient warning for ${commandName} (RAM fallback active): ${summary}`);
      } else {
        console.error(`[cooldownManager] setCooldown error for ${commandName}: ${summary}`);
      }
      return;
    } catch (err) {
      if (attempt === 0 && isTransientHtmlOr5xx(err)) {
        await new Promise((r) => setTimeout(r, 600));
        continue;
      }
      const summary = summarizeError(err);
      if (isTransientHtmlOr5xx(err)) {
        console.warn(`[cooldownManager] setCooldown transient exception for ${commandName} (RAM fallback active): ${summary}`);
      } else {
        console.error(`[cooldownManager] setCooldown exception for ${commandName}: ${summary}`);
      }
      return;
    }
  }
}

module.exports = { getCooldown, setCooldown };
