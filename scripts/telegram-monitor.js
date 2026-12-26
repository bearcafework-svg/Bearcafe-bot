/**
 * scripts/telegram-monitor.js
 *
 * ระบบแจ้งเตือนและควบคุม PM2 ผ่าน Telegram สำหรับ Bear Café Bot & Kuma Bot
 * - รวม stack trace เป็นข้อความเดียว (Batch 1.5s) + Cooldown 60s + ตัดความยาวหลัง escapeHtml
 * - กรองเสียงรบกวน (Discord user/perm warnings, 5xx/Realtime 1006 แจ้งเฉพาะเมื่อเกิดซ้ำ >= 3 ครั้งใน 2 นาที)
 * - รวม Process Event (stop/exit/restart) เป็น 1 ข้อความ + ตรวจจับ Crash Loop
 * - แจ้งเตือน RAM / Disk VPS ล่วงหน้าทุก 5 นาที
 * - รองรับคำสั่งภาษาไทย + ปุ่มเมนูภาษาไทย + /commands สำหรับเช็กสถานะ, สุขภาพ, สถิติ, ดูล็อก, ปิดเสียง, รีสตาร์ท
 * - ล็อกสิทธิ์เฉพาะ TELEGRAM_CHAT_ID เท่านั้น
 */

require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const ws = require('ws');
if (!globalThis.WebSocket) {
  globalThis.WebSocket = ws;
}
const { createClient } = require('@supabase/supabase-js');

// 1. โหลดโมดูล PM2 (รองรับทั้งแบบติดตั้งในโปรเจกต์ และแบบ Global บน VPS)
let pm2;
try {
  pm2 = require('pm2');
} catch {
  try {
    const globalModulesPath = execSync('npm root -g').toString().trim();
    pm2 = require(path.join(globalModulesPath, 'pm2'));
  } catch (err) {
    console.error('❌ ไม่พบโมดูล pm2 กรุณารันคำสั่ง: npm install pm2');
    process.exit(1);
  }
}

// 2. ตั้งค่า Configuration
const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const CHAT_ID = String(process.env.TELEGRAM_CHAT_ID || '').trim();
const TARGET_APPS = (process.env.MONITOR_TARGETS || 'bearcafe-bot,kuma-bot')
  .split(',')
  .map((name) => name.trim().toLowerCase())
  .filter(Boolean);

const SELF_NAME = (process.env.name || 'bearcafe-monitor').toLowerCase();
const SELF_PM_ID = process.env.pm_id !== undefined ? Number(process.env.pm_id) : null;

const MAIN_HEALTH_PORT = Number(process.env.PORT || 8000);
const KUMA_HEALTH_PORT = Number(process.env.KUMA_HEALTH_PORT || 8002);

const ERROR_BATCH_MS = 1500;          // รอรวม chunk ของ stderr 1.5 วิ
const ERROR_COOLDOWN_MS = 60 * 1000;  // Cooldown 60 วิ ต่อ error pattern
const TRANSIENT_WINDOW_MS = 120 * 1000; // 2 นาที สำหรับตรวจจับ 5xx / Realtime 1006 ซ้ำ
const TRANSIENT_THRESHOLD = 3;        // แจ้งเตือนเมื่อเกิดซ้ำ >= 3 ครั้งใน 2 นาที
const PROCESS_MERGE_MS = 4500;        // รวม stop/exit/restart ภายใน 4.5 วิ เป็น 1 ข้อความ
const CRASH_LOOP_WINDOW_MS = 120 * 1000;
const CRASH_LOOP_THRESHOLD = 3;
const RESOURCE_CHECK_MS = 5 * 60 * 1000;
const RESOURCE_ALERT_COOLDOWN_MS = 30 * 60 * 1000;

if (!BOT_TOKEN || !CHAT_ID) {
  console.error('❌ กรุณาตั้งค่า TELEGRAM_BOT_TOKEN และ TELEGRAM_CHAT_ID ในไฟล์ .env');
  process.exit(1);
}

