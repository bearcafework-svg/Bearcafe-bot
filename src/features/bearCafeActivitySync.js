// ===================================================
// src/features/bearCafeActivitySync.js
// ระบบติดตามและซิงค์ห้องเสียงที่กำลังเอคทีฟของ Bear Cafe (GUILDID: 1144251788493602848)
// อภิสิทธิ์เฉพาะเซิร์ฟเวอร์หลัก Bear Cafe โดยใช้บอทหลัก
// ===================================================

const { Client, GatewayIntentBits, Events } = require("discord.js");
const { getSupabaseClient } = require("../services/supabaseClient");
const logger = require("../../utils/logger");

const BEARCAFE_GUILD_ID = process.env.GUILD_ID || "1144251788493602848";
const SYNC_INTERVAL_MS = 5 * 60 * 1000; // ซิงค์ตามรอบทุก 5 นาที (บังคับอัปเดตป้องกันค่าค้าง)
const STARTUP_DELAY_MS = 8 * 1000; // รอ Discord โหลด voice cache ให้ครบก่อนซิงค์ครั้งแรก
const THROTTLE_DELAY_MS = 45 * 1000; // Throttle ไม่รีเซ็ตเวลาทิ้งเมื่อมีคนเข้า-ออกถี่ๆ

let isSyncing = false;
let syncTimeout = null;
let fallbackBotClient = null;
let lastSyncedCount = null; // Smart Cache: ข้ามการยิง Supabase หากจำนวนคนไม่เปลี่ยน (ยกเว้นรอบ force)

/**
 * รับอินสแตนซ์ Supabase Client ที่รับประกันว่าใช้งานได้ (Singleton + Traffic Guard)
 */
function resolveSupabase(client) {
  if (client) return client;
  return getSupabaseClient();
}

/**
 * ฟังก์ชันหลักในการนับเฉพาะจำนวนคน (ที่ไม่ใช่บอท) ในห้องเสียงทั้งหมดแล้วบันทึกลง Supabase
 * @param {import('discord.js').Guild} guild
 * @param {import('@supabase/supabase-js').SupabaseClient} [supabase]
 * @param {boolean} [force=false]
 */
async function syncBearCafeLiveVoice(guild, supabase, force = false) {
  const db = resolveSupabase(supabase);
  if (!guild || !db || isSyncing) return;
  isSyncing = true;

  try {
    let totalInVoice = 0;

    guild.channels.cache.forEach((channel) => {
      if (channel.isVoiceBased()) {
        totalInVoice += channel.members.filter((m) => !m.user?.bot).size;
      }
    });

    // 🛡️ Smart Dirty Check: ข้ามถ้าจำนวนคนเท่าเดิม (ยกเว้นรอบ force ทุก 5 นาที)
    if (!force && totalInVoice === lastSyncedCount) {
      return;
    }
    lastSyncedCount = totalInVoice;

    const profilePatch = {
      active_voice_count: totalInVoice,
      active_voice_updated_at: new Date().toISOString(),
    };

    // ใช้ Atomic JSONB merge RPC (เก็บเฉพาะจำนวนคน ลบข้อมูลห้อง/รายชื่อสมาชิกเดิมออก)
    let updateErr = null;
    const { error: rpcErr } = await db.rpc("merge_discord_server_activity", {
      p_discord_id: BEARCAFE_GUILD_ID,
      p_live_voice_count: totalInVoice,
      p_weekly_joins_count: null,
      p_has_akari_bot: null,
      p_profile_patch: profilePatch,
      p_remove_keys: ["active_voice_rooms", "active_voice_rooms_count"],
    });

    if (rpcErr) {
      const isMissingRpc =
        rpcErr.code === "PGRST202" ||
        (rpcErr.message && rpcErr.message.includes("merge_discord_server_activity"));

      if (isMissingRpc) {
        const { data: currentData, error: fetchErr } = await db
          .from("discord_servers")
          .select("server_profile")
          .eq("discord_id", BEARCAFE_GUILD_ID)
          .maybeSingle();

        if (fetchErr) {
          updateErr = fetchErr;
        } else {
          const existingProfile = { ...(currentData?.server_profile || {}) };
          delete existingProfile.active_voice_rooms;
          delete existingProfile.active_voice_rooms_count;
          const { error: fallbackErr } = await db
            .from("discord_servers")
            .update({
              live_voice_count: totalInVoice,
              server_profile: { ...existingProfile, ...profilePatch },
              activity_synced_at: new Date().toISOString(),
            })
            .eq("discord_id", BEARCAFE_GUILD_ID);
          updateErr = fallbackErr;
        }
      } else {
        updateErr = rpcErr;
      }
    }

    if (updateErr) {
      lastSyncedCount = null;
      logger.warn("VOICE_SYNC", `Failed to update discord_servers: ${updateErr.message}`);
    } else {
      logger.success("VOICE_SYNC", `ซิงค์จำนวนคนลงห้อง Bear Cafe สำเร็จ: ${totalInVoice} คน`);
    }
  } catch (err) {
    logger.error("VOICE_SYNC", `Error syncing live voice: ${err.message}`);
  } finally {
    isSyncing = false;
  }
}

