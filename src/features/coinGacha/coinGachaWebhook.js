// src/features/coinGacha/coinGachaWebhook.js
// ส่ง Log การสุ่มรางวัลแบบ Real-time ไปยัง Discord Webhook
// - รองรับการรวมหลาย Embeds ใน 1 Request (สูงสุด 10 embeds/ครั้ง สำหรับสุ่ม 5 เหรียญ)
// - มีคิว (Queue) + หน่วงจังหวะ + Retry อัตโนมัติตาม retry_after เมื่อเจอ HTTP 429

const axios = require("axios");
const { WEBHOOK_URL } = require("./coinGachaConfig");

const QUEUE_MAX = 100;
const PACE_DELAY_MS = 600;
const MAX_RETRIES = 3;

const queue = [];
let processing = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildRollEmbed({ discordId, userAvatar, tier, rewardName, timestamp }) {
  const ts = timestamp || Math.floor(Date.now() / 1000);
  const avatar = userAvatar || "https://cdn.discordapp.com/embed/avatars/0.png";

  return {
    color: 16711422,
    title: "แจ้งเตือนรางวัล",
    thumbnail: {
      url: avatar
    },
    fields: [
      {
        name: "ชื่อ",
        value: `<@${discordId}>`,
        inline: true
      },
      {
        name: "ระดับของรางวัล",
        value: String(tier || "common").toLowerCase()
      },
      {
        name: "รางวัล",
        value: String(rewardName || "-")
      },
      {
        name: "เวลา",
        value: `<t:${ts}:F> — <t:${ts}:R>`
      }
    ]
  };
}

async function processQueue() {
  if (processing) return;
  processing = true;

  try {
    while (queue.length > 0) {
      const job = queue.shift();
      if (!job) continue;

      for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        try {
          await axios.post(job.url, job.payload, { timeout: 8000 });
          break;
        } catch (err) {
          const status = err?.response?.status;
          if (status === 429 && attempt < MAX_RETRIES) {
            const retryAfterRaw =
              err?.response?.data?.retry_after ??
              Number(err?.response?.headers?.["retry-after"]);
            const waitMs = Number.isFinite(Number(retryAfterRaw)) && Number(retryAfterRaw) > 0
              ? Math.ceil(Number(retryAfterRaw) * 1000) + 250
              : 2000 * (attempt + 1);
            await sleep(Math.min(waitMs, 15000));
            continue;
          }
          console.error("[coinGachaWebhook] Failed to send roll log:", err.message);
          break;
        }
      }

      if (queue.length > 0) {
        await sleep(PACE_DELAY_MS);
      }
    }
  } finally {
    processing = false;
  }
}

/**
 * ส่งแจ้งเตือนการสุ่มหลายรายการรวมใน Request เดียว (สูงสุด 10 embeds/request)
 * @param {Array<Object>} entries
 */
async function sendRollLogBatchWebhook(entries = []) {
  const targetWebhookUrl = process.env.COIN_GACHA_WEBHOOK_URL || WEBHOOK_URL;
  if (!targetWebhookUrl || !Array.isArray(entries) || entries.length === 0) return;

  for (let i = 0; i < entries.length; i += 10) {
    const chunk = entries.slice(i, i + 10);
    if (queue.length >= QUEUE_MAX) {
      queue.shift();
    }
    queue.push({
      url: targetWebhookUrl,
      payload: { embeds: chunk.map(buildRollEmbed) }
    });
  }

  processQueue().catch((err) => {
    console.error("[coinGachaWebhook] Queue processor error:", err.message);
  });
}

/**
 * ส่งแจ้งเตือนการสุ่มรางวัล 1 รายการไปยัง Webhook (เข้าคิวอัตโนมัติ)
 */
async function sendRollLogWebhook(entry) {
  return sendRollLogBatchWebhook([entry]);
}

module.exports = {
  sendRollLogWebhook,
  sendRollLogBatchWebhook
};
