/* LeadBlast Caller Hub — SPA logic.
   Auth + own-lead reads/writes go straight to Supabase with the publishable key
   (RLS enforces scoping). Privileged admin actions go to Netlify Functions. */
'use strict';

const { url, anonKey } = window.SUPABASE_CONFIG;
const sb = supabase.createClient(url, anonKey);
const COMMISSION = window.COMMISSION_PER_SALE || 90;

const STATUS_LABEL = {
  new: 'New', called: 'Called', interested: 'Interested',
  not_interested: 'Not interested', sold: 'Sold', no_answer: 'No answer',
};
// A real "call made" = a contact attempt that reached someone or concluded. 'new' and
// 'no_answer' are excluded so no-answers never inflate calls or dilute conversion rate.
const CALL_STATUSES = ['called', 'interested', 'not_interested', 'sold'];
const isCallMade = (s) => CALL_STATUSES.includes(s);
const NO_ANSWER_CAP = 3; // after this many no-answers, flag a dead number and stop resurfacing

// ── state ──
let myProfile = null;       // current user's caller row
let callerLeads = [];       // caller view: own leads
let callerFilter = 'new'; // default to the "To call" working list
let adminLeads = [];        // admin view: all leads
let adminCallers = [];      // admin view: all caller rows

// ── tiny helpers ──
const $ = (id) => document.getElementById(id);
const nowIso = () => new Date().toISOString();
const fmtMoney = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('en-NZ');
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const statusLabel = (s) => STATUS_LABEL[s] || s;

function timeAgo(iso) {
  if (!iso) return '';
  const s = Math.floor((Date.now() - new Date(iso)) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60); if (m < 60) return `${m} min${m > 1 ? 's' : ''} ago`;
  const h = Math.floor(m / 60); if (h < 24) return `${h} hour${h > 1 ? 's' : ''} ago`;
  const d = Math.floor(h / 24); if (d < 7) return `${d} day${d > 1 ? 's' : ''} ago`;
  return new Date(iso).toLocaleDateString('en-NZ');
}

function toast(msg, isErr) {
  const t = document.createElement('div');
  t.className = 'notice ' + (isErr ? 'err' : 'ok');
  t.style.cssText = 'position:fixed;bottom:20px;left:50%;transform:translateX(-50%);z-index:99;box-shadow:var(--shadow);max-width:92%';
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), isErr ? 4200 : 2400);
}

// Privileged admin actions (create caller, auto-assign, deactivate) used to run as
// Netlify Functions. Since the app moved to GitHub Pages (static only, no functions),
// these now run from the local admin CLI on Will's laptop: `node caller-admin.js ...`.
// API_BASE can point back at a functions host if one is ever set up again.
const API_BASE = window.FUNCTIONS_BASE || '';
async function api(path, body) {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) throw new Error('Not signed in');
  if (!API_BASE) {
    throw new Error('Admin actions (create caller / auto-assign / deactivate) now run from the ' +
      'caller-admin CLI on Will\'s laptop — this hosted app is read/write for callers only.');
  }
  const res = await fetch(API_BASE + '/.netlify/functions/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session.access_token },
    body: JSON.stringify(body || {}),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || ('Request failed (' + res.status + ')'));
  return out;
}

// ── modal system ──
function openModal(title, bodyHtml) {
  const host = $('modal-host');
  host.innerHTML =
    `<div class="modal-backdrop"><div class="modal">
       <div class="modal-head"><h2>${esc(title)}</h2><span class="spacer"></span>
         <button class="btn-sm" data-close>✕</button></div>
       <div class="modal-body">${bodyHtml}</div>
     </div></div>`;
  const backdrop = host.querySelector('.modal-backdrop');
  const close = () => { host.innerHTML = ''; };
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  host.querySelector('[data-close]').addEventListener('click', close);
  return { host, close };
}

// Promise-based email capture for "mark interested".
function promptEmail(current) {
  return new Promise((resolve) => {
    const { host, close } = openModal('Mark interested — capture email', `
      <p class="muted">Enter the best business email. This hands the lead to the AI follow-up rep.</p>
      <div id="em-err" class="notice err hidden"></div>
      <div class="field"><label>Business email</label>
        <input id="em-input" type="email" value="${esc(current || '')}" placeholder="owner@business.co.nz"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn-ghost" data-cancel>Cancel</button>
        <button class="btn-primary" data-ok>Save &amp; hand off</button>
      </div>`);
    const input = host.querySelector('#em-input');
    input.focus();
    const ok = () => {
      const v = input.value.trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) {
        const e = host.querySelector('#em-err'); e.textContent = 'Please enter a valid email.'; e.classList.remove('hidden');
        return;
      }
      close(); resolve(v);
    };
    host.querySelector('[data-cancel]').addEventListener('click', () => { close(); resolve(null); });
    host.querySelector('[data-ok]').addEventListener('click', ok);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
  });
}

