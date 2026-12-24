// src/features/minigames/minigames.js — ระบบมินิเกม 10 เกม พร้อมการตอบสนอง Component V2 & State Persistence

const { createClient } = require('@supabase/supabase-js');
const { MessageFlags, AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const googleTTS = require('google-tts-api');
const sharedConfig = require('../../sharedSettings.json');
const { addPointsWithCap, deductPoints } = require('../../utils/pointManager');
const { getNextQuestion, maskWord, scrambleWord, normalizeThaiProvinceName } = require('./questionBank');
const { createTextImageBuffer, createSentenceBuilderImageBuffer, createColorMixImageBuffer } = require('./canvasGenerator');
const {
  GAME_TYPES,
  GAME_TYPE_MAP,
  TRANSITION_MIN_MS,
} = require('../../shared/minigames/concurrencyGuard');
const { setupResetTop } = require('./resetTop');
const { processTriggerEvent } = require('../dailyQuest/questEngine');
const { withTransientRetry, formatInteractionContext } = require('../../../utils/discordSafety');

const FLAG_V2 = MessageFlags.IsComponentsV2 || 32768;
const FLAG_EPHEMERAL = MessageFlags.Ephemeral || 64;
const CHECKMARK_EMOJI_ID = '1358584609087946867';
const VIP_MINIGAME_ROLE_ID = '1383998275711012956';

/**
 * ตรวจสอบว่าผู้เล่นมียศ VIP Moon Gem (แต้มมินิเกม x2) หรือไม่
 * @param {object} member Discord GuildMember
 * @returns {boolean}
 */
function hasVipMinigameRole(member) {
  if (!member || !member.roles) return false;
  if (Array.isArray(member.roles)) {
    return member.roles.includes(VIP_MINIGAME_ROLE_ID);
  }
  if (member.roles.cache && typeof member.roles.cache.has === 'function') {
    return member.roles.cache.has(VIP_MINIGAME_ROLE_ID);
  }
  return false;
}

// Mapping Game IDs to Channel IDs and Game Names
const GAME_CHANNELS = {
  1: { id: '1534437994327572510', name: 'เติมคำศัพท์ (ไทย)' },
  2: { id: '1534453700188176506', name: 'เติมคำศัพท์ (อังกฤษ)' },
  3: { id: '1534454001532272730', name: 'สุ่มโจทย์คณิตฯ' },
  4: { id: '1534458749782200390', name: 'ทายคำจากคำใบ้' },
  5: { id: '1544201307894587472', name: 'ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ)' },
  6: { id: '1534469630234726431', name: 'พิมพ์คำต่อไปนี้ (ไทย)' },
  7: { id: '1534469708517085315', name: 'พิมพ์คำต่อไปนี้ (อังกฤษ)' },
  8: { id: '1534647461262393435', name: 'ทายคำแปลภาษาอังกฤษ' },
  9: { id: '1534647589121818795', name: 'ทายคำแปลภาษาไทย' },
  10: { id: '1536934025187295232', name: 'เกมต่อคำ' },
  11: { id: '1544201245974073405', name: 'ฟังเสียงแล้วพิมพ์ตอบ (ไทย)' },
  12: { id: '1536934867256868885', name: 'จริงหรือเท็จ' },
  13: { id: process.env.GAME_13_CHANNEL_ID || '1524123413122125964', name: 'เรียงประโยคภาษาอังกฤษ' },
  15: { id: process.env.GAME_15_CHANNEL_ID || '', name: 'ทายธงประเทศ' },
  16: { id: process.env.GAME_16_CHANNEL_ID || '', name: 'นับจำนวนอีโมจิ' },
  17: { id: process.env.GAME_17_CHANNEL_ID || '', name: 'แก้สมการ & ลำดับคณิต' },
  18: { id: process.env.GAME_18_CHANNEL_ID || '', name: 'สำนวนไทย & สุภาษิต' },
  19: { id: process.env.GAME_19_CHANNEL_ID || '', name: 'ทายจังหวัดไทย' },
  20: { id: process.env.GAME_20_CHANNEL_ID || '', name: 'ทายสีจากการผสม' }
};

// Memory cache for active game session per channel ID
const activeSessions = new Map();
// Memory cache for tracking per-user sentence builder progress in Game 13
const userSentenceProgress = new Map();
// Lock per channel ID during win processing & question generation to prevent race conditions
const processingChannels = new Set();
const channelSkipCooldowns = new Map();
const MAIN_SKIP_COST = 10;
// Memory cache for TTS audio MP3 buffers per word (Instant 0ms retrieval & rate-limit prevention)
const audioBufferCache = new Map();

// ── Hybrid Anti-Multiplatform Concurrency Guard (นำเข้าจาก src/shared/minigames/concurrencyGuard.js) ──

// เก็บประวัติการเล่นล่าสุดของผู้ใช้ (userId -> { channelId, gameId, timestamp })
const userLastMinigameAction = new Map();
// ล็อกกันการยิงคำตอบซ้อนกันในระดับ millisecond เดียวกัน (In-Flight Concurrency Mutex)
const userInFlightProcessing = new Set();
// เก็บสถานะคูลดาวน์เมื่อตอบผิดของผู้เล่น (Global Scope Per User: userId -> expireTimestamp)
const userWrongCooldowns = new Map();
const WRONG_COOLDOWN_MS = 10 * 1000; // บอทหลักล็อคคูลดาวน์ 10 วินาที

/**
 * ตรวจสอบว่าผู้เล่นกำลังติดคูลดาวน์จากการตอบผิดหรือไม่ (Global Scope)
 * @param {string} userId Discord User ID
 * @returns {{ inCooldown: boolean, expireTs: number }}
 */
function checkUserWrongCooldown(userId) {
  const expire = userWrongCooldowns.get(userId);
  if (expire && expire > Date.now()) {
    return { inCooldown: true, expireTs: Math.ceil(expire / 1000) };
  }
  if (expire) {
    userWrongCooldowns.delete(userId);
  }
  return { inCooldown: false, expireTs: 0 };
}

/**
 * สร้าง Component V2 เมื่อผู้เล่นตอบผิดและถูกหักแต้ม (บอทหลัก)
 * @param {string} userId
 * @param {number} penalty
 * @param {number} expireTimestamp
 * @returns {object}
 */
function buildMainBotPenaltyPayload(userId, penalty, expireTimestamp) {
  const endTs = expireTimestamp || Math.ceil((Date.now() + WRONG_COOLDOWN_MS) / 1000);
  return {
    flags: FLAG_V2,
    components: [
      {
        type: 17,
        components: [
          {
            type: 10,
            content: `## <:warning_1:1562067612135981217> <@${userId}> ตอบไม่ถูก โดนหัก <:strawberryv2:1520439075100688614> **-${penalty}** ติดคูลดาวน์ <t:${endTs}:R>`
          },
          {
            type: 14,
            spacing: 2,
            divider: true
          },
          {
            type: 10,
            content: "-# เวลาเธอตอบผิดจะติดดูลดาวน์ทุกเกม เพื่อป้องกันการสลับห้องสแปม"
          }
        ]
      }
    ]
  };
}

/**
 * บันทึก Log ข้อผิดพลาดของ Interaction พร้อม Context (Server/Channel/User)
 */
function logInteractionError(context, err, interaction = null) {
  if (!err) return;
  const code = err.code ?? err.rawError?.code;
  if (code === 10062 || code === 40060 || code === 10008) return;
  const ctx = interaction ? ` ${formatInteractionContext(interaction)}` : '';
  console.error(`[minigames] ${context}${ctx}:`, err.message || err);
}

/**
 * ตอบกลับหรืออัปเดตข้อความ Ephemeral อย่างปลอดภัย (ถอด flags ออกเมื่อเป็นการ update และ retry อัตโนมัติเมื่อ Discord 503)
 */
async function respondEphemeralSafe(interaction, payload, isUpdate = false) {
  if (isUpdate) {
    const { flags, ...cleanPayload } = payload;
    return withTransientRetry(() => interaction.update(cleanPayload)).catch((err) =>
      logInteractionError('interaction.update failed', err, interaction)
    );
  }
  const replyFlags = payload.flags ? (payload.flags | FLAG_EPHEMERAL) : FLAG_EPHEMERAL;
  return withTransientRetry(() => interaction.reply({ ...payload, flags: replyFlags })).catch((err) =>
    logInteractionError('interaction.reply failed', err, interaction)
  );
}

// ล้างข้อมูลผู้เล่นที่ไม่มีกิจกรรมเกิน 1 นาที เพื่อไม่ให้กินหน่วยความจำ
setInterval(() => {
  const now = Date.now();
  for (const [uid, record] of userLastMinigameAction.entries()) {
    if (now - record.timestamp > 60000) {
      userLastMinigameAction.delete(uid);
    }
  }
}, 5 * 60 * 1000);

/**
 * ตรวจสอบความสมเหตุสมผลของการสลับห้องเล่นมินิเกม (Cross-Channel Feasibility Guard)
 * @param {string} userId Discord User ID
 * @param {string} targetChannelId Channel ID ที่กำลังตอบ
 * @param {number} targetGameId Game ID ที่กำลังตอบ
 * @returns {{ allowed: boolean, reason?: string, elapsed?: number, requiredMs?: number, fromGameId?: number, toGameId?: number }}
 */
function checkCrossChannelFeasibility(userId, targetChannelId, targetGameId) {
  // 1. In-Flight Mutex: ถ้าผู้เล่นคนนี้กำลังมี request ชนะ/ประมวลผลแต้มค้างอยู่ในระบบ ห้ามยิงคำตอบซ้อน
  if (userInFlightProcessing.has(userId)) {
    return {
      allowed: false,
      reason: 'IN_FLIGHT_CONFLICT',
    };
  }

  const lastAction = userLastMinigameAction.get(userId);
  if (!lastAction) {
    return { allowed: true };
  }

  // 2. ถ้าเล่นในห้องเดิม (Same Channel) อนุญาตให้เล่นต่อได้อิสระ ไม่จำกัดเวลาสลับห้อง
  if (lastAction.channelId === targetChannelId) {
    return { allowed: true };
  }

  // 3. ถ้าสลับข้ามห้อง (Cross Channel) ตรวจสอบเวลาขั้นต่ำตามประเภทเกมปลายทาง
  const now = Date.now();
  const elapsed = now - lastAction.timestamp;
  const targetGameType = GAME_TYPE_MAP[targetGameId] || GAME_TYPES.TEXT;
  const requiredMs = TRANSITION_MIN_MS[targetGameType] || 2000;

  if (elapsed < requiredMs) {
    return {
      allowed: false,
      reason: 'CROSS_CHANNEL_TOO_FAST',
      elapsed,
      requiredMs,
      fromGameId: lastAction.gameId,
      toGameId: targetGameId,
    };
  }

  return { allowed: true };
}

/**
 * บันทึกการกระทำล่าสุดของผู้เล่น
 */
function recordUserAction(userId, channelId, gameId) {
  userLastMinigameAction.set(userId, {
    channelId,
    gameId,
    timestamp: Date.now(),
  });
}

/**
 * Helper: Fetches or returns cached TTS audio buffer for a given word
 */
async function getAudioBuffer(word, lang = 'th') {
  const cacheKey = `${lang}:${String(word).trim()}`;
  if (audioBufferCache.has(cacheKey)) {
    return audioBufferCache.get(cacheKey);
  }

  try {
    const base64Audio = await googleTTS.getAudioBase64(String(word).trim(), {
      lang,
      slow: false,
      host: 'https://translate.google.com',
      timeout: 10000,
    });
    const buffer = Buffer.from(base64Audio, 'base64');
    if (audioBufferCache.size >= 200) {
      const oldestKey = audioBufferCache.keys().next().value;
      if (oldestKey !== undefined) audioBufferCache.delete(oldestKey);
    }
    audioBufferCache.set(cacheKey, buffer);
    return buffer;
  } catch (err) {
    console.warn(`[minigames] TTS fetch failed for "${cacheKey}", retrying once...`, err.message);
    // Retry once on temporary network hiccup
    try {
      const base64AudioRetry = await googleTTS.getAudioBase64(String(word).trim(), {
        lang,
        slow: false,
        host: 'https://translate.google.com',
        timeout: 10000,
      });
      const buffer = Buffer.from(base64AudioRetry, 'base64');
      if (audioBufferCache.size >= 200) {
        const oldestKey = audioBufferCache.keys().next().value;
        if (oldestKey !== undefined) audioBufferCache.delete(oldestKey);
      }
      audioBufferCache.set(cacheKey, buffer);
      return buffer;
    } catch (retryErr) {
      console.error(`[minigames] TTS retry failed for "${cacheKey}":`, retryErr.message);
      return null;
    }
  }
}

/**
 * Restores active game sessions from Supabase DB on bot restart
 */
async function restoreActiveSessions(supabase, client) {
  if (supabase) {
    try {
      const { data, error } = await supabase.from('minigame_active_sessions').select('*');
      if (!error && data && data.length > 0) {
        for (const row of data) {
          let questionData = row.current_question;
          if (typeof questionData === 'string') {
            try {
              questionData = JSON.parse(questionData);
            } catch (e) {
              questionData = null;
            }
          }
          const answer = questionData?.answer ?? row.current_answer;
          const hasValidAnswer = questionData && String(answer || '').trim() !== '';
          if (hasValidAnswer) {
            if (!questionData.answer && row.current_answer) {
              questionData.answer = row.current_answer;
            }
            activeSessions.set(row.channel_id, {
              gameId: row.game_id,
              questionData,
              messageId: row.message_id,
              channelId: row.channel_id
            });
          }
        }
        console.log(`[minigames] ✅ Restored ${activeSessions.size} active game sessions with valid answers from Supabase.`);
      }
    } catch (err) {
      console.error('[minigames] Error restoring active sessions:', err.message);
    }
  }
}

/**
 * Builds Component V2 payload for a given game and question
 */
function buildGamePayload(gameId, questionData) {
  const pi = sharedConfig.point_icon;
  const pointEmoji = { id: pi.id, name: pi.name, animated: pi.animated };
  const isLegacyCard = gameId === 1 || gameId === 2;

  const accessoryButton = {
    type: 2,
    style: 5,
    label: `รางวัล +${questionData.rewardPoints} แต้ม`,
    emoji: pointEmoji,
    url: 'https://discord.com/channels/1144251788493602848/1524123727724417276'
  };

  let contentText = '';
  let mediaItem = null;

  switch (gameId) {
    case 1: { // เติมคำศัพท์ไทย (คงรูปแบบเดิม)
      const categoryLabel = questionData.category || 'คำทั่วไป';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ เกมเติมคำศัพท์ (ไทย) 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - หมวดหมู่: ${categoryLabel}`;
      break;
    }
    case 2: { // เติมคำศัพท์อังกฤษ (คงรูปแบบเดิม)
      const categoryLabel = questionData.category || 'คำทั่วไป';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ เกมเติมคำศัพท์ (อังกฤษ) 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - หมวดหมู่: ${categoryLabel}`;
      break;
    }
    case 3: { // สุ่มโจทย์คณิตฯ
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ สุ่มโจทย์คณิตฯ 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 4: { // ทายคำจากคำใบ้
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      const hintsText = Array.isArray(questionData.hints) && questionData.hints.length > 0
        ? questionData.hints.map(h => `# ${h}`).join('\n')
        : '# ไม่มีคำใบ้';

      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายคำจากคำใบ้ 𓂃 \`__\n` +
        `${hintsText}\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 5: { // ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ) 𓂃 \`__\n` +
        `# 🔊 จงฟังไฟล์เสียงในข้อความด้านบน แล้วพิมพ์คำตอบภาษาอังกฤษให้ถูกต้อง\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = null;
      break;
    }
    case 6: { // พิมพ์คำต่อไปนี้ (ไทย)
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ พิมพ์คำต่อไปนี้ (ไทย) 𓂃 \`__`;
      mediaItem = { media: { url: 'attachment://text_image.png' } };
      break;
    }
    case 7: { // พิมพ์คำต่อไปนี้ (อังกฤษ)
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ พิมพ์คำต่อไปนี้ (อังกฤษ) 𓂃 \`__`;
      mediaItem = { media: { url: 'attachment://text_image.png' } };
      break;
    }
    case 8: { // ทายคำแปลภาษาอังกฤษ
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายคำแปลภาษาอังกฤษ 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 9: { // ทายคำแปลภาษาไทย
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายคำแปลภาษาไทย 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 10: { // เกมต่อคำ
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ เกมต่อคำ 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}`;
      break;
    }
    case 11: { // ฟังเสียงแล้วพิมพ์ตอบ (ไทย)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ฟังเสียงแล้วพิมพ์ตอบ (ไทย) 𓂃 \`__\n` +
        `# 🔊 จงฟังไฟล์เสียงในข้อความด้านบน แล้วพิมพ์คำตอบภาษาไทยให้ถูกต้อง\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = null;
      break;
    }
    case 12: { // จริงหรือเท็จ
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ จริงหรือเท็จ 𓂃 \`__\n` +
        `# ${questionData.wordOrQuestion}`;
      break;
    }
    case 13: { // เรียงประโยคภาษาอังกฤษ (Sentence Builder)
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ เรียงประโยคภาษาอังกฤษ 𓂃 \`__\n` +
        `- ***Tips ʕ≧ᴥ≦ʔ** กดปุ่มคำศัพท์ด้านล่างตามลำดับให้ครบประโยค ใครต่อเสร็จคนแรกชนะ!*\n` +
        `-# - ระดับ: ${diffLabel}`;
      mediaItem = { media: { url: 'attachment://sentence_card.png' } };
      break;
    }
    case 15: { // ทายธงประเทศ
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ธงในรูปนี้คือประเทศอะไร? 𓂃 \`__\n` +
        `- ***Tips ʕ≧ᴥ≦ʔ** เลือกทายชื่อประเทศจากภาพธงด้านบน ใครตอบถูกคนแรกชนะ!*`;
      if (questionData.flagUrl) {
        mediaItem = { media: { url: questionData.flagUrl } };
      }
      break;
    }
    case 16: { // นับจำนวนอีโมจิ
      const formattedBoard = String(questionData.wordOrQuestion || '').replace(
        /^> \*\*เป้าหมายที่ต้องนับ:\*\* /m,
        '  - เป้าหมายที่ต้องนับ︰'
      );
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ นับจำนวนอีโมจิ 𓂃 \`__\n` +
        `- ***Tips ʕ≧ᴥ≦ʔ** ดูตารางอีโมจิด้านล่าง แล้วนับจำนวนของอีโมจิเป้าหมาย ใครตอบถูกคนแรกชนะ!*` +
        (formattedBoard ? `\n${formattedBoard}` : '');
      mediaItem = null;
      break;
    }
    case 17: { // แก้สมการ & ลำดับคณิต
      const rawDiff = String(questionData.difficulty || '').toLowerCase();
      const diffLabel = (rawDiff === 'easy' || rawDiff === 'ง่าย') ? 'ง่าย' : (rawDiff === 'medium' || rawDiff === 'ปานกลาง') ? 'ปานกลาง' : 'ยาก';
      contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ แก้สมการ & ลำดับคณิต 𓂃 \`__\n` +
        `# \`${questionData.wordOrQuestion}\`\n` +
        `-# - ระดับ: ${diffLabel}`;
      break;
    }
    case 18: { // สำนวนไทย & สุภาษิต (CV2 Section + ตัวเลือก 1-3 + ปุ่มอีโมจิ 1/2/3)
      const opts = Array.isArray(questionData.options) ? questionData.options : [];
      const optLines = opts.slice(0, 3).map((opt, idx) => `${idx + 1}. ***__\`${String(opt || '').trim()}\`__***`).join('\n');
      const headerContent = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ สำนวนไทย & สุภาษิต 𓂃 \`__\n# " ${questionData.wordOrQuestion} "\n`;
      const numEmojis = [
        { id: '1585624248519491746', name: '99034one', animated: false },
        { id: '1585624267691794562', name: '32475two', animated: false },
        { id: '1585624289078415430', name: '17611three', animated: false },
      ];
      const ts = Date.now();
      return {
        flags: FLAG_V2,
        components: [{
          type: 17,
          components: [
            {
              type: 9,
              components: [{ type: 10, content: headerContent }],
              accessory: { style: 4, type: 2, custom_id: 'mg_skip:18', label: 'ข้าม' },
            },
            { type: 10, content: optLines || '1. -' },
            { type: 14, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 1,
                  type: 2,
                  custom_id: `mg_reward_18_${ts}`,
                  emoji: { id: '1548976664090779650', name: 'strawberryv2', animated: false },
                  label: `︲รางวัล +${questionData.rewardPoints}`,
                  disabled: true,
                },
                ...numEmojis.map((em, idx) => ({
                  style: 2,
                  type: 2,
                  custom_id: `mg_opt_18_${idx}_${ts}`,
                  emoji: em,
                })),
                {
                  type: 2,
                  style: 5,
                  label: '︲เชิญบอทฟรี',
                  emoji: { id: '1578903645888708818', name: '19097stary', animated: true },
                  url: 'https://discord.com/oauth2/authorize?client_id=1538896195253178409',
                },
              ],
            },
          ],
        }],
      };
    }
    case 19: { // ทายจังหวัดไทย (CV2 Section + คำใบ้สุ่ม + พิมพ์ตอบ)
      const categoryLabel = questionData.category || 'ประเทศไทย';
      const headerContent = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายจังหวัดไทย 𓂃 \`__\n# 📍 ${questionData.wordOrQuestion}\n-# - หมวดหมู่: ${categoryLabel} • พิมพ์ชื่อจังหวัดตอบได้เลย`;
      return {
        flags: FLAG_V2,
        components: [{
          type: 17,
          components: [
            {
              type: 9,
              components: [{ type: 10, content: headerContent }],
              accessory: { style: 4, type: 2, custom_id: 'mg_skip:19', label: 'ข้าม' },
            },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 1,
                  type: 2,
                  custom_id: `mg_reward_19_${Date.now()}`,
                  label: `︲รางวัล +${questionData.rewardPoints}`,
                  disabled: true,
                  emoji: { id: '1548976664090779650', name: 'strawberryv2', animated: false },
                },
                {
                  type: 2,
                  style: 5,
                  label: '︲เชิญบอทฟรี',
                  emoji: { id: '1578903645888708818', name: '19097stary', animated: true },
                  url: 'https://discord.com/oauth2/authorize?client_id=1538896195253178409',
                },
              ],
            },
          ],
        }],
      };
    }
    case 20: { // ทายสีจากการผสม (Canvas 800x300 + ปุ่มอีโมจิ 1/2/3)
      const numEmojis = [
        { id: '1585624248519491746', name: '99034one', animated: false },
        { id: '1585624267691794562', name: '32475two', animated: false },
        { id: '1585624289078415430', name: '17611three', animated: false },
      ];
      const ts = Date.now();
      return {
        flags: FLAG_V2,
        components: [{
          type: 17,
          components: [
            {
              type: 9,
              components: [{ type: 10, content: `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายสีจากการผสม 𓂃 \`__` }],
              accessory: { style: 4, type: 2, custom_id: 'mg_skip:20', label: 'ข้าม' },
            },
            { type: 12, items: [{ media: { url: 'attachment://color_mix.png' } }] },
            { type: 14, spacing: 1, divider: false },
            {
              type: 1,
              components: [
                {
                  style: 1,
                  type: 2,
                  custom_id: `mg_reward_20_${ts}`,
                  emoji: { id: '1548976664090779650', name: 'strawberryv2', animated: false },
                  label: `︲รางวัล +${questionData.rewardPoints}`,
                  disabled: true,
                },
                ...numEmojis.map((em, idx) => ({
                  style: 2,
                  type: 2,
                  custom_id: `mg_opt_20_${idx}_${ts}`,
                  emoji: em,
                })),
                {
                  type: 2,
                  style: 5,
                  label: '︲เชิญบอทฟรี',
                  emoji: { id: '1578903645888708818', name: '19097stary', animated: true },
                  url: 'https://discord.com/oauth2/authorize?client_id=1538896195253178409',
                },
              ],
            },
          ],
        }],
      };
    }
  }

  const containerComponents = [];

  if (isLegacyCard) {
    // เกม 1 & 2: คงโครงสร้างเดิม (type: 9 Section)
    containerComponents.push({
      type: 9,
      components: [{ type: 10, content: contentText }],
      accessory: accessoryButton
    });
  } else {
    // เกม 3–17: โครงสร้างมาตรฐานเดียวกับเกม 18–20 (type: 9 Section + ปุ่มข้ามมุมขวาบน -> รูป -> separator)
    containerComponents.push({
      type: 9,
      components: [{ type: 10, content: contentText }],
      accessory: {
        style: 4,
        type: 2,
        custom_id: `mg_skip:${gameId}`,
        label: 'ข้าม',
      },
    });

    if (mediaItem) {
      if (mediaItem.type === 13) {
        containerComponents.push(mediaItem);
      } else {
        containerComponents.push({ type: 12, items: [mediaItem] });
      }
    }

    containerComponents.push({ type: 14, spacing: 1, divider: false });

    // Choice Buttons (for Games 8, 9, 10, 12, 13, 15, 16)
    if ([8, 9, 10, 12, 13, 15, 16].includes(gameId) && Array.isArray(questionData.options) && questionData.options.length > 0) {
      let buttonComponents = [];

      if (gameId === 12) {
        // เกม 12: จริงหรือเท็จ -> [จริง] สีเขียว (Style 3) และ [เท็จ] สีแดง (Style 4)
        buttonComponents = questionData.options.map((optionLabel, idx) => {
          const isTrueBtn = String(optionLabel).trim() === 'จริง';
          return {
            style: isTrueBtn ? 3 : 4,
            type: 2,
            label: String(optionLabel || ' ').slice(0, 80),
            custom_id: `mg_opt_${gameId}_${idx}_${Date.now()}`
          };
        });
        containerComponents.push({
          type: 1,
          components: buttonComponents
        });
      } else if (gameId === 13 || gameId === 14) {
        // เกม 13: เรียงประโยค -> ปุ่มคำศัพท์สีน้ำเงิน (Style 1)
        const allButtons = questionData.options.map((optionLabel, idx) => ({
          style: 1,
          type: 2,
          label: String(optionLabel || ' ').slice(0, 80),
          custom_id: `mg_sb_${gameId}_${idx}_${Date.now()}`
        }));
        for (let i = 0; i < allButtons.length; i += 5) {
          containerComponents.push({
            type: 1,
            components: allButtons.slice(i, i + 5)
          });
        }
      } else if (gameId === 15 || gameId === 16) {
        // เกม 15 & 16: สไตล์ปุ่ม [1 (Primary), 4 (Danger), 3 (Success)]
        const choiceStyles = [1, 4, 3];
        buttonComponents = questionData.options.map((optionLabel, idx) => ({
          style: choiceStyles[idx % choiceStyles.length],
          type: 2,
          label: String(optionLabel || ' ').slice(0, 80),
          custom_id: `mg_opt_${gameId}_${idx}_${Date.now()}`
        }));
        for (let i = 0; i < buttonComponents.length; i += 5) {
          containerComponents.push({
            type: 1,
            components: buttonComponents.slice(i, i + 5)
          });
        }
      } else {
        // เกม 8, 9, 10: เกม 8 & 10 เติม ︲ นำหน้าตัวเลือกตามเทมเพลต
        const choiceStyles = [1, 4, 3, 2];
        const labelPrefix = (gameId === 8 || gameId === 10) ? '︲' : '';
        buttonComponents = questionData.options.map((optionLabel, idx) => ({
          style: choiceStyles[idx % choiceStyles.length],
          type: 2,
          label: `${labelPrefix}${String(optionLabel || ' ')}`.slice(0, 80),
          custom_id: `mg_opt_${gameId}_${idx}_${Date.now()}`
        }));
        for (let i = 0; i < buttonComponents.length; i += 5) {
          containerComponents.push({
            type: 1,
            components: buttonComponents.slice(i, i + 5)
          });
        }
      }
    }

    // แถวปุ่มข้อมูลด้านล่างสุด: รางวัลแต้ม + เชิญบอทฟรี
    containerComponents.push({
      type: 1,
      components: [
        {
          style: 1,
          type: 2,
          custom_id: `mg_reward_${gameId}_${Date.now()}`,
          label: `︲รางวัล +${questionData.rewardPoints}`,
          emoji: { id: '1548976664090779650', name: 'strawberryv2', animated: false },
          disabled: true
        },
        {
          type: 2,
          style: 5,
          label: '︲เชิญบอทฟรี',
          emoji: {
            id: '1578903645888708818',
            name: '19097stary',
            animated: true
          },
          url: 'https://discord.com/oauth2/authorize?client_id=1538896195253178409'
        }
      ]
    });
  }

  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: containerComponents
    }]
  };
}

