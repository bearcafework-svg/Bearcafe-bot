// ===================================================
// handlers/roomDestroyer.js — จัดการการลบห้องและนับถอยหลัง VIP
// ===================================================

const { ChannelType, PermissionFlagsBits } = require("discord.js");
const { deleteRoom, setRoomEmpty, getAllRooms, getRoom, saveRoom } = require("../state/redisClient");
const { isSeparatorChannel, isLobbyChannel } = require("../utils/zoneResolver");
const { safeDeleteChannel } = require("../utils/discordSafety");
const {
  syncVipRoomToDatabase,
  updateVipRoomEmptyStateInDatabase,
  removeVipRoomFromDatabase,
} = require("../src/services/vipRoomService");
const config = require("../config");

const deletingChannels = new Set();
const VIP_RETENTION_MS = 24 * 60 * 60 * 1000; // 24 ชั่วโมง (86,400,000 ms)
const VIP_ACTIVE_CATEGORY_ID = config.roomsCategoryId || "1524122788015636682";
const VIP_INACTIVE_CATEGORY_ID = config.vipInactiveCategoryId || "1549723895936979004";

/**
 * ย้าย Category ของห้อง VIP อย่างปลอดภัย โดยรักษาสิทธิ์เดิมไว้ทั้งหมด
 */
async function moveVipRoomCategory(channel, targetCategoryId, label = "") {
  if (!channel || !targetCategoryId) return;
  if (channel.parentId === targetCategoryId) return;

  try {
    await channel.setParent(targetCategoryId, { lockPermissions: false });
    console.log(`📂 [VIP] ย้ายห้อง "${channel.name}" ไปยัง Category ${label} (${targetCategoryId}) สำเร็จ`);
  } catch (err) {
    if (err.code === 10003 || err.message?.includes("Unknown Channel")) {
      console.warn(`⚠️ [VIP] ห้อง "${channel?.name}" (${channel?.id}) ไม่อยู่ใน Discord แล้ว — ล้างข้อมูลออกจากระบบ`);
      await deleteRoom(channel.id).catch(() => {});
      removeVipRoomFromDatabase(channel.id).catch(() => {});
      return;
    }
    console.error(`❌ [VIP] ย้ายห้อง "${channel?.name}" ไปยัง Category ${label} (${targetCategoryId}) ล้มเหลว:`, err.message);
  }
}

/**
 * คำนวณและจัดรูปแบบข้อความนับถอยหลังของสถานะ Voice Status
 * - เหลือมากกว่า 60 นาที: แสดงเป็นชั่วโมงเท่านั้น (ไม่แสดงนาที) เช่น 24 ชั่วโมง, 23 ชั่วโมง, 2 ชั่วโมง
 * - 60 นาทีสุดท้าย: แสดงเป็นนาที เช่น 60 นาที, 59 นาที ... 1 นาที
 */
function formatRemainingTime(ms) {
  if (ms <= 0) return "🚫 ห้องจะถูกลบ 1 นาที";
  const totalMinutes = Math.floor(ms / (60 * 1000));

  // 60 นาทีสุดท้าย: แสดงเป็นนาที
  if (totalMinutes <= 1) {
    return "🚫 ห้องจะถูกลบ 1 นาที";
  }
  if (totalMinutes <= 60) {
    return `🗑️ ห้องจะถูกลบ ${totalMinutes} นาที`;
  }

  // มากกว่า 60 นาที: นับเฉพาะชั่วโมง (ไม่เอานาที)
  const hours = Math.ceil(totalMinutes / 60);
  return `🗑️ ห้องจะถูกลบ ${hours} ชั่วโมง`;
}

/**
 * ส่งคำขออัปเดต Voice Channel Status ไปยัง Discord REST API
 */
async function setVoiceChannelStatus(guild, channelId, statusText) {
  if (!guild || !guild.client || !guild.client.rest) return;
  try {
    await guild.client.rest.put(`/channels/${channelId}/voice-status`, {
      body: { status: statusText || "" },
    });
  } catch (err) {
    // ข้ามกรณีติด Rate limit หรือห้องไม่อยู่แล้ว
  }
}

/**
 * มาร์กสถานะห้องว่าง
 */