// Supabase client (สำหรับ /stats และ /health — Optional)
const SUPA_URL = (process.env.KUMA_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
const SUPA_KEY = (process.env.KUMA_SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const supabase = SUPA_URL && SUPA_KEY ? createClient(SUPA_URL, SUPA_KEY, { auth: { persistSession: false } }) : null;

// ─── State Trackers ─────────────────────────────────────────
const errorBatchMap = new Map();       // appName -> { lines: string[], timer }
const errorCooldownMap = new Map();    // key -> { lastSentAt, suppressedCount }
const transientTracker = new Map();    // appName:kind -> { timestamps: number[], lastAlertAt }
const processEventBatch = new Map();   // appName -> { events: string[], timer }
const restartHistoryMap = new Map();   // appName -> number[]
const resourceAlertMap = new Map();    // key -> lastAlertAt
let mutedUntil = 0;
let pollingStopped = false;
let lastUpdateId = 0;

// ─── Thai Reply Keyboard & Menus ────────────────────────────
const THAI_MAIN_KEYBOARD = {
  keyboard: [
    [{ text: '📊 สถานะบอท' }, { text: '🩺 เช็กสุขภาพ' }],
    [{ text: '📈 สถิติวันนี้' }, { text: '📜 ดูล็อก' }],
    [{ text: '🔕 ปิดเสียง 15 นาที' }, { text: '🔔 เปิดเสียง' }],
    [{ text: '📣 สถานะข่าวสาร' }, { text: '🔄 รีสตาร์ทบอท' }],
  ],
  resize_keyboard: true,
  is_persistent: true,
};

const ANNOUNCE_PROGRESS_PATH = path.join(__dirname, '../data/kuma-announce-progress.json');

// ─── Helpers ────────────────────────────────────────────────
function nowThai() {
  return new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' });
}

function getBangkokDateStr() {
  const d = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function safeHtmlBlock(rawText, maxEscapedLen = 3200) {
  const escaped = escapeHtml(rawText);
  if (escaped.length <= maxEscapedLen) return escaped;
  // ตัดที่ safe boundary (ไม่ตัดกลาง HTML entity &amp;/&lt;/&gt;)
  let cut = escaped.slice(0, maxEscapedLen);
  const lastAmp = cut.lastIndexOf('&');
  if (lastAmp !== -1 && lastAmp > cut.length - 6 && !cut.slice(lastAmp).includes(';')) {
    cut = cut.slice(0, lastAmp);
  }
  return `${cut}\n... (ตัดทอนข้อความ)`;
}

function formatUptime(ms) {
  if (!ms || ms < 0) return '-';
  const totalSec = Math.floor(ms / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  if (d > 0) return `${d}วัน ${h}ชม ${m}น`;
  if (h > 0) return `${h}ชม ${m}น`;
  return `${m}น`;
}

function formatMB(bytes) {
  if (!bytes || isNaN(bytes)) return '0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

function resolveAppAlias(input) {
  const s = String(input || '').trim().toLowerCase();
  if (!s) return null;
  if (['kuma', 'kuma-bot', 'คุมะ', 'บอทคุมะ'].includes(s)) return 'kuma-bot';
  if (['main', 'prod', 'bearcafe', 'bearcafe-bot', 'bearcafe-prod', 'บอทหลัก', 'หลัก'].includes(s)) return 'bearcafe-bot';
  if (['dev', 'bearcafe-dev'].includes(s)) return 'bearcafe-dev';
  return s;
}

function isMuted() {
  if (!mutedUntil) return false;
  if (Date.now() >= mutedUntil) {
    mutedUntil = 0;
    return false;
  }
  return true;
}

function isTargetApp(proc) {
  if (!proc) return false;
  if (SELF_PM_ID !== null && proc.pm_id === SELF_PM_ID) return false;
  const name = String(proc.name || '').toLowerCase();
  if (!name || name === SELF_NAME) return false;
  if (TARGET_APPS.length === 0 || TARGET_APPS.includes('*')) return true;
  return TARGET_APPS.includes(name);
}

// ─── Noise & Transient Classifiers ──────────────────────────
function shouldIgnoreError(logText) {
  if (!logText) return true;
  const ignoredPatterns = [
    'Warning: Accessing non-existent property',
    'DeprecationWarning:',
    'ExperimentalWarning:',
    'MaxListenersExceededWarning:',
    // Discord user/guild permission & expired interaction noise
    'CHANNEL_PARENT_INVALID',
    'Missing Permissions',
    'Missing Access',
    'Cannot send messages to this user',
    'อาจปิด DM',
    'Unknown interaction',
    'Interaction has already been acknowledged',
    'Unknown Message',
    'Unknown Channel',
    'DiscordAPIError[50007]', // Cannot send DM
    'DiscordAPIError[50013]', // Missing Permissions
    'DiscordAPIError[50001]', // Missing Access
    'DiscordAPIError[10003]', // Unknown Channel
    'DiscordAPIError[10008]', // Unknown Message
    'DiscordAPIError[10062]', // Unknown Interaction
    'DiscordAPIError[40060]', // Already Acknowledged
    'DiscordAPIError[50035]', // Invalid Form Body
    'ขาดสิทธิ์ SendMessages',
    'ขาดสิทธิ์ EmbedLinks',
    'ส่ง DM ไม่สำเร็จ',
  ];
  return ignoredPatterns.some((pattern) => logText.includes(pattern));
}

function getTransientKind(logText) {
  if (!logText) return null;
  if (
    logText.includes('Service Unavailable') ||
    logText.includes('(Transient 50') ||
    logText.includes('status: 503') ||
    logText.includes('status: 502') ||
    logText.includes('status: 504')
  ) {
    return 'discord_5xx';
  }
  if (
    logText.includes('socket closed: 1006') ||
    logText.includes('status=CHANNEL_ERROR') ||
    logText.includes('status=TIMED_OUT')
  ) {
    return 'supabase_realtime';
  }
  return null;
}

// ─── Telegram API Helpers ───────────────────────────────────
async function tgApi(method, payload = {}, timeoutMs = 15000, silent = false) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await res.json();
    if (!data.ok && !silent) {
      console.error(`[TelegramMonitor] API ${method} error:`, data.description);
    }
    return data;
  } catch (err) {
    if (err.name !== 'AbortError' && !silent) {
      console.error(`[TelegramMonitor] Network ${method} error:`, err.message);
    }
    return { ok: false, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function sendTelegram(htmlMessage, extra = {}) {
  return tgApi('sendMessage', {
    chat_id: CHAT_ID,
    text: htmlMessage,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    ...extra,
  });
}

async function registerBotCommands() {
  await tgApi('setMyCommands', {
    commands: [
      { command: 'menu', description: 'เปิดปุ่มเมนูภาษาไทย' },
      { command: 'status', description: 'ดูสถานะบอททั้งหมดและ RAM/Disk VPS' },
      { command: 'health', description: 'เช็กสุขภาพบอทและฐานข้อมูล Supabase' },
      { command: 'stats', description: 'ดูสถิติบอทคุมะและระบบวันนี้' },
      { command: 'logs', description: 'ดูล็อกล่าสุด (เช่น /logs kuma-bot)' },
      { command: 'mute', description: 'ปิดเสียงแจ้งเตือนชั่วคราว (เช่น /mute 15)' },
      { command: 'unmute', description: 'เปิดเสียงแจ้งเตือนกลับทันที' },
      { command: 'restart', description: 'รีสตาร์ทบอท (มีปุ่มยืนยัน)' },
    ],
  });
}

// ─── PM2 Async Helpers ──────────────────────────────────────
function pm2List() {
  return new Promise((resolve, reject) => {
    pm2.list((err, list) => (err ? reject(err) : resolve(list || [])));
  });
}

function pm2Restart(appName) {
  return new Promise((resolve, reject) => {
    pm2.restart(appName, (err, proc) => (err ? reject(err) : resolve(proc)));
  });
}

function readTailLines(filePath, lineCount = 25) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, 32 * 1024);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, Math.max(0, stat.size - readSize));
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
    return lines.slice(-lineCount).join('\n');
  } catch (err) {
    return `(อ่านไฟล์ไม่สำเร็จ: ${err.message})`;
  }
}

function getVpsDiskInfo() {
  if (process.platform === 'win32') return null;
  try {
    const out = execSync('df -P /', { encoding: 'utf8', timeout: 3000 });
    const lines = out.trim().split('\n');
    if (lines.length < 2) return null;
    const parts = lines[1].trim().split(/\s+/);
    const totalKB = Number(parts[1]) || 0;
    const usedKB = Number(parts[2]) || 0;
    const pct = parseInt(String(parts[4] || '0').replace('%', ''), 10) || 0;
    return {
      usedGB: (usedKB / (1024 * 1024)).toFixed(1),
      totalGB: (totalKB / (1024 * 1024)).toFixed(1),
      percent: pct,
    };
  } catch {
    return null;
  }
}

// ─── Command Handlers ───────────────────────────────────────
async function handleStatusCommand() {
  try {
    const list = await pm2List();
    const lines = [`📊 <b>สถานะระบบทั้งหมด</b>`, `⏰ <i>${nowThai()}</i>`, ''];

    for (const p of list) {
      const status = p.pm2_env?.status || 'unknown';
      const icon = status === 'online' ? '🟢' : status === 'stopping' ? '🟡' : '🔴';
      const uptime = status === 'online' ? formatUptime(Date.now() - (p.pm2_env?.pm_uptime || Date.now())) : '-';
      const mem = formatMB(p.monit?.memory);
      const cpu = `${p.monit?.cpu ?? 0}%`;
      const restarts = p.pm2_env?.restart_time ?? 0;
      lines.push(
        `${icon} <b>${escapeHtml(p.name)}</b> — <code>${status}</code>\n` +
        `   RAM: <code>${mem}</code> | CPU: <code>${cpu}</code> | Uptime: <code>${uptime}</code> | รีสตาร์ท: <code>${restarts}</code>`
      );
    }

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedPct = Math.round(((totalMem - freeMem) / totalMem) * 100);
    lines.push('');
    lines.push(`🖥 <b>VPS RAM:</b> <code>${formatMB(totalMem - freeMem)} / ${formatMB(totalMem)} (${usedPct}%)</code>`);

    const disk = getVpsDiskInfo();
    if (disk) {
      lines.push(`💾 <b>VPS Disk (/):</b> <code>${disk.usedGB} / ${disk.totalGB} GB (${disk.percent}%)</code>`);
    }

    if (isMuted()) {
      const minsLeft = Math.max(1, Math.ceil((mutedUntil - Date.now()) / 60000));
      lines.push(`🔕 <b>สถานะเสียง:</b> ปิดเสียงแจ้งเตือนอยู่ (เหลือ ~${minsLeft} นาที)`);
    }

    await sendTelegram(lines.join('\n'), { reply_markup: THAI_MAIN_KEYBOARD });
  } catch (err) {
    await sendTelegram(`❌ ดึงสถานะ PM2 ไม่สำเร็จ: <code>${escapeHtml(err.message)}</code>`);
  }
}

async function checkHttpHealth(url) {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    const ms = Date.now() - start;
    const body = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, ms, body };
  } catch (err) {
    return { ok: false, status: 0, ms: Date.now() - start, error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

async function handleHealthCommand() {
  const [mainHealth, kumaHealth] = await Promise.all([
    checkHttpHealth(`http://127.0.0.1:${MAIN_HEALTH_PORT}/health`),
    checkHttpHealth(`http://127.0.0.1:${KUMA_HEALTH_PORT}/health`),
  ]);

  let supaLine = '⚪ <b>Supabase:</b> ไม่ได้ตั้งค่า URL/Key';
  if (supabase) {
    const t0 = Date.now();
    const { error } = await supabase.from('tenant_configs').select('guild_id').limit(1);
    const ms = Date.now() - t0;
    supaLine = error
      ? `🔴 <b>Supabase:</b> ผิดพลาด (<code>${escapeHtml(error.message)}</code>)`
      : `🟢 <b>Supabase:</b> ปกติ (<code>${ms}ms</code>)`;
  }

  const fmt = (label, r) =>
    r.ok
      ? `🟢 <b>${label}:</b> ปกติ (<code>HTTP ${r.status} • ${r.ms}ms</code>)`
      : `🔴 <b>${label}:</b> ไม่ตอบสนอง (<code>${escapeHtml(r.error || `HTTP ${r.status}`)}</code>)`;

  const msg = [
    `🩺 <b>ผลเช็กสุขภาพระบบ</b>`,
    `⏰ <i>${nowThai()}</i>`,
    '',
    fmt(`บอทหลัก (:${MAIN_HEALTH_PORT})`, mainHealth),
    fmt(`บอทคุมะ (:${KUMA_HEALTH_PORT})`, kumaHealth),
    supaLine,
  ].join('\n');

  await sendTelegram(msg, { reply_markup: THAI_MAIN_KEYBOARD });
}

async function handleStatsCommand() {
  if (!supabase) {
    await sendTelegram('⚠️ ยังไม่ได้ตั้งค่า Supabase ใน `.env` จึงดึงสถิติไม่ได้ค่ะ');
    return;
  }

  const today = getBangkokDateStr();
  try {
    const [metricsRes, guildsRes, tenantsRes, serversRes] = await Promise.all([
      supabase.from('kuma_daily_metrics').select('metric_type, total_count').eq('stat_date', today),
      supabase.from('kuma_guild_daily_stats').select('games_played, commands_used, items_redeemed').eq('stat_date', today),
      supabase.from('tenant_configs').select('plan_tier'),
      supabase.from('discord_servers').select('status').eq('status', 'approved'),
    ]);

    const metrics = metricsRes.data || [];
    const guildStats = guildsRes.data || [];
    const tenants = tenantsRes.data || [];
    const approvedServers = (serversRes.data || []).length;

    const sumMetric = (type) =>
      metrics.filter((m) => m.metric_type === type).reduce((acc, m) => acc + Number(m.total_count || 0), 0);

    const commandsToday = sumMetric('command');
    const winsToday = sumMetric('game_win');
    const redeemsToday = sumMetric('store_redeem');
    const errorsToday = sumMetric('error');
    const activeGuildsToday = guildStats.length;
    const totalTenants = tenants.length;
    const premiumTenants = tenants.filter((t) => t.plan_tier === 'premium').length;

    const msg = [
      `📈 <b>สรุปสถิติประจำวัน (${today})</b>`,
      `⏰ <i>${nowThai()}</i>`,
      '',
      `🧸 <b>บอทคุมะ (Kuma Bot)</b>`,
      `• เซิร์ฟเวอร์ในฐานข้อมูล: <b>${totalTenants.toLocaleString()}</b> เซิร์ฟ (Premium: <b>${premiumTenants}</b>)`,
      `• เซิร์ฟที่ใช้งานวันนี้: <b>${activeGuildsToday.toLocaleString()}</b> เซิร์ฟ`,
      `• คำสั่งที่ใช้วันนี้: <b>${commandsToday.toLocaleString()}</b> ครั้ง`,
      `• รอบที่เล่นชนะวันนี้: <b>${winsToday.toLocaleString()}</b> รอบ`,
      `• แลกของในร้านค้าวันนี้: <b>${redeemsToday.toLocaleString()}</b> ครั้ง`,
      `• Error ที่บันทึกวันนี้: <b>${errorsToday.toLocaleString()}</b> ครั้ง`,
      '',
      `🐻 <b>เว็บ Bear Café Discovery</b>`,
      `• เซิร์ฟเวอร์ที่อนุมัติบนเว็บ: <b>${approvedServers.toLocaleString()}</b> เซิร์ฟ`,
    ].join('\n');

    await sendTelegram(msg, { reply_markup: THAI_MAIN_KEYBOARD });
  } catch (err) {
    await sendTelegram(`❌ ดึงสถิติจาก Supabase ไม่สำเร็จ: <code>${escapeHtml(err.message)}</code>`);
  }
}

async function handleLogsMenu() {
  await sendTelegram('📜 <b>เลือกบอทและประเภทล็อกที่ต้องการดู (25 บรรทัดล่าสุด):</b>', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🧸 คุมะ (Error)', callback_data: 'logs:kuma-bot:err' },
          { text: '🧸 คุมะ (Output)', callback_data: 'logs:kuma-bot:out' },
        ],
        [
          { text: '🐻 บอทหลัก (Error)', callback_data: 'logs:bearcafe-bot:err' },
          { text: '🐻 บอทหลัก (Output)', callback_data: 'logs:bearcafe-bot:out' },
        ],
      ],
    },
  });
}