// ── view switching ──
function showLogin(message) {
  $('topbar').classList.add('hidden');
  $('view-caller').classList.add('hidden');
  $('view-admin').classList.add('hidden');
  $('view-login').classList.remove('hidden');
  const err = $('login-error');
  if (message) { err.textContent = message; err.classList.remove('hidden'); }
  else err.classList.add('hidden');
  $('login-btn').disabled = false;
}

function showApp() {
  $('view-login').classList.add('hidden');
  $('topbar').classList.remove('hidden');
  $('who').textContent = myProfile.name + ' · ' + myProfile.email;
  $('role-badge').textContent = myProfile.role;
  if (myProfile.role === 'admin') {
    $('view-caller').classList.add('hidden');
    $('view-admin').classList.remove('hidden');
    loadAdmin();
    loadAnnouncementEditor();
  } else {
    $('view-admin').classList.add('hidden');
    $('view-caller').classList.remove('hidden');
    refreshCaller();
    loadAnnouncementBanner();
  }
}

// ── auth / routing ──
async function loadProfile(uid) {
  const { data, error } = await sb.from('callers').select('id, name, email, role, active').eq('id', uid).single();
  if (error) return null;
  return data;
}

async function route(session) {
  if (!session) return showLogin();
  const profile = await loadProfile(session.user.id);
  if (!profile) { await sb.auth.signOut(); return showLogin('No caller profile for this account.'); }
  if (profile.active === false) { await sb.auth.signOut(); return showLogin('Your account is deactivated. Contact Will.'); }
  myProfile = profile;
  showApp();
}

// While verifying the current password (a re-sign-in of the same user) we
// suppress routing so the dashboard doesn't reload underneath the modal.
let suppressAuthRoute = false;

sb.auth.onAuthStateChange((event, session) => {
  if (suppressAuthRoute) return;
  if (event === 'SIGNED_OUT') return showLogin();
  if (event === 'INITIAL_SESSION' || event === 'SIGNED_IN') route(session);
});

// ============================================================
//  CALLER DASHBOARD
// ============================================================
async function refreshCaller() {
  const { data, error } = await sb.from('leads').select('*').order('created_at', { ascending: true });
  if (error) { toast(error.message, true); return; }
  callerLeads = data || [];
  renderCallerStats();
  renderCallerLeads();
}

function renderCallerStats() {
  const calls = callerLeads.filter((l) => isCallMade(l.status)).length; // excludes no_answer
  const interested = callerLeads.filter((l) => l.status === 'interested').length;
  const sold = callerLeads.filter((l) => l.status === 'sold').length;
  const noAnswer = callerLeads.filter((l) => l.status === 'no_answer').length;
  $('caller-stats').innerHTML = statBlocks([
    ['Calls made', calls],
    ['Interested', interested],
    ['Closed (sold)', sold, 'good'],
    ['Commission', fmtMoney(sold * COMMISSION), 'accent'],
    ['No answer', noAnswer],
  ]);
}

function statBlocks(items) {
  return items.map(([label, n, cls]) =>
    `<div class="stat ${cls || ''}"><div class="n">${n}</div><div class="l">${esc(label)}</div></div>`).join('');
}

// ── No-answer lifecycle (client-side resurfacing) ──
function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
// null (not a no-answer) | 'parked' (hidden until tomorrow) | 'resurfaced' (callable again) | 'dead' (≥ cap)
function noAnswerState(l) {
  if (l.status !== 'no_answer') return null;
  if ((l.no_answer_count || 0) >= NO_ANSWER_CAP) return 'dead';
  return l.no_answer_at && new Date(l.no_answer_at) < startOfToday() ? 'resurfaced' : 'parked';
}
// Callable today = a fresh lead, or a no-answer that has resurfaced (next day, under the cap).
function isCallable(l) { return l.status === 'new' || noAnswerState(l) === 'resurfaced'; }

