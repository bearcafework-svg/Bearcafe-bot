// src/features/rentHouse/services/rentHouseService.js
// Database Access & Discord Permission Overwrite Services for Rent House System

const { PermissionFlagsBits, OverwriteType } = require("discord.js");
const { createClient } = require("@supabase/supabase-js");

const MEMBER_ROLE_ID = "1144700895020462200";
const RENT_HOUSE_CATEGORY_ID = "1524122689604816986";

let supabaseClient = null;

function getSupabase() {
  if (!supabaseClient) {
    const { getSupabaseClient } = require("../../../services/supabaseClient");
    supabaseClient = getSupabaseClient();
  }
  return supabaseClient;
}

const MEMBER_ALLOW_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.Connect,
  PermissionFlagsBits.Speak,
  PermissionFlagsBits.Stream,
  PermissionFlagsBits.UseVAD,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.UseSoundboard,
  PermissionFlagsBits.UseApplicationCommands,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.EmbedLinks,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.UseExternalEmojis,
  PermissionFlagsBits.UseExternalStickers,
  PermissionFlagsBits.SendVoiceMessages,
];

/**
 * ค้นหา User ID ของเจ้าของบ้านเช่า
 */
async function getRentHouseOwnerId(channel) {
  if (!channel || channel.parentId !== RENT_HOUSE_CATEGORY_ID) return null;

  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data: setting } = await supabase
        .from("rent_house_settings")
        .select("owner_id")
        .eq("channel_id", channel.id)
        .maybeSingle();

      if (setting?.owner_id) {
        return setting.owner_id;
      }

      const { data: contracts } = await supabase
        .from("contracts")
        .select("member_id")
        .eq("type", "house")
        .ilike("room_link", `%${channel.id}%`)
        .limit(1);

      if (contracts && contracts.length > 0) {
        return contracts[0].member_id;
      }
    } catch (e) {
      console.error("[rentHouseService] Error getting rent house owner id:", e.message);
    }
  }

  if (channel.permissionOverwrites?.cache) {
    for (const [id, ow] of channel.permissionOverwrites.cache) {
      if (ow.type === OverwriteType.Member || ow.type === 1) {
        if (ow.allow.has(PermissionFlagsBits.MuteMembers) || ow.allow.has(PermissionFlagsBits.MoveMembers)) {
          return id;
        }
      }
    }
  }

  return null;
}

/**
 * ตรวจสอบสิทธิ์เจ้าของห้องบ้านเช่า
 */
async function isRentHouseOwner(channel, userId) {
  if (!channel || !userId) return false;
  const ownerId = await getRentHouseOwnerId(channel);
  return ownerId === userId;
}

/**
 * ดึงข้อมูลสัญญาเช่าจาก Supabase
 */
async function getRentHouseContract(channelId) {
  const supabase = getSupabase();
  if (!supabase) return { success: false, error: "ไม่สามารถเชื่อมต่อฐานข้อมูล Supabase ได้ในขณะนี้" };

  try {
    const { data: contracts, error } = await supabase
      .from("contracts")
      .select("*")
      .eq("type", "house")
      .ilike("room_link", `%${channelId}%`)
      .order("created_at", { ascending: false })
      .limit(1);

    if (error) throw error;
    if (!contracts || contracts.length === 0) {
      return { success: true, contract: null };
    }

    return { success: true, contract: contracts[0] };
  } catch (err) {
    console.error("[rentHouseService] Error fetching contract info:", err.message);
    return { success: false, error: err.message };
  }
}

/**
 * ซิงค์ Permission Overwrites บน Discord ให้ตรงตามข้อมูลใน Supabase (rent_house_settings)
 */
