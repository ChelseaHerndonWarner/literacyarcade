// Focused check of the shared student-link analytics guard (no browser, no network, no analytics sent).
// Run: node tests/shared-link-guard.test.js
//
// Rule under test: on a shared student link (?activity=, ?la_share=, ?share=, ?shareId=) Google Analytics and
// Clarity are never loaded; ordinary visits to the same pages still load both. No student tracking is added.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const GUARD = read('shared-link-guard.js');
const OPTOUT = read('clarity-optout.js');
const PARAMS = ['activity', 'la_share', 'share', 'shareId'];
const GAMES = ['comprehension-spinner', 'digital-reading-flashcards', 'letterbox-lesson', 'magic-word-road', 'phoneme-counter',
  'read-and-race', 'reading-word-spinner', 'repeated-reading-raceway', 'repeatedreadingrockets', 'robot-word-builder',
  'sentence-spinner', 'spellbound', 'vocabulary-flashcards', 'word-forge', 'word-wizard-custom', 'word-wizard'];

// A fake browser that records every script element appended (what would hit the network) and the classes set.
function makeEnv(search, { optOut = false } = {}) {
  const appended = [];
  const classes = [];
  const first = { parentNode: { insertBefore: (el) => appended.push(el.src) } };
  const document = {
    head: { appendChild: (el) => appended.push(el.src) },
    documentElement: { classList: { add: (c) => classes.push(c) } },
    createElement: () => ({}),
    getElementsByTagName: () => [first],
    addEventListener() {}
  };
  const store = optOut ? { la_disable_clarity: '1' } : {};
  // Like a browser, the sandbox object IS the window: globals (LiteracyArcadeSharedLink, gtag) are window properties.
  const window = {
    location: { search },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem() {}, removeItem() {} },
    document,
    URLSearchParams: global.URLSearchParams,
    Date
  };
  window.window = window;
  const ctx = vm.createContext(window);
  return { ctx, window, appended, classes };
}
const hasGa = (a) => a.some((s) => /googletagmanager\.com\/gtag\/js\?id=G-CL8QW5CGB2/.test(s));
const hasClarity = (a) => a.some((s) => /clarity\.ms\/tag\/xc6rwdrkw5/.test(s));

// ── 1. The shared guard itself ───────────────────────────────────────────────
{
  const e = makeEnv('');
  vm.runInContext(GUARD, e.ctx);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(e.window.LiteracyArcadeSharedLink.params)), PARAMS, 'parameter list');
}
const sharedCases = PARAMS.flatMap((p) => [`?${p}=abc123`, `?x=1&${p}=abc123`, `?${p}`, `?${p}=abc#top`]);
const normalCases = ['', '?', '?utm_source=news', '?activity_x=1', '?myshare=1', '?shared=1', '?Activity=1', '?shareid=1', '?mode=share'];
for (const q of sharedCases) {
  const e = makeEnv(q);
  vm.runInContext(GUARD, e.ctx);
  assert.strictEqual(e.window.LiteracyArcadeSharedLink.isShared(), true, `shared: ${q}`);
}
for (const q of normalCases) {
  const e = makeEnv(q);
  vm.runInContext(GUARD, e.ctx);
  assert.strictEqual(e.window.LiteracyArcadeSharedLink.isShared(), false, `ordinary: ${q}`);
}

// ── 2. The real head scripts of all 16 game and activity pages ───────────────
function headScripts(html) {
  const head = html.slice(0, html.indexOf('<meta charset'));
  const out = [];
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/g;
  let m;
  while ((m = re.exec(head))) {
    const src = (m[1].match(/src="([^"]+)"/) || [])[1];
    out.push(src ? { src } : { code: m[2] });
  }
  return out;
}
function runPage(page, search, opts) {
  const e = makeEnv(search, opts);
  const files = { 'shared-link-guard.js': GUARD, 'clarity-optout.js': OPTOUT };
  for (const s of headScripts(read(page + '.html'))) {
    if (s.src) {
      assert.ok(files[s.src], `${page}: unexpected external head script ${s.src}`);
      vm.runInContext(files[s.src], e.ctx);
    } else if (s.code.trim()) {
      vm.runInContext(s.code, e.ctx);
    }
  }
  return e;
}
for (const page of GAMES) {
  for (const q of sharedCases) {
    const e = runPage(page, q);
    assert.strictEqual(e.appended.length, 0, `${page} ${q}: nothing may load on a shared link, got ${e.appended}`);
    assert.strictEqual(e.window.gtag, undefined, `${page} ${q}: gtag must not exist`);
    assert.ok(!e.window.dataLayer || e.window.dataLayer.length === 0, `${page} ${q}: dataLayer must stay empty`);
  }
  for (const q of ['', '?utm_source=news']) {
    const e = runPage(page, q);
    assert.ok(hasGa(e.appended) && hasClarity(e.appended), `${page} ${q}: ordinary visit must load GA and Clarity`);
    assert.strictEqual(e.window.dataLayer.length, 2, `${page}: gtag js + config`);
  }
  const optedOut = runPage(page, '', { optOut: true });
  assert.ok(hasGa(optedOut.appended) && !hasClarity(optedOut.appended), `${page}: Clarity opt-out still honored`);
}

