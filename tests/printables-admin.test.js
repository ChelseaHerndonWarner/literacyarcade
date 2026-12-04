// Light checks of tools/printables/printables.js (no Firebase, no network, temp folder only).
// Run: node tests/printables-admin.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, UserError } = require('../tools/printables/printables.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'printables-admin-'));
fs.mkdirSync(path.join(root, 'images', 'printables'), { recursive: true });
const zlib = require('zlib');
// Writes a real 8-bit RGB PNG: 'plus' = white page with a central box and a diagonal grey watermark across the margins,
// 'free' = white page with a central box only (clean margins).
const png = (name, w, h, style) => {
  const raw = Buffer.alloc((w * 3 + 1) * h, 255);
  for (let y = 0; y < h; y += 1) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x += 1) {
      const i = y * (w * 3 + 1) + 1 + x * 3; let v = 255;
      if (x > w * 0.2 && x < w * 0.8 && y > h * 0.2 && y < h * 0.8 && ((x + y) % 7 === 0)) v = 20; // page content
      if (style === 'plus' && (x + y) % 40 < 4) v = 200; // diagonal watermark strokes across everything, margins included
      raw[i] = raw[i + 1] = raw[i + 2] = v;
    }
  }
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32 ? zlib.crc32(Buffer.concat([Buffer.from(type), data])) : 0, 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(path.join(root, 'images', 'printables', name), Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
};

const store = new Map(); const logs = [];
const fakeDb = {
  collection: () => ({ get: async () => ({ forEach: (fn) => [...store].filter(([k]) => k.startsWith('printables/')).forEach(([k, v]) => fn({ id: k.split('/')[1], data: () => v })) }) }),
  doc: (p) => ({
    get: async () => ({ exists: store.has(p), data: () => store.get(p) }),
    create: async (d) => { assert(!store.has(p)); store.set(p, d); }, update: async (d) => store.set(p, { ...store.get(p), ...d }),
    set: async (d, o) => store.set(p, o?.merge ? { ...store.get(p), ...d } : d), delete: async () => store.delete(p),
  }),
};
const neverDb = new Proxy({}, { get: () => assert.fail('a dry run must not touch the database') });
const crypto = require('crypto');
const PDF = path.join(root, 'Winter_Test_student.pdf'); fs.writeFileSync(PDF, '%PDF-1.7 test worksheet');
const MD5 = crypto.createHash('md5').update(fs.readFileSync(PDF)).digest('base64');
let uploaded = { exists: true, size: 22, md5Hash: MD5 };
const ctx = (extra = {}) => ({ root, log: (m) => logs.push(m), env: {}, bucketInfo: async () => uploaded, ...extra });
const rejects = async (promise, pattern) => { try { await promise; } catch (e) { assert(e instanceof UserError, e.stack); assert.match(e.message, pattern); return; } assert.fail('expected an error ' + pattern); };
let passed = 0; const test = async (name, fn) => { logs.length = 0; await fn(); passed += 1; console.log('  ok  ' + name); };
const ADD = ['add', 'winter-sort-ow', '--title', 'Winter Sort', '--skill-area', 'vowel-teams', '--skill', 'ow words', '--type', 'word-sort', '--theme', 'winter,christmas', '--access', 'plus', '--description', 'Sort words.', '--search', 'ow, snow'];