async function syncRentHousePermissions(channel, setting = null) {
  if (!channel) return;

  const supabase = getSupabase();
  let currentSetting = setting;

  if (!currentSetting && supabase) {
    try {
      const { data } = await supabase
        .from("rent_house_settings")
        .select("*")
        .eq("channel_id", channel.id)
        .maybeSingle();
      currentSetting = data;
    } catch (e) {
      console.error("[rentHouseService] Error loading setting for sync:", e.message);
    }
  }

  const memberRole = channel.guild.roles.cache.get(MEMBER_ROLE_ID) || MEMBER_ROLE_ID;
  const isHidden = !!currentSetting?.hidden;
  const isLocked = !!currentSetting?.locked;

  // 1. กำหนดสิทธิ์ให้ยศสมาชิกหลัก
  const deniedPermissions = [
    ...(isHidden ? [PermissionFlagsBits.ViewChannel] : []),
    ...(isLocked ? [PermissionFlagsBits.Connect] : []),
  ];

  const editOptions = {};
  for (const perm of MEMBER_ALLOW_PERMISSIONS) {
    const key = Object.keys(PermissionFlagsBits).find((k) => PermissionFlagsBits[k] === perm);
    if (key) {
      editOptions[key] = !deniedPermissions.includes(perm);
    }
  }
  await channel.permissionOverwrites.edit(memberRole, editOptions).catch((err) => {
    console.error(`[rentHouseService] edit memberRole overwrite failed (${channel.id}):`, err.message);
  });

  // 2. ซิงค์สิทธิ์รายบุคคลสำหรับ Trusted Users (trusted_user_ids)
  const trustedIds = new Set(currentSetting?.trusted_user_ids || []);
  for (const tId of trustedIds) {
    await channel.permissionOverwrites.edit(tId, {
      ViewChannel: true,
      Connect: true,
      Speak: true,
      Stream: true,
      SendMessages: true,
      ReadMessageHistory: true,
    }).catch((err) => {
      console.error(`[rentHouseService] edit trusted overwrite failed (${channel.id}, user ${tId}):`, err.message);
    });
  }

  // 3. ซิงค์สิทธิ์รายบุคคลสำหรับ Blocked Users (blocked_user_ids)
  const blockedIds = new Set(currentSetting?.blocked_user_ids || []);
  for (const bId of blockedIds) {
    await channel.permissionOverwrites.edit(bId, {
      ViewChannel: false,
      Connect: false,
      Speak: false,
    }).catch((err) => {
      console.error(`[rentHouseService] edit blocked overwrite failed (${channel.id}, user ${bId}):`, err.message);
    });
  }

  // 4. ลบ overwrite ของสมาชิกที่ไม่ใช่ bot, owner, trusted หรือ blocked
  const botId = channel.client?.user?.id;
  const ownerId = currentSetting?.owner_id;
  for (const [id, overwrite] of channel.permissionOverwrites.cache) {
    if (overwrite.type === 1 /* Member */) {
      if (id !== botId && id !== ownerId && !trustedIds.has(id) && !blockedIds.has(id)) {
        await channel.permissionOverwrites.delete(id).catch(() => {});
      }
    }
  }
}

/**
 * สลับสถานะล็อคห้อง
 */
async function toggleRentHouseLock(channel, ownerId) {
  const supabase = getSupabase();
  let currentSetting = null;
  if (supabase) {
    const { data } = await supabase
      .from("rent_house_settings")
      .select("*")
      .eq("channel_id", channel.id)
      .maybeSingle();
    currentSetting = data;
  }

  const roleOverwrite = channel.permissionOverwrites.cache.get(MEMBER_ROLE_ID);
  const isCurrentlyLocked = currentSetting ? !!currentSetting.locked : (roleOverwrite?.deny.has(PermissionFlagsBits.Connect) ?? false);
  const willLock = !isCurrentlyLocked;

  const newSetting = {
    channel_id: channel.id,
    owner_id: currentSetting?.owner_id || ownerId,
    locked: willLock,
    hidden: currentSetting?.hidden || false,
    trusted_user_ids: currentSetting?.trusted_user_ids || [],
    blocked_user_ids: currentSetting?.blocked_user_ids || [],
    image_url: currentSetting?.image_url || null,
    permission_presets: currentSetting?.permission_presets || [],
    updated_at: new Date().toISOString(),
  };

  if (supabase) {
    const { error: upsertErr } = await supabase
      .from("rent_house_settings")
      .upsert(newSetting, { onConflict: "owner_id" });
    if (upsertErr) {
      console.error("[rentHouseService] toggleRentHouseLock upsert error:", upsertErr.message);
    }
  }

  await syncRentHousePermissions(channel, newSetting);
  return willLock;
}

