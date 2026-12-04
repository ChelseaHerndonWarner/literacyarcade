// Focused check of site-analytics.js (no browser, no network, no analytics sent).
// Run: node tests/site-analytics.test.js
//
// Rules under test: one Google Analytics property, production hosts only, never on shared student links, one config call per
// page, sensitive URL parameters removed, and an allowlisted event sender that rejects anything that could carry user content.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const GUARD = read('shared-link-guard.js');
const SITE = read('site-analytics.js');
const PROD = 'G-CL8QW5CGB2';

function makeEnv({ hostname = 'literacyarcade.com', pathname = '/shop.html', search = '', referrer = '', guard = true } = {}) {
  const appended = [];
  const document = { referrer, head: { appendChild: (el) => appended.push(el.src) }, createElement: () => ({}) };
  const window = {
    location: { hostname, search, href: `https://${hostname}${pathname}${search}` },
    document, URL: global.URL, URLSearchParams: global.URLSearchParams, Date
  };
  window.window = window;
  const ctx = vm.createContext(window);
  if (guard) vm.runInContext(GUARD, ctx);
  return { ctx, window, appended, load: () => vm.runInContext(SITE, ctx) };
}
const sent = (e) => (e.window.dataLayer || []).map((a) => Array.from(a));
const plain = (o) => JSON.parse(JSON.stringify(o));

// ── 1. Production: one tag, one config, sanitised URL ─────────────────────────
{
  const e = makeEnv({ search: '?utm_source=news&returnTo=teacher-dashboard.html&oobCode=SECRET&mode=signIn&email=a%40b.c&keep=1' });
  e.load();
  assert.deepStrictEqual(e.appended, [`https://www.googletagmanager.com/gtag/js?id=${PROD}`]);
  const [first, second] = sent(e);
  assert.strictEqual(first[0], 'js');
  assert.strictEqual(second[0], 'config');
  assert.strictEqual(second[1], PROD);
  assert.strictEqual(second[2].page_location, 'https://literacyarcade.com/shop.html?utm_source=news&keep=1');
  assert.strictEqual(typeof e.window.gtag, 'function');
  e.load(); // second load of the same script on the same page: still one tag, one config
  assert.strictEqual(e.appended.length, 1, 'no duplicate tag');
  assert.strictEqual(sent(e).length, 2, 'no duplicate config / page_view');
}
for (const hostname of ['www.literacyarcade.com', 'LITERACYARCADE.COM']) {
  const e = makeEnv({ hostname }); e.load();
  assert.strictEqual(e.appended.length, 1, hostname);
}

// ── 2. Non-production environments send nothing ───────────────────────────────
for (const hostname of ['localhost', '127.0.0.1', '[::1]', 'chelseaherndonwarner.github.io', 'literacy-arcade.firebaseapp.com',
  'literacy-arcade.web.app', 'pr-12--literacy-arcade.web.app', '', 'literacyarcade.com.evil.test', 'evilliteracyarcade.com']) {
  const e = makeEnv({ hostname }); e.load();
  assert.strictEqual(e.appended.length, 0, `${hostname}: no tag`);
  assert.strictEqual(e.window.gtag, undefined, `${hostname}: no gtag`);
  assert.strictEqual(e.window.LiteracyArcadeSite.event('tool_view', { tool_id: 'word_forge', tool_type: 'custom_game' }), false, `${hostname}: no events`);
}

// ── 3. Shared student links and a missing guard: nothing, even on production ──
for (const p of ['activity', 'la_share', 'share', 'shareId']) {
  const e = makeEnv({ pathname: '/word-forge.html', search: `?${p}=abc123` }); e.load();
  assert.strictEqual(e.appended.length, 0, `${p}: no tag`);
  assert.strictEqual(e.window.gtag, undefined, `${p}: no gtag`);
  assert.strictEqual(e.window.dataLayer, undefined, `${p}: dataLayer untouched`);
  assert.strictEqual(e.window.LiteracyArcadeSite.event('activity_share', { tool_id: 'word_forge' }), false, `${p}: no events`);
}
{
  const e = makeEnv({ guard: false }); e.load();
  assert.strictEqual(e.appended.length, 0, 'missing guard fails closed');
  assert.strictEqual(e.window.LiteracyArcadeSite.event('tool_view', { tool_id: 'word_forge', tool_type: 'custom_game' }), false);
}