function renderCallerLeads() {
  let list;
  if (callerFilter === 'new') list = callerLeads.filter(isCallable);                        // "To call"
  else if (callerFilter === 'no_answer') list = callerLeads.filter((l) => l.status === 'no_answer');
  else if (callerFilter === 'all') list = callerLeads.filter((l) => noAnswerState(l) !== 'parked'); // hide today's parked
  else list = callerLeads.filter((l) => l.status === callerFilter);
  $('caller-empty').classList.toggle('hidden', callerLeads.length > 0);
  $('caller-leads').innerHTML = list.map(leadCard).join('')
    || '<p class="muted" style="text-align:center;padding:30px">Nothing in this view right now.</p>';
}

function leadCard(l) {
  const na = noAnswerState(l);
  const cls = l.status === 'sold' ? 'done-sold'
    : (l.status === 'not_interested' || na === 'dead') ? 'done-not_interested' : '';
  const tries = l.no_answer_count || 0;
  let naNote = '';
  if (l.status === 'no_answer') {
    const suffix = na === 'dead' ? 'flagged as a dead number, won’t resurface'
      : na === 'parked' ? 'back tomorrow' : 'back for another go';
    naNote = `<div class="meta na-note">↩ no answer ${tries}× · ${suffix}</div>`;
  } else if (tries > 0) {
    naNote = `<div class="meta na-note">↩ previously no answer ${tries}×</div>`;
  }
  return `<div class="lead ${cls}" data-id="${l.id}">
    <div class="lead-top">
      <div>
        <h3>${esc(l.business_name)}</h3>
        <div class="meta"><span class="phone">${esc(l.phone || '—')}</span>${l.region ? ' · ' + esc(l.region) : ''}${l.industry ? ' · ' + esc(l.industry) : ''}</div>
        ${l.address ? `<div class="meta">${esc(l.address)}</div>` : ''}
        ${l.email ? `<div class="meta">✉️ ${esc(l.email)}${l.email_bounced ? ` <span class="bounce-flag" title="${esc(l.bounce_reason || 'hard bounce')}">⚠ bounced – not delivered</span>` : ''}</div>` : ''}
        ${naNote}
      </div>
      <span class="spacer"></span>
      <span class="status-pill ${l.status}">${statusLabel(l.status)}</span>
    </div>
    <div class="actions">
      <button class="btn-sm" data-act="called">Called</button>
      <button class="btn-sm" data-act="no_answer">No answer</button>
      <button class="btn-sm" data-act="interested">Interested</button>
      <button class="btn-sm" data-act="not_interested">Not interested</button>
      <button class="btn-sm btn-good" data-act="sold">Sold ✓</button>
    </div>
    <div class="notes-row">
      <input data-notes placeholder="Notes (optional)" value="${esc(l.notes || '')}">
      <button class="btn-sm" data-act="save-notes">Save</button>
    </div>
  </div>`;
}

async function updateLead(id, patch) {
  const { error } = await sb.from('leads').update(patch).eq('id', id);
  if (error) { toast(error.message, true); return false; }
  return true;
}

// Delegated lead actions (caller view).
$('caller-leads').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const leadEl = btn.closest('.lead');
  const id = leadEl.dataset.id;
  const lead = callerLeads.find((l) => l.id === id);
  if (!lead) return;
  const act = btn.dataset.act;
  btn.disabled = true;

  if (act === 'called') {
    await updateLead(id, { status: 'called', called_at: lead.called_at || nowIso() });
  } else if (act === 'no_answer') {
    // Not a real contact, so we DON'T set called_at (keeps it out of "calls made"/conversion).
    const tries = (lead.no_answer_count || 0) + 1;
    const ok = await updateLead(id, { status: 'no_answer', no_answer_count: tries, no_answer_at: nowIso() });
    if (ok) toast(tries >= NO_ANSWER_CAP
      ? `No answer ${tries}× — flagged as a likely dead number, won’t keep resurfacing.`
      : 'Marked no answer — back in your list tomorrow.');
  } else if (act === 'not_interested') {
    await updateLead(id, { status: 'not_interested', called_at: lead.called_at || nowIso() });
  } else if (act === 'sold') {
    await updateLead(id, { status: 'sold', sold_at: nowIso(), called_at: lead.called_at || nowIso() });
  } else if (act === 'interested') {
    const email = await promptEmail(lead.email);
    btn.disabled = false;
    if (email === null) return;                       // cancelled
    const ok = await updateLead(id, { status: 'interested', email, called_at: lead.called_at || nowIso() });
    if (ok) toast('Marked interested — handed to the AI rep.');
    return refreshCaller();
  } else if (act === 'save-notes') {
    const val = leadEl.querySelector('[data-notes]').value.trim();
    const ok = await updateLead(id, { notes: val });
    if (ok) toast('Notes saved.');
    lead.notes = val; btn.disabled = false;
    return;                                           // no full re-render (keep place)
  }
  await refreshCaller();
});

