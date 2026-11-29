// ===================================================
// state/redisClient.js — เชื่อมต่อ Upstash Redis
// ===================================================
// Redis ใช้เก็บ state ห้องที่บอทสร้าง
// เพื่อให้บอท restart แล้วยังจำได้ว่ามีห้องอะไรอยู่บ้าง

const { Redis } = require("@upstash/redis");
const crypto = require("crypto");

let redis;

function getRedis() {
  if (!redis) {
    redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  }
  return redis;
}

function defaultRoomSettings(settings = {}) {
  return {
    locked: false,
    hidden: false,
    trustedUserIds: [],
    blockedUserIds: [],
    ...settings,
  };
}

let roomsCache = {};
let roomsCacheTime = 0;
const ROOMS_CACHE_TTL_MS = 5000;
let separatorsCache = {};

let redisReadBackoffUntil = 0;
let lastRedisWarnAt = 0;
const REDIS_BACKOFF_MS = 60_000;
const REDIS_WARN_THROTTLE_MS = 60_000;

function isRedisReadBackedOff() {
  return Date.now() < redisReadBackoffUntil;
}

function handleRedisError(action, err) {
  const now = Date.now();
  redisReadBackoffUntil = now + REDIS_BACKOFF_MS;
  if (now - lastRedisWarnAt >= REDIS_WARN_THROTTLE_MS) {
    lastRedisWarnAt = now;
    console.warn(`[redisClient] ${action} fallback to RAM cache (silencing further warnings for 60s):`, err.message);
  }
}

async function saveRoom(channelId, zoneId, ownerId, settings = {}) {
  let roomObj;
  if (typeof zoneId === "object" && zoneId !== null) {
    roomObj = {
      zoneId: zoneId.zoneId || "vip",
      ownerId: zoneId.ownerId || ownerId,
      createdAt: zoneId.createdAt || Date.now(),
      emptyAt: zoneId.emptyAt || null,
      settings: defaultRoomSettings(zoneId.settings || settings),
    };
  } else {
    roomObj = {
      zoneId,
      ownerId,
      createdAt: Date.now(),
      emptyAt: null,
      settings: defaultRoomSettings(settings),
    };
  }
  roomsCache[channelId] = roomObj;
  try {
    const r = getRedis();
    await r.hset("rooms:active", {
      [channelId]: JSON.stringify(roomObj),
    });
  } catch (err) {
    handleRedisError("saveRoom", err);
  }
}

async function getRoom(channelId) {
  if (roomsCache[channelId] && (Date.now() - roomsCacheTime < ROOMS_CACHE_TTL_MS)) {
    return roomsCache[channelId];
  }
  if (isRedisReadBackedOff()) {
    return roomsCache[channelId] || null;
  }
  try {
    const r = getRedis();
    const raw = await r.hget("rooms:active", channelId);
    if (!raw) {
      delete roomsCache[channelId];
      return null;
    }
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    roomsCache[channelId] = parsed;
    return parsed;
  } catch (err) {
    handleRedisError("getRoom", err);
    return roomsCache[channelId] || null;
  }
}

async function updateRoom(channelId, patch) {
  const room = await getRoom(channelId);
  if (!room) return null;

  const nextRoom = {
    ...room,
    ...patch,
    settings: {
      ...(room.settings || {}),
      ...(patch.settings || {}),
    },
  };

  roomsCache[channelId] = nextRoom;
  try {
    const r = getRedis();
    await r.hset("rooms:active", { [channelId]: JSON.stringify(nextRoom) });
  } catch (err) {
    handleRedisError("updateRoom", err);
  }
  return nextRoom;
}

async function setRoomEmpty(channelId, emptyAt) {
  const room = await getRoom(channelId);
  if (!room) return;

  room.emptyAt = emptyAt;
  if (emptyAt && room.zoneId === "vip") {
    room.needsOwnerPanel = true;
  }
  roomsCache[channelId] = room;
  try {
    const r = getRedis();
    await r.hset("rooms:active", { [channelId]: JSON.stringify(room) });
  } catch (err) {
    handleRedisError("setRoomEmpty", err);
  }
}