// Shared-student layout hook on the two flashcard pages is unchanged (activity only, no analytics involved).
for (const page of ['digital-reading-flashcards', 'vocabulary-flashcards']) {
  assert.deepStrictEqual(runPage(page, '?activity=abc').classes, ['shared-student-mode'], page);
  assert.deepStrictEqual(runPage(page, '').classes, [], page);
}

// ── 3. Static wiring of the 16 pages ─────────────────────────────────────────
for (const page of GAMES) {
  const html = read(page + '.html');
  assert.ok(!/googletagmanager\.com\/gtag\/js/.test(html), `${page}: no static Google tag`);
  assert.ok(!/clarity\.ms\/tag/.test(html), `${page}: no static Clarity snippet`);
  assert.ok(!/gtag\('config'/.test(html), `${page}: no direct gtag config`);
  const iGuard = html.indexOf('<script src="shared-link-guard.js"></script>');
  const iGa = html.indexOf("LiteracyArcadeSharedLink.loadGoogleTag('G-CL8QW5CGB2')");
  const iOpt = html.indexOf('<script src="clarity-optout.js"></script>');
  const iClar = html.indexOf("LiteracyArcadeSharedLink.loadClarity('xc6rwdrkw5')");
  assert.ok(iGuard > -1 && iGuard < iGa && iGa < iOpt && iOpt < iClar, `${page}: guard, GA, opt-out, Clarity in that order`);
  assert.strictEqual(html.split('shared-link-guard.js').length - 1, 2, `${page}: guard referenced once (plus its comment)`);
}

// Adult-facing pages keep their ordinary tags (popularity measurement preserved) and are not guarded.
for (const page of ['index', 'assessments', 'build-and-play', 'fluency', 'shop', 'teacher-tools', 'plus-subscriptions', 'teacher-dashboard']) {
  const html = read(page + '.html');
  assert.ok(/googletagmanager\.com\/gtag\/js\?id=G-CL8QW5CGB2/.test(html) && /clarity\.ms\/tag\//.test(html), `${page}: tags kept`);
  assert.ok(!/shared-link-guard/.test(html), `${page}: not wired to the shared-link guard`);
}

// ── 4. One parameter list everywhere ─────────────────────────────────────────
const popup = read('plus-popup.js').match(/\[('activity'[^\]]*)\]\.some/);
assert.ok(popup, 'plus-popup.js list found');
assert.deepStrictEqual(popup[1].split(',').map((s) => s.trim().replace(/'/g, '')), PARAMS, 'plus-popup.js list matches');
const fb = read('firebase-config.js');
assert.deepStrictEqual(fb.match(/SHARED_LINK_PARAMS = \[([^\]]+)\]/)[1].split(',').map((s) => s.trim().replace(/'/g, '')), PARAMS, 'firebase-config fallback list matches');
assert.ok(/window\.LiteracyArcadeSharedLink\s*\?\s*window\.LiteracyArcadeSharedLink\.isShared\(\)/.test(fb), 'firebase-config uses the shared guard when present');
assert.ok(/const analytics = isSharedActivityMode \? null : getAnalytics\(app\)/.test(fb), 'Firebase Analytics skipped on shared links');

// ── 5. firebase-config logic, both paths (analytics must not initialize on shared links) ──
function firebaseDecision(search, withGuard) {
  const code = fb.slice(fb.indexOf('const SHARED_LINK_PARAMS'), fb.indexOf('// Export services'))
    .replace('const analytics = isSharedActivityMode ? null : getAnalytics(app);', 'result = isSharedActivityMode ? "skipped" : getAnalytics(app);');
  let result = 'unset';
  const e = makeEnv(search);
  if (withGuard) vm.runInContext(GUARD, e.ctx);
  e.ctx.getAnalytics = () => 'initialized';
  e.ctx.URLSearchParams = global.URLSearchParams;
  e.ctx.app = {};
  vm.runInContext(code.replace(/const /g, 'var ') + ';this.__r = result;', e.ctx);
  return e.ctx.__r;
}
for (const withGuard of [true, false]) {
  for (const q of sharedCases) assert.strictEqual(firebaseDecision(q, withGuard), 'skipped', `firebase ${withGuard} ${q}`);
  for (const q of ['', '?utm_source=news']) assert.strictEqual(firebaseDecision(q, withGuard), 'initialized', `firebase ${withGuard} ${q}`);
}

// ── 6. If the guard file fails to load, the page calls do nothing (fail closed) ──
{
  const e = makeEnv('');
  const calls = headScripts(read('word-wizard.html')).filter((s) => s.code).map((s) => s.code);
  for (const c of calls) vm.runInContext(c, e.ctx);
  assert.strictEqual(e.appended.length, 0, 'missing guard script: no analytics');
}

console.log('shared-link-guard: all checks passed');
