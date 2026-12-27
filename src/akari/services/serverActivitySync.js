// ===================================================
// serverActivitySync.js — บริการดึงข้อมูลความเคลื่อนไหวเซิร์ฟเวอร์แบบ Periodic Sync
// รองรับการซิงค์ห้องเสียงสด (Active Voice Rooms) เฉพาะสำหรับเซิร์ฟเวอร์ที่มีสิทธิ์ Premium
// และอนุญาตให้แอดมินเลือกหมวดหมู่ผ่าน /setting-voice
// ===================================================

const { isExcludedGuild } = require("../filters/guildIgnoreFilter");

const SYNC_INTERVAL_MS = 10 * 60 * 1000; // ทุก 10 นาที (ลด Supabase Egress & Log Ingestion)
const BEARCAFE_GUILD_ID = process.env.GUILD_ID || "1144251788493602848";
const SYNC_CONCURRENCY = 5; // จำกัดจำนวนอัปเดตพร้อมกันเพื่อไม่ให้ยิงถล่ม Supabase

// Cache ลายเซ็นของแต่ละกิลด์เพื่อทำ Smart Dirty Check ป้องกันการยิง Supabase ซ้ำซ้อน
const guildVoiceSignatures = new Map();
// จดจำกิลด์ที่เคยซิงค์ active_voice_rooms เพื่อเคลียร์ออกเมื่อหมดสิทธิ์ Premium โดยไม่ต้องดึง server_profile JSONB ทุกรอบ
const guildsWithSyncedVoiceRooms = new Set();

/**
 * อัปเดต discord_servers แบบ Atomic JSONB merge ผ่าน RPC (มี Fallback หากยังไม่ได้รัน Migration)
 */
async function updateServerActivityAtomic(mainSupabase, server, opts) {
  const {
    hasAkariBot,
    liveVoiceCount,
    weeklyJoinsCount = null,
    profilePatch = null,
    removeKeys = null,
  } = opts;

  const { error: rpcErr } = await mainSupabase.rpc("merge_discord_server_activity", {
    p_discord_id: server.discord_id,
    p_live_voice_count: liveVoiceCount,
    p_weekly_joins_count: weeklyJoinsCount,
    p_has_akari_bot: hasAkariBot,
    p_profile_patch: profilePatch,
    p_remove_keys: removeKeys,
  });

  if (!rpcErr) return { error: null };

  const isMissingRpc =
    rpcErr.code === "PGRST202" ||
    (rpcErr.message && rpcErr.message.includes("merge_discord_server_activity"));

  if (!isMissingRpc) {
    return { error: rpcErr };
  }

  // Fallback: อัปเดตปกติหากยังไม่ได้รัน SQL migration atomic_server_profile_rpc.sql
  const updatePayload = {
    has_akari_bot: hasAkariBot,
    live_voice_count: liveVoiceCount,
    activity_synced_at: new Date().toISOString(),
  };
  if (weeklyJoinsCount !== null) {
    updatePayload.weekly_joins_count = weeklyJoinsCount;
  }
  if (profilePatch || (Array.isArray(removeKeys) && removeKeys.length > 0)) {
    const merged = { ...(server.server_profile || {}) };
    if (Array.isArray(removeKeys)) {
      for (const k of removeKeys) delete merged[k];
    }
    if (profilePatch) {
      Object.assign(merged, profilePatch);
    }
    updatePayload.server_profile = merged;
  }

  const { error: fallbackErr } = await mainSupabase
    .from("discord_servers")
    .update(updatePayload)
    .eq("id", server.id);

  return { error: fallbackErr || null };
}