async function handleLogsFetch(appName, stream = 'err') {
  try {
    const list = await pm2List();
    let target = list.find((p) => String(p.name || '').toLowerCase() === appName.toLowerCase());
    if (!target && ['bearcafe-bot', 'bearcafe-prod'].includes(appName.toLowerCase())) {
      const altName = appName.toLowerCase() === 'bearcafe-bot' ? 'bearcafe-prod' : 'bearcafe-bot';
      target = list.find((p) => String(p.name || '').toLowerCase() === altName);
    }
    if (!target) {
      await sendTelegram(`⚠️ ไม่พบโปรเซสชื่อ <code>${escapeHtml(appName)}</code> ใน PM2 ค่ะ`);
      return;
    }

    const logPath = stream === 'out' ? target.pm2_env?.pm_out_log_path : target.pm2_env?.pm_err_log_path;
    const content = readTailLines(logPath, 25);
    const label = stream === 'out' ? 'Output' : 'Error';

    if (!content) {
      await sendTelegram(`📜 <b>[${escapeHtml(appName)}] ${label} Log</b>\n<i>(ยังไม่มีข้อความล็อก)</i>`);
      return;
    }

    await sendTelegram(
      `📜 <b>[${escapeHtml(appName)}] ${label} Log (25 บรรทัดล่าสุด)</b>\n` +
      `⏰ <i>${nowThai()}</i>\n\n` +
      `<pre><code>${safeHtmlBlock(content, 3300)}</code></pre>`
    );
  } catch (err) {
    await sendTelegram(`❌ อ่านล็อกไม่สำเร็จ: <code>${escapeHtml(err.message)}</code>`);
  }
}

