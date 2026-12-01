// Focused check of plus-popup.js (no browser, no network): when does the promo open?
// Run: node tests/plus-popup.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'plus-popup.js'), 'utf8');

function run({ search = '', store = {} }) {
  const timers = []; const opened = [];
  const el = () => ({ hidden: true, classList: { add() { opened.push('open'); }, remove() {} }, addEventListener() {}, removeEventListener() {}, focus() {}, setAttribute() {}, removeAttribute() {}, offsetHeight: 0 });
  const nodes = { plusPopupBackdrop: el(), plusPopup: el(), plusPopupClose: el(), plusPopupSecondary: el(), plusPopupCta: el() };
  const listeners = {};
  const window = {
    location: { search }, laPromoPopupShownThisView: false,
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    addEventListener: (n, f) => { listeners[n] = f; }, setTimeout: (f) => timers.push(f),
  };
  const document = { getElementById: (id) => nodes[id], querySelector: () => null, addEventListener() {}, removeEventListener() {}, activeElement: null };
  const ctx = vm.createContext({ window, document, URLSearchParams, setTimeout: window.setTimeout, clearTimeout() {}, Promise, Date, parseInt, isNaN, String, gtag: undefined, HTMLElement: function () {} });
  ctx.HTMLElement.prototype = {};
  vm.runInContext(SRC, ctx);
  listeners.load && listeners.load();
  return { scheduled: timers.length, opened, store, fire: async () => { for (const f of timers.splice(0)) await f(); await new Promise((r) => setImmediate(r)); await new Promise((r) => setTimeout(r, 50)); } };
}
(async () => {
  let r = run({});
  assert.strictEqual(r.scheduled, 1, 'ordinary visitor: popup is scheduled'); await r.fire();
  for (const search of ['?activity=abc123', '?la_share=xyz', '?share=a', '?shareId=b', '?foo=1&activity=abc']) {
    r = run({ search }); assert.strictEqual(r.scheduled, 0, `student link ${search}: never scheduled`);
  }
  r = run({ store: { laPlusMemberUntil: String(Date.now() + 1e6) } }); assert.strictEqual(r.scheduled, 1, 'no browser-wide member memory: eligibility is decided per signed-in account');
  r = run({ store: { laPlusPopupSuppressUntil: String(Date.now() + 1e6) } }); assert.strictEqual(r.scheduled, 0, 'dismissed within 7 days: unchanged');
  console.log('plus-popup: all checks passed');
})().catch((e) => { console.error(e); process.exit(1); });
