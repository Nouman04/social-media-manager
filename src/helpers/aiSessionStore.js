'use strict';

const Redis = require('ioredis');

/**
 * AI chat sessions in Redis, one key per (platform, business, sender), so two
 * businesses — or two channels of one business — never share memory.
 * Holds the last MAX_HISTORY user/assistant messages and the handoff flag.
 */
const MAX_HISTORY = 15;
const TTL_SECONDS = 24 * 3600;

let client = null;
const redis = () => {
  if (!client) {
    // Fail fast when Redis is down instead of hanging the chat request.
    client = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', { enableOfflineQueue: false, maxRetriesPerRequest: 1 });
    client.on('error', () => {}); // surfaced per request via the 503 below
  }
  return client;
};

const keyOf = ({ platform, businessId, senderId }) => `ai:session:${platform}:${businessId}:${senderId}`;

const unavailable = (err) => Object.assign(new Error(`AI session store unavailable — is Redis running? (${err.message})`), { status: 503 });

const load = async (ref) => {
  try {
    const raw = await redis().get(keyOf(ref));
    const saved = raw ? JSON.parse(raw) : {};
    return { business_id: ref.businessId, platform: ref.platform, sender_id: ref.senderId, history: [], paused: false, ...saved };
  } catch (err) { throw unavailable(err); }
};

const save = async (session) => {
  session.history = session.history.slice(-MAX_HISTORY);
  const ref = { platform: session.platform, businessId: session.business_id, senderId: session.sender_id };
  try { await redis().set(keyOf(ref), JSON.stringify(session), 'EX', TTL_SECONDS); } catch (err) { throw unavailable(err); }
};

const reset = async (ref) => {
  try { await redis().del(keyOf(ref)); } catch (err) { throw unavailable(err); }
};

module.exports = { load, save, reset, MAX_HISTORY };
