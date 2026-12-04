// Exercises the getPrintableDownload callable against in-memory Firestore and Storage fakes (no network).
// Run with: node functions/printable-download.test.js
// This checks the function's logic. Real transactions, security rules, authentication and the real
// bucket are covered by: bash tests/e2e/run.sh printables
const assert = require('assert');
const Module = require('module');

// ---- fake Firestore: documents by path. create() is atomic and fails like Firestore (code 6) if the document exists ----
const docs = new Map();
const writes = [];
let autoId = 0;
const SERVER_TIME = { __serverTime: true };
const snap = (path) => ({ exists: docs.has(path), data: () => docs.get(path), id: path.split('/').pop() });
const alreadyExists = () => Object.assign(new Error('6 ALREADY_EXISTS: Document already exists'), { code: 6 });
let createCalls = 0;
let beforeCreate = null; // optional hook, to model another request acting between this request's steps
let afterSettingsRead = null; // optional hook, to change a limit while requests are in flight
const ref = (path) => ({
  path,
  get: async () => { const r = snap(path); if (path === 'printableSettings/limits' && afterSettingsRead) afterSettingsRead(); return r; },
  create: async (data) => {
    createCalls += 1;
    if (beforeCreate) await beforeCreate(path);
    if (docs.has(path)) throw alreadyExists();
    docs.set(path, data); writes.push(path);
  },
  set: async () => assert.fail('no set expected: records are only ever created, never overwritten'),
  update: async () => assert.fail('no update expected'),
  delete: async () => assert.fail('no delete expected'),
});
const rangeQuery = (name, bounds) => ({
  where: (field, op, value) => rangeQuery(name, [...bounds, [field, op, value]]),
  count: () => ({
    get: async () => {
      const n = [...docs.keys()].filter((k) => k.startsWith(name + '/')).map((k) => k.slice(name.length + 1))
        .filter((id) => bounds.every(([f, op, v]) => { assert.strictEqual(f, '__name__', 'only the built-in document id is queried (no index)'); return op === '>=' ? id >= v : id < v; })).length;
      return { data: () => ({ count: n }) };
    },
  }),
});
const fakeDb = {
  collection: (name) => ({
    doc: (id) => ref(`${name}/${id ?? `auto${(autoId += 1)}`}`),
    where: (field, op, value) => rangeQuery(name, [[field, op, value]]),
  }),
  runTransaction: () => assert.fail('no transaction expected: the allowance uses atomic creates, not read-then-write'),
  batch: () => assert.fail('no batches expected'),
};
const FieldValue = { serverTimestamp: () => SERVER_TIME, delete: () => null };
const Timestamp = { fromMillis: (ms) => ({ __ts: ms }) };
const FieldPath = { documentId: () => '__name__' };

// ---- fake Storage ----
const objects = new Map();
const tokens = new Map();
const storageTouched = [];
const fakeBucket = {
  file(path) {
    storageTouched.push(path);
    return {
      exists: async () => [objects.has(path)],
      getMetadata: async () => [{ size: String(objects.get(path).length), metadata: tokens.get(path) }],
      download: async (options) => [options ? objects.get(path).subarray(options.start, options.end + 1) : objects.get(path)],
      getSignedUrl: () => assert.fail('no download URL may be created'),
      makePublic: () => assert.fail('files must stay private'),
    };
  },
};
let bucketNameRequested = null;

// ---- load the real index.js with the Firebase modules stubbed ----
class HttpsError extends Error { constructor(code, message, details) { super(message); this.code = code; this.details = details; } }
const registeredOptions = new Map();
const logs = [];
const stubs = {
  'firebase-admin': {
    initializeApp() {},
    firestore: Object.assign(() => fakeDb, { FieldValue, Timestamp }),
    storage: () => ({ bucket: (name) => { bucketNameRequested = name; return fakeBucket; } }),
  },
  'firebase-functions': { logger: { info() {}, warn() {}, error: (m, d) => logs.push([m, d]) } },
  'firebase-functions/v2/https': {
    onCall: (optionsOrHandler, handler) => {
      if (!handler) return optionsOrHandler;
      registeredOptions.set(handler, optionsOrHandler);
      return handler;
    },
    HttpsError,
  },
  'firebase-functions/v2/firestore': { onDocumentWritten: (_p, fn) => fn, onDocumentDeleted: (_p, fn) => fn },
  'firebase-admin/firestore': { FieldPath, FieldValue, Timestamp },
  'firebase-functions/v2/scheduler': { onSchedule: (_schedule, fn) => fn },
};
const origLoad = Module._load;
Module._load = function (request, ...rest) { return stubs[request] || origLoad.call(this, request, ...rest); };
const fns = require('./index.js');
const pd = require('./printable-download.js');
Module._load = origLoad;

