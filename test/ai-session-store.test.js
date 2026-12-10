'use strict';

/**
 * Self-check: AI chat sessions work without Redis (in-memory fallback).
 * Points REDIS_URL at a port nothing listens on, so Redis is "down".
 * Run: node test/ai-session-store.test.js
 */
process.env.REDIS_URL = 'redis://127.0.0.1:6399';
const assert = require('assert');
const store = require('../src/helpers/aiSessionStore');

(async () => {
  const origWarn = console.warn; console.warn = () => {};
  const ref = { platform: 'whatsapp', businessId: 1, senderId: '923001112233' };

  const t0 = Date.now();
  const fresh = await store.load(ref);
  assert.deepStrictEqual(fresh.history, [], 'new session starts empty');
  assert.strictEqual(fresh.paused, false);
  assert.ok(Date.now() - t0 < 3000, 'Redis down does not hang the request');
  assert.strictEqual(store.backend(), 'memory', 'falls back to memory');

  // Saved history comes back on the next load.
  fresh.history.push({ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' });
  fresh.paused = true;
  await store.save(fresh);
  const again = await store.load(ref);
  assert.strictEqual(again.history.length, 2);
  assert.strictEqual(again.paused, true, 'handoff flag kept');

  // Sessions stay separate per business / channel / sender.
  assert.strictEqual((await store.load({ ...ref, businessId: 2 })).history.length, 0);
  assert.strictEqual((await store.load({ ...ref, platform: 'instagram' })).history.length, 0);

  // History is trimmed to the last MAX_HISTORY turns.
  again.history = Array.from({ length: 40 }, (_, i) => ({ role: 'user', content: String(i) }));
  await store.save(again);
  const trimmed = await store.load(ref);
  assert.strictEqual(trimmed.history.length, store.MAX_HISTORY);
  assert.strictEqual(trimmed.history[trimmed.history.length - 1].content, '39', 'keeps the newest');

  await store.reset(ref);
  assert.strictEqual((await store.load(ref)).history.length, 0, 'reset clears it');

  console.warn = origWarn;
  console.log('ai-session-store: all checks passed (Redis down → memory)');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