async function markRoomEmpty(channelId) {
  await setRoomEmpty(channelId, Date.now());
}

/**
 * มาร์กสถานะห้องมีคนอยู่ (เคลียร์เวลานับถอยหลัง)
 */
async function markRoomActive(channelId) {
  await setRoomEmpty(channelId, null);
}

/**
 * ซ่อนห้อง VIP จาก Role สมาชิกทั่วไป (1144700895020462200) อัตโนมัติขณะพักห้อง (คงสิทธิ์เจ้าของและผู้ได้รับอนุญาตไว้)
 */
async function syncVipInactiveVisibility(channel, room = null) {
  const memberRoleId = config.vipRoomPermissions?.memberId || "1144700895020462200";
  if (!channel || !memberRoleId || !channel.guild?.roles?.cache?.has(memberRoleId)) return;

  const existingOverwrite = channel.permissionOverwrites?.cache?.get(memberRoleId);
  if (existingOverwrite?.deny?.has(PermissionFlagsBits.ViewChannel)) {
    return;
  }

  const { applyRoomPermissions } = require("./roomPanel");
  const latestRoom = room || (await getRoom(channel.id));
  if (latestRoom) {
    await applyRoomPermissions(channel, latestRoom).catch((err) => {
      console.warn(`⚠️ [VIP] ซ่อนห้อง "${channel.name}" จาก Role ${memberRoleId} ไม่สำเร็จ:`, err.message);
    });
  }
}

/**
 * ล้างเวลานับถอยหลัง เคลียร์ข้อความ Voice Status และย้ายห้อง VIP กลับมาหมวดหมู่ใช้งาน (Active)
 */
async function clearVipRoomCountdown(guild, channelId) {
  await setRoomEmpty(channelId, null);
  updateVipRoomEmptyStateInDatabase(channelId, null).catch(() => {});
  await setVoiceChannelStatus(guild, channelId, "");

  const channel = guild?.channels?.cache?.get(channelId)
    || (guild?.channels?.fetch ? await guild.channels.fetch(channelId).catch(() => null) : null);

  if (channel) {
    await moveVipRoomCategory(channel, VIP_ACTIVE_CATEGORY_ID, "ใช้งาน (Active)");
    const updatedRoom = await getRoom(channelId);
    if (updatedRoom) {
      const { applyRoomPermissions } = require("./roomPanel");
      await applyRoomPermissions(channel, updatedRoom).catch((err) => {
        console.warn(`⚠️ [VIP] คืนค่าสิทธิ์ห้อง "${channel.name}" ไม่สำเร็จ:`, err.message);
      });
    }
  }
}

/**
 * ฟังก์ชันหลักในการทำลายหรือเริ่มนับถอยหลังห้อง
 * @param {Guild} guild 
 * @param {string} channelId 
 * @param {boolean} force บังคับลบทันที (สำหรับปุ่มแผงควบคุม หรือหมดเวลา 24 ชั่วโมง)
 */