async function handleAnnounceProgressCommand() {
  try {
    if (!fs.existsSync(ANNOUNCE_PROGRESS_PATH)) {
      await sendTelegram(
        `📣 <b>ความคืบหน้าการส่งข่าวสาร (Kuma Announce)</b>\n` +
        `<i>ยังไม่มีประวัติการส่งข่าวสารในระบบค่ะ</i>\n` +
        `⏰ <i>${nowThai()}</i>`,
        {
          reply_markup: {
            inline_keyboard: [[{ text: '🔄 รีเฟรช', callback_data: 'announce_refresh' }]],
          },
        }
      );
      return;
    }

    const raw = fs.readFileSync(ANNOUNCE_PROGRESS_PATH, 'utf8');
    const st = JSON.parse(raw);
    const total = Number(st.total || 0);
    const done = Number(st.done || 0);
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 100;
    const filled = Math.round(pct / 10);
    const bar = `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, 10 - filled))}`;
    const statusLabel = st.status === 'running' ? '🚀 กำลังส่งข่าวสาร...' : '✅ ส่งข่าวสารเสร็จสิ้น';

    await sendTelegram(
      `📣 <b>ความคืบหน้าการส่งข่าวสาร (Kuma Announce)</b>\n` +
      `สถานะ: <b>${statusLabel}</b>\n` +
      `หัวข้อ: <code>${escapeHtml(st.title || '-')}</code>\n\n` +
      `ความคืบหน้า: <code>[${bar}] ${pct}%</code> (<b>${done}/${total}</b> เซิร์ฟเวอร์)\n` +
      `• เซิร์ฟเวอร์ทั้งหมด: <b>${Number(st.allGuildCount || total)}</b>\n` +
      `• ✅ ส่งสำเร็จ: <b>${Number(st.sent || 0)}</b>\n` +
      `• ❌ ล้มเหลว: <b>${Number(st.failed || 0)}</b>\n` +
      `• ⏭️ ข้าม (ขาดสิทธิ์): <b>${Number(st.unsendableCount || 0)}</b>\n\n` +
      `🕒 เริ่มส่ง: <i>${escapeHtml(st.startedAt || '-')}</i> | อัปเดตล่าสุด: <i>${escapeHtml(st.updatedAt || '-')}</i>`,
      {
        reply_markup: {
          inline_keyboard: [[{ text: '🔄 รีเฟรชความคืบหน้า', callback_data: 'announce_refresh' }]],
        },
      }
    );
  } catch (err) {
    await sendTelegram(`❌ อ่านสถานะการส่งข่าวสารไม่สำเร็จ: <code>${escapeHtml(err.message)}</code>`);
  }
}

