// Focused check of plus-popup.js (no browser, no network, no Firebase, no analytics sent): when does the promo open,
// who sees it, how long is it suppressed, what does it report, and which pages carry it?
// Run: node tests/plus-popup.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'plus-popup.js'), 'utf8');
const DAY = 24 * 60 * 60 * 1000;
const LANDING = { 'index.html': 'home', 'assessments.html': 'assessments', 'build-and-play.html': 'build_and_play', 'fluency.html': 'fluency', 'shop.html': 'shop', 'teacher-tools.html': 'teacher_tools' };

// The script loads Firebase with dynamic import(); the test swaps that call for a mock so the real membership logic runs.
const MOCKED_SRC = SRC.replace(/\bimport\(/g, '__imp(');
assert(MOCKED_SRC !== SRC, 'expected dynamic imports to mock');

// member: 'signed_out' | 'free' | 'plus' | 'family' | 'expired_plus' | 'import_fails' | 'read_fails' | 'hangs'
function run({ search = '', store = {}, sess = {}, page = 'shop', member = 'signed_out', banner = false, sessionBlocked = false } = {}) {
  const timers = []; const opened = []; const handlers = {}; const events = []; const clarity = [];
  const el = (id) => ({ hidden: true, classList: { add() { opened.push('open'); }, remove() {} },
    addEventListener(ev, fn) { handlers[id + ':' + ev] = fn; }, removeEventListener() {}, focus() {}, setAttribute() {}, removeAttribute() {}, offsetHeight: 0 });
  const nodes = {};
  ['plusPopupBackdrop', 'plusPopup', 'plusPopupClose', 'plusPopupSecondary', 'plusPopupCta'].forEach((id) => { nodes[id] = el(id); });
  const listeners = {};
  const window = {
    location: { search }, laPromoPopupShownThisView: false,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    sessionStorage: sessionBlocked
      ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
      : { getItem: (k) => (k in sess ? sess[k] : null), setItem: (k, v) => { sess[k] = String(v); } },
    addEventListener: (n, f) => { listeners[n] = f; }, setTimeout: (f) => timers.push(f),
    LiteracyArcadeAnalytics: { track: (name, ctxData) => clarity.push({ name, ctx: ctxData }) }
  };
  const document = {
    currentScript: { getAttribute: (k) => (k === 'data-la-popup' ? page : null) },
    getElementById: (id) => nodes[id],
    querySelector: (sel) => (sel === '.la-announcement' && banner ? {} : null),
    addEventListener() {}, removeEventListener() {}, activeElement: null
  };
  const userDocs = {
    free: {}, plus: { plan: 'plus' }, family: { plan: 'family' },
    expired_plus: { plan: 'plus', planExpiresAt: { toMillis: () => Date.now() - 1000 }, planAfterExpiry: '' }
  };
  const __imp = (url) => {
    if (member === 'import_fails') return Promise.reject(new Error('blocked'));
    if (member === 'hangs') return new Promise(() => {});
    if (/firebase-config/.test(url)) return Promise.resolve({ auth: {}, db: {} });
    if (/firebase-auth/.test(url)) return Promise.resolve({ onAuthStateChanged: (a, ok) => { Promise.resolve().then(() => ok(member === 'signed_out' ? null : { uid: 'u1' })); return () => {}; } });
    return Promise.resolve({
      doc: () => ({}),
      getDoc: member === 'read_fails' ? () => Promise.reject(new Error('denied')) : () => Promise.resolve({ exists: () => true, data: () => userDocs[member] || {} })
    });
  };
  const ctx = vm.createContext({ window, document, __imp, URLSearchParams, setTimeout: window.setTimeout, clearTimeout() {}, Promise, Date, parseInt, isNaN, String, Object,
    gtag: (kind, name, params) => events.push({ kind, name, params }), HTMLElement: function () {} });
  ctx.HTMLElement.prototype = {};
  vm.runInContext(MOCKED_SRC, ctx);
  listeners.load && listeners.load();
  const fire = async () => { for (const f of timers.splice(0)) await f(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 30)); };
  return { scheduled: timers.length, opened, store, sess, handlers, events, clarity, fire };
}
const j = (o) => JSON.stringify(o);

