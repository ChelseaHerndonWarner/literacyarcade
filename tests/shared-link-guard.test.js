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
const SITE = read('site-analytics.js');
const PARAMS = ['activity', 'la_share', 'share', 'shareId'];
const GAMES = ['comprehension-spinner', 'digital-reading-flashcards', 'letterbox-lesson', 'magic-word-road', 'phoneme-counter',
  'read-and-race', 'reading-word-spinner', 'repeated-reading-raceway', 'repeatedreadingrockets', 'robot-word-builder',
  'sentence-spinner', 'spellbound', 'vocabulary-flashcards', 'word-forge', 'word-wizard-custom', 'word-wizard'];

// A fake browser that records every script element appended (what would hit the network) and the classes set.
function makeEnv(search, { optOut = false, hostname = 'literacyarcade.com' } = {}) {
  const appended = [];
  const classes = [];
  const first = { parentNode: { insertBefore: (el) => appended.push(el.src) } };
  const document = {
    referrer: '',
    head: { appendChild: (el) => appended.push(el.src) },
    documentElement: { classList: { add: (c) => classes.push(c) } },
    createElement: () => ({}),
    getElementsByTagName: () => [first],
    addEventListener() {}
  };
  const store = optOut ? { la_disable_clarity: '1' } : {};
  // Like a browser, the sandbox object IS the window: globals (LiteracyArcadeSharedLink, gtag) are window properties.
  const window = {
    location: { search, hostname, href: 'https://' + hostname + '/page.html' + search },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem() {}, removeItem() {} },
    document,
    URLSearchParams: global.URLSearchParams,
    URL: global.URL,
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
  const files = { 'shared-link-guard.js': GUARD, 'site-analytics.js': SITE, 'clarity-optout.js': OPTOUT };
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

// ── 3. Static wiring ─────────────────────────────────────────────────────────
for (const page of GAMES) {
  const html = read(page + '.html');
  assert.ok(!/googletagmanager\.com\/gtag\/js/.test(html), `${page}: no static Google tag`);
  assert.ok(!/clarity\.ms\/tag/.test(html), `${page}: no static Clarity snippet`);
  assert.ok(!/gtag\('config'/.test(html), `${page}: no direct gtag config`);
  const iGuard = html.indexOf('<script src="shared-link-guard.js"></script>');
  const iGa = html.indexOf('<script src="site-analytics.js"></script>');
  const iOpt = html.indexOf('<script src="clarity-optout.js"></script>');
  const iClar = html.indexOf("LiteracyArcadeSharedLink.loadClarity('xc6rwdrkw5')");
  assert.ok(iGuard > -1 && iGuard < iGa && iGa < iOpt && iOpt < iClar, `${page}: guard, GA, opt-out, Clarity in that order`);
  assert.strictEqual(html.split('<script src="site-analytics.js"></script>').length - 1, 1, `${page}: one analytics loader`);
}
// Adult-facing pages keep ordinary measurement: guard + loader (no static Google tag), Clarity snippet unchanged.
for (const page of ['index', 'assessments', 'build-and-play', 'fluency', 'shop', 'teacher-tools', 'plus-subscriptions', 'teacher-dashboard']) {
  const html = read(page + '.html');
  assert.ok(!/googletagmanager\.com\/gtag\/js/.test(html), `${page}: no static Google tag`);
  assert.ok(html.indexOf('shared-link-guard.js') < html.indexOf('site-analytics.js'), `${page}: guard before loader`);
  assert.ok(/clarity\.ms\/tag\//.test(html), `${page}: Clarity snippet kept`);
}

// ── 4. One parameter list everywhere ─────────────────────────────────────────
const popup = read('plus-popup.js').match(/\[('activity'[^\]]*)\]\.some/);
assert.ok(popup, 'plus-popup.js list found');
assert.deepStrictEqual(popup[1].split(',').map((s) => s.trim().replace(/'/g, '')), PARAMS, 'plus-popup.js list matches');
const fb = read('firebase-config.js');
assert.ok(!/getAnalytics|firebase-analytics/.test(fb.replace(/\/\/.*$/gm, '')), 'Firebase Analytics is no longer initialised');

// ── 6. If the guard file fails to load, the page calls do nothing (fail closed) ──
{
  const e = makeEnv('');
  for (const s of headScripts(read('word-wizard.html'))) {
    if (s.src === 'site-analytics.js') vm.runInContext(SITE, e.ctx);
    else if (s.code && s.code.trim()) vm.runInContext(s.code, e.ctx);
  }
  assert.strictEqual(e.appended.length, 0, 'missing guard script: no analytics');
}

console.log('shared-link-guard: all checks passed');
