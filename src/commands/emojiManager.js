// =============================================================================
// src/commands/emojiManager.js
// ระบบจัดการอิโมจิเซิร์ฟเวอร์แบบ High-Security (/อิโมจิ) — เฉพาะบอทหลัก & ล็อกเซิร์ฟเดียว
// 1. Triple Access Control (Guild Lock + ManageEmojisAndStickers/Admin + Session Owner Lock)
// 2. Network/File Guard (HTTPS Allowlist, Anti-SSRF, Stream 256KB/6MB Cap, Magic Bytes, Anti-ZipBomb)
// 3. Add: emoji.gg pack/emoji URL, Discord CDN URL, และคัดลอก <:name:id> (สูงสุด 30 ตัว/รอบ)
// 4. Delete: Multi-Select Menu สูงสุด 3 แถว (75 ตัว/หน้า) + Modal ค้นหา/ข้ามหน้า + ยืนยัน 2 ชั้น
// 5. Rate Limit Guard: ล็อก 1 งาน/ครั้ง, หน่วง 1.8s/ตัว, หยุดทันทีเมื่อเจอ 429 + Audit Log Reason
// =============================================================================

const zlib = require("zlib");
const {
  MessageFlags,
  PermissionFlagsBits,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
} = require("discord.js");
const { registerCommand, registerButton, registerModal, registerSelectMenu } = require("../interactions/router");
const { safeDeferReply, safeDeferUpdate, safeEditReply, safeFollowUp } = require("../../utils/discordSafety");

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const TARGET_GUILD_ID = (process.env.GUILD_ID || "1144251788493602848").trim();

const ALLOWED_IMAGE_HOSTS = new Set([
  "emoji.gg",
  "www.emoji.gg",
  "cdn.emoji.gg",
  "cdn.discordapp.com",
  "media.discordapp.net",
]);

const MAX_EMOJI_BYTES = 256 * 1024; // 256 KB Discord limit
const MAX_ZIP_BYTES = 6 * 1024 * 1024; // 6 MB cap for emoji.gg pack zip
const MAX_BATCH_COUNT = 30;
const PACE_DELAY_MS = 1800;
const SESSION_TTL_MS = 10 * 60 * 1000;
const PAGE_SIZE = 50; // 2 Select Menus x 25 options (หลีกเลี่ยงขีดจำกัดจำนวนอิโมจิใน Component V2)

const BOOST_EMOJI_LIMITS = { 0: 50, 1: 100, 2: 150, 3: 250 };

const sessions = new Map(); // sessionId -> { userId, guildId, page, search, pendingDeleteIds, updatedAt }
const activeGuildOps = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanupSessions() {
  const now = Date.now();
  for (const [k, s] of sessions.entries()) {
    if (now - (s.updatedAt || 0) > SESSION_TTL_MS) sessions.delete(k);
  }
}

function isAuthorized(interaction) {
  if (!interaction.guild || interaction.guildId !== TARGET_GUILD_ID) {
    return { ok: false, reason: "คำสั่งนี้เปิดใช้งานเฉพาะเซิร์ฟเวอร์หลัก Bear Café เท่านั้นค่ะ" };
  }
  const perms = interaction.member?.permissions;
  const hasPerm =
    perms?.has(PermissionFlagsBits.Administrator) ||
    perms?.has(PermissionFlagsBits.ManageEmojisAndStickers);
  if (!hasPerm) {
    return { ok: false, reason: "ต้องมีสิทธิ์ **Manage Expressions (จัดการอิโมจิ)** หรือ **Administrator** ค่ะ" };
  }
  return { ok: true };
}

function getEmojiSlotsInfo(guild) {
  const tier = Number(guild.premiumTier || 0);
  const maxPerType = BOOST_EMOJI_LIMITS[tier] || 50;
  const all = Array.from(guild.emojis.cache.values());
  const staticUsed = all.filter((e) => !e.animated).length;
  const animatedUsed = all.filter((e) => e.animated).length;
  return {
    tier,
    maxPerType,
    staticUsed,
    animatedUsed,
    staticFree: Math.max(0, maxPerType - staticUsed),
    animatedFree: Math.max(0, maxPerType - animatedUsed),
    all,
  };
}

// ─── Security: Strict URL Allowlist & Streamed Fetch ──────────────────────────
function validateSafeUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("รูปแบบ URL ไม่ถูกต้อง");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("อนุญาตเฉพาะลิงก์ HTTPS เท่านั้น");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URL มีข้อมูลยืนยันตัวตนที่ไม่ได้รับอนุญาต");
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_IMAGE_HOSTS.has(host)) {
    throw new Error(`ไม่อนุญาตโดเมน ${host} (รองรับเฉพาะ emoji.gg และ cdn.discordapp.com)`);
  }
  return parsed.toString();
}