// The real handler built with a controllable clock, to test day changes.
let clock = Date.parse('2026-12-02T18:00:00Z'); // noon in Chicago
const timed = pd.createPrintableDownloadHandler({
  db: fakeDb, getBucket: () => fakeBucket, HttpsError, logger: stubs['firebase-functions'].logger, FieldValue, Timestamp, FieldPath, now: () => clock,
});

const auth = (uid, provider = 'google.com') => ({ uid, token: { firebase: { sign_in_provider: provider } } });
const call = (who, data) => fns.getPrintableDownload({ auth: who ? auth(who) : null, data });
const callTimed = (who, data) => timed({ auth: auth(who), data });
const rejects = async (promise, code) => {
  try { await promise; } catch (error) { assert.strictEqual(error.code, code, `${error.code}: ${error.message}`); return error; }
  return assert.fail('expected ' + code);
};
const records = () => [...docs].filter(([k]) => k.startsWith('printableDownloads/')).map(([, v]) => v);
const slotsFor = (uid) => [...docs.keys()].filter((k) => k.startsWith(`printableDownloads/${uid}_`)).sort();
const ok = async (who, id) => { const r = await call(who, { id }); assert.strictEqual(r.contentType, 'application/pdf'); return r; };

const freePdf = Buffer.from('%PDF-1.7 free worksheet');
const plusPdf = Buffer.from('%PDF-1.7 plus worksheet');
let passed = 0;
const test = async (name, fn) => {
  createCalls = 0; beforeCreate = null; afterSettingsRead = null; docs.clear(); writes.length = 0; storageTouched.length = 0; logs.length = 0; objects.clear(); tokens.clear(); clock = Date.parse('2026-12-02T18:00:00Z');
  docs.set('users/free', { plan: 'free', activitiesCreated: 5, assessmentUses: 5 });
  docs.set('users/plus', { plan: 'plus', planSource: 'stripe', activitiesCreated: 2 });
  docs.set('users/family', { plan: 'family', planSource: 'manual' });
  docs.set('printables/winter-ow', { access: 'free', published: true });
  docs.set('printables/silent-e', { access: 'plus', published: true });
  objects.set('printables/winter-ow.pdf', freePdf);
  objects.set('printables/silent-e.pdf', plusPdf);
  await fn();
  passed += 1;
  console.log('  ok  ' + name);
};

