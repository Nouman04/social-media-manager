'use strict';

/**
 * Login sessions. Every login creates a user_sessions row; its uuid goes in
 * the JWT as `sid`. The auth middleware checks the session on each request, so
 * a revoked session (sign out other devices, password change) stops working
 * at once instead of when the JWT expires.
 */
const jwt = require('jsonwebtoken');
const { Op } = require('sequelize');
const { User, UserSession, Business, BusinessUser } = require('../../models');
const permissions = require('./permissionService');

const SECRET = process.env.NODE_SECRET_KEY || 'smm_secret_key';
const TTL_HOURS = 24;
const TOUCH_EVERY_MS = 60 * 1000;

// Short cache so every request doesn't hit the DB; revoke() clears it.
const sessionCache = new Map(); // sid → { at, active }

/** "Chrome on Windows" style labels from the User-Agent, no dependency needed. */
const parseUserAgent = (ua = '') => {
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : /PostmanRuntime/.test(ua) ? 'Postman' : null;
  const device = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : null;
  return { browser, device };
};

const clientIp = (req) => String(req?.headers?.['x-forwarded-for'] || req?.socket?.remoteAddress || req?.ip || '').split(',')[0].trim() || null;

/** Create a session for this login and return { token, session }. */
const issue = async (user, req, businessId = null) => {
  const ua = req?.headers?.['user-agent'] || null;
  const { browser, device } = parseUserAgent(ua || '');
  const session = await UserSession.create({
    user_id: user.id,
    user_agent: ua,
    browser,
    device,
    ip: clientIp(req),
    location: null, // shortcut: no IP geolocation yet; add a GeoIP lookup when needed
    expires_at: new Date(Date.now() + TTL_HOURS * 3600 * 1000),
  });
  const token = jwt.sign(
    { id: user.id, email: user.email, sid: session.uuid, ...(businessId && { business_id: businessId }) },
    SECRET,
    { expiresIn: `${TTL_HOURS}h` }
  );
  return { token, session };
};

/** Is this session usable? Also bumps last_active_at (at most once a minute). */
const isActive = async (sid) => {
  const hit = sessionCache.get(sid);
  if (hit && Date.now() - hit.at < TOUCH_EVERY_MS) return hit.active;
  const session = await UserSession.findOne({ where: { uuid: sid }, attributes: ['id', 'revoked_at', 'expires_at'] });
  const active = Boolean(session && !session.revoked_at && session.expires_at > new Date());
  if (active) await UserSession.update({ last_active_at: new Date() }, { where: { id: session.id }, silent: true });
  sessionCache.set(sid, { at: Date.now(), active });
  if (sessionCache.size > 10000) sessionCache.delete(sessionCache.keys().next().value);
  return active;
};

/**
 * Accept a JWT payload: tokens with a `sid` must point at a live session.
 * shortcut: tokens issued before sessions existed (no sid) stay valid until they
 * expire (max 24h); after that every token carries a sid.
 */
const acceptPayload = async (payload) => {
  if (payload.sid && !(await isActive(payload.sid))) return false;
  return true;
};

/** Verify a raw JWT (socket handshake). Returns { userId, sid } or null. */
const verifyToken = async (token) => {
  try {
    const payload = jwt.verify(token, SECRET);
    if (!(await acceptPayload(payload))) return null;
    if (!(await User.findByPk(payload.id, { attributes: ['id'] }))) return null;
    return { userId: payload.id, sid: payload.sid || null };
  } catch {
    return null;
  }
};

const list = async (userId, currentSid) => {
  const rows = await UserSession.findAll({
    where: { user_id: userId, revoked_at: null, expires_at: { [Op.gt]: new Date() } },
    order: [['last_active_at', 'DESC']],
  });
  return rows.map((s) => ({
    id: s.uuid,
    device: s.device,
    browser: s.browser,
    ip: s.ip,
    location: s.location,
    last_active_at: s.last_active_at,
    created_at: s.created_at,
    current: s.uuid === currentSid,
  }));
};

const forget = (sids) => sids.forEach((s) => sessionCache.delete(s));

/** Revoke one session of this user. Returns false when it is not theirs / not active. */
const revoke = async (userId, sid) => {
  const [n] = await UserSession.update({ revoked_at: new Date() }, { where: { uuid: sid, user_id: userId, revoked_at: null } });
  forget([sid]);
  return n > 0;
};

/** Revoke every session of the user except `keepSid`. Returns how many. */
const revokeOthers = async (userId, keepSid) => {
  const where = { user_id: userId, revoked_at: null, ...(keepSid && { uuid: { [Op.ne]: keepSid } }) };
  const rows = await UserSession.findAll({ where, attributes: ['uuid'] });
  await UserSession.update({ revoked_at: new Date() }, { where });
  forget(rows.map((r) => r.uuid));
  return rows.length;
};

/**
 * The login response (verify-2fa, login without 2FA, accept invitation):
 * user, businesses, active business, and roles + flat permission keys for it.
 */
const authPayload = async (user, token, activeBusinessId = null) => {
  const memberships = await BusinessUser.findAll({
    where: { user_id: user.id, is_active: true },
    include: [{ model: Business, as: 'business', attributes: ['id', 'uuid', 'name', 'is_active'] }],
  });
  // Businesses the user owns are listed even without a membership row.
  const owned = await Business.findAll({ where: { created_by: user.id }, attributes: ['id', 'uuid', 'name', 'is_active'] });
  const byId = new Map();
  memberships.forEach((m) => m.business && byId.set(m.business.id, { ...m.business.toJSON(), is_owner: Boolean(m.is_owner) }));
  owned.forEach((b) => byId.set(b.id, { ...b.toJSON(), is_owner: true }));
  const businesses = [...byId.values()];

  const active = businesses.find((b) => b.id === Number(activeBusinessId)) || businesses[0] || null;
  const access = await permissions.effective(user.id, active?.id || null);

  return {
    token,
    user: {
      id: user.id,
      uuid: user.uuid,
      name: user.name,
      email: user.email,
      avatar_url: user.avatar || null,
      is_super_admin: access.is_super_admin,
    },
    businesses,
    active_business_id: active?.id || null,
    active_business_uuid: active?.uuid || null,
    roles: access.roles,
    permissions: access.permissions,
  };
};

module.exports = { issue, isActive, acceptPayload, verifyToken, list, revoke, revokeOthers, authPayload, parseUserAgent };
