'use strict';

/**
 * Settings → Profile, Security, Notification preferences (per user), and the
 * caller's permissions per business. Errors: { message, errors: { field: reason } }.
 */
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const Joi = require('joi');
const { User, Business, BusinessUser } = require('../../models');
const sessions = require('../services/sessionService');
const permissions = require('../services/permissionService');
const notifications = require('../services/notificationService');
const ActivityLogger = require('../services/ActivityLoggerService');
const { send2FACodeEmail, sendNotificationEmail } = require('../helpers/mailService');
const { UUID_RE } = require('../helpers/uuid');

const LOCALES = ['en', 'ur'];
const isTimezone = (tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;

const schemas = {
  profile: Joi.object({
    name: Joi.string().trim().min(1).max(255),
    phone: Joi.string().trim().pattern(/^\+[1-9]\d{6,14}$/).allow(null, '').messages({ 'string.pattern.base': 'must be in E.164 format, e.g. +923001234567' }),
    timezone: Joi.string().trim().custom((v, h) => (isTimezone(v) ? v : h.message('must be an IANA timezone, e.g. Asia/Karachi'))).allow(null),
    locale: Joi.string().valid(...LOCALES).allow(null),
    avatar: Joi.any().strip(), // deprecated: use POST /users/me/avatar
  }).min(1),
  emailChange: Joi.object({ new_email: Joi.string().trim().lowercase().email().required(), password: Joi.string().required() }),
  emailVerify: Joi.object({ code: Joi.string().trim().length(6).required() }),
  password: Joi.object({
    current_password: Joi.string().required(),
    new_password: Joi.string().pattern(PASSWORD_RULE).required().messages({ 'string.pattern.base': 'must be at least 8 characters with a letter and a number' }),
  }),
  twoFactor: Joi.object({ enabled: Joi.boolean().required(), password: Joi.string().required() }),
  prefs: Joi.array().items(Joi.object({ type: Joi.string().required(), in_app: Joi.boolean().required(), email: Joi.boolean().required(), label: Joi.any().strip() })).min(1).required(),
};

/** Joi error → 400 with errors keyed by field (and the old details array). */
const invalid = (res, error) => {
  const errors = {};
  error.details.forEach((d) => { const k = d.path.join('.') || '_'; if (!errors[k]) errors[k] = d.message.replace(/^"[^"]+" /, ''); });
  return res.status(400).json({ success: false, message: 'Validation failed', errors, details: error.details.map((d) => d.message) });
};
const fieldError = (res, status, field, reason, message = reason) =>
  res.status(status).json({ success: false, message, errors: { [field]: reason } });

const handle = (name, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    const status = err.status || err.statusCode;
    if (status && status < 500) return res.status(status).json({ success: false, message: err.message, ...(err.errors && { errors: err.errors }) });
    console.error(`[settingsController.${name}] Error:`, err);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

const audit = (req, description, properties = {}) => ActivityLogger.log({
  req, logName: 'security', description, subjectType: 'User', subjectId: req.user.id, causerId: req.user.id, properties,
});

const checkPassword = async (user, password) => Boolean(user.password && password && (await bcrypt.compare(password, user.password)));

/** Profile fields + roles/permissions for the active business (?business_uuid=, default: first). */
const profilePayload = async (userId, businessUuid) => {
  const user = await User.findByPk(userId);
  let activeId = null;
  if (businessUuid && UUID_RE.test(businessUuid)) {
    activeId = (await Business.findOne({ where: { uuid: String(businessUuid).toLowerCase() }, attributes: ['id'] }))?.id || null;
  }
  const { token, user: brief, ...access } = await sessions.authPayload(user, undefined, activeId);
  return {
    profile: {
      id: user.id,
      uuid: user.uuid,
      name: user.name,
      email: user.email,
      phone: user.phone,
      avatar_url: user.avatar,
      timezone: user.timezone,
      locale: user.locale,
      two_factor_enabled: user.two_factor_enabled,
      email_verified: Boolean(user.email_verified_at),
      pending_email: user.pending_email,
      created_at: user.created_at,
    },
    is_super_admin: brief.is_super_admin,
    ...access,
  };
};

// ─── avatar upload (multipart field `file`) ──────────────────────────────────
const multer = require('multer');
const AVATAR_DIR = path.join(__dirname, '../public/uploads/avatars');
const imageUpload = (dir) => multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => { fs.mkdirSync(dir, { recursive: true }); cb(null, dir); },
    filename: (req, file, cb) => cb(null, `${Date.now()}-${require('crypto').randomBytes(6).toString('hex')}${path.extname(file.originalname).toLowerCase() || '.jpg'}`),
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype);
    cb(ok ? null : Object.assign(new Error('must be a JPG, PNG or WEBP image'), { field: 'file' }), ok);
  },
}).single('file');