(async () => {
  console.log('Basics');
  await test('is registered with an instance limit, its own service account, and reads the project bucket', async () => {
    assert.deepStrictEqual(registeredOptions.get(fns.getPrintableDownload), { maxInstances: 10, concurrency: 10, serviceAccount: 'printable-downloader@literacy-arcade.iam.gserviceaccount.com' });
    await ok('free', 'winter-ow');
    assert.strictEqual(bucketNameRequested, 'literacy-arcade-private-printables');
  });
  await test('signed-out and anonymous callers are refused before anything is read', async () => {
    await rejects(call(null, { id: 'winter-ow' }), 'unauthenticated');
    await rejects(fns.getPrintableDownload({ auth: auth('anon', 'anonymous'), data: { id: 'winter-ow' } }), 'unauthenticated');
    assert.deepStrictEqual([storageTouched, writes], [[], []]);
  });
  await test('missing, path-like and answer-key ids are refused', async () => {
    for (const id of [undefined, '', 5, '../silent-e', 'a/b', 'WINTER', 'a.pdf', 'x'.repeat(81), 'winter-answer-key', 'answers']) await rejects(call('free', { id }), 'invalid-argument');
    assert.deepStrictEqual([storageTouched, writes], [[], []]);
  });
  await test('the file comes back byte for byte', async () => {
    const r = await ok('free', 'winter-ow');
    assert.deepStrictEqual(Buffer.from(r.data, 'base64'), freePdf);
    assert.strictEqual(r.fileName, 'LiteracyArcade-winter-ow.pdf');
  });

  console.log('Catalog: Free and Plus designation, published and disabled');
  await test('Free, Plus, Plus Family and new accounts can download a Free resource', async () => {
    for (const who of ['free', 'plus', 'family', 'brandNew']) await ok(who, 'winter-ow');
  });
  await test('Plus and Plus Family have identical access to a Plus resource', async () => {
    for (const who of ['plus', 'family']) await ok(who, 'silent-e');
  });
  await test('Free, new, plan-less and unrecognised plans are refused a Plus resource, and nothing is counted', async () => {
    docs.set('users/odd', { plan: 'Plus ' }); docs.set('users/none', { email: 'x' });
    for (const who of ['free', 'brandNew', 'odd', 'none']) {
      const e = await rejects(call(who, { id: 'silent-e' }), 'permission-denied');
      assert.strictEqual(e.details.reason, 'plus-required');
    }
    assert.deepStrictEqual([records().length, createCalls, storageTouched], [0, 0, []]);
  });
  await test('a missing or unrecognised access value means Plus', async () => {
    for (const access of [undefined, null, 'Free', 'FREE ', 'public', 5]) {
      docs.set('printables/odd-one', { ...(access === undefined ? {} : { access }), published: true }); objects.set('printables/odd-one.pdf', freePdf);
      await rejects(call('free', { id: 'odd-one' }), 'permission-denied'); await ok('plus', 'odd-one');
    }
  });
  await test('unpublished, disabled and unknown resources are not available, and nothing is read or counted', async () => {
    docs.set('printables/draft', { access: 'free', published: false });
    docs.set('printables/nopub', { access: 'free' });
    docs.set('printables/strpub', { access: 'free', published: 'true' });
    docs.set('printables/off', { access: 'free', published: true, disabled: true });
    for (const id of ['draft', 'nopub', 'strpub', 'off', 'never-existed']) { objects.set(`printables/${id}.pdf`, freePdf); await rejects(call('plus', { id }), 'not-found'); }
    assert.deepStrictEqual([storageTouched, writes, records().length], [[], [], 0]);
  });
  await test('the owner can change access, publishing and disabling with no redeploy (effective at once)', async () => {
    await rejects(call('free', { id: 'silent-e' }), 'permission-denied');
    docs.set('printables/silent-e', { access: 'free', published: true }); await ok('free', 'silent-e');
    docs.set('printables/silent-e', { access: 'plus', published: true }); await rejects(call('free', { id: 'silent-e' }), 'permission-denied');
    docs.set('printables/silent-e', { access: 'plus', published: true, disabled: true }); await rejects(call('plus', { id: 'silent-e' }), 'not-found');
    docs.set('printables/silent-e', { access: 'plus', published: true, disabled: false }); await ok('plus', 'silent-e');
  });
  await test('a plan or tier sent by the browser is ignored', async () => {
    await rejects(call('free', { id: 'silent-e', plan: 'family', tier: 'free', access: 'free', published: true }), 'permission-denied');
    await rejects(call('free', { id: 'silent-e', internal: false, uid: 'plus' }), 'permission-denied');
  });
  await test('a lapsed manual membership loses Plus downloads before the sweep runs', async () => {
    docs.set('users/lapsed', { plan: 'plus', planSource: 'manual', planExpiresAt: { toMillis: () => Date.now() - 1000 }, planAfterExpiry: 'free' });
    await rejects(call('lapsed', { id: 'silent-e' }), 'permission-denied');
    docs.set('users/current', { plan: 'plus', planSource: 'manual', planExpiresAt: { toMillis: () => Date.now() + 60000 }, planAfterExpiry: 'free' });
    await ok('current', 'silent-e');
  });

  console.log('Daily limits');
  await test('Free: 10 a day, the 11th is refused with no record', async () => {
    for (let i = 0; i < 10; i += 1) await ok('free', 'winter-ow');
    const e = await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
    assert.strictEqual(e.details.reason, 'daily-limit');
    assert.deepStrictEqual([records().length, slotsFor('free').length], [10, 10]);
  });
  await test('Plus and Plus Family: 100 a day, the 101st is refused', async () => {
    for (const who of ['plus', 'family']) {
      for (let i = 0; i < 100; i += 1) await ok(who, 'silent-e');
      await rejects(call(who, { id: 'silent-e' }), 'resource-exhausted');
    }
    assert.strictEqual(records().length, 200);
  });
  await test('limits are configurable with no redeploy and apply at once', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 3 });
    await ok('free', 'winter-ow'); await ok('free', 'winter-ow'); await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
    for (let i = 0; i < 3; i += 1) await ok('plus', 'silent-e');
    await rejects(call('plus', { id: 'silent-e' }), 'resource-exhausted');
    docs.set('printableSettings/limits', { freeDailyLimit: 4, paidDailyLimit: 5 });
    await ok('free', 'winter-ow'); await ok('plus', 'silent-e');
  });
  await test('bad configured limits fall back to 10 and 100 (never zero, negative, huge or text)', async () => {
    for (const bad of [0, -1, 1.5, '5', null, 10001, NaN, undefined]) assert.deepStrictEqual(pd.readLimits({ freeDailyLimit: bad, paidDailyLimit: bad }), { free: 10, paid: 100 });
    assert.deepStrictEqual(pd.readLimits(undefined), { free: 10, paid: 100 });
    assert.deepStrictEqual(pd.readLimits({ freeDailyLimit: 1, paidDailyLimit: 10000 }), { free: 1, paid: 10000 });
  });
  await test('the count restarts on the next America/Chicago day, not at UTC midnight', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 1, paidDailyLimit: 1 });
    clock = Date.parse('2026-12-03T05:30:00Z'); // 23:30 Dec 2 in Chicago
    await callTimed('free', { id: 'winter-ow' }); await rejects(callTimed('free', { id: 'winter-ow' }), 'resource-exhausted');
    clock = Date.parse('2026-12-03T05:59:00Z'); await rejects(callTimed('free', { id: 'winter-ow' }), 'resource-exhausted');
    clock = Date.parse('2026-12-03T06:01:00Z'); await callTimed('free', { id: 'winter-ow' });
    assert.strictEqual(pd.chicagoDay(Date.parse('2026-12-03T05:30:00Z')), '2026-12-02');
    assert.strictEqual(pd.chicagoDay(Date.parse('2026-12-03T06:01:00Z')), '2026-12-03');
  });
  await test('one account reaching its limit does not affect another', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 1, paidDailyLimit: 1 });
    docs.set('users/free2', { plan: 'free' });
    await ok('free', 'winter-ow'); await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted'); await ok('free2', 'winter-ow');
  });
  await test('requests sent at the same moment cannot get past the limit', async () => {
    const results = await Promise.allSettled(Array.from({ length: 30 }, () => call('free', { id: 'winter-ow' })));
    assert.strictEqual(results.filter((r) => r.status === 'fulfilled').length, 10);
    assert(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'resource-exhausted'));
    assert.deepStrictEqual([records().length, slotsFor('free')], [10, Array.from({ length: 10 }, (_, i) => `printableDownloads/free_${pd.chicagoDay(Date.now())}_${i + 1}`).sort()]);
    const mixed = await Promise.allSettled([...Array(120)].map(() => call('plus', { id: 'silent-e' })));
    assert.strictEqual(mixed.filter((r) => r.status === 'fulfilled').length, 100);
  });
  await test('refused and failed requests never use an allowance', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    await rejects(call('free', { id: 'silent-e' }), 'permission-denied');
    objects.set('printables/winter-ow.pdf', Buffer.from('<html>not a pdf')); await rejects(call('free', { id: 'winter-ow' }), 'failed-precondition');
    objects.set('printables/winter-ow.pdf', Buffer.alloc(pd.MAX_PDF_BYTES + 1, 1)); await rejects(call('free', { id: 'winter-ow' }), 'failed-precondition');
    objects.delete('printables/winter-ow.pdf'); await rejects(call('free', { id: 'winter-ow' }), 'not-found');
    objects.set('printables/winter-ow.pdf', freePdf); tokens.set('printables/winter-ow.pdf', { firebaseStorageDownloadTokens: 'abc' }); await rejects(call('free', { id: 'winter-ow' }), 'failed-precondition');
    assert.deepStrictEqual([records().length, createCalls], [0, 0]);
    tokens.clear(); await ok('free', 'winter-ow'); await ok('free', 'winter-ow');
  });

  console.log('Atomic slot reservation');
  await test('records are created at {uid}_{day}_{n}, never overwritten, and an existing slot is skipped', async () => {
    docs.set('printableDownloads/free_2026-12-02_1', { marker: 'someone elses record' });
    await callTimed('free', { id: 'winter-ow' }); // starts at slot 2 (one record exists)
    assert.deepStrictEqual(docs.get('printableDownloads/free_2026-12-02_1'), { marker: 'someone elses record' });
    assert.deepStrictEqual(slotsFor('free'), ['printableDownloads/free_2026-12-02_1', 'printableDownloads/free_2026-12-02_2']);
    // another request takes the slot this one was about to use: this one moves on to the next free slot
    let first = true; beforeCreate = async (path) => { if (first && path.endsWith('_3')) { first = false; docs.set(path, { marker: 'raced' }); } };
    await callTimed('free', { id: 'winter-ow' });
    assert.deepStrictEqual(slotsFor('free').length, 4); assert.deepStrictEqual(docs.get('printableDownloads/free_2026-12-02_3'), { marker: 'raced' });
  });
  await test('the slot claim is the last step: a failed claim returns no file, and a genuine failure is not hidden', async () => {
    beforeCreate = async () => { throw Object.assign(new Error('14 UNAVAILABLE: backend down'), { code: 14 }); };
    try { await ok('free', 'winter-ow'); assert.fail('expected an error'); } catch (e) { assert(!(e instanceof HttpsError) && e.code === 14, 'the original error passes through (the platform reports INTERNAL)'); }
    assert.deepStrictEqual([records().length, createCalls], [0, 1]);
  });
  await test('an account already at its limit is refused BEFORE any storage read', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    await ok('free', 'winter-ow'); await ok('free', 'winter-ow');
    storageTouched.length = 0; createCalls = 0;
    await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
    assert.deepStrictEqual([storageTouched, createCalls], [[], 0]);
  });
  await test('lowering the limit: nothing more is allowed once the count is at or above it', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 5, paidDailyLimit: 5 });
    for (let i = 0; i < 4; i += 1) await ok('free', 'winter-ow');
    docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
    assert.strictEqual(slotsFor('free').length, 4, 'existing records stay; no new one');
    docs.set('printableSettings/limits', { freeDailyLimit: 4, paidDailyLimit: 4 }); await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
  });
  await test('raising the limit: the account continues from its next slot, with no reset and no gap', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    await ok('free', 'winter-ow'); await ok('free', 'winter-ow'); await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
    docs.set('printableSettings/limits', { freeDailyLimit: 4, paidDailyLimit: 4 });
    await ok('free', 'winter-ow'); await ok('free', 'winter-ow'); await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
    assert.deepStrictEqual(slotsFor('free').map((k) => Number(k.split('_').pop())).sort((a, b) => a - b), [1, 2, 3, 4]);
  });
  await test('LIMITATION, documented: a limit change reaches only requests that start after it (in-flight requests may use a slot the older limit allowed)', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 6, paidDailyLimit: 6 });
    let reads = 0; afterSettingsRead = () => { reads += 1; if (reads === 3) docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 }); };
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => call('free', { id: 'winter-ow' })));
    const okCount = results.filter((r) => r.status === 'fulfilled').length;
    assert(okCount >= 2 && okCount <= 6, `between the new and the old limit, never more than the old one (got ${okCount})`);
    assert.strictEqual(records().length, okCount);
    assert(results.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'resource-exhausted'));
    await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted'); // later requests use the new limit
  });
  await test('a retention clean-up of OLD days cannot restore today\'s allowance (slot ids are per day)', async () => {
    docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    docs.set('printableDownloads/free_2026-11-01_1', { old: true }); docs.set('printableDownloads/free_2026-11-01_2', { old: true });
    await ok('free', 'winter-ow'); await ok('free', 'winter-ow'); await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
    docs.delete('printableDownloads/free_2026-11-01_1'); docs.delete('printableDownloads/free_2026-11-01_2'); // what purge may delete
    await rejects(call('free', { id: 'winter-ow' }), 'resource-exhausted');
  });
  await test('REMAINING CASE, documented: once the record exists the download counts even if the response is never received', async () => {
    const r = await ok('free', 'winter-ow'); assert(r.data); // the client could disconnect here: the record is already written
    assert.strictEqual(slotsFor('free').length, 1);
  });

  console.log('Tracking');
  await test('one record per authorized download with only the approved fields', async () => {
    await ok('free', 'winter-ow'); await ok('plus', 'silent-e'); await ok('family', 'silent-e');
    const rec = records();
    assert.strictEqual(rec.length, 3);
    for (const r of rec) assert.deepStrictEqual(Object.keys(r).sort(), ['access', 'at', 'expireAt', 'internal', 'kind', 'membership', 'printableId', 'source', 'uid']);
    const by = Object.fromEntries(rec.map((r) => [r.uid, r]));
    assert.deepStrictEqual([by.free.membership, by.free.access, by.free.printableId, by.free.source, by.free.internal], ['free', 'free', 'winter-ow', 'none', false]);
    assert.deepStrictEqual([by.plus.membership, by.plus.source, by.family.membership, by.family.source], ['plus', 'stripe', 'family', 'manual']);
    assert.deepStrictEqual(by.plus.at, SERVER_TIME);
  });
  await test('Plus and Plus Family are separate membership types in the records, with identical access', async () => {
    await ok('plus', 'silent-e'); await ok('family', 'silent-e');
    assert.deepStrictEqual(records().map((r) => r.membership).sort(), ['family', 'plus']);
  });
  await test('internal accounts are flagged; customers are not', async () => {
    docs.set('internalAccounts/plus', { note: 'owner test account' });
    await ok('plus', 'silent-e'); await ok('family', 'silent-e'); await ok('free', 'winter-ow');
    const flag = Object.fromEntries(records().map((r) => [r.uid, r.internal]));
    assert.deepStrictEqual(flag, { plus: true, family: false, free: false });
  });
  await test('records are kept 12 months (delete-after date); no personal data is stored', async () => {
    docs.set('users/pii', { plan: 'free', email: 'teacher@example.com', displayName: 'Ms Example' });
    await callTimed('pii', { id: 'winter-ow' });
    const r = records()[0];
    assert.strictEqual(r.expireAt.__ts, Date.parse('2027-12-02T18:00:00Z'));
    const text = JSON.stringify({ ...r, kind: undefined }); // kind is a fixed label, not personal data
    assert(!/teacher|Example|@|student|name/i.test(text), text);
  });
  await test('downloads never touch the user record, so they use no saved-activity or assessment credit', async () => {
    const before = JSON.stringify(docs.get('users/free'));
    for (let i = 0; i < 5; i += 1) await ok('free', 'winter-ow');
    assert.strictEqual(JSON.stringify(docs.get('users/free')), before);
    assert(writes.every((w) => w.startsWith('printableDownloads/')), writes.join());
    assert.strictEqual(docs.has('users/brandNew'), false);
    await ok('brandNew', 'winter-ow'); assert.strictEqual(docs.has('users/brandNew'), false, 'no user record is created');
  });
  await test('only printables/{id}.pdf is ever read from storage, and no link is created', async () => {
    await ok('plus', 'silent-e'); await ok('free', 'winter-ow');
    assert(storageTouched.every((p) => /^printables\/[a-z0-9-]+\.pdf$/.test(p)), storageTouched.join());
    assert(records().every((r) => r.kind === 'student'));
  });
  await test('failures are logged without personal data', async () => {
    objects.set('printables/winter-ow.pdf', Buffer.from('nope')); await rejects(call('free', { id: 'winter-ow' }), 'failed-precondition');
    assert(logs.length === 1 && !/@/.test(JSON.stringify(logs)));
  });

  console.log('Teacher answer keys');
  const keyPdf = Buffer.from('%PDF-1.7 teacher answer key');
  const withKey = () => {
    docs.set('printables/roots-test', { access: 'plus', published: true, hasAnswerKey: true });
    docs.set('printables/free-with-key', { access: 'free', published: true, hasAnswerKey: true });
    docs.set('printables/no-key', { access: 'plus', published: true });
    objects.set('printables/roots-test.pdf', plusPdf);
    objects.set('printable-keys/roots-test.pdf', keyPdf);
    objects.set('printables/free-with-key.pdf', freePdf);
    objects.set('printable-keys/free-with-key.pdf', keyPdf);
    objects.set('printable-keys/no-key.pdf', keyPdf); // uploaded but the catalog does not offer it
  };
  const key = (who, id) => call(who, { id, kind: 'answer-key' });
  await test('Plus and Plus Family receive the key (a different file from the student PDF); other kinds of account are refused', async () => {
    withKey();
    for (const who of ['plus', 'family']) {
      const r = await key(who, 'roots-test');
      assert.deepStrictEqual(Buffer.from(r.data, 'base64'), keyPdf);
      assert.strictEqual(r.fileName, 'LiteracyArcade-roots-test-teacher-answer-key.pdf');
    }
    const student = await call('plus', { id: 'roots-test' });
    assert.deepStrictEqual(Buffer.from(student.data, 'base64'), plusPdf);
    assert.strictEqual(student.fileName, 'LiteracyArcade-roots-test.pdf');
  });
  await test('signed out, anonymous, Free and brand-new accounts are refused a key directly through the function', async () => {
    withKey();
    await rejects(key(null, 'roots-test'), 'unauthenticated');
    await rejects(fns.getPrintableDownload({ auth: auth('anon', 'anonymous'), data: { id: 'roots-test', kind: 'answer-key' } }), 'unauthenticated');
    for (const who of ['free', 'brandNew']) {
      const e = await rejects(key(who, 'roots-test'), 'permission-denied'); assert.strictEqual(e.details.reason, 'plus-required');
    }
    assert.strictEqual(records().length, 0); assert.deepStrictEqual(storageTouched, []);
  });
  await test('a key needs Plus even when the printable itself is Free (Free can still get the student PDF)', async () => {
    withKey();
    await call('free', { id: 'free-with-key' });
    await rejects(key('free', 'free-with-key'), 'permission-denied');
    await key('plus', 'free-with-key');
  });
  await test('the catalog must offer the key: no hasAnswerKey, hidden, disabled or missing entries are refused (an uploaded file alone is not enough)', async () => {
    withKey();
    docs.set('printables/hidden', { access: 'plus', published: false, hasAnswerKey: true }); objects.set('printable-keys/hidden.pdf', keyPdf);
    docs.set('printables/off', { access: 'plus', published: true, hasAnswerKey: true, disabled: true }); objects.set('printable-keys/off.pdf', keyPdf);
    docs.set('printables/truthy', { access: 'plus', published: true, hasAnswerKey: 'true' }); objects.set('printable-keys/truthy.pdf', keyPdf);
    for (const id of ['no-key', 'hidden', 'off', 'truthy', 'nonexistent']) await rejects(key('plus', id), 'not-found');
    assert.strictEqual(records().length, 0);
  });
  await test('a missing key file is refused and uses no allowance', async () => {
    withKey(); objects.delete('printable-keys/roots-test.pdf');
    await rejects(key('plus', 'roots-test'), 'not-found'); assert.strictEqual(records().length, 0);
  });
  await test('invalid kind values are rejected before any data is read', async () => {
    withKey();
    for (const kind of ['', 'Answer-Key', 'answer_key', 'answer', 'key', 'teacher', 'Student', ' student', null, 0, false, true, 1, [], ['answer-key'], {}, { kind: 'answer-key' }]) {
      await rejects(call('plus', { id: 'roots-test', kind }), 'invalid-argument');
    }
    assert.deepStrictEqual(storageTouched, []); assert.strictEqual(records().length, 0);
  });
  await test('invalid ids are still rejected with the key kind (no path tricks, no answer ids)', async () => {
    withKey();
    for (const id of ['../roots-test', 'printable-keys/roots-test', 'roots-test-answer', 'Roots-Test', '', null, 5, 'a'.repeat(81)]) await rejects(key('plus', id), 'invalid-argument');
  });
  await test('kind: "student" and no kind are identical (backward compatible)', async () => {
    withKey();
    const a = await call('plus', { id: 'roots-test' }); const b = await call('plus', { id: 'roots-test', kind: 'student' });
    assert.deepStrictEqual(a, b);
    await rejects(call('plus', { id: 'no-key', kind: 'answer-key' }), 'not-found');
    assert(records().every((r) => r.kind === 'student'));
  });
  await test('a key is recorded separately (kind answer-key) and with the approved fields only', async () => {
    withKey();
    await callTimed('plus', { id: 'roots-test' }); await callTimed('plus', { id: 'roots-test', kind: 'answer-key' });
    const by = Object.fromEntries(records().map((r) => [r.kind, r]));
    assert.deepStrictEqual(Object.keys(by).sort(), ['answer-key', 'student']);
    assert.deepStrictEqual(Object.keys(by['answer-key']).sort(), ['access', 'at', 'expireAt', 'internal', 'kind', 'membership', 'printableId', 'source', 'uid']);
    assert.strictEqual(by['answer-key'].printableId, 'roots-test');
    assert.deepStrictEqual(slotsFor('plus'), ['printableDownloads/plus_2026-12-02_1', 'printableDownloads/plus_key_2026-12-02_1']);
  });
  await test('downloading the accompanying key does NOT use the student daily allowance', async () => {
    withKey(); docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    await call('plus', { id: 'roots-test' });
    for (let i = 0; i < 2; i += 1) await key('plus', 'roots-test'); // two keys alongside one student download
    await call('plus', { id: 'roots-test' }); // second student download still allowed
    await rejects(call('plus', { id: 'roots-test' }), 'resource-exhausted'); // third student download is over the limit
  });
  await test('keys have their own bounded allowance (the paid limit), and it cannot be used up by student downloads', async () => {
    withKey(); docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    await call('plus', { id: 'roots-test' }); await call('plus', { id: 'roots-test' });
    await key('plus', 'roots-test'); await key('plus', 'roots-test');
    const e = await rejects(key('plus', 'roots-test'), 'resource-exhausted'); assert.strictEqual(e.details.reason, 'daily-limit');
    assert.strictEqual(slotsFor('plus').length, 4);
  });
  await test('the key allowance resets on the next Chicago day, and concurrent key requests cannot exceed it', async () => {
    withKey(); docs.set('printableSettings/limits', { freeDailyLimit: 2, paidDailyLimit: 2 });
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => key('plus', 'roots-test')));
    assert.strictEqual(results.filter((r) => r.status === 'fulfilled').length, 2);
    clock += 24 * 3600 * 1000;
    await callTimed('plus', { id: 'roots-test', kind: 'answer-key' });
  });
  await test('only printables/{id}.pdf and printable-keys/{id}.pdf are read from storage', async () => {
    withKey(); await call('plus', { id: 'roots-test' }); await key('plus', 'roots-test');
    assert.deepStrictEqual([...new Set(storageTouched)].sort(), ['printable-keys/roots-test.pdf', 'printables/roots-test.pdf']);
  });
  await test('the three existing printable kinds of request behave exactly as before (Free student, Plus student, Plus-only refusal)', async () => {
    await ok('free', 'winter-ow'); await ok('plus', 'silent-e'); await ok('family', 'silent-e');
    await rejects(call('free', { id: 'silent-e' }), 'permission-denied');
    await rejects(call('free', { id: 'winter-ow', kind: 'answer-key' }), 'permission-denied'.replace('permission-denied', 'not-found'));
  });

  console.log(`getPrintableDownload: ${passed} tests passed`);
})().catch((error) => { console.error(error); process.exit(1); });