// Filter tabs
$('caller-filters').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-filter]');
  if (!btn) return;
  callerFilter = btn.dataset.filter;
  [...$('caller-filters').children].forEach((b) => b.classList.toggle('active', b === btn));
  renderCallerLeads();
});

$('open-script').addEventListener('click', () =>
  openModal('Sales script & comebacks', `<div class="script-content">${window.SALES_SCRIPT_HTML}</div>`));
$('open-leaderboard').addEventListener('click', openLeaderboard);

async function openLeaderboard() {
  const { data, error } = await sb.rpc('get_leaderboard');
  if (error) { toast(error.message, true); return; }
  const rows = (data || []).map((r, i) => `<tr>
      <td class="rank ${i === 0 ? 'top' : ''}">${i + 1}</td>
      <td>${esc(r.name)}${myProfile && r.caller_id === myProfile.id ? ' <span class="badge">you</span>' : ''}</td>
      <td class="num">${r.sold}</td><td class="num">${r.interested}</td>
      <td class="num">${r.calls_made}</td><td class="num">${fmtMoney(r.commission)}</td></tr>`).join('');
  openModal('🏆 Leaderboard', `<table><thead><tr>
      <th class="rank">#</th><th>Caller</th><th class="num">Sold</th><th class="num">Interested</th>
      <th class="num">Calls</th><th class="num">Commission</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="6" class="muted">No data yet</td></tr>'}</tbody></table>`);
}

// ============================================================
//  ADMIN DASHBOARD
// ============================================================
async function loadAdmin() {
  const [leadsRes, callersRes] = await Promise.all([
    sb.from('leads').select('*').order('created_at', { ascending: true }),
    sb.from('callers').select('*').order('created_at', { ascending: true }),
  ]);
  if (leadsRes.error) { toast(leadsRes.error.message, true); return; }
  if (callersRes.error) { toast(callersRes.error.message, true); return; }
  adminLeads = leadsRes.data || [];
  adminCallers = callersRes.data || [];
  renderAdminStats();
  renderAdminCallers();
  renderAdminLeads();
  renderCollectedEmails();
  renderAttention();
}

// Caller name for a lead's assigned_caller_id.
function callerNameFor(id) {
  const c = adminCallers.find((x) => x.id === id);
  return c ? c.name : (id ? 'Unknown' : '—');
}
// Most recent activity timestamp we have for a lead.
function lastActivity(l) {
  return [l.sold_at, l.handed_off_at, l.called_at, l.created_at].filter(Boolean).sort().pop() || null;
}
function daysSince(iso) {
  return iso ? Math.floor((Date.now() - new Date(iso)) / 86400000) : null;
}

// 📧 Every lead where a caller captured a business email (marked Interested → email).
function renderCollectedEmails() {
  const rows = adminLeads.filter((l) => l.email && l.email.trim())
    .sort((a, b) => (lastActivity(b) || '').localeCompare(lastActivity(a) || ''));
  const tbody = document.querySelector('#admin-emails tbody');
  tbody.innerHTML = rows.map((l) => `<tr>
      <td>${esc(l.business_name)}</td>
      <td>${esc(callerNameFor(l.assigned_caller_id))}</td>
      <td>${esc(l.email)}</td>
      <td><span class="status-pill ${l.status}">${statusLabel(l.status)}</span></td>
    </tr>`).join('') || '<tr><td colspan="4" class="muted" style="padding:18px">No emails collected yet.</td></tr>';
  $('emails-count').textContent = rows.length + ' collected';
}

