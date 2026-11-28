'use strict';

/**
 * In-app notification feed of the signed-in user. Only the caller's own rows
 * are visible; another user's id answers 404.
 * business_uuid (query, or body for read-all) narrows to one business; leave it
 * out to see all (e.g. Super Admin plan-request alerts).
 */
const express = require('express');
const authenticate = require('../middleware/authenticate');
const { Business } = require('../../models');
const notifications = require('../services/notificationService');
const { UUID_RE } = require('../helpers/uuid');

const router = express.Router();
router.use(authenticate);

const handle = (fn) => async (req, res) => {
  try {
    res.json({ success: true, ...(await fn(req)) });
  } catch (err) {
    const status = err.status || err.statusCode;
    if (status && status < 500) return res.status(status).json({ success: false, message: err.message });
    console.error(`[notifications] ${req.method} ${req.originalUrl} Error:`, err);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

/** business_uuid → business id (null when not given). */
const businessIdOf = async (uuid) => {
  if (uuid === undefined || uuid === '') return null;
  if (!UUID_RE.test(String(uuid))) throw Object.assign(new Error('business_uuid must be a valid UUID'), { status: 400 });
  const b = await Business.findOne({ where: { uuid: String(uuid).toLowerCase() }, attributes: ['id'] });
  if (!b) throw Object.assign(new Error('Business not found'), { status: 404 });
  return b.id;
};
const idOf = (req) => {
  if (!/^\d+$/.test(req.params.id)) throw Object.assign(new Error('Notification not found'), { status: 404 });
  return Number(req.params.id);
};

router.get('/', handle(async (req) => notifications.list(req.user.id, await businessIdOf(req.query.business_uuid), req.query)));
router.get('/unread-count', handle(async (req) => ({ count: await notifications.unreadCount(req.user.id, await businessIdOf(req.query.business_uuid)) })));
router.post('/read-all', handle(async (req) => ({ data: await notifications.readAll(req.user.id, await businessIdOf(req.body?.business_uuid)) })));
router.patch('/:id/read', handle(async (req) => ({ data: await notifications.setRead(req.user.id, idOf(req), true) })));
router.patch('/:id/unread', handle(async (req) => ({ data: await notifications.setRead(req.user.id, idOf(req), false) })));
router.delete('/:id', handle(async (req) => ({ data: await notifications.remove(req.user.id, idOf(req)) })));

module.exports = router;
