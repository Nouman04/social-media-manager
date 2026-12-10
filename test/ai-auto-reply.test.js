'use strict';

/**
 * Self-check for AI auto-replies on real channels: a customer message on
 * WhatsApp / Instagram / Messenger → (AI mode ON) → AI reply sent back on the
 * same channel and account.
 *
 * The LLM call and the Meta send calls are stubbed, so no Redis, OpenRouter
 * key or connected account is needed. The real webhook handlers run against
 * the DB (business of alice@example.com); what they create is removed again.
 * Run: node test/ai-auto-reply.test.js
 */
const assert = require('assert');
const db = require('../models');
db.sequelize.options.logging = false;
const auto = require('../src/services/aiAutoReply');
const ai = require('../src/services/aiAgentService');
const realtime = require('../src/helpers/realtime');
const whatsapp = require('../src/services/whatsappService');
const instagram = require('../src/services/instagramService');
const messenger = require('../src/services/messengerService');

// ── stubs ────────────────────────────────────────────────────────────────────
let config = null;            // what ai.getConfig returns
let chatImpl = null;          // what ai.chat does
const chats = [];             // ai.chat calls
const sends = [];             // channel send calls
const events = [];            // socket events
ai.getConfig = async () => config;
ai.chat = async (businessId, args) => { chats.push({ businessId, ...args }); return chatImpl(args); };
whatsapp.sendTextMessage = async (...a) => { sends.push({ platform: 'whatsapp', args: a }); };
instagram.sendTextMessage = async (...a) => { sends.push({ platform: 'instagram', args: a }); };
messenger.sendTextMessage = async (...a) => { sends.push({ platform: 'messenger', args: a }); };
realtime.emitToBusiness = (businessId, event, payload) => events.push({ businessId, event, payload });
const reset = () => { chats.length = 0; sends.length = 0; events.length = 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The webhook handlers do not await the auto-reply; collect its promise so the test can.
const pending = [];
const realHandle = auto.handleInbound;
auto.handleInbound = (args) => { const p = realHandle(args); pending.push(p); return p; };
const settle = async () => { await Promise.all(pending.splice(0)); };

(async () => {
  const B = 1;

  // ── 1. AI OFF → nothing ──
  config = { business_id: B, is_active: false };
  chatImpl = async () => ({ reply: 'hi', paused: false });
  reset();
  let r = await realHandle({ platform: 'whatsapp', businessId: B, accountId: 5, contactId: '923001112233', text: 'Hello' });
  assert.deepStrictEqual(r, { skipped: 'ai_off' });
  assert.strictEqual(chats.length + sends.length, 0, 'AI off: no AI call, no reply');

  // ── 2. AI ON → reply on the same channel + account ──
  config = { business_id: B, is_active: true };
  reset();
  r = await realHandle({ platform: 'whatsapp', businessId: B, accountId: 5, contactId: '923001112233', text: ' Price? ' });
  assert.strictEqual(r.replied, true);
  assert.deepStrictEqual(chats[0], { businessId: B, platform: 'whatsapp', senderId: '923001112233', message: 'Price?' });
  assert.deepStrictEqual(sends[0], { platform: 'whatsapp', args: [B, '923001112233', 'hi', false, null, null, 5] }, 'WhatsApp reply from account 5');
  assert.ok(events.some((e) => e.event === 'ai:reply'), 'ai:reply event');

  reset();
  await realHandle({ platform: 'instagram', businessId: B, accountId: 7, contactId: '1784', text: 'Hi' });
  assert.deepStrictEqual(sends[0].args, [B, '1784', 'hi', null, null, 7], 'Instagram reply from account 7');
  reset();
  await realHandle({ platform: 'messenger', businessId: B, accountId: 9, contactId: '2400', text: 'Hi' });
  assert.deepStrictEqual(sends[0].args, [B, '2400', 'hi', { accountId: 9 }], 'Messenger reply from Page 9');

  // ── 3. Handed to a human → AI quiet ──
  chatImpl = async () => ({ reply: null, paused: true });
  reset();
  r = await realHandle({ platform: 'whatsapp', businessId: B, accountId: 5, contactId: '923001112233', text: 'Hello?' });
  assert.deepStrictEqual(r, { skipped: 'handed_off' });
  assert.strictEqual(sends.length, 0, 'paused: no reply');

  // ── 4. Media / empty → skipped, AI never called ──
  reset();
  r = await realHandle({ platform: 'whatsapp', businessId: B, accountId: 5, contactId: '923001112233', text: null });
  assert.deepStrictEqual(r, { skipped: 'no_text' });
  assert.strictEqual(chats.length, 0);

  // ── 5. One customer's messages are handled in order, never at the same time ──
  let running = 0; let maxRunning = 0;
  chatImpl = async (args) => { running++; maxRunning = Math.max(maxRunning, running); await sleep(60); running--; return { reply: `re:${args.message}` }; };
  reset();
  await Promise.all([
    realHandle({ platform: 'whatsapp', businessId: B, accountId: 5, contactId: 'C1', text: 'one' }),
    realHandle({ platform: 'whatsapp', businessId: B, accountId: 5, contactId: 'C1', text: 'two' }),
  ]);
  assert.strictEqual(maxRunning, 1, 'same customer: one at a time');
  assert.deepStrictEqual(sends.map((s) => s.args[2]), ['re:one', 're:two'], 'replies in order');

  // ── 6. AI failure → logged + ai:error, no crash ──
  chatImpl = async () => { throw new Error('LLM request failed: boom'); };
  reset();
  const origError = console.error; console.error = () => {};
  r = await realHandle({ platform: 'instagram', businessId: B, accountId: 7, contactId: '1784', text: 'Hi' });
  console.error = origError;
  assert.ok(r.error && events.some((e) => e.event === 'ai:error' && /boom/.test(e.payload.message)), 'ai:error emitted');

  // ── 7. Text extraction per channel ──
  assert.strictEqual(auto.textOf.whatsapp({ type: 'text', text: { body: 'hi' } }), 'hi');
  assert.strictEqual(auto.textOf.whatsapp({ type: 'interactive', interactive: { button_reply: { title: 'Yes' } } }), 'Yes');
  assert.strictEqual(auto.textOf.whatsapp({ type: 'image', image: { id: 'x' } }), null, 'WhatsApp image → no AI');
  assert.strictEqual(auto.textOf.instagram({ message: { text: 'hey' } }), 'hey');
  assert.strictEqual(auto.textOf.messenger({ postback: { title: 'Book now' } }), 'Book now');

  // ── 8. Real webhook handlers → AI reply (DB writes are cleaned up after) ──
  const alice = await db.User.findOne({ where: { email: 'alice@example.com' } });
  const biz = await db.Business.findOne({ where: { created_by: alice.id }, order: [['id', 'ASC']] });
  config = { business_id: biz.id, is_active: true };
  chatImpl = async (args) => ({ reply: `AI: ${args.message}` });
  const tag = Date.now().toString().slice(-6);
  const ids = { wa: `92300${tag}`, ig: `17841${tag}`, fb: `24000${tag}` };
  const owner = { created_by: alice.id };
  reset();
  try {
    await whatsapp._handleInboundMessage(biz.id, { id: 801, business_id: biz.id, display_phone_number: '15550000000', business: owner },
      { from: ids.wa, id: `wamid.test${tag}`, type: 'text', text: { body: 'Salam, price?' } }, {}, [{ wa_id: ids.wa, profile: { name: 'Test WA' } }]);
    await instagram._handleInboundMessage({ id: 802, business_id: biz.id, ig_user_id: '17840000000', business: owner }, ids.ig,
      { sender: { id: ids.ig }, message: { mid: `ig.test${tag}`, text: 'Do you deliver?' } });
    await messenger._handleInboundMessage({ id: 803, business_id: biz.id, page_id: '10000000', business: owner }, ids.fb,
      { sender: { id: ids.fb }, message: { mid: `fb.test${tag}`, text: 'Open Sunday?' } });
    await settle();

    const by = (p) => sends.find((s) => s.platform === p);
    assert.deepStrictEqual(by('whatsapp')?.args.slice(0, 3), [biz.id, ids.wa, 'AI: Salam, price?'], 'WhatsApp webhook → AI reply');
    assert.strictEqual(by('whatsapp').args[6], 801, 'from the number that received it');
    assert.deepStrictEqual(by('instagram')?.args.slice(0, 3), [biz.id, ids.ig, 'AI: Do you deliver?'], 'Instagram webhook → AI reply');
    assert.strictEqual(by('instagram').args[5], 802);
    assert.deepStrictEqual(by('messenger')?.args.slice(0, 3), [biz.id, ids.fb, 'AI: Open Sunday?'], 'Messenger webhook → AI reply');
    assert.deepStrictEqual(by('messenger').args[3], { accountId: 803 });

    // A duplicate delivery (Meta retry) must not trigger a second reply.
    const before = sends.length;
    await whatsapp._handleInboundMessage(biz.id, { id: 801, business_id: biz.id, display_phone_number: '15550000000', business: owner },
      { from: ids.wa, id: `wamid.test${tag}`, type: 'text', text: { body: 'Salam, price?' } }, {}, []);
    await settle();
    assert.strictEqual(sends.length, before, 'duplicate webhook → no second AI reply');
  } finally {
    const convs = await db.Conversation.findAll({ where: { business_id: biz.id, contact_identifier: Object.values(ids) } });
    await db.Conversation.destroy({ where: { id: convs.map((c) => c.id) } });
    await db.Contact.destroy({ where: { business_id: biz.id, phone: ids.wa } });
  }

  console.log('ai-auto-reply: all checks passed');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
