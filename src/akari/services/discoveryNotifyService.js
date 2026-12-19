// ===================================================
// src/akari/services/discoveryNotifyService.js
// เชื่อมระบบ Bear Café Web Discovery <-> Kuma Bot:
// 1. Realtime Listener       -> ส่ง DM หาผู้โปรโมทเมื่ออนุมัติ + ส่งแจ้งเตือนรีวิวเข้าห้องที่ตั้งไว้
// 2. Real Join Detection     -> จับคู่การกดปุ่มเข้าร่วมจากเว็บ (ผู้ที่ล็อกอิน) กับ event guildMemberAdd
//                               เพื่อแจ้งเตือนเฉพาะเมื่อเข้าเซิร์ฟเวอร์จริง (TTL 15 นาที)
//                               + รองรับตัวเลือกเสริม notify_join_guest_clicks สำหรับ Guest
// (การตั้งค่าห้องแจ้งเตือนย้ายไปทำบนเว็บไซต์ Bear Café แล้ว)
// ===================================================

const { MessageFlags } = require("discord.js");
const { isExcludedGuild } = require("../filters/guildIgnoreFilter");

const WEB_BASE_URL = (process.env.BEARCAFE_WEB_URL || "https://bearcafe4commu.vercel.app").replace(/\/$/, "");
const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const PENDING_JOIN_TTL_MS = 15 * 60 * 1000; // 15 นาที

// In-memory dedup to avoid double delivery across Realtime + startup sweep
const processedEventIds = new Set();

// Pending logged-in web join clicks awaiting real guildMemberAdd confirmation
// key: `${guildId}:${discordUserId}`
const pendingWebJoins = new Map();

function rememberEventId(id) {
  processedEventIds.add(id);
  if (processedEventIds.size > 500) {
    const first = processedEventIds.values().next().value;
    processedEventIds.delete(first);
  }
}

function pruneExpiredPendingJoins() {
  const now = Date.now();
  for (const [key, entry] of pendingWebJoins.entries()) {
    if (now - entry.clickedAt > PENDING_JOIN_TTL_MS) {
      pendingWebJoins.delete(key);
    }
  }
}

/**
 * ส่ง DM หาเจ้าของเซิร์ฟเวอร์เมื่ออนุมัติการโปรโมท
 */
async function processApprovalDm(client, event) {
  const ownerDiscordId = event.target_discord_id;
  if (!ownerDiscordId) return;

  const payload = event.payload || {};
  const serverName = payload.server_name || "เซิร์ฟเวอร์ของคุณ";
  const slugOrId = payload.custom_slug || event.server_id || "";
  const reviewUrl = slugOrId
    ? `${WEB_BASE_URL}/?review=${encodeURIComponent(slugOrId)}`
    : WEB_BASE_URL;

  try {
    const user = await client.users.fetch(ownerDiscordId);
    if (!user) return;

    const timestamp = Math.floor(Date.now() / 1000);
    const approvalPayloadV2 = {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          accent_color: 2278750,
          components: [
            {
              type: 10,
              content:
                "## <:50121checkmark:1358584609087946867>︰__`𝖠𝗉𝗉𝗋𝗈𝗏𝖾𝖽 ₊ การโปรโมทเซิร์ฟเวอร์ได้รับการอนุมัติแล้ว! 𓂃 `__",
            },
            {
              type: 14,
              spacing: 2,
            },
            {
              type: 10,
              content:
                `- เซิร์ฟเวอร์︰**__${serverName}__**\n` +
                `- สถานะ︰ผ่านการอนุมัติและแสดงบนหน้า **Bear Café Discovery** เรียบร้อยแล้วครับ\n` +
                `- เวลาที่อนุมัติ︰<t:${timestamp}:F> (<t:${timestamp}:R>)\n\n` +
                `- **\` 💡 เคล็ดลับสำหรับเจ้าของเซิร์ฟเวอร์ \` *!***\n` +
                `  - กดปุ่ม **ของฉัน** บนหน้าเว็บเพื่อดูและจัดการเซิร์ฟเวอร์ของเธอ\n` +
                `  - มากด **ดันเซิร์ฟเวอร์** ทุก ๆ **7 วัน** เพื่อรักษาอันดับและสิทธิ์ขึ้น Carousel\n` +
                `  - กดเมนู **จัดการ → ตั้งค่าแจ้งเตือนบอทคุมะ** บนการ์ดเซิร์ฟเวอร์ในเว็บไซต์เพื่อตั้งห้องรับแจ้งเตือนสมาชิกเข้าเซิร์ฟและรีวิวอัตโนมัติ`,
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
                  label: "︲ดูหน้ารีวิว & แชร์",
                  emoji: {
                    id: "1569807842242728026",
                    name: "391906fire",
                    animated: true,
                  },
                  url: reviewUrl,
                },
                {
                  type: 2,
                  style: 5,
                  label: "︲เช็กโปรโมตของคุณ",
                  emoji: {
                    id: "1578424936374992998",
                    name: "bearface",
                    animated: true,
                  },
                  url: `${WEB_BASE_URL}/`,
                },
              ],
            },
          ],
        },
      ],
    };

    await user.send(approvalPayloadV2);
    console.log(`📩 [DiscoveryNotify] ส่ง DM แจ้งอนุมัติ "${serverName}" ไปยัง ${ownerDiscordId} สำเร็จ`);
  } catch (err) {
    console.warn(`⚠️ [DiscoveryNotify] ส่ง DM ไปยัง ${ownerDiscordId} ไม่สำเร็จ (อาจปิด DM):`, err.message);
  }
}

