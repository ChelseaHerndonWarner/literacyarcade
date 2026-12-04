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

function makeEnv({ hostname = 'literacyarcade.com', pathname = '/shop.html', search = '', referrer = '', guard = true, tool = '', toolType = '', state = '' } = {}) {
  const appended = [];
  const attrs = { 'data-la-tool': tool, 'data-la-tool-type': toolType, 'data-la-state': state };
  const listeners = [];
  const document = { referrer, addEventListener: (t, fn) => listeners.push([t, fn]), currentScript: { getAttribute: (n) => attrs[n] || null }, head: { appendChild: (el) => appended.push(el.src) }, createElement: () => ({}) };
  const window = {
    location: { hostname, search, href: `https://${hostname}${pathname}${search}` },
    document, URL: global.URL, URLSearchParams: global.URLSearchParams, Date
  };
  window.window = window;
  const ctx = vm.createContext(window);
  if (guard) vm.runInContext(GUARD, ctx);
  return { ctx, window, appended, listeners, load: () => vm.runInContext(SITE, ctx) };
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
  ['printable_answer_key_request', { resource_id: 'roots-and-reading-werner' }],
  ['printable_answer_key_complete', { resource_id: 'roots-and-reading-baking-list' }],
  ['printable_answer_key_denied', { resource_id: 'roots-and-reading-werner', reason: 'plus_required' }],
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
  ['printable_answer_key_request', { resource_id: 'roots-and-reading-werner', kind: 'answer-key' }], // no extra parameters
  ['printable_answer_key_complete', { resource_id: 'a b' }],
  ['printable_answer_key_denied', { resource_id: 'roots-and-reading-werner', reason: 'because the key is private' }],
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
  const loaders = (html.match(/<script src="site-analytics\.js"( data-la-tool="[a-z_]+" data-la-tool-type="[a-z_]+"| data-la-state="[a-z]{2}")?><\/script>/g) || []).length;
  if (NOT_COVERED.includes(f)) { assert.strictEqual(loaders, 0, `${f}: deliberately not covered`); continue; }
  assert.strictEqual(loaders, 1, `${f}: exactly one analytics loader`);
  assert.ok(html.indexOf('<script src="shared-link-guard.js"></script>') > -1 &&
    html.indexOf('<script src="shared-link-guard.js"></script>') < html.indexOf('<script src="site-analytics.js"'), `${f}: guard before loader`);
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


// ── 9. PR B: per-page tool identity, page events, no content ──────────────────
const events = (e) => sent(e).filter((a) => a[0] === 'event').map((a) => ({ name: a[1], ...plain(a[2]) }));
{
  const e = makeEnv({ pathname: '/word-forge.html', tool: 'word_forge', toolType: 'public_game' }); e.load();
  assert.deepStrictEqual(plain(events(e)), [{ name: 'tool_view', tool_id: 'word_forge', tool_type: 'public_game', transport_type: 'beacon' }], 'tool_view once per load');
  const S2 = e.window.LiteracyArcadeSite;
  assert.strictEqual(S2.pageEvent('activity_create'), true);
  assert.strictEqual(events(e)[1].tool_id, 'word_forge', 'page tool id added automatically');
  assert.strictEqual(S2.pageEvent('activity_share', { tool_id: 'read_and_race' }), true);
  assert.strictEqual(events(e)[2].tool_id, 'read_and_race', 'explicit tool id overrides the page default');
  assert.strictEqual(S2.pageEventOnce('assessment_complete'), true);
  assert.strictEqual(S2.pageEventOnce('assessment_complete'), false, 'once per page load');
  assert.strictEqual(events(e).filter((x) => x.name === 'assessment_complete').length, 1);
  assert.strictEqual(S2.toolIdFor('letterbox-lesson'), 'letterbox_lesson');
  assert.strictEqual(S2.toolIdFor('not-a-tool'), '');
  assert.strictEqual(S2.accessState('signed-out'), 'signed_out');
  assert.strictEqual(S2.accessState('paid'), 'paid');
  assert.strictEqual(S2.accessState('whatever'), '');
  // Anything that could carry content is rejected whole.
  assert.strictEqual(S2.pageEvent('lesson_generate', { item_count_bucket: 'cat,dog' }), false, 'typed words rejected');
  assert.strictEqual(S2.pageEvent('lesson_generate', { words: 'cat' }), false, 'unknown parameter rejected');
  assert.strictEqual(S2.pageEvent('printable_filter', { filter_type: 'search_used', filter_value: 'my search text' }), false, 'search text rejected');
  assert.strictEqual(S2.pageEvent('purchase', { plan: 'plus_annual' }), false, 'no purchase event');
}
{
  const e = makeEnv({ tool: 'not_a_tool', toolType: 'public_game' }); e.load();
  assert.strictEqual(events(e).length, 0, 'invalid page tool id sends no tool_view');
  const none = makeEnv(); none.load();
  assert.strictEqual(events(none).length, 0, 'pages without a tool declaration send no tool_view');
}
for (const p of ['activity', 'la_share', 'share', 'shareId']) {
  const e = makeEnv({ pathname: '/read-and-race.html', search: `?${p}=abc`, tool: 'read_and_race', toolType: 'custom_game' }); e.load();
  assert.strictEqual(e.window.LiteracyArcadeSite.pageEvent('activity_create'), false, `${p}: shared link sends nothing`);
  assert.strictEqual(e.window.dataLayer, undefined, `${p}: dataLayer untouched`);
}
{ // localhost sends nothing even with a tool declared
  const e = makeEnv({ hostname: 'localhost', tool: 'word_forge', toolType: 'public_game' }); e.load();
  assert.strictEqual(e.window.dataLayer, undefined);
}

// Page declarations: every declared id and type is approved, and each tool id is declared by exactly one page.
const declared = {};
for (const f of pages) {
  const m = read(f).match(/<script src="site-analytics\.js" data-la-tool="([a-z_]+)" data-la-tool-type="([a-z_]+)"><\/script>/);
  if (!m) continue;
  assert.ok(S.parameterNames.includes('tool_id') && fs.readFileSync(path.join(ROOT, 'site-analytics.js'), 'utf8').includes(`'${m[1]}'`), `${f}: approved tool id`);
  assert.ok(['public_game', 'custom_game', 'instruction', 'assessment', 'library', 'calculator'].includes(m[2]), `${f}: approved tool type`);
  assert.ok(!declared[m[1]], `${m[1]} declared twice`); declared[m[1]] = f;
}
assert.strictEqual(Object.keys(declared).length, 21, 'all 21 tools declared');
assert.notStrictEqual(declared.word_wizard_quest, declared.word_wizard_custom, 'Word Wizard Quest and Custom Word Wizard are distinct');

// Printable ids (catalog pattern) and filter ids (skill, type, season lists) all pass the sender's rules.
{
  const e = makeEnv({ pathname: '/printable-library.html', tool: 'printable_library', toolType: 'library' }); e.load();
  const lib = require('../printable-library-data.js');
  const S3 = e.window.LiteracyArcadeSite;
  for (const id of ['cvc-short-a-color-by-code', 'christmas-1', 'a']) assert.strictEqual(S3.event('printable_preview', { resource_id: id }), true, `resource id ${id}`);
  for (const bad of ['Has Space', 'UPPER', 'a/b', '', 'x'.repeat(80)]) assert.strictEqual(S3.event('printable_preview', { resource_id: bad }), false, `bad resource id ${bad}`);
  for (const [k, list] of [['skill', lib.PRINTABLE_LIBRARY_SKILLS], ['type', lib.PRINTABLE_LIBRARY_TYPES], ['season', lib.PRINTABLE_LIBRARY_THEMES]]) {
    assert.ok(list.length > 0, `${k} list readable`);
    for (const o of list) assert.strictEqual(S3.event('printable_filter', { filter_type: k, filter_value: o.id }), true, `${k} ${o.id} accepted`);
  }
  for (const v of ['free', 'plus']) assert.strictEqual(S3.event('printable_filter', { filter_type: 'access', filter_value: v }), true);
}

// ── 10. PR B hooks: shared modules and page placement ─────────────────────────
const asg = read('activity-save-guard.js'), pdg = read('plus-download-gate.js'), aug = read('assessment-use-guard.js'), rpg = read('report-print-gate.js');
for (const [n, src] of [['activity-save-guard', asg], ['plus-download-gate', pdg], ['assessment-use-guard', aug], ['report-print-gate', rpg]]) assert.ok(/pageEvent/.test(src), `${n} reports through the shared sender`);
assert.ok(/activity_save/.test(asg) && /activity_share/.test(asg) && /upgrade_prompt_view/.test(asg) && /upgrade_click/.test(asg), 'save/share/upgrade events in the save guard');
assert.ok(/!res\.data\.alreadyShared \|\| res\.data\.replaced/.test(asg), 'a renewed link is not counted as a new share');
assert.ok(/isRetry/.test(pdg) && /lesson_pdf_request/.test(pdg), 'PDF request counted once per click (not on the sign-in retry)');
assert.ok(/assessment_open/.test(aug) && /assessment_gate_shown/.test(aug), 'assessment open and gate events');
assert.ok(/assessment_open/.test(read('phonics-knowledge-check.html')), 'phonics check reports open');
for (const f of ['quick-letter-knowledge-check', 'quick-letter-sound-check', 'phonics-knowledge-check']) assert.ok(/pageEventOnce\('assessment_complete'\)/.test(read(f + '.html')), `${f}: completion`);
assert.ok(/pageEvent\('assessment_complete'\)/.test(read('orf-fluency-calculator.html')), 'ORF completion');
for (const f of ['read-and-race', 'magic-word-road', 'word-wizard-custom', 'robot-word-builder', 'sentence-spinner', 'comprehension-spinner', 'reading-word-spinner', 'vocabulary-flashcards', 'digital-reading-flashcards']) {
  assert.strictEqual((read(f + '.html').match(/pageEvent\('activity_create'\)/g) || []).length, 1, `${f}: one activity_create hook`);
}
const pc = read('phoneme-counter.html');
assert.ok(/lesson_generate/.test(pc) && /item_count_bucket/.test(pc) && /lesson_pdf_download/.test(pc), 'Phoneme Counter lesson events');
assert.ok(!/pageEvent\('lesson_generate'[^)]*words/.test(pc), 'no lesson content in lesson_generate');
const pl = read('printable-library.html');
for (const n of ['printable_filter', 'printable_preview', 'printable_download_request', 'printable_download_complete', 'printable_download_denied', 'printable_answer_key_request', 'printable_answer_key_complete', 'printable_answer_key_denied']) assert.ok(pl.includes(`'${n}'`), `library sends ${n}`);
assert.ok(!/purchase'/.test(SITE.replace(/state_purchase_click|external_purchase_click/g, '')), 'no purchase event');
const td = read('teacher-dashboard.html');
assert.strictEqual((td.match(/shareExistingActivity\([^)]*toolType/g) || []).length, 2, 'dashboard passes the activity type when sharing');

// Denial reasons map to the approved list.
{
  const src = read('printable-download.js').match(/export function downloadDenialReason[\s\S]*?\n}\n/)[0].replace('export ', '');
  const fn = vm.runInNewContext(src + ';downloadDenialReason');
  const approved = ['plus_required', 'limit', 'sign_in', 'unavailable', 'error'];
  for (const [code, want] of [['functions/permission-denied', 'plus_required'], ['functions/unauthenticated', 'sign_in'], ['functions/resource-exhausted', 'limit'],
    ['functions/aborted', 'limit'], ['functions/not-found', 'unavailable'], ['functions/internal', 'error'], [undefined, 'error']]) {
    assert.strictEqual(fn(code ? { code } : null), want, String(code)); assert.ok(approved.includes(fn(code ? { code } : null)));
  }
}


// ── 11. PR C: membership and marketing events ─────────────────────────────────
// Fake click target: matches only the selectors it is given.
const target = (...sel) => ({ closest: (q) => (sel.some((x) => q.includes(x)) ? { getAttribute: (n) => (n === 'data-la-external' ? 'letterbox_product' : null) } : null) });
const click = (e, t) => e.listeners.filter(([n]) => n === 'click').forEach(([, fn]) => fn({ target: t }));
{
  const e = makeEnv({ pathname: '/texas-efa.html', state: 'tx' }); e.load();
  click(e, target('educationfreedom.texas.gov'));
  click(e, target('[data-invoice-trigger]'));
  click(e, target('.wv-add'));
  click(e, target('nothing'));
  assert.deepStrictEqual(plain(events(e)).map(({ name, state_program, destination_type }) => [name, state_program, destination_type]),
    [['state_purchase_click', 'tx', 'portal'], ['state_purchase_click', 'tx', 'email_request'], ['state_purchase_click', 'tx', 'cart']], 'one event per click, program and destination only');
  const shop = makeEnv({ pathname: '/shop.html' }); shop.load();
  click(shop, target('[data-la-external]'));
  click(shop, target('[data-invoice-trigger]'));
  assert.deepStrictEqual(plain(events(shop)).map(({ name, destination_type }) => [name, destination_type]), [['external_purchase_click', 'letterbox_product']], 'shop: Letter Box only, no state event');
  for (const bad of ['tx ', 'XX', 'monthly']) { const b = makeEnv({ state: bad }); b.load(); click(b, target('[data-invoice-trigger]')); assert.strictEqual(events(b).length, 0, `invalid state ${bad}`); }
  for (const p of ['activity', 'la_share', 'share', 'shareId']) { const sh = makeEnv({ search: `?${p}=x`, state: 'tx' }); sh.load(); assert.strictEqual(sh.listeners.length, 0, `${p}: no listener`); }
  const lh = makeEnv({ hostname: 'localhost', state: 'tx' }); lh.load(); assert.strictEqual(lh.listeners.length, 0, 'non-production: no listener');
  const S4 = e.window.LiteracyArcadeSite;
  assert.strictEqual(S4.event('sign_up', { method: 'google' }), true);
  assert.strictEqual(S4.event('sign_up', { method: 'email_password', email: 'a@b.c' }), false, 'no email on sign_up');
  assert.strictEqual(S4.event('plan_select', { plan: 'plus_annual', price: '79' }), false, 'no prices');
  assert.strictEqual(S4.event('begin_checkout', { plan: 'plus_family_annual' }), true);
  assert.strictEqual(S4.event('begin_checkout', { plan: 'plus_annual', value: 79, currency: 'USD' }), false, 'no revenue');
  assert.strictEqual(S4.event('state_purchase_click', { state_program: 'ca', destination_type: 'cart' }), false, 'unknown state');
}
// Pages: the seven state pages declare their program; Texas portal links are all covered; shop link marked.
const STATE_PAGES = { 'texas-efa': 'tx', 'alabama-choose-act': 'al', 'arkansas-efa': 'ar', 'new-hampshire-efa': 'nh', 'south-carolina-estf': 'sc', 'west-virginia-hope-scholarship': 'wv', 'west-virginia-cart': 'wv' };
for (const [f, st] of Object.entries(STATE_PAGES)) assert.ok(read(f + '.html').includes(`<script src="site-analytics.js" data-la-state="${st}"></script>`), `${f}: ${st}`);
for (const f of ['alabama-choose-act', 'arkansas-efa', 'new-hampshire-efa', 'south-carolina-estf']) assert.ok(/data-invoice-trigger/.test(read(f + '.html')), `${f}: invoice triggers`);
assert.ok(/class="btn btn-primary wv-add"/.test(read('west-virginia-hope-scholarship.html')) && /id="checkoutBtn"/.test(read('west-virginia-cart.html')), 'WV cart controls');
assert.ok(/data-la-external="letterbox_product" href="https:\/\/buy\.stripe\.com\//.test(read('shop.html')), 'shop Letter Box link marked');
for (const f of pages) { if (!STATE_PAGES[f.replace('.html', '')] && f !== 'shop.html') assert.ok(!/data-la-state|data-la-external/.test(read(f)), `${f}: no stray purchase attributes`); }
// Checkout: every configured price maps to an approved plan; events fire at the right moments.
const su = read('stripe-upgrade.js');
for (const m of su.matchAll(/(price_[A-Za-z0-9]+): '(plus|family)'/g)) assert.ok(new RegExp(`${m[1]}: '(plus_annual|plus_monthly|plus_family_annual)'`).test(su), `price ${m[1]} has an analytics plan`);
for (const price of read('plus-subscriptions.html').match(/data-(?:test-)?price-id="price_[A-Za-z0-9]+"/g)) assert.ok(su.includes(price.split('"')[1]), `${price} mapped`);
assert.ok(/async function startCheckout\(button\) \{\n  trackPlan\('plan_select'/.test(su), 'plan_select on click');
assert.ok(/data\.url\) \{\n\s+unsubscribe\(\);\n\s+trackPlan\('begin_checkout', priceId\)/.test(su), 'begin_checkout only once Stripe returns the checkout URL');
assert.strictEqual((su.match(/trackPlan\('begin_checkout'/g) || []).length, 1);
assert.ok(!/purchase'/.test(su) && !/value:|currency|revenue/.test(su.replace(/\/\/.*$/gm, '')), 'no purchase or revenue in checkout code');
// Sign-up: new accounts only.
const au = read('literacy-arcade-auth.js');
assert.ok(/getAdditionalUserInfo\(result\)\?\.isNewUser\) trackSignUp\('google'\)/.test(au) && /isNewUser\) trackSignUp\('email_link'\)/.test(au), 'Google and email-link sign-up only when the account is new');
assert.ok(/createUserWithEmailAndPassword[\s\S]{0,80}trackSignUp\('email_password'\)/.test(au), 'email/password registration');
assert.strictEqual((au.match(/trackSignUp\('(google|email_password|email_link)'\)/g) || []).length, 3, 'sign_up carries only a literal method name');
assert.strictEqual((au.match(/trackSignUp\(/g) || []).length, 4, 'definition plus three call sites; ordinary sign-in never reports');

console.log('site-analytics: all checks passed');
