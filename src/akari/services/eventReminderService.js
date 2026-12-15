// =============================================================================
// src/akari/services/eventReminderService.js
// ระบบแจ้งเตือนกิจกรรมจากปฏิทินเซิร์ฟเวอร์ (Server Events Calendar) ก่อนเริ่ม 30 นาที
// - สงวนสิทธิ์แจ้งเตือนอัตโนมัติ (Discord Channel + DM) สำหรับเซิร์ฟเวอร์ Premium (Paid & Earned)
// - Polling เบาๆ ทุก 2 นาที เฉพาะแถวที่ใกล้เริ่มและยังไม่ได้ส่งแจ้งเตือน (Zero-Waste Egress)
// =============================================================================

const { MessageFlags } = require("discord.js");
const { getServerEntitlement } = require("./entitlementService");

const POLL_INTERVAL_MS = 2 * 60 * 1000; // ทุก 2 นาที
const REMINDER_LEAD_MINUTES = 30;
const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const WEB_BASE_URL = (process.env.BEARCAFE_WEB_URL || "https://bearcafe4commu.vercel.app").replace(/\/$/, "");

const CATEGORY_LABELS = {
  minigame: "🎮 มินิเกมคุมะ",
  giveaway: "🎁 แจกของรางวัล",
  voice: "🎙️ กิจกรรมห้องเสียง",
  tournament: "🏆 แข่งขัน / ทัวร์นาเมนต์",
  community: "☕ คอมมูนิตี้ / พบปะ",
};

function buildEventAnnouncementV2(event, server, isDm = false) {
  const startTs = Math.floor(new Date(event.starts_at).getTime() / 1000);
  const categoryLabel = CATEGORY_LABELS[event.category] || "📅 กิจกรรมเซิร์ฟเวอร์";
  const serverName = server?.name || "เซิร์ฟเวอร์บน Bear Café";
  const inviteUrl = server?.invite_url || `${WEB_BASE_URL}/calendar`;

  const lines = [
    `- กิจกรรม︰**__${event.title}__**`,
    `- เซิร์ฟเวอร์︰**${serverName}**`,
    `- หมวดหมู่︰${categoryLabel}`,
    `- เวลาเริ่ม︰<t:${startTs}:F> (**<t:${startTs}:R>**)`,
  ];

  if (event.reward_summary) {
    lines.push(`- ของรางวัล︰🎁 **${event.reward_summary}**`);
  }
  if (event.description) {
    lines.push(`- รายละเอียด︰${String(event.description).slice(0, 300)}`);
  }

  const buttons = [
    {
      type: 2,
      style: 5,
      label: "︲ดูปฏิทินกิจกรรม",
      emoji: { id: "1569807842242728026", name: "391906fire", animated: true },
      url: `${WEB_BASE_URL}/calendar`,
    },
  ];

  if (isDm && inviteUrl.startsWith("http")) {
    buttons.unshift({
      type: 2,
      style: 5,
      label: "︲เข้าเซิร์ฟเวอร์เลย",
      emoji: { id: "1578424936374992998", name: "bearface", animated: true },
      url: inviteUrl,
    });
  }

  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        accent_color: 15509584,
        components: [
          {
            type: 10,
            content: isDm
              ? "## <a:420497bell:1579507331820159036>︰__`𝖤𝗏𝖾𝗇𝗍 𝖱𝖾𝗆𝗂𝗇𝖽𝖾𝗋 ₊ กิจกรรมที่คุณสนใจกำลังจะเริ่มในอีก 30 นาที! 𓂃 `__"
              : "## <a:420497bell:1579507331820159036>︰__`𝖴𝗉𝖼𝗈𝗆𝗂𝗇𝗀 𝖤𝗏𝖾𝗇𝗍 ₊ กิจกรรมเซิร์ฟเวอร์กำลังจะเริ่มแล้ว! 𓂃 `__",
          },
          { type: 14, spacing: 2 },
          { type: 10, content: lines.join("\n") },
          { type: 14, spacing: 1, divider: false },
          { type: 1, components: buttons },
        ],
      },
    ],
  };
}