async function handleRestartMenu() {
  await sendTelegram('🔄 <b>เลือกบอทที่ต้องการรีสตาร์ท:</b>', {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '🧸 รีสตาร์ท คุมะ (kuma-bot)', callback_data: 'restart_ask:kuma-bot' },
        ],
        [
          { text: '🐻 รีสตาร์ท บอทหลัก (bearcafe-bot)', callback_data: 'restart_ask:bearcafe-bot' },
        ],
        [
          { text: '❌ ยกเลิก', callback_data: 'restart_cancel' },
        ],
      ],
    },
  });
}

async function handleRestartAsk(appName) {
  await sendTelegram(
    `⚠️ <b>ยืนยันการรีสตาร์ท <code>${escapeHtml(appName)}</code> ใช่ไหมคะ?</b>`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ ยืนยันรีสตาร์ท', callback_data: `restart_confirm:${appName}` },
            { text: '❌ ยกเลิก', callback_data: 'restart_cancel' },
          ],
        ],
      },
    }
  );
}

async function handleMuteCommand(minutes = 15) {
  const mins = Math.min(240, Math.max(1, Number(minutes) || 15));
  mutedUntil = Date.now() + mins * 60 * 1000;
  await sendTelegram(
    `🔕 <b>ปิดเสียงแจ้งเตือนชั่วคราว ${mins} นาที</b>\n` +
    `จะกลับมาแจ้งเตือนอัตโนมัติเวลา <i>${new Date(mutedUntil).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok' })}</i>\n` +
    `(คุณยังกดเช็กสถานะ/ล็อกได้ปกติค่ะ)`,
    { reply_markup: THAI_MAIN_KEYBOARD }
  );
}

async function handleUnmuteCommand() {
  mutedUntil = 0;
  await sendTelegram('🔔 <b>เปิดเสียงแจ้งเตือนกลับตามปกติแล้วค่ะ</b>', { reply_markup: THAI_MAIN_KEYBOARD });
}

async function handleMenuCommand() {
  await sendTelegram(
    `🧸 <b>เมนูควบคุม Bear Café & Kuma Monitor</b>\n` +
    `จิ้มปุ่มภาษาไทยด้านล่าง หรือพิมพ์คำสั่งได้ทันทีค่ะ:\n` +
    `• <code>สถานะ</code> (/status) — ดูบอททั้งหมด + RAM/Disk\n` +
    `• <code>สุขภาพ</code> (/health) — เช็กพอร์ตบอท + Supabase\n` +
    `• <code>สถิติ</code> (/stats) — สรุปยอดคุมะวันนี้\n` +
    `• <code>ดูล็อก คุมะ</code> (/logs kuma-bot) — อ่านล็อกล่าสุด\n` +
    `• <code>ปิดเสียง 15</code> (/mute 15) · <code>เปิดเสียง</code> (/unmute)\n` +
    `• <code>รีสตาร์ท คุมะ</code> (/restart kuma-bot)`,
    { reply_markup: THAI_MAIN_KEYBOARD }
  );
}

