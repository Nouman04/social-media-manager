'use strict';

const realtime = require('./realtime');

/**
 * Keep conversations.last_message_at / last_inbound_* current on every saved
 * message, whatever code path saved it (send APIs, webhooks, campaigns).
 * A new inbound message also reopens a resolved or snoozed conversation.
 *
 * Never throws: a failure here must not lose the message that was just saved.
 */
/**
 * message.inbound: to the assignee, or everyone with inbox.view when unassigned.
 * One unread notification per conversation (group_key), refreshed on each message.
 */
const notifyInbound = async (msg) => {
  const { Conversation } = require('../../models');
  const conv = await Conversation.findByPk(msg.conversation_id, { attributes: ['id', 'business_id', 'assigned_to', 'contact_name', 'contact_identifier'] });
  if (!conv) return;
  const notifications = require('../services/notificationService');
  const p = msg.payload || {};
  const text = p.text?.body ?? p.message?.text ?? p[msg.message_type]?.caption ?? (msg.message_type !== 'text' ? `[${msg.message_type}]` : null);
  const n = {
    type: 'message.inbound',
    title: `New message from ${conv.contact_name || conv.contact_identifier || 'a customer'}`,
    body: text,
    link: `/inbox?conversation=${conv.id}`,
    data: { conversation_id: conv.id, message_id: msg.id },
    groupKey: `conversation:${conv.id}`,
  };
  if (conv.assigned_to) await notifications.notify({ ...n, businessId: conv.business_id, userIds: [conv.assigned_to] });
  else await notifications.notifyMembersWith(conv.business_id, ['inbox.view'], n);
};

const register = (db) => {
  const { Conversation } = db;

  const touch = async (msg, options = {}) => {
    try {
      if (msg.message_type === 'reaction') return;
      const at = msg.created_at || new Date();
      const inbound = msg.direction === 'inbound';
      const where = { id: msg.conversation_id };
      const tx = { transaction: options.transaction };

      await Conversation.update(
        inbound ? { last_message_at: at, last_inbound_at: at, last_inbound_message_id: msg.id } : { last_message_at: at },
        { where, ...tx }
      );

      if (inbound) {
        notifyInbound(msg).catch((e) => console.warn('[inboxHooks] message.inbound notify failed:', e.message));
        const [reopened] = await Conversation.update(
          { status: 'open', snoozed_until: null },
          { where: { ...where, status: ['resolved', 'snoozed'] }, ...tx }
        );
        if (reopened) {
          const conv = await Conversation.findByPk(msg.conversation_id, { attributes: ['id', 'business_id', 'status', 'assigned_to'], ...tx });
          realtime.emitToBusiness(conv.business_id, 'conversation:updated', { id: conv.id, status: conv.status, assigned_to: conv.assigned_to });
        }
      }
    } catch (err) {
      console.warn(`[inboxHooks] could not update conversation ${msg.conversation_id}:`, err.message);
    }
  };

  ['WhatsappMessage', 'InstagramMessage', 'MessengerMessage'].forEach((name) => {
    if (db[name]) db[name].addHook('afterCreate', 'inboxTouch', touch);
  });
};

module.exports = { register };
