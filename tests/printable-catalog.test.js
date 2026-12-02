// Light check of how the Library page turns catalog entries into cards. Run: node tests/printable-catalog.test.js
const assert = require('assert');
const { printableFromCatalog: card } = require('../printable-library-data.js');
const good = { title: 'Winter Color by Sound', subtitle: 'Two Sounds of OW', skill: 'ow', skillArea: 'vowel-teams', type: 'color-by-sound', theme: ['winter', 'christmas'], access: 'free', published: true, description: 'd', searchTerms: ['ow'] };
assert.strictEqual(card('winter-ow', good).plan, 'free');
for (const access of [undefined, 'plus', 'Free', 'public', 5]) assert.strictEqual(card('winter-ow', { ...good, access }).plan, 'plus', String(access));
assert.strictEqual(card('winter-ow', { ...good, published: false }), null);
assert.strictEqual(card('winter-ow', { ...good, published: 'true' }), null);
assert.strictEqual(card('winter-ow', { ...good, disabled: true }), null);
assert.strictEqual(card('Bad_ID', good), null); assert.strictEqual(card('a', null), null); assert.strictEqual(card('a', { ...good, title: '' }), null);
const r = card('winter-ow', { ...good, thumbnail: 'https://evil.example/x.png', preview: '../../secret.png', pdf: 'x.pdf' });
assert.deepStrictEqual([r.thumbnail, r.preview], ['images/printables/winter-ow-thumb.png', 'images/printables/winter-ow-preview.png']);
assert(!('pdf' in r)); assert.strictEqual(r.isSample, false);
assert.deepStrictEqual(card('a-b', { ...good, theme: ['nonsense'], skillArea: 'nope', type: 'nope' }).theme, 'none');
assert.strictEqual(card('a-b', { ...good, title: 'x'.repeat(500) }).title.length, 120);
console.log('printable catalog: all checks passed');