// ⏳ Stalling leads: interested/called, not yet sold, sorted by most-stuck (oldest activity) first.
// Note: AI-reply timing lives in the rep's local logs, not this DB — "stuck for" is measured from
// the last status timestamp we have (handed off / called / created).
function renderAttention() {
  const STALL_DAYS = 2;
  const rows = adminLeads
    .filter((l) => (l.status === 'interested' || l.status === 'called'))
    .map((l) => ({ l, act: lastActivity(l), d: daysSince(lastActivity(l)) }))
    .filter((r) => r.d !== null && r.d >= STALL_DAYS)
    .sort((a, b) => (a.act || '').localeCompare(b.act || '')); // oldest activity first
  const tbody = document.querySelector('#admin-attention tbody');
  tbody.innerHTML = rows.map(({ l, act, d }) => `<tr${d >= 5 ? ' style="background:#fbf1e8"' : ''}>
      <td>${esc(l.business_name)}</td>
      <td>${esc(callerNameFor(l.assigned_caller_id))}</td>
      <td>${esc(l.email || '—')}</td>
      <td><span class="status-pill ${l.status}">${statusLabel(l.status)}</span></td>
      <td class="num">${d} day${d === 1 ? '' : 's'}</td>
      <td>${act ? new Date(act).toLocaleDateString('en-NZ') : '—'}</td>
    </tr>`).join('') || `<tr><td colspan="6" class="muted" style="padding:18px">Nothing stalled — no interested/called leads older than ${STALL_DAYS} days. 🎉</td></tr>`;
  $('attention-count').textContent = rows.length + ' need attention';
}

function renderAdminStats() {
  const total = adminLeads.length;
  const calls = adminLeads.filter((l) => isCallMade(l.status)).length; // excludes no_answer
  const interested = adminLeads.filter((l) => l.status === 'interested').length;
  const sold = adminLeads.filter((l) => l.status === 'sold').length;
  $('admin-stats').innerHTML = statBlocks([
    ['Total leads', total],
    ['Calls made', calls],
    ['Interested', interested],
    ['Sold', sold, 'good'],
    ['Commission owed', fmtMoney(sold * COMMISSION), 'accent'],
  ]);
}

function statsFor(callerId) {
  const ls = adminLeads.filter((l) => l.assigned_caller_id === callerId);
  const calls = ls.filter((l) => isCallMade(l.status)).length; // excludes no_answer
  const interested = ls.filter((l) => l.status === 'interested').length;
  const sold = ls.filter((l) => l.status === 'sold').length;
  return { calls, interested, sold, commission: sold * COMMISSION, conv: calls ? Math.round((sold / calls) * 100) : 0 };
}

function renderAdminCallers() {
  const rows = adminCallers.filter((c) => c.role === 'caller')
    .map((c) => ({ c, s: statsFor(c.id) }))
    .sort((a, b) => b.s.sold - a.s.sold || b.s.interested - a.s.interested || b.s.calls - a.s.calls);
  const tbody = document.querySelector('#admin-callers tbody');
  tbody.innerHTML = rows.map(({ c, s }, i) => `<tr style="${c.active ? '' : 'opacity:.55'}">
      <td class="rank ${i === 0 && s.sold > 0 ? 'top' : ''}">${i + 1}</td>
      <td>${esc(c.name)}${c.active ? '' : ' <span class="badge">inactive</span>'}<div class="muted" style="font-size:.78rem">${esc(c.email)}</div></td>
      <td class="num">${s.calls}</td><td class="num">${s.interested}</td><td class="num">${s.sold}</td>
      <td class="num">${s.conv}%</td><td class="num">${fmtMoney(s.commission)}</td>
      <td class="num">${c.active
        ? `<button class="btn-sm btn-danger" data-deactivate="${c.id}">Deactivate</button>`
        : `<button class="btn-sm" data-reactivate="${c.id}">Reactivate</button>`}</td>
    </tr>`).join('') || '<tr><td colspan="8" class="muted" style="padding:18px">No callers yet — add one below.</td></tr>';
}

function renderAdminLeads() {
  const byId = Object.fromEntries(adminCallers.map((c) => [c.id, c]));
  const activeCallers = adminCallers.filter((c) => c.role === 'caller' && c.active);
  const tbody = document.querySelector('#admin-leads tbody');
  tbody.innerHTML = adminLeads.map((l) => {
    const opts = ['<option value="">— Unassigned —</option>'];
    let assignedListed = false;
    for (const c of activeCallers) {
      const sel = c.id === l.assigned_caller_id ? ' selected' : '';
      if (sel) assignedListed = true;
      opts.push(`<option value="${c.id}"${sel}>${esc(c.name)}</option>`);
    }
    // If the lead is assigned to someone not in the active list, still show them.
    if (l.assigned_caller_id && !assignedListed) {
      const c = byId[l.assigned_caller_id];
      opts.push(`<option value="${l.assigned_caller_id}" selected>${esc(c ? c.name : 'Unknown')} (inactive)</option>`);
    }
    return `<tr>
      <td>${esc(l.business_name)}</td><td>${esc(l.phone || '—')}</td><td>${esc(l.region || '—')}</td>
      <td><span class="status-pill ${l.status}">${statusLabel(l.status)}</span></td>
      <td><select data-reassign data-id="${l.id}">${opts.join('')}</select></td>
    </tr>`;
  }).join('') || '<tr><td colspan="5" class="muted" style="padding:18px">No leads imported yet.</td></tr>';
  const unassigned = adminLeads.filter((l) => !l.assigned_caller_id).length;
  $('unassigned-count').textContent = unassigned + ' unassigned';
}

