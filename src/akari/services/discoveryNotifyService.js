// ===================================================
// src/akari/services/discoveryNotifyService.js
// เชื่อมระบบ Bear Café Web Discovery <-> Kuma Bot:
// 1. /notify join :channel   -> แจ้งเตือนเมื่อมีคนกดเข้าร่วมเซิร์ฟเวอร์ผ่านเว็บ
// 2. /notify review :channel -> แจ้งเตือนเมื่อมีคนเขียนรีวิวผ่านเว็บ
//    (ทั้งสองคำสั่งตรวจสอบว่ามีการโปรโมทและอนุมัติบนเว็บจริง)
// 3. Realtime Listener       -> ส่ง DM หาผู้โปรโมทเมื่ออนุมัติ + ส่งแจ้งเตือนเข้าห้องที่ตั้งไว้
// ===================================================

const {
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} = require("discord.js");
const { isExcludedGuild } = require("../filters/guildIgnoreFilter");

const WEB_BASE_URL = (process.env.BEARCAFE_WEB_URL || "https://bearcafe.net").replace(/\/$/, "");

const NOTIFY_SLASH_COMMAND = {
  name: "แจ้งเตือน",
  description: "ตั้งค่าห้องแจ้งเตือนกิจกรรมจากเว็บไซต์ Bear Café",
  default_member_permissions: PermissionFlagsBits.ManageChannels.toString(),
  options: [
    {
      name: "กดเข้าเซิร์ฟ",
      description: "แจ้งเตือนลงห้องเมื่อมีคนกดเข้าร่วมเซิร์ฟเวอร์ผ่านเว็บ Bear Café",
      type: 1, // SUB_COMMAND
      options: [
        {
          name: "ห้อง",
          description: "เลือกห้องข้อความที่จะให้บอทส่งแจ้งเตือน",
          type: 7, // CHANNEL
          channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
          required: true,
        },
      ],
    },
    {
      name: "รีวิว",
      description: "แจ้งเตือนลงห้องเมื่อมีคนเขียนรีวิวเซิร์ฟเวอร์บนเว็บ Bear Café",
      type: 1, // SUB_COMMAND
      options: [
        {
          name: "ห้อง",
          description: "เลือกห้องข้อความที่จะให้บอทส่งแจ้งเตือน",
          type: 7, // CHANNEL
          channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement],
          required: true,
        },
      ],
    },
  ],
};

// In-memory dedup to avoid double delivery across Realtime + startup sweep
const processedEventIds = new Set();

function rememberEventId(id) {
  processedEventIds.add(id);
  if (processedEventIds.size > 500) {
    const first = processedEventIds.values().next().value;
    processedEventIds.delete(first);
  }
}

/**
 * จัดการคำสั่ง /notify join :channel และ /notify review :channel
 */
