// Focused check of site-announcement.js (no browser, no network, no analytics sent).
// Run: node tests/site-announcement.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'site-announcement.js'), 'utf8');

function run({ page = 'home', store = {}, header = true, main = true, gtag = true, brokenStorage = false, src = SRC } = {}) {
  const events = [];
  const mounted = [];
  const children = {};
  const listeners = {};
  const makeChild = (sel) => ({ addEventListener(ev, fn) { listeners[sel + ':' + ev] = fn; } });
  const banner = {
    className: '', attrs: {}, innerHTML: '', removed: false,
    setAttribute(k, v) { this.attrs[k] = v; },
    querySelector(sel) { return children[sel] || (children[sel] = makeChild(sel)); },
    remove() { this.removed = true; }
  };
  const doc = {
    readyState: 'complete',
    currentScript: { getAttribute: (k) => (k === 'data-la-promo' ? page : null) },
    createElement: () => banner,
    querySelector(sel) {
      if (sel === '.la-announcement') return mounted.length ? banner : null;
      if (sel === 'body > header') return header ? { insertAdjacentElement(where) { mounted.push('header:' + where); } } : null;
      if (sel === 'main') return main ? { firstChild: {}, insertBefore() { mounted.push('main'); } } : null;
      return null;
    },
    addEventListener() {}
  };
  const storage = brokenStorage
    ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
    : { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } };
  const window = { localStorage: storage };
  if (gtag) window.gtag = (kind, name, params) => events.push({ kind, name, params });
  vm.runInNewContext(src, { window, document: doc });
  return { banner, mounted, events, listeners, store };
}

// 1. Mounts for a signed-out/any visitor on a normal page, after the header, and fires one view event.
let r = run({ page: 'shop' });
assert.deepStrictEqual(r.mounted, ['header:afterend']);
assert.strictEqual(r.events.length, 1);
assert.strictEqual(r.events[0].name, 'printable_banner_view');
// (JSON compare: objects built inside the vm sandbox have a different prototype than ones built here.)
assert.strictEqual(JSON.stringify(r.events[0].params), JSON.stringify({ promo_name: 'printable_library', banner_location: 'shop' }));
assert(r.banner.innerHTML.includes('New! Printable Library for Plus and Plus Family Members!'), 'heading');
assert(r.banner.innerHTML.includes('Explore printable literacy resources by skill, activity type, and season.'), 'description');
assert(r.banner.innerHTML.includes('>Explore Printables</a>'), 'button label');
assert(r.banner.innerHTML.includes('href="printable-library.html"'), 'link');
assert(r.banner.innerHTML.includes('data-clarity-promo="printable_library_shop"'), 'clarity tag carries the page');

// 2. Dashboard mounts as a card inside <main>.
r = run({ page: 'dashboard' });
assert.deepStrictEqual(r.mounted, ['main']);
assert(r.banner.className.includes('la-announcement--card'));
assert(r.banner.innerHTML.includes('printable_library_dashboard'));
assert.strictEqual(r.events[0].params.banner_location, 'dashboard');

// 3. Every one of the eight pages mounts and reports its own page name.
for (const p of ['home', 'dashboard', 'assessments', 'build_and_play', 'fluency', 'plus_subscriptions', 'shop', 'teacher_tools']) {
  r = run({ page: p });
  assert.strictEqual(r.mounted.length, 1, p + ' mounts');
  assert.strictEqual(r.events[0].params.banner_location, p);
}

// 4. No membership gating: stored plan or account values change nothing.
for (const store of [{}, { plan: 'free' }, { plan: 'plus' }, { plan: 'family' }, { laPlusMember: '1' }]) {
  assert.strictEqual(run({ page: 'home', store }).mounted.length, 1, JSON.stringify(store));
}

// 5. Existing Printable Library dismissal is honoured; the old Phonics dismissal is not.
assert.strictEqual(run({ store: { laPrintableLibraryBannerDismissedV1: '1' } }).mounted.length, 0);
assert.strictEqual(run({ store: { literacyArcadeWhatsNewPhonicsCheckDismissedV1: '1' } }).mounted.length, 1);