async function fetchAllRowsPaginated(supabase, table, columns, filtersFn = null, orderCol = "id") {
  const results = [];
  const PAGE_SIZE = 1000;
  let from = 0;
  while (true) {
    let query = supabase.from(table).select(columns).order(orderCol, { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (filtersFn) query = filtersFn(query);
    const { data, error } = await query;
    if (error) return { data: null, error };
    if (!data || data.length === 0) break;
    results.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return { data: results, error: null };
}

/**
 * ติดตั้งระบบ Periodic Sync สำหรับตรวจสอบสถานะเซิร์ฟเวอร์ในสารบบของ Bear Cafe
 * @param {import('discord.js').Client} client
 * @param {import('@supabase/supabase-js').SupabaseClient} mainSupabase
 */
function setupServerActivitySync(client, mainSupabase) {
  if (!mainSupabase) {
    console.warn("⚠️ [KumaBot:ActivitySync] ขาด Main Supabase Client ระบบ Activity Sync จะไม่ทำงาน");
    return;
  }

  let isSyncing = false;

  const performSync = async () => {
    if (isSyncing) return;
    isSyncing = true;

    try {
      // 1. ดึงข้อมูลเซิร์ฟเวอร์ที่ผ่านการอนุมัติ (approved) แบบ Paginated (ไม่ดึง server_profile JSONB เพื่อประหยัด Egress)
      const { data: servers, error: serverErr } = await fetchAllRowsPaginated(
        mainSupabase,
        "discord_servers",
        "id, discord_id, has_akari_bot, live_voice_count, weekly_joins_count",
        (q) => q.eq("status", "approved"),
        "id"
      );

      if (serverErr) {
        console.error("❌ [KumaBot:ActivitySync] ดึงข้อมูลเซิร์ฟเวอร์ไม่สำเร็จ:", serverErr.message);
        return;
      }

      if (!servers || servers.length === 0) return;

      // 2. ดึงข้อมูล tenant_configs เพื่อตรวจสอบสิทธิ์ Premium และหมวดหมู่ที่ได้รับอนุญาต
      const { data: premiumTenants, error: tenantErr } = await fetchAllRowsPaginated(
        mainSupabase,
        "tenant_configs",
        "guild_id, plan, expires_at, voice_display_categories",
        (q) => q.eq("plan", "premium"),
        "guild_id"
      );

      if (tenantErr) {
        console.warn("⚠️ [KumaBot:ActivitySync] ดึงข้อมูล tenant_configs ไม่สำเร็จ:", tenantErr.message);
      }

      // สร้าง Map สำหรับค้นหากิลด์ที่เป็น Premium และมีหมวดหมู่ที่เลือกไว้
      const premiumCategoriesMap = new Map();
      const now = new Date();
      if (premiumTenants) {
        for (const t of premiumTenants) {
          const isExpired = t.expires_at && new Date(t.expires_at) < now;
          if (!isExpired && Array.isArray(t.voice_display_categories) && t.voice_display_categories.length > 0) {
            premiumCategoriesMap.set(t.guild_id, t.voice_display_categories);
          }
        }
      }

      const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      let updatedCount = 0;

      const processOneServer = async (server) => {
        try {
          // ข้ามเซิร์ฟเวอร์หลัก Bear Cafe และกิลด์ที่อยู่ใน Excluded List เด็ดขาด (ป้องกันลบ Live Voice ของบอทหลัก)
          if (server.discord_id === BEARCAFE_GUILD_ID || isExcludedGuild(server.discord_id)) {
            return;
          }

          const guild = client.guilds.cache.get(server.discord_id);

          if (!guild) {
            // บอทไม่ได้อยู่ในกิลด์นี้ -> อัปเดตสถานะถ้าเดิมเคยบันทึกไว้ว่ามีบอท
            if (server.has_akari_bot || (server.live_voice_count || 0) > 0) {
              const { error: resetErr } = await updateServerActivityAtomic(mainSupabase, server, {
                hasAkariBot: false,
                liveVoiceCount: 0,
                removeKeys: ["active_voice_rooms", "active_voice_rooms_count"],
              });

              if (resetErr) {
                console.warn(`⚠️ [KumaBot:ActivitySync] รีเซ็ตสถานะกิลด์ ${server.discord_id} ไม่สำเร็จ:`, resetErr.message);
              }
            }
            return;
          }

          // 3. คำนวณจำนวนคนในห้องเสียงรวมของเซิร์ฟเวอร์ (ไม่นับบอท)
          let totalVoiceCount = 0;
          if (guild.voiceStates && guild.voiceStates.cache) {
            totalVoiceCount = guild.voiceStates.cache.filter((vs) => {
              return vs.channelId && !vs.member?.user?.bot;
            }).size;
          }

          // 4. คำนวณจำนวนสมาชิกที่เข้าร่วมในรอบ 7 วันล่าสุด
          let weeklyJoins = 0;
          if (guild.members && guild.members.cache) {
            weeklyJoins = guild.members.cache.filter((m) => {
              return !m.user?.bot && m.joinedTimestamp && m.joinedTimestamp >= sevenDaysAgo;
            }).size;
          }

          // 5. จัดการห้องเสียงสด (Active Voice Rooms)
          let shouldUpdateProfile = false;
          let profilePatch = null;
          let removeKeys = null;

          const allowedCategoryIds = premiumCategoriesMap.get(server.discord_id);

          if (allowedCategoryIds && allowedCategoryIds.length > 0) {
            // เซิร์ฟเวอร์มีสิทธิ์ Premium และแอดมินเลือกหมวดหมู่ไว้ -> รวบรวมห้องเสียงที่แอคทีฟ
            const activeRooms = [];

            guild.channels.cache.forEach((channel) => {
              if (
                channel.isVoiceBased() &&
                channel.parentId &&
                allowedCategoryIds.includes(channel.parentId)
              ) {
                const nonBotMembers = channel.members.filter((m) => !m.user?.bot);
                const count = nonBotMembers.size;

                if (count > 0) {
                  const membersList = nonBotMembers.first(15).map((m) => ({
                    id: m.id,
                    name: m.displayName || m.user.username,
                    avatar: m.user.displayAvatarURL({ size: 64, forceStatic: false }),
                    streaming: Boolean(m.voice?.streaming),
                    activity: m.presence?.activities?.[0]?.name || null,
                  }));

                  activeRooms.push({
                    id: channel.id,
                    name: channel.name,
                    category: channel.parent?.name || "ห้องเสียง",
                    count,
                    members: membersList,
                  });
                }
              }
            });

            activeRooms.sort((a, b) => b.count - a.count);

            // Smart Dirty Check สำหรับห้องเสียง
            const roomSignature = `${totalVoiceCount}:${activeRooms.map((r) => `${r.id}:${r.count}`).join(",")}`;
            const lastSignature = guildVoiceSignatures.get(server.discord_id);

            if (roomSignature !== lastSignature) {
              guildVoiceSignatures.set(server.discord_id, roomSignature);
              if (activeRooms.length > 0) {
                guildsWithSyncedVoiceRooms.add(server.discord_id);
              } else {
                guildsWithSyncedVoiceRooms.delete(server.discord_id);
              }
              profilePatch = {
                active_voice_count: totalVoiceCount,
                active_voice_rooms_count: activeRooms.length,
                active_voice_rooms: activeRooms,
                active_voice_updated_at: new Date().toISOString(),
              };
              shouldUpdateProfile = true;
            }
          } else if (!tenantErr) {
            // ไม่มีสิทธิ์ Premium หรือยังไม่ได้เลือกหมวดหมู่ -> เคลียร์ active_voice_rooms เฉพาะกิลด์ที่เคยซิงค์ไว้
            if (guildsWithSyncedVoiceRooms.has(server.discord_id)) {
              removeKeys = ["active_voice_rooms", "active_voice_rooms_count", "active_voice_updated_at"];
              guildVoiceSignatures.delete(server.discord_id);
              guildsWithSyncedVoiceRooms.delete(server.discord_id);
              shouldUpdateProfile = true;
            }
          }

          // 6. ตรวจสอบว่ามีข้อมูลใดเปลี่ยนแปลงหรือไม่ ก่อนส่งบันทึกไป Supabase (Smart Dirty Check)
          const hasBasicChange =
            server.has_akari_bot !== true ||
            server.live_voice_count !== totalVoiceCount ||
            server.weekly_joins_count !== weeklyJoins;

          if (hasBasicChange || shouldUpdateProfile) {
            const { error: updErr } = await updateServerActivityAtomic(mainSupabase, server, {
              hasAkariBot: true,
              liveVoiceCount: totalVoiceCount,
              weeklyJoinsCount: weeklyJoins,
              profilePatch: shouldUpdateProfile ? profilePatch : null,
              removeKeys: shouldUpdateProfile ? removeKeys : null,
            });

            if (updErr) {
              if (shouldUpdateProfile) {
                guildVoiceSignatures.delete(server.discord_id);
              }
              console.warn(`⚠️ [KumaBot:ActivitySync] บันทึกกิลด์ ${server.discord_id} ล้มเหลว:`, updErr.message);
            } else {
              updatedCount++;
            }
          }
        } catch (serverErr) {
          console.warn(`⚠️ [KumaBot:ActivitySync] ซิงค์กิลด์ ${server.discord_id} ผิดพลาด:`, serverErr.message);
        }
      };

      // ประมวลผลแบบจำกัด Concurrency เพื่อความเร็วโดยไม่ยิงถล่ม Supabase
      for (let i = 0; i < servers.length; i += SYNC_CONCURRENCY) {
        const chunk = servers.slice(i, i + SYNC_CONCURRENCY);
        await Promise.all(chunk.map(processOneServer));
      }

      if (updatedCount > 0) {
        console.log(`📡 [KumaBot:ActivitySync] ซิงค์ Activity สำเร็จ (${updatedCount} เซิร์ฟเวอร์)`);
      }
    } catch (err) {
      console.error("❌ [KumaBot:ActivitySync] เกิดข้อผิดพลาดในรอบการซิงค์:", err.message);
    } finally {
      isSyncing = false;
    }
  };

  // รันรอบแรกหลังจากบอทเชื่อมต่อแล้ว 10 วินาที
  setTimeout(performSync, 10000);

  // ตั้ง Interval รันทุก 10 นาที
  const intervalId = setInterval(performSync, SYNC_INTERVAL_MS);

  console.log("⚡ [KumaBot] ติดตั้งระบบ Activity Sync พร้อมรองรับ Voice Rooms สำหรับ Premium เรียบร้อยแล้ว (รันทุก 10 นาที)");

  return () => clearInterval(intervalId);
}

module.exports = { setupServerActivitySync };
