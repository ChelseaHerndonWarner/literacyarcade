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
assert.strictEqual(card('a-b', { ...good, pages: 2 }).pages, 2);
for (const pages of [undefined, 0, 21, 1.5, '2', null]) assert.strictEqual(card('a-b', { ...good, pages }).pages, 1, String(pages));
assert.strictEqual(card('a-b', { ...good, skillArea: 'parts-of-speech', type: 'silly-story' }).type, 'silly-story');
assert.strictEqual(card('a-b', { ...good, skillArea: 'parts-of-speech' }).skillArea, 'parts-of-speech');
// Roots & Reading: new skill area and type, grade and answer-key fields. Entries without them display as before.
const roots = card('roots-and-reading-werner', { ...good, skillArea: 'morphology', type: 'roots-reading', theme: 'none', access: 'plus', pages: 2, grade: 4, hasAnswerKey: true });
assert.deepStrictEqual([roots.skillArea, roots.type, roots.plan, roots.grade, roots.hasAnswerKey, roots.pages], ['morphology', 'roots-reading', 'plus', 4, true, 2]);
assert.deepStrictEqual([good.grade, card('winter-ow', good).grade, card('winter-ow', good).hasAnswerKey], [undefined, null, false]);
for (const grade of [undefined, 0, 13, 3.5, '4', null, NaN, -1]) assert.strictEqual(card('a-b', { ...good, grade }).grade, null, String(grade));
for (const grade of [1, 3, 4, 12]) assert.strictEqual(card('a-b', { ...good, grade }).grade, grade);
for (const hasAnswerKey of [undefined, false, 'true', 1, null, {}]) assert.strictEqual(card('a-b', { ...good, hasAnswerKey }).hasAnswerKey, false, String(hasAnswerKey));
// The card never carries a path or URL for a key (nothing but a flag reaches the page).
assert(!JSON.stringify(roots).includes('printable-keys') && !('answerKey' in roots) && !('keyPdf' in roots));
const { PRINTABLE_LIBRARY_SKILLS: S, PRINTABLE_LIBRARY_TYPES: T } = require('../printable-library-data.js');
assert.strictEqual(S.find((x) => x.id === 'morphology').label, 'Morphology & Word Study');
assert.strictEqual(T.find((x) => x.id === 'roots-reading').label, 'Roots & Reading');
assert.strictEqual(new Set(S.map((x) => x.id)).size, S.length); assert.strictEqual(new Set(T.map((x) => x.id)).size, T.length);
console.log('printable catalog: all checks passed');