async function fetchWithCap(rawUrl, maxBytes, timeoutMs = 12000) {
  let currentUrl = validateSafeUrl(rawUrl);
  for (let hop = 0; hop < 4; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(currentUrl, {
        redirect: "manual",
        signal: controller.signal,
        headers: { "User-Agent": "BearCafe-EmojiManager/1.0" },
      });

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        if (!loc) throw new Error(`Redirect (${res.status}) ไม่มีปลายทาง`);
        currentUrl = validateSafeUrl(new URL(loc, currentUrl).toString());
        continue;
      }

      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const contentLen = Number(res.headers.get("content-length") || 0);
      if (contentLen > maxBytes) {
        throw new Error(`ไฟล์มีขนาดเกิน ${(maxBytes / 1024).toFixed(0)} KB`);
      }

      const reader = res.body?.getReader();
      if (!reader) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > maxBytes) throw new Error(`ไฟล์มีขนาดเกิน ${(maxBytes / 1024).toFixed(0)} KB`);
        return buf;
      }

      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`ไฟล์มีขนาดเกิน ${(maxBytes / 1024).toFixed(0)} KB`);
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks, total);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("Redirect มากเกินไป");
}

// ─── Security: Magic Bytes Validation ────────────────────────────────────────
function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { ext: "png", animated: false };
  }
  // GIF: GIF87a / GIF89a
  const hdr6 = buf.subarray(0, 6).toString("ascii");
  if (hdr6 === "GIF87a" || hdr6 === "GIF89a") {
    return { ext: "gif", animated: true };
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", animated: false };
  }
  // WEBP: RIFF....WEBP
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") {
    return { ext: "webp", animated: false };
  }
  return null;
}