/**
 * สลับสถานะซ่อนห้อง
 */
async function toggleRentHouseHide(channel, ownerId) {
  const supabase = getSupabase();
  let currentSetting = null;
  if (supabase) {
    const { data } = await supabase
      .from("rent_house_settings")
      .select("*")
      .eq("channel_id", channel.id)
      .maybeSingle();
    currentSetting = data;
  }

  const roleOverwrite = channel.permissionOverwrites.cache.get(MEMBER_ROLE_ID);
  const isCurrentlyHidden = currentSetting ? !!currentSetting.hidden : (roleOverwrite?.deny.has(PermissionFlagsBits.ViewChannel) ?? false);
  const willHide = !isCurrentlyHidden;

  const newSetting = {
    channel_id: channel.id,
    owner_id: currentSetting?.owner_id || ownerId,
    locked: currentSetting?.locked || false,
    hidden: willHide,
    trusted_user_ids: currentSetting?.trusted_user_ids || [],
    blocked_user_ids: currentSetting?.blocked_user_ids || [],
    image_url: currentSetting?.image_url || null,
    permission_presets: currentSetting?.permission_presets || [],
    updated_at: new Date().toISOString(),
  };

  if (supabase) {
    const { error: upsertErr } = await supabase
      .from("rent_house_settings")
      .upsert(newSetting, { onConflict: "owner_id" });
    if (upsertErr) {
      console.error("[rentHouseService] toggleRentHouseHide upsert error:", upsertErr.message);
    }
  }

  await syncRentHousePermissions(channel, newSetting);
  return willHide;
}

/**
 * ดึงข้อมูลการตั้งค่าและสมาชิกที่ได้รับสิทธิ์พิเศษ
 */
async function getRentHousePermissionsInfo(channel) {
  const supabase = getSupabase();
  let setting = null;
  if (supabase) {
    const { data } = await supabase
      .from("rent_house_settings")
      .select("*")
      .eq("channel_id", channel.id)
      .maybeSingle();
    setting = data;
  }
  return setting;
}

/**
 * จัดการ User Select (Trust, Untrust, Block, Unblock, Kick)
 */