/**
 * Build winner disabled payload for Games 8-13
 */
function buildWinnerPayload(gameId, questionData, winnerDisplayName) {
  const pi = sharedConfig.point_icon;
  const pointEmoji = { id: pi.id, name: pi.name, animated: pi.animated };

  let titleText = 'มินิเกม';
  if (gameId === 5) titleText = 'ฟังเสียงแล้วพิมพ์ตอบ (อังกฤษ)';
  else if (gameId === 8) titleText = 'ทายคำแปลภาษาอังกฤษ';
  else if (gameId === 9) titleText = 'ทายคำแปลภาษาไทย';
  else if (gameId === 10) titleText = 'เกมต่อคำ';
  else if (gameId === 11) titleText = 'ฟังเสียงแล้วพิมพ์ตอบ (ไทย)';
  else if (gameId === 12) titleText = 'จริงหรือเท็จ';
  else if (gameId === 13) titleText = 'เรียงประโยคภาษาอังกฤษ';
  else if (gameId === 15) titleText = 'ทายธงประเทศ';
  else if (gameId === 16) titleText = 'นับจำนวนอีโมจิ';
  else if (gameId === 17) titleText = 'แก้สมการ & ลำดับคณิต';
  else if (gameId === 18) titleText = 'สำนวนไทย & สุภาษิต';
  else if (gameId === 19) titleText = 'ทายจังหวัดไทย';
  else if (gameId === 20) titleText = 'ทายสีจากการผสม';

  let contentText = '';
  if (gameId === 10) {
    // เกมต่อคำ: แสดงคำต่อกันแบบสมบูรณ์
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion}${questionData.answer}`;
  } else if (gameId === 11 || gameId === 12) {
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion}\n` +
      `-# เฉลย: ${questionData.answer}`;
  } else if (gameId === 13) {
    const template = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : "") || "";
    const correctWords = questionData.correctWords || String(questionData.answer || "").split(/[,|]/).map(s => s.trim());
    let fullSentence = template;
    correctWords.forEach((word, idx) => {
      fullSentence = fullSentence.replace(new RegExp(`\\{${idx + 1}\\}`, 'g'), `**${word}**`);
    });
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion}\n` +
      `> 🔤 ${fullSentence}`;
  } else if (gameId === 15) {
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ธงในรูปนี้คือประเทศอะไร? 𓂃 \`__\n` +
      `# 🏳️ ธงนี้คือประเทศ: ${questionData.answer}\n` +
      `- ***Tips ʕ≧ᴥ≦ʔ** เลือกทายชื่อประเทศจากภาพธงด้านบน ใครตอบถูกคนแรกชนะ!*`;
  } else if (gameId === 16) {
    const formattedBoard = String(questionData.wordOrQuestion || '')
      .replace(/^> \*\*เป้าหมายที่ต้องนับ:\*\* /m, '  - เป้าหมายที่ต้องนับ︰')
      .replace(/(  - เป้าหมายที่ต้องนับ︰[^\n]+)/, `$1 = ${questionData.answer}`);
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ นับจำนวนอีโมจิ 𓂃 \`__\n` +
      `- ***Tips ʕ≧ᴥ≦ʔ** ดูตารางอีโมจิด้านล่าง แล้วนับจำนวนของอีโมจิเป้าหมาย ใครตอบถูกคนแรกชนะ!*` +
      (formattedBoard ? `\n${formattedBoard}` : '');
  } else if (gameId === 18) {
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ สำนวนไทย & สุภาษิต 𓂃 \`__\n` +
      `# " ${questionData.wordOrQuestion || ''} "\n` +
      `-# เฉลย: ${questionData.answer || ''}`;
  } else if (gameId === 19) {
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายจังหวัดไทย 𓂃 \`__\n` +
      `# 📍 เฉลย: จังหวัด${questionData.answer || ''}\n` +
      `-# คำใบ้: ${questionData.wordOrQuestion || ''}`;
  } else if (gameId === 20) {
    const colorLabel = questionData.colorName ? `${questionData.colorName} (ข้อ ${questionData.answer})` : `ข้อ ${questionData.answer}`;
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ทายสีจากการผสม 𓂃 \`__\n` +
      `# 🎨 เฉลย: ${colorLabel}`;
  } else {
    contentText = `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ${titleText} 𓂃 \`__\n` +
      `# ${questionData.wordOrQuestion} = ${questionData.answer}`;
  }

  const winnerComponents = [{ type: 10, content: contentText }];
  if (gameId === 15 && questionData.flagUrl) {
    winnerComponents.push({
      type: 12,
      items: [{ media: { url: questionData.flagUrl } }]
    });
  }
  winnerComponents.push({ type: 14, spacing: 1, divider: false });

  const actionButtons = [
    {
      style: 3,
      type: 2,
      label: `@${winnerDisplayName} ตอบถูก (+${questionData.rewardPoints} แต้ม)`.slice(0, 80),
      custom_id: `mg_winner_disabled_${Date.now()}`,
      disabled: true
    },
    {
      type: 2,
      style: 5,
      label: '︲เชิญบอทฟรี',
      emoji: {
        id: '1578903645888708818',
        name: '19097stary',
        animated: true
      },
      url: 'https://discord.com/oauth2/authorize?client_id=1538896195253178409'
    }
  ];

  winnerComponents.push({
    type: 1,
    components: actionButtons
  });

  return {
    flags: FLAG_V2,
    components: [{
      type: 17,
      components: winnerComponents
    }]
  };
}

