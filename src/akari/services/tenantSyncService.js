// ===================================================
// src/akari/services/tenantSyncService.js
// ระบบซิงค์ข้อมูลกิลด์/เซิร์ฟเวอร์ Multi-Tenant ของ Kuma Bot เข้าสู่ Supabase
// สถาปัตยกรรมแบบ Zero-Bottleneck:
//  - อ่านจาก RAM Cache 100% ไม่ยิง REST API หา Discord ป้องกัน Rate Limit (429)
//  - Batch Upsert ก้อนเดียว ประหยัด DB Connection / Egress
//  - In-Memory Dirty Checking: ข้ามการเขียนหากข้อมูลไม่มีการเปลี่ยนแปลง
// ===================================================

const { isExcludedGuild } = require("../filters/guildIgnoreFilter");

const SYNC_INTERVAL_MS = 30 * 60 * 1000; // ทุก 30 นาที
const MAX_INVITES_PER_SYNC = 5; // จำกัดการสร้าง Invite ต่อรอบซิงค์เพื่อป้องกัน Discord 429 Rate Limit

// In-Memory Dirty Cache สำหรับตรวจจับการเปลี่ยนแปลง
const lastSyncedCache = new Map();

async function fetchAllTenantRows(supabase, table, columns, orderCol) {
  const rows = [];
  const PAGE_SIZE = 1000;
  let from = 0;
  while (true) {
    const { data, error } = await supabase
      .from(table)
      .select(columns)
      .order(orderCol, { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    if (!data || data.length === 0) break;
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
    from += PAGE_SIZE;
  }
  return { data: rows, error: null };
}

/**
 * ลองสร้าง Invite Link ของเซิร์ฟเวอร์แบบถาวร
 * @param {import('discord.js').Guild} guild
 */
async function generateGuildInvite(guild) {
  try {
    if (!guild?.channels?.cache) return null;
    const botMember = guild.members?.me;
    if (!botMember) return null;

    const channel = guild.channels.cache.find(
      (ch) => ch.isTextBased() && ch.permissionsFor(botMember)?.has("CreateInstantInvite")
    );

    if (!channel) return null;

    const invite = await channel.createInvite({
      maxAge: 0,
      maxUses: 0,
      unique: false,
      reason: "Kuma Bot Dashboard Invite",
    });

    return invite.url;
  } catch (err) {
    return null;
  }
}

/**
 * ซิงค์ข้อมูลเซิร์ฟเวอร์ทั้งหมดที่บอทสถิตอยู่เข้าสู่ tenant_configs แบบ Batch
 * @param {import('discord.js').Client} client
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 */
async function syncAllTenants(client, supabase) {
  if (!supabase || !client?.guilds?.cache) return;

  try {
    // 1. ดึงกิลด์ทั้งหมดที่บอทอยู่ (ไม่รวมกิลด์ที่ถูกยกเว้น เช่น กิลด์หลัก Bear Cafe)
    const activeGuilds = client.guilds.cache.filter((g) => !isExcludedGuild(g.id));
    if (activeGuilds.size === 0) return;

    // 2. ดึงข้อมูลกิลด์ที่มีอยู่ใน DB ปัจจุบัน แบบ Paginated เพื่อรักษา plan และ expires_at เดิม
    const { data: existingConfigs, error: fetchErr } = await fetchAllTenantRows(
      supabase,
      "tenant_configs",
      "guild_id, plan, expires_at, status, invite_url, created_at",
      "guild_id"
    );

    if (fetchErr || !existingConfigs) {
      // ป้องกันการเขียน plan: "standard" ทับลูกค้า Premium หากดึง DB ไม่สำเร็จ
      console.error("❌ [KumaBot:TenantSync] ดึงข้อมูล tenant_configs ไม่สำเร็จ (ยกเลิกรอบซิงค์เพื่อความปลอดภัยของ Premium):", fetchErr?.message);
      return;
    }

    const existingMap = new Map();
    for (const item of existingConfigs) {
      existingMap.set(item.guild_id, item);
    }

    const nowIso = new Date().toISOString();
    const rowsToUpsert = [];
    let skippedCount = 0;
    let invitesCreatedThisCycle = 0;

    // 3. วนลูปอ่านข้อมูลจาก RAM Cache ของ Discord.js (จำกัดการสร้าง Invite ต่อรอบเพื่อกัน 429)
    for (const [guildId, guild] of activeGuilds) {
      const name = guild.name || `Server ${guildId}`;
      const iconUrl = guild.iconURL({ dynamic: true, size: 128 }) || null;
      const memberCount = Number(guild.memberCount) || 0;
      const ownerId = guild.ownerId || null;
      const ownerMember = ownerId ? guild.members.cache.get(ownerId) : null;
      const ownerName = ownerMember?.user?.tag || ownerMember?.user?.username || null;

      const existing = existingMap.get(guildId);
      let inviteUrl = existing?.invite_url || null;

      // ดึงวันที่บอทถูกเชิญเข้าเซิร์ฟเวอร์จริงจาก Discord API (guild.joinedAt)
      const rawJoinedAt = guild.joinedAt || guild.members?.me?.joinedAt || null;
      const joinedAtIso = rawJoinedAt ? new Date(rawJoinedAt).toISOString() : (existing?.created_at || nowIso);

      // ถ้ายังไม่มี invite_url ให้บอทลองสร้างลิงก์เชิญอัตโนมัติ (จำกัดไม่เกิน MAX_INVITES_PER_SYNC ต่อรอบ)
      if (!inviteUrl && invitesCreatedThisCycle < MAX_INVITES_PER_SYNC) {
        invitesCreatedThisCycle++;
        inviteUrl = await generateGuildInvite(guild);
      }

      // ตรวจสอบ Dirty Cache: ถ้าข้อมูลเหมือนเดิมทุกประการ (รวมถึง created_at) ให้ข้ามการเขียนลง DB
      const cacheKey = `${name}|${iconUrl}|${memberCount}|${ownerId}|${ownerName}|${inviteUrl}|${joinedAtIso}`;
      const prevKey = lastSyncedCache.get(guildId);
      if (
        prevKey === cacheKey &&
        existingMap.has(guildId) &&
        existing?.status === "active" &&
        existing?.created_at === joinedAtIso
      ) {
        skippedCount++;
        continue;
      }

      const row = {
        guild_id: guildId,
        guild_name: name,
        icon_url: iconUrl,
        member_count: memberCount,
        owner_id: ownerId,
        owner_name: ownerName,
        status: "active",
        plan: existing?.plan || "standard",
        expires_at: existing?.expires_at || null,
        invite_url: inviteUrl,
        created_at: joinedAtIso,
        updated_at: nowIso,
      };

      rowsToUpsert.push(row);
      lastSyncedCache.set(guildId, cacheKey);
    }

    // 4. Batch Upsert เข้า tenant_configs ก้อนเดียว
    if (rowsToUpsert.length > 0) {
      const { error: upsertErr } = await supabase
        .from("tenant_configs")
        .upsert(rowsToUpsert, { onConflict: "guild_id" });

      if (upsertErr) {
        console.error("❌ [KumaBot:TenantSync] Batch upsert tenant_configs ล้มเหลว:", upsertErr.message);
      } else {
        console.log(`⚡ [KumaBot:TenantSync] ซิงค์สำเร็จ ${rowsToUpsert.length} เซิร์ฟเวอร์ (ข้ามที่ไม่เปลี่ยน ${skippedCount} รายการ)`);
      }
    }

    // 5. ซิงค์ชื่อห้องใน tenant_minigame_channels สำหรับห้องที่มีอยู่ในกิลด์ (Paginated)
    try {
      const { data: channels, error: chFetchErr } = await fetchAllTenantRows(
        supabase,
        "tenant_minigame_channels",
        "id, guild_id, channel_id, channel_name, game_id",
        "id"
      );

      if (!chFetchErr && channels && channels.length > 0) {
        const channelUpdates = [];
        for (const ch of channels) {
          const guild = activeGuilds.get(ch.guild_id);
          if (!guild) continue;
          const discordChannel = guild.channels.cache.get(ch.channel_id);
          if (discordChannel && discordChannel.name && discordChannel.name !== ch.channel_name) {
            channelUpdates.push({
              id: ch.id,
              guild_id: ch.guild_id,
              game_id: ch.game_id,
              channel_id: ch.channel_id,
              channel_name: discordChannel.name,
            });
          }
        }

        if (channelUpdates.length > 0) {
          const { error: chUpsertErr } = await supabase
            .from("tenant_minigame_channels")
            .upsert(channelUpdates, { onConflict: "id" });
          if (chUpsertErr) {
            console.warn("⚠️ [KumaBot:TenantSync] อัปเดตชื่อห้อง tenant_minigame_channels ล้มเหลว:", chUpsertErr.message);
          }
        }
      }
    } catch (chErr) {
      console.warn("⚠️ [KumaBot:TenantSync] เกิดข้อผิดพลาดในกระบวนการซิงค์ชื่อห้อง:", chErr?.message || chErr);
    }

    // 6. ตรวจหาเซิร์ฟเวอร์ที่บอทไม่ได้อยู่อีกต่อไปแล้ว แล้วอัปเดต status = 'left'
    if (existingConfigs) {
      const leftGuildIds = [];
      for (const item of existingConfigs) {
        if (item.status === "active" && !activeGuilds.has(item.guild_id) && !isExcludedGuild(item.guild_id)) {
          leftGuildIds.push(item.guild_id);
        }
      }

      if (leftGuildIds.length > 0) {
        const { error: leftErr } = await supabase
          .from("tenant_configs")
          .update({ status: "left", updated_at: nowIso })
          .in("guild_id", leftGuildIds);

        if (leftErr) {
          console.warn("⚠️ [KumaBot:TenantSync] อัปเดตสถานะ left ไม่สำเร็จ:", leftErr.message);
        } else {
          console.log(`ℹ️ [KumaBot:TenantSync] ปรับสถานะเซิร์ฟเวอร์ที่บอทออกแล้ว (${leftGuildIds.length} กิลด์)`);
        }
      }
    }
  } catch (err) {
    console.error("❌ [KumaBot:TenantSync] เกิดข้อผิดพลาดขณะซิงค์:", err.message);
  }
}

/**
 * ติดตั้งระบบ Tenant Sync อัตโนมัติ (Startup, Interval, Events)
 * @param {import('discord.js').Client} client
 * @param {import('@supabase/supabase-js').SupabaseClient} supabase
 */
function setupTenantSync(client, supabase) {
  if (!supabase) return;

  // 1. ซิงค์เมื่อบอทออนไลน์รอบแรก (รอแคช Discord กิลด์โหลดครบ 2 วินาที)
  setTimeout(() => {
    syncAllTenants(client, supabase).catch(() => {});
  }, 2000);

  // 2. ซิงค์รอบเวลาแบบประหยัด Egress (ทุก 30 นาที)
  setInterval(() => {
    syncAllTenants(client, supabase).catch(() => {});
  }, SYNC_INTERVAL_MS);

  // 3. Event: เมื่อบอทถูกเชิญเข้าเซิร์ฟเวอร์ใหม่
  client.on("guildCreate", async (guild) => {
    if (isExcludedGuild(guild.id)) return;
    try {
      const name = guild.name || `Server ${guild.id}`;
      const iconUrl = guild.iconURL({ dynamic: true, size: 128 }) || null;
      const memberCount = Number(guild.memberCount) || 0;
      const ownerId = guild.ownerId || null;
      const ownerMember = ownerId ? guild.members.cache.get(ownerId) : null;
      const ownerName = ownerMember?.user?.tag || ownerMember?.user?.username || null;

      // ตรวจสอบข้อมูลเดิมก่อน เพื่อไม่ให้เขียน plan: "standard" ทับสิทธิ์ Premium เดิมของลูกค้า
      const { data: existingRow, error: existingErr } = await supabase
        .from("tenant_configs")
        .select("plan, expires_at, invite_url")
        .eq("guild_id", guild.id)
        .maybeSingle();

      if (existingErr) {
        console.warn("⚠️ [KumaBot:TenantSync] เช็ก tenant_configs เดิมใน guildCreate ไม่สำเร็จ:", existingErr.message);
        return;
      }

      const inviteUrl = existingRow?.invite_url || (await generateGuildInvite(guild));

      const { error: upsertErr } = await supabase.from("tenant_configs").upsert(
        {
          guild_id: guild.id,
          guild_name: name,
          icon_url: iconUrl,
          member_count: memberCount,
          owner_id: ownerId,
          owner_name: ownerName,
          status: "active",
          plan: existingRow?.plan || "standard",
          expires_at: existingRow?.expires_at || null,
          invite_url: inviteUrl,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "guild_id" }
      );
      if (upsertErr) {
        console.warn("⚠️ [KumaBot:TenantSync] บันทึกเซิร์ฟเวอร์ใหม่ล้มเหลว:", upsertErr.message);
        return;
      }
      console.log(`🎉 [KumaBot:TenantSync] ลงทะเบียนเซิร์ฟเวอร์ใหม่: ${name} (${guild.id})`);
    } catch (e) {
      console.error("⚠️ [KumaBot:TenantSync] บันทึกเซิร์ฟเวอร์ใหม่ล้มเหลว:", e.message);
    }
  });

  // 4. Event: เมื่อบอทถูกเตะออกจากเซิร์ฟเวอร์
  client.on("guildDelete", async (guild) => {
    if (isExcludedGuild(guild.id)) return;
    try {
      const { error: delErr } = await supabase
        .from("tenant_configs")
        .update({ status: "left", updated_at: new Date().toISOString() })
        .eq("guild_id", guild.id);
      if (delErr) {
        console.warn("⚠️ [KumaBot:TenantSync] อัปเดตสถานะเซิร์ฟเวอร์ที่ออกล้มเหลว:", delErr.message);
        return;
      }
      lastSyncedCache.delete(guild.id);
      console.log(`👋 [KumaBot:TenantSync] บอทออกจากเซิร์ฟเวอร์: ${guild.name || guild.id}`);
    } catch (e) {
      console.error("⚠️ [KumaBot:TenantSync] อัปเดตสถานะเซิร์ฟเวอร์ที่ออกล้มเหลว:", e.message);
    }
  });
}

module.exports = {
  setupTenantSync,
  syncAllTenants,
};