// 6. Dismiss persists, removes the banner and fires the dismiss event with the page; click fires the click event.
r = run({ page: 'fluency' });
r.listeners['.la-announcement__dismiss:click']();
assert.strictEqual(r.store.laPrintableLibraryBannerDismissedV1, '1');
assert(r.banner.removed);
assert.strictEqual(r.events[r.events.length - 1].name, 'printable_banner_dismiss');
assert.strictEqual(r.events[r.events.length - 1].params.banner_location, 'fluency');
r = run({ page: 'fluency' });
r.listeners['.la-announcement__cta:click']();
assert.strictEqual(r.events[r.events.length - 1].name, 'printable_banner_click');
assert.strictEqual(run({ page: 'fluency', store: r.store }).mounted.length, 1, 'click alone does not dismiss');

// 7. Safe failures: missing header/main, unknown page value, blocked storage, no gtag.
assert.strictEqual(run({ page: 'shop', header: false }).events.length, 0);
assert.strictEqual(run({ page: 'dashboard', main: false }).events.length, 0);
assert.strictEqual(run({ page: 'Bad Page' }).mounted.length, 0);
assert.strictEqual(run({ page: null }).mounted.length, 0);
assert.strictEqual(run({ brokenStorage: true }).mounted.length, 1);
assert.strictEqual(run({ gtag: false }).mounted.length, 1);

// 8. A future campaign with its own id, event prefix and dismissal key never mixes with Printable Library.
const future = SRC
  .replace("id: 'printable_library'", "id: 'esa_fair'")
  .replace("eventPrefix: 'printable_banner'", "eventPrefix: 'esa_fair_banner'")
  .replace("dismissKey: 'laPrintableLibraryBannerDismissedV1'", "dismissKey: 'laEsaFairBannerDismissedV1'");
assert.notStrictEqual(future, SRC);
r = run({ page: 'home', src: future, store: { laPrintableLibraryBannerDismissedV1: '1' } });
assert.strictEqual(r.mounted.length, 1, 'old campaign dismissal does not hide the new one');
assert.strictEqual(r.events[0].name, 'esa_fair_banner_view');
assert.strictEqual(r.events[0].params.promo_name, 'esa_fair');
assert(r.banner.innerHTML.includes('data-clarity-promo="esa_fair_home"'));
assert.strictEqual(run({ src: future, store: { laEsaFairBannerDismissedV1: '1' } }).mounted.length, 0);

// 9. Pages: exactly the eight approved pages load it, with the right page value; old banner is gone everywhere;
//    games, the Printable Library page and student-facing pages never load it.
const expected = {
  'index.html': 'home', 'teacher-dashboard.html': 'dashboard', 'assessments.html': 'assessments',
  'build-and-play.html': 'build_and_play', 'fluency.html': 'fluency', 'plus-subscriptions.html': 'plus_subscriptions',
  'shop.html': 'shop', 'teacher-tools.html': 'teacher_tools'
};
const loaders = {};
for (const f of fs.readdirSync(ROOT).filter((n) => n.endsWith('.html'))) {
  const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
  assert(!/whats-new-banner|printable-library-promo|la-whats-new/.test(html), f + ' still references an old banner');
  const m = html.match(/<script defer src="site-announcement\.js" data-la-promo="([a-z_]+)"><\/script>/);
  if (m) loaders[f] = m[1];
  assert.strictEqual(/site-announcement\.css/.test(html), !!m, f + ': css and script must go together');
}
assert.deepStrictEqual(loaders, expected);
for (const gone of ['whats-new-banner.js', 'whats-new-banner.css', 'printable-library-promo.js', 'printable-library-promo.css']) {
  assert(!fs.existsSync(path.join(ROOT, gone)), gone + ' should be removed');
}

console.log('site-announcement: all checks passed');
