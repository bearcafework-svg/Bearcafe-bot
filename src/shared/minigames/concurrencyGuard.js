// ===================================================
// src/shared/minigames/concurrencyGuard.js
// Single Source of Truth สำหรับ Game Types & Anti-Multiplatform Concurrency Constants
// ใช้ร่วมกันระหว่าง บอทหลัก (src/features/minigames/minigames.js)
// และ บอทคุมะ (src/akari/minigames/minigamesEngine.js)
// ===================================================

const GAME_TYPES = {
  BUTTON: "BUTTON",
  TEXT: "TEXT",
  AUDIO: "AUDIO",
};

const GAME_TYPE_MAP = {
  1: GAME_TYPES.TEXT,
  2: GAME_TYPES.TEXT,
  3: GAME_TYPES.TEXT,
  4: GAME_TYPES.TEXT,
  5: GAME_TYPES.AUDIO,
  6: GAME_TYPES.TEXT,
  7: GAME_TYPES.TEXT,
  8: GAME_TYPES.BUTTON,
  9: GAME_TYPES.BUTTON,
  10: GAME_TYPES.BUTTON,
  11: GAME_TYPES.AUDIO,
  12: GAME_TYPES.BUTTON,
  13: GAME_TYPES.BUTTON,
  15: GAME_TYPES.BUTTON,
  16: GAME_TYPES.BUTTON,
  17: GAME_TYPES.TEXT,
  18: GAME_TYPES.BUTTON,
  19: GAME_TYPES.TEXT,
  20: GAME_TYPES.BUTTON,
};

const TRANSITION_MIN_MS = {
  [GAME_TYPES.BUTTON]: 1200, // ขั้นต่ำ 1.2 วินาทีสำหรับสลับเข้าเล่นเกมปุ่ม
  [GAME_TYPES.TEXT]: 2000,   // ขั้นต่ำ 2.0 วินาทีสำหรับสลับเข้าเล่นเกมพิมพ์
  [GAME_TYPES.AUDIO]: 3000,  // ขั้นต่ำ 3.0 วินาทีสำหรับสลับเข้าเล่นเกมเสียง
};

module.exports = {
  GAME_TYPES,
  GAME_TYPE_MAP,
  TRANSITION_MIN_MS,
};