(async () => {
  await test('every command is a dry run by default: nothing is read or written', async () => {
    for (const argv of [ADD, ['set-access', 'a-b', 'free'], ['publish', 'a-b'], ['unpublish', 'a-b'], ['disable', 'a-b'], ['enable', 'a-b'], ['limits', '--free', '10', '--paid', '100'], ['internal', 'add', 'A'.repeat(28)], ['internal', 'remove', 'A'.repeat(28)]]) {
      logs.length = 0; const r = await run(argv, ctx({ db: neverDb })); assert.strictEqual(r.applied, false); assert(logs.some((l) => l.startsWith('DRY RUN')), argv[0]);
    }
  });
  await test('add creates an UNPUBLISHED entry with the right fields', async () => {
    const r = await run(ADD, ctx({ db: neverDb })); const d = r.ops[0].data;
    assert.deepStrictEqual([r.ops[0].op, r.ops[0].path, d.published, d.disabled, d.access, d.theme, d.searchTerms], ['create', 'printables/winter-sort-ow', false, false, 'plus', ['winter', 'christmas'], ['ow', 'snow']]);
  });
  await test('bad input is refused with a clear message', async () => {
    await rejects(run(['add', 'Bad_ID'], ctx()), /lower-case/);
    await rejects(run(['add', 'winter-answer-key'], ctx()), /answer/);
    await rejects(run(['add', 'x-y', '--access', 'gold'], ctx()), /free" or "plus/);
    await rejects(run(ADD.map((v) => (v === 'vowel-teams' ? 'nonsense' : v)), ctx()), /skill-area must use ids/);
    await rejects(run(['set-access', 'a-b', 'Plus'], ctx()), /exactly/);
    for (const bad of ['0', '-1', '1.5', 'abc', '10001']) await rejects(run(['limits', '--free', bad], ctx()), /whole number/);
    await rejects(run(['limits'], ctx()), /--free and\/or --paid/);
    await rejects(run(['internal', 'add', 'short'], ctx()), /user ID/);
    await rejects(run(['unknown'], ctx()), /unknown command/);
  });
  await test('applying needs credentials intent: refused for the real project without the confirmation variable', async () => {
    await rejects(run([...ADD, '--apply'], ctx({ db: fakeDb })), /refusing: this would use the real/);
    await rejects(run([...ADD, '--apply'], ctx({ db: fakeDb, env: { LA_CONFIRM_PRODUCTION: 'something-else' } })), /refusing/);
    assert.strictEqual(store.size, 0);
  });
  const emu = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' };
  await test('apply works (against a fake database): add, then it will not overwrite', async () => {
    await run([...ADD, '--apply'], ctx({ db: fakeDb, env: emu }));
    assert.strictEqual(store.get('printables/winter-sort-ow').published, false);
    await rejects(run([...ADD, '--apply'], ctx({ db: fakeDb, env: emu })), /already exists/);
  });
  await test('publish is refused until the preview images match the access (Plus: 600x776 and 300x388)', async () => {
    await rejects(run(['publish', 'winter-sort-ow', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu })), /missing images\/printables\/winter-sort-ow-thumb\.png/);
    png('winter-sort-ow-thumb.png', 425, 550, 'free'); png('winter-sort-ow-preview.png', 850, 1100, 'free'); // complete Free-size images
    await rejects(run(['publish', 'winter-sort-ow', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu })), /must be 300x388[\s\S]*must be 600x776/);
    png('winter-sort-ow-thumb.png', 300, 388, 'free'); png('winter-sort-ow-preview.png', 600, 776, 'free'); // right size but NO watermark
    await rejects(run(['publish', 'winter-sort-ow', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu })), /does not show the "Literacy Arcade - Preview" watermark/);
    png('winter-sort-ow-thumb.png', 300, 388, 'plus'); png('winter-sort-ow-preview.png', 600, 776, 'plus');
    await run(['publish', 'winter-sort-ow', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu }));
    assert.deepStrictEqual([store.get('printables/winter-sort-ow').published, store.get('printables/winter-sort-ow').disabled], [true, false]);
  });
  await test('a Free worksheet needs the complete-page images; Free to Plus needs the watermarked ones first', async () => {
    store.set('printables/free-one', { title: 'Free One', skillArea: 'cvc', skill: 'x', type: 'word-sort', description: 'd', access: 'free', published: false });
    png('free-one-thumb.png', 300, 388, 'plus'); png('free-one-preview.png', 600, 776, 'plus');
    await rejects(run(['publish', 'free-one', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu })), /must be 425x550/);
    png('free-one-thumb.png', 425, 550, 'plus'); png('free-one-preview.png', 850, 1100, 'plus'); // right size but WATERMARKED
    await rejects(run(['publish', 'free-one', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu })), /has a watermark or marks in the margins/);
    png('free-one-thumb.png', 425, 550, 'free'); png('free-one-preview.png', 850, 1100, 'free');
    await run(['publish', 'free-one', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu }));
    await rejects(run(['set-access', 'free-one', 'plus', '--apply'], ctx({ db: fakeDb, env: emu })), /must be 300x388/);
    png('free-one-thumb.png', 300, 388, 'free'); png('free-one-preview.png', 600, 776, 'free'); // reduced size but no watermark
    await rejects(run(['set-access', 'free-one', 'plus', '--apply'], ctx({ db: fakeDb, env: emu })), /does not show the "Literacy Arcade - Preview" watermark/);
    png('free-one-thumb.png', 425, 550, 'free'); png('free-one-preview.png', 850, 1100, 'free');
    assert.strictEqual(store.get('printables/free-one').access, 'free');
    await run(['set-access', 'winter-sort-ow', 'free', '--apply'], ctx({ db: fakeDb, env: emu })); // Plus to Free is allowed
    assert.strictEqual(store.get('printables/winter-sort-ow').access, 'free');
  });
  await test('unpublish, disable, enable, limits and internal accounts', async () => {
    const a = (argv) => run([...argv, '--apply'], ctx({ db: fakeDb, env: emu }));
    await a(['unpublish', 'free-one']); assert.strictEqual(store.get('printables/free-one').published, false);
    await a(['disable', 'free-one']); assert.strictEqual(store.get('printables/free-one').disabled, true);
    await a(['enable', 'free-one']); assert.strictEqual(store.get('printables/free-one').disabled, false);
    await a(['limits', '--free', '7']); await a(['limits', '--paid', '90']); assert.deepStrictEqual(store.get('printableSettings/limits'), { freeDailyLimit: 7, paidDailyLimit: 90 });
    const uid = 'B'.repeat(28); await a(['internal', 'add', uid, '--note', 'owner test']); assert.deepStrictEqual(store.get(`internalAccounts/${uid}`), { note: 'owner test' });
    await a(['internal', 'remove', uid]); assert.strictEqual(store.has(`internalAccounts/${uid}`), false);
    await rejects(a(['unpublish', 'does-not-exist']), /does not exist/);
  });
  await test('publish needs the student PDF and matches it to the uploaded file (the right worksheet is published)', async () => {
    png('match-thumb.png', 300, 388, 'plus'); png('match-preview.png', 600, 776, 'plus');
    store.set('printables/match', { title: 'Match', skillArea: 'cvc', skill: 'x', type: 'word-sort', description: 'd', access: 'plus', published: false });
    const go = (extra = []) => run(['publish', 'match', ...extra, '--apply'], ctx({ db: fakeDb, env: emu }));
    await rejects(go(), /publish needs --pdf/);
    await rejects(go(['--pdf', path.join(root, 'Winter_Test_answer_key.pdf')]), /not an answer key/);
    uploaded = { exists: false }; await rejects(go(['--pdf', PDF]), /no uploaded PDF/);
    uploaded = { exists: true, size: 22, md5Hash: 'AAAAAAAAAAAAAAAAAAAAAA==' }; await rejects(go(['--pdf', PDF]), /NOT the same file/);
    uploaded = { exists: true, size: 22, md5Hash: MD5, metadata: { firebaseStorageDownloadTokens: 'x' } }; await rejects(go(['--pdf', PDF]), /download token/);
    assert.strictEqual(store.get('printables/match').published, false);
    uploaded = { exists: true, size: 22, md5Hash: MD5 }; await go(['--pdf', PDF]); assert.strictEqual(store.get('printables/match').published, true);
  });
  await test('check reports READY or exactly what is wrong, offline and live, and changes nothing', async () => {
    png('chk-thumb.png', 300, 388, 'plus'); png('chk-preview.png', 600, 776, 'plus');
    store.set('printables/chk', { title: 'Check Me', skillArea: 'cvc', skill: 'x', type: 'word-sort', description: 'Does it match?', access: 'plus', published: false });
    let r = await run(['check', 'chk', '--pdf', PDF, '--access', 'plus'], ctx({ db: neverDb })); assert.strictEqual(r.ready, true); assert(logs.some((l) => l.includes('READY')));
    r = await run(['check', 'chk', '--pdf', PDF, '--access', 'free'], ctx({ db: neverDb })); assert.strictEqual(r.ready, false);
    r = await run(['check', 'chk', '--pdf', PDF, '--access', 'plus', '--live'], ctx({ db: fakeDb, env: emu })); assert.strictEqual(r.ready, true); assert(logs.some((l) => l.includes('Check Me')) && logs.some((l) => l.includes('identical to the local PDF')));
    uploaded = { exists: true, size: 5, md5Hash: 'AAAAAAAAAAAAAAAAAAAAAA==' }; r = await run(['check', 'chk', '--pdf', PDF, '--access', 'plus', '--live'], ctx({ db: fakeDb, env: emu })); assert.strictEqual(r.ready, false);
    uploaded = { exists: true, size: 22, md5Hash: MD5 };
    store.set('printables/chk', { title: 'Check Me', access: 'plus' }); r = await run(['check', 'chk', '--pdf', PDF, '--access', 'plus', '--live'], ctx({ db: fakeDb, env: emu })); assert.strictEqual(r.ready, false);
    await rejects(run(['check', 'chk', '--pdf', PDF, '--access', 'plus', '--live'], ctx({ db: fakeDb })), /refusing: --live reads the real/);
  });
  await test('add stores --pages (1 to 20) and check compares it with a readable PDF page count', async () => {
    await rejects(run([...ADD.map((v) => (v === 'winter-sort-ow' ? 'pages-test' : v)), '--pages', '0'], ctx()), /--pages must be a whole number/);
    await rejects(run([...ADD.map((v) => (v === 'winter-sort-ow' ? 'pages-test' : v)), '--pages', '21'], ctx()), /--pages/);
    const r = await run([...ADD.map((v) => (v === 'winter-sort-ow' ? 'pages-test' : v)), '--pages', '2'], ctx({ db: neverDb })); assert.strictEqual(r.ops[0].data.pages, 2);
    const two = path.join(root, 'Two_Page_student.pdf'); fs.writeFileSync(two, '%PDF-1.7\n1 0 obj << /Type /Pages /Count 2 /Kids [2 0 R 3 0 R] >> endobj\n');
    const md5 = crypto.createHash('md5').update(fs.readFileSync(two)).digest('base64'); uploaded = { exists: true, size: 50, md5Hash: md5 };
    png('pages-test-thumb.png', 300, 388, 'plus'); png('pages-test-preview.png', 600, 776, 'plus');
    store.set('printables/pages-test', { title: 'Two Pages', skillArea: 'cvc', skill: 'x', type: 'word-sort', description: 'd', access: 'plus', pages: 2, published: false });
    let c = await run(['check', 'pages-test', '--pdf', two, '--access', 'plus', '--live'], ctx({ db: fakeDb, env: emu })); assert.strictEqual(c.ready, true);
    store.set('printables/pages-test', { title: 'Two Pages', skillArea: 'cvc', skill: 'x', type: 'word-sort', description: 'd', access: 'plus', published: false }); // pages missing = 1
    c = await run(['check', 'pages-test', '--pdf', two, '--access', 'plus', '--live'], ctx({ db: fakeDb, env: emu })); assert.strictEqual(c.ready, false); assert(logs.join('\n').includes('the PDF has 2'));
    uploaded = { exists: true, size: 22, md5Hash: MD5 };
  });
  await test('answer keys: add stores grade and hasAnswerKey; check and publish compare the uploaded key and refuse a student PDF as the key', async () => {
    const A = ADD.map((v) => (v === 'winter-sort-ow' ? 'roots-test' : v));
    let r = await run([...A, '--grade', '4', '--has-answer-key'], ctx({ db: neverDb })); assert.deepStrictEqual([r.ops[0].data.grade, r.ops[0].data.hasAnswerKey], [4, true]);
    r = await run(A, ctx({ db: neverDb })); assert(!('grade' in r.ops[0].data) && !('hasAnswerKey' in r.ops[0].data));
    for (const g of ['0', '13', '3.5', 'x']) await rejects(run([...A, '--grade', g], ctx()), /--grade must be/);
    const KEY = path.join(root, 'Roots_Test_teacher_answer_key.pdf'); fs.writeFileSync(KEY, '%PDF-1.7 teacher key');
    const KMD5 = crypto.createHash('md5').update(fs.readFileSync(KEY)).digest('base64');
    const remote = { student: { exists: true, size: 22, md5Hash: MD5 }, key: { exists: true, size: 20, md5Hash: KMD5 } };
    const bucket = async (id, kind) => (kind === 'answer-key' ? remote.key : remote.student);
    png('roots-test-thumb.png', 300, 388, 'plus'); png('roots-test-preview.png', 600, 776, 'plus');
    store.set('printables/roots-test', { title: 'Roots', skillArea: 'morphology', skill: 'x', type: 'roots-reading', description: 'd', access: 'plus', hasAnswerKey: true, published: false });
    const chk = (extra = []) => run(['check', 'roots-test', '--pdf', PDF, '--access', 'plus', '--live', ...extra], ctx({ db: fakeDb, env: emu, bucketInfo: bucket }));
    assert.strictEqual((await chk()).ready, false); assert(logs.join('\n').includes('hasAnswerKey: true, so give --key'));
    assert.strictEqual((await chk(['--key', KEY])).ready, true); assert(logs.join('\n').includes('identical to the local key'));
    remote.key = { exists: true, size: 20, md5Hash: 'AAAAAAAAAAAAAAAAAAAAAA==' }; assert.strictEqual((await chk(['--key', KEY])).ready, false);
    remote.key = { exists: false }; assert.strictEqual((await chk(['--key', KEY])).ready, false);
    remote.key = { exists: true, size: 20, md5Hash: KMD5, metadata: { firebaseStorageDownloadTokens: 'x' } }; assert.strictEqual((await chk(['--key', KEY])).ready, false);
    remote.key = { exists: true, size: 20, md5Hash: KMD5 };
    assert.strictEqual((await chk(['--key', PDF])).ready, false); // a student PDF cannot be passed as the key
    const go = (extra = []) => run(['publish', 'roots-test', '--pdf', PDF, ...extra, '--apply'], ctx({ db: fakeDb, env: emu, bucketInfo: bucket }));
    await rejects(go(), /hasAnswerKey: true, so give --key/); assert.strictEqual(store.get('printables/roots-test').published, false);
    remote.key = { exists: true, size: 20, md5Hash: 'AAAAAAAAAAAAAAAAAAAAAA==' }; await rejects(go(['--key', KEY]), /NOT the same file/);
    remote.key = { exists: true, size: 20, md5Hash: KMD5 }; await go(['--key', KEY]); assert.strictEqual(store.get('printables/roots-test').published, true);
    // an entry without a key is unaffected, and giving a key to it is refused
    store.set('printables/no-key', { title: 'N', skillArea: 'cvc', skill: 'x', type: 'word-sort', description: 'd', access: 'plus', published: false }); png('no-key-thumb.png', 300, 388, 'plus'); png('no-key-preview.png', 600, 776, 'plus');
    await run(['publish', 'no-key', '--pdf', PDF, '--apply'], ctx({ db: fakeDb, env: emu, bucketInfo: bucket })); assert.strictEqual(store.get('printables/no-key').published, true);
    store.set('printables/no-key', { ...store.get('printables/no-key'), published: false });
    await rejects(run(['publish', 'no-key', '--pdf', PDF, '--key', KEY, '--apply'], ctx({ db: fakeDb, env: emu, bucketInfo: bucket })), /does not have hasAnswerKey/);
    uploaded = { exists: true, size: 22, md5Hash: MD5 };
  });
  await test('list only reads', async () => {
    const lines = []; await run(['list'], { root, log: (m) => lines.push(m), env: emu, db: fakeDb });
    assert(lines.some((l) => l.startsWith('winter-sort-ow')));
  });
  await test('purge removes only old records past their delete-after date and NEVER the current or previous day (it cannot restore an allowance)', async () => {
    const now = new Date('2027-12-10T18:00:00Z'); // noon in Chicago on 2027-12-10
    const rows = new Map([
      ['printableDownloads/u1_2026-12-01_1', { expireAt: new Date('2027-12-01') }], ['printableDownloads/u1_2026-12-01_2', { expireAt: new Date('2027-12-01') }],
      ['printableDownloads/u1_2028-06-01_1', { expireAt: new Date('2028-06-01') }], // not due yet
      ['printableDownloads/u2_2027-12-10_1', { expireAt: new Date('2027-12-01') }], // due by date but TODAY's allowance: kept
      ['printableDownloads/u2_2027-12-09_1', { expireAt: new Date('2027-12-01') }], // previous day: kept
      ['printableDownloads/u2_2027-12-08_1', { expireAt: new Date('2027-12-01') }], // two days ago: may go
    ]);
    const pdb = { collection: (name) => ({ where: (f, op, v) => ({ limit: () => ({ get: async () => { const docs = [...rows].filter(([k, r]) => k.startsWith(name + '/') && r[f] <= v).map(([k]) => ({ id: k.split('/')[1], ref: { delete: async () => rows.delete(k) } })); return { empty: !docs.length, docs }; } }) }) }) };
    const dry = await run(['purge'], { root, log() {}, env: emu, db: pdb, now: () => now });
    assert.deepStrictEqual(dry.summary, { printableDownloads: 3, keptBecauseCurrentOrPreviousDay: 2 }); assert.strictEqual(rows.size, 6);
    await run(['purge', '--apply'], { root, log() {}, env: emu, db: pdb, now: () => now });
    assert.deepStrictEqual([...rows.keys()].sort(), ['printableDownloads/u1_2028-06-01_1', 'printableDownloads/u2_2027-12-09_1', 'printableDownloads/u2_2027-12-10_1']);
    await run(['purge', '--apply'], { root, log() {}, env: emu, db: pdb, now: () => now }); // nothing removable left: must not loop forever
    assert.strictEqual(rows.size, 3);
  });
  fs.rmSync(root, { recursive: true, force: true });
  console.log(`printables admin: ${passed} tests passed`);
})().catch((e) => { console.error(e); process.exit(1); });
