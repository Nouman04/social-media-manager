'use strict';

/**
 * In-app notifications.
 *
 * notify(): for each recipient, read their preference for the event type;
 * in-app on → save a row (or update the unread row with the same group_key,
 * so 20 inbound messages in one chat stay one notification) and push
 * `notification:new` + `notification:count` to room user:<id>; email on → send it.
 */
const { Op, QueryTypes } = require('sequelize');
const { sequelize, Notification, NotificationPreference, User } = require('../../models');
const realtime = require('../helpers/realtime');
const { sendNotificationEmail } = require('../helpers/mailService');
const { httpError } = require('../helpers/uuid');

// Event types and their defaults (PDF "Event types (first version)").
const TYPES = {
  'conversation.assigned': { in_app: true, email: false, label: 'Conversation assigned to me' },
  'message.inbound': { in_app: true, email: false, label: 'New customer message' },
  mention: { in_app: true, email: true, label: 'Someone mentioned me' },
  'ticket.assigned': { in_app: true, email: true, label: 'Ticket assigned to me' },
  'ticket.sla_breached': { in_app: true, email: true, label: 'Ticket SLA breached' },
  'deal.assigned': { in_app: true, email: false, label: 'Deal assigned to me' },
  'task.due': { in_app: true, email: true, label: 'Task due soon' },
  'template.status_changed': { in_app: true, email: false, label: 'WhatsApp template status changed' },
  'channel.disconnected': { in_app: true, email: true, label: 'Channel disconnected' },
  'subscription_request.approved': { in_app: true, email: true, label: 'Plan request approved' },
  'subscription_request.rejected': { in_app: true, email: true, label: 'Plan request rejected' },
  'subscription_request.created': { in_app: true, email: true, label: 'New plan request (Super Admin)' },
  'team.member_joined': { in_app: true, email: false, label: 'New team member joined' },
};

const APP_URL = () => (process.env.APP_FRONTEND_URL || '').replace(/\/+$/, '');

/** Preferences of these users for one type → Map(userId → { in_app, email }). */
const prefsFor = async (userIds, type) => {
  const rows = await NotificationPreference.findAll({ where: { user_id: userIds, type } });
  const map = new Map(userIds.map((id) => [id, { in_app: TYPES[type].in_app, email: TYPES[type].email }]));
  rows.forEach((r) => map.set(r.user_id, { in_app: r.in_app, email: r.email }));
  return map;
};

const unreadCount = async (userId, businessId = null) => Notification.count({
  where: { user_id: userId, read_at: null, ...(businessId && { business_id: businessId }) },
});

const pushCount = async (userId, businessId) => {
  realtime.emitToUser(userId, 'notification:count', { business_id: businessId, count: await unreadCount(userId, businessId) });
};

/**
 * @param {object} n
 * @param {string} n.type          one of TYPES
 * @param {number} n.businessId
 * @param {number[]} n.userIds     recipients
 * @param {string} n.title
 * @param {string} [n.body]        cut to 200 chars
 * @param {string} [n.link]        in-app path, e.g. /inbox?conversation=12
 * @param {object} [n.data]
 * @param {number} [n.actorId]     who caused it (never notified about their own action)
 * @param {string} [n.groupKey]    unread rows with this key are updated instead of duplicated
 */
const notify = async ({ type, businessId = null, userIds = [], title, body = null, link = null, data = null, actorId = null, groupKey = null }) => {
  if (!TYPES[type]) throw new Error(`Unknown notification type: ${type}`);
  const recipients = [...new Set(userIds.filter(Boolean).map(Number))].filter((id) => id !== Number(actorId));
  if (!recipients.length) return [];

  const prefs = await prefsFor(recipients, type);
  const shortBody = body ? String(body).slice(0, 200) : null;
  const saved = [];
  const emailTo = [];

  for (const userId of recipients) {
    const pref = prefs.get(userId);
    if (pref.email) emailTo.push(userId);
    if (!pref.in_app) continue;

    let row = groupKey
      ? await Notification.findOne({ where: { user_id: userId, group_key: groupKey, read_at: null, ...(businessId && { business_id: businessId }) } })
      : null;
    if (row) {
      await row.update({ title, body: shortBody, link, data, actor_id: actorId });
      // Move the grouped row back to the top of the feed.
      await sequelize.query('UPDATE notifications SET created_at = NOW() WHERE id = :id', { replacements: { id: row.id } });
      await row.reload();
    } else {
      row = await Notification.create({ user_id: userId, business_id: businessId, type, title, body: shortBody, link, data, actor_id: actorId, group_key: groupKey });
    }
    saved.push(row);
    realtime.emitToUser(userId, 'notification:new', row.toJSON());
    pushCount(userId, businessId).catch(() => {});
  }

  if (emailTo.length) {
    const users = await User.findAll({ where: { id: emailTo }, attributes: ['id', 'email'] });
    const url = link && APP_URL() ? `\n\nOpen: ${APP_URL()}${link}` : '';
    users.forEach((u) => u.email && sendNotificationEmail(u.email, title, `${shortBody || title}${url}`));
  }
  return saved;
};