// Reassign (admin updates a lead directly — RLS admin-update policy allows it).
document.querySelector('#admin-leads').addEventListener('change', async (e) => {
  const sel = e.target.closest('select[data-reassign]');
  if (!sel) return;
  const id = sel.dataset.id;
  const cid = sel.value || null;
  const { error } = await sb.from('leads').update({ assigned_caller_id: cid }).eq('id', id);
  if (error) { toast(error.message, true); return; }
  const lead = adminLeads.find((l) => l.id === id);
  if (lead) lead.assigned_caller_id = cid;
  toast('Lead reassigned.');
  renderAdminStats();
  renderAdminCallers();
  $('unassigned-count').textContent = adminLeads.filter((l) => !l.assigned_caller_id).length + ' unassigned';
});

// Deactivate / reactivate
document.querySelector('#admin-callers').addEventListener('click', async (e) => {
  const deact = e.target.closest('[data-deactivate]');
  const react = e.target.closest('[data-reactivate]');
  if (!deact && !react) return;
  const callerId = (deact || react).dataset.deactivate || (deact || react).dataset.reactivate;
  const active = !!react;
  (deact || react).disabled = true;
  try {
    await api('set-caller-active', { caller_id: callerId, active });
    toast(active ? 'Caller reactivated.' : 'Caller deactivated.');
    await loadAdmin();
  } catch (err) { toast(err.message, true); (deact || react).disabled = false; }
});

// Add caller
$('add-caller-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('add-caller-msg');
  msg.classList.add('hidden');
  const name = $('nc-name').value.trim();
  const email = $('nc-email').value.trim();
  const password = $('nc-pass').value;
  $('nc-btn').disabled = true;
  try {
    await api('create-caller', { name, email, password });
    msg.className = 'notice ok';
    msg.textContent = `Created ${name}. They can log in now with that email + temp password.`;
    msg.classList.remove('hidden');
    e.target.reset();
    await loadAdmin();
  } catch (err) {
    msg.className = 'notice err';
    msg.textContent = err.message;
    msg.classList.remove('hidden');
  } finally { $('nc-btn').disabled = false; }
});

// Auto-assign
$('auto-assign-btn').addEventListener('click', async (e) => {
  e.target.disabled = true;
  const msg = $('admin-leads-msg');
  try {
    const out = await api('auto-assign', {});
    msg.className = 'notice ok';
    msg.textContent = out.assigned ? `Assigned ${out.assigned} lead(s) across active callers.` : (out.message || 'Nothing to assign.');
    msg.classList.remove('hidden');
    await loadAdmin();
  } catch (err) {
    msg.className = 'notice err'; msg.textContent = err.message; msg.classList.remove('hidden');
  } finally { e.target.disabled = false; }
});

$('admin-refresh').addEventListener('click', loadAdmin);

// ── daily announcement ──
// Caller view: show the banner (hidden when empty).
async function loadAnnouncementBanner() {
  const banner = $('announcement-banner');
  const { data, error } = await sb.from('announcement').select('message, updated_at').eq('id', 1).single();
  if (error || !data || !data.message || !data.message.trim()) { banner.classList.add('hidden'); return; }
  $('announce-msg').textContent = data.message;
  $('announce-meta').textContent = 'Updated ' + timeAgo(data.updated_at);
  banner.classList.remove('hidden');
}

// Admin view: load current text into the editor.
async function loadAnnouncementEditor() {
  const { data } = await sb.from('announcement').select('message, updated_at').eq('id', 1).single();
  $('announce-input').value = (data && data.message) || '';
  $('announce-admin-meta').textContent = data && data.updated_at ? 'Last updated ' + timeAgo(data.updated_at) : 'Not set yet';
}

