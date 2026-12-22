// src/services/contractNotifier.js
// ระบบแจ้งเตือนสัญญาเช่าบ้านอัตโนมัติเมื่อใกล้หมดอายุ (Auto Contract Notifier)

const { getSupabaseClient } = require("./supabaseClient");

function getSupabase() {
  return getSupabaseClient();
}

const BANNER_URL = "https://cdn.discordapp.com/attachments/1524704267015819274/1532076197175890202/NewsBoard_-_bearcafe_18.png?ex=6a6b88a6&is=6a6a3726&hm=ef43133d686f69bf503f1714d46b357579a945a28a9011e6827cc491f9ecf503&";
const RENEW_URL = "https://discord.com/channels/1144251788493602848/1524124116053917747";
const CHECK_INTERVAL_MS = 60 * 60 * 1000; // ตรวจสอบทุกๆ 1 ชั่วโมง

/**
 * ดึง Channel ID จาก room_link (เช่น https://discord.com/channels/guild_id/channel_id)
 */
function extractChannelId(roomLink) {
  if (!roomLink) return null;
  const match = roomLink.match(/channels\/\d+\/(\d+)/);
  if (match) return match[1];
  if (/^\d{17,20}$/.test(roomLink.trim())) return roomLink.trim();
  return null;
}

/**
 * ฟังก์ชันตรวจสอบและส่งแจ้งเตือนสัญญาเช่าบ้านใกล้หมดอายุ
 */
