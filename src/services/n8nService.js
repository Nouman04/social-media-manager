'use strict';

/**
 * Optional link from the AI agent to a business's own booking system, through
 * an n8n workflow the business runs (Webhook node → their calendar / software
 * → Respond to Webhook node).
 *
 * The LLM never calls n8n. It asks for a booking tool; this file validates the
 * arguments, adds the customer from the chat session (never from the LLM),
 * and POSTs to the business's saved webhook URL with its secret in
 * X-SMM-Secret (n8n Webhook node → Authentication: Header Auth).
 *
 * Contract — request:  { action, request_id, customer: { channel, sender_id, phone }, params }
 *            response: { "ok": true, "data": ... }  or  { "ok": false, "error": "..." }
 */
const axios = require('axios');
const crypto = require('crypto');
const dns = require('dns');
const http = require('http');
const https = require('https');
const net = require('net');
const Joi = require('joi');
const { httpError } = require('../helpers/uuid');
const secretBox = require('../helpers/secretBox');

const ACTIONS = ['check_availability', 'create_booking', 'get_my_bookings', 'cancel_booking'];
const TIMEOUT_MS = 10000;
const MAX_RESULT_CHARS = 4000; // what the LLM gets back; keeps a huge reply from eating the context

// ─── Tool definitions shown to the LLM ──────────────────────────────────────

const confirmed = { type: 'boolean', description: 'true only after the customer clearly said yes to these exact details' };
const TOOL_DEFS = {
  check_availability: {
    description: 'Get free booking slots for one date from the business\'s live booking system.',
    properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, service: { type: 'string', description: 'Service the customer wants, if known' } },
    required: ['date'],
  },
  create_booking: {
    description: 'Book one slot returned by check_availability. Only after the customer confirmed the exact slot.',
    properties: {
      slot_id: { type: 'string', description: 'id of a slot from check_availability' },
      service: { type: 'string' },
      customer_name: { type: 'string' },
      notes: { type: 'string', description: 'Anything the business should know' },
      customer_confirmed: confirmed,
    },
    required: ['slot_id', 'customer_confirmed'],
  },
  get_my_bookings: {
    description: 'List this customer\'s own upcoming bookings.',
    properties: {},
    required: [],
  },
  cancel_booking: {
    description: 'Cancel one of this customer\'s bookings. Only after the customer confirmed which one.',
    properties: { booking_id: { type: 'string', description: 'id from get_my_bookings' }, customer_confirmed: confirmed },
    required: ['booking_id', 'customer_confirmed'],
  },
};

const enabledActions = (config) => (config.n8n_webhook_url && config.n8n_secret ? (config.n8n_actions || []).filter((a) => ACTIONS.includes(a)) : []);

/** Tools for the actions this business switched on; [] when n8n is not connected. */
const toolDefs = (config) => enabledActions(config).map((name) => ({
  type: 'function',
  function: {
    name,
    description: TOOL_DEFS[name].description,
    parameters: { type: 'object', properties: TOOL_DEFS[name].properties, required: TOOL_DEFS[name].required },
  },
}));

// ─── Argument validation (LLM output is untrusted) ──────────────────────────

const str = (max) => Joi.string().trim().max(max);
const mustConfirm = Joi.boolean().valid(true).required()
  .messages({ 'any.only': 'confirm the exact details with the customer first, then call again with customer_confirmed=true', 'any.required': 'customer_confirmed is required' });
const PARAMS = {
  check_availability: Joi.object({ date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required().messages({ 'string.pattern.base': 'date must be YYYY-MM-DD' }), service: str(100) }),
  create_booking: Joi.object({ slot_id: str(100).min(1).required(), service: str(100), customer_name: str(100), notes: str(500), customer_confirmed: mustConfirm }),
  get_my_bookings: Joi.object({}),
  cancel_booking: Joi.object({ booking_id: str(100).min(1).required(), customer_confirmed: mustConfirm }),
};

const validateParams = (action, args) => {
  const { value, error } = PARAMS[action].validate(args || {}, { abortEarly: false, stripUnknown: true });
  const errors = error ? error.details.map((d) => d.message) : [];
  if (value.date) {
    const day = Date.parse(`${value.date}T00:00:00Z`);
    if (Number.isNaN(day)) errors.push('date is not a real date');
    else if (day < Date.now() - 2 * 86400000) errors.push('date is in the past'); // 2-day slack covers time zones
  }
  if (errors.length) throw Object.assign(httpError(400, 'Invalid booking request'), { details: errors });
  delete value.customer_confirmed; // our guard, not the business's concern
  return value;
};

// ─── URL safety (SSRF): the URL is typed in by a business user ─────────────

// shortcut: N8N_ALLOW_PRIVATE_URLS=true lets http:// and localhost/LAN n8n through, for local testing only; never set it in production.
const allowPrivate = () => process.env.N8N_ALLOW_PRIVATE_URLS === 'true' && process.env.NODE_ENV !== 'production';

const blocked = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]]
  .forEach(([a, p]) => blocked.addSubnet(a, p, 'ipv4'));
