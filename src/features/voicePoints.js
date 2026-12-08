const axios = require("axios");
const crypto = require("crypto");
const { getSupabaseClient } = require("../services/supabaseClient");
const { isSupabaseQuotaError, shouldLogThrottledError } = require("../../utils/errorThrottler");
const { withUserPointLock } = require("../utils/pointManager");
const { getActiveCapBuffs } = require("../utils/potionManager");
const sharedSettings = require("../sharedSettings.json");
const roleBlacklist = sharedSettings.role_blacklist || [];

const EXCLUDED_CATEGORY_ID = "1524122689604816986";
const HEARTBEAT_INTERVAL_MS = 15 * 60 * 1000;
const CYCLE_SECONDS = 600;
const BASE_PER_CYCLE = 8;
const MAX_EARNED = 150;
const NOTIFY_CHANNEL_ID = "1524123147987714158";
const NOTIFY_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * ส่งการ์ดแจ้งเตือน Component V2 ผ่าน Webhook โดยแนบ ?with_components=true
 * เพื่อให้ Discord API ยอมรับ MessageFlags.IS_COMPONENTS_V2 (32768) โดยไม่ต้องมี content
 */
async function sendComponentV2Webhook(webhookUrl, payload) {
  if (!webhookUrl) return false;
  const separator = webhookUrl.includes("?") ? "&" : "?";
  const targetUrl = webhookUrl.includes("with_components=true")
    ? webhookUrl
    : `${webhookUrl}${separator}with_components=true`;
  const res = await axios.post(targetUrl, payload, { timeout: 10000 });
  return res.status === 200 || res.status === 204;
}

const MULTIPLIER_TABLE = [
  { weight: 50, value: 1.0 },
  { weight: 30, value: 1.2 },
  { weight: 15, value: 1.5 },
  { weight: 4, value: 2.0 },
  { weight: 1, value: 3.0 },
];

const DAILY_CAP_MAP = {
  750: 150, 1000: 200, 1500: 250, 2000: 300, 2500: 350,
  3000: 400, 4000: 450, 5000: 500, 6000: 550, 7500: 600,
  9000: 700, 10000: 800, 12000: 1000,
};

function getDailyCap(maxCap) {
  const isLimited = maxCap >= 15000;
  const baseCap = isLimited ? (maxCap - 15000) : maxCap;
  const baseDaily = DAILY_CAP_MAP[baseCap] ?? (baseCap >= 12000 ? 1000 : 150);
  return isLimited ? (baseDaily + 1500) : baseDaily;
}

function getTodayBangkok() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
}

function pickMultiplier() {
  const roll = Math.random() * 100;
  let cum = 0;
  for (const e of MULTIPLIER_TABLE) {
    cum += e.weight;
    if (roll < cum) return e.value;
  }
  return 1.0;
}

function calculateReward(duration, userCount) {
  if (duration < CYCLE_SECONDS) return 0;
  const cycles = duration / CYCLE_SECONDS;
  const base = Math.round(cycles * BASE_PER_CYCLE);
  let earned = Math.round(base * pickMultiplier());
  if (userCount >= 3) earned = Math.round(earned * 1.1);
  if (duration >= 3600) earned += 20;
  return Math.min(earned, MAX_EARNED);
}

function applyDiminishing(current, maxCap, earned) {
  const r = current / maxCap;
  if (r >= 0.8) return Math.round(earned * 0.5);
  if (r >= 0.7) return Math.round(earned * 0.7);
  return earned;
}