async function checkAndNotifyContracts(client) {
  const supabase = getSupabase();
  if (!supabase) {
    console.log("[contractNotifier] Skip check: Supabase environment variables not set.");
    return;
  }

  try {
    const { data: contracts, error } = await supabase
      .from("contracts")
      .select("*")
      .eq("type", "house")
      .not("end_at", "is", null);

    if (error) throw error;
    if (!contracts || contracts.length === 0) return;

    const now = Date.now();

    for (const contract of contracts) {
      const endMs = new Date(contract.end_at).getTime();
      const remainingMs = endMs - now;
      const remainingDays = remainingMs / (1000 * 60 * 60 * 24);

      const editLog = Array.isArray(contract.edit_log) ? contract.edit_log : [];
      const notifiedTags = editLog.map((log) => log.tag).filter(Boolean);

      let notificationTier = null;

      if (remainingMs <= 0 && !notifiedTags.includes("notified_expired")) {
        notificationTier = "expired";
      } else if (remainingDays <= 1 && remainingDays > 0 && !notifiedTags.includes("notified_1d")) {
        notificationTier = "1d";
      } else if (remainingDays <= 3 && remainingDays > 1 && !notifiedTags.includes("notified_3d")) {
        notificationTier = "3d";
      }

      if (!notificationTier) continue;

      // หาเป้าหมายการส่งข้อความ
      const targetChannelId = extractChannelId(contract.room_link) || process.env.DISCORD_CONTRACT_NOTIFY_CHANNEL_ID;
      if (!targetChannelId) continue;

      const endUnix = Math.floor(endMs / 1000);

      // ดึงรูปโปรไฟล์ของผู้เช่าจาก Discord เพื่อส่งไปแสดงใน Section Thumbnail (type 11)
      let avatarUrl = "https://cdn.discordapp.com/embed/avatars/0.png";
      try {
        const targetUser = await client.users.fetch(contract.member_id).catch(() => null);
        if (targetUser) {
          avatarUrl = targetUser.displayAvatarURL({ size: 256, extension: "png" });
        }
      } catch {
        // ใช้ default avatar ด้านบน
      }

      let notifySuccess = false;

      // 1. ลองเรียกใช้ Edge Function "send-contract-notify" เพื่อให้รูปแบบการ์ดตรงกับฝั่งเว็บ 100%
      try {
        const { error: fnError } = await supabase.functions.invoke("send-contract-notify", {
          body: {
            member_id: contract.member_id,
            end_unix: endUnix,
            room_link: contract.room_link || "-",
            channel_id: targetChannelId,
            avatar_url: avatarUrl,
          },
        });
        if (!fnError) {
          notifySuccess = true;
          console.log(`[contractNotifier] Successfully invoked send-contract-notify Edge Function for ${contract.member_id}`);
        } else {
          let detail = "";
          try {
            if (fnError.context && typeof fnError.context.text === "function") {
              const status = fnError.context.status ? `HTTP ${fnError.context.status}` : "";
              const bodyText = await fnError.context.text().catch(() => "");
              detail = [status, bodyText.slice(0, 300)].filter(Boolean).join(" | ");
            }
          } catch {}
          console.warn("[contractNotifier] Edge Function invoke warning:", fnError.message, detail ? `(${detail})` : "");
        }
      } catch (invokeErr) {
        console.warn("[contractNotifier] Failed to invoke Edge Function, falling back to direct Discord send:", invokeErr.message);
      }

      // 2. ถ้า Edge Function ไม่ตอบกลับ ให้ส่งตรงผ่าน Discord Bot Payload ล่าสุด
      if (!notifySuccess) {
        const targetChannel = await client.channels.fetch(targetChannelId).catch(() => null);
        if (targetChannel) {
          const headerText = [
            `## <a:bearg11:1396016056035840140>︲__\` 𝖭𝗈𝗍𝗂𝖼𝖾 ₊ แจ้งเตือนสัญญาใกล้หมดอายุ 𓂃 \`__`,
            `-# **สาเหตุ:** *บ้านเช่าของคุณใกล้หมดแล้ว หากไม่อยากให้บ้านถูกยึด ต่อด่วน ต่อด่วน ต่อด่วน!* <:cuteplant:1152834055528783872>`,
          ].join("\n");

          const detailText = [
            `> (👤)︰<@${contract.member_id}> — ${contract.member_id}`,
            `> (⏰)︰<t:${endUnix}:F> (<t:${endUnix}:R>)`,
            `> (🏡)︰${contract.room_link || "-"}`,
          ].join("\n");

          const payload = {
            flags: 32768,
            components: [
              {
                type: 17,
                components: [
                  {
                    type: 10,
                    content: headerText,
                  },
                  {
                    type: 14,
                    spacing: 2,
                    divider: true,
                  },
                  {
                    type: 9,
                    components: [
                      {
                        type: 10,
                        content: detailText,
                      },
                    ],
                    accessory: {
                      type: 11,
                      media: {
                        url: avatarUrl,
                      },
                    },
                  },
                  {
                    type: 14,
                    spacing: 1,
                    divider: false,
                  },
                  {
                    type: 1,
                    components: [
                      {
                        type: 2,
                        style: 5,
                        label: "︲ต่อสัญญา",
                        url: RENEW_URL,
                        emoji: {
                          id: "1212856675053346897",
                          name: "bearcafe_star",
                          animated: false,
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          };

          try {
            await targetChannel.send(payload);
            notifySuccess = true;
          } catch (sendErr) {
            console.error(`[contractNotifier] Direct send failed for channel ${targetChannelId}:`, sendErr.message);
          }
        }
      }

      if (notifySuccess) {
        // บันทึก Log การส่งแจ้งเตือนลง edit_log เพื่อไม่ให้ส่งซ้ำ
        const newLogEntry = {
          tag: `notified_${notificationTier}`,
          timestamp: new Date().toISOString(),
          note: `Auto notified ${notificationTier} expiration alert`,
        };
        const updatedEditLog = [...editLog, newLogEntry];

        const { error: updateErr } = await supabase
          .from("contracts")
          .update({ edit_log: updatedEditLog, updated_at: new Date().toISOString() })
          .eq("id", contract.id);
        if (updateErr) {
          console.error(`[contractNotifier] Failed to update edit_log for contract ${contract.id}:`, updateErr.message);
        }
      }
    }
  } catch (err) {
    console.error("[contractNotifier] Error running contract check:", err.message);
  }
}

/**
 * ฟังก์ชันตรวจสอบและลบห้อง Discord สำหรับสัญญาโฆษณาที่ครบกำหนดเวลาแล้ว
 */
async function cleanupExpiredAdChannels(client) {
  const supabase = getSupabase();
  if (!supabase) {
    return;
  }

  try {
    const nowIso = new Date().toISOString();
    const { data: expiredAds, error } = await supabase
      .from("contracts")
      .select("*")
      .eq("type", "ad")
      .not("channel_id", "is", null)
      .is("channel_deleted_at", null)
      .lte("end_at", nowIso);

    if (error) throw error;
    if (!expiredAds || expiredAds.length === 0) return;

    console.log(`[adCleanup] 🧹 พบสัญญาโฆษณาหมดอายุที่ต้องลบห้อง ${expiredAds.length} รายการ`);

    for (const contract of expiredAds) {
      const channelId = String(contract.channel_id ?? "").trim();
      if (!channelId) continue;

      let deleteSuccess = false;
      let actionLogText = "";

      try {
        const channel = await client.channels.fetch(channelId).catch(() => null);
        if (channel) {
          await channel.delete("สัญญาโฆษณาครบกำหนดเวลาแล้ว ลบห้องอัตโนมัติ");
          deleteSuccess = true;
          actionLogText = `ลบห้อง Discord (${channelId}) สำเร็จเนื่องจากหมดอายุสัญญา`;
          console.log(`[adCleanup] ✅ ลบห้อง Discord ID ${channelId} (สัญญา ID: ${contract.id}) เรียบร้อยแล้ว`);
        } else {
          // Channel not found / already deleted manually in Discord
          deleteSuccess = true;
          actionLogText = `ไม่พบห้อง Discord (${channelId}) ในระบบแล้ว ปรับสถานะเป็นลบเรียบร้อย`;
          console.log(`[adCleanup] ℹ️ ไม่พบห้อง Discord ID ${channelId} ถือว่าถูกลบไปแล้ว`);
        }
      } catch (err) {
        if (err.code === 10003 || err.status === 404) {
          // Unknown channel / 404
          deleteSuccess = true;
          actionLogText = `ห้อง Discord (${channelId}) ถูกลบไปก่อนหน้าแล้ว`;
        } else {
          console.error(`[adCleanup] ❌ เกิดข้อผิดพลาดในการลบห้อง Discord ID ${channelId}:`, err.message);
        }
      }

      if (deleteSuccess) {
        const editLog = Array.isArray(contract.edit_log) ? contract.edit_log : [];
        const updatedLog = [
          ...editLog,
          {
            editor: "ระบบอัตโนมัติ (BearCafe Bot)",
            avatar: null,
            timestamp: new Date().toISOString(),
            action: actionLogText,
          },
        ];

        const { error: cleanupUpdateErr } = await supabase
          .from("contracts")
          .update({
            channel_deleted_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            edit_log: updatedLog,
          })
          .eq("id", contract.id);
        if (cleanupUpdateErr) {
          console.error(`[adCleanup] Failed to update contract ${contract.id}:`, cleanupUpdateErr.message);
        }
      }
    }
  } catch (err) {
    console.error("[adCleanup] Error during expired ad channels cleanup:", err.message);
  }
}

/**
 * เริ่มต้นระบบ Auto Contract Notifier & Ad Channel Cleanup
 */
function setupContractNotifier(client) {
  client.once("clientReady", () => {
    console.log("[contractNotifier] ✅ ระบบแจ้งเตือนสัญญาเช่าและลบห้องโฆษณาอัตโนมัติพร้อมทำงานแล้ว");
    // สแกนทันทีเมื่อบอทออนไลน์
    checkAndNotifyContracts(client).catch(console.error);
    cleanupExpiredAdChannels(client).catch(console.error);

    // ตรวจสอบสัญญาบ้านเช่าทุก 1 ชั่วโมง
    setInterval(() => {
      checkAndNotifyContracts(client).catch(console.error);
    }, CHECK_INTERVAL_MS);

    // ตรวจสอบและลบห้องโฆษณาที่หมดอายุทุก 5 นาที
    setInterval(() => {
      cleanupExpiredAdChannels(client).catch(console.error);
    }, 5 * 60 * 1000);
  });
}

module.exports = { setupContractNotifier, checkAndNotifyContracts, cleanupExpiredAdChannels };

