'use strict';

/**
 * Self-check for the optional n8n booking link: secret encryption, URL safety,
 * argument guards and the HTTP contract, against a fake n8n on localhost.
 * Run: node test/n8n.test.js
 */
process.env.NODE_SECRET_KEY = process.env.NODE_SECRET_KEY || 'test-secret-key';
const assert = require('assert');
const http = require('http');
const secretBox = require('../src/helpers/secretBox');
const n8n = require('../src/services/n8nService');
const ai = require('../src/services/aiAgentService');

const rejects400 = (fn, pattern) => assert.throws(fn, (e) => e.status === 400 && (!pattern || pattern.test(e.message + (e.details || []).join(' '))));

(async () => {
  // ── Secret encryption ─────────────────────────────────────────────────────
  const box = secretBox.encrypt('my-n8n-secret-123456');
  assert.notStrictEqual(box, 'my-n8n-secret-123456');
  assert.strictEqual(secretBox.decrypt(box), 'my-n8n-secret-123456');
  const parts = box.split(':'); parts[3] = Buffer.from('tampered').toString('base64');
  assert.throws(() => secretBox.decrypt(parts.join(':')), 'tampered value does not decrypt');

  // ── URL safety (production rules) ─────────────────────────────────────────
  delete process.env.N8N_ALLOW_PRIVATE_URLS;
  rejects400(() => n8n.checkUrl('http://n8n.example.com/webhook/x'), /https/);
  rejects400(() => n8n.checkUrl('https://127.0.0.1/webhook/x'), /private/);
  rejects400(() => n8n.checkUrl('https://localhost/webhook/x'), /private/);
  rejects400(() => n8n.checkUrl('https://[::1]/webhook/x'), /private/);
  rejects400(() => n8n.checkUrl('https://169.254.169.254/latest'), /private/);
  rejects400(() => n8n.checkUrl('https://user:pw@n8n.example.com/x'), /username/);
  assert.ok(n8n.checkUrl('https://n8n.example.com/webhook/x'));

  // ── Saving: omit / disconnect / first connect needs a secret / blank keeps it ──
  assert.deepStrictEqual(n8n.toColumns(undefined, null), {});
  assert.deepStrictEqual(n8n.toColumns(null, {}), { n8n_webhook_url: null, n8n_secret: null, n8n_actions: null });
  rejects400(() => n8n.toColumns({ webhook_url: 'https://n8n.example.com/w', secret: '', actions: ['check_availability'] }, null), /secret/);
  const kept = n8n.toColumns({ webhook_url: 'https://n8n.example.com/w', secret: '', actions: ['get_my_bookings'] }, { n8n_secret: box });
  assert.strictEqual(kept.n8n_secret, box, 'blank secret keeps the saved one');

  // ── Tools only for what the business switched on ──────────────────────────
  const base = { business_id: 7, business_name: 'Smile', industry: 'Dental', ticket_categories: ['Booking'], required_fields: [] };
  assert.deepStrictEqual(ai.buildTools(base).map((t) => t.function.name), ['create_ticket', 'request_human_handoff']);
  assert.ok(!/booking system/.test(ai.buildSystemPrompt(base)), 'no booking rule when n8n is off');

  // ── Argument guards ───────────────────────────────────────────────────────
  rejects400(() => n8n.validateParams('create_booking', { slot_id: 's1' }), /customer_confirmed/);
  rejects400(() => n8n.validateParams('create_booking', { slot_id: 's1', customer_confirmed: false }), /confirm/);
  rejects400(() => n8n.validateParams('check_availability', { date: 'kal' }), /YYYY-MM-DD/);
  rejects400(() => n8n.validateParams('check_availability', { date: '2020-01-01' }), /past/);
  assert.deepStrictEqual(n8n.validateParams('cancel_booking', { booking_id: 'b9', customer_confirmed: true, phone: '999' }), { booking_id: 'b9' },
    'confirm flag and unknown args (like another phone) are dropped');

  // ── Fake n8n ──────────────────────────────────────────────────────────────
  const seen = [];
  let mode = 'ok';
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.headers['x-smm-secret'] !== 'my-n8n-secret-123456') { res.writeHead(403); return res.end(); }
      const body = JSON.parse(raw);
      seen.push(body);
      res.setHeader('Content-Type', 'application/json');
      if (mode === 'html') return res.end('<html>workflow started</html>');
      if (mode === 'refuse') return res.end(JSON.stringify({ ok: false, error: 'Doctor is on leave' }));
      if (body.action === 'ping') return res.end(JSON.stringify({ ok: true, data: 'pong' }));
      return res.end(JSON.stringify({ ok: true, data: { slots: [{ id: 's-17', start: '17:00' }] } }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.N8N_ALLOW_PRIVATE_URLS = 'true';
  const url = `http://127.0.0.1:${server.address().port}/webhook/smm`;

  const config = { ...base, n8n_webhook_url: url, n8n_secret: box, n8n_actions: ['check_availability', 'create_booking'] };
  const session = { business_id: 7, platform: 'whatsapp', sender_id: '923001112233' };

  assert.deepStrictEqual(ai.buildTools(config).map((t) => t.function.name).slice(2), ['check_availability', 'create_booking']);
  assert.ok(/booking system/.test(ai.buildSystemPrompt(config)) && /Today's date is \d{4}-\d{2}-\d{2}/.test(ai.buildSystemPrompt(config)));

  const pong = await n8n.ping(config);
  assert.strictEqual(pong.ok, true);
  assert.ok(pong.latency_ms >= 0);

  const today = new Date().toISOString().slice(0, 10);
  const r = await n8n.runAction(config, 'check_availability', { date: today, phone: '111' }, session);
  assert.deepStrictEqual(r, { ok: true, data: { slots: [{ id: 's-17', start: '17:00' }] } });
  const sent = seen[seen.length - 1];
  assert.deepStrictEqual(sent.customer, { channel: 'whatsapp', sender_id: '923001112233', phone: '923001112233' }, 'customer comes from the session');
  assert.deepStrictEqual(sent.params, { date: today }, 'LLM cannot pass another phone');
  await n8n.runAction(config, 'check_availability', { date: today }, session);
  assert.strictEqual(seen[seen.length - 1].request_id, sent.request_id, 'same request → same id (n8n can drop repeats)');

  // Not enabled, wrong tenant.
  await assert.rejects(n8n.runAction(config, 'cancel_booking', { booking_id: 'b', customer_confirmed: true }, session), (e) => e.status === 400);
  await assert.rejects(n8n.runAction(config, 'check_availability', { date: today }, { ...session, business_id: 8 }), (e) => e.status === 403);

  // n8n says no → passed to the AI as data, not an exception.
  mode = 'refuse';
  assert.deepStrictEqual(await n8n.runAction(config, 'check_availability', { date: today }, session), { ok: false, error: 'Doctor is on leave' });
  // Missing "Respond to Webhook" → clear 502.
  mode = 'html';
  await assert.rejects(n8n.ping(config), (e) => e.status === 502 && /Respond to Webhook/.test(e.message));
  // Wrong secret → 502 that names Header Auth.
  mode = 'ok';
  await assert.rejects(n8n.ping({ ...config, n8n_secret: secretBox.encrypt('wrong-secret-0000000') }), (e) => e.status === 502 && /Header Auth/.test(e.message));
  // Nothing listening → 502, not a hang.
  await assert.rejects(n8n.ping({ ...config, n8n_webhook_url: 'http://127.0.0.1:1/webhook' }), (e) => e.status === 502);

  server.close();
  console.log('n8n: all checks passed');
  process.exit(0);
})().catch((err) => { console.error(err); process.exit(1); });