async function destroyRoom(guild, channelId, force = false) {
  if (deletingChannels.has(channelId)) return;

  if (isLobbyChannel(channelId) || isSeparatorChannel(channelId)) {
    return;
  }

  const channel = guild.channels.cache.get(channelId)
    || await guild.channels.fetch(channelId).catch(() => null);
  const rooms = await getAllRooms();
  const room = rooms[channelId];

  if (!channel) {
    await deleteRoom(channelId);
    return;
  }

  const nonBotCount = channel.members ? channel.members.filter((m) => !m.user?.bot).size : 0;
  if (nonBotCount > 0) {
    return;
  }

  // หากเป็นห้อง VIP และไม่ใช่การสั่งลบแบบ force -> ให้นับถอยหลัง 24 ชั่วโมง และย้ายไปยัง Inactive Category
  if (room && room.zoneId === "vip" && !force) {
    const emptyAt = room.emptyAt ? Number(room.emptyAt) : Date.now();
    if (!room.emptyAt) {
      await setRoomEmpty(channelId, emptyAt);
      updateVipRoomEmptyStateInDatabase(channelId, emptyAt).catch(() => {});
      console.log(`⏳ ห้อง VIP "${channel.name}" ว่างแล้ว — เริ่มนับถอยหลังลบห้อง 24 ชั่วโมง`);
    }

    const elapsed = Date.now() - emptyAt;
    const remaining = VIP_RETENTION_MS - elapsed;

    // ถ้าเวลาว่างเกิน 24 ชั่วโมงแล้ว (เช่น ระหว่างบอทดับหรือรีสตาร์ต) ให้ลบห้องทันที
    if (remaining <= 0) {
      console.log(`⏰ ห้อง VIP "${channel.name}" ว่างครบ 24 ชั่วโมงแล้ว (ตรวจพบใน destroyRoom) — ทำการลบห้อง`);
      return await destroyRoom(guild, channelId, true);
    }

    await setVoiceChannelStatus(guild, channelId, formatRemainingTime(remaining));
    await moveVipRoomCategory(channel, VIP_INACTIVE_CATEGORY_ID, "พักห้อง (Inactive)");
    const updatedRoom = await getRoom(channelId);
    await syncVipInactiveVisibility(channel, updatedRoom || { ...room, emptyAt });
    return;
  }

  // สำหรับห้องนอน หรือสั่งลบแบบ force
  deletingChannels.add(channelId);
  try {
    await safeDeleteChannel(channel, force ? "VIP room expired or owner requested delete" : "Smart room is empty");
    await deleteRoom(channelId);
    if (room?.zoneId === "vip") {
      removeVipRoomFromDatabase(channelId).catch(() => {});
    }
    console.log(`Deleted room "${channel.name}"`);
  } catch (e) {
    console.error(`Could not delete room ${channelId}:`, e.message);
  } finally {
    deletingChannels.delete(channelId);
  }
}

/**
 * กู้คืนห้อง VIP ที่หลุดออกจาก Redis / vip_active_rooms (หรือมี ownerId ว่าง)
 * โดยจับคู่กับตาราง smart_room_presets (zone_id = 'vip') และ Member Overwrites บน Discord
 */
