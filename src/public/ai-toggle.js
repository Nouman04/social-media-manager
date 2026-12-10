/*
 * AI mode ON/OFF button for the WhatsApp / Instagram / Messenger chat pages.
 *
 * Drop-in: needs the page's #business select and .topbar, the login saved in
 * sessionStorage "smm_auth", and /socket.io/socket.io.js loaded first.
 *   GET   /api/v1/ai-agent/config?business_id=   → is the AI set up / on?
 *   PATCH /api/v1/ai-agent/status                → { business_id, is_active }
 * Live: ai:status (toggled elsewhere), ai:reply, ai:handoff, ai:error.
 */
(function () {
  var API = window.location.origin;

  var css = document.createElement('style');
  css.textContent = [
    '.ai-toggle{display:inline-flex;align-items:center;gap:8px;margin-left:10px}',
    '.ai-toggle button{border:0;border-radius:999px;padding:5px 12px;font-size:12px;font-weight:700;cursor:pointer;color:#fff;background:#8a8f98}',
    '.ai-toggle button.on{background:#16a34a}',
    '.ai-toggle button.setup{background:#b45309}',
    '.ai-toggle button:disabled{opacity:.6;cursor:wait}',
    '.ai-toggle .ai-info{font-size:11px;max-width:280px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.95}',
    '.ai-toggle .ai-info.err{color:#ffd2d2;font-weight:700}',
  ].join('');
  document.head.appendChild(css);

  var wrap = document.createElement('span');
  wrap.className = 'ai-toggle';
  wrap.style.display = 'none';
  var btn = document.createElement('button');
  btn.type = 'button';
  var info = document.createElement('span');
  info.className = 'ai-info';
  wrap.appendChild(btn);
  wrap.appendChild(info);

  var state = { biz: null, token: null, configured: false, active: false };

  function auth() { try { return JSON.parse(sessionStorage.getItem('smm_auth') || 'null'); } catch (e) { return null; } }
  function bizId() { var s = document.getElementById('business'); return s ? s.value : ''; }
  function say(text, isError) { info.textContent = text || ''; info.title = text || ''; info.className = 'ai-info' + (isError ? ' err' : ''); }

  function req(method, path, body) {
    return fetch(API + path, {
      method: method,
      headers: Object.assign({ Authorization: 'Bearer ' + state.token }, body ? { 'Content-Type': 'application/json' } : {}),
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); });
  }

  function render() {
    btn.disabled = false;
    if (!state.configured) {
      btn.className = 'setup';
      btn.textContent = 'AI: set up first';
      btn.title = 'This business has no AI agent set up yet. Click to open the AI setup page.';
      return;
    }
    btn.className = state.active ? 'on' : '';
    btn.textContent = state.active ? '🤖 AI ON' : 'AI OFF';
    btn.title = state.active
      ? 'AI replies to customer messages automatically. Click to turn it off.'
      : 'Customers get no AI replies. Click to turn the AI on.';
  }

  function refresh() {
    if (!state.biz || !state.token) { wrap.style.display = 'none'; return; }
    wrap.style.display = '';
    btn.disabled = true;
    btn.textContent = 'AI …';
    req('GET', '/api/v1/ai-agent/config?business_id=' + encodeURIComponent(state.biz)).then(function (res) {
      if (!res.ok) { say(res.body.message || 'Could not load AI status', true); btn.disabled = false; return; }
      state.configured = Boolean(res.body.data);
      state.active = Boolean(res.body.data && res.body.data.is_active);
      render();
    }).catch(function (e) { say(e.message, true); btn.disabled = false; });
  }

  btn.addEventListener('click', function () {
    if (!state.configured) { window.open('/ai-agent-demo', '_blank'); return; }
    btn.disabled = true;
    req('PATCH', '/api/v1/ai-agent/status', { business_id: Number(state.biz), is_active: !state.active }).then(function (res) {
      if (!res.ok) { say(res.body.message || 'Could not change AI mode', true); render(); return; }
      state.active = Boolean(res.body.data.is_active);
      say(state.active ? 'AI is ON — new customer messages get AI replies' : 'AI is OFF');
      render();
    }).catch(function (e) { say(e.message, true); render(); });
  });

  // Live AI events for the selected business.
  var socket = window.io ? window.io(API, { transports: ['websocket', 'polling'] }) : null;
  function join() { if (socket && socket.connected && state.biz) socket.emit('join', { business_id: state.biz }); }
  if (socket) {
    socket.on('connect', join);
    socket.on('ai:status', function (d) {
      if (String(d.business_id) !== String(state.biz)) return;
      state.configured = true; state.active = Boolean(d.is_active); render();
    });
    socket.on('ai:reply', function (d) {
      say('AI replied on ' + d.platform + ' to ' + d.contact_id + (d.ticket ? ' — ticket ' + d.ticket.ticket_number + ' created' : ''));
    });
    socket.on('ai:handoff', function (d) {
      say('Handed to a human (' + d.platform + ' ' + d.sender_id + '): ' + d.reason, true);
    });
    socket.on('ai:error', function (d) {
      say('AI could not reply on ' + d.platform + ': ' + d.message, true);
    });
  }

  // The page logs in and fills #business asynchronously; follow both.
  setInterval(function () {
    var bar = document.querySelector('.topbar');
    if (bar && !wrap.parentNode) bar.insertBefore(wrap, bar.querySelector('.grow') || null);
    var a = auth();
    var token = a && a.token ? a.token : null;
    var biz = bizId();
    if (token !== state.token || biz !== state.biz) {
      var bizChanged = biz !== state.biz;
      state.token = token; state.biz = biz;
      if (bizChanged) { say(''); join(); }
      refresh();
    }
  }, 700);
})();