/** Multer as middleware with field-keyed errors. */
const withImage = (dir) => (req, res, next) => imageUpload(dir)(req, res, (err) => {
  if (!err) return next();
  return fieldError(res, 400, 'file', err.code === 'LIMIT_FILE_SIZE' ? 'must be 2 MB or smaller' : err.message, 'Validation failed');
});
const removeLocalFile = (url) => {
  if (url && url.startsWith('/public/uploads/')) fs.promises.unlink(path.join(__dirname, '..', url.replace(/^\/public/, 'public'))).catch(() => {});
};

module.exports = {
  imageUpload: withImage,
  removeLocalFile,
  AVATAR_DIR,

  // ── Profile ────────────────────────────────────────────────────────────────
  getMe: handle('getMe', async (req, res) => {
    res.json({ success: true, ...(await profilePayload(req.user.id, req.query.business_uuid)) });
  }),

  updateMe: handle('updateMe', async (req, res) => {
    const { error, value } = schemas.profile.validate(req.body || {}, { abortEarly: false });
    if (error) return invalid(res, error);
    if (value.phone === '') value.phone = null;
    await User.update(value, { where: { id: req.user.id } });
    res.json({ success: true, message: 'Profile updated', ...(await profilePayload(req.user.id, req.query.business_uuid)) });
  }),

  uploadAvatar: handle('uploadAvatar', async (req, res) => {
    if (!req.file) return fieldError(res, 400, 'file', 'is required', 'Validation failed');
    // shortcut: stored as uploaded (≤ 2 MB), not resized to 256×256; add an image library (e.g. sharp) to resize.
    const url = `/public/uploads/avatars/${req.file.filename}`;
    const user = await User.findByPk(req.user.id);
    removeLocalFile(user.avatar);
    await user.update({ avatar: url });
    res.json({ success: true, data: { avatar_url: url } });
  }),

  deleteAvatar: handle('deleteAvatar', async (req, res) => {
    const user = await User.findByPk(req.user.id);
    removeLocalFile(user.avatar);
    await user.update({ avatar: null });
    res.json({ success: true, data: { avatar_url: null } });
  }),

  /** Step 1: password check, 6-digit code to the NEW address. */
  requestEmailChange: handle('requestEmailChange', async (req, res) => {
    const { error, value } = schemas.emailChange.validate(req.body || {}, { abortEarly: false });
    if (error) return invalid(res, error);
    const user = await User.findByPk(req.user.id);
    if (!(await checkPassword(user, value.password))) return fieldError(res, 401, 'password', 'is incorrect', 'Current password is incorrect');
    if (value.new_email === user.email) return fieldError(res, 400, 'new_email', 'is already your email');
    if (await User.findOne({ where: { email: value.new_email }, paranoid: false, attributes: ['id'] })) {
      return fieldError(res, 409, 'new_email', 'is already used by another account');
    }
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await user.update({ pending_email: value.new_email, email_change_code: code, email_change_expires_at: new Date(Date.now() + 10 * 60 * 1000) });
    await send2FACodeEmail(value.new_email, code, 'Confirm your new email address');
    res.json({ success: true, message: `A 6-digit code was sent to ${value.new_email}. It expires in 10 minutes.`, data: { pending_email: value.new_email } });
  }),

  /** Step 2: code → email changes; the old address gets a notice. */
  verifyEmailChange: handle('verifyEmailChange', async (req, res) => {
    const { error, value } = schemas.emailVerify.validate(req.body || {}, { abortEarly: false });
    if (error) return invalid(res, error);
    const user = await User.findByPk(req.user.id);
    if (!user.pending_email || !user.email_change_code) return fieldError(res, 400, 'code', 'no email change is pending');
    if (new Date() > new Date(user.email_change_expires_at)) return fieldError(res, 400, 'code', 'has expired; request a new one');
    if (user.email_change_code !== value.code) return fieldError(res, 400, 'code', 'is incorrect');
    const oldEmail = user.email;
    await user.update({ email: user.pending_email, email_verified_at: new Date(), pending_email: null, email_change_code: null, email_change_expires_at: null });
    sendNotificationEmail(oldEmail, 'Your email was changed', `The email on your account was changed to ${user.email}. If this wasn't you, contact support right away.`);
    audit(req, 'Email changed', { from: oldEmail, to: user.email });
    res.json({ success: true, message: 'Email updated', ...(await profilePayload(req.user.id, req.query.business_uuid)) });
  }),

  // ── Security ───────────────────────────────────────────────────────────────
  changePassword: handle('changePassword', async (req, res) => {
    const { error, value } = schemas.password.validate(req.body || {}, { abortEarly: false });
    if (error) return invalid(res, error);
    const user = await User.findByPk(req.user.id);
    if (!(await checkPassword(user, value.current_password))) return fieldError(res, 401, 'current_password', 'is incorrect', 'Current password is incorrect');
    if (await bcrypt.compare(value.new_password, user.password)) return fieldError(res, 400, 'new_password', 'must be different from the current password');
    await user.update({ password: await bcrypt.hash(value.new_password, 10) });
    const signedOut = await sessions.revokeOthers(user.id, req.user.sid);
    sendNotificationEmail(user.email, 'Your password was changed', 'Your account password was just changed and other devices were signed out. If this wasn\'t you, reset your password now.');
    audit(req, 'Password changed', { other_sessions_revoked: signedOut });
    res.json({ success: true, message: 'Password changed. Other devices were signed out.', data: { other_sessions_revoked: signedOut } });
  }),

  setTwoFactor: handle('setTwoFactor', async (req, res) => {
    const { error, value } = schemas.twoFactor.validate(req.body || {}, { abortEarly: false });
    if (error) return invalid(res, error);
    const user = await User.findByPk(req.user.id);
    if (!(await checkPassword(user, value.password))) return fieldError(res, 401, 'password', 'is incorrect', 'Password is incorrect');
    await user.update({ two_factor_enabled: value.enabled });
    audit(req, value.enabled ? '2FA enabled' : '2FA disabled');
    res.json({ success: true, message: value.enabled ? 'Two-factor authentication is on' : 'Two-factor authentication is off', ...(await profilePayload(req.user.id, req.query.business_uuid)) });
  }),

  listSessions: handle('listSessions', async (req, res) => {
    res.json({ success: true, data: await sessions.list(req.user.id, req.user.sid) });
  }),

  /** DELETE /users/me/sessions?others=true — sign out every other device. */
  revokeOtherSessions: handle('revokeOtherSessions', async (req, res) => {
    if (req.query.others !== 'true') return fieldError(res, 400, 'others', 'must be true (to revoke one session use /users/me/sessions/{id})');
    const n = await sessions.revokeOthers(req.user.id, req.user.sid);
    audit(req, 'Signed out other sessions', { revoked: n });
    res.json({ success: true, data: { revoked: n } });
  }),

  revokeSession: handle('revokeSession', async (req, res) => {
    if (!UUID_RE.test(req.params.id)) return fieldError(res, 400, 'id', 'must be a session id from GET /users/me/sessions');
    if (!(await sessions.revoke(req.user.id, req.params.id.toLowerCase()))) return res.status(404).json({ success: false, message: 'Session not found' });
    audit(req, 'Session revoked', { session: req.params.id });
    res.json({ success: true, data: { id: req.params.id, current: req.params.id.toLowerCase() === req.user.sid } });
  }),

  // ── Permissions ────────────────────────────────────────────────────────────
  /** GET /users/me/permissions?business_uuid= — refetch after switching business. */
  myPermissions: handle('myPermissions', async (req, res) => {
    const uuid = req.query.business_uuid;
    if (!uuid || !UUID_RE.test(uuid)) return fieldError(res, 400, 'business_uuid', 'must be a valid UUID', 'Validation failed');
    const business = await Business.findOne({ where: { uuid: uuid.toLowerCase() }, attributes: ['id', 'uuid', 'name', 'created_by'] });
    if (!business) return res.status(404).json({ success: false, message: 'Business not found' });
    const access = await permissions.effective(req.user.id, business.id);
    const member = access.is_super_admin || access.is_owner
      || await BusinessUser.findOne({ where: { business_id: business.id, user_id: req.user.id, is_active: true }, attributes: ['id'] });
    if (!member) return res.status(403).json({ success: false, message: 'Forbidden: you do not have access to this business' });
    res.json({ success: true, data: { business_id: business.id, business_uuid: business.uuid, ...access } });
  }),

  // ── Notification preferences ───────────────────────────────────────────────
  getPreferences: handle('getPreferences', async (req, res) => {
    res.json({ success: true, data: await notifications.preferences(req.user.id) });
  }),

  setPreferences: handle('setPreferences', async (req, res) => {
    const { error, value } = schemas.prefs.validate(req.body, { abortEarly: false });
    if (error) return invalid(res, error);
    res.json({ success: true, data: await notifications.setPreferences(req.user.id, value) });
  }),
};
