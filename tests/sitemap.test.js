// Focused check of sitemap.xml against the pages it lists (no network).
// Run: node tests/sitemap.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const xml = read('sitemap.xml');
const ORIGIN = 'https://literacyarcade.com/';

// Structure: a plain <urlset> of <url> entries with <loc> and an optional <lastmod> only.
assert.ok(/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">[\s\S]*<\/urlset>\s*$/.test(xml), 'urlset wrapper');
const entries = xml.match(/<url>[\s\S]*?<\/url>/g) || [];
assert.strictEqual(entries.length, (xml.match(/<url>/g) || []).length, 'every <url> is closed');
assert.ok(entries.length > 30, 'entries present');
assert.ok(!/changefreq|priority/.test(xml), 'changefreq and priority removed');
const locs = [];
for (const e of entries) {
  assert.ok(/^<url><loc>[^<]+<\/loc>(<lastmod>[^<]+<\/lastmod>)?<\/url>$/.test(e), `entry shape: ${e}`);
  const loc = e.match(/<loc>([^<]+)<\/loc>/)[1];
  const mod = (e.match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1];
  if (mod) {
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(mod) && !Number.isNaN(Date.parse(mod)), `lastmod format: ${loc}`);
    assert.ok(Date.parse(mod) <= Date.now() + 86400000, `lastmod not in the future: ${loc}`);
  }
  locs.push(loc);
}
assert.strictEqual(new Set(locs).size, locs.length, 'no duplicate URLs');

// URL consistency: every URL is a real page on the canonical origin and agrees with the page's own canonical and robots tags.
for (const loc of locs) {
  assert.ok(loc.startsWith(ORIGIN) && !/[?#]/.test(loc), `canonical origin, no query: ${loc}`);
  const file = loc.slice(ORIGIN.length) || 'index.html';
  assert.ok(fs.existsSync(path.join(ROOT, file)), `file exists: ${file}`);
  const html = read(file);
  const canonical = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1];
  assert.strictEqual(canonical, loc, `${file}: canonical matches the sitemap URL`);
  const robots = (html.match(/<meta name="robots" content="([^"]*)"/) || [])[1] || '';
  assert.ok(!/noindex/i.test(robots), `${file}: listed pages must be indexable`);
  assert.ok(!/http-equiv="refresh"/i.test(html), `${file}: no redirect stubs in the sitemap`);
}

// The Printable Library is listed, indexable and canonical; the shop has its canonical.
assert.ok(locs.includes(ORIGIN + 'printable-library.html'), 'Printable Library listed');
assert.ok(/<link rel="canonical" href="https:\/\/literacyarcade\.com\/shop\.html"/.test(read('shop.html')), 'shop canonical');

// Deliberately excluded pages stay out, and keep their own protections.
const OUT = ['esa-curriculum-fair.html', 'teacher-dashboard.html', 'teacher-login.html', 'west-virginia-cart.html', 'word-wizard-custom.html',
  'privacy.html', 'texas-tefa.html', 'google7ecca33871b49060.html'];
for (const f of OUT) assert.ok(!locs.includes(ORIGIN + f), `${f} stays out of the sitemap`);
for (const f of ['teacher-dashboard.html', 'teacher-login.html', 'west-virginia-cart.html', 'word-wizard-custom.html']) {
  assert.ok(/<meta name="robots" content="[^"]*noindex/i.test(read(f)), `${f} stays noindex`);
}
assert.ok(!locs.some((l) => /activity=|la_share=|share=|shareId=/.test(l)), 'no shared student links');

// robots.txt does not block the site and names the sitemap.
const robots = read('robots.txt');
assert.ok(/Sitemap: https:\/\/literacyarcade\.com\/sitemap\.xml/.test(robots) && !/^Disallow:\s*\/\s*$/m.test(robots), 'robots.txt');

console.log('sitemap: all checks passed');