// Recipient helpers (lazy require: permissionService → realtime → sessionService cycle).
const notifyBusinessAdmins = async (businessId, n) => notify({ ...n, businessId, userIds: await require('./permissionService').admins(businessId) });
const notifyMembersWith = async (businessId, keys, n) => notify({ ...n, businessId, userIds: await require('./permissionService').membersWith(businessId, keys) });

/** Fire-and-forget wrapper for producers: a notification failure never breaks the action. */
const safe = (promise, where) => promise.catch((e) => console.warn(`[notifications] ${where}:`, e.message));

// ─── Feed ────────────────────────────────────────────────────────────────────

const encodeCursor = (row) => Buffer.from(JSON.stringify([new Date(row.created_at).toISOString(), String(row.id)])).toString('base64url');
const decodeCursor = (c) => {
  try { const v = JSON.parse(Buffer.from(String(c), 'base64url').toString()); if (Array.isArray(v) && v.length === 2) return v; } catch { /* fall through */ }
  throw httpError(400, 'Invalid cursor');
};
const utc = (d) => new Date(d).toISOString().slice(0, 19).replace('T', ' ');

const list = async (userId, businessId, { unread, limit, cursor }) => {
  const size = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const where = ['n.user_id = :userId'];
  const replacements = { userId, limit: size + 1 };
  if (businessId) { where.push('n.business_id = :businessId'); replacements.businessId = businessId; }
  if (unread === 'true' || unread === true) where.push('n.read_at IS NULL');
  if (cursor) {
    const [at, id] = decodeCursor(cursor);
    replacements.at = utc(at); replacements.cid = id;
    where.push('(n.created_at < :at OR (n.created_at = :at AND n.id < :cid))');
  }
  const ids = await sequelize.query(
    `SELECT n.id FROM notifications n WHERE ${where.join(' AND ')} ORDER BY n.created_at DESC, n.id DESC LIMIT :limit`,
    { replacements, type: QueryTypes.SELECT }
  );
  const page = ids.slice(0, size).map((r) => r.id);
  const rows = page.length
    ? await Notification.findAll({ where: { id: page }, include: [{ model: User, as: 'actor', attributes: ['id', 'name', 'avatar'] }], order: [['created_at', 'DESC'], ['id', 'DESC']] })
    : [];
  return {
    items: rows,
    next_cursor: ids.length > size && rows.length ? encodeCursor(rows[rows.length - 1]) : null,
    unread_count: await unreadCount(userId, businessId),
  };
};

const own = async (userId, id) => {
  const row = await Notification.findOne({ where: { id, user_id: userId } });
  if (!row) throw httpError(404, 'Notification not found'); // someone else's id looks the same as a missing one
  return row;
};

const setRead = async (userId, id, read) => {
  const row = await own(userId, id);
  await row.update({ read_at: read ? (row.read_at || new Date()) : null });
  realtime.emitToUser(userId, 'notification:read', { ids: [row.id], read });
  pushCount(userId, row.business_id).catch(() => {});
  return row;
};

const readAll = async (userId, businessId) => {
  const [n] = await Notification.update(
    { read_at: new Date() },
    { where: { user_id: userId, read_at: null, ...(businessId && { business_id: businessId }) } }
  );
  realtime.emitToUser(userId, 'notification:read', { all: true, business_id: businessId });
  pushCount(userId, businessId).catch(() => {});
  return { updated: n };
};

const remove = async (userId, id) => {
  const row = await own(userId, id);
  await row.destroy();
  pushCount(userId, row.business_id).catch(() => {});
  return { id: row.id };
};

/** Daily job: drop notifications older than 90 days. */
const cleanup = async () => Notification.destroy({ where: { created_at: { [Op.lt]: new Date(Date.now() - 90 * 24 * 3600 * 1000) } } });

// ─── Preferences ─────────────────────────────────────────────────────────────

/** Every event type with the user's choice (defaults when never saved). */
const preferences = async (userId) => {
  const rows = await NotificationPreference.findAll({ where: { user_id: userId } });
  const saved = new Map(rows.map((r) => [r.type, r]));
  return Object.entries(TYPES).map(([type, d]) => ({
    type,
    label: d.label,
    in_app: saved.has(type) ? saved.get(type).in_app : d.in_app,
    email: saved.has(type) ? saved.get(type).email : d.email,
  }));
};

const setPreferences = async (userId, items) => {
  const unknown = items.filter((i) => !TYPES[i.type]).map((i) => i.type);
  if (unknown.length) throw Object.assign(httpError(400, 'Validation failed'), { errors: { type: `Unknown type: ${unknown.join(', ')}` } });
  await sequelize.transaction(async (transaction) => {
    for (const i of items) {
      await sequelize.query(
        `INSERT INTO notification_preferences (user_id, type, in_app, email, created_at, updated_at)
         VALUES (:userId, :type, :inApp, :email, NOW(), NOW())
         ON DUPLICATE KEY UPDATE in_app = VALUES(in_app), email = VALUES(email), updated_at = NOW()`,
        { replacements: { userId, type: i.type, inApp: Boolean(i.in_app), email: Boolean(i.email) }, transaction }
      );
    }
  });
  return preferences(userId);
};

module.exports = {
  TYPES, notify, notifyBusinessAdmins, notifyMembersWith, safe,
  list, unreadCount, setRead, readAll, remove, cleanup, preferences, setPreferences,
};
