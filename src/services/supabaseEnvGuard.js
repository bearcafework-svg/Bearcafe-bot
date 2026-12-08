// ===================================================
// src/services/supabaseEnvGuard.js
// 🛡️ Global Supabase Environment Validator & Legacy Blocker
// ตรวจสอบค่า .env เพื่อป้องกันการเชื่อมต่อกลับไปยัง Supabase 1 เก่า
// (orbxyyjpvpbqwfssnyeq หรือ itulsrbsluwdqwakldjs) โดยไม่ฝัง Secret Key ในโค้ด
// ===================================================

const LEGACY_HOSTS = ["orbxyyjpvpbqwfssnyeq", "itulsrbsluwdqwakldjs"];

function isLegacyValue(val) {
  if (!val || typeof val !== "string") return false;
  return LEGACY_HOSTS.some((legacy) => val.includes(legacy));
}

function assertNotLegacy(varName, val) {
  if (isLegacyValue(val)) {
    throw new Error(
      `[SupabaseEnvGuard] FATAL: ${varName} points to a deprecated Supabase 1 project. Update your .env to Supabase 2.`
    );
  }
}

function enforceSupabase2Env() {
  const primaryUrl = (process.env.SUPABASE_URL || "").trim();
  const primaryServiceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  const primaryAnonKey = (process.env.SUPABASE_ANON_KEY || "").trim();

  // 1. Fail-fast หากพบว่าตัวแปรใดๆ ใน .env ยังชี้ไปที่ Supabase 1 เก่า
  const envKeysToAudit = [
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
    "SUPABASE_KEY",
    "SUPABASE_ANON_KEY",
    "POINTS_SUPABASE_URL",
    "POINTS_SUPABASE_SERVICE_ROLE_KEY",
    "POINTS_SUPABASE_ANON_KEY",
    "KUMA_SUPABASE_URL",
    "KUMA_SUPABASE_SERVICE_ROLE_KEY",
    "AKARI_SUPABASE_URL",
    "AKARI_SUPABASE_SERVICE_ROLE_KEY",
    "HEALJAI_SUPABASE_URL",
    "HEALJAI_SUPABASE_SERVICE_ROLE_KEY",
    "VOICE_POINTS_URL",
    "WEBHOOK_URL",
  ];

  for (const key of envKeysToAudit) {
    assertNotLegacy(key, process.env[key]);
  }

  // 2. เติม Alias env vars ที่ยังว่างจากค่าหลักใน .env (ไม่ใช้ Hardcoded Key)
  let filledAliases = false;

  if (primaryUrl) {
    for (const urlVar of ["POINTS_SUPABASE_URL", "KUMA_SUPABASE_URL", "HEALJAI_SUPABASE_URL"]) {
      if (!process.env[urlVar]) {
        process.env[urlVar] = primaryUrl;
        filledAliases = true;
      }
    }
    if (!process.env.VOICE_POINTS_URL) {
      process.env.VOICE_POINTS_URL = `${primaryUrl.replace(/\/$/, "")}/functions/v1/voice-activity-points`;
    }
    if (!process.env.WEBHOOK_URL) {
      process.env.WEBHOOK_URL = `${primaryUrl.replace(/\/$/, "")}/functions/v1/discord-voice-webhook`;
    }
  }

  if (primaryServiceKey) {
    for (const keyVar of [
      "SUPABASE_KEY",
      "POINTS_SUPABASE_SERVICE_ROLE_KEY",
      "KUMA_SUPABASE_SERVICE_ROLE_KEY",
      "HEALJAI_SUPABASE_SERVICE_ROLE_KEY",
    ]) {
      if (!process.env[keyVar]) {
        process.env[keyVar] = primaryServiceKey;
        filledAliases = true;
      }
    }
  }

  if (primaryAnonKey && !process.env.POINTS_SUPABASE_ANON_KEY) {
    process.env.POINTS_SUPABASE_ANON_KEY = primaryAnonKey;
  }

  // 3. Global fetch runtime guard: บล็อกการยิง HTTP ไปยังโฮสต์ Supabase 1 เก่าทันที
  const originalFetch = globalThis.fetch;
  if (originalFetch && !globalThis._supabaseFetchGuarded) {
    globalThis._supabaseFetchGuarded = true;
    globalThis.fetch = async function guardedFetch(input, init) {
      const urlStr =
        typeof input === "string"
          ? input
          : input instanceof URL
          ? input.toString()
          : input?.url || "";

      if (isLegacyValue(urlStr)) {
        throw new Error(
          `[SupabaseEnvGuard] Blocked outgoing HTTP request to deprecated Supabase 1 host: ${urlStr}`
        );
      }

      return originalFetch(input, init);
    };
  }

  return {
    intercepted: filledAliases,
    supa2Url: primaryUrl || null,
  };
}

// Auto-run immediately upon require
const guardStatus = enforceSupabase2Env();

module.exports = {
  enforceSupabase2Env,
  get SUPA2_URL() {
    return process.env.SUPABASE_URL || "";
  },
  get SUPA2_SERVICE_KEY() {
    return process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  },
  get SUPA2_ANON_KEY() {
    return process.env.SUPABASE_ANON_KEY || "";
  },
  guardStatus,
};