async function deleteRoom(channelId) {
  delete roomsCache[channelId];
  try {
    const r = getRedis();
    await r.hdel("rooms:active", channelId);
  } catch (err) {
    handleRedisError("deleteRoom", err);
  }
}

async function getAllRooms() {
  if (roomsCacheTime > 0 && (Date.now() - roomsCacheTime < ROOMS_CACHE_TTL_MS)) {
    return roomsCache;
  }
  if (isRedisReadBackedOff()) {
    return roomsCache;
  }
  try {
    const r = getRedis();
    const raw = await r.hgetall("rooms:active");
    if (!raw) {
      roomsCache = {};
      roomsCacheTime = Date.now();
      return roomsCache;
    }

    const result = {};
    for (const [channelId, value] of Object.entries(raw)) {
      result[channelId] = typeof value === "string" ? JSON.parse(value) : value;
    }
    roomsCache = result;
    roomsCacheTime = Date.now();
    return roomsCache;
  } catch (err) {
    handleRedisError("getAllRooms", err);
    return roomsCache;
  }
}

async function saveSeparator(zoneId, channelId) {
  if (!channelId) {
    delete separatorsCache[zoneId];
  } else {
    separatorsCache[zoneId] = channelId;
  }
  try {
    const r = getRedis();
    if (!channelId) {
      await r.hdel("separators", zoneId);
    } else {
      await r.hset("separators", { [zoneId]: channelId });
    }
  } catch (err) {
    handleRedisError("saveSeparator", err);
  }
}

async function getSeparator(zoneId) {
  if (separatorsCache[zoneId]) return separatorsCache[zoneId];
  if (isRedisReadBackedOff()) return null;
  try {
    const r = getRedis();
    const res = await r.hget("separators", zoneId);
    if (res) separatorsCache[zoneId] = res;
    return res;
  } catch (err) {
    handleRedisError("getSeparator", err);
    return separatorsCache[zoneId] || null;
  }
}

async function getAllSeparators() {
  if (isRedisReadBackedOff()) return separatorsCache;
  try {
    const r = getRedis();
    const raw = await r.hgetall("separators");
    if (raw) separatorsCache = { ...raw, ...separatorsCache };
    return separatorsCache;
  } catch (err) {
    handleRedisError("getAllSeparators", err);
    return separatorsCache;
  }
}

const inMemoryLocks = new Map();

async function acquireLock(key, ttlMs = 30000) {
  const token = crypto.randomUUID();
  try {
    const r = getRedis();
    const result = await r.set(key, token, { nx: true, px: ttlMs });
    if (result !== "OK") return null;
    return { key, token };
  } catch (err) {
    console.warn("[redisClient] acquireLock fallback (Redis limit):", err.message);
    const now = Date.now();
    const existing = inMemoryLocks.get(key);
    if (existing && existing.expiresAt > now) {
      return null;
    }
    inMemoryLocks.set(key, { token, expiresAt: now + ttlMs });
    return { key, token, fallback: true };
  }
}

async function releaseLock(lock) {
  if (!lock?.key || !lock?.token) return false;
  if (lock.fallback) {
    const existing = inMemoryLocks.get(lock.key);
    if (existing && existing.token === lock.token) {
      inMemoryLocks.delete(lock.key);
    }
    return true;
  }
  try {
    const r = getRedis();
    const released = await r.eval(
      "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
      [lock.key],
      [lock.token]
    );
    return released === 1;
  } catch (err) {
    console.warn("[redisClient] releaseLock fallback:", err.message);
    return true;
  }
}

module.exports = {
  getRedis,
  saveRoom,
  getRoom,
  updateRoom,
  setRoomEmpty,
  deleteRoom,
  getAllRooms,
  saveSeparator,
  getSeparator,
  getAllSeparators,
  acquireLock,
  releaseLock,
};