[['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['::ffff:0:0', 96]].forEach(([a, p]) => blocked.addSubnet(a, p, 'ipv6'));
const isBlocked = (address, family) => blocked.check(address, family === 6 || family === 'IPv6' || net.isIPv6(address) ? 'ipv6' : 'ipv4');

/** Checks the address at connect time, so a hostname cannot pass a check and then resolve elsewhere. */
const safeLookup = (host, opts, cb) => dns.lookup(host, opts, (err, address, family) => {
  if (err) return cb(err);
  const list = Array.isArray(address) ? address : [{ address, family }];
  if (list.some((a) => isBlocked(a.address, a.family))) return cb(Object.assign(new Error('URL points to a private network address'), { code: 'EBLOCKED' }));
  return cb(null, address, family);
});
const safeAgent = new https.Agent({ lookup: safeLookup });

/** Parses and checks a webhook URL; throws 400 with a reason. Returns the URL. */
const checkUrl = (raw) => {
  let url;
  try { url = new URL(raw); } catch { throw httpError(400, 'n8n webhook URL is not a valid URL'); }
  if (url.username || url.password) throw httpError(400, 'n8n webhook URL must not contain a username or password');
  if (allowPrivate()) {
    if (!['https:', 'http:'].includes(url.protocol)) throw httpError(400, 'n8n webhook URL must start with https://');
    return url;
  }
  if (url.protocol !== 'https:') throw httpError(400, 'n8n webhook URL must start with https://');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // IP literals skip DNS, so safeLookup would never see them.
  if (host === 'localhost' || (net.isIP(host) && isBlocked(host))) throw httpError(400, 'n8n webhook URL points to a private network address');
  return url;
};

// ─── Saving the connection (from PUT /ai-agent/config) ─────────────────────

/**
 * Turns the `n8n` part of the config request into column values.
 * undefined → leave as is, null → disconnect, object → connect / update.
 * A blank secret keeps the saved one.
 */
const toColumns = (input, existing) => {
  if (input === undefined) return {};
  if (input === null) return { n8n_webhook_url: null, n8n_secret: null, n8n_actions: null };
  checkUrl(input.webhook_url);
  const secret = input.secret ? secretBox.encrypt(input.secret) : existing?.n8n_secret;
  if (!secret) throw Object.assign(httpError(400, 'Validation failed'), { details: ['"n8n.secret" is required the first time n8n is connected'] });
  return { n8n_webhook_url: input.webhook_url, n8n_secret: secret, n8n_actions: input.actions };
};

// ─── Calling n8n ────────────────────────────────────────────────────────────

/** Same action + params from the same customer → same id, so n8n can drop a repeated booking. */
const requestId = (config, customer, action, params) => crypto.createHash('sha256')
  .update(JSON.stringify([config.business_id, customer?.channel, customer?.sender_id, action, params])).digest('hex').slice(0, 32);

const post = async (config, action, customer, params) => {
  if (!config.n8n_webhook_url || !config.n8n_secret) throw httpError(400, 'n8n is not connected for this business');
  const url = checkUrl(config.n8n_webhook_url);
  const body = { action, request_id: requestId(config, customer, action, params), customer, params };
  let res;
  try {
    res = await axios.post(url.href, body, {
      headers: { 'Content-Type': 'application/json', 'X-SMM-Secret': secretBox.decrypt(config.n8n_secret) },
      timeout: TIMEOUT_MS,
      maxRedirects: 0, // a redirect could point at a private address
      maxContentLength: 100 * 1024,
      httpsAgent: safeAgent,
      httpAgent: allowPrivate() ? new http.Agent() : undefined,
      validateStatus: () => true,
    });
  } catch (err) {
    const why = err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT' ? `no answer in ${TIMEOUT_MS / 1000}s` : err.message;
    throw httpError(502, `Booking system (n8n) did not answer: ${why}`);
  }
  if (res.status === 401 || res.status === 403) throw httpError(502, 'n8n rejected the secret key — check Header Auth (X-SMM-Secret) on the Webhook node');
  if (res.status === 404) throw httpError(502, 'n8n webhook not found — is the workflow Active and is this the Production URL?');
  if (res.status >= 300) throw httpError(502, `n8n returned HTTP ${res.status}`);
  const out = res.data;
  if (!out || typeof out !== 'object' || typeof out.ok !== 'boolean') {
    throw httpError(502, 'n8n reply must be JSON like {"ok": true, "data": ...} — add a "Respond to Webhook" node');
  }
  if (!out.ok) return { ok: false, error: String(out.error || 'The booking system could not do that').slice(0, 500) };
  const data = JSON.stringify(out.data === undefined ? null : out.data);
  return data.length > MAX_RESULT_CHARS ? { ok: true, data_truncated: data.slice(0, MAX_RESULT_CHARS) } : { ok: true, data: out.data === undefined ? null : out.data };
};

/** The customer comes from the chat session, never from the LLM, so it cannot ask about someone else. */
const customerOf = (session) => ({
  channel: session.platform,
  sender_id: String(session.sender_id),
  phone: session.platform === 'whatsapp' ? String(session.sender_id) : null,
});

/** Runs one booking tool call from the LLM. */
const runAction = async (config, action, args, session) => {
  if (session.business_id !== config.business_id) throw httpError(403, 'Tenant mismatch: session does not belong to this business');
  if (!enabledActions(config).includes(action)) throw httpError(400, `${action} is not enabled for this business`);
  return post(config, action, customerOf(session), validateParams(action, args));
};

/** "Test connection" button: sends action "ping" with the saved settings. */
const ping = async (config) => {
  const started = Date.now();
  const result = await post(config, 'ping', null, {});
  return { ...result, latency_ms: Date.now() - started };
};

module.exports = { ACTIONS, toolDefs, enabledActions, validateParams, checkUrl, toColumns, runAction, ping };