/**
 * ส่งแจ้งเตือนเข้าห้องเมื่อยืนยันว่าสมาชิกเข้าเซิร์ฟเวอร์จริงจากเว็บไซต์ (Components V2)
 */
async function sendVerifiedJoinNotification(client, supabase, entry, member) {
  if (!entry?.channelId) return;

  const channel =
    client.channels.cache.get(entry.channelId) ||
    (await client.channels.fetch(entry.channelId).catch(() => null));
  if (!channel || typeof channel.send !== "function") return;

  // ดึงยอดเข้าสะสมล่าสุดจาก discord_servers
  let totalClicks = Number(entry.clickCount) || 1;
  if (supabase && entry.serverId) {
    try {
      const { data: srvRow } = await supabase
        .from("discord_servers")
        .select("click_count")
        .eq("id", entry.serverId)
        .maybeSingle();
      if (srvRow && typeof srvRow.click_count === "number") {
        totalClicks = srvRow.click_count;
      }
    } catch {
      // fallback to entry.clickCount
    }
  }

  const avatarUrl =
    typeof member.displayAvatarURL === "function"
      ? member.displayAvatarURL({ extension: "png", size: 256 })
      : member.user?.displayAvatarURL?.({ extension: "png", size: 256 }) ||
        "https://cdn.discordapp.com/embed/avatars/0.png";
  const timestamp = Math.floor(Date.now() / 1000);

  const payloadV2 = {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        accent_color: 2278750,
        components: [
          {
            type: 10,
            content:
              "## <a:420497bell:1579507331820159036>︰__`𝖭𝖾𝗐 𝖬𝖾𝗆𝖻𝖾𝗋 ₊ มีสมาชิกเข้าเซิร์ฟเวอร์จริงผ่านเว็บไซต์ 𓂃 `__",
          },
          {
            type: 14,
            spacing: 2,
          },
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `- สมาชิก︰<@${member.id}> — \`${member.id}\`\n` +
                  `- เซิร์ฟเวอร์︰**__${entry.serverName}__**\n` +
                  `- แหล่งที่มา︰\`${String(entry.source || "discovery")}\`\n` +
                  `- ยอดเข้าสะสม︰**__${totalClicks.toLocaleString()} ครั้ง__**\n` +
                  `- เวลาที่เข้าร่วม︰<t:${timestamp}:F> (<t:${timestamp}:R>)`,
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
                label: "︲เช็กโปรโมตของคุณ",
                emoji: {
                  id: "1569807842242728026",
                  name: "391906fire",
                  animated: true,
                },
                url: "https://bearcafe4commu.vercel.app/",
              },
            ],
          },
        ],
      },
    ],
  };

  await channel.send(payloadV2);
  console.log(
    `📣 [DiscoveryNotify] ยืนยันการเข้าเซิร์ฟจริงของ ${member.id} ใน "${entry.serverName}" -> ห้อง ${entry.channelId}`
  );
}