(async () => {
  // 1. Page allowlist: only the six landing pages run; a missing or other value (games, assessments) does nothing.
  for (const p of ['home', 'assessments', 'build_and_play', 'fluency', 'shop', 'teacher_tools']) {
    assert.strictEqual(run({ page: p }).scheduled, 1, p + ' is scheduled');
  }
  for (const p of [null, '', 'word_wizard', 'phonics_knowledge_check', 'read_and_race', 'dashboard', 'Home']) {
    assert.strictEqual(run({ page: p }).scheduled, 0, `page ${p}: never scheduled`);
  }

  // 2. Student shared links never see it (unchanged protection).
  for (const search of ['?activity=abc123', '?la_share=xyz', '?share=a', '?shareId=b', '?foo=1&activity=abc']) {
    assert.strictEqual(run({ search }).scheduled, 0, `student link ${search}: never scheduled`);
  }

  // 3. Who sees it after the 25 s delay: signed out and Free yes; Plus, Plus Family, active members no; failures suppress it.
  const expectOpen = { signed_out: true, free: true, expired_plus: true, plus: false, family: false, import_fails: false, read_fails: false };
  for (const [member, shows] of Object.entries(expectOpen)) {
    const r = run({ member, sess: { laPlusPopupSessionViews: '1' } });
    await r.fire();
    assert.strictEqual(r.opened.length > 0, shows, `${member}: ${shows ? 'sees' : 'does not see'} the popup`);
  }
  let r = run({ member: 'hangs', sess: { laPlusPopupSessionViews: '1' } });
  await r.fire(); await r.fire(); // second fire runs the 8 s membership timeout
  assert.strictEqual(r.opened.length, 0, 'verification times out: popup suppressed, not shown');
  assert.strictEqual(run({ store: { laPlusMemberUntil: String(Date.now() + 1e6) } }).scheduled, 1, 'no browser-wide member memory: decided per signed-in account');

  // 4. Frequency: suppressed within 7 days is never scheduled; dismissal = 7 days; clicking Explore Plus Plans = 30 days.
  assert.strictEqual(run({ store: { laPlusPopupSuppressUntil: String(Date.now() + 1e6) } }).scheduled, 0, 'suppressed: not scheduled');
  r = run({ sess: { laPlusPopupSessionViews: '1' } }); await r.fire();
  assert(r.opened.length === 1, 'opens');
  r.handlers['plusPopupSecondary:click']();
  let until = parseInt(r.store.laPlusPopupSuppressUntil, 10);
  assert(until > Date.now() + 6.9 * DAY && until < Date.now() + 7.1 * DAY, 'Keep exploring: 7 days');
  for (const id of ['plusPopupClose']) {
    r = run({ sess: { laPlusPopupSessionViews: '1' } }); await r.fire(); r.handlers[id + ':click']();
    until = parseInt(r.store.laPlusPopupSuppressUntil, 10);
    assert(until > Date.now() + 6.9 * DAY && until < Date.now() + 7.1 * DAY, id + ': 7 days');
  }
  r = run({ sess: { laPlusPopupSessionViews: '1' } }); await r.fire();
  r.handlers['plusPopupCta:click']();
  until = parseInt(r.store.laPlusPopupSuppressUntil, 10);
  assert(until > Date.now() + 29.9 * DAY && until < Date.now() + 30.1 * DAY, 'Explore Plus Plans click: 30 days');
  r.handlers['plusPopupSecondary:click'](); // a later close must never shorten the 30 days
  assert(parseInt(r.store.laPlusPopupSuppressUntil, 10) >= until, 'a 7-day dismissal does not shorten a 30-day suppression');

  // 5. Banner coordination: first landing-page view of the session with the banner showing holds the popup (no lock-out).
  r = run({ banner: true }); await r.fire();
  assert.strictEqual(r.sess.laPlusPopupSessionViews, '1');
  assert.strictEqual(r.opened.length, 0, 'first view + banner showing: popup waits');
  assert.strictEqual(r.store.laPlusPopupSuppressUntil, undefined, 'holding for the banner sets no 7-day lock');
  r = run({ banner: true, sess: { laPlusPopupSessionViews: '1' } }); await r.fire();
  assert.strictEqual(r.sess.laPlusPopupSessionViews, '2');
  assert(r.opened.length === 1, 'second view with the banner still showing: popup opens');
  r = run({ banner: false }); await r.fire();
  assert(r.opened.length === 1, 'first view, banner dismissed or absent: popup opens');
  r = run({ banner: true, sessionBlocked: true }); await r.fire();
  assert(r.opened.length === 1, 'session storage blocked: cannot tell, so the popup is not held back');

  // 6. Tracking: existing event names unchanged; every event adds popup_location and popup_version.
  r = run({ page: 'build_and_play', sess: { laPlusPopupSessionViews: '1' } }); await r.fire();
  assert.strictEqual(j(r.events[0]), j({ kind: 'event', name: 'plus_popup_view', params: { popup_location: 'build_and_play', popup_version: 'plus_popup_v2' } }));
  assert.strictEqual(j(r.clarity[0]), j({ name: 'plus_popup_shown', ctx: { popup_location: 'build_and_play', popup_version: 'plus_popup_v2' } }));
  r.handlers['plusPopupSecondary:click']();
  assert.strictEqual(j(r.events[1]), j({ kind: 'event', name: 'plus_popup_close', params: { close_method: 'keep_exploring', popup_location: 'build_and_play', popup_version: 'plus_popup_v2' } }));
  assert.strictEqual(r.clarity[1].name, 'plus_popup_dismiss');
  r = run({ page: 'fluency', sess: { laPlusPopupSessionViews: '1' } }); await r.fire(); r.handlers['plusPopupCta:click']();
  assert.strictEqual(j(r.events[1]), j({ kind: 'event', name: 'plus_popup_click', params: { popup_location: 'fluency', popup_version: 'plus_popup_v2' } }));
  assert.strictEqual(r.clarity[1].name, 'plus_popup_click');
  for (const v of ['plus_popup_v2', 'build_and_play', 'teacher_tools']) assert(/^[a-z0-9_-]{1,48}$/.test(v), 'valid Clarity tag value ' + v);

  // 7. Pages: exactly the six landing pages carry the popup, with identical approved markup; nothing else does.
  const files = fs.readdirSync(ROOT).filter((n) => n.endsWith('.html'));
  const blockOf = (html) => { const m = html.match(/<div class="plus-popup-backdrop"[\s\S]*?\n  <\/div>\n/); return m && m[0]; };
  let reference = null;
  for (const f of files) {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const mentions = /plus-popup|plusPopup/.test(html);
    if (!(f in LANDING)) { assert(!mentions, f + ' must not carry the Plus popup'); continue; }
    assert(html.includes('<link rel="stylesheet" href="plus-popup.css" />'), f + ' css');
    assert(html.includes(`<script defer src="plus-popup.js" data-la-popup="${LANDING[f]}"></script>`), f + ' script/page value');
    const block = blockOf(html); assert(block, f + ' markup');
    if (reference === null) reference = block;
    assert.strictEqual(block, reference, f + ' markup identical to the others');
  }
  assert.strictEqual(Object.keys(LANDING).filter((f) => fs.existsSync(path.join(ROOT, f))).length, 6);
  const text = reference.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
  for (const s of ['Unlock More with Literacy Arcade Plus', 'Access to our Printable Library', 'Unlimited saved activities', 'Complete assessment results',
    'Printable reports and lesson plans', 'No student accounts required.', 'Plans start at $7.99 per month.', 'Explore Plus Plans', 'Keep exploring']) {
    assert(text.includes(s), 'popup wording: ' + s);
  }
  assert(reference.includes('<ul class="plus-popup-list">') && (reference.match(/<li>/g) || []).length === 4, 'four-item checklist');
  assert(reference.includes('href="plus-subscriptions.html"'), 'CTA destination');
  assert(fs.readFileSync(path.join(ROOT, 'plus-popup.css'), 'utf8').includes('.plus-popup-list'), 'checklist styles');

  console.log('plus-popup: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