// ── 4. URL sanitising ─────────────────────────────────────────────────────────
{
  const e = makeEnv(); e.load();
  const clean = e.window.LiteracyArcadeSite.sanitizeUrl;
  assert.strictEqual(clean('https://literacyarcade.com/a.html?activity=1&la_share=2&share=3&shareId=4&x=ok#frag'), 'https://literacyarcade.com/a.html?x=ok');
  assert.strictEqual(clean('https://literacyarcade.com/teacher-login.html?apiKey=k&oobCode=o&mode=signIn&continueUrl=u&token=t&lang=en'), 'https://literacyarcade.com/teacher-login.html?lang=en');
  assert.strictEqual(clean('https://www.google.com/search?q=letterbox+lesson'), 'https://www.google.com/search?q=letterbox+lesson', 'external referrers pass through');
  assert.strictEqual(clean(''), '');
  assert.strictEqual(clean('http://[bad'), '', 'unparseable: send nothing');
  const r = makeEnv({ referrer: 'https://literacyarcade.com/sentence-spinner.html?activity=abc123' }); r.load();
  assert.strictEqual(sent(r)[1][2].page_referrer, 'https://literacyarcade.com/sentence-spinner.html', 'referrer sanitised');
  const n = makeEnv(); n.load();
  assert.strictEqual(sent(n)[1][2].page_referrer, undefined, 'empty referrer not sent');
}

// ── 5. Event sender ───────────────────────────────────────────────────────────
const e = makeEnv(); e.load();
const S = e.window.LiteracyArcadeSite;
const before = () => sent(e).length;
const ok = [
  ['tool_view', { tool_id: 'word_wizard_quest', tool_type: 'public_game' }],
  ['tool_view', { tool_id: 'word_wizard_custom', tool_type: 'custom_game' }],
  ['activity_save', { tool_id: 'sentence_spinner' }],
  ['upgrade_click', { source: 'lesson_pdf', tool_id: 'phoneme_counter' }],
  ['lesson_generate', { tool_id: 'phoneme_counter', item_count_bucket: '4_6' }],
  ['printable_filter', { filter_type: 'search_used', filter_value: 'yes' }],
  ['printable_filter', { filter_type: 'season', filter_value: 'winter' }],
  ['printable_download_complete', { resource_id: 'winter-reading-bingo' }],
  ['printable_download_denied', { resource_id: 'silly_stories', reason: 'plus_required' }],
  ['sign_up', { method: 'google' }],
  ['plan_select', { plan: 'plus_annual' }],
  ['state_purchase_click', { state_program: 'tx', destination_type: 'portal' }],
  ['external_purchase_click', { destination_type: 'letterbox_product' }]
];
for (const [name, params] of ok) {
  const n = before();
  assert.strictEqual(S.event(name, params), true, `${name} ${JSON.stringify(params)} should send`);
  const call = sent(e)[n];
  assert.deepStrictEqual(plain([call[0], call[1], Object.keys(call[2]).sort()]),
    ['event', name, [...Object.keys(params), 'transport_type'].sort()]);
  assert.strictEqual(call[2].transport_type, 'beacon');
  for (const v of Object.values(call[2])) assert.strictEqual(typeof v, 'string');
}
const rejected = [
  ['purchase', { plan: 'plus_annual' }],                                // deferred: not approved yet
  ['tool_opened', { tool_id: 'word_forge' }],                           // unknown event
  ['__proto__', {}], ['constructor', {}], ['hasOwnProperty', {}],       // prototype names are not events
  ['tool_view', { tool_id: 'word_forge', tool_type: 'custom_game', word: 'cat' }],       // extra parameter
  ['tool_view', { tool_id: 'word_forge', tool_type: 'custom_game', access_state: 'paid' }],  // valid value, but not approved for this event
  ['activity_save', { tool_id: 'word_forge', source: 'activity_save' }],
  ['tool_view', { tool_id: 'Emma reading group', tool_type: 'custom_game' }],            // free text / student-like value
  ['tool_view', { tool_id: 'not_a_tool', tool_type: 'custom_game' }],
  ['tool_view', { tool_id: 'word_forge', tool_type: 'quiz' }],
  ['lesson_generate', { tool_id: 'phoneme_counter', item_count_bucket: '5' }],           // exact counts are not allowed, only buckets
  ['lesson_generate', { tool_id: 'phoneme_counter', words: 'cat,dog' }],
  ['printable_filter', { filter_type: 'search_used', filter_value: 'fall coloring pages' }], // raw search terms
  ['printable_filter', { filter_type: 'topic', filter_value: 'yes' }],
  ['printable_download_request', { resource_id: 'A'.repeat(70), access_state: 'paid' }],
  ['printable_preview', { resource_id: 'a b', access_state: 'free' }],
  ['assessment_complete', { tool_id: 'quick_letter_sound', score: '12' }],               // scores never leave the page
  ['assessment_open', { tool_id: 'quick_letter_sound', access_state: 'Maria S' }],
  ['sign_up', { method: 'a@b.com' }],
  ['plan_select', { plan: 'plus_annual', value: '79' }],                                  // no estimated revenue
  ['state_purchase_click', { state_program: 'zz', destination_type: 'portal' }],
  ['upgrade_click', null]
];
for (const [name, params] of rejected) {
  const n = before();
  const result = S.event(name, params === null ? undefined : params);
  // upgrade_click with no params is valid by shape; every other row must be refused.
  if (params === null) { assert.strictEqual(result, true); continue; }
  assert.strictEqual(result, false, `${name} ${JSON.stringify(params)} must be rejected`);
  assert.strictEqual(before(), n, 'nothing handed to gtag');
}