/**
 * Sends or posts a new game question into the channel
 */
/**
 * Sends or posts a new game question into the channel (with Auto-Retry & Fallback)
 */
async function sendNextGameQuestion(client, supabase, channelOrId, gameId, retries = 3) {
  const channelId = typeof channelOrId === 'string' ? channelOrId : (channelOrId?.id || GAME_CHANNELS[gameId]?.id);
  if (!channelId) return;

  try {
    let channel = (typeof channelOrId === 'object' && channelOrId && typeof channelOrId.send === 'function')
      ? channelOrId
      : client.channels.cache.get(channelId);

    if (!channel && client) {
      try {
        channel = await client.channels.fetch(channelId);
      } catch (e) {
        console.error(`[minigames] Could not fetch channel ${channelId}:`, e.message);
      }
    }

    if (!channel) {
      console.warn(`[minigames] Channel ${channelId} unavailable for Game ${gameId}`);
      return;
    }

    const gameSettings = GAME_CHANNELS[gameId];
    if (gameSettings && gameSettings.isEnabled === false) {
      console.log(`[minigames] ⏸️ Game ${gameId} (${gameSettings.name}) is temporarily disabled. Skipping question spawn.`);
      return;
    }

    const questionData = await getNextQuestion(supabase, gameId, gameSettings).catch(() => null);

    if (!questionData) {
      console.warn(`[minigames] No questions available from Supabase for Game ${gameId}`);
      return;
    }

    const payload = buildGamePayload(gameId, questionData);
    let sentMsg = null;

    if (gameId === 6 || gameId === 7) {
      const buffer = await createTextImageBuffer(questionData.wordOrQuestion);
      const file = new AttachmentBuilder(buffer, { name: 'text_image.png' });
      sentMsg = await channel.send({ ...payload, files: [file] });
    } else if (gameId === 13) {
      const template = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : questionData.hints) || '';
      const buffer = await createSentenceBuilderImageBuffer(questionData.wordOrQuestion, template);
      const file = new AttachmentBuilder(buffer, { name: 'sentence_card.png' });
      sentMsg = await channel.send({ ...payload, files: [file] });
    } else if (gameId === 20) {
      const buffer = await createColorMixImageBuffer(questionData.sources || [], questionData.choices || []);
      const file = new AttachmentBuilder(buffer, { name: 'color_mix.png' });
      sentMsg = await channel.send({ ...payload, files: [file] });
    } else if (gameId === 5 || gameId === 11) {
      let audioMsgId = null;
      const lang = gameId === 5 ? 'en' : 'th';
      let buffer = null;
      try {
        buffer = await getAudioBuffer(questionData.answer, lang);
      } catch (audioErr) {
        console.error(`[minigames] Failed to generate TTS audio for Game ${gameId}:`, audioErr.message);
      }

      // ป้องกันการส่งการ์ดโจทย์ที่ไม่มีเสียง (Ghost Question)
      if (!buffer) {
        console.warn(`[minigames] ⚠️ TTS buffer generation failed for Game ${gameId} ("${questionData.answer}"). Rescheduling spawn in 5s...`);
        setTimeout(() => {
          sendNextGameQuestion(client, supabase, channelOrId, gameId, retries).catch(() => {});
        }, 5000);
        return;
      }

      try {
        const audioFile = new AttachmentBuilder(buffer, { name: 'audio.mp3' });
        const audioMsg = await channel.send({ files: [audioFile] });
        audioMsgId = audioMsg.id;
      } catch (audioSendErr) {
        console.error(`[minigames] Failed to send TTS audio message for Game ${gameId}:`, audioSendErr.message);
        setTimeout(() => {
          sendNextGameQuestion(client, supabase, channelOrId, gameId, retries).catch(() => {});
        }, 5000);
        return;
      }

      sentMsg = await channel.send(payload);

      if (audioMsgId) {
        questionData.audioMessageId = audioMsgId;
      }
    } else {
      sentMsg = await channel.send(payload);
    }

    activeSessions.set(channelId, {
      gameId,
      questionData,
      messageId: sentMsg.id,
      channelId
    });

    // Record active session in Supabase DB for crash/restart recovery
    if (supabase) {
      try {
        await supabase.from('minigame_active_sessions').upsert({
          channel_id: channelId,
          game_id: gameId,
          current_question: questionData,
          current_answer: String(questionData.answer || ''),
          message_id: sentMsg.id,
          updated_at: new Date().toISOString()
        });
      } catch (err) {
        console.error('[minigames] Error saving active session to DB:', err.message);
      }
    }
  } catch (err) {
    console.error(`[minigames] Error sending question for Game ${gameId}:`, err.message);
    // Auto-retry if sending failed (e.g. rate-limit or network hiccup)
    if (retries > 0) {
      console.log(`[minigames] Retrying Game ${gameId} in 2s... (${retries} retries left)`);
      await new Promise(r => setTimeout(r, 2000));
      return sendNextGameQuestion(client, supabase, channelOrId, gameId, retries - 1);
    }
  } finally {
    processingChannels.delete(channelId);
  }
}