async function reconcileOrphanedVipRooms(client, rooms) {
  const guild = client.guilds.cache.get(config.bearCafeGuildId) || client.guilds.cache.first();
  if (!guild) return;

  const botId = client.user?.id;
  const now = Date.now();
  const candidates = [];

  for (const ch of guild.channels.cache.values()) {
    if (ch.type !== ChannelType.GuildVoice) continue;
    if (isLobbyChannel(ch.id) || isSeparatorChannel(ch.id)) continue;

    const inInactive = ch.parentId === VIP_INACTIVE_CATEGORY_ID;
    const inActive = ch.parentId === VIP_ACTIVE_CATEGORY_ID;
    if (!inInactive && !inActive) continue;

    const existing = rooms[ch.id];
    const missingOwner = existing && existing.zoneId === "vip" && !/^\d{17,20}$/.test(String(existing.ownerId || ""));
    if (existing && !missingOwner) continue;

    candidates.push({ ch, inInactive, inActive, existing });
  }

  if (candidates.length === 0) return;

  // โหลด VIP presets จาก Supabase เฉพาะเมื่อพบห้องที่ต้องกู้คืน/ซ่อม ownerId เท่านั้น
  let vipPresets = [];
  try {
    const { getSupabaseClient } = require("../src/services/supabaseClient");
    const sb = getSupabaseClient();
    if (sb) {
      const { data } = await sb
        .from("smart_room_presets")
        .select("owner_id, room_name, user_limit, locked, hidden, trusted_user_ids, blocked_user_ids, image_url")
        .eq("zone_id", "vip");
      vipPresets = data || [];
    }
  } catch (err) {
    console.warn("[VIP Reconcile] Failed to fetch smart_room_presets:", err.message);
  }

  const presetByName = new Map();
  const presetByOwner = new Map();
  for (const p of vipPresets) {
    if (p.owner_id) presetByOwner.set(String(p.owner_id), p);
    if (p.room_name) presetByName.set(String(p.room_name).trim(), p);
  }

  for (const { ch, inInactive, inActive, existing } of candidates) {
    let matchedPreset = presetByName.get(String(ch.name || "").trim()) || null;
    let ownerId = matchedPreset?.owner_id ? String(matchedPreset.owner_id) : null;

    // หา ownerId จาก Member Overwrites (เจ้าของห้อง VIP มีสิทธิ์ Speak/SendMessages/MoveMembers ต่างจาก trusted ที่มีแค่ ViewChannel+Connect)
    if (!ownerId && ch.permissionOverwrites?.cache) {
      for (const [id, ow] of ch.permissionOverwrites.cache) {
        if (ow.type !== 1 || id === botId) continue;
        const isOwnerPerm =
          ow.allow?.has(PermissionFlagsBits.ManageChannels) ||
          ow.allow?.has(PermissionFlagsBits.MoveMembers) ||
          ow.allow?.has(PermissionFlagsBits.Speak) ||
          ow.allow?.has(PermissionFlagsBits.SendMessages);
        if (isOwnerPerm) {
          ownerId = id;
          if (!matchedPreset && presetByOwner.has(id)) matchedPreset = presetByOwner.get(id);
          break;
        }
      }
    }

    // fallback: เช็ก member overwrite ที่ตรงกับ owner_id ใน smart_room_presets
    if (!ownerId && ch.permissionOverwrites?.cache) {
      for (const [id, ow] of ch.permissionOverwrites.cache) {
        if (ow.type === 1 && id !== botId && presetByOwner.has(id)) {
          ownerId = id;
          matchedPreset = presetByOwner.get(id);
          break;
        }
      }
    }

    // ในโซน Active ให้กู้เฉพาะห้องที่ยืนยันได้ว่าเป็นห้อง VIP เท่านั้น (ไม่ยุ่งห้องทั่วไป)
    if (inActive && !ownerId && !matchedPreset) continue;

    const nonBotCount = ch.members ? ch.members.filter((m) => !m.user?.bot).size : 0;
    const restoredEmptyAt = existing?.emptyAt ?? (nonBotCount === 0 ? now : null);
    const restoredSettings = matchedPreset
      ? {
          locked: Boolean(matchedPreset.locked),
          hidden: Boolean(matchedPreset.hidden),
          limit: Number.isInteger(matchedPreset.user_limit) ? matchedPreset.user_limit : 0,
          trustedUserIds: Array.isArray(matchedPreset.trusted_user_ids) ? matchedPreset.trusted_user_ids : [],
          blockedUserIds: Array.isArray(matchedPreset.blocked_user_ids) ? matchedPreset.blocked_user_ids : [],
          imageUrl: matchedPreset.image_url || null,
        }
      : existing?.settings;

    const restoredRoom = {
      ...(existing || {}),
      channelId: ch.id,
      guildId: guild.id,
      zoneId: "vip",
      ownerId: ownerId || null,
      createdAt: existing?.createdAt || ch.createdTimestamp || now,
      emptyAt: restoredEmptyAt,
      needsOwnerPanel: existing?.needsOwnerPanel ?? inInactive,
      ...(restoredSettings ? { settings: restoredSettings } : {}),
    };

    await saveRoom(ch.id, restoredRoom).catch(() => {});
    if (ownerId) {
      syncVipRoomToDatabase(ch.id, {
        ownerId,
        guildId: guild.id,
        channelName: ch.name,
        emptyAt: restoredEmptyAt,
      }).catch(() => {});
    }

    rooms[ch.id] = restoredRoom;
    console.log(`🔄 [VIP Reconcile] กู้คืน/ซ่อมห้อง VIP "${ch.name}" (${ch.id}) owner=${ownerId || "unknown"} (คนในห้อง: ${nonBotCount})`);
  }
}

/**
 * ตรวจสอบห้อง VIP ที่ว่างอยู่ทั้งหมดเพื่ออัปเดต Voice Status หรือลบเมื่อครบ 24 ชั่วโมง
 * รันเป็นรอบ Background Loop ทุก 1 นาที
 */
