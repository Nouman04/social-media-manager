'use strict';

/**
 * AI auto-reply for real customer chats.
 *
 * Called by the WhatsApp / Instagram / Messenger inbound webhook handlers right
 * after a customer message is saved. When the business's AI mode is ON, the
 * AI agent answers and the reply goes back on the same channel, from the same
 * connected account (number / IG account / Page) the customer wrote to.
 *
 * - Only text is answered (media, stickers… are left for a human).
 * - Messages from one customer are handled one after another, so two quick
 *   messages never race on the same chat memory.
 * - While the chat is handed off to a human (paused), the AI stays quiet.
 * - Any failure is logged and pushed to the business room as `ai:error`;
 *   it never affects saving the customer's message.
 */
const realtime = require('../helpers/realtime');

const queues = new Map(); // `${platform}:${businessId}:${contactId}` → tail promise

/** Send the AI's reply through the channel's normal send path (it is stored and shown in the inbox). */
const send = (platform, businessId, contactId, text, accountId) => {
  // Lazy: the channel services require this module.
  if (platform === 'whatsapp') return require('./whatsappService').sendTextMessage(businessId, contactId, text, false, null, null, accountId);
  if (platform === 'instagram') return require('./instagramService').sendTextMessage(businessId, contactId, text, null, null, accountId);
  if (platform === 'messenger') return require('./messengerService').sendTextMessage(businessId, contactId, text, { accountId });
  throw new Error(`Unknown platform ${platform}`);
};

const run = async ({ platform, businessId, accountId, contactId, text }) => {
  const ai = require('./aiAgentService');
  const config = await ai.getConfig(businessId);
  if (!config || !config.is_active) return { skipped: 'ai_off' };

  const result = await ai.chat(businessId, { platform, senderId: String(contactId), message: text });
  if (!result.reply) return { skipped: result.paused ? 'handed_off' : 'empty_reply' };

  await send(platform, businessId, String(contactId), result.reply, accountId);
  realtime.emitToBusiness(businessId, 'ai:reply', {
    platform, contact_id: String(contactId), account_id: accountId, ticket: result.ticket || null,
  });
  return { replied: true, ticket: result.ticket || null };
};

/**
 * Queue an auto-reply for one inbound customer message. Returns the promise
 * (callers do not await it; tests do).
 */
const handleInbound = ({ platform, businessId, accountId = null, contactId, text }) => {
  const message = String(text || '').trim();
  if (!businessId || !contactId || !message) return Promise.resolve({ skipped: 'no_text' });

  const key = `${platform}:${businessId}:${contactId}`;
  const job = (queues.get(key) || Promise.resolve())
    .then(() => run({ platform, businessId, accountId, contactId, text: message }))
    .catch((err) => {
      console.error(`[aiAutoReply] ${key} failed:`, err.message);
      realtime.emitToBusiness(businessId, 'ai:error', { platform, contact_id: String(contactId), message: err.message });
      return { error: err.message };
    });
  queues.set(key, job);
  job.finally(() => { if (queues.get(key) === job) queues.delete(key); });
  return job;
};

/** Text of an inbound message per channel (null for media-only messages). */
const textOf = {
  whatsapp: (m) => m?.text?.body || m?.button?.text || m?.interactive?.button_reply?.title || m?.interactive?.list_reply?.title || null,
  instagram: (event) => event?.message?.text || null,
  messenger: (event) => event?.message?.text || event?.postback?.title || null,
};

module.exports = { handleInbound, textOf };