/**
 * จัดการเหตุการณ์ Join Click และ Review จากเว็บไซต์
 */
async function processChannelEvent(client, supabase, event) {
  const { data: server, error } = await supabase
    .from("discord_servers")
    .select(
      "id, name, discord_id, status, custom_slug, click_count, notify_join_channel_id, notify_review_channel_id, notify_join_guest_clicks"
    )
    .eq("id", event.server_id)
    .maybeSingle();

  if (error || !server || server.status !== "approved") return;
  if (isExcludedGuild(server.discord_id)) return;

  const isJoin = event.event_type === "server_join_click";
  const channelId = isJoin ? server.notify_join_channel_id : server.notify_review_channel_id;
  if (!channelId) return;

  const payload = event.payload || {};

  if (isJoin) {
    // กรณี 1: ผู้ใช้ล็อกอิน Discord บนเว็บ -> เก็บคิวรอจับคู่กับ guildMemberAdd ภายใน 15 นาที
    if (event.actor_discord_id && server.discord_id) {
      pruneExpiredPendingJoins();
      const key = `${server.discord_id}:${event.actor_discord_id}`;
      pendingWebJoins.set(key, {
        serverId: server.id,
        serverName: server.name,
        channelId,
        clickCount: Number(server.click_count) || 1,
        source: String(payload.source || "discovery"),
        clickedAt: Date.now(),
      });
      console.log(
        `🕒 [DiscoveryNotify] บันทึกคิวรอยืนยันเข้าเซิร์ฟจริง (${key}) สำหรับ "${server.name}" (TTL 15 นาที)`
      );
      return;
    }

    // กรณี 2: ผู้เยี่ยมชมที่ไม่ได้ล็อกอิน (Guest) -> แจ้งเตือนเฉพาะเมื่อเจ้าของเปิดสวิตช์ notify_join_guest_clicks
    if (!server.notify_join_guest_clicks) {
      return;
    }

    const channel =
      client.channels.cache.get(channelId) ||
      (await client.channels.fetch(channelId).catch(() => null));
    if (!channel || typeof channel.send !== "function") return;

    const timestamp = Math.floor(Date.now() / 1000);
    const guestClickPayloadV2 = {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          accent_color: 3899382,
          components: [
            {
              type: 10,
              content:
                "## <a:420497bell:1579507331820159036>︰__`𝖦𝗎𝖾𝗌𝗍 𝖢𝗅𝗂𝖼𝗄 ₊ มีผู้เยี่ยมชมกดปุ่มเข้าเซิร์ฟเวอร์ผ่านเว็บไซต์ 𓂃 `__",
            },
            {
              type: 14,
              spacing: 2,
            },
            {
              type: 10,
              content:
                `- ผู้เยี่ยมชม︰**__${String(payload.actor_username || "ผู้เยี่ยมชมเว็บไซต์")}__** *(ไม่ได้ล็อกอิน)*\n` +
                `- เซิร์ฟเวอร์︰**__${server.name}__**\n` +
                `- แหล่งที่มา︰\`${String(payload.source || "discovery")}\`\n` +
                `- เวลาที่คลิก︰<t:${timestamp}:F> (<t:${timestamp}:R>)`,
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
                  label: "︲เช็กโปรโมตของคุณ",
                  emoji: {
                    id: "1569807842242728026",
                    name: "391906fire",
                    animated: true,
                  },
                  url: `${WEB_BASE_URL}/`,
                },
              ],
            },
          ],
        },
      ],
    };

    await channel.send(guestClickPayloadV2);
    console.log(`📣 [DiscoveryNotify] ส่งแจ้งเตือน Guest Click ของ "${server.name}" เข้าห้อง ${channelId}`);
    return;
  }

  // server_review (Components V2)
  const channel =
    client.channels.cache.get(channelId) ||
    (await client.channels.fetch(channelId).catch(() => null));
  if (!channel || typeof channel.send !== "function") return;

  const actorLine = event.actor_discord_id
    ? `<@${event.actor_discord_id}> — \`${event.actor_discord_id}\``
    : String(payload.actor_username || "ผู้เยี่ยมชมเว็บไซต์");

  let actorAvatarUrl =
    payload.actor_avatar_url || "https://cdn.discordapp.com/embed/avatars/0.png";
  if (event.actor_discord_id) {
    try {
      const actorUser =
        client.users.cache.get(event.actor_discord_id) ||
        (await client.users.fetch(event.actor_discord_id).catch(() => null));
      if (actorUser && typeof actorUser.displayAvatarURL === "function") {
        actorAvatarUrl = actorUser.displayAvatarURL({ extension: "png", size: 256 });
      }
    } catch {
      // fallback to default avatar
    }
  }

  const rating = Math.min(5, Math.max(1, Number(payload.rating) || 5));
  const stars = "⭐".repeat(rating);
  const commentText = payload.comment
    ? String(payload.comment).slice(0, 400)
    : "ไม่ได้ระบุข้อความเพิ่มเติม";
  const reviewUrl = `${WEB_BASE_URL}/?review=${encodeURIComponent(server.custom_slug || server.id)}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const headerText = payload.is_edit
    ? "## <a:19097stary:1578903645888708818>︰__`𝖤𝖽𝗂𝗍 𝖱𝖾𝗏𝗂𝖾𝗐 ₊ มีการแก้ไขรีวิวเซิร์ฟเวอร์บนเว็บไซต์ 𓂃 `__"
    : "## <a:19097stary:1578903645888708818>︰__`𝖭𝖾𝗐 𝖱𝖾𝗏𝗂𝖾𝗐 ₊ มีรีวิวใหม่สำหรับเซิร์ฟเวอร์บนเว็บไซต์ 𓂃 `__";

  const reviewPayloadV2 = {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        accent_color: 16098851,
        components: [
          {
            type: 10,
            content: headerText,
          },
          {
            type: 14,
            spacing: 2,
          },
          {
            type: 9,
            components: [
              {
                type: 10,
                content:
                  `- ผู้รีวิว︰${actorLine}\n` +
                  `- เซิร์ฟเวอร์︰**__${server.name}__**\n` +
                  `- คะแนนที่ได้รับ︰${stars} **__(${rating}/5)__**\n` +
                  `- ข้อความรีวิว︰${commentText}\n` +
                  `- เวลาที่รีวิว︰<t:${timestamp}:F> (<t:${timestamp}:R>)`,
              },
            ],
            accessory: {
              type: 11,
              media: {
                url: actorAvatarUrl,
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
                label: "︲ดูรีวิวทั้งหมด",
                emoji: {
                  id: "1569807842242728026",
                  name: "391906fire",
                  animated: true,
                },
                url: reviewUrl,
              },
            ],
          },
        ],
      },
    ],
  };

  await channel.send(reviewPayloadV2);
  console.log(`📣 [DiscoveryNotify] ส่งแจ้งเตือน Review ของ "${server.name}" เข้าห้อง ${channelId}`);
}

async function handleDiscoveryEvent(client, supabase, event) {
  if (!event || !event.id || processedEventIds.has(event.id)) return;
  if (event.processed_at) return;

  rememberEventId(event.id);

  try {
    // Mark processed immediately so concurrent sweeps don't duplicate
    const { error: markErr } = await supabase
      .from("kuma_discovery_events")
      .update({ processed_at: new Date().toISOString() })
      .eq("id", event.id)
      .is("processed_at", null);

    if (markErr) {
      console.warn(`⚠️ [DiscoveryNotify] Mark processed error for event ${event.id}:`, markErr.message);
    }

    if (event.event_type === "server_approved") {
      await processApprovalDm(client, event);
    } else if (
      event.event_type === "server_join_click" ||
      event.event_type === "server_review"
    ) {
      await processChannelEvent(client, supabase, event);
    }
  } catch (err) {
    console.error(`❌ [DiscoveryNotify] Failed to handle event ${event.id} (${event.event_type}):`, err.message);
  }
}

/**
 * เริ่มระบบฟังเหตุการณ์จาก Bear Café Web (Realtime + Startup Sweep + guildMemberAdd Join Verifier)
 */
function setupDiscoveryNotifyListener(client, supabase) {
  if (!supabase) {
    console.warn("⚠️ [DiscoveryNotify] ข้ามการเชื่อมต่อ Realtime (ไม่พบ Supabase Client)");
    return;
  }

  // 0. ตรวจจับสมาชิกเข้าเซิร์ฟเวอร์จริงเพื่อจับคู่กับ pendingWebJoins
  const onGuildMemberAdd = async (member) => {
    try {
      if (!member?.guild?.id || !member?.id) return;
      const key = `${member.guild.id}:${member.id}`;
      const entry = pendingWebJoins.get(key);
      if (!entry) return;

      pendingWebJoins.delete(key);
      if (Date.now() - entry.clickedAt > PENDING_JOIN_TTL_MS) return;

      await sendVerifiedJoinNotification(client, supabase, entry, member);
    } catch (err) {
      console.error("❌ [DiscoveryNotify] guildMemberAdd verify error:", err?.message || err);
    }
  };

  client.on("guildMemberAdd", onGuildMemberAdd);

  // 1. Reusable sweep for recent unprocessed events (last 15 minutes)
  let hadRealtimeDisconnect = false;
  const sweepPendingEvents = async (reason = "startup") => {
    try {
      const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from("kuma_discovery_events")
        .select("*")
        .is("processed_at", null)
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .limit(30);

      if (!error && Array.isArray(data) && data.length > 0) {
        console.log(`🔄 [DiscoveryNotify] (${reason}) พบ ${data.length} เหตุการณ์ค้างส่ง กำลังดำเนินการ...`);
        for (const evt of data) {
          await handleDiscoveryEvent(client, supabase, evt);
        }
      }
    } catch (err) {
      console.warn(`⚠️ [DiscoveryNotify] ${reason} sweep skipped:`, err.message);
    }
  };

  sweepPendingEvents("startup");

  // 2. Realtime subscription on kuma_discovery_events
  const channel = supabase
    .channel("kuma-discovery-events-channel")
    .on(
      "postgres_changes",
      {
        event: "INSERT",
        schema: "public",
        table: "kuma_discovery_events",
      },
      (payload) => {
        if (payload?.new) {
          handleDiscoveryEvent(client, supabase, payload.new).catch((err) =>
            console.error("❌ [DiscoveryNotify] Realtime handler error:", err?.message || err)
          );
        }
      }
    )
    .subscribe((status, err) => {
      if (status === "SUBSCRIBED") {
        console.log("📡 [DiscoveryNotify] เชื่อมต่อ Realtime (kuma_discovery_events) + Real Join Verifier สำเร็จแล้ว");
        if (hadRealtimeDisconnect) {
          hadRealtimeDisconnect = false;
          sweepPendingEvents("reconnect");
        }
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        hadRealtimeDisconnect = true;
        console.warn(`⚠️ [DiscoveryNotify] Realtime status=${status}`, err?.message || "");
      }
    });

  return () => {
    try {
      client.off("guildMemberAdd", onGuildMemberAdd);
      supabase.removeChannel(channel);
    } catch {}
  };
}

module.exports = {
  setupDiscoveryNotifyListener,
};
