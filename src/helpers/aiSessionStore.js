'use strict';

const Redis = require('ioredis');

/**
 * AI chat sessions, one key per (platform, business, sender), so two
 * businesses — or two channels of one business — never share memory.
 * Holds the last MAX_HISTORY user/assistant messages and the handoff flag.
 *
 * Redis is optional. When Redis is reachable the sessions live there; when it
 * is not (not installed, stopped, REDIS_URL unset and nothing on :6379), they
 * live in this process's memory instead, so AI replies keep working.
 * shortcut: in-memory sessions are lost on restart and not shared between server instances; run Redis in production.
 */
const MAX_HISTORY = 15;
const TTL_SECONDS = 24 * 3600;

let client = null;
const redis = () => {
  if (!client) {
    // Fail fast when Redis is down instead of hanging the chat request.
    client = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      // Keep trying in the background (every 30s at most) so Redis is picked up once it starts.
      retryStrategy: (times) => Math.min(times * 2000, 30000),
    });
    client.on('error', () => {}); // handled per call by falling back to memory
  }
  return client;
};

// ── in-memory fallback ───────────────────────────────────────────────────────
const memory = new Map(); // key → { value, expiresAt }
const memGet = (key) => {
  const hit = memory.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) { memory.delete(key); return null; }
  return hit.value;
};
const memSet = (key, value) => {
  memory.set(key, { value, expiresAt: Date.now() + TTL_SECONDS * 1000 });
  if (memory.size > 10000) memory.delete(memory.keys().next().value);
};

let usingMemory = false;
const fallback = (err) => {
  if (!usingMemory) {
    usingMemory = true;
    console.warn(`[aiSessionStore] Redis unavailable (${err.message}) — keeping AI chat sessions in memory.`);
  }
};
const recovered = () => {
  if (usingMemory) {
    usingMemory = false;
    console.log('[aiSessionStore] Redis is back — AI chat sessions are stored in Redis again.');
  }
};

const keyOf = ({ platform, businessId, senderId }) => `ai:session:${platform}:${businessId}:${senderId}`;

/** Read a raw value: Redis when it answers, memory otherwise. */
const read = async (key) => {
  try {
    const raw = await redis().get(key);
    recovered();
    return raw;
  } catch (err) {
    fallback(err);
    return memGet(key);
  }
};

const load = async (ref) => {
  const raw = await read(keyOf(ref));
  const saved = raw ? JSON.parse(raw) : {};
  return { business_id: ref.businessId, platform: ref.platform, sender_id: ref.senderId, history: [], paused: false, ...saved };
};

const save = async (session) => {
  session.history = session.history.slice(-MAX_HISTORY);
  const key = keyOf({ platform: session.platform, businessId: session.business_id, senderId: session.sender_id });
  const value = JSON.stringify(session);
  try {
    await redis().set(key, value, 'EX', TTL_SECONDS);
    recovered();
  } catch (err) {
    fallback(err);
    memSet(key, value);
  }
};

const reset = async (ref) => {
  const key = keyOf(ref);
  memory.delete(key);
  try { await redis().del(key); recovered(); } catch (err) { fallback(err); }
};

/** 'redis' or 'memory' — where sessions are going right now (for logs / health checks). */
const backend = () => (usingMemory ? 'memory' : 'redis');

module.exports = { load, save, reset, backend, MAX_HISTORY };
