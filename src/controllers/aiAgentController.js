'use strict';

/**
 * AI Agent config + demo chat. Routes use authorizeBusiness, so req.businessId
 * is a business the caller belongs to.
 */
const Joi = require('joi');
const ai = require('../services/aiAgentService');
const { ACTIONS: N8N_ACTIONS } = require('../services/n8nService');

const scope = { business_id: Joi.any() }; // consumed by the business guard
const sender = Joi.string().trim().min(1).max(100).required();

const S = {
  config: Joi.object({
    ...scope,
    business_name: Joi.string().trim().min(1).max(255).required(),
    industry: Joi.string().trim().min(1).max(120).required(),
    description: Joi.string().trim().max(5000).allow('', null),
    ticket_categories: Joi.array().items(Joi.string().trim().min(1).max(60)).min(1).max(20).unique().required(),
    required_fields: Joi.array().items(Joi.object({
      key: Joi.string().trim().max(40),
      label: Joi.string().trim().min(1).max(60).required(),
      description: Joi.string().trim().max(200).allow(''),
    })).max(20).required(),
    is_active: Joi.boolean(),
    // Optional booking system via n8n. Omit = keep as is, null = disconnect, blank secret = keep the saved one.
    n8n: Joi.object({
      webhook_url: Joi.string().trim().uri({ scheme: ['https', 'http'] }).max(500).required(),
      secret: Joi.string().trim().min(16).max(200).allow('', null),
      actions: Joi.array().items(Joi.string().valid(...N8N_ACTIONS)).min(1).unique().required(),
    }).allow(null),
  }),
  chat: Joi.object({ ...scope, sender_id: sender, message: Joi.string().trim().min(1).max(4000).required() }),
  status: Joi.object({ ...scope, is_active: Joi.boolean().required() }),
  session: Joi.object({ ...scope, sender_id: sender }),
};

const body = (schema, req) => {
  const { value, error } = schema.validate(req.body, { abortEarly: false, stripUnknown: true });
  if (error) throw Object.assign(new Error('Validation failed'), { status: 400, details: error.details.map((d) => d.message) });
  return value;
};

const handle = (fn) => async (req, res) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (err) {
    const code = err.status || err.statusCode;
    if (code && code !== 500) return res.status(code).json({ success: false, message: err.message, ...(err.details && { details: err.details }) });
    console.error(`[aiAgentController] ${req.method} ${req.originalUrl} Error:`, err);
    return res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// The demo page is its own channel; live webhooks will pass whatsapp / instagram / messenger.
const demo = (req, v) => ({ platform: 'demo', senderId: v.sender_id });

module.exports = {
  getConfig: handle((req) => ai.getConfig(req.businessId)),
  saveConfig: handle((req) => ai.saveConfig(req.businessId, body(S.config, req))),
  setStatus: handle((req) => ai.setActive(req.businessId, body(S.status, req).is_active)),
  testN8n: handle((req) => ai.testN8n(req.businessId)),
  chat: handle((req) => { const v = body(S.chat, req); return ai.chat(req.businessId, { ...demo(req, v), message: v.message }); }),
  resume: handle((req) => ai.resume(req.businessId, demo(req, body(S.session, req)))),
  reset: handle(async (req) => { await ai.resetSession(req.businessId, demo(req, body(S.session, req))); return { reset: true }; }),
};