function setupEventReminderService(client, supabase) {
  if (!supabase) {
    console.warn("⚠️ [eventReminder] ข้ามการติดตั้งระบบแจ้งเตือนปฏิทิน (ไม่พบ Supabase Client)");
    return () => {};
  }

  let isPolling = false;

  const pollUpcomingEvents = async () => {
    if (isPolling) return;
    isPolling = true;

    try {
      const now = new Date();
      const windowEnd = new Date(now.getTime() + REMINDER_LEAD_MINUTES * 60 * 1000).toISOString();
      const windowStart = new Date(now.getTime() - 10 * 60 * 1000).toISOString();

      const { data: events, error } = await supabase
        .from("server_events")
        .select("*")
        .eq("status", "scheduled")
        .is("reminder_sent_at", null)
        .gte("starts_at", windowStart)
        .lte("starts_at", windowEnd)
        .order("starts_at", { ascending: true })
        .limit(15);

      if (error) {
        if (error.code !== "42P01" && !String(error.message || "").includes("does not exist")) {
          console.warn("⚠️ [eventReminder] query error:", error.message);
        }
        return;
      }

      if (!events || events.length === 0) return;

      for (const evt of events) {
        // Atomic claim: อัปเดต reminder_sent_at ก่อนเพื่อกันส่งซ้ำหากมีหลาย instance
        const { data: claimed, error: claimErr } = await supabase
          .from("server_events")
          .update({ reminder_sent_at: now.toISOString() })
          .eq("id", evt.id)
          .is("reminder_sent_at", null)
          .select("id")
          .maybeSingle();

        if (claimErr || !claimed) continue;

        const entitlement = await getServerEntitlement(evt.guild_id, supabase);
        const allowDiscordReminders = Boolean(evt.is_premium_event || entitlement.allowEventReminders);

        const { data: server } = await supabase
          .from("discord_servers")
          .select("id, name, invite_url, discord_id")
          .eq("id", evt.server_id)
          .maybeSingle();

        // 1. ส่งประกาศเข้าห้อง Discord ของเซิร์ฟเวอร์ (เฉพาะ Premium)
        if (allowDiscordReminders && evt.notify_channel_id) {
          try {
            const channel =
              client.channels.cache.get(evt.notify_channel_id) ||
              (await client.channels.fetch(evt.notify_channel_id).catch(() => null));
            if (channel && typeof channel.send === "function") {
              await channel.send(buildEventAnnouncementV2(evt, server, false));
            }
          } catch (chErr) {
            console.warn(`[eventReminder] ส่งประกาศเข้าห้อง ${evt.notify_channel_id} ไม่สำเร็จ:`, chErr.message);
          }
        }

        // 2. แจ้งเตือนสมาชิกที่กดสนใจไว้ (Web Notification + Discord DM สำหรับ Premium)
        const { data: reminders } = await supabase
          .from("server_event_reminders")
          .select("user_id, discord_id, notify_discord_dm")
          .eq("event_id", evt.id)
          .is("reminded_at", null)
          .limit(100);

        if (Array.isArray(reminders) && reminders.length > 0) {
          const dmPayload = buildEventAnnouncementV2(evt, server, true);
          const webNotifs = [];

          for (const rem of reminders) {
            webNotifs.push({
              user_id: rem.user_id,
              title: `📅 กิจกรรม "${evt.title}" กำลังจะเริ่มใน 30 นาที!`,
              message: `เซิร์ฟเวอร์ ${server?.name || ""} กำลังจะเริ่มกิจกรรมแล้ว${evt.reward_summary ? ` • ของรางวัล: ${evt.reward_summary}` : ""}`,
              type: "info",
            });

            if (allowDiscordReminders && rem.notify_discord_dm && rem.discord_id) {
              try {
                const user = await client.users.fetch(rem.discord_id).catch(() => null);
                if (user) {
                  await user.send(dmPayload).catch(() => {});
                }
              } catch {
                // ignore closed DMs
              }
            }
          }

          if (webNotifs.length > 0) {
            await supabase.from("web_notifications").insert(webNotifs).catch(() => {});
          }

          await supabase
            .from("server_event_reminders")
            .update({ reminded_at: now.toISOString() })
            .eq("event_id", evt.id)
            .is("reminded_at", null);
        }

        console.log(`📅 [eventReminder] ส่งแจ้งเตือนกิจกรรม "${evt.title}" (${evt.id}) สำเร็จ`);
      }
    } catch (err) {
      console.warn("[eventReminder] poll error:", err.message);
    } finally {
      isPolling = false;
    }
  };

  const timer = setInterval(() => {
    pollUpcomingEvents().catch(() => {});
  }, POLL_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();

  // รันครั้งแรกหลังบอทพร้อม 20 วินาที
  setTimeout(() => {
    pollUpcomingEvents().catch(() => {});
  }, 20000);

  console.log("📅 [eventReminder] เปิดระบบแจ้งเตือนปฏิทินกิจกรรมอัตโนมัติ (ตรวจสอบทุก 2 นาที)");

  return () => clearInterval(timer);
}

module.exports = {
  setupEventReminderService,
};