/**
 * Synchronizes GAME_CHANNELS mapping with Supabase `minigame_settings` table
 */
async function syncGameSettings(supabase) {
  if (!supabase) return;
  try {
    const { data, error } = await supabase
      .from('minigame_settings')
      .select('game_id, game_name, channel_id, is_enabled, min_points, max_points, difficulty_mode');

    if (error) {
      console.error('[minigames] Failed to sync minigame_settings from DB:', error.message);
      return;
    }

    if (data && data.length > 0) {
      for (const row of data) {
        if (row.game_id && row.channel_id) {
          GAME_CHANNELS[row.game_id] = {
            id: String(row.channel_id).trim(),
            name: row.game_name ? String(row.game_name).trim() : (GAME_CHANNELS[row.game_id]?.name || `เกมที่ ${row.game_id}`),
            isEnabled: row.is_enabled !== false,
            minPoints: row.min_points ?? 3,
            maxPoints: row.max_points ?? 6,
            difficulty_mode: row.difficulty_mode || 'all'
          };
        }
      }
      console.log(`[minigames] ✅ Synced ${data.length} game settings from Supabase minigame_settings.`);
    }
  } catch (err) {
    console.error('[minigames] Error syncing minigame_settings:', err.message);
  }
}

const { createProtectedSupabaseClient } = require('../../services/supabaseTrafficGuard');

/**
 * Main feature setup
 */
