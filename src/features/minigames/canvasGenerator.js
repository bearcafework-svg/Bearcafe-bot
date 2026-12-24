// src/features/minigames/canvasGenerator.js — สร้างภาพโจทย์เกมพิมพ์ตามคำ (#6, #7) และเรียงประโยค (#13)

const { createCanvas, loadImage } = require('@napi-rs/canvas');
const fs = require('fs');
const path = require('path');
require('../../utils/fontLoader');

// In-memory LRU Cache สำหรับเก็บผลลัพธ์ PNG Buffer (สูงสุด 300 คำ)
const CANVAS_IMAGE_CACHE = new Map();
const MAX_CANVAS_CACHE_SIZE = 300;

// Cached background template for Game #6 & #7 (800x300)
let typingBgPromise = null;
function resolveTypingBgPath() {
  const candidates = [
    path.join(process.cwd(), 'assets', 'minigames', 'typing-card-bg.jpg'),
    path.resolve(__dirname, '../../../assets/minigames/typing-card-bg.jpg'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

function getTypingBgImage() {
  if (!typingBgPromise) {
    const bgPath = resolveTypingBgPath();
    typingBgPromise = loadImage(fs.readFileSync(bgPath)).catch((err) => {
      typingBgPromise = null;
      throw err;
    });
  }
  return typingBgPromise;
}

// Cached background template for Game #13 (800x300)
let sentenceBgPromise = null;
function resolveSentenceBgPath() {
  const candidates = [
    path.join(process.cwd(), 'assets', 'minigames', 'sentence-card-bg.jpg'),
    path.resolve(__dirname, '../../../assets/minigames/sentence-card-bg.jpg'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

function getSentenceBgImage() {
  if (!sentenceBgPromise) {
    const bgPath = resolveSentenceBgPath();
    sentenceBgPromise = loadImage(fs.readFileSync(bgPath)).catch((err) => {
      sentenceBgPromise = null;
      throw err;
    });
  }
  return sentenceBgPromise;
}

// Cached background template for Game #20 Color Mix (800x300)
let colorMixBgPromise = null;
function resolveColorMixBgPath() {
  const candidates = [
    path.join(process.cwd(), 'assets', 'minigames', 'color-mix-card-bg.jpg'),
    path.resolve(__dirname, '../../../assets/minigames/color-mix-card-bg.jpg'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

function getColorMixBgImage() {
  if (!colorMixBgPromise) {
    const bgPath = resolveColorMixBgPath();
    colorMixBgPromise = loadImage(fs.readFileSync(bgPath)).catch((err) => {
      colorMixBgPromise = null;
      throw err;
    });
  }
  return colorMixBgPromise;
}

/**
 * Word-wrap helper supporting both space-separated English and Thai (via Intl.Segmenter)
 */
function wrapTypingText(ctx, text, maxWidth) {
  const str = String(text || '').trim();
  if (!str) return [''];

  let tokens;
  if (str.includes(' ')) {
    tokens = str.split(/(\s+)/).filter(Boolean);
  } else if (typeof Intl !== 'undefined' && Intl.Segmenter) {
    const seg = new Intl.Segmenter('th', { granularity: 'word' });
    tokens = Array.from(seg.segment(str), (s) => s.segment);
  } else {
    tokens = Array.from(str);
  }

  const lines = [];
  let cur = '';
  for (const tok of tokens) {
    const test = cur + tok;
    if (ctx.measureText(test).width <= maxWidth) {
      cur = test;
    } else if (/^\s+$/.test(tok)) {
      if (cur.trim()) {
        lines.push(cur.trim());
        cur = '';
      }
    } else {
      if (cur.trim()) {
        lines.push(cur.trim());
        cur = '';
      }
      if (ctx.measureText(tok).width <= maxWidth) {
        cur = tok;
      } else {
        for (const ch of Array.from(tok)) {
          if (ctx.measureText(cur + ch).width <= maxWidth) {
            cur += ch;
          } else {
            if (cur) lines.push(cur);
            cur = ch;
          }
        }
      }
    }
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.length > 0 ? lines : [str];
}

/**
 * Creates a PNG image buffer for Game #6 (Thai) & #7 (English) using the Kuma Canva template
 * - Font: Kanit Black (extra bold), base size 74px (~59.2pt visual scale on 800x300 canvas)
 * - Short words render on 1 line at 74px; long words/phrases wrap cleanly onto 2+ lines
 * - Left-aligned with "พิมพ์คำต่อไปนี้" (x = 322, maxWidth = 443)
 * @param {string} text - The word or phrase to render
 * @returns {Promise<Buffer>} - PNG buffer
 */
async function createTextImageBuffer(text) {
  const cleanText = String(text || '').trim();
  const cacheKey = `typing_v3:${cleanText}`;
  if (CANVAS_IMAGE_CACHE.has(cacheKey)) {
    const cached = CANVAS_IMAGE_CACHE.get(cacheKey);
    CANVAS_IMAGE_CACHE.delete(cacheKey);
    CANVAS_IMAGE_CACHE.set(cacheKey, cached);
    return cached;
  }

  const width = 800;
  const height = 300;
  const startX = 322;      // ชิดซ้ายตรงกับคำว่า "พิมพ์คำต่อไปนี้"
  const maxWidth = 443;    // เว้นระยะขอบขวา (800 - 322 - 35)
  const centerY = 170;     // กึ่งกลางโซนใต้เส้นใต้ (minY ~134, maxY ~198)
  const topY = 128;        // ขอบบนของโซนข้อความหลายบรรทัด
  const boxHeight = 112;   // ความสูงโซนข้อความหลายบรรทัด (ไม่ชนแถบล่าง)
  const textColor = '#2F2F31';
  const baseFontSize = 74; // เทียบเท่าขนาด 59.2 ใน Canva บนสัดส่วน 800×300
  const wrapStartSize = 56;
  const minFontSize = 22;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  try {
    const bgImg = await getTypingBgImage();
    ctx.drawImage(bgImg, 0, 0, width, height);
  } catch (err) {
    console.warn('[canvasGenerator] Failed to load typing-card-bg.jpg, falling back to white card:', err.message);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
  }

  const fontFamily = '"Kanit", "Noto Sans Thai", "Leelawadee UI", "Segoe UI", Tahoma, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textColor;

  // ถ้าคำสั้นพอดี 1 บรรทัด ให้ใช้ขนาดใหญ่ 74px ตามแบบ Canva เดิม
  ctx.font = `900 ${baseFontSize}px ${fontFamily}`;
  if (ctx.measureText(cleanText).width <= maxWidth) {
    ctx.fillText(cleanText, startX, centerY, maxWidth);
  } else {
    // ถ้ายาวเกิน 1 บรรทัด ให้ตัดขึ้นบรรทัดใหม่ (พยายามให้อยู่ใน 2 บรรทัดก่อน)
    let fontSize = wrapStartSize;
    let lines = [];
    let lineHeight = 0;

    for (; fontSize >= 26; fontSize -= 2) {
      ctx.font = `900 ${fontSize}px ${fontFamily}`;
      lines = wrapTypingText(ctx, cleanText, maxWidth);
      lineHeight = fontSize * 1.15;
      if (lines.length <= 2 && lines.length * lineHeight <= boxHeight) break;
    }

    if (lines.length > 2 || lines.length * lineHeight > boxHeight) {
      for (; fontSize >= minFontSize; fontSize -= 2) {
        ctx.font = `900 ${fontSize}px ${fontFamily}`;
        lines = wrapTypingText(ctx, cleanText, maxWidth);
        lineHeight = fontSize * 1.15;
        if (lines.length * lineHeight <= boxHeight) break;
      }
    }

    const totalH = lines.length * lineHeight;
    let y = topY + (boxHeight - totalH) / 2 + lineHeight / 2;
    for (const line of lines) {
      ctx.fillText(line, startX, y, maxWidth);
      y += lineHeight;
    }
  }

  const buffer = canvas.toBuffer('image/png');

  // เก็บลง LRU Cache
  if (CANVAS_IMAGE_CACHE.size >= MAX_CANVAS_CACHE_SIZE) {
    const oldestKey = CANVAS_IMAGE_CACHE.keys().next().value;
    CANVAS_IMAGE_CACHE.delete(oldestKey);
  }
  CANVAS_IMAGE_CACHE.set(cacheKey, buffer);

  return buffer;
}

/**
 * Creates a PNG image buffer for Game #13 Sentence Builder using the Kuma Canva template
 * - Thai prompt: Kanit Black (#2F2F31), left-aligned under "จงเรียงประโยคนี้" (x = 322)
 * - English template: Noto Sans Thai Bold (#4A3728) with cream/brown numbered blank boxes
 * - Auto-wraps onto 2 lines if the English sentence exceeds maxWidth (443px)
 * @param {string} thaiPrompt - Thai sentence/proverb
 * @param {string} englishTemplate - English template with {1}, {2}, etc.
 * @returns {Promise<Buffer>} - PNG buffer
 */
async function createSentenceBuilderImageBuffer(thaiPrompt, englishTemplate) {
  const safeThai = String(thaiPrompt || '').trim();
  const safeEn = String(englishTemplate || '').trim();
  const cacheKey = `sb_v2:${safeThai}:${safeEn}`;
  if (CANVAS_IMAGE_CACHE.has(cacheKey)) {
    const cached = CANVAS_IMAGE_CACHE.get(cacheKey);
    CANVAS_IMAGE_CACHE.delete(cacheKey);
    CANVAS_IMAGE_CACHE.set(cacheKey, cached);
    return cached;
  }

  const width = 800;
  const height = 300;
  const startX = 322;
  const maxWidth = 443;

  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  try {
    const bgImg = await getSentenceBgImage();
    ctx.drawImage(bgImg, 0, 0, width, height);
  } catch (err) {
    console.warn('[canvasGenerator] Failed to load sentence-card-bg.jpg, falling back to white card:', err.message);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
  }

  // 1. Thai prompt (left-aligned, auto-shrink if long)
  const thFontFamily = '"Kanit", "Noto Sans Thai", "Leelawadee UI", "Segoe UI", Tahoma, sans-serif';
  let thSize = 30;
  ctx.fillStyle = '#2F2F31';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${thSize}px ${thFontFamily}`;
  while (ctx.measureText(safeThai).width > maxWidth && thSize > 18) {
    thSize -= 2;
    ctx.font = `900 ${thSize}px ${thFontFamily}`;
  }
  ctx.fillText(safeThai, startX, 145, maxWidth);

  // 2. English sentence with cream/brown numbered blank boxes (auto-wrap)
  const enFontFamily = '"Noto Sans Thai", "Segoe UI", Roboto, "Helvetica Neue", sans-serif';
  const rawParts = safeEn.split(/(\{\d+\})/g).filter(Boolean);
  const tokens = [];
  for (const part of rawParts) {
    if (/^\{\d+\}$/.test(part)) {
      tokens.push({ type: 'blank', label: part.replace(/[^\d]/g, '') });
    } else {
      for (const piece of part.split(/(\s+)/)) {
        if (piece) tokens.push({ type: 'text', text: piece });
      }
    }
  }

  const enSize = 24;
  const boxW = 64;
  const boxH = 34;
  const boxR = 9;
  ctx.font = `700 ${enSize}px ${enFontFamily}`;

  const lines = [];
  let curLine = [];
  let curW = 0;
  for (const t of tokens) {
    const tw = t.type === 'blank' ? boxW : ctx.measureText(t.text).width;
    if (curW + tw > maxWidth && curLine.length > 0 && !(t.type === 'text' && /^\s+$/.test(t.text))) {
      lines.push(curLine);
      curLine = [];
      curW = 0;
    }
    if (curLine.length === 0 && t.type === 'text' && /^\s+$/.test(t.text)) continue;
    curLine.push({ ...t, w: tw });
    curW += tw;
  }
  if (curLine.length > 0) lines.push(curLine);

  const lineH = 44;
  const startY = lines.length <= 1 ? 205 : lines.length === 2 ? 190 : 178;
  lines.forEach((line, li) => {
    let x = startX;
    const y = startY + li * lineH;
    for (const tok of line) {
      if (tok.type === 'blank') {
        ctx.fillStyle = '#F7EFE5';
        ctx.beginPath();
        ctx.roundRect(x, y - boxH / 2, tok.w, boxH, boxR);
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#8C6239';
        ctx.stroke();

        ctx.fillStyle = '#B08968';
        ctx.font = `700 15px ${thFontFamily}`;
        ctx.textAlign = 'center';
        ctx.fillText(tok.label, x + tok.w / 2, y + 1);
        ctx.textAlign = 'left';
        ctx.font = `700 ${enSize}px ${enFontFamily}`;
      } else {
        ctx.fillStyle = '#4A3728';
        ctx.fillText(tok.text, x, y + 1);
      }
      x += tok.w;
    }
  });

  const buffer = canvas.toBuffer('image/png');

  if (CANVAS_IMAGE_CACHE.size >= MAX_CANVAS_CACHE_SIZE) {
    const oldestKey = CANVAS_IMAGE_CACHE.keys().next().value;
    CANVAS_IMAGE_CACHE.delete(oldestKey);
  }
  CANVAS_IMAGE_CACHE.set(cacheKey, buffer);

  return buffer;
}

/**
 * Creates a PNG image buffer for Game #20 Color Mix using the Kuma Canva template (800x300)
 * - Leaves header ("Kuma / ผสมสีต่อไปนี้จะได้สีอะไร?") untouched on the background image
 * - Top row (y = 148): 2–3 source color circles + '+' / '=' + dashed '?' circle
 * - Bottom row (y = 222): 3 numbered choice color circles (1, 2, 3)
 * @param {Array<{hex: string, name?: string}>} sources
 * @param {Array<{hex: string, name?: string}>} choices
 * @returns {Promise<Buffer>}
 */
async function createColorMixImageBuffer(sources = [], choices = []) {
  const srcKey = sources.map((s) => s.hex).join(',');
  const chKey = choices.map((c) => c.hex).join(',');
  const cacheKey = `cm_v1:${srcKey}|${chKey}`;
  if (CANVAS_IMAGE_CACHE.has(cacheKey)) {
    const cached = CANVAS_IMAGE_CACHE.get(cacheKey);
    CANVAS_IMAGE_CACHE.delete(cacheKey);
    CANVAS_IMAGE_CACHE.set(cacheKey, cached);
    return cached;
  }

  const width = 800;
  const height = 300;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');

  try {
    const bgImg = await getColorMixBgImage();
    ctx.drawImage(bgImg, 0, 0, width, height);
  } catch (err) {
    console.warn('[canvasGenerator] Failed to load color-mix-card-bg.jpg, falling back to white card:', err.message);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
  }

  const fontFamily = '"Kanit", "Noto Sans Thai", "Leelawadee UI", "Segoe UI", Tahoma, sans-serif';

  // Row 1: Source color circles + '+' / '=' + '?'
  const eqY = 148;
  const srcR = 26;
  const opGap = 36;
  const spacing = srcR * 2 + opGap;
  let x = 322 + srcR;

  sources.forEach((src, i) => {
    ctx.save();
    ctx.shadowColor = 'rgba(74, 55, 40, 0.16)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
    ctx.beginPath();
    ctx.arc(x, eqY, srcR, 0, Math.PI * 2);
    ctx.fillStyle = src.hex || '#FFFFFF';
    ctx.fill();
    ctx.restore();

    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#D5C3B0';
    ctx.beginPath();
    ctx.arc(x, eqY, srcR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#5C4033';
    ctx.font = `900 28px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(i < sources.length - 1 ? '+' : '=', x + srcR + opGap / 2, eqY + 1);
    x += spacing;
  });

  // '?' target circle
  ctx.beginPath();
  ctx.arc(x, eqY, srcR, 0, Math.PI * 2);
  ctx.fillStyle = '#F7EFE5';
  ctx.fill();
  ctx.setLineDash([6, 4]);
  ctx.lineWidth = 2.5;
  ctx.strokeStyle = '#8C6239';
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#8C6239';
  ctx.font = `900 28px ${fontFamily}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('?', x, eqY + 2);

  // Row 2: 3 numbered choice circles (1, 2, 3)
  const chY = 222;
  const chR = 29;
  const chGap = 112;
  const startChX = 322 + chR + 12;

  choices.slice(0, 3).forEach((ch, idx) => {
    const cx = startChX + idx * chGap;

    ctx.save();
    ctx.shadowColor = 'rgba(74, 55, 40, 0.16)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
    ctx.beginPath();
    ctx.arc(cx, chY, chR, 0, Math.PI * 2);
    ctx.fillStyle = ch.hex || '#CCCCCC';
    ctx.fill();
    ctx.restore();

    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#D5C3B0';
    ctx.beginPath();
    ctx.arc(cx, chY, chR, 0, Math.PI * 2);
    ctx.stroke();

    // Number badge top-left of circle
    const bx = cx - chR + 1;
    const by = chY - chR + 5;
    ctx.beginPath();
    ctx.arc(bx, by, 13, 0, Math.PI * 2);
    ctx.fillStyle = '#5C4033';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#FFFFFF';
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `900 15px ${fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(idx + 1), bx, by + 1);
  });

  const buffer = canvas.toBuffer('image/png');

  if (CANVAS_IMAGE_CACHE.size >= MAX_CANVAS_CACHE_SIZE) {
    const oldestKey = CANVAS_IMAGE_CACHE.keys().next().value;
    CANVAS_IMAGE_CACHE.delete(oldestKey);
  }
  CANVAS_IMAGE_CACHE.set(cacheKey, buffer);

  return buffer;
}

module.exports = {
  createTextImageBuffer,
  createSentenceBuilderImageBuffer,
  createColorMixImageBuffer,
  CANVAS_IMAGE_CACHE,
};