$('announce-save').addEventListener('click', async () => {
  const msg = $('announce-input').value;
  const note = $('announce-save-msg');
  note.classList.add('hidden');
  const btn = $('announce-save');
  btn.disabled = true;
  // Update the singleton row and RETURN it via .select() so we can tell a real
  // save from a silent RLS 0-row no-op. We never re-read/overwrite the textarea,
  // so the admin's typed text always stays put on success.
  const { data, error } = await sb.from('announcement')
    .upsert({ id: 1, message: msg, updated_at: nowIso(), updated_by: myProfile.id })
    .select('message, updated_at');
  btn.disabled = false;
  if (error) {
    note.className = 'notice err';
    note.textContent = 'Could not save: ' + error.message;
    note.classList.remove('hidden');
    return;
  }
  if (!data || data.length === 0) {
    note.className = 'notice err';
    note.textContent = 'Not saved — this account has no admin write access for the announcement. Try logging out and back in.';
    note.classList.remove('hidden');
    return;
  }
  $('announce-admin-meta').textContent = 'Last updated ' + timeAgo(data[0].updated_at);
  note.className = 'notice ok';
  note.textContent = msg.trim()
    ? 'Saved ✓ — callers will see it next time they open the app.'
    : 'Cleared ✓ — the banner is now hidden for callers.';
  note.classList.remove('hidden');
});

// ── login + logout ──
$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('login-error').classList.add('hidden');
  $('login-btn').disabled = true;
  const email = $('login-email').value.trim();
  const password = $('login-password').value;
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) { showLogin(error.message); return; }  // onAuthStateChange routes on success
});

$('logout-btn').addEventListener('click', () => sb.auth.signOut());

// ── change own password (Supabase Auth — only ever affects the current user) ──
$('change-pw-btn').addEventListener('click', openChangePassword);

function openChangePassword() {
  const { host, close } = openModal('Change your password', `
    <p class="muted">Update the password for your own account.</p>
    <div id="cp-msg" class="notice hidden"></div>
    <div class="field"><label>Current password</label>
      <input id="cp-cur" type="password" autocomplete="current-password" placeholder="••••••••"></div>
    <div class="field"><label>New password</label>
      <input id="cp-new" type="password" autocomplete="new-password" placeholder="at least 8 characters"></div>
    <div class="field"><label>Confirm new password</label>
      <input id="cp-new2" type="password" autocomplete="new-password" placeholder="re-enter new password"></div>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button class="btn-ghost" data-cancel>Cancel</button>
      <button class="btn-primary" data-save>Update password</button>
    </div>`);

  const msg = host.querySelector('#cp-msg');
  const showErr = (t) => { msg.className = 'notice err'; msg.textContent = t; msg.classList.remove('hidden'); };
  const saveBtn = host.querySelector('[data-save]');

  host.querySelector('[data-cancel]').addEventListener('click', close);
  host.querySelector('#cp-cur').focus();

  saveBtn.addEventListener('click', async () => {
    const cur = host.querySelector('#cp-cur').value;
    const np = host.querySelector('#cp-new').value;
    const np2 = host.querySelector('#cp-new2').value;
    msg.classList.add('hidden');
    if (np.length < 8) return showErr('New password must be at least 8 characters.');
    if (np !== np2) return showErr('New passwords do not match.');
    if (np === cur) return showErr('New password must be different from your current one.');

    saveBtn.disabled = true;
    try {
      // 1) Verify the current password by re-authenticating as this same user.
      //    (Suppress routing so the dashboard doesn't reload behind the modal.)
      suppressAuthRoute = true;
      const { error: verErr } = await sb.auth.signInWithPassword({ email: myProfile.email, password: cur });
      if (verErr) { suppressAuthRoute = false; saveBtn.disabled = false; return showErr('Current password is incorrect.'); }

      // 2) Update to the new password. Supabase applies this to the CURRENT
      //    session's user only — a caller can never change anyone else's.
      const { error: updErr } = await sb.auth.updateUser({ password: np });
      suppressAuthRoute = false;
      if (updErr) { saveBtn.disabled = false; return showErr(updErr.message); }

      close();
      toast('Password updated. Use your new password next time you log in.');
    } catch (e) {
      suppressAuthRoute = false; saveBtn.disabled = false; showErr(e.message || 'Could not update password.');
    }
  });
}