// ─── Security: Pure-Node Zip Reader with Anti-ZipBomb Cap ────────────────────
function extractImagesFromZip(zipBuf) {
  // Find End of Central Directory (0x06054b50)
  let eocdOffset = -1;
  for (let i = zipBuf.length - 22; i >= Math.max(0, zipBuf.length - 65558); i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error("ไฟล์ ZIP ไม่สมบูรณ์");

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  const entries = [];
  const skipped = [];

  let ptr = cdOffset;
  for (let idx = 0; idx < totalEntries && ptr + 46 <= eocdOffset; idx++) {
    if (zipBuf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = zipBuf.readUInt16LE(ptr + 10);
    const compSize = zipBuf.readUInt32LE(ptr + 20);
    const uncompSize = zipBuf.readUInt32LE(ptr + 24);
    const nameLen = zipBuf.readUInt16LE(ptr + 28);
    const extraLen = zipBuf.readUInt16LE(ptr + 30);
    const commentLen = zipBuf.readUInt16LE(ptr + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(ptr + 42);
    const rawName = zipBuf.subarray(ptr + 46, ptr + 46 + nameLen).toString("utf8");
    ptr += 46 + nameLen + extraLen + commentLen;

    const baseName = rawName.split("/").pop() || "";
    if (!baseName || rawName.endsWith("/") || !/\.(png|gif|jpe?g|webp)$/i.test(baseName)) {
      continue;
    }

    const emojiName = baseName.replace(/\.[^.]+$/, "");
    if (uncompSize > MAX_EMOJI_BYTES) {
      skipped.push(`${emojiName} (เกิน 256 KB)`);
      continue;
    }
    if (entries.length >= MAX_BATCH_COUNT) {
      skipped.push(`${emojiName} (เกินโควตา ${MAX_BATCH_COUNT} ตัว/รอบ)`);
      continue;
    }

    if (localHeaderOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      skipped.push(`${emojiName} (header เสียหาย)`);
      continue;
    }
    const lhNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const compData = zipBuf.subarray(dataStart, dataStart + compSize);

    let fileBuf;
    try {
      if (method === 0) {
        fileBuf = compData;
      } else if (method === 8) {
        fileBuf = zlib.inflateRawSync(compData, { maxOutputLength: MAX_EMOJI_BYTES });
      } else {
        skipped.push(`${emojiName} (compression ไม่รองรับ)`);
        continue;
      }
    } catch {
      skipped.push(`${emojiName} (ขนาดไฟล์จริงเกิน 256 KB หรือไฟล์เสีย)`);
      continue;
    }

    if (fileBuf.length > MAX_EMOJI_BYTES) {
      skipped.push(`${emojiName} (เกิน 256 KB)`);
      continue;
    }
    const imgType = detectImageType(fileBuf);
    if (!imgType) {
      skipped.push(`${emojiName} (ไม่ใช่ไฟล์รูปภาพที่ถูกต้อง)`);
      continue;
    }

    entries.push({ name: emojiName, buffer: fileBuf, animated: imgType.animated });
  }

  return { entries, skipped };
}

function sanitizeEmojiName(raw, existingNamesSet) {
  let base = String(raw || "emoji")
    .replace(/[^a-zA-Z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  if (base.length < 2) base = `em_${base || "bear"}`.slice(0, 32);

  let candidate = base;
  let n = 2;
  while (existingNamesSet.has(candidate.toLowerCase())) {
    const suffix = `_${n++}`;
    candidate = `${base.slice(0, 32 - suffix.length)}${suffix}`;
  }
  existingNamesSet.add(candidate.toLowerCase());
  return candidate;
}

// ─── UI Builders (Component V2) ──────────────────────────────────────────────
function buildHomePayload(guild, sessionId) {
  const slots = getEmojiSlotsInfo(guild);
  return {
    flags: FLAG_V2 | MessageFlags.Ephemeral,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content:
              `## 🛡️︲__\` 𝖤𝗆𝗈𝗃𝗂 𝖬𝖺𝗇𝖺𝗀𝖾𝗋 ₊ จัดการอิโมจิเซิร์ฟเวอร์ \`__\n` +
              `-# เฉพาะทีมงานที่มีสิทธิ์ในเซิร์ฟเวอร์ **${guild.name}** (Boost Level ${slots.tier})\n\n` +
              `- 🖼️ **ภาพนิ่ง (Static):** ใช้แล้ว **${slots.staticUsed}/${slots.maxPerType}** (ว่าง **${slots.staticFree}**)\n` +
              `- ✨ **ภาพเคลื่อนไหว (GIF):** ใช้แล้ว **${slots.animatedUsed}/${slots.maxPerType}** (ว่าง **${slots.animatedFree}**)\n` +
              `- 🔒 **ความปลอดภัย:** ตรวจ URL Allowlist, Magic Bytes, จำกัด ≤ 256 KB, หน่วง 1.8 วิ/ตัว และบันทึก Audit Log ทุกครั้ง`,
          },
          { type: 14, spacing: 2, divider: true },
          {
            type: 1,
            components: [
              {
                type: 2,
                style: 1,
                custom_id: `bc_emoji_open_link_modal:${sessionId}`,
                label: "แอดจากลิงก์ / emoji.gg",
                emoji: { name: "🔗" },
              },
              {
                type: 2,
                style: 3,
                custom_id: `bc_emoji_open_copy_modal:${sessionId}`,
                label: "คัดลอกอิโมจิ (<:name:id>)",
                emoji: { name: "📋" },
              },
              {
                type: 2,
                style: 4,
                custom_id: `bc_emoji_open_delete:${sessionId}`,
                label: "ลบอิโมจิเซิร์ฟเวอร์",
                emoji: { name: "🗑️" },
                disabled: slots.all.length === 0,
              },
            ],
          },
        ],
      },
    ],
  };
}

function buildDeleteBrowserPayload(guild, sessionId, session, includeEmoji = true) {
  const allEmojis = Array.from(guild.emojis.cache.values()).sort((a, b) => a.name.localeCompare(b.name));
  const query = (session.search || "").trim().toLowerCase();
  const filtered = query ? allEmojis.filter((e) => e.name.toLowerCase().includes(query)) : allEmojis;

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.max(1, Math.min(totalPages, session.page || 1));
  session.page = page;

  const slice = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const containerComponents = [
    {
      type: 10,
      content:
        `## 🗑️︲__\` เลือกอิโมจิที่ต้องการลบ \`__ (หน้า ${page}/${totalPages})\n` +
        (query ? `- 🔍 กำลังกรองคำว่า: \`${query}\` (พบ **${filtered.length}** ตัว)\n` : `- อิโมจิทั้งหมดในเซิร์ฟเวอร์: **${filtered.length}** ตัว\n`) +
        `-# เลือกจากเมนูด้านล่าง (สูงสุด ${PAGE_SIZE} ตัว/หน้า) แล้วระบบจะให้ยืนยันอีกครั้งก่อนลบถาวรค่ะ`,
    },
    { type: 14, spacing: 1, divider: true },
  ];

  if (slice.length === 0) {
    containerComponents.push({
      type: 10,
      content: "> ⚠️ ไม่พบอิโมจิที่ตรงกับคำค้นหาค่ะ กดปุ่ม **ค้นหา / ข้ามหน้า** เพื่อล้างคำค้นได้นะคะ",
    });
  } else {
    // แตก Select Menu สูงสุด 2 แถว (แถวละ 25 ตัว = 50 ตัว/หน้า)
    for (let rowIdx = 0; rowIdx < 2; rowIdx++) {
      const chunk = slice.slice(rowIdx * 25, (rowIdx + 1) * 25);
      if (chunk.length === 0) break;
      const startNum = (page - 1) * PAGE_SIZE + rowIdx * 25 + 1;
      const endNum = startNum + chunk.length - 1;
      containerComponents.push({
        type: 1,
        components: [
          {
            type: 3,
            custom_id: `bc_emoji_del_select:${sessionId}:${rowIdx}`,
            placeholder: `เลือกอิโมจิชุดที่ ${rowIdx + 1} (ลำดับ ${startNum}–${endNum})`,
            min_values: 1,
            max_values: chunk.length,
            options: chunk.map((e) => {
              const baseDesc = e.animated ? "GIF (Animated)" : "ภาพนิ่ง (Static)";
              const option = {
                label: `:${e.name}:`.slice(0, 100),
                value: e.id,
                description: e.available === false ? `${baseDesc} • ไม่พร้อมใช้งาน` : baseDesc,
              };
              if (includeEmoji && e.available !== false && e.id && e.name) {
                option.emoji = { id: e.id, name: e.name, animated: Boolean(e.animated) };
              }
              return option;
            }),
          },
        ],
      });
    }
  }

  containerComponents.push({
    type: 1,
    components: [
      {
        type: 2,
        style: 2,
        custom_id: `bc_emoji_del_prev:${sessionId}`,
        label: "◀️ ก่อนหน้า",
        disabled: page <= 1,
      },
      {
        type: 2,
        style: 1,
        custom_id: `bc_emoji_del_search:${sessionId}`,
        label: "🔍 ค้นหา / ข้ามหน้า",
      },
      {
        type: 2,
        style: 2,
        custom_id: `bc_emoji_del_next:${sessionId}`,
        label: "ถัดไป ▶️",
        disabled: page >= totalPages,
      },
      {
        type: 2,
        style: 2,
        custom_id: `bc_emoji_home:${sessionId}`,
        label: "🏠 หน้าหลัก",
      },
    ],
  });

  return {
    flags: FLAG_V2 | MessageFlags.Ephemeral,
    components: [{ type: 17, components: containerComponents }],
  };
}

async function updateDeleteBrowser(interaction, sessionId, session, useEditReply = false) {
  const send = (payload) =>
    useEditReply ? interaction.editReply(payload) : interaction.update(payload);

  try {
    return await send(buildDeleteBrowserPayload(interaction.guild, sessionId, session, true));
  } catch (err) {
    if (err?.code === 50035) {
      const fallbackPayload = buildDeleteBrowserPayload(interaction.guild, sessionId, session, false);
      return useEditReply ? safeEditReply(interaction, fallbackPayload) : interaction.update(fallbackPayload);
    }
    throw err;
  }
}

// ─── Batch Executor (Add & Delete) ───────────────────────────────────────────
async function runBatchCreate(interaction, guild, items, preSkipped = []) {
  if (activeGuildOps.has(guild.id)) {
    return safeFollowUp(interaction, {
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [{ type: 17, components: [{ type: 10, content: "⏳ มีงานจัดการอิโมจิกำลังทำงานอยู่ กรุณารอสักครู่ค่ะ" }] }],
    });
  }

  const slots = getEmojiSlotsInfo(guild);
  const needStatic = items.filter((x) => !x.animated).length;
  const needAnim = items.filter((x) => x.animated).length;

  if (needStatic > slots.staticFree || needAnim > slots.animatedFree) {
    return safeEditReply(interaction, {
      flags: FLAG_V2,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content:
                `## ⚠️︲ช่องอิโมจิในเซิร์ฟเวอร์ไม่พอค่ะ\n` +
                `- ต้องการเพิ่ม: ภาพนิ่ง **${needStatic}** ตัว, GIF **${needAnim}** ตัว\n` +
                `- ช่องว่างคงเหลือ: ภาพนิ่ง **${slots.staticFree}** ช่อง, GIF **${slots.animatedFree}** ช่อง\n` +
                `-# กรุณาลบอิโมจิเก่าออกก่อนแล้วลองใหม่อีกครั้งนะคะ`,
            },
          ],
        },
      ],
    });
  }

  activeGuildOps.add(guild.id);
  const existingNames = new Set(slots.all.map((e) => e.name.toLowerCase()));
  const created = [];
  const skipped = [...preSkipped];
  let rateLimited = false;

  try {
    for (let i = 0; i < items.length; i++) {
      const entry = items[i];
      const safeName = sanitizeEmojiName(entry.name, existingNames);
      try {
        const createdEmoji = await guild.emojis.create({
          attachment: entry.buffer,
          name: safeName,
          reason: `Emoji Manager by ${interaction.user.tag} (${interaction.user.id})`,
        });
        created.push(`${createdEmoji.toString()} \`:${createdEmoji.name}:\``);
      } catch (err) {
        if (err?.status === 429 || err?.code === 429) {
          rateLimited = true;
          skipped.push(`${safeName} (หยุดทันที: Discord Rate Limit 429)`);
          break;
        }
        skipped.push(`${safeName} (${err.message})`);
      }
      if (i < items.length - 1) await sleep(PACE_DELAY_MS);
    }
  } finally {
    activeGuildOps.delete(guild.id);
  }

  const lines = [
    `## ${rateLimited ? "⚠️" : "✅"}︲__\` สรุปผลการเพิ่มอิโมจิ \`__`,
    `- สำเร็จ: **${created.length}** ตัว${created.length ? `\n  ${created.slice(0, 25).join(" ")}${created.length > 25 ? ` ... (+${created.length - 25})` : ""}` : ""}`,
  ];
  if (skipped.length > 0) {
    lines.push(`- ข้าม / ไม่สำเร็จ (**${skipped.length}** รายการ):\n  • ${skipped.slice(0, 12).join("\n  • ")}`);
  }

  return safeEditReply(interaction, {
    flags: FLAG_V2,
    components: [{ type: 17, components: [{ type: 10, content: lines.join("\n\n") }] }],
  });
}