// ─── Incoming Telegram Router (Strict CHAT_ID Auth) ─────────
async function processTelegramUpdate(update) {
  // 1. Callback Query (Inline Buttons)
  if (update.callback_query) {
    const cb = update.callback_query;
    const fromChat = String(cb.message?.chat?.id || '');
    if (fromChat !== CHAT_ID) return; // ล็อกสิทธิ์เข้มงวด

    const data = String(cb.data || '');
    await tgApi('answerCallbackQuery', { callback_query_id: cb.id });

    if (data.startsWith('logs:')) {
      const [, appName, stream] = data.split(':');
      await handleLogsFetch(appName, stream || 'err');
      return;
    }

    if (data.startsWith('restart_ask:')) {
      const appName = data.slice('restart_ask:'.length);
      await handleRestartAsk(appName);
      return;
    }

    if (data.startsWith('restart_confirm:')) {
      const appName = data.slice('restart_confirm:'.length);
      if (!TARGET_APPS.includes(appName.toLowerCase())) {
        await sendTelegram(`⛔ ไม่อนุญาตให้รีสตาร์ท <code>${escapeHtml(appName)}</code>`);
        return;
      }
      await sendTelegram(`🔄 กำลังรีสตาร์ท <code>${escapeHtml(appName)}</code> ...`);
      try {
        await pm2Restart(appName);
        await sendTelegram(`✅ สั่งรีสตาร์ท <code>${escapeHtml(appName)}</code> เรียบร้อยแล้วค่ะ`);
      } catch (err) {
        await sendTelegram(`❌ รีสตาร์ทไม่สำเร็จ: <code>${escapeHtml(err.message)}</code>`);
      }
      return;
    }

    if (data === 'announce_refresh') {
      await handleAnnounceProgressCommand();
      return;
    }

    if (data === 'restart_cancel') {
      await sendTelegram('❎ ยกเลิกการรีสตาร์ทแล้วค่ะ');
      return;
    }
    return;
  }

  // 2. Text Messages (ปุ่มภาษาไทย + พิมพ์ภาษาไทย + /commands)
  const msg = update.message;
  if (!msg || !msg.text) return;
  if (String(msg.chat?.id || '') !== CHAT_ID) return; // ล็อกสิทธิ์เข้มงวด

  const raw = msg.text.trim();
  const lower = raw.toLowerCase();
  const parts = raw.split(/\s+/);
  const first = parts[0].toLowerCase().replace(/@\w+$/, '');

  // เมนู / ช่วยเหลือ
  if (['/start', '/menu', '/help', 'เมนู', 'คำสั่ง'].includes(first)) {
    return handleMenuCommand();
  }

  // สถานะ
  if (raw === '📊 สถานะบอท' || ['/status', 'สถานะ', 'เช็กสถานะ'].includes(first)) {
    return handleStatusCommand();
  }

  // สุขภาพ
  if (raw === '🩺 เช็กสุขภาพ' || ['/health', 'สุขภาพ', 'เช็กสุขภาพ'].includes(first)) {
    return handleHealthCommand();
  }

  // สถิติ
  if (raw === '📈 สถิติวันนี้' || ['/stats', 'สถิติ', 'สถิติวันนี้'].includes(first)) {
    return handleStatsCommand();
  }

  // ความคืบหน้าการส่งข่าวสาร
  if (raw === '📣 สถานะข่าวสาร' || ['/announce', '/news', 'ข่าวสาร', 'สถานะข่าวสาร', 'ความคืบหน้า'].includes(first)) {
    return handleAnnounceProgressCommand();
  }

  // ดูล็อก
  if (raw === '📜 ดูล็อก' || (['/logs', 'ดูล็อก', 'ล็อก'].includes(first) && parts.length === 1)) {
    return handleLogsMenu();
  }
  if (['/logs', 'ดูล็อก', 'ล็อก'].includes(first) && parts.length >= 2) {
    const app = resolveAppAlias(parts[1]);
    const stream = parts[2]?.toLowerCase() === 'out' ? 'out' : 'err';
    return app ? handleLogsFetch(app, stream) : handleLogsMenu();
  }

  // ปิดเสียง / เปิดเสียง
  if (raw === '🔕 ปิดเสียง 15 นาที') {
    return handleMuteCommand(15);
  }
  if (['/mute', 'ปิดเสียง', 'เงียบ'].includes(first)) {
    return handleMuteCommand(parts[1] || 15);
  }
  if (raw === '🔔 เปิดเสียง' || ['/unmute', 'เปิดเสียง'].includes(first)) {
    return handleUnmuteCommand();
  }

  // รีสตาร์ท
  if (raw === '🔄 รีสตาร์ทบอท' || (['/restart', 'รีสตาร์ท'].includes(first) && parts.length === 1)) {
    return handleRestartMenu();
  }
  if (['/restart', 'รีสตาร์ท'].includes(first) && parts.length >= 2) {
    const app = resolveAppAlias(parts[1]);
    return app ? handleRestartAsk(app) : handleRestartMenu();
  }

  if (lower.startsWith('/')) {
    await sendTelegram('❓ ไม่รู้จักคำสั่งนี้ค่ะ พิมพ์ <code>เมนู</code> หรือ <code>/menu</code> เพื่อดูคำสั่งทั้งหมดนะคะ');
  }
}