async function handleNotifyCommand(interaction, supabase) {
  if (!interaction.guildId || !interaction.guild) {
    return interaction.reply({
      content: "❌ คำสั่งนี้ใช้ได้เฉพาะภายในเซิร์ฟเวอร์เท่านั้นครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  if (!supabase) {
    return interaction.reply({
      content: "❌ ระบบฐานข้อมูลยังไม่พร้อมใช้งาน กรุณาลองใหม่ภายหลังครับ",
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const rawSub = interaction.options.getSubcommand(false);
    const sub =
      rawSub === "กดเข้าเซิร์ฟ" || rawSub === "join"
        ? "join"
        : rawSub === "รีวิว" || rawSub === "review"
        ? "review"
        : null;
    const channel =
      interaction.options.getChannel("ห้อง") ||
      interaction.options.getChannel("channel", true);

    if (!sub) {
      return interaction.editReply("❌ กรุณาเลือกคำสั่งย่อย `/แจ้งเตือน กดเข้าเซิร์ฟ` หรือ `/แจ้งเตือน รีวิว` ครับ");
    }

    // 1. ตรวจสอบว่าเซิร์ฟเวอร์นี้มีการโปรโมทและอนุมัติบนเว็บจริง
    const { data: promotedServer, error: serverErr } = await supabase
      .from("discord_servers")
      .select("id, name, status, discord_id")
      .eq("discord_id", interaction.guildId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (serverErr) {
      console.error("❌ [DiscoveryNotify] Query discord_servers error:", serverErr.message);
      return interaction.editReply("❌ เกิดข้อผิดพลาดในการตรวจสอบข้อมูลการโปรโมทบนเว็บไซต์");
    }

    if (!promotedServer) {
      return interaction.editReply(
        "❌ **ไม่พบข้อมูลการโปรโมทเซิร์ฟเวอร์นี้บนเว็บไซต์ Bear Café**\nกรุณาเพิ่ม/โปรโมทเซิร์ฟเวอร์ของคุณบนเว็บไซต์และรอทีมงานอนุมัติก่อนใช้งานคำสั่งนี้ครับ"
      );
    }

    if (promotedServer.status === "pending") {
      return interaction.editReply(
        `⏳ เซิร์ฟเวอร์ **${promotedServer.name}** ยังอยู่ระหว่าง **รอการอนุมัติ** บนเว็บไซต์ Bear Café\nกรุณารอให้ทีมงานอนุมัติก่อนจึงจะตั้งค่าแจ้งเตือนได้ครับ`
      );
    }

    if (promotedServer.status !== "approved") {
      return interaction.editReply(
        `❌ เซิร์ฟเวอร์ **${promotedServer.name}** ยังไม่ได้รับการอนุมัติบนเว็บไซต์ Bear Café (สถานะ: \`${promotedServer.status || "unknown"}\`)`
      );
    }

    // 2. ตรวจสอบสิทธิ์ของบอทในห้องเป้าหมาย
    const me = interaction.guild.members.me || (await interaction.guild.members.fetchMe().catch(() => null));
    if (me && typeof channel.permissionsFor === "function") {
      const perms = channel.permissionsFor(me);
      const missing = [];
      if (!perms?.has(PermissionFlagsBits.ViewChannel)) missing.push("ViewChannel");
      if (!perms?.has(PermissionFlagsBits.SendMessages)) missing.push("SendMessages");
      if (!perms?.has(PermissionFlagsBits.EmbedLinks)) missing.push("EmbedLinks");
      if (missing.length > 0) {
        return interaction.editReply(
          `⚠️ บอทคุมะขาดสิทธิ์ในห้อง <#${channel.id}>: \`${missing.join(", ")}\`\nกรุณาให้สิทธิ์บอทในห้องดังกล่าวแล้วลองใหม่อีกครั้งครับ`
        );
      }
    }

    // 3. บันทึกห้องแจ้งเตือนลงฐานข้อมูล
    const updatePayload =
      sub === "join"
        ? { notify_join_channel_id: channel.id }
        : { notify_review_channel_id: channel.id };

    const { error: updateErr } = await supabase
      .from("discord_servers")
      .update(updatePayload)
      .eq("id", promotedServer.id);

    if (updateErr) {
      console.error("❌ [DiscoveryNotify] Update notify channel error:", updateErr.message);
      return interaction.editReply(`❌ บันทึกการตั้งค่าไม่สำเร็จ: ${updateErr.message}`);
    }

    const label =
      sub === "join"
        ? "แจ้งเตือนสมาชิกที่กดเข้าร่วมเซิร์ฟเวอร์ผ่านเว็บไซต์"
        : "แจ้งเตือนสมาชิกที่เขียนรีวิวเซิร์ฟเวอร์ผ่านเว็บไซต์";

    const confirmEmbed = new EmbedBuilder()
      .setColor(0xc88a4b)
      .setTitle("✅ ตั้งค่าแจ้งเตือนเว็บไซต์สำเร็จ")
      .setDescription(
        `เซิร์ฟเวอร์ **${promotedServer.name}** ได้ตั้งค่า **${label}** เรียบร้อยแล้ว`
      )
      .addFields(
        { name: "ประเภท", value: sub === "join" ? "🚪 Join Click" : "⭐ Review", inline: true },
        { name: "ห้องแจ้งเตือน", value: `<#${channel.id}>`, inline: true }
      )
      .setFooter({ text: "Bear Café Discovery • Kuma Bot" })
      .setTimestamp();

    return interaction.editReply({ embeds: [confirmEmbed] });
  } catch (err) {
    console.error("❌ [DiscoveryNotify] handleNotifyCommand error:", err);
    return interaction.editReply("❌ เกิดข้อผิดพลาดที่ไม่คาดคิดในการตั้งค่าแจ้งเตือน");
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

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle("🎉 การโปรโมทเซิร์ฟเวอร์ได้รับการอนุมัติแล้ว!")
      .setDescription(
        `เซิร์ฟเวอร์ **${serverName}** ของคุณผ่านการอนุมัติและแสดงบนหน้า **Bear Café Discovery** เรียบร้อยแล้วครับ!`
      )
      .addFields(
        {
          name: "🔗 ลิงก์หน้ารีวิว & แชร์",
          value: reviewUrl,
        },
        {
          name: "💡 เคล็ดลับสำหรับเจ้าของเซิร์ฟเวอร์",
          value: [
            "• กดปุ่ม **ของฉัน** บนหน้าเว็บเพื่อดูและจัดการเซิร์ฟเวอร์ของคุณ",
            "• มากด **ดันเซิร์ฟเวอร์** ทุกๆ **7 วัน** เพื่อรักษาอันดับและสิทธิ์ขึ้น Carousel",
            "• ใช้คำสั่ง `/แจ้งเตือน กดเข้าเซิร์ฟ` และ `/แจ้งเตือน รีวิว` ในเซิร์ฟเวอร์ของคุณเพื่อรับแจ้งเตือนอัตโนมัติ",
          ].join("\n"),
        }
      )
      .setFooter({ text: "Bear Café Discovery • Kuma Bot" })
      .setTimestamp();

    await user.send({ embeds: [embed] });
    console.log(`📩 [DiscoveryNotify] ส่ง DM แจ้งอนุมัติ "${serverName}" ไปยัง ${ownerDiscordId} สำเร็จ`);
  } catch (err) {
    console.warn(`⚠️ [DiscoveryNotify] ส่ง DM ไปยัง ${ownerDiscordId} ไม่สำเร็จ (อาจปิด DM):`, err.message);
  }
}

/**
 * ส่งแจ้งเตือนเข้าห้องเมื่อมีคนกด Join หรือเขียนรีวิวผ่านเว็บไซต์
 */
async function processChannelEvent(client, supabase, event) {
  const { data: server, error } = await supabase
    .from("discord_servers")
    .select("id, name, discord_id, status, custom_slug, notify_join_channel_id, notify_review_channel_id")
    .eq("id", event.server_id)
    .maybeSingle();

  if (error || !server || server.status !== "approved") return;
  if (isExcludedGuild(server.discord_id)) return;

  const isJoin = event.event_type === "server_join_click";
  const channelId = isJoin ? server.notify_join_channel_id : server.notify_review_channel_id;
  if (!channelId) return;

  const channel =
    client.channels.cache.get(channelId) ||
    (await client.channels.fetch(channelId).catch(() => null));
  if (!channel || typeof channel.send !== "function") return;

  const payload = event.payload || {};
  const actorMention = event.actor_discord_id
    ? `<@${event.actor_discord_id}>`
    : payload.actor_username || "ผู้เยี่ยมชมเว็บไซต์";

  if (isJoin) {
    const embed = new EmbedBuilder()
      .setColor(0x3b82f6)
      .setTitle("🚪 มีสมาชิกกดเข้าร่วมเซิร์ฟเวอร์ผ่านเว็บไซต์")
      .setDescription(`มีผู้ใช้งานกดปุ่มเข้าร่วม **${server.name}** จากหน้า Bear Café Discovery`)
      .addFields(
        { name: "สมาชิก", value: actorMention, inline: true },
        { name: "แหล่งที่มา", value: String(payload.source || "discovery"), inline: true }
      )
      .setFooter({ text: "Bear Café Discovery • /แจ้งเตือน กดเข้าเซิร์ฟ" })
      .setTimestamp();

    await channel.send({ embeds: [embed] });
    console.log(`📣 [DiscoveryNotify] ส่งแจ้งเตือน Join ของ "${server.name}" เข้าห้อง ${channelId}`);
    return;
  }

  // server_review
  const rating = Math.min(5, Math.max(1, Number(payload.rating) || 5));
  const stars = "⭐".repeat(rating);
  const reviewUrl = `${WEB_BASE_URL}/?review=${encodeURIComponent(server.custom_slug || server.id)}`;

  const embed = new EmbedBuilder()
    .setColor(0xf59e0b)
    .setTitle(payload.is_edit ? "✏️ มีการแก้ไขรีวิวเซิร์ฟเวอร์บนเว็บไซต์" : "⭐ มีรีวิวใหม่สำหรับเซิร์ฟเวอร์บนเว็บไซต์!")
    .setDescription(
      payload.comment
        ? `> ${String(payload.comment).slice(0, 400)}`
        : "ผู้รีวิวให้คะแนนดาวโดยไม่ได้ระบุข้อความเพิ่มเติม"
    )
    .addFields(
      { name: "ผู้รีวิว", value: actorMention, inline: true },
      { name: "คะแนน", value: `${stars} (${rating}/5)`, inline: true },
      { name: "ดูรีวิวทั้งหมด", value: reviewUrl }
    )
    .setFooter({ text: "Bear Café Discovery • /แจ้งเตือน รีวิว" })
    .setTimestamp();

  await channel.send({ embeds: [embed] });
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
 * เริ่มระบบฟังเหตุการณ์จาก Bear Café Web (Realtime + Startup Sweep)
 */
function setupDiscoveryNotifyListener(client, supabase) {
  if (!supabase) {
    console.warn("⚠️ [DiscoveryNotify] ข้ามการเชื่อมต่อ Realtime (ไม่พบ Supabase Client)");
    return;
  }

  // 1. Startup sweep for recent unprocessed events (last 15 minutes)
  (async () => {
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
        console.log(`🔄 [DiscoveryNotify] พบ ${data.length} เหตุการณ์ค้างส่ง กำลังดำเนินการ...`);
        for (const evt of data) {
          await handleDiscoveryEvent(client, supabase, evt);
        }
      }
    } catch (err) {
      console.warn("⚠️ [DiscoveryNotify] Startup sweep skipped:", err.message);
    }
  })();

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
        console.log("📡 [DiscoveryNotify] เชื่อมต่อ Realtime (kuma_discovery_events) สำเร็จแล้ว");
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        console.warn(`⚠️ [DiscoveryNotify] Realtime status=${status}`, err?.message || "");
      }
    });

  return () => {
    try {
      supabase.removeChannel(channel);
    } catch {}
  };
}

module.exports = {
  NOTIFY_SLASH_COMMAND,
  handleNotifyCommand,
  setupDiscoveryNotifyListener,
};