// ─── Source Resolvers (emoji.gg / Discord CDN / <:name:id>) ─────────────────
async function resolveFromLinkInput(rawInput) {
  const urlStr = validateSafeUrl(rawInput);
  const parsed = new URL(urlStr);
  const host = parsed.hostname.toLowerCase();

  // 1. emoji.gg Pack URL: https://emoji.gg/pack/<slug>
  if ((host === "emoji.gg" || host === "www.emoji.gg") && parsed.pathname.startsWith("/pack/")) {
    const slug = parsed.pathname.split("/").filter(Boolean)[1] || "";
    const packsBuf = await fetchWithCap("https://emoji.gg/api/packs", MAX_ZIP_BYTES, 15000);
    const packs = JSON.parse(packsBuf.toString("utf8"));
    const matched = Array.isArray(packs)
      ? packs.find((p) => String(p.slug || "").toLowerCase() === slug.toLowerCase() || String(p.id) === slug)
      : null;
    if (!matched || !matched.download) {
      throw new Error("ไม่พบแพ็กอิโมจินี้ในระบบ API ของ emoji.gg");
    }
    const zipBuf = await fetchWithCap(matched.download, MAX_ZIP_BYTES, 20000);
    const { entries, skipped } = extractImagesFromZip(zipBuf);
    if (entries.length === 0) {
      throw new Error("ไม่พบไฟล์อิโมจิที่ขนาดไม่เกิน 256 KB ในแพ็กนี้");
    }
    return { items: entries, skipped };
  }

  // 2. emoji.gg single emoji page: https://emoji.gg/emoji/<slug>
  if ((host === "emoji.gg" || host === "www.emoji.gg") && parsed.pathname.startsWith("/emoji/")) {
    const slug = parsed.pathname.split("/").filter(Boolean)[1] || "";
    const listBuf = await fetchWithCap("https://emoji.gg/api", MAX_ZIP_BYTES, 15000);
    const list = JSON.parse(listBuf.toString("utf8"));
    const matched = Array.isArray(list)
      ? list.find((e) => String(e.slug || "").toLowerCase() === slug.toLowerCase() || String(e.id) === slug)
      : null;
    if (!matched || !matched.image) {
      throw new Error("ไม่พบอิโมจินี้ในระบบ API ของ emoji.gg");
    }
    const imgBuf = await fetchWithCap(matched.image, MAX_EMOJI_BYTES);
    const imgType = detectImageType(imgBuf);
    if (!imgType) throw new Error("ไฟล์ไม่ใช่รูปภาพที่ถูกต้อง");
    return { items: [{ name: matched.title || slug, buffer: imgBuf, animated: imgType.animated }], skipped: [] };
  }

  // 3. Direct image URL (cdn.discordapp.com / media.discordapp.net / cdn.emoji.gg)
  const imgBuf = await fetchWithCap(urlStr, MAX_EMOJI_BYTES);
  const imgType = detectImageType(imgBuf);
  if (!imgType) throw new Error("ลิงก์นี้ไม่ใช่ไฟล์รูปภาพ PNG/GIF/JPEG/WEBP ที่ถูกต้อง");
  const fileBase = (parsed.pathname.split("/").pop() || "emoji").replace(/\.[^.]+$/, "");
  return { items: [{ name: fileBase, buffer: imgBuf, animated: imgType.animated }], skipped: [] };
}