// ── 6. The schema only uses registered or planned custom dimensions ───────────
const REGISTERED = ['popup_location', 'popup_version', 'close_method', 'banner_location', 'promo_name', 'tool_name', 'category_name'];
const PLANNED = ['tool_id', 'tool_type', 'access_state', 'source', 'resource_id', 'filter_type', 'filter_value', 'reason',
  'item_count_bucket', 'method', 'plan', 'state_program', 'destination_type'];
assert.deepStrictEqual([...S.parameterNames].sort(), [...PLANNED].sort(), 'vocabulary equals the planned dimension list');
const used = new Set(Object.values(S.schema).flat());
for (const p of used) assert.ok(PLANNED.includes(p) || REGISTERED.includes(p), `parameter ${p} has no custom dimension`);
assert.strictEqual(REGISTERED.length + PLANNED.length, 20, 'twenty custom dimensions in total');

// ── 7. Page coverage, single loader, nothing else initialises GA ──────────────
const pages = fs.readdirSync(ROOT).filter((f) => f.endsWith('.html'));
const NOT_COVERED = ['google7ecca33871b49060.html', 'privacy-policy.html', 'privacy.html', 'refund-policy.html', 'student-privacy.html',
  'terms-of-use.html', 'texas-tefa.html']; // deliberately deferred (legal pages), redirect stub, site verification
for (const f of pages) {
  const html = read(f);
  const loaders = html.split('<script src="site-analytics.js"></script>').length - 1;
  if (NOT_COVERED.includes(f)) { assert.strictEqual(loaders, 0, `${f}: deliberately not covered`); continue; }
  assert.strictEqual(loaders, 1, `${f}: exactly one analytics loader`);
  assert.ok(html.indexOf('<script src="shared-link-guard.js"></script>') > -1 &&
    html.indexOf('<script src="shared-link-guard.js"></script>') < html.indexOf('<script src="site-analytics.js"></script>'), `${f}: guard before loader`);
}
assert.ok(pages.includes('printable-library.html') && read('printable-library.html').includes('site-analytics.js'), 'Printable Library is covered');
assert.ok(!/clarity\.ms|clarity-optout|LiteracyArcadeSharedLink\.loadClarity/.test(read('printable-library.html')), 'Clarity not added to the Printable Library');
for (const f of [...pages, ...fs.readdirSync(ROOT).filter((x) => x.endsWith('.js'))]) {
  if (f === 'site-analytics.js') continue;
  assert.ok(!/gtag\(\s*'config'/.test(read(f)), `${f}: GA is configured only in site-analytics.js`);
  assert.ok(!/googletagmanager\.com\/gtag\/js/.test(read(f)), `${f}: no other Google tag`);
}

// ── 8. Firebase keeps working, minus analytics; promo events untouched ────────
const fb = read('firebase-config.js');
const fbCode = fb.replace(/\/\/.*$/gm, '');
assert.ok(!/getAnalytics|firebase-analytics/.test(fbCode), 'Firebase Analytics not initialised');
assert.ok(/export \{ auth, db, functions \}/.test(fb) && /getAuth\(app\)/.test(fb) && /getFirestore\(app\)/.test(fb) && /getFunctions\(app\)/.test(fb), 'auth, Firestore and Functions intact');
assert.ok(fb.includes('measurementId: "G-LNWHB69FV1"'), 'measurementId kept for a one-line rollback');
const popup = read('plus-popup.js');
for (const name of ['plus_popup_view', 'plus_popup_click', 'plus_popup_close', 'popup_location', 'popup_version', 'close_method']) assert.ok(popup.includes(name), `plus-popup.js still sends ${name}`);
const banner = read('site-announcement.js');
for (const name of ['promo_name', 'banner_location', 'printable_banner', 'eventPrefix']) assert.ok(banner.includes(name), `site-announcement.js still sends ${name}`);
assert.ok(/gtag\('event', 'tool_open'/.test(read('index.html')) && /gtag\('event', 'category_open'/.test(read('index.html')), 'tool_open and category_open kept');
assert.ok(read('report-print-gate.js').includes("window.gtag('event', eventName)"), 'report_print events kept');

console.log('site-analytics: all checks passed');