const webhookQueue = [];
const recentWebhookEvents = new Map();
let webhookProcessing = false;

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setupVoicePoints(client) {
  const supabase = getSupabaseClient();
  const webhookUrl = process.env.WEBHOOK_URL;
  const voicePointsUrl = process.env.VOICE_POINTS_URL;
  const voiceJoinTimes = new Map();

  function getUserCountInChannel(guild, channelId) {
    if (!channelId) return 0;
    return guild.voiceStates.cache.filter(
      (vs) => vs.channelId === channelId && !vs.member?.user?.bot
    ).size;
  }

  // ── 1. บันทึกสถานะห้องเสียง (Direct Supabase Bypass) ──
  async function syncVoiceState(userId, channelId, channelName, guildId) {
    if (supabase) {
      try {
        if (!channelId) {
          await supabase.from("voice_states").delete().eq("discord_user_id", userId);
          return;
        }

        const session = voiceJoinTimes.get(userId);
        const joinedAt = session?.joinedAt ? new Date(session.joinedAt).toISOString() : new Date().toISOString();

        await supabase.from("voice_states").upsert({
          discord_user_id: userId,
          channel_id: channelId,
          channel_name: channelName,
          guild_id: guildId,
          is_connected: true,
          joined_at: joinedAt,
          updated_at: new Date().toISOString(),
        }, { onConflict: "discord_user_id" });
        return;
      } catch (err) {
        console.error("[voice-points] Direct voice_states sync error:", err.message);
      }
    }

    // Fallback เข้า Webhook เดิมหากไม่มี Supabase Client
    await sendWebhook({
      event: "VOICE_STATE_UPDATE",
      data: { user_id: userId, channel_id: channelId, channel_name: channelName, guild_id: guildId },
    });
  }

  // ── 2. แจกแต้มกิจกรรมเสียง (Direct Supabase Bypass) ──
  async function awardVoicePoints(userId, durationSeconds, userCount, channelName, parentId, member = null, isRealtimeCycle = false, session = null) {
    if (parentId === EXCLUDED_CATEGORY_ID) return 0;

    // 🚫 ตรวจสอบ role_blacklist (ข้ามสมาชิกที่ติด blacklist)
    if (member && member.roles?.cache) {
      const isBlacklisted = member.roles.cache.some((r) => roleBlacklist.includes(r.id));
      if (isBlacklisted) {
        console.log(`[voice-points] ⏭️ Skipped points for ${member.user?.tag || userId} (role_blacklist)`);
        return 0;
      }
    }

    if (supabase) {
      try {
        const rawEarned = calculateReward(durationSeconds, userCount);
        if (rawEarned <= 0) return 0;

        let actualEarned = 0;
        await withUserPointLock(userId, async () => {
          const sessionEarned = session ? (session.sessionPointsEarned || 0) : 0;
          const sessionRemaining = Math.max(0, MAX_EARNED - sessionEarned);
          if (sessionRemaining <= 0) {
            if (isRealtimeCycle) {
              try {
                const { checkVoiceStarCoinDrop } = require("./starCoin");
                if (typeof checkVoiceStarCoinDrop === "function") {
                  checkVoiceStarCoinDrop(client, supabase, userId, member?.guild);
                }
              } catch {}
            }
            return;
          }

          const { data: row, error: fetchErr } = await supabase
            .from("user_points")
            .select("points, max_cap, daily_points, last_reset_date, overflow_points, overflow_expires_at")
            .eq("discord_id", userId)
            .maybeSingle();

          if (fetchErr) {
            console.error("[voice-points] fetch user_points error:", fetchErr.message);
            return;
          }

          const current = row?.points ?? 0;
          const baseMaxCap = row?.max_cap ?? 750;
          const { dailyBonus, maxBonus } = await getActiveCapBuffs(supabase, userId);
          const maxCap = baseMaxCap + maxBonus;
          const dailyCap = getDailyCap(baseMaxCap) + dailyBonus;
          const overflowCap = getDailyCap(baseMaxCap) + dailyBonus;
          const today = getTodayBangkok();
          const lastReset = row?.last_reset_date ?? "";
          const needsReset = lastReset !== today;
          const dailyPoints = needsReset ? 0 : (row?.daily_points ?? 0);

          const now = Date.now();
          const rawExpiresAt = row?.overflow_expires_at ? new Date(row.overflow_expires_at).getTime() : null;
          let overflowPoints = (rawExpiresAt && now > rawExpiresAt) ? 0 : (row?.overflow_points ?? 0);
          let overflowExpiresAt = (rawExpiresAt && now > rawExpiresAt) ? null : (row?.overflow_expires_at ?? null);
          let overflowClamped = false;
          if (overflowPoints > overflowCap) {
            overflowPoints = overflowCap;
            overflowClamped = true;
          }

          if (dailyPoints >= dailyCap) {
            if (overflowClamped || (rawExpiresAt && now > rawExpiresAt)) {
              await supabase.from("user_points").update({
                overflow_points: overflowPoints,
                overflow_expires_at: overflowExpiresAt,
                updated_at: new Date().toISOString()
              }).eq("discord_id", userId);
            }
            // แม้แต้มหลักเต็ม ยังเปิดโอกาสสุ่มดรอป Star Coin ในรอบเรียลไทม์ได้
            if (isRealtimeCycle) {
              try {
                const { checkVoiceStarCoinDrop } = require("./starCoin");
                if (typeof checkVoiceStarCoinDrop === "function") {
                  checkVoiceStarCoinDrop(client, supabase, userId, member?.guild);
                }
              } catch {}
            }
            return;
          }

          let adjusted = applyDiminishing(current, maxCap, rawEarned);
          const dailyRemaining = Math.max(0, dailyCap - dailyPoints);
          adjusted = Math.min(adjusted, dailyRemaining, sessionRemaining);

          const spaceInWallet = Math.max(0, maxCap - current);
          const toWallet = Math.min(adjusted, spaceInWallet);
          const remainder = adjusted - toWallet;

          const spaceInOverflow = Math.max(0, overflowCap - overflowPoints);
          const toOverflow = Math.min(remainder, spaceInOverflow);

          const earned = toWallet + toOverflow;
          if (earned <= 0) {
            if (overflowClamped || (rawExpiresAt && now > rawExpiresAt)) {
              await supabase.from("user_points").update({
                overflow_points: overflowPoints,
                overflow_expires_at: overflowExpiresAt,
                updated_at: new Date().toISOString()
              }).eq("discord_id", userId);
            }
            if (isRealtimeCycle) {
              try {
                const { checkVoiceStarCoinDrop } = require("./starCoin");
                if (typeof checkVoiceStarCoinDrop === "function") {
                  checkVoiceStarCoinDrop(client, supabase, userId, member?.guild);
                }
              } catch {}
            }
            return;
          }

          actualEarned = earned;
          if (session) {
            session.sessionPointsEarned = sessionEarned + actualEarned;
          }
          const newPoints = current + toWallet;
          const newDailyPoints = dailyPoints + actualEarned;
          let newOverflowPoints = overflowPoints + toOverflow;
          let newOverflowExpiresAt = overflowExpiresAt;

          if (toOverflow > 0) {
            if (overflowPoints === 0 || !overflowExpiresAt) {
              newOverflowExpiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
            }
          }

          if (row) {
            await supabase.from("user_points").update({
              points: newPoints,
              daily_points: newDailyPoints,
              last_reset_date: today,
              overflow_points: newOverflowPoints,
              overflow_expires_at: newOverflowExpiresAt,
              updated_at: new Date().toISOString()
            }).eq("discord_id", userId);
          } else {
            await supabase.from("user_points").insert({
              discord_id: userId,
              points: newPoints,
              max_cap: 750,
              daily_points: newDailyPoints,
              last_reset_date: today,
              overflow_points: newOverflowPoints,
              overflow_expires_at: newOverflowExpiresAt,
              updated_at: new Date().toISOString()
            });
          }

          console.log(`[voice-points] ${userId} +${actualEarned} pts (wallet: ${newPoints}/${maxCap}, overflow: ${newOverflowPoints}/${overflowCap}, session: ${session?.sessionPointsEarned ?? actualEarned}/${MAX_EARNED})`);
        });

        if (actualEarned > 0) {
          // รอบเรียลไทม์: สะสมแต้มไว้ใน Buffer (ส่วนรอบออกห้องจะส่งแจ้งเตือนครั้งเดียวที่ voiceStateUpdate)
          if (isRealtimeCycle) {
            await handleVoiceNotification(userId, actualEarned, channelName, true);
            try {
              const { checkVoiceStarCoinDrop } = require("./starCoin");
              if (typeof checkVoiceStarCoinDrop === "function") {
                checkVoiceStarCoinDrop(client, supabase, userId, member?.guild);
              }
            } catch {}
          }
        }
        return actualEarned;
      } catch (err) {
        console.error("[voice-points] Direct award points error:", err.message);
        return 0;
      }
    }

    // Fallback เข้า Edge Function เดิมหากไม่มี Supabase Client
    if (!voicePointsUrl) return 0;
    const eventId = `voice-${userId}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    webhookQueue.push({
      event: "AWARD_VOICE_POINTS",
      data: { eventId, userId, duration: durationSeconds, userCount, channelName },
      isPointsApi: true,
    });
    processWebhookQueue().catch((err) => {
      console.error("[voice-points] webhook queue:", err.message);
    });
    return 0;
  }

  // Fallback RAM buffer เมื่อตาราง user_notify_buffer ยังไม่มีใน Supabase (ป้องกัน 404 flood ใน Log)
  const notifyBufferFallback = new Map();
  let notifyBufferTableMissing = false;

  function isMissingTableError(err) {
    if (!err) return false;
    return (
      err.code === "PGRST205" ||
      err.code === "42P01" ||
      err.status === 404 ||
      /user_notify_buffer|Could not find the table/i.test(err.message || "")
    );
  }

  async function resetNotifyBuffer(userId) {
    if (!supabase) return;
    await withUserPointLock(userId, async () => {
      const resetEntry = { user_id: userId, pending_points: 0, last_sent_at: new Date().toISOString() };
      notifyBufferFallback.set(userId, resetEntry);
      if (!notifyBufferTableMissing) {
        const { error: resetErr } = await supabase
          .from("user_notify_buffer")
          .upsert(resetEntry, { onConflict: "user_id" });
        if (isMissingTableError(resetErr)) {
          notifyBufferTableMissing = true;
        }
      }
    });
  }

  async function handleVoiceNotification(userId, earned, channelName, isRealtimeCycle = false) {
    try {
      if (!supabase) return;

      const { shouldSend, pending } = await withUserPointLock(userId, async () => {
        let buf = notifyBufferFallback.get(userId) || null;

        if (!notifyBufferTableMissing) {
          const { data, error: bufErr } = await supabase
            .from("user_notify_buffer")
            .select("pending_points, last_sent_at")
            .eq("user_id", userId)
            .maybeSingle();

          if (isMissingTableError(bufErr)) {
            notifyBufferTableMissing = true;
            console.warn("[voice-points] Table user_notify_buffer not found in Supabase; switching to RAM buffer to stop 404 logs.");
          } else if (!bufErr) {
            buf = data;
          }
        }

        const now = new Date();
        const totalPending = Math.min(MAX_EARNED, (buf?.pending_points ?? 0) + (earned || 0));

        // 1. ระหว่างที่ยังอยู่ในห้องเสียง (รอบคำนวณเรียลไทม์): สะสมแต้มไว้ใน Buffer เท่านั้น ไม่ส่งแจ้งเตือน
        if (isRealtimeCycle) {
          if (earned > 0) {
            const nextEntry = {
              user_id: userId,
              pending_points: totalPending,
              last_sent_at: buf?.last_sent_at || now.toISOString(),
            };
            notifyBufferFallback.set(userId, nextEntry);
            if (!notifyBufferTableMissing) {
              const { error: upsertErr } = await supabase
                .from("user_notify_buffer")
                .upsert(nextEntry, { onConflict: "user_id" });
              if (isMissingTableError(upsertErr)) {
                notifyBufferTableMissing = true;
                console.warn("[voice-points] Table user_notify_buffer not found in Supabase; switching to RAM buffer to stop 404 logs.");
              }
            }
          }
          return { shouldSend: false, pending: totalPending };
        }

        // 2. เมื่อออกจากห้องเสียง หรือย้ายห้อง: เคลียร์ยอดสะสมใน Buffer คืนค่า 0
        const resetEntry = { user_id: userId, pending_points: 0, last_sent_at: now.toISOString() };
        notifyBufferFallback.set(userId, resetEntry);
        if (!notifyBufferTableMissing) {
          const { error: resetErr } = await supabase
            .from("user_notify_buffer")
            .upsert(resetEntry, { onConflict: "user_id" });
          if (isMissingTableError(resetErr)) {
            notifyBufferTableMissing = true;
            console.warn("[voice-points] Table user_notify_buffer not found in Supabase; switching to RAM buffer to stop 404 logs.");
          }
        }

        return { shouldSend: totalPending >= 1, pending: totalPending };
      });

      // 3. เงื่อนไข: ต้องได้รับแต้มสะสมใน Session นั้นอย่างน้อย 1 แต้มขึ้นไป ถึงจะส่งการ์ดสรุปยอด
      if (!shouldSend) {
        return;
      }

      let avatarUrl = null;
      try {
        // 1. ดึงจาก Guild Member Cache ก่อนเพื่อลดการยิง Discord API
        const notifyChannel = client.channels.cache.get(NOTIFY_CHANNEL_ID) ||
          await client.channels.fetch(NOTIFY_CHANNEL_ID).catch(() => null);
        const targetGuild = notifyChannel?.guild || client.guilds.cache.first();
        if (targetGuild) {
          const cachedMember = targetGuild.members.cache.get(userId);
          const member = cachedMember || (await targetGuild.members.fetch(userId).catch(() => null));
          if (member) {
            avatarUrl = member.displayAvatarURL({ extension: "png", size: 256, forceStatic: true });
          }
        }

        // 2. ถ้าไม่มีใน Guild ให้ลองดึงจาก User Cache หรือ User API
        if (!avatarUrl) {
          const cachedUser = client.users.cache.get(userId);
          const user = cachedUser || (await client.users.fetch(userId).catch(() => null));
          if (user) {
            avatarUrl = user.displayAvatarURL({ extension: "png", size: 256, forceStatic: true });
          }
        }
      } catch (err) {
        console.warn(`[voice-points] Error fetching Discord avatar for ${userId}:`, err.message);
      }

      // 3. Fallback: ถ้า Discord API ดึงไม่ได้ ให้ลองดึงจาก profiles ใน Supabase
      if (!avatarUrl) {
        try {
          const { data: profile } = await supabase
            .from("profiles").select("avatar_url").eq("discord_id", userId).maybeSingle();
          if (profile?.avatar_url) avatarUrl = profile.avatar_url;
        } catch { /* silent */ }
      }

      // 4. Default Fallback
      if (!avatarUrl) {
        avatarUrl = "https://cdn.discordapp.com/embed/avatars/0.png";
      }

      const componentPayload = {
        flags: 32768,
        components: [
          {
            type: 17,
            accent_color: null,
            components: [
              {
                type: 9,
                components: [
                  {
                    type: 10,
                    content: `## <:strawberryv2:1520439075100688614>︲__\` 𝖠𝖼𝗍𝗂𝗏𝗂𝗍𝗒 𝗉𝗈𝗂𝗇𝗍𝗌 ₊ แต้มลงห้อง 𓂃 \`__\n  - ยินดีด้วยนะคะ : <@${userId}> *!*\n  - คุณได้รับ **+${pending}** จากการลงห้อง **\`"${channelName}"\`** <:cuteplant:1152834055528783872>`,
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
                spacing: 2,
              },
              {
                type: 1,
                components: [
                  {
                    type: 2,
                    style: 5,
                    label: "︲คลิกเพื่อเช็กแต้ม",
                    emoji: {
                      id: "1522154708200849449",
                      name: "bagpack_icon",
                      animated: false,
                    },
                    url: "https://discord.com/channels/1144251788493602848/1524123727724417276",
                  },
                ],
              },
            ],
          },
        ],
      };

      const voiceWebhookUrl = process.env.VOICE_POINTS_WEBHOOK_URL;
      let sentViaWebhook = false;

      if (voiceWebhookUrl) {
        try {
          await sendComponentV2Webhook(voiceWebhookUrl, componentPayload);
          sentViaWebhook = true;
        } catch (webhookErr) {
          console.error("[voice-points] Webhook notification failed, falling back to channel.send:", webhookErr.response?.data?.message || webhookErr.message);
        }
      }

      if (!sentViaWebhook) {
        const targetChannel = client?.channels?.cache?.get(NOTIFY_CHANNEL_ID) ||
          await client?.channels?.fetch(NOTIFY_CHANNEL_ID).catch(() => null);

        if (targetChannel && typeof targetChannel.send === "function") {
          await targetChannel.send(componentPayload).catch(() => {});
        } else if (client?.rest) {
          await client.rest.post(`/channels/${NOTIFY_CHANNEL_ID}/messages`, { body: componentPayload }).catch(() => {});
        }
      }
    } catch (err) {
      console.error("[voice-points] handleVoiceNotification error:", err.message);
    }
  }

  async function sendWebhook(payload) {
    if (!webhookUrl) return;

    const key = `${payload.event}:${payload.data?.user_id}:${payload.data?.channel_id || "none"}`;
    const now = Date.now();
    const previous = recentWebhookEvents.get(key);
    recentWebhookEvents.set(key, now);
    for (const [eventKey, timestamp] of recentWebhookEvents) {
      if (now - timestamp > 10000) recentWebhookEvents.delete(eventKey);
    }
    if (previous && now - previous < 3000) return;

    webhookQueue.push(payload);
    processWebhookQueue().catch((err) => {
      console.error("[voice-points] webhook queue:", err.message);
    });
  }

  async function processWebhookQueue() {
    if (webhookProcessing) return;
    webhookProcessing = true;

    while (webhookQueue.length > 0) {
      const payload = webhookQueue.shift();
      await postWebhook(payload);
      await delay(350);
    }

    webhookProcessing = false;
  }

  async function postWebhook(payload, attempt = 0) {
    try {
      if (payload.isPointsApi && voicePointsUrl) {
        const res = await axios.post(voicePointsUrl, payload.data, { timeout: 10000 });
        const data = res.data;
        if (data.skipped) {
          console.log(`[voice-points] ${payload.data.userId} skipped: ${data.reason}`);
        } else {
          console.log(`[voice-points] ${payload.data.userId} +${data.earned} pts`);
        }
      } else if (webhookUrl) {
        await axios.post(webhookUrl, payload, { timeout: 10000 });
      }
    } catch (err) {
      const status = err.response?.status;
      const responseData = err.response?.data;
      const errorCode = responseData?.code;
      const isDegraded = errorCode === "SUPABASE_EDGE_RUNTIME_SERVICE_DEGRADED" || (typeof responseData?.message === "string" && responseData.message.includes("Service is temporarily unavailable"));

      const isQuota = isSupabaseQuotaError(err) || isSupabaseQuotaError(responseData);
      const isRetryable = !isQuota && (status === 429 || !status || status >= 500 || isDegraded);

      const retryAfterSeconds = Number(responseData?.retry_after);
      const retryWaitMs = Number.isFinite(retryAfterSeconds)
        ? Math.ceil(retryAfterSeconds * 1000)
        : Math.min(1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 500), 10000);

      if (isRetryable && attempt < 3) {
        console.warn(`[voice-points] Webhook attempt ${attempt + 1}/3 failed (${status || errorCode || err.message}). Retrying in ${retryWaitMs}ms...`);
        await delay(retryWaitMs);
        return await postWebhook(payload, attempt + 1);
      }

      const { shouldLog, message } = shouldLogThrottledError("voice_points_webhook", responseData ?? err.message, 5 * 60 * 1000);
      if (shouldLog) {
        console.error("[voice-points] webhook:", message);
      }
    }
  }

  async function trackJoinState(guild) {
    const statesToUpsert = [];
    const now = Date.now();
    const nowIso = new Date(now).toISOString();

    for (const [memberId, voiceState] of guild.voiceStates.cache) {
      if (!voiceState.channelId || voiceState.member?.user?.bot) continue;
      if (voiceJoinTimes.has(memberId)) continue;

      voiceJoinTimes.set(memberId, {
        joinedAt: now,
        lastRewardAt: now,
        channelId: voiceState.channelId,
        channelName: voiceState.channel?.name ?? null,
        parentId: voiceState.channel?.parentId ?? null,
        sessionPointsEarned: 0,
      });

      statesToUpsert.push({
        discord_user_id: memberId,
        channel_id: voiceState.channelId,
        channel_name: voiceState.channel?.name ?? null,
        guild_id: guild.id,
        is_connected: true,
        joined_at: nowIso,
        updated_at: nowIso,
      });
    }

    if (statesToUpsert.length > 0 && supabase) {
      try {
        const CHUNK_SIZE = 50;
        for (let i = 0; i < statesToUpsert.length; i += CHUNK_SIZE) {
          const chunk = statesToUpsert.slice(i, i + CHUNK_SIZE);
          await supabase.from("voice_states").upsert(chunk, { onConflict: "discord_user_id" });
        }
      } catch (err) {
        console.error("[voice-points] Batch voice_states sync error:", err.message);
      }
    }
  }

  const { isIgnoredGuild } = require("../../utils/guildFilter");

  // ── 3. ตรวจเช็กและแจกแต้ม/เหรียญแบบเรียลไทม์ทุก 15 นาที ──
  const REALTIME_INTERVAL_SECONDS = 15 * 60; // 900 วินาที
  let isRealtimeRunning = false;

  async function processRealtimeVoiceRewards() {
    if (!client.isReady() || isRealtimeRunning) return;
    isRealtimeRunning = true;
    try {
      const now = Date.now();

      for (const guild of client.guilds.cache.values()) {
        if (isIgnoredGuild(guild.id)) continue;

        for (const [memberId, voiceState] of guild.voiceStates.cache) {
          if (!voiceState.channelId || voiceState.member?.user?.bot) continue;

          const parentId = voiceState.channel?.parentId;
          if (parentId && parentId === EXCLUDED_CATEGORY_ID) continue;

          // 🚫 ตรวจสอบ Anti-AFK: ไมค์แดง หูฟังแดง (ทั้งปิดเอง selfMute/selfDeaf และโดนเซิร์ฟเวอร์ปิด serverMute/serverDeaf)
          const isMuted = Boolean(voiceState.selfMute || voiceState.serverMute || voiceState.mute);
          const isDeaf = Boolean(voiceState.selfDeaf || voiceState.serverDeaf || voiceState.deaf);

          let session = voiceJoinTimes.get(memberId);
          if (!session) {
            session = {
              joinedAt: now,
              lastRewardAt: now,
              channelId: voiceState.channelId,
              channelName: voiceState.channel?.name ?? null,
              parentId: parentId ?? null,
              sessionPointsEarned: 0,
            };
            voiceJoinTimes.set(memberId, session);
            continue;
          }

          // หากปิดไมค์หรือหูฟัง ให้เลื่อน lastRewardAt มารอเริ่มนับ 15 นาทีใหม่เมื่อเปิดไมค์/หูฟัง
          if (isMuted || isDeaf) {
            session.lastRewardAt = now;
            continue;
          }

          const elapsedSinceLast = Math.floor((now - (session.lastRewardAt || session.joinedAt)) / 1000);
          if (elapsedSinceLast >= REALTIME_INTERVAL_SECONDS) {
            const userCount = getUserCountInChannel(guild, voiceState.channelId);
            const channelName = voiceState.channel?.name ?? session.channelName ?? "ห้องพูดคุย";
            const member = voiceState.member;

            // แจกแต้มสตรอว์เบอร์รี่และลุ้น Star Coin รอบเรียลไทม์ (จำกัดรวมต่อห้องไม่เกิน 150)
            await awardVoicePoints(memberId, REALTIME_INTERVAL_SECONDS, userCount, channelName, parentId, member, true, session);

            // อัปเดตเวลารอบล่าสุด
            session.lastRewardAt = now;
          }
        }
      }
    } finally {
      isRealtimeRunning = false;
    }
  }

  client.once("clientReady", async () => {
    for (const guild of client.guilds.cache.values()) {
      if (isIgnoredGuild(guild.id)) continue;
      await trackJoinState(guild);
    }
  });

  // รัน Voice State Sync ทุก 15 นาทีตามเดิม
  setInterval(async () => {
    if (!client.isReady()) return;
    for (const guild of client.guilds.cache.values()) {
      if (isIgnoredGuild(guild.id)) continue;
      await trackJoinState(guild);
    }
  }, HEARTBEAT_INTERVAL_MS);

  // รันตรวจสอบเรียลไทม์ทุก 1 นาที (0% CPU load เช็กใน RAM)
  setInterval(async () => {
    try {
      await processRealtimeVoiceRewards();
    } catch (err) {
      console.error("[voice-points] processRealtimeVoiceRewards error:", err.message);
    }
  }, 60 * 1000);

  client.on("voiceStateUpdate", async (oldState, newState) => {
    if (oldState.channelId === newState.channelId) return;

    const userId = newState.id;
    const isBot = newState.member?.user?.bot ?? oldState.member?.user?.bot ?? false;
    if (isBot) return;

    // ดึงและอัปเดต voiceJoinTimes ทันทีแบบ Synchronous ก่อน await เพื่อป้องกัน Event ซ้อนอ่าน Session เดิมซ้ำ
    const oldSession = oldState.channelId ? voiceJoinTimes.get(userId) : null;
    if (oldState.channelId) {
      voiceJoinTimes.delete(userId);
    }

    if (newState.channelId) {
      const now = Date.now();
      voiceJoinTimes.set(userId, {
        joinedAt: now,
        lastRewardAt: now,
        channelId: newState.channelId,
        channelName: newState.channel?.name ?? null,
        parentId: newState.channel?.parentId ?? null,
        sessionPointsEarned: 0,
      });
    }

    if (oldState.channelId) {
      const channelName = oldState.channel?.name ?? oldSession?.channelName ?? "ห้องพูดคุย";
      let finalEarned = 0;

      if (oldSession) {
        const remainingSeconds = Math.floor((Date.now() - (oldSession.lastRewardAt || oldSession.joinedAt)) / 1000);
        const userCount = getUserCountInChannel(oldState.guild, oldState.channelId) + 1;
        const parentId = oldState.channel?.parentId ?? oldSession.parentId ?? null;
        const member = oldState.member || newState.member;

        const isMuted = Boolean(oldState.selfMute || oldState.serverMute || oldState.mute);
        const isDeaf = Boolean(oldState.selfDeaf || oldState.serverDeaf || oldState.deaf);

        // ถ้ามีเศษเวลาเกิน 10 นาที (CYCLE_SECONDS) และไมค์/หูฟังไม่แดง ให้คิดแต้มสตรอว์เบอร์รี่ส่วนที่เหลือ
        if (remainingSeconds >= CYCLE_SECONDS && !isMuted && !isDeaf) {
          finalEarned = await awardVoicePoints(userId, remainingSeconds, userCount, channelName, parentId, member, false, oldSession);
        }
      }

      // สรุปยอดแต้มที่สะสมมาทั้งหมดใน Session และส่งการ์ดแจ้งเตือนตอนออกจากห้องแค่ครั้งเดียว
      await handleVoiceNotification(userId, finalEarned, channelName, false);
    } else if (newState.channelId) {
      // เพิ่งเข้าห้องใหม่ (ไม่ได้ย้ายมาจากห้องอื่น): ล้างยอดค้างใน Buffer เพื่อกันยอดเก่าค้างจากรอบก่อน/รีบอท
      await resetNotifyBuffer(userId);
    }

    await syncVoiceState(
      userId,
      newState.channelId || null,
      newState.channel?.name ?? null,
      newState.guild.id
    );
  });

  console.log("[voice-points] Module loaded successfully");
}

module.exports = { setupVoicePoints };