// ─── Feature Setup & Routing ─────────────────────────────────────────────────
function setupEmojiManager() {
  // /อิโมจิ
  registerCommand("อิโมจิ", async (interaction) => {
    cleanupSessions();
    const auth = isAuthorized(interaction);
    if (!auth.ok) {
      return interaction.reply({ content: `⛔ ${auth.reason}`, flags: MessageFlags.Ephemeral });
    }
    const botMember = interaction.guild.members.me || (await interaction.guild.members.fetchMe().catch(() => null));
    if (!botMember?.permissions?.has(PermissionFlagsBits.ManageEmojisAndStickers)) {
      return interaction.reply({
        content: "❌ บอทยังไม่มีสิทธิ์ **Manage Expressions (จัดการอิโมจิ)** ในเซิร์ฟเวอร์นี้ค่ะ",
        flags: MessageFlags.Ephemeral,
      });
    }

    const sessionId = `${interaction.user.id}_${Date.now()}`;
    sessions.set(sessionId, {
      userId: interaction.user.id,
      guildId: interaction.guildId,
      page: 1,
      search: "",
      pendingDeleteIds: [],
      updatedAt: Date.now(),
    });

    return interaction.reply(buildHomePayload(interaction.guild, sessionId));
  });

  // Buttons
  registerButton("bc_emoji_", async (interaction) => {
    cleanupSessions();
    const auth = isAuthorized(interaction);
    if (!auth.ok) return interaction.reply({ content: `⛔ ${auth.reason}`, flags: MessageFlags.Ephemeral });

    const parts = interaction.customId.split(":");
    const action = parts[0];
    const sessionId = parts[1];
    const session = sessions.get(sessionId);
    if (!session || session.userId !== interaction.user.id || session.guildId !== interaction.guildId) {
      return interaction.reply({
        content: "⏳ เซสชันหมดอายุหรือไม่ใช่ผู้เปิดคำสั่งค่ะ กรุณาพิมพ์ `/อิโมจิ` ใหม่นะคะ",
        flags: MessageFlags.Ephemeral,
      });
    }
    session.updatedAt = Date.now();

    if (action === "bc_emoji_home") {
      return interaction.update(buildHomePayload(interaction.guild, sessionId));
    }

    if (action === "bc_emoji_open_link_modal") {
      const modal = new ModalBuilder()
        .setCustomId(`bc_emoji_modal_link:${sessionId}`)
        .setTitle("แอดอิโมจิจากลิงก์ / emoji.gg");
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("emoji_url")
            .setLabel("วางลิงก์จาก emoji.gg หรือ cdn.discordapp.com")
            .setPlaceholder("เช่น https://emoji.gg/pack/bear หรือ https://cdn.discordapp.com/emojis/123.png")
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }

    if (action === "bc_emoji_open_copy_modal") {
      const modal = new ModalBuilder()
        .setCustomId(`bc_emoji_modal_copy:${sessionId}`)
        .setTitle("คัดลอกอิโมจิเข้าเซิร์ฟเวอร์ (สูงสุด 30 ตัว)");
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("emoji_tags")
            .setLabel("วางอิโมจิที่ต้องการคัดลอก (คั่นด้วยเว้นวรรค/ขึ้นบรรทัด)")
            .setPlaceholder("เช่น <:bear:1234567890> <a:fire:9876543210>")
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
        )
      );
      return interaction.showModal(modal);
    }

    if (action === "bc_emoji_open_delete") {
      if (!(await safeDeferUpdate(interaction))) return;
      await interaction.guild.emojis.fetch().catch(() => {});
      session.page = 1;
      session.search = "";
      return updateDeleteBrowser(interaction, sessionId, session, true);
    }

    if (action === "bc_emoji_del_prev") {
      session.page = Math.max(1, (session.page || 1) - 1);
      return updateDeleteBrowser(interaction, sessionId, session, false);
    }

    if (action === "bc_emoji_del_next") {
      session.page = (session.page || 1) + 1;
      return updateDeleteBrowser(interaction, sessionId, session, false);
    }

    if (action === "bc_emoji_del_search") {
      const modal = new ModalBuilder()
        .setCustomId(`bc_emoji_modal_del_filter:${sessionId}`)
        .setTitle("ค้นหาชื่ออิโมจิ / ข้ามหน้า");
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("search_text")
            .setLabel("ค้นหาจากชื่ออิโมจิ (เว้นว่างเพื่อดูทั้งหมด)")
            .setValue(session.search || "")
            .setRequired(false)
            .setStyle(TextInputStyle.Short)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("page_num")
            .setLabel("เลขหน้าที่ต้องการข้ามไป (เช่น 1, 2, 3)")
            .setValue(String(session.page || 1))
            .setRequired(false)
            .setStyle(TextInputStyle.Short)
        )
      );
      return interaction.showModal(modal);
    }

    if (action === "bc_emoji_del_confirm") {
      if (!(await safeDeferUpdate(interaction))) return;
      const ids = Array.isArray(session.pendingDeleteIds) ? session.pendingDeleteIds.slice(0, MAX_BATCH_COUNT) : [];
      if (ids.length === 0) {
        return updateDeleteBrowser(interaction, sessionId, session, true);
      }
      if (activeGuildOps.has(interaction.guildId)) {
        return safeFollowUp(interaction, { content: "⏳ มีงานจัดการอิโมจิกำลังทำงานอยู่ค่ะ", flags: MessageFlags.Ephemeral });
      }

      activeGuildOps.add(interaction.guildId);
      const deletedNames = [];
      const failed = [];
      try {
        for (let i = 0; i < ids.length; i++) {
          const emojiObj = interaction.guild.emojis.cache.get(ids[i]);
          if (!emojiObj) continue;
          const label = `:${emojiObj.name}:`;
          try {
            await emojiObj.delete(`Emoji Manager by ${interaction.user.tag} (${interaction.user.id})`);
            deletedNames.push(label);
          } catch (err) {
            if (err?.status === 429 || err?.code === 429) {
              failed.push(`${label} (หยุดทันที: Rate Limit 429)`);
              break;
            }
            failed.push(`${label} (${err.message})`);
          }
          if (i < ids.length - 1) await sleep(PACE_DELAY_MS);
        }
      } finally {
        activeGuildOps.delete(interaction.guildId);
        session.pendingDeleteIds = [];
      }

      return safeEditReply(interaction, {
        flags: FLAG_V2,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content:
                  `## 🗑️︲__\` ลบอิโมจิเรียบร้อยแล้ว \`__\n` +
                  `- ลบสำเร็จ: **${deletedNames.length}** ตัว (${deletedNames.join(", ") || "-"})\n` +
                  (failed.length ? `- ไม่สำเร็จ (**${failed.length}**): ${failed.join(", ")}` : ""),
              },
              { type: 14, spacing: 1, divider: false },
              {
                type: 1,
                components: [{ type: 2, style: 2, custom_id: `bc_emoji_home:${sessionId}`, label: "🏠 กลับหน้าหลัก" }],
              },
            ],
          },
        ],
      });
    }
  });

  // Select Menus (Multi-Select Delete -> Step 2 Confirmation)
  registerSelectMenu("bc_emoji_del_select:", async (interaction) => {
    cleanupSessions();
    const auth = isAuthorized(interaction);
    if (!auth.ok) return interaction.reply({ content: `⛔ ${auth.reason}`, flags: MessageFlags.Ephemeral });

    const [, sessionId] = interaction.customId.split(":");
    const session = sessions.get(sessionId);
    if (!session || session.userId !== interaction.user.id || session.guildId !== interaction.guildId) {
      return interaction.reply({ content: "⏳ เซสชันหมดอายุค่ะ กรุณาพิมพ์ `/อิโมจิ` ใหม่", flags: MessageFlags.Ephemeral });
    }
    session.updatedAt = Date.now();

    const pickedIds = (interaction.values || []).slice(0, MAX_BATCH_COUNT);
    session.pendingDeleteIds = pickedIds;
    const previewList = pickedIds
      .map((id) => interaction.guild.emojis.cache.get(id))
      .filter(Boolean)
      .map((e) => `${e.toString()} \`:${e.name}:\``)
      .join(" ");

    return interaction.update({
      flags: FLAG_V2 | MessageFlags.Ephemeral,
      components: [
        {
          type: 17,
          components: [
            {
              type: 10,
              content:
                `## ⚠️︲__\` ยืนยันการลบอิโมจิถาวร (${pickedIds.length} ตัว) \`__\n` +
                `${previewList}\n\n` +
                `-# เมื่อลบแล้วไม่สามารถกู้คืนได้ กรุณาตรวจสอบให้แน่ใจก่อนกดยืนยันค่ะ`,
            },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 4,
                  custom_id: `bc_emoji_del_confirm:${sessionId}`,
                  label: `✅ ยืนยันลบถาวร (${pickedIds.length} ตัว)`,
                },
                {
                  type: 2,
                  style: 2,
                  custom_id: `bc_emoji_open_delete:${sessionId}`,
                  label: "❌ ยกเลิก / เลือกใหม่",
                },
              ],
            },
          ],
        },
      ],
    });
  });

  // Modals
  registerModal("bc_emoji_modal_", async (interaction) => {
    cleanupSessions();
    const auth = isAuthorized(interaction);
    if (!auth.ok) return interaction.reply({ content: `⛔ ${auth.reason}`, flags: MessageFlags.Ephemeral });

    const [action, sessionId] = interaction.customId.split(":");
    const session = sessions.get(sessionId);
    if (!session || session.userId !== interaction.user.id || session.guildId !== interaction.guildId) {
      return interaction.reply({ content: "⏳ เซสชันหมดอายุค่ะ กรุณาพิมพ์ `/อิโมจิ` ใหม่", flags: MessageFlags.Ephemeral });
    }
    session.updatedAt = Date.now();

    if (action === "bc_emoji_modal_del_filter") {
      const search = interaction.fields.getTextInputValue("search_text")?.trim() || "";
      const pageRaw = interaction.fields.getTextInputValue("page_num")?.trim() || "1";
      session.search = search;
      session.page = /^\d+$/.test(pageRaw) ? Math.max(1, parseInt(pageRaw, 10)) : 1;
      return updateDeleteBrowser(interaction, sessionId, session, false);
    }

    if (action === "bc_emoji_modal_link") {
      const rawUrl = interaction.fields.getTextInputValue("emoji_url")?.trim() || "";
      if (!(await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: true }))) return;
      try {
        const { items, skipped } = await resolveFromLinkInput(rawUrl);
        return await runBatchCreate(interaction, interaction.guild, items, skipped);
      } catch (err) {
        return safeEditReply(interaction, {
          flags: FLAG_V2,
          components: [{ type: 17, components: [{ type: 10, content: `❌ ไม่สามารถดึงข้อมูลจากลิงก์นี้ได้: ${err.message}` }] }],
        });
      }
    }

    if (action === "bc_emoji_modal_copy") {
      const rawTags = interaction.fields.getTextInputValue("emoji_tags") || "";
      const matches = [...rawTags.matchAll(/<(a)?:([a-zA-Z0-9_]+):(\d+)>/g)];
      if (matches.length === 0) {
        return interaction.reply({
          content: "⚠️ ไม่พบรูปแบบอิโมจิ `<:name:id>` หรือ `<a:name:id>` ในข้อความค่ะ",
          flags: MessageFlags.Ephemeral,
        });
      }

      if (!(await safeDeferReply(interaction, { flags: FLAG_V2, ephemeral: true }))) return;

      const items = [];
      const skipped = [];
      const seenIds = new Set();
      for (const m of matches) {
        const isAnim = Boolean(m[1]);
        const name = m[2];
        const id = m[3];
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        if (items.length >= MAX_BATCH_COUNT) {
          skipped.push(`${name} (เกินโควตา ${MAX_BATCH_COUNT} ตัว/รอบ)`);
          continue;
        }
        const cdnUrl = `https://cdn.discordapp.com/emojis/${id}.${isAnim ? "gif" : "png"}?size=128&quality=lossless`;
        try {
          const buf = await fetchWithCap(cdnUrl, MAX_EMOJI_BYTES);
          const imgType = detectImageType(buf);
          if (!imgType) {
            skipped.push(`${name} (ไฟล์ไม่ถูกต้อง)`);
            continue;
          }
          items.push({ name, buffer: buf, animated: imgType.animated });
        } catch (err) {
          skipped.push(`${name} (${err.message})`);
        }
      }

      if (items.length === 0) {
        return safeEditReply(interaction, {
          flags: FLAG_V2,
          components: [{ type: 17, components: [{ type: 10, content: `❌ ไม่มีอิโมจิที่แอดได้ค่ะ:\n• ${skipped.join("\n• ")}` }] }],
        });
      }
      return await runBatchCreate(interaction, interaction.guild, items, skipped);
    }
  });
}

module.exports = { setupEmojiManager };