async function startTelegramPolling() {
  // ล้าง update ค้างเก่าก่อนเริ่มรับคำสั่งใหม่
  const init = await tgApi('getUpdates', { offset: -1, timeout: 0 }, 10000);
  if (init.ok && Array.isArray(init.result) && init.result.length > 0) {
    lastUpdateId = init.result[init.result.length - 1].update_id;
  }

  let consecutivePollFailures = 0;

  while (!pollingStopped) {
    try {
      const res = await tgApi(
        'getUpdates',
        { offset: lastUpdateId + 1, timeout: 25, allowed_updates: ['message', 'callback_query'] },
        35000,
        true
      );
      if (res.ok && Array.isArray(res.result)) {
        consecutivePollFailures = 0;
        for (const upd of res.result) {
          lastUpdateId = Math.max(lastUpdateId, upd.update_id);
          await processTelegramUpdate(upd).catch((err) => {
            console.error('[TelegramMonitor] Command handler error:', err.message);
          });
        }
      } else {
        consecutivePollFailures++;
        if (consecutivePollFailures === 3 || consecutivePollFailures % 10 === 0) {
          console.error(
            `[TelegramMonitor] getUpdates failed (${consecutivePollFailures}x):`,
            res.description || res.error || 'unknown error'
          );
        }
        const backoffMs = Math.min(30000, 5000 * Math.pow(2, Math.min(consecutivePollFailures - 1, 3)));
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    } catch (err) {
      consecutivePollFailures++;
      if (consecutivePollFailures === 3 || consecutivePollFailures % 10 === 0) {
        console.error(`[TelegramMonitor] getUpdates exception (${consecutivePollFailures}x):`, err?.message || err);
      }
      const backoffMs = Math.min(30000, 5000 * Math.pow(2, Math.min(consecutivePollFailures - 1, 3)));
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
}

// ─── Error Batching & Dispatch ──────────────────────────────
function flushErrorBatch(appName) {
  const entry = errorBatchMap.get(appName);
  if (!entry) return;
  errorBatchMap.delete(appName);

  const combined = entry.lines.join('\n').trim();
  if (!combined || shouldIgnoreError(combined)) return;
  if (isMuted()) return;

  const now = Date.now();

  // 1. ตรวจจับปัญหาชั่วคราว (Discord 5xx หรือ Supabase Realtime 1006)
  const transientKind = getTransientKind(combined);
  if (transientKind) {
    const tKey = `${appName}:${transientKind}`;
    const tEntry = transientTracker.get(tKey) || { timestamps: [], lastAlertAt: 0 };
    tEntry.timestamps = tEntry.timestamps.filter((ts) => now - ts < TRANSIENT_WINDOW_MS);
    tEntry.timestamps.push(now);
    transientTracker.set(tKey, tEntry);

    if (tEntry.timestamps.length < TRANSIENT_THRESHOLD) return;
    if (now - tEntry.lastAlertAt < TRANSIENT_WINDOW_MS) return;
    tEntry.lastAlertAt = now;

    const title =
      transientKind === 'discord_5xx'
        ? `Discord API ไม่เสถียร (${tEntry.timestamps.length} ครั้งใน 2 นาที)`
        : `Supabase Realtime หลุดซ้ำ (${tEntry.timestamps.length} ครั้งใน 2 นาที)`;

    sendTelegram(
      `⚠️ <b>[${escapeHtml(appName)}] ${title}</b>\n` +
      `⏰ <i>${nowThai()}</i>\n\n` +
      `<pre><code>${safeHtmlBlock(combined, 2000)}</code></pre>`
    );
    return;
  }

  // 2. Deduplicate + Cooldown 60 วิ ต่อ Pattern (ยึดบรรทัดแรกที่ไม่ใช่ stack frame)
  const firstMeaningfulLine =
    combined
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('at ')) || combined.slice(0, 100);
  const errorKey = `${appName}:${firstMeaningfulLine.slice(0, 100)}`;

  const existing = errorCooldownMap.get(errorKey);
  if (existing && now - existing.lastSentAt < ERROR_COOLDOWN_MS) {
    existing.suppressedCount += 1;
    return;
  }

  const repeatNote =
    existing && existing.suppressedCount > 0
      ? `\n🔁 <i>(เกิดซ้ำและถูกย่อไว้ ${existing.suppressedCount} ครั้งก่อนหน้า)</i>`
      : '';

  if (errorCooldownMap.size > 400) {
    for (const [k, v] of errorCooldownMap.entries()) {
      if (now - v.lastSentAt > ERROR_COOLDOWN_MS * 5) errorCooldownMap.delete(k);
    }
  }
  errorCooldownMap.set(errorKey, { lastSentAt: now, suppressedCount: 0 });

  sendTelegram(
    `🚨 <b>[${escapeHtml(appName)}] Error Alert</b>${repeatNote}\n` +
    `⏰ <i>${nowThai()}</i>\n\n` +
    `<pre><code>${safeHtmlBlock(combined, 3200)}</code></pre>`
  );
}

// ─── Process Event Merging & Crash Loop Detection ───────────
function flushProcessEvents(appName) {
  const entry = processEventBatch.get(appName);
  if (!entry) return;
  processEventBatch.delete(appName);

  if (isMuted()) return;

  const events = entry.events;
  const now = Date.now();
  const isOverlimit = events.includes('restart overlimit');
  const hasRestart = events.includes('restart') || events.includes('online');
  const hasExitOrStop = events.includes('exit') || events.includes('stop');

  let isCrashLoop = isOverlimit;
  if (hasRestart || hasExitOrStop) {
    const hist = (restartHistoryMap.get(appName) || []).filter((ts) => now - ts < CRASH_LOOP_WINDOW_MS);
    hist.push(now);
    restartHistoryMap.set(appName, hist);
    if (hist.length >= CRASH_LOOP_THRESHOLD) {
      isCrashLoop = true;
    }
  }

  if (isCrashLoop) {
    const count = (restartHistoryMap.get(appName) || []).length;
    sendTelegram(
      `🔴 <b>[${escapeHtml(appName)}] ตรวจพบ Crash Loop!</b>\n` +
      `⏰ <i>${nowThai()}</i>\n` +
      `📌 เหตุการณ์: <code>${escapeHtml(events.join(' → '))}</code> (รีสตาร์ท ${count} ครั้งใน 2 นาที)\n` +
      `💡 พิมพ์ <code>ดูล็อก ${escapeHtml(appName)}</code> เพื่อตรวจสอบสาเหตุค่ะ`
    );
    return;
  }

  const label = hasRestart ? '🔄 รีสตาร์ทระบบแล้ว' : '⚠️ โปรเซสหยุดทำงาน';
  sendTelegram(
    `${label} <b>[${escapeHtml(appName)}]</b>\n` +
    `⏰ <i>${nowThai()}</i>\n` +
    `📌 Event: <code>${escapeHtml([...new Set(events)].join(' → '))}</code>`
  );
}

// ─── Periodic Resource Check (RAM & Disk) ───────────────────
async function checkResources() {
  if (isMuted()) return;
  const now = Date.now();

  try {
    const list = await pm2List();
    for (const p of list) {
      if (!isTargetApp(p)) continue;
      if (p.pm2_env?.status !== 'online') continue;

      const memBytes = p.monit?.memory || 0;
      const maxMemBytes = Number(p.pm2_env?.max_memory_restart) || 0;
      if (maxMemBytes > 0 && memBytes / maxMemBytes >= 0.85) {
        const key = `ram:${p.name}`;
        const last = resourceAlertMap.get(key) || 0;
        if (now - last >= RESOURCE_ALERT_COOLDOWN_MS) {
          resourceAlertMap.set(key, now);
          const pct = Math.round((memBytes / maxMemBytes) * 100);
          await sendTelegram(
            `💾 <b>[${escapeHtml(p.name)}] RAM ใกล้เต็ม (${pct}%)</b>\n` +
            `⏰ <i>${nowThai()}</i>\n` +
            `ใช้งาน <code>${formatMB(memBytes)} / ${formatMB(maxMemBytes)}</code> (PM2 จะรีสตาร์ทอัตโนมัติเมื่อแตะเพดาน)`
          );
        }
      }
    }

    const disk = getVpsDiskInfo();
    if (disk && disk.percent >= 90) {
      const key = 'disk:root';
      const last = resourceAlertMap.get(key) || 0;
      if (now - last >= RESOURCE_ALERT_COOLDOWN_MS * 2) {
        resourceAlertMap.set(key, now);
        await sendTelegram(
          `💿 <b>[VPS] พื้นที่ Disk ใกล้เต็ม (${disk.percent}%)</b>\n` +
          `⏰ <i>${nowThai()}</i>\n` +
          `ใช้งาน <code>${disk.usedGB} / ${disk.totalGB} GB</code>`
        );
      }
    }
  } catch (err) {
    console.warn('[TelegramMonitor] Resource check error:', err.message);
  }
}

// ─── Main Bootstrap ─────────────────────────────────────────
pm2.connect((err) => {
  if (err) {
    console.error('❌ Failed to connect to PM2:', err);
    process.exit(1);
  }

  pm2.launchBus((busErr, bus) => {
    if (busErr) {
      console.error('❌ Failed to launch PM2 bus:', busErr);
      process.exit(1);
    }

    console.log('=============================================');
    console.log('🚀 Telegram Monitor V2 is active!');
    console.log(`🎯 Targets: ${TARGET_APPS.join(', ')}`);
    console.log('=============================================');

    registerBotCommands().catch(() => {});
    sendTelegram(
      `🟢 <b>[PM2 Monitor V2] พร้อมทำงานแล้วค่ะ</b>\n` +
      `⏰ <i>${nowThai()}</i>\n` +
      `🎯 เฝ้าระวัง: <code>${escapeHtml(TARGET_APPS.join(', '))}</code>\n` +
      `💡 กดปุ่มภาษาไทยด้านล่างเพื่อเช็กสถานะ/ดูล็อกได้ทันที`,
      { reply_markup: THAI_MAIN_KEYBOARD }
    );

    // 1. ดักจับ Error Logs (Batch 1.5s)
    bus.on('log:err', (packet) => {
      if (!isTargetApp(packet.process)) return;
      const appName = packet.process.name;
      const rawData = String(packet.data || '').trim();
      if (!rawData) return;

      let entry = errorBatchMap.get(appName);
      if (!entry) {
        entry = { lines: [], timer: null };
        errorBatchMap.set(appName, entry);
      }
      entry.lines.push(rawData);
      if (entry.lines.length > 40) entry.lines = entry.lines.slice(-40);

      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => flushErrorBatch(appName), ERROR_BATCH_MS);
    });

    // 2. ดักจับ Process Events (Merge 4.5s)
    bus.on('process:event', (packet) => {
      if (!isTargetApp(packet.process)) return;
      const appName = packet.process.name;
      const event = packet.event;
      const criticalEvents = ['restart', 'exit', 'stop', 'restart overlimit'];
      if (!criticalEvents.includes(event)) return;

      let entry = processEventBatch.get(appName);
      if (!entry) {
        entry = { events: [], timer: null };
        processEventBatch.set(appName, entry);
      }
      entry.events.push(event);
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = setTimeout(() => flushProcessEvents(appName), PROCESS_MERGE_MS);
    });

    // 3. เริ่มตัวตรวจทรัพยากรทุก 5 นาที
    const resourceTimer = setInterval(checkResources, RESOURCE_CHECK_MS);

    // 4. เริ่มรับคำสั่ง Telegram แบบ Long Polling
    startTelegramPolling();

    // 5. Graceful Shutdown
    const shutdown = () => {
      pollingStopped = true;
      clearInterval(resourceTimer);
      try {
        pm2.disconnect();
      } catch {}
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
});