function setupMinigames(client) {
  const supabase = createProtectedSupabaseClient(
    process.env.POINTS_SUPABASE_URL || process.env.SUPABASE_URL,
    process.env.POINTS_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
    { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } },
    "minigames"
  );

  // Initialize b!reset-top command & refresh handler
  setupResetTop(client, supabase);

  // Restore active sessions and register /เปิดเกม command on ready
  client.once('clientReady', async () => {
    // 1. Sync GAME_CHANNELS mapping with Supabase minigame_settings table
    await syncGameSettings(supabase);

    // 2. Restore active game sessions from Supabase Database
    await restoreActiveSessions(supabase, client);

    // 3. Auto-spawn questions immediately on startup if missing active session & channel is genuinely empty
    for (const [gId, gInfo] of Object.entries(GAME_CHANNELS)) {
      const gameId = parseInt(gId, 10);
      const channelId = gInfo.id;
      if (gInfo.isEnabled === false) continue;

      if (activeSessions.has(channelId)) {
        console.log(`[minigames] 🛡️ Active session already restored for Game ${gameId} (${gInfo.name}) in <#${channelId}>.`);
        continue;
      }

      // Smart Reconnect Guard: ตรวจสอบข้อความล่าสุดในห้องก่อนส่งซ้ำ
      try {
        let channel = client.channels.cache.get(channelId);
        if (!channel && client) {
          channel = await client.channels.fetch(channelId).catch(() => null);
        }
        if (!channel || !channel.isTextBased()) continue;

        const recentMsgs = await channel.messages.fetch({ limit: 5 }).catch(() => null);
        if (recentMsgs && recentMsgs.size > 0) {
          const lastBotMsg = recentMsgs.find(m => m.author.id === client.user.id);
          if (lastBotMsg) {
            const isWinnerMsg =
              lastBotMsg.content?.includes('เฉลย:') ||
              lastBotMsg.components?.some(row =>
                row.components?.some(c =>
                  c.customId?.includes('winner') ||
                  c.customId?.includes('done') ||
                  c.label?.includes('ตอบถูก')
                )
              );

            if (!isWinnerMsg) {
              console.log(`[minigames] 🛡️ Smart Reconnect: Found existing active question for Game ${gameId} in <#${channelId}> (Msg: ${lastBotMsg.id}). Skipping duplicate spawn.`);
              continue;
            }
          }
        }

        console.log(`[minigames] 🚀 Startup Auto-Start: Spawning missing game ${gameId} (${gInfo.name}) in channel ${channelId}`);
        await sendNextGameQuestion(client, supabase, channelId, gameId).catch(() => { });
      } catch (checkErr) {
        console.error(`[minigames] Error verifying channel ${channelId} on startup:`, checkErr.message);
      }
    }

    // 4. Background Health Check Keeper: Automatically heal games every 5 minutes if missing active session
    setInterval(async () => {
      try {
        for (const [gId, gInfo] of Object.entries(GAME_CHANNELS)) {
          const gameId = parseInt(gId, 10);
          const channelId = gInfo.id;
          if (gInfo.isEnabled === false) continue;

          const session = activeSessions.get(channelId);
          if (!session && !processingChannels.has(channelId)) {
            // Smart Guard: ตรวจสอบห้อง Discord ก่อนส่งซ่อมแซม
            let channel = client.channels.cache.get(channelId);
            if (!channel && client) {
              channel = await client.channels.fetch(channelId).catch(() => null);
            }
            if (!channel || !channel.isTextBased()) continue;

            const recentMsgs = await channel.messages.fetch({ limit: 5 }).catch(() => null);
            if (recentMsgs && recentMsgs.size > 0) {
              const lastBotMsg = recentMsgs.find(m => m.author.id === client.user.id);
              if (lastBotMsg) {
                const isWinnerMsg =
                  lastBotMsg.content?.includes('เฉลย:') ||
                  lastBotMsg.components?.some(row =>
                    row.components?.some(c =>
                      c.customId?.includes('winner') ||
                      c.customId?.includes('done') ||
                      c.label?.includes('ตอบถูก')
                    )
                  );

                if (!isWinnerMsg) {
                  continue;
                }
              }
            }

            console.log(`[minigames] 🏥 Self-Healing Keeper: Auto-starting missing game ${gameId} (${gInfo.name}) in channel ${channelId}`);
            await sendNextGameQuestion(client, supabase, channelId, gameId).catch(() => { });
          }
        }
      } catch (err) {
        console.error('[minigames] Error in Background Health Check Keeper:', err.message);
      }
    }, 5 * 60 * 1000);
  });

  // Handle Slash Command & Button Interactions
  client.on('interactionCreate', async (interaction) => {
    // 1. Slash Command /เปิดเกม & /set-game
    if (interaction.isChatInputCommand() && (interaction.commandName === 'เปิดเกม' || interaction.commandName === 'set-game')) {
      if (
        !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) &&
        !interaction.memberPermissions?.has(PermissionFlagsBits.ManageChannels)
      ) {
        return interaction.reply({
          content: '❌ คำสั่งนี้สำหรับผู้ดูแลเซิร์ฟเวอร์เท่านั้นค่ะ',
          flags: FLAG_EPHEMERAL
        });
      }

      const gameId = interaction.options.getInteger('game') ?? interaction.options.getInteger('เกม');
      const gameInfo = GAME_CHANNELS[gameId];

      if (!gameInfo) {
        return interaction.reply({ content: 'ไม่พบมินิเกมที่เลือกค่ะ', flags: FLAG_EPHEMERAL });
      }

      const targetChannel = interaction.options.getChannel('channel') || interaction.channel;
      if (!targetChannel || !targetChannel.isTextBased()) {
        return interaction.reply({
          content: '❌ กรุณาเลือกหรือใช้คำสั่งนี้ในห้องข้อความที่ต้องการเปิดเกมค่ะ',
          flags: FLAG_EPHEMERAL
        });
      }

      const newChannelId = targetChannel.id;
      const oldChannelId = gameInfo.id;

      // 1. หากเกมนี้เคยผูกกับห้องอื่นไว้ ให้เคลียร์เซสชันห้องเดิมออก
      if (oldChannelId && oldChannelId !== newChannelId) {
        activeSessions.delete(oldChannelId);
        processingChannels.delete(oldChannelId);
        if (supabase) {
          try {
            await supabase.from('minigame_active_sessions').delete().eq('channel_id', oldChannelId);
          } catch (e) {
            console.error('[minigames] Error clearing old session:', e.message);
          }
        }
      }

      // 2. เคลียร์เซสชันค้างเก่าของห้องปัจจุบัน (กรณีเปลี่ยนจากเกมอื่นมาเป็นเกมนี้)
      activeSessions.delete(newChannelId);
      processingChannels.delete(newChannelId);
      if (supabase) {
        try {
          await supabase.from('minigame_active_sessions').delete().eq('channel_id', newChannelId);
        } catch (e) {
          console.error('[minigames] Error clearing current session:', e.message);
        }
      }

      // 3. บันทึก / อัปเดตลงตาราง minigame_settings ใน Supabase
      if (supabase) {
        try {
          const { error: dbError } = await supabase
            .from('minigame_settings')
            .upsert(
              {
                game_id: gameId,
                game_name: gameInfo.name,
                channel_id: newChannelId,
                is_enabled: true,
                updated_at: new Date().toISOString()
              },
              { onConflict: 'game_id' }
            );

          if (dbError) {
            console.error(`[minigames] Failed to save minigame_settings for game ${gameId}:`, dbError.message);
          } else {
            console.log(`[minigames] 💾 Saved Game ${gameId} (${gameInfo.name}) -> Channel ${newChannelId} to minigame_settings`);
          }
        } catch (err) {
          console.error(`[minigames] Error updating minigame_settings:`, err.message);
        }
      }

      // 4. อัปเดตหน่วยความจำ in-memory ของบอททันที
      GAME_CHANNELS[gameId] = {
        ...gameInfo,
        id: newChannelId
      };

      // 5. ตอบกลับ Ephemeral ยืนยันการผูกห้องและเปิดเกม
      await interaction.reply({
        content: `✅ ตั้งค่าและเปิดใช้งานเกม **${gameId}. ${gameInfo.name}** ในห้อง <#${newChannelId}> เรียบร้อยแล้วค่ะ\n-# 💾 บันทึกข้อมูลลงฐานข้อมูล \`minigame_settings\` เรียบร้อยแล้ว`,
        flags: FLAG_EPHEMERAL
      });

      // 6. ส่งโจทย์ข้อแรกลงในห้องปัจจุบัน
      await sendNextGameQuestion(client, supabase, targetChannel, gameId);
    }

    // 1.9 Skip Button Flow (2-step Ephemeral CV2 confirmation, fixed 10 pts)
    if (interaction.isButton() && interaction.customId.startsWith('mg_skip_cancel:')) {
      return interaction.update({
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        components: [
          {
            type: 17,
            components: [
              { type: 10, content: '### ✋︲ยกเลิกการข้ามโจทย์แล้วค่ะ\n> ยังไม่ได้หักแต้มของคุณนะคะ 🐻' }
            ]
          }
        ]
      }).catch(() => {});
    }

    if (interaction.isButton() && interaction.customId.startsWith('mg_skip_confirm:')) {
      const parts = interaction.customId.split(':');
      const gameId = parseInt(parts[1], 10);
      const expectedMsgId = parts[2] || null;
      const session = activeSessions.get(interaction.channelId);

      if (!session || session.gameId !== gameId || (expectedMsgId && session.messageId && expectedMsgId !== session.messageId)) {
        return interaction.update({
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### ⚠️︲โจทย์ข้อนี้จบไปแล้วค่ะ\n> ยังไม่ได้หักแต้มของคุณนะคะ' }
              ]
            }
          ]
        }).catch(() => {});
      }

      if (processingChannels.has(interaction.channelId)) {
        return interaction.update({
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### ⏳︲กำลังเปลี่ยนโจทย์ข้อใหม่ค่ะ\n> กรุณารอสักครู่นะคะ' }
              ]
            }
          ]
        }).catch(() => {});
      }

      const lastSkipAt = channelSkipCooldowns.get(interaction.channelId) || 0;
      const skipCdRemainingMs = 10000 - (Date.now() - lastSkipAt);
      if (skipCdRemainingMs > 0) {
        const waitSec = Math.ceil(skipCdRemainingMs / 1000);
        return interaction.update({
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: `### ⏳︲กรุณารอสักครู่\n> สามารถกดข้ามโจทย์ได้อีกครั้งในอีก **${waitSec} วินาที** ค่ะ` }
              ]
            }
          ]
        }).catch(() => {});
      }

      let currentPoints = 0;
      if (supabase) {
        const { data: ptRow } = await supabase
          .from('user_points')
          .select('points')
          .eq('discord_id', interaction.user.id)
          .maybeSingle();
        currentPoints = Number(ptRow?.points || 0);
      }

      if (currentPoints < MAIN_SKIP_COST) {
        return interaction.update({
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content:
                    `### <:strawberryv2:1548976664090779650>︲แต้มไม่พอสำหรับข้ามโจทย์\n` +
                    `> ต้องใช้ **${MAIN_SKIP_COST} แต้ม** แต่คุณมี **${currentPoints} แต้ม** ค่ะ`
                }
              ]
            }
          ]
        }).catch(() => {});
      }

      channelSkipCooldowns.set(interaction.channelId, Date.now());
      processingChannels.add(interaction.channelId);
      try {
        await deductPoints(supabase, interaction.user.id, MAIN_SKIP_COST);
        const skipperName = interaction.member?.displayName || interaction.user.username;
        const skippedAnswer = session.questionData?.answer || '-';

        if (session.messageId && interaction.channel) {
          interaction.channel.messages.fetch(session.messageId)
            .then((msg) => msg.edit({
              flags: FLAG_V2,
              components: [
                {
                  type: 17,
                  components: [
                    {
                      type: 10,
                      content:
                        `### ⏭️︲ข้ามโจทย์เรียบร้อยแล้ว\n` +
                        `> **เฉลย:** \`${skippedAnswer}\`\n` +
                        `-# ข้ามโดย **${skipperName}** (หัก ${MAIN_SKIP_COST} แต้ม)`
                    }
                  ]
                }
              ]
            }))
            .catch(() => {});
        }
        if (session.audioMessageId && interaction.channel) {
          interaction.channel.messages.delete(session.audioMessageId).catch(() => {});
        }

        activeSessions.delete(interaction.channelId);
        await interaction.update({
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content: `### ⏭️︲ข้ามโจทย์เรียบร้อยแล้ว (หัก ${MAIN_SKIP_COST} แต้ม)\n> กำลังส่งโจทย์ข้อใหม่ลงในช่องค่ะ 🐻`
                }
              ]
            }
          ]
        }).catch(() => {});

        await new Promise((r) => setTimeout(r, 700));
        await sendNextGameQuestion(client, supabase, interaction.channelId, session.gameId);
      } finally {
        processingChannels.delete(interaction.channelId);
      }
      return;
    }

    if (interaction.isButton() && interaction.customId.startsWith('mg_skip:')) {
      const gameId = parseInt(interaction.customId.split(':')[1], 10);
      const session = activeSessions.get(interaction.channelId);

      if (!session || session.gameId !== gameId || (session.messageId && interaction.message?.id !== session.messageId)) {
        return respondEphemeralSafe(interaction, {
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### ⚠️︲โจทย์ข้อนี้จบไปแล้วค่ะ\n> กรุณาเล่นโจทย์ข้อล่าสุดด้านล่างนะคะ' }
              ]
            }
          ]
        }, false);
      }

      if (processingChannels.has(interaction.channelId)) {
        return respondEphemeralSafe(interaction, {
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: '### ⏳︲กำลังเปลี่ยนโจทย์ข้อใหม่ค่ะ\n> กรุณารอสักครู่นะคะ' }
              ]
            }
          ]
        }, false);
      }

      const lastSkipAt = channelSkipCooldowns.get(interaction.channelId) || 0;
      const skipCdRemainingMs = 10000 - (Date.now() - lastSkipAt);
      if (skipCdRemainingMs > 0) {
        const waitSec = Math.ceil(skipCdRemainingMs / 1000);
        return respondEphemeralSafe(interaction, {
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                { type: 10, content: `### ⏳︲กรุณารอสักครู่\n> สามารถกดข้ามโจทย์ได้อีกครั้งในอีก **${waitSec} วินาที** ค่ะ` }
              ]
            }
          ]
        }, false);
      }

      let currentPoints = 0;
      if (supabase) {
        const { data: ptRow } = await supabase
          .from('user_points')
          .select('points')
          .eq('discord_id', interaction.user.id)
          .maybeSingle();
        currentPoints = Number(ptRow?.points || 0);
      }

      if (currentPoints < MAIN_SKIP_COST) {
        return respondEphemeralSafe(interaction, {
          flags: FLAG_V2 | FLAG_EPHEMERAL,
          components: [
            {
              type: 17,
              components: [
                {
                  type: 10,
                  content:
                    `### <:strawberryv2:1548976664090779650>︲แต้มไม่พอสำหรับข้ามโจทย์\n` +
                    `> ต้องใช้ **${MAIN_SKIP_COST} แต้ม** แต่คุณมี **${currentPoints} แต้ม** ค่ะ`
                }
              ]
            }
          ]
        }, false);
      }

      const remainingAfter = currentPoints - MAIN_SKIP_COST;
      return respondEphemeralSafe(interaction, {
        flags: FLAG_V2 | FLAG_EPHEMERAL,
        components: [
          {
            type: 17,
            components: [
              {
                type: 10,
                content:
                  `### ⏭️︲ยืนยันการข้ามโจทย์\n` +
                  `> ต้องการใช้ **${MAIN_SKIP_COST} แต้ม** เพื่อข้ามโจทย์ข้อนี้ใช่ไหมคะ?\n` +
                  `> - แต้มปัจจุบัน: **${currentPoints}** แต้ม\n` +
                  `> - หักค่าข้าม: **-${MAIN_SKIP_COST}** แต้ม\n` +
                  `> - คงเหลือหลังข้าม: **${remainingAfter}** แต้ม`
              },
              { type: 14, spacing: 1, divider: false },
              {
                type: 1,
                components: [
                  {
                    type: 2,
                    style: 4,
                    label: `ยืนยัน (-${MAIN_SKIP_COST} แต้ม)`,
                    custom_id: `mg_skip_confirm:${session.gameId}:${session.messageId || ''}`
                  },
                  {
                    type: 2,
                    style: 2,
                    label: 'ยกเลิก',
                    custom_id: `mg_skip_cancel:${session.gameId}`
                  }
                ]
              }
            ]
          }
        ]
      }, false);
    }

    // 2. Button Interactions (Game 9 & 10) — INSTANT RESPONSE & CONCURRENCY LOCKED
    if (interaction.isButton() && (interaction.customId.startsWith('mg_opt_') || interaction.customId.startsWith('kuma_mg_opt_') || interaction.customId.startsWith('akari_mg_opt_'))) {
      const parts = interaction.customId.split('_'); // mg_opt_{gameId}_{choiceIndex}_{timestamp} or kuma_mg_opt_{gameId}_{choiceIndex}_{timestamp}
      const isShort = interaction.customId.startsWith('mg_opt_');
      const gameId = parseInt(parts[isShort ? 2 : 3], 10);
      const choiceIndex = parseInt(parts[isShort ? 3 : 4], 10);

      const session = activeSessions.get(interaction.channelId);
      if (!session || session.gameId !== gameId) {
        // Auto-Heal: ถ้าเซสชันขาดหลุดไป ให้สร้างโจทย์ข้อใหม่ส่งเข้าช่องนี้ให้อัตโนมัติทันที!
        sendNextGameQuestion(client, supabase, interaction.channelId, gameId).catch((err) => logInteractionError('auto-heal spawn failed', err));
        return respondEphemeralSafe(interaction, { content: 'โจทย์ข้อนี้จบไปแล้วค่ะ! กำลังส่งโจทย์ข้อใหม่ให้ในช่องเรียบร้อยแล้วนะคะ 🎮' }, false);
      }

      // Message ID strict check: reject interactions on old question messages
      if (session.messageId && interaction.message.id !== session.messageId) {
        return respondEphemeralSafe(interaction, { content: 'ข้อความนี้เป็นโจทย์ข้อเก่าแล้วนะคะ กรุณาตอบที่ข้อความล่าสุดในช่องค่ะ 🎮' }, false);
      }

      // Lock check: ignore if another win is currently processing for this channel
      if (processingChannels.has(interaction.channelId)) {
        return respondEphemeralSafe(interaction, { content: 'กำลังเปลี่ยนโจทย์ข้อใหม่ค่ะ กรุณารอแปปนึงนะคะ' }, false);
      }

      const questionData = session.questionData;
      const selectedChoice = questionData.options[choiceIndex];
      const isCorrect = gameId === 20
        ? String(choiceIndex + 1) === String(questionData.answer || '').trim()
        : String(selectedChoice).trim().toLowerCase() === String(questionData.answer).trim().toLowerCase();
      const userId = interaction.user.id;

      // ── Global Wrong Cooldown Check ─────────────────────────────────
      const cooldownCheck = checkUserWrongCooldown(userId);
      if (cooldownCheck.inCooldown) {
        return respondEphemeralSafe(interaction, {
          content: `⏳ คุณกำลังติดคูลดาวน์จากการตอบผิด กรุณารออีก <t:${cooldownCheck.expireTs}:R> ก่อนกดใหม่อีกครั้งนะคะ`,
        }, false);
      }

      // ── Cross-Channel Feasibility Guard ─────────────────────────────
      const feasibility = checkCrossChannelFeasibility(userId, interaction.channelId, gameId);
      if (!feasibility.allowed) {
        if (feasibility.reason === 'IN_FLIGHT_CONFLICT') {
          return respondEphemeralSafe(interaction, {
            content: '⚠️ กำลังประมวลผลคำตอบจากเกมอื่นอยู่ กรุณารอสักครู่นะคะ 🐻',
          }, false);
        }
        console.log(`[minigames] 🛡️ Blocked concurrent attempt by User: ${interaction.user.tag || interaction.user.username} (${userId}) (from Game ${feasibility.fromGameId} to Game ${feasibility.toGameId} in ${feasibility.elapsed}ms, required >= ${feasibility.requiredMs}ms)`);
        return respondEphemeralSafe(interaction, {
          content: '⚠️ ตรวจพบการเล่นหลายเกมพร้อมกัน กรุณารอสักครู่แล้วลองใหม่อีกครั้งนะคะ (เล่นทีละเกมนะคะ 🐻)',
        }, false);
      }

      // Record this user action
      recordUserAction(userId, interaction.channelId, gameId);

      if (!isCorrect) {
        const penalty = Math.floor(Math.random() * 11) + 5; // 5-15
        const endTs = Math.ceil((Date.now() + WRONG_COOLDOWN_MS) / 1000);
        userWrongCooldowns.set(userId, Date.now() + WRONG_COOLDOWN_MS);

        if (supabase) {
          deductPoints(supabase, userId, penalty).catch(err => {
            console.error('[minigames] deductPoints error:', err.message);
          });
        }

        const penaltyPayload = buildMainBotPenaltyPayload(userId, penalty, endTs);
        return respondEphemeralSafe(interaction, penaltyPayload, false);
      }

      // Correct Answer! Lock user in-flight, lock channel & clear session immediately
      userInFlightProcessing.add(userId);
      processingChannels.add(interaction.channelId);
      activeSessions.delete(interaction.channelId);
      if (supabase) {
        Promise.resolve(supabase.from('minigame_active_sessions').delete().eq('channel_id', interaction.channelId)).catch(() => { });
      }

      // Fallback safety timeout: Auto-release lock after 10s if process stalls
      const safetyLockTimeout = setTimeout(() => {
        userInFlightProcessing.delete(userId);
        if (processingChannels.has(interaction.channelId)) {
          console.warn(`[minigames] Auto-releasing stuck lock for channel ${interaction.channelId}`);
          processingChannels.delete(interaction.channelId);
        }
      }, 10000);

      try {
        // 1. Immediately update interaction UI to show winner (Ultra-Fast response!)
        const winnerName = interaction.user.displayName || interaction.user.username;
        const winnerPayload = buildWinnerPayload(gameId, questionData, winnerName);
        let updated = false;
        try {
          await withTransientRetry(() => interaction.update(winnerPayload));
          updated = true;
        } catch (updErr) {
          logInteractionError('winner interaction.update failed', updErr, interaction);
        }
        if (!updated && session.messageId && interaction.channel) {
          const fallbackMsg = await interaction.channel.messages.fetch(session.messageId).catch(() => null);
          if (fallbackMsg) {
            await fallbackMsg.edit(winnerPayload).catch((e) => logInteractionError('winner fallback edit failed', e, interaction));
          }
        }

        // 2. Process points and DB recording asynchronously in background
        const member = interaction.member;
        const basePoints = questionData.rewardPoints || 3;
        const pointsEarned = hasVipMinigameRole(member) ? (basePoints * 2) : basePoints;

        if (supabase) {
          addPointsWithCap(supabase, member, userId, pointsEarned)
            .then((pointResult) => {
              const awarded = pointResult && typeof pointResult.awarded === 'number' ? pointResult.awarded : 0;
              return supabase.from('minigame_wins').insert({
                discord_id: userId,
                game_id: gameId,
                points_earned: pointsEarned,
                points_awarded: awarded
              });
            })
            .catch(err => {
              console.error('[minigames] Error processing win points for Game 9/10:', err.message);
              supabase.from('minigame_wins').insert({
                discord_id: userId,
                game_id: gameId,
                points_earned: pointsEarned,
                points_awarded: pointsEarned
              }).catch(e => console.error('[minigames] Fallback win stat insert failed:', e.message));
            });

          // ── Daily Quest Progress (minigame_win & minigame_play) ─────────────
          processTriggerEvent(client, supabase, interaction.user, 'minigame_win', {
            channelId: interaction.channelId,
            parentId: interaction.channel?.parentId,
            gameId: Number(gameId),
            member: interaction.member,
            amount: 1
          }).catch(err => console.error('[minigames] Daily Quest minigame_win error:', err.message));

          processTriggerEvent(client, supabase, interaction.user, 'minigame_play', {
            channelId: interaction.channelId,
            parentId: interaction.channel?.parentId,
            gameId: Number(gameId),
            member: interaction.member,
            amount: 1
          }).catch(err => console.error('[minigames] Daily Quest minigame_play error:', err.message));
        }

        // 3. Post next question with minimal delay
        setTimeout(() => {
          sendNextGameQuestion(client, supabase, interaction.channelId, gameId)
            .finally(() => {
              clearTimeout(safetyLockTimeout);
              userInFlightProcessing.delete(userId);
            })
            .catch((err) => {
              console.error(`[minigames] Error in sendNextGameQuestion for Game ${gameId}:`, err);
              clearTimeout(safetyLockTimeout);
              userInFlightProcessing.delete(userId);
              processingChannels.delete(interaction.channelId);
            });
        }, 400);
      } catch (err) {
        console.error('[minigames] Error processing correct answer interaction:', err.message);
        clearTimeout(safetyLockTimeout);
        userInFlightProcessing.delete(userId);
        processingChannels.delete(interaction.channelId);
      }
    }

    // 2.5 Button Interactions: Game 13 (Sentence Builder) — Per-User Ephemeral Flow
    if (interaction.isButton() && (interaction.customId.startsWith('mg_sb_') || interaction.customId.startsWith('mg_sb_reset_'))) {
      const channelId = interaction.channelId;
      const userId = interaction.user.id;

      const isReset = interaction.customId.startsWith('mg_sb_reset_');
      const parts = interaction.customId.split('_');
      // For reset: mg_sb_reset_{gameId}_{msgIdOrTs} -> parts[3] is gameId, parts[4] is msgIdOrTs
      // For choice: mg_sb_{gameId}_{choiceIndex}_{msgIdOrTs} -> parts[2] is gameId, parts[3] is choiceIndex, parts[4] is msgIdOrTs
      const targetGameId = parseInt(isReset ? parts[3] : parts[2], 10);
      if (targetGameId !== 13) return;

      const isEphemeralInteraction = Boolean(
        interaction.message &&
        (interaction.message.flags?.has(MessageFlags.Ephemeral) || (interaction.message.flags?.bitfield & 64))
      );
      const roundMsgId = parts[4] && parts[4].length >= 17 ? parts[4] : null;

      try {
        const session = activeSessions.get(channelId);

        if (!session || session.gameId !== targetGameId || (roundMsgId && session.messageId && roundMsgId !== session.messageId)) {
          if (!session || session.gameId !== targetGameId) {
            sendNextGameQuestion(client, supabase, channelId, targetGameId).catch((err) => logInteractionError('auto-heal Game 13 failed', err));
          }
          return respondEphemeralSafe(
            interaction,
            {
              content: '⚠️ โจทย์ข้อนี้จบไปแล้วค่ะ! กรุณากดเล่นที่ข้อความโจทย์ล่าสุดในช่องนะคะ 🎮',
              components: []
            },
            isEphemeralInteraction
          );
        }

        if (processingChannels.has(channelId)) {
          return respondEphemeralSafe(
            interaction,
            { content: 'กำลังเปลี่ยนโจทย์ข้อใหม่ค่ะ กรุณารอแปปนึงนะคะ' },
            false
          );
        }

        const feasibility = checkCrossChannelFeasibility(userId, channelId, targetGameId);
        if (!feasibility.allowed) {
          return respondEphemeralSafe(
            interaction,
            { content: '⚠️ ตรวจพบการเล่นหลายเกมพร้อมกัน กรุณารอสักครู่แล้วลองใหม่อีกครั้งนะคะ (เล่นทีละเกมนะคะ 🐻)' },
            false
          );
        }
        recordUserAction(userId, channelId, targetGameId);

        const questionData = session.questionData;
        const correctWords = questionData.correctWords || String(questionData.answer || '').split(/[,|]/).map(s => s.trim()).filter(Boolean);
        const allOptions = questionData.options || [];
        const userKey = `${channelId}:${userId}:${session.messageId}`;
        const roundTag = session.messageId || Date.now();

        // ── Handle Reset Button ──
        if (isReset) {
          userSentenceProgress.delete(userKey);

          const btnRows = [];
          const btnStyles = [2, 1, 2, 1, 2, 1];
          const buttons = allOptions.map((optLabel, idx) => ({
            style: btnStyles[idx % btnStyles.length],
            type: 2,
            label: String(optLabel || ' ').slice(0, 80),
            custom_id: `mg_sb_${targetGameId}_${idx}_${roundTag}`
          }));
          for (let i = 0; i < buttons.length; i += 5) {
            btnRows.push({ type: 1, components: buttons.slice(i, i + 5) });
          }

          const templateStr = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : '') || '';
          let maskedPreview = templateStr;
          for (let i = 1; i <= correctWords.length; i++) {
            maskedPreview = maskedPreview.replace(new RegExp(`\\{${i}\\}`, 'g'), '`[ ___ ]`');
          }

          const resetPayload = {
            content: `🔄 **รีเซ็ตประโยคเรียบร้อยแล้วค่ะ!**\n> 📝 โจทย์: **${questionData.wordOrQuestion}**\n> 🔤 กำลังต่อ: ${maskedPreview}\n\n👉 เลือกคำแรกด้านล่างได้เลยค่ะ:`,
            components: btnRows
          };

          return respondEphemeralSafe(interaction, resetPayload, isEphemeralInteraction);
        }

        // ── Global Wrong Cooldown Check ──
        const cooldownCheck = checkUserWrongCooldown(interaction.user.id);
        if (cooldownCheck.inCooldown) {
          return respondEphemeralSafe(
            interaction,
            { content: `⏳ คุณกำลังติดคูลดาวน์จากการตอบผิด กรุณารออีก <t:${cooldownCheck.expireTs}:R> ก่อนกดใหม่อีกครั้งนะคะ` },
            false
          );
        }

        // ── Handle Word Choice Click ──
        const choiceIndex = parseInt(parts[3], 10);
        const clickedWord = allOptions[choiceIndex];

        let progress = userSentenceProgress.get(userKey) || { pickedIndices: [], pickedWords: [] };

        if (progress.pickedIndices.includes(choiceIndex)) {
          return respondEphemeralSafe(
            interaction,
            { content: `คุณได้เลือกคำว่า **"${clickedWord}"** ไปแล้วค่ะ กรุณาเลือกคำถัดไปนะคะ!` },
            false
          );
        }

        const nextExpectedWord = correctWords[progress.pickedWords.length];
        const isCorrectWord = String(clickedWord || '').trim().toLowerCase() === String(nextExpectedWord || '').trim().toLowerCase();

        // Case 1: Wrong word / Wrong order -> Immediate penalty & cooldown
        if (!isCorrectWord) {
          userSentenceProgress.delete(userKey);
          const penalty = Math.floor(Math.random() * 11) + 5; // 5-15
          const endTs = Math.ceil((Date.now() + WRONG_COOLDOWN_MS) / 1000);
          userWrongCooldowns.set(interaction.user.id, Date.now() + WRONG_COOLDOWN_MS);

          if (supabase) {
            deductPoints(supabase, interaction.user.id, penalty).catch(err => {
              console.error('[minigames] deductPoints error (sentence):', err.message);
            });
          }

          if (isEphemeralInteraction) {
            // อัปเดตข้อความ Ephemeral เดิมด้วย Text format เพื่อไม่ให้ขัดแย้งกับ FLAG_V2 ของ Discord API
            return respondEphemeralSafe(
              interaction,
              {
                content: `<:68440x:1358584606911369226> <@${interaction.user.id}> ตอบไม่ถูก โดนหัก <:strawberryv2:1520439075100688614> **-${penalty}** ติดคูลดาวน์ <t:${endTs}:R>\n-# เมื่อท่านตอบผิดจะติดคูลดาวน์ทุกเกม เพื่อป้องกันการสลับห้องสแปม`,
                components: []
              },
              true
            );
          }

          const penaltyPayload = buildMainBotPenaltyPayload(interaction.user.id, penalty, endTs);
          return respondEphemeralSafe(interaction, penaltyPayload, false);
        }

        // Case 2: Correct word!
        progress.pickedIndices.push(choiceIndex);
        progress.pickedWords.push(clickedWord);

        const isCompleted = progress.pickedWords.length >= correctWords.length;

        if (!isCompleted) {
          // Cap userSentenceProgress size to avoid memory leak
          if (userSentenceProgress.size > 300) {
            const oldestKey = userSentenceProgress.keys().next().value;
            userSentenceProgress.delete(oldestKey);
          }
          userSentenceProgress.set(userKey, progress);

          const remainingButtons = [];
          allOptions.forEach((optLabel, idx) => {
            if (!progress.pickedIndices.includes(idx)) {
              remainingButtons.push({
                style: 1,
                type: 2,
                label: String(optLabel || ' ').slice(0, 80),
                custom_id: `mg_sb_${targetGameId}_${idx}_${roundTag}`
              });
            }
          });

          // Add Reset button
          remainingButtons.push({
            style: 4,
            type: 2,
            label: '︲เริ่มใหม่',
            emoji: { name: '🔄' },
            custom_id: `mg_sb_reset_${targetGameId}_${roundTag}`
          });

          const btnRows = [];
          for (let i = 0; i < remainingButtons.length; i += 5) {
            btnRows.push({ type: 1, components: remainingButtons.slice(i, i + 5) });
          }

          const templateStr = questionData.englishTemplate || (Array.isArray(questionData.hints) ? questionData.hints[0] : '') || '';
          let previewStr = templateStr;
          for (let i = 1; i <= correctWords.length; i++) {
            if (i <= progress.pickedWords.length) {
              previewStr = previewStr.replace(new RegExp(`\\{${i}\\}`, 'g'), `**${progress.pickedWords[i - 1]}**`);
            } else {
              previewStr = previewStr.replace(new RegExp(`\\{${i}\\}`, 'g'), '`[ ___ ]`');
            }
          }

          const stepPayload = {
            content: `✅ ถูกต้อง! ต่อคำถัดไปได้เลยค่ะ (เหลืออีก **${correctWords.length - progress.pickedWords.length}** คำ)\n> 📝 โจทย์: **${questionData.wordOrQuestion}**\n> 🔤 กำลังต่อ: ${previewStr}`,
            components: btnRows
          };

          return respondEphemeralSafe(interaction, stepPayload, isEphemeralInteraction);
        }

        // Case 3: Completed & WINNER!
        // Clear all participants' partial progress in this channel for this question to free memory
        for (const key of userSentenceProgress.keys()) {
          if (key.startsWith(`${channelId}:`)) {
            userSentenceProgress.delete(key);
          }
        }

        if (processingChannels.has(channelId) || userInFlightProcessing.has(userId)) {
          return respondEphemeralSafe(
            interaction,
            {
              content: 'คุณต่อคำได้ถูกต้องแล้วค่ะ แต่มีผู้เล่นคนอื่นตอบเสร็จก่อนหน้าไปเสี้ยววินาที! 🎮',
              components: []
            },
            isEphemeralInteraction
          );
        }

        userInFlightProcessing.add(userId);
        processingChannels.add(channelId);
        activeSessions.delete(channelId);
        if (supabase) {
          Promise.resolve(supabase.from('minigame_active_sessions').delete().eq('channel_id', channelId)).catch(() => { });
        }

        const safetyLockTimeout = setTimeout(() => {
          userInFlightProcessing.delete(userId);
          if (processingChannels.has(channelId)) {
            processingChannels.delete(channelId);
          }
        }, 10000);

        try {
          const winnerName = interaction.user.displayName || interaction.user.username;
          const winnerPayload = buildWinnerPayload(targetGameId, questionData, winnerName);

          await respondEphemeralSafe(
            interaction,
            {
              content: `🎉 **ยอดเยี่ยมมากค่ะ! คุณต่อประโยคถูกต้องครบถ้วนเป็นคนแรก!**\n> 🌟 รางวัล: **+${questionData.rewardPoints || 4} แต้ม**`,
              components: []
            },
            isEphemeralInteraction
          );

          if (session.messageId) {
            const publicMsg = await interaction.channel.messages.fetch(session.messageId).catch(() => null);
            if (publicMsg) {
              await publicMsg.edit(winnerPayload).catch((e) => logInteractionError('Game 13 public winner edit failed', e));
            }
          }

          const member = interaction.member;
          const basePoints = questionData.rewardPoints || 4;
          const pointsEarned = hasVipMinigameRole(member) ? (basePoints * 2) : basePoints;

          if (supabase) {
            addPointsWithCap(supabase, member, userId, pointsEarned)
              .then((pointResult) => {
                const awarded = pointResult && typeof pointResult.awarded === 'number' ? pointResult.awarded : 0;
                return supabase.from('minigame_wins').insert({
                  discord_id: userId,
                  game_id: targetGameId,
                  points_earned: pointsEarned,
                  points_awarded: awarded
                });
              })
              .catch(err => {
                console.error(`[minigames] Error awarding points for Game ${targetGameId}:`, err.message);
                supabase.from('minigame_wins').insert({
                  discord_id: userId,
                  game_id: targetGameId,
                  points_earned: pointsEarned,
                  points_awarded: pointsEarned
                }).catch(e => console.error('[minigames] Fallback win stat insert failed:', e.message));
              });

            // ── Daily Quest Progress (minigame_win & minigame_play) ─────────────
            processTriggerEvent(client, supabase, interaction.user, 'minigame_win', {
              channelId: channelId,
              parentId: interaction.channel?.parentId,
              gameId: Number(targetGameId),
              member: interaction.member,
              amount: 1
            }).catch(err => console.error('[minigames] Daily Quest minigame_win error:', err.message));

            processTriggerEvent(client, supabase, interaction.user, 'minigame_play', {
              channelId: channelId,
              parentId: interaction.channel?.parentId,
              gameId: Number(targetGameId),
              member: interaction.member,
              amount: 1
            }).catch(err => console.error('[minigames] Daily Quest minigame_play error:', err.message));
          }

          setTimeout(() => {
            sendNextGameQuestion(client, supabase, channelId, targetGameId)
              .finally(() => {
                clearTimeout(safetyLockTimeout);
                userInFlightProcessing.delete(userId);
              })
              .catch(err => {
                console.error(`[minigames] Error in sendNextGameQuestion for Game ${targetGameId}:`, err);
                clearTimeout(safetyLockTimeout);
                userInFlightProcessing.delete(userId);
                processingChannels.delete(channelId);
              });
          }, 1500);

        } catch (err) {
          console.error(`[minigames] Error in Game ${targetGameId} win handler:`, err);
          clearTimeout(safetyLockTimeout);
          userInFlightProcessing.delete(userId);
          processingChannels.delete(channelId);
        }
      } catch (err) {
        console.error(`[minigames] Top-level error in Game ${targetGameId} interaction handler:`, err);
      }
      return;
    }

  });

  // 3. Chat Message Listener for Games 1-8 — ULTRA-FAST & CONCURRENCY LOCKED
  client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.guild) return;

    // Lock check: ignore if another win is currently processing for this channel
    if (processingChannels.has(message.channelId)) return;

    // Find which game belongs to this channel
    let matchedGameId = null;
    for (const [gId, gInfo] of Object.entries(GAME_CHANNELS)) {
      if (gInfo.id === message.channelId) {
        matchedGameId = parseInt(gId, 10);
        break;
      }
    }

    // Ignore if not a game channel or if it's game 8, 9, 10, 12, 13, 14 (which use buttons)
    if (!matchedGameId || [8, 9, 10, 12, 13, 14, 15, 16].includes(matchedGameId)) return;

    const session = activeSessions.get(message.channelId);
    if (!session || session.gameId !== matchedGameId) {
      const gInfo = GAME_CHANNELS[matchedGameId];
      if (gInfo && gInfo.isEnabled !== false) {
        // Auto-Heal: หากเซสชันหลุดไป และเกมเปิดใช้งานอยู่ ให้เปิดเกมและส่งโจทย์ข้อใหม่เข้าช่องนี้ให้อัตโนมัติทันที
        sendNextGameQuestion(client, supabase, message.channelId, matchedGameId).catch(() => { });
      }
      return;
    }

    const userText = message.content.trim();
    const correctAnswer = String(session.questionData?.answer || '').trim();
    const userId = message.author.id;

    // ── Guard: ถ้าเซสชันไม่มีคำตอบ หรือคำตอบเป็นค่าว่าง ห้ามหักแต้มเด็ดขาด ให้สปอว์นข้อใหม่ทันที ──
    if (!correctAnswer) {
      console.warn(`[minigames] ⚠️ Session for Game ${matchedGameId} (${message.channelId}) missing answer. Auto-healing with fresh question...`);
      sendNextGameQuestion(client, supabase, message.channelId, matchedGameId).catch(() => { });
      return;
    }

    // ── Global Wrong Cooldown Check ─────────────────────────────────
    const cooldownCheck = checkUserWrongCooldown(userId);
    if (cooldownCheck.inCooldown) {
      message.delete().catch(() => { });
      const warnMsg = await message.channel.send({
        content: `${message.author} ⏳ คุณกำลังติดคูลดาวน์จากการตอบผิด กรุณารออีก <t:${cooldownCheck.expireTs}:R> ก่อนพิมพ์ใหม่นะคะ`
      }).catch(() => null);
      if (warnMsg) {
        setTimeout(() => warnMsg.delete().catch(() => { }), 5000);
      }
      return;
    }

    // ── Cross-Channel Feasibility Guard ─────────────────────────────
    const feasibility = checkCrossChannelFeasibility(userId, message.channelId, matchedGameId);
    if (!feasibility.allowed) {
      // ลบข้อความที่ตอบมาทิ้งเงียบๆ โดยไม่หักแต้ม ไม่นับเควส และไม่แจกแต้ม
      message.delete().catch(() => { });
      if (feasibility.reason === 'CROSS_CHANNEL_TOO_FAST') {
        console.log(`[minigames] 🛡️ Blocked concurrent attempt by User: ${message.author.tag || message.author.username} (${userId}) (from Game ${feasibility.fromGameId} to Game ${feasibility.toGameId} in ${feasibility.elapsed}ms, required >= ${feasibility.requiredMs}ms)`);
      }
      return;
    }

    // บันทึก action สำหรับผู้เล่นคนนี้
    recordUserAction(userId, message.channelId, matchedGameId);

    // Check correctness: exact comparison for Thai, case-insensitive for English
    const isThaiGame = matchedGameId === 1 || matchedGameId === 4 || matchedGameId === 6 || matchedGameId === 11;
    const isCorrect = matchedGameId === 19
      ? normalizeThaiProvinceName(userText) === normalizeThaiProvinceName(correctAnswer)
      : isThaiGame
        ? userText === correctAnswer
        : userText.toLowerCase() === correctAnswer.toLowerCase();

    if (!isCorrect) {
      // Delete wrong text message asynchronously
      message.delete().catch(() => { });

      const penalty = Math.floor(Math.random() * 11) + 5; // 5-15
      const endTs = Math.ceil((Date.now() + WRONG_COOLDOWN_MS) / 1000);
      userWrongCooldowns.set(userId, Date.now() + WRONG_COOLDOWN_MS);

      if (supabase) {
        deductPoints(supabase, userId, penalty).catch(err => {
          console.error('[minigames] deductPoints error (text game):', err.message);
        });
      }

      // Send penalty notice Component V2 (auto-delete after 5s)
      const penaltyPayload = buildMainBotPenaltyPayload(userId, penalty, endTs);
      const penaltyMsg = await message.channel.send(penaltyPayload).catch(() => null);
      if (penaltyMsg) {
        setTimeout(() => penaltyMsg.delete().catch(() => { }), 5000);
      }
      return;
    }

    // Right Answer! Lock user in-flight, lock channel & clear session immediately
    userInFlightProcessing.add(userId);
    processingChannels.add(message.channelId);
    activeSessions.delete(message.channelId);
    if (supabase) {
      Promise.resolve(supabase.from('minigame_active_sessions').delete().eq('channel_id', message.channelId)).catch(() => { });
    }

    const safetyLockTimeout = setTimeout(() => {
      userInFlightProcessing.delete(userId);
      if (processingChannels.has(message.channelId)) {
        console.warn(`[minigames] Auto-releasing stuck lock for channel ${message.channelId}`);
        processingChannels.delete(message.channelId);
      }
    }, 10000);

    try {
      // 1. Instantly react checkmark to winner message (non-blocking UI)
      message.react(CHECKMARK_EMOJI_ID).catch(() => { });

      // Delete Component V2 card message for Game 5 & 11 (keep MP3 audio message)
      if ((matchedGameId === 5 || matchedGameId === 11) && session.messageId) {
        message.channel.messages.delete(session.messageId).catch(() => { });
      } else if (session.messageId) {
        // Edit previous question message for other games to show solved state
        const winnerName = message.member?.displayName || message.author.username;
        message.channel.messages.fetch(session.messageId)
          .then(oldMsg => {
            if (oldMsg) {
              const gameTitle = GAME_CHANNELS[matchedGameId]?.name || 'มินิเกม';
              oldMsg.edit({
                flags: FLAG_V2,
                components: [{
                  type: 17,
                  components: [
                    {
                      type: 10,
                      content: `### <:bee20000:1256669436350562355>︲__\` 𝖦𝖺𝗆𝖾 ₊ ${gameTitle} 𓂃 \`__\n# ${correctAnswer}\n-# ✅ @${winnerName} ตอบถูกเรียบร้อยแล้วค่ะ`
                    }
                  ]
                }]
              }).catch((err) => logInteractionError('oldMsg.edit failed', err));
            }
          })
          .catch(() => { });
      }

      // 3. Award points and record win stats asynchronously in background
      if (supabase) {
        const baseReward = session.questionData.rewardPoints || 3;
        const rewardPoints = hasVipMinigameRole(message.member) ? (baseReward * 2) : baseReward;
        addPointsWithCap(supabase, message.member, message.author.id, rewardPoints)
          .then((pointResult) => {
            const awarded = pointResult && typeof pointResult.awarded === 'number' ? pointResult.awarded : 0;
            return supabase.from('minigame_wins').insert({
              discord_id: message.author.id,
              game_id: matchedGameId,
              points_earned: rewardPoints,
              points_awarded: awarded
            });
          })
          .catch(err => {
            console.error('[minigames] Error processing win points for Game 1-8:', err.message);
            supabase.from('minigame_wins').insert({
              discord_id: message.author.id,
              game_id: matchedGameId,
              points_earned: rewardPoints,
              points_awarded: rewardPoints
            }).catch(e => console.error('[minigames] Fallback win stat insert failed:', e.message));
          });

        // ── Daily Quest Progress (minigame_win & minigame_play) ─────────────
        processTriggerEvent(client, supabase, message.author, 'minigame_win', {
          channelId: message.channelId,
          parentId: message.channel?.parentId,
          gameId: Number(matchedGameId),
          member: message.member,
          amount: 1
        }).catch(err => console.error('[minigames] Daily Quest minigame_win error:', err.message));

        processTriggerEvent(client, supabase, message.author, 'minigame_play', {
          channelId: message.channelId,
          parentId: message.channel?.parentId,
          gameId: Number(matchedGameId),
          member: message.member,
          amount: 1
        }).catch(err => console.error('[minigames] Daily Quest minigame_play error:', err.message));
      }

      // 4. Post next question Component V2 with minimal delay
      setTimeout(() => {
        sendNextGameQuestion(client, supabase, message.channelId, matchedGameId)
          .finally(() => {
            clearTimeout(safetyLockTimeout);
            userInFlightProcessing.delete(userId);
          })
          .catch((err) => {
            console.error(`[minigames] Error in sendNextGameQuestion for Game ${matchedGameId}:`, err);
            clearTimeout(safetyLockTimeout);
            userInFlightProcessing.delete(userId);
            processingChannels.delete(message.channelId);
          });
      }, 350);
    } catch (err) {
      console.error('[minigames] Error processing correct answer message:', err.message);
      clearTimeout(safetyLockTimeout);
      userInFlightProcessing.delete(userId);
      processingChannels.delete(message.channelId);
    }
  });

  console.log('[minigames] Module loaded successfully with State Persistence & Speed Optimization');
}

module.exports = { setupMinigames };