/**
 * เรียกซิงค์แบบ Throttle (ไม่รีเซ็ตเวลานับใหม่เมื่อมีคนเข้า/ออกถี่ๆ เพื่อให้ซิงค์สม่ำเสมอ)
 */
function throttledTriggerSync(guild, supabase, delayMs = THROTTLE_DELAY_MS) {
  if (syncTimeout) return;
  syncTimeout = setTimeout(() => {
    syncTimeout = null;
    syncBearCafeLiveVoice(guild, supabase, false);
  }, delayMs);
}

/**
 * ติดตั้งระบบ Voice Activity Sync สำหรับ Bear Cafe
 * @param {import('discord.js').Client} client
 */
function setupBearCafeActivitySync(client) {
  if (process.env.DEV_MODE === "true") {
    logger.info("VOICE_SYNC", "⏭️ Skipping Bear Cafe Live Voice Sync in DEV_MODE to avoid duplicate prod writes.");
    return;
  }

  const supabase = resolveSupabase();

  logger.info("VOICE_SYNC", "🎙️ Initializing Bear Cafe Live Voice Sync service...");

  const startTrackingWithGuild = (guild) => {
    // 1. หน่วง 8 วินาทีรอ Discord voice cache โหลดครบก่อนซิงค์ครั้งแรก
    setTimeout(() => {
      syncBearCafeLiveVoice(guild, supabase, true);
    }, STARTUP_DELAY_MS);

    // 2. ตั้งเวลา Periodic Sync ทุก 5 นาที (ใช้ Smart Dirty Check ข้ามหากจำนวนคนเท่าเดิมเพื่อลด Log Ingestion)
    setInterval(() => {
      syncBearCafeLiveVoice(guild, supabase, false);
    }, SYNC_INTERVAL_MS);

    // 3. ดักจับเหตุการณ์ Voice State Update ใน Bear Cafe แบบ Throttle
    guild.client.on("voiceStateUpdate", (oldState, newState) => {
      const g = newState.guild || oldState.guild;
      if (g && g.id === BEARCAFE_GUILD_ID) {
        if (oldState.channelId !== newState.channelId) {
          throttledTriggerSync(guild, supabase, THROTTLE_DELAY_MS);
        }
      }
    });
  };

  // ตรวจสอบว่า client ที่รันอยู่มีกิลด์ Bear Cafe หรือไม่
  const existingGuild = client.guilds?.cache?.get(BEARCAFE_GUILD_ID);
  if (existingGuild) {
    startTrackingWithGuild(existingGuild);
    return;
  }

  // หากไม่มี (เช่น ใน DEV_MODE ที่บอทหลักรันด้วย SECONDARY_BOT_TOKEN / HealJai token)
  // ให้ใช้ BOT_TOKEN เพื่อเชื่อมต่อ Bear Cafe โดยเฉพาะ
  if (process.env.BOT_TOKEN && process.env.BOT_TOKEN !== client.token) {
    logger.info("VOICE_SYNC", "Client does not have Bear Cafe guild, starting dedicated Main Bot watcher...");
    fallbackBotClient = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildPresences,
      ],
    });

    const clientReadyEvent = Events.ClientReady || "clientReady";
    fallbackBotClient.once(clientReadyEvent, () => {
      const guild = fallbackBotClient.guilds.cache.get(BEARCAFE_GUILD_ID);
      if (guild) {
        logger.success("VOICE_SYNC", `Dedicated Main Bot watcher connected to ${guild.name}`);
        startTrackingWithGuild(guild);
      } else {
        logger.warn("VOICE_SYNC", `Guild ${BEARCAFE_GUILD_ID} not found on Main Bot client`);
      }
    });

    fallbackBotClient.login(process.env.BOT_TOKEN).catch((err) => {
      logger.error("VOICE_SYNC", `Failed to login dedicated Main Bot client: ${err.message}`);
    });
    return;
  }

  // รอจนกว่า client จะพร้อม (ready event)
  const clientReadyEvent = Events.ClientReady || "clientReady";
  client.once(clientReadyEvent, () => {
    const guild = client.guilds.cache.get(BEARCAFE_GUILD_ID);
    if (guild) {
      startTrackingWithGuild(guild);
    }
  });
}

module.exports = {
  setupBearCafeActivitySync,
  syncBearCafeLiveVoice,
};