async function checkVipRoomsExpiry(client) {
  try {
    if (!client.guilds?.cache?.size) return;

    const rooms = await getAllRooms();
    await reconcileOrphanedVipRooms(client, rooms);
    const now = Date.now();

    for (const [channelId, room] of Object.entries(rooms)) {
      if (room.zoneId !== "vip") continue;

      // ค้นหาห้องใน Guilds ทั้งหมดของ Client (ลบออกจาก DB เฉพาะเมื่อยืนยันว่าเป็น 10003 Unknown Channel เท่านั้น)
      let channel = null;
      let guild = null;
      let confirmedMissing = false;

      for (const g of client.guilds.cache.values()) {
        const cached = g.channels.cache.get(channelId);
        if (cached) {
          channel = cached;
          guild = g;
          break;
        }
        if (g.channels.fetch) {
          try {
            const fetched = await g.channels.fetch(channelId);
            if (fetched) {
              channel = fetched;
              guild = g;
              break;
            }
          } catch (fetchErr) {
            if (fetchErr?.code === 10003) {
              confirmedMissing = true;
            }
          }
        }
      }

      if (!channel) {
        if (confirmedMissing) {
          await deleteRoom(channelId);
          removeVipRoomFromDatabase(channelId).catch(() => {});
        }
        continue;
      }

      const nonBotCount = channel.members ? channel.members.filter((m) => !m.user?.bot).size : 0;

      // ถ้ามีคนเข้าห้อง -> หยุดนับถอยหลังและเคลียร์สถานะ พร้อมย้ายกลับหมวดหมู่ใช้งาน
      if (nonBotCount > 0) {
        const wasInactive = Boolean(room.emptyAt || channel.parentId !== VIP_ACTIVE_CATEGORY_ID || room.needsOwnerPanel);
        if (room.emptyAt || channel.parentId !== VIP_ACTIVE_CATEGORY_ID) {
          console.log(`👥 มีสมาชิกเข้าห้อง VIP "${channel.name}" — รีเซ็ตและย้ายกลับหมวดหมู่ใช้งาน`);
          await clearVipRoomCountdown(guild, channelId);
        }

        if (wasInactive) {
          const isOwnerInside = Boolean(channel.members?.has(room.ownerId));
          if (isOwnerInside) {
            const ownerMember = channel.members.get(room.ownerId);
            const { resendVipRoomPanel } = require("./roomPanel");
            await resendVipRoomPanel(channel, ownerMember, room).catch(console.error);
          } else {
            const { updateRoom } = require("../state/redisClient");
            await updateRoom(channelId, { needsOwnerPanel: true });
          }
        }
        continue;
      }

      // ถ้าห้องว่างแต่ยังไม่ได้ย้ายไปหมวดหมู่พักห้อง ให้ย้ายทันที
      if (channel.parentId !== VIP_INACTIVE_CATEGORY_ID) {
        await moveVipRoomCategory(channel, VIP_INACTIVE_CATEGORY_ID, "พักห้อง (Inactive)");
      }

      // ถ้าห้องว่างแต่ยังไม่มี emptyAt ให้บันทึกเวลาปัจจุบัน
      if (!room.emptyAt) {
        await setRoomEmpty(channelId, now);
        updateVipRoomEmptyStateInDatabase(channelId, now).catch(() => {});
        await syncVipInactiveVisibility(channel, { ...room, emptyAt: now });
        await setVoiceChannelStatus(guild, channelId, formatRemainingTime(VIP_RETENTION_MS));
        continue;
      }

      await syncVipInactiveVisibility(channel, room);

      const elapsed = now - Number(room.emptyAt);
      const remaining = VIP_RETENTION_MS - elapsed;

      // ถ้าครบ 24 ชั่วโมงแล้ว ให้ลบห้องทันที
      if (remaining <= 0) {
        console.log(`⏰ ห้อง VIP "${channel.name}" ว่างครบ 24 ชั่วโมงแล้ว — ทำการลบห้อง`);
        await destroyRoom(guild, channelId, true);
        continue;
      }

      // อัปเดต Voice Status ตามเวลาคงเหลือ
      const statusText = formatRemainingTime(remaining);
      await setVoiceChannelStatus(guild, channelId, statusText);
    }
  } catch (err) {
    console.error("[roomDestroyer] Error in checkVipRoomsExpiry:", err.message);
  }
}

module.exports = {
  markRoomEmpty,
  markRoomActive,
  clearVipRoomCountdown,
  destroyRoom,
  checkVipRoomsExpiry,
  moveVipRoomCategory,
  formatRemainingTime,
  VIP_ACTIVE_CATEGORY_ID,
  VIP_INACTIVE_CATEGORY_ID,
  VIP_RETENTION_MS,
};
