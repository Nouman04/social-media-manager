'use strict';

/**
 * API test for the "Profile Settings, In-App Notifications & Login Permissions" changes:
 * login payload, /users/me, avatar, email change, password, 2FA, sessions,
 * permissions, workspace, notifications, preferences and RBAC.
 *
 * Starts the app itself on port 5099 and uses the demo users (alice = owner,
 * bilal = Agent, carlos = not a member, super admin). Everything it changes
 * (password, 2FA, email, avatar) is put back at the end.
 *
 * Needs: MySQL running, migrations + demo seeders
 *   (demo-verified-users, demo-inbox-seeder, demo-agent-role).
 * Run: npm run test:settings     (or: node test/settings-notifications.api.test.js)
 */
process.env.NODE_PORT = process.env.TEST_PORT || '5099';
const db = require('../models');
db.sequelize.options.logging = false;
require('../index');

const BASE = `http://127.0.0.1:${process.env.NODE_PORT}`;
const PASS = 'Password123!';
let passed = 0;
let failed = 0;
let section = '';
const results = {};

const title = (name) => { section = name; results[name] = { pass: 0, fail: 0 }; console.log(`\n── ${name} ──`); };
const ok = (cond, msg, extra) => {
  if (cond) { passed++; results[section].pass++; console.log(`  PASS  ${msg}`); }
  else { failed++; results[section].fail++; console.log(`  FAIL  ${msg}${extra === undefined ? '' : ' :: ' + JSON.stringify(extra).slice(0, 300)}`); }
};
const call = async (method, path, token, body, form) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body && !form && { 'Content-Type': 'application/json' }) },
    body: form || (body && JSON.stringify(body)),
  });
  return { s: r.status, j: await r.json().catch(() => null) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const claims = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

/** Full login; reads the 2FA code from the DB instead of the email. */
const login = async (email, password = PASS) => {
  const first = await call('POST', '/auth/login', null, { email, password });
  if (first.j?.requires2FA === false) return first.j;
  const code = (await db.User.findOne({ where: { email } })).authentication_code;
  return (await call('POST', '/auth/verify-2fa', null, { email, code })).j;
};

(async () => {
  for (let i = 0; i < 60; i++) { try { await fetch(BASE); break; } catch { await sleep(500); } }

  const alice = await db.User.findOne({ where: { email: 'alice@example.com' } });
  const bilalUser = await db.User.findOne({ where: { email: 'bilal@example.com' } });
  const business = await db.Business.findOne({ where: { created_by: alice?.id }, order: [['id', 'ASC']] });
  if (!alice || !bilalUser || !business) throw new Error('Run the demo seeders first (demo-verified-users, demo-agent-role) and create a business for alice');
  const BU = business.uuid;
  const BID = business.id;
  const original = { aliceProfile: { name: alice.name, phone: alice.phone, timezone: alice.timezone, locale: alice.locale } };

  try {
    // ═══ 1. Login payload ═══
    title('1. Login: roles + permissions');
    const A = await login('alice@example.com');
    ok(A?.token && A.user?.is_super_admin === false, 'verify-2fa returns token + user.is_super_admin');
    ok(A?.businesses?.some((b) => b.uuid === BU && b.is_owner === true), 'businesses include uuid and is_owner');
    ok(A?.active_business_id === BID && A.active_business_uuid === BU, 'active_business_id / uuid');
    ok(JSON.stringify(A?.permissions) === '["*"]', 'owner gets permissions ["*"]', A?.permissions);
    const B = await login('bilal@example.com');
    ok(B?.roles?.some((r) => r.name === 'Agent'), 'agent gets roles [Agent]', B?.roles);
    ok(Array.isArray(B?.permissions) && B.permissions.includes('inbox.view') && B.permissions.every((p) => typeof p === 'string'), 'agent gets flat permission keys', B?.permissions);
    ok(B?.permissions?.length === new Set(B.permissions).size, 'no duplicate permissions');
    const S = await login('super_admin@gmail.com', 'test@123');
    ok(S?.user?.is_super_admin === true && JSON.stringify(S.permissions) === '["*"]', 'super admin flagged, ["*"]');
    const C = await login('carlos@example.com');
    ok(claims(A.token).sid && !claims(A.token).permissions, 'JWT has sid, not the permission list');

    // ═══ 2. Profile ═══
    title('2. Profile (/users/me)');
    let r = await call('GET', '/users/me', A.token);
    const p = r.j?.profile || {};
    ok(r.s === 200, 'GET /users/me → 200');
    ok(['avatar_url', 'two_factor_enabled', 'email_verified', 'timezone', 'locale', 'created_at'].every((k) => k in p), 'profile has all settings fields', Object.keys(p));
    ok(JSON.stringify(r.j?.permissions) === '["*"]' && Array.isArray(r.j?.roles), 'GET /users/me also returns roles + permissions');
    r = await call('PATCH', '/users/me', A.token, { phone: '0300-123' }); ok(r.s === 400 && r.j?.errors?.phone, 'bad phone → 400 errors.phone');
    r = await call('PATCH', '/users/me', A.token, { timezone: 'Mars/Base', locale: 'fr' }); ok(r.s === 400 && r.j?.errors?.timezone && r.j?.errors?.locale, 'bad timezone + locale → field errors');
    r = await call('PATCH', '/users/me', A.token, { phone: '+923001234567', timezone: 'Asia/Karachi', locale: 'ur' });
    ok(r.s === 200 && r.j?.profile?.phone === '+923001234567' && r.j.profile.locale === 'ur', 'valid PATCH returns full updated profile');

    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    let fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'a.png');
    r = await call('POST', '/users/me/avatar', A.token, null, fd);
    const avatar = r.j?.data?.avatar_url;
    ok(r.s === 200 && /^\/public\/uploads\/avatars\//.test(avatar || ''), 'avatar upload → avatar_url');
    ok(avatar && (await fetch(BASE + avatar)).status === 200, 'uploaded avatar is served');
    fd = new FormData(); fd.append('file', new Blob(['x'], { type: 'application/pdf' }), 'a.pdf');
    r = await call('POST', '/users/me/avatar', A.token, null, fd); ok(r.s === 400 && r.j?.errors?.file, 'non-image avatar → 400 errors.file');
    r = await call('DELETE', '/users/me/avatar', A.token); ok(r.s === 200 && r.j?.data?.avatar_url === null, 'avatar delete');

    title('3. Email change (verified)');
    r = await call('POST', '/users/me/email', B.token, { new_email: 'bilal.tmp@example.com', password: 'wrong' }); ok(r.s === 401 && r.j?.errors?.password, 'wrong password → 401');
    r = await call('POST', '/users/me/email', B.token, { new_email: 'alice@example.com', password: PASS }); ok(r.s === 409, 'email of another account → 409');
    r = await call('POST', '/users/me/email', B.token, { new_email: 'bilal.tmp@example.com', password: PASS }); ok(r.s === 200, 'code sent to the new email');
    r = await call('POST', '/users/me/email/verify', B.token, { code: '000000' }); ok(r.s === 400 && r.j?.errors?.code, 'wrong code → 400');
    let code = (await db.User.findByPk(bilalUser.id)).email_change_code;
    r = await call('POST', '/users/me/email/verify', B.token, { code }); ok(r.s === 200 && r.j?.profile?.email === 'bilal.tmp@example.com', 'right code → email changed');
    await call('POST', '/users/me/email', B.token, { new_email: 'bilal@example.com', password: PASS });
    code = (await db.User.findByPk(bilalUser.id)).email_change_code;
    r = await call('POST', '/users/me/email/verify', B.token, { code }); ok(r.j?.profile?.email === 'bilal@example.com', 'email changed back');

    // ═══ 4. Sessions ═══
    title('4. Sessions');
    r = await call('GET', '/users/me/sessions', A.token); ok(r.s === 200 && r.j?.data?.some((s) => s.current && s.browser !== undefined), 'list marks the current session');
    const A2 = await login('alice@example.com');
    r = await call('DELETE', '/users/me/sessions', A2.token); ok(r.s === 400, 'without ?others=true → 400');
    r = await call('DELETE', '/users/me/sessions?others=true', A2.token); ok(r.s === 200 && r.j?.data?.revoked >= 1, 'sign out other devices');
    r = await call('GET', '/users/me', A.token); ok(r.s === 401, 'revoked token → 401 at once');
    r = await call('GET', '/users/me', A2.token); ok(r.s === 200, 'current session keeps working');
    const A3 = await login('alice@example.com');
    r = await call('DELETE', `/users/me/sessions/${claims(A3.token).sid}`, A2.token); ok(r.s === 200, 'revoke one session by id');
    r = await call('GET', '/users/me', A3.token); ok(r.s === 401, 'that session is signed out');
    r = await call('DELETE', `/users/me/sessions/${claims(A2.token).sid}`, B.token); ok(r.s === 404, "another user's session → 404");

    // ═══ 5. Password + 2FA ═══
    title('5. Password + 2FA');
    r = await call('POST', '/users/me/password', A2.token, { current_password: 'nope', new_password: 'Newpass123' }); ok(r.s === 401 && r.j?.errors?.current_password, 'wrong current password → 401');
    r = await call('POST', '/users/me/password', A2.token, { current_password: PASS, new_password: 'short' }); ok(r.s === 400 && r.j?.errors?.new_password, 'weak password → 400');
    r = await call('POST', '/users/me/password', A2.token, { current_password: PASS, new_password: PASS }); ok(r.s === 400, 'same password → 400');
    const A4 = await login('alice@example.com');
    r = await call('POST', '/users/me/password', A2.token, { current_password: PASS, new_password: 'Temp1234pass' }); ok(r.s === 200 && r.j?.data?.other_sessions_revoked >= 1, 'password changed, other sessions revoked');
    r = await call('GET', '/users/me', A4.token); ok(r.s === 401, 'other device out after password change');
    r = await call('POST', '/users/me/password', A2.token, { current_password: 'Temp1234pass', new_password: PASS }); ok(r.s === 200, 'password changed back');
    ok(await db.ActivityLog.count({ where: { log_name: 'security', causer_id: alice.id } }) >= 4, 'security changes in the audit log');
    r = await call('PATCH', '/users/me/2fa', A2.token, { enabled: false, password: 'x' }); ok(r.s === 401, '2FA toggle with wrong password → 401');
    r = await call('PATCH', '/users/me/2fa', A2.token, { enabled: false, password: PASS }); ok(r.s === 200 && r.j?.profile?.two_factor_enabled === false, '2FA off');
    r = await call('POST', '/auth/login', null, { email: 'alice@example.com', password: PASS }); ok(r.j?.requires2FA === false && r.j?.token && r.j?.permissions, 'login with 2FA off → token directly');
    const AT = r.j?.token || A2.token;
    r = await call('PATCH', '/users/me/2fa', AT, { enabled: true, password: PASS }); ok(r.j?.profile?.two_factor_enabled === true, '2FA on again');
    r = await call('POST', '/auth/login', null, { email: 'alice@example.com', password: PASS }); ok(r.j?.requires2FA === true && !r.j?.token, 'login with 2FA on → asks for the code');

    // ═══ 6. Permissions endpoint ═══
    title('6. GET /users/me/permissions');
    r = await call('GET', `/users/me/permissions?business_uuid=${BU}`, B.token); ok(r.s === 200 && r.j?.data?.business_uuid === BU && r.j.data.permissions.includes('inbox.view'), 'agent permissions for the business');
    r = await call('GET', `/users/me/permissions?business_uuid=${BU}`, C.token); ok(r.s === 403, 'not a member → 403');
    r = await call('GET', '/users/me/permissions?business_uuid=abc', B.token); ok(r.s === 400, 'bad uuid → 400');

    // ═══ 7. Workspace ═══
    title('7. Workspace (business profile + logo)');
    r = await call('GET', `/business/${BID}/profile`, AT); ok(r.s === 200 && r.j?.data?.uuid === BU, 'GET by id → 200 (was 500)');
    r = await call('GET', `/business/${BU}/profile`, B.token); ok(r.s === 200, 'GET by uuid as member → 200');
    r = await call('GET', `/business/${BU}/profile`, C.token); ok(r.s === 403, 'non-member → 403');
    r = await call('PATCH', `/business/${BU}/profile`, B.token, { timezone: 'Asia/Karachi' }); ok(r.s === 403 && r.j?.required?.includes('settings.edit'), 'agent PATCH → 403 (settings.edit)');
    r = await call('PATCH', `/business/${BU}/profile`, AT, { timezone: 'Nowhere', business_hours: [{ day: 9, open: '25:00' }] });
    ok(r.s === 400 && r.j?.errors?.timezone && r.j.errors['business_hours.0.day'], 'bad fields → field errors');
    const before = (await call('GET', `/business/${BU}/profile`, AT)).j?.data;
    const hours = [{ day: 1, open: '09:00', close: '18:00', closed: false }, { day: 0, open: null, close: null, closed: true }];
    r = await call('PATCH', `/business/${BU}/profile`, AT, { timezone: 'Asia/Karachi', currency: 'PKR', country_code: 'pk', business_hours: hours });
    ok(r.s === 200 && r.j?.data?.timezone === 'Asia/Karachi' && r.j.data.currency === 'pkr' && r.j.data.country_code === 'PK' && r.j.data.business_hours.length === 2, 'owner PATCH → full object');
    fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
    r = await call('POST', `/business/${BU}/logo`, AT, null, fd); ok(r.s === 200 && /logos/.test(r.j?.data?.logo_url || ''), 'logo upload');
    fd = new FormData(); fd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png');
    r = await call('POST', `/business/${BU}/logo`, B.token, null, fd); ok(r.s === 403, 'agent logo upload → 403');
    await call('PATCH', `/business/${BU}/profile`, AT, { timezone: before?.timezone ?? null, currency: before?.currency ?? null, country_code: before?.country_code ?? null, business_hours: before?.business_hours?.length ? before.business_hours : null, logo_url: before?.logo_url ?? null });

    // ═══ 8. Notifications ═══
    title('8. Notifications');
    await db.Notification.destroy({ where: { user_id: bilalUser.id } });
    const conv = await db.Conversation.findOne({ where: { business_id: BID }, order: [['id', 'ASC']] });
    if (!conv) throw new Error('Run the demo-inbox-seeder (needs a conversation)');
    const assignedBefore = conv.assigned_to;
    await call('PATCH', `/api/v1/inbox/conversations/${conv.id}`, AT, { business_uuid: BU, assigned_to: null });
    r = await call('PATCH', `/api/v1/inbox/conversations/${conv.id}`, AT, { business_uuid: BU, assigned_to: bilalUser.id }); ok(r.s === 200, 'assign conversation to bilal');
    await call('POST', `/api/v1/inbox/conversations/${conv.id}/notes`, AT, { business_uuid: BU, text: 'Please call back', mentions: [bilalUser.id] });
    const Msg = { 1: db.WhatsappMessage, 2: db.InstagramMessage, 4: db.MessengerMessage }[conv.social_platform_id];
    const payload = (t) => ({ text: { body: t }, message: { text: t } });
    await Msg.create({ conversation_id: conv.id, direction: 'inbound', message_type: 'text', payload: payload('First?'), status: 'delivered' });
    await Msg.create({ conversation_id: conv.id, direction: 'inbound', message_type: 'text', payload: payload('Hello again'), status: 'delivered' });
    await sleep(1500);
    const rows = await db.Notification.findAll({ where: { user_id: bilalUser.id }, order: [['id', 'ASC']] });
    ok(rows.some((n) => n.type === 'conversation.assigned'), 'conversation.assigned saved');
    ok(rows.some((n) => n.type === 'mention'), 'mention saved');
    const inbound = rows.filter((n) => n.type === 'message.inbound');
    ok(inbound.length === 1 && inbound[0].body === 'Hello again', '2 inbound messages → 1 grouped notification', inbound.map((n) => n.body));

    r = await call('GET', `/api/v1/notifications?business_uuid=${BU}&limit=2`, B.token);
    ok(r.s === 200 && r.j?.items?.length === 2 && r.j.next_cursor && r.j.unread_count === 3, 'list: newest first, cursor, unread_count', r.j);
    r = await call('GET', `/api/v1/notifications?business_uuid=${BU}&limit=2&cursor=${r.j?.next_cursor}`, B.token); ok(r.j?.items?.length === 1 && r.j.next_cursor === null, 'next page via cursor');
    r = await call('GET', `/api/v1/notifications?business_uuid=${BU}&unread=true`, B.token); ok(r.j?.items?.length === 3, 'unread=true filter');
    r = await call('GET', `/api/v1/notifications/unread-count?business_uuid=${BU}`, B.token); ok(r.j?.count === 3, 'unread-count');
    const nid = rows[0].id;
    r = await call('PATCH', `/api/v1/notifications/${nid}/read`, B.token); ok(r.s === 200 && r.j?.data?.read_at, 'mark read');
    r = await call('PATCH', `/api/v1/notifications/${nid}/unread`, B.token); ok(r.s === 200 && r.j?.data?.read_at === null, 'mark unread');
    r = await call('PATCH', `/api/v1/notifications/${nid}/read`, AT); ok(r.s === 404, "another user's notification → 404");
    r = await call('POST', '/api/v1/notifications/read-all', B.token, { business_uuid: BU }); ok(r.j?.data?.updated === 3, 'read-all');
    r = await call('DELETE', `/api/v1/notifications/${nid}`, B.token); ok(r.s === 200, 'delete');
    r = await call('GET', '/api/v1/notifications?business_uuid=abc', B.token); ok(r.s === 400, 'bad business_uuid → 400');

    title('9. Notification preferences');
    r = await call('GET', '/users/me/notification-preferences', B.token);
    ok(r.s === 200 && r.j?.data?.length === 13 && r.j.data.find((x) => x.type === 'mention')?.email === true, 'every type with defaults');
    r = await call('PUT', '/users/me/notification-preferences', B.token, [{ type: 'message.inbound', in_app: false, email: false }]);
    ok(r.j?.data?.find((x) => x.type === 'message.inbound')?.in_app === false, 'preference saved');
    r = await call('PUT', '/users/me/notification-preferences', B.token, [{ type: 'nope', in_app: true, email: true }]); ok(r.s === 400, 'unknown type → 400');
    await Msg.create({ conversation_id: conv.id, direction: 'inbound', message_type: 'text', payload: payload('muted?'), status: 'delivered' });
    await sleep(800);
    ok(!(await db.Notification.findOne({ where: { user_id: bilalUser.id, type: 'message.inbound', read_at: null } })), 'in-app off → no notification');
    await call('PUT', '/users/me/notification-preferences', B.token, [{ type: 'message.inbound', in_app: true, email: false }]);
    await call('PATCH', `/api/v1/inbox/conversations/${conv.id}`, AT, { business_uuid: BU, assigned_to: assignedBefore });

    // ═══ 10. RBAC ═══
    title('10. Server-side permissions (RBAC)');
    const q = `business_uuid=${BU}`;
    r = await call('GET', `/api/v1/inbox/conversations?${q}`, B.token); ok(r.s === 200, 'agent: inbox list (inbox.view) → 200');
    r = await call('GET', `/api/v1/tickets?${q}`, B.token); ok(r.s === 200, 'agent: tickets (tickets.view) → 200');
    r = await call('GET', `/api/v1/deals?${q}`, B.token); ok(r.s === 200, 'agent: deals board (deals.view) → 200');
    r = await call('GET', `/api/v1/contacts?business_id=${BID}`, B.token); ok(r.s === 200, 'agent: contacts (contacts.view) → 200');
    r = await call('POST', '/api/v1/deals', B.token, { business_uuid: BU, title: 'x', conversation_id: conv.id }); ok(r.s === 403 && r.j?.required?.includes('deals.create'), 'agent: create deal → 403');
    r = await call('GET', `/api/v1/dashboard/summary?business_id=${BID}`, B.token); ok(r.s === 403, 'agent: dashboard → 403');
    r = await call('POST', '/api/v1/tags', B.token, { business_uuid: BU, name: 'x' }); ok(r.s === 403, 'agent: create tag → 403');
    r = await call('GET', `/subscriptions/business/${BU}`, B.token); ok(r.s === 403, 'agent: billing → 403');
    r = await call('GET', `/api/v1/inbox/conversations?${q}`, C.token); ok(r.s === 403, 'non-member → 403');
    r = await call('GET', `/api/v1/dashboard/summary?business_id=${BID}`, AT); ok(r.s === 200, 'owner: dashboard → 200');
    r = await call('GET', `/subscriptions/business/${BU}`, AT); ok(r.s === 200, 'owner: billing → 200');
    r = await call('POST', '/plans', AT, { name: 'X', price: 1 }); ok(r.s === 403, 'owner: create plan → 403 (Super Admin only)');
    r = await call('POST', '/plans', null, { name: 'X', price: 1 }); ok(r.s === 401, 'no token: create plan → 401');
    r = await call('GET', '/subscriptions', AT); ok(r.s === 403, 'owner: list all subscriptions → 403');
    r = await call('GET', '/subscriptions', S.token); ok(r.s === 200, 'super admin: list subscriptions → 200');

    title('11. Live permission change');
    const dash = await db.Permission.findOne({ where: { name: 'dashboard.view' } });
    r = await call('POST', `/rbac/users/${bilalUser.id}/permissions`, AT, { permission_ids: [dash.id] }); ok(r.s < 300, 'give agent dashboard.view');
    await sleep(300);
    r = await call('GET', `/api/v1/dashboard/summary?business_id=${BID}`, B.token); ok(r.s === 200, 'works at once (no logout)');
    await call('DELETE', `/rbac/users/${bilalUser.id}/permissions`, AT, { permission_ids: [dash.id] });
    await sleep(300);
    r = await call('GET', `/api/v1/dashboard/summary?business_id=${BID}`, B.token); ok(r.s === 403, 'revoked → 403 at once');
  } catch (err) {
    failed++;
    console.error('\nTest crashed:', err);
  } finally {
    // Put back what the test changed.
    await db.User.update({ ...original.aliceProfile, avatar: null, two_factor_enabled: true }, { where: { id: alice.id } });
    await db.User.update({ email: 'bilal@example.com', pending_email: null, email_change_code: null, two_factor_enabled: true }, { where: { id: bilalUser.id } });
  }

  console.log('\n══════════ Summary ══════════');
  Object.entries(results).forEach(([name, r]) => console.log(`${r.fail ? '✗' : '✓'} ${name.padEnd(40)} ${r.pass} passed${r.fail ? `, ${r.fail} failed` : ''}`));
  console.log(`\nTotal: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
