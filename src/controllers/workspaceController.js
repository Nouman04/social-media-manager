'use strict';

/**
 * Settings → Workspace: GET/PATCH /business/:id/profile and POST /business/:id/logo.
 * :id is the business id or uuid. Reading needs membership; changing needs the
 * settings.edit or company.edit permission (owner / Super Admin have all).
 */
const path = require('path');
const Joi = require('joi');
const { Business, BusinessProfile, BusinessUser, Country } = require('../../models');
const permissions = require('../services/permissionService');
const settings = require('./settingsController');
const { UUID_RE } = require('../helpers/uuid');

const LOGO_DIR = path.join(__dirname, '../public/uploads/logos');
const EDIT_PERMS = ['settings.edit', 'company.edit'];
const isTimezone = (tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } };
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const schema = Joi.object({
  name: Joi.string().trim().min(1).max(255),
  logo_url: Joi.string().trim().max(2000).allow(null, ''),
  timezone: Joi.string().trim().custom((v, h) => (isTimezone(v) ? v : h.message('must be an IANA timezone, e.g. Asia/Karachi'))).allow(null),
  currency: Joi.string().trim().length(3).lowercase().allow(null),
  country_code: Joi.string().trim().length(2).uppercase().allow(null),
  NTN: Joi.string().trim().max(50).allow(null, ''),
  business_hours: Joi.array().items(Joi.object({
    day: Joi.number().integer().min(0).max(6).required(),
    open: Joi.string().pattern(TIME).allow(null).messages({ 'string.pattern.base': 'must be HH:MM' }),
    close: Joi.string().pattern(TIME).allow(null).messages({ 'string.pattern.base': 'must be HH:MM' }),
    closed: Joi.boolean().default(false),
  })).max(7).unique('day').allow(null),
}).min(1);

const errorsOf = (error) => {
  const errors = {};
  error.details.forEach((d) => { const k = d.path.join('.'); if (!errors[k]) errors[k] = d.message.replace(/^"[^"]+" /, ''); });
  return errors;
};

/** Business by id or uuid + the caller's access. */
const load = async (req, res, needEdit) => {
  const key = String(req.params.id);
  const where = UUID_RE.test(key) ? { uuid: key.toLowerCase() } : /^\d+$/.test(key) ? { id: Number(key) } : null;
  const business = where && await Business.findOne({ where });
  if (!business) { res.status(404).json({ success: false, message: 'Business not found' }); return null; }

  const access = await permissions.effective(req.user.id, business.id);
  const member = access.is_super_admin || access.is_owner
    || await BusinessUser.findOne({ where: { business_id: business.id, user_id: req.user.id, is_active: true }, attributes: ['id'] });
  if (!member) { res.status(403).json({ success: false, message: 'Forbidden: you do not have access to this business' }); return null; }
  if (needEdit && !(await permissions.hasAny(req.user.id, business.id, EDIT_PERMS))) {
    res.status(403).json({ success: false, message: 'Forbidden: you need the settings.edit or company.edit permission to change workspace settings', required: EDIT_PERMS });
    return null;
  }
  return business;
};

/** The full Workspace object. */
const view = async (business) => {
  const profile = await BusinessProfile.findOne({ where: { business_id: business.id }, include: [{ model: Country, as: 'country', attributes: ['id', 'name', 'code'] }] });
  return {
    id: business.id,
    uuid: business.uuid,
    name: business.name,
    is_active: business.is_active,
    logo_url: profile?.logo || null,
    timezone: profile?.timezone || null,
    currency: profile?.currency || null,
    country_code: profile?.country?.code || null,
    country: profile?.country || null,
    business_hours: profile?.business_hours || [],
    NTN: profile?.NTN || null,
  };
};

const getOrCreateProfile = async (businessId) =>
  (await BusinessProfile.findOne({ where: { business_id: businessId } })) || BusinessProfile.create({ business_id: businessId });

const handle = (name, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    console.error(`[workspaceController.${name}] Error:`, err);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

module.exports = {
  LOGO_DIR,

  getProfile: handle('getProfile', async (req, res) => {
    const business = await load(req, res, false);
    if (!business) return;
    const data = await view(business);
    res.json({ success: true, data, profile: data });
  }),

  updateProfile: handle('updateProfile', async (req, res) => {
    const business = await load(req, res, true);
    if (!business) return;
    const { error, value } = schema.validate(req.body || {}, { abortEarly: false });
    if (error) return res.status(400).json({ success: false, message: 'Validation failed', errors: errorsOf(error) });

    const fields = {};
    if (value.country_code !== undefined) {
      if (value.country_code === null) fields.country_id = null;
      else {
        const country = await Country.findOne({ where: { code: value.country_code }, attributes: ['id'] });
        if (!country) return res.status(400).json({ success: false, message: 'Validation failed', errors: { country_code: 'is not a known country code' } });
        fields.country_id = country.id;
      }
    }
    if (value.logo_url !== undefined) fields.logo = value.logo_url || null;
    for (const k of ['timezone', 'currency', 'business_hours', 'NTN']) if (value[k] !== undefined) fields[k] = value[k] === '' ? null : value[k];

    if (value.name !== undefined) await business.update({ name: value.name });
    if (Object.keys(fields).length) await (await getOrCreateProfile(business.id)).update(fields);

    const data = await view(business);
    res.json({ success: true, message: 'Workspace updated', data, profile: data });
  }),

  /** POST /business/:id/logo (multipart field `file`, jpg/png/webp ≤ 2 MB) → { logo_url } */
  uploadLogo: handle('uploadLogo', async (req, res) => {
    const business = await load(req, res, true);
    if (!business) { if (req.file) settings.removeLocalFile(`/public/uploads/logos/${req.file.filename}`); return; }
    if (!req.file) return res.status(400).json({ success: false, message: 'Validation failed', errors: { file: 'is required' } });
    // shortcut: stored as uploaded (≤ 2 MB), not resized; add an image library (e.g. sharp) to resize.
    const url = `/public/uploads/logos/${req.file.filename}`;
    const profile = await getOrCreateProfile(business.id);
    settings.removeLocalFile(profile.logo);
    await profile.update({ logo: url });
    res.json({ success: true, data: { logo_url: url } });
  }),
};