async function processRentUserSelect(channel, ownerId, customId, targetUserIds, guild) {
  const supabase = getSupabase();
  let currentSetting = null;
  if (supabase) {
    const { data } = await supabase
      .from("rent_house_settings")
      .select("*")
      .eq("channel_id", channel.id)
      .maybeSingle();
    currentSetting = data;
  }

  let trustedSet = new Set(currentSetting?.trusted_user_ids || []);
  let blockedSet = new Set(currentSetting?.blocked_user_ids || []);
  const kickedNames = [];
  const processedNames = [];
  const skippedFullNames = [];

  for (const userId of targetUserIds) {
    const userMention = `<@${userId}>`;

    if (customId.includes("trust") && !customId.includes("untrust")) {
      blockedSet.delete(userId);
      if (trustedSet.has(userId) || trustedSet.size < 15) {
        trustedSet.add(userId);
        processedNames.push(userMention);
      } else {
        skippedFullNames.push(userMention);
      }
    } else if (customId.includes("untrust")) {
      trustedSet.delete(userId);
      processedNames.push(userMention);
      await channel.permissionOverwrites.delete(userId).catch(() => {});
    } else if (customId.includes("block") && !customId.includes("unblock")) {
      trustedSet.delete(userId);
      if (blockedSet.has(userId) || blockedSet.size < 15) {
        blockedSet.add(userId);
        processedNames.push(userMention);
      } else {
        skippedFullNames.push(userMention);
      }
      const member = guild?.members?.cache?.get(userId);
      if (member && member.voice?.channelId === channel.id) {
        await member.voice.disconnect("Blocked by rent house owner").catch(() => {});
        kickedNames.push(userMention);
      }
    } else if (customId.includes("unblock")) {
      blockedSet.delete(userId);
      processedNames.push(userMention);
      await channel.permissionOverwrites.delete(userId).catch(() => {});
    } else if (customId.includes("kick")) {
      trustedSet.delete(userId);
      processedNames.push(userMention);
      const member = guild?.members?.cache?.get(userId);
      if (member && member.voice?.channelId === channel.id) {
        await member.voice.disconnect("Kicked by rent house owner").catch(() => {});
        kickedNames.push(userMention);
      }
    }
  }

  const updatedSetting = {
    channel_id: channel.id,
    owner_id: currentSetting?.owner_id || ownerId,
    locked: currentSetting?.locked || false,
    hidden: currentSetting?.hidden || false,
    trusted_user_ids: Array.from(trustedSet),
    blocked_user_ids: Array.from(blockedSet),
    image_url: currentSetting?.image_url || null,
    permission_presets: currentSetting?.permission_presets || [],
    updated_at: new Date().toISOString(),
  };

  let saveError = null;
  if (supabase) {
    const { error: upsertErr } = await supabase
      .from("rent_house_settings")
      .upsert(updatedSetting, { onConflict: "owner_id" });
    if (upsertErr) {
      saveError = upsertErr.message;
      console.error("[rentHouseService] processRentUserSelect upsert error:", upsertErr.message);
    }
  }

  await syncRentHousePermissions(channel, updatedSetting);

  return {
    processedNames: processedNames.join(", "),
    skippedFullNames: skippedFullNames.join(", "),
    kickedNames,
    saveError,
    updatedSetting,
  };
}

/**
 * บันทึกรูปภาพแผงควบคุมบ้านเช่า และ Auto-Sync ไปยังห้อง VIP ของ owner_id เดียวกัน
 */
async function saveRentHouseImage(channelId, ownerId, imageUrl) {
  const supabase = getSupabase();
  if (supabase) {
    const { data: current } = await supabase
      .from("rent_house_settings")
      .select("*")
      .eq("channel_id", channelId)
      .maybeSingle();

    const newSetting = {
      channel_id: channelId,
      owner_id: current?.owner_id || ownerId,
      locked: current?.locked || false,
      hidden: current?.hidden || false,
      trusted_user_ids: current?.trusted_user_ids || [],
      blocked_user_ids: current?.blocked_user_ids || [],
      permission_presets: current?.permission_presets || [],
      image_url: imageUrl,
      updated_at: new Date().toISOString(),
    };

    const { error: upsertErr } = await supabase
      .from("rent_house_settings")
      .upsert(newSetting, { onConflict: "owner_id" });
    if (upsertErr) {
      console.error("[rentHouseService] saveRentHouseImage upsert error:", upsertErr.message);
    }

    // Auto-sync ไปยังห้อง VIP (smart_room_presets) ของ owner เดียวกัน
    try {
      const { saveSmartRoomPreset, getSmartRoomPreset } = require("../../../../utils/smartRoomPresets");
      const currentPreset = (await getSmartRoomPreset(ownerId, "vip")) || {};
      await saveSmartRoomPreset(ownerId, "vip", {
        ...currentPreset,
        imageUrl: imageUrl,
      });
    } catch (err) {
      console.warn("[rentHouseService] Auto-sync to smart_room_presets failed:", err.message);
    }
  }
  return true;
}

module.exports = {
  MEMBER_ROLE_ID,
  RENT_HOUSE_CATEGORY_ID,
  getSupabase,
  isRentHouseOwner,
  getRentHouseOwnerId,
  getRentHouseContract,
  syncRentHousePermissions,
  toggleRentHouseLock,
  toggleRentHouseHide,
  getRentHousePermissionsInfo,
  processRentUserSelect,
  saveRentHouseImage,
};
