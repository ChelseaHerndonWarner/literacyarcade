// End-to-end tests of printable downloads against LOCAL Firebase emulators only.
// Run with: bash tests/e2e/run.sh printables   (real index.js and firestore.rules, unmodified)
const assert = require('assert');
const crypto = require('crypto');
const path = require('path');
const { createRequire } = require('module');

const ROOT = path.resolve(__dirname, '../..');
const fromFunctions = createRequire(path.join(ROOT, 'functions/package.json'));
const { BUCKET_NAME: BUCKET, chicagoDay } = fromFunctions('./printable-download');
const PROJECT = 'demo-literacy-arcade';
const { FIRESTORE_EMULATOR_HOST: FS, FIREBASE_AUTH_EMULATOR_HOST: AUTH, FIREBASE_STORAGE_EMULATOR_HOST: ST } = process.env;
for (const [name, host] of Object.entries({ FS, AUTH, ST })) {
  assert(host && /^(127\.0\.0\.1|localhost):\d+$/.test(host), `refusing to run: ${name} is not a local emulator (${host})`);
}
const admin = fromFunctions('firebase-admin');
const { Timestamp } = fromFunctions('firebase-admin/firestore');
admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();
const bucket = admin.storage().bucket(BUCKET);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const findings = [];
async function test(group, name, fn) {
  try { await fn(); results.push([group, name, 'PASS']); }
  catch (error) { results.push([group, name, 'FAIL: ' + error.message.split('\n').slice(0, 10).join(' | ').slice(0, 600)]); }
}

async function signUp(label, anonymous = false) {
  const body = anonymous ? { returnSecureToken: true }
    : { email: `${label}-${Date.now()}@example.com`, password: crypto.randomBytes(12).toString('hex'), returnSecureToken: true };
  const res = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const json = await res.json();
  assert(json.idToken, 'emulator sign-up failed');
  return { uid: json.localId, token: json.idToken };
}

async function callable(name, user, data, rawToken) {
  const headers = { 'Content-Type': 'application/json' };
  const token = rawToken || user?.token;
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:5001/${PROJECT}/us-central1/${name}`, {
    method: 'POST', headers, body: JSON.stringify({ data }),
  });
  const json = await res.json().catch(() => ({}));
  return { http: res.status, status: json.error?.status || (res.ok ? 'OK' : 'HTTP_' + res.status), result: json.result, details: json.error?.details };
}
const download = (user, id, extra = {}) => callable('getPrintableDownload', user, { id, ...extra });
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
async function expectFile(user, id, expected) {
  const r = await download(user, id);
  assert.strictEqual(r.status, 'OK', `${id}: ${r.status}`);
  assert.strictEqual(sha(Buffer.from(r.result.data, 'base64')), sha(expected), 'bytes differ');
}
async function expectStatus(user, id, status) {
  const r = await download(user, id);
  assert.strictEqual(r.status, status, `${id}: expected ${status}, got ${r.status}`);
  assert(!r.result, 'a result was returned');
  return r;
}
const userDoc = async (uid) => (await db.doc(`users/${uid}`).get());
const plan = async (uid) => (await userDoc(uid)).data()?.plan;

// Writes a Stripe-extension-shaped subscription and waits for the real sync trigger to run.
const PRICE = { plus: 'price_1TqmEJ3PzX3bHrbQ2cWDevb5', founding: 'price_1TqmEK3PzX3bHrbQEkK6vaes', family: 'price_1TssAC3PzX3bHrbQg4qIhxOH' };
async function waitForSync(uid, change) {
  const before = (await userDoc(uid)).data()?.planUpdatedAt?.toMillis() || 0;
  await change();
  for (let i = 0; i < 120; i += 1) {
    const at = (await userDoc(uid)).data()?.planUpdatedAt?.toMillis() || 0;
    if (at > before) return;
    await sleep(250);
  }
  throw new Error('plan sync trigger did not run within 30s');
}
const setSub = (uid, id, status, price = PRICE.plus, extra = {}) => waitForSync(uid, () =>
  db.doc(`customers/${uid}/subscriptions/${id}`).set({ status, items: [{ price: { id: price } }], stamp: Date.now() + Math.random(), ...extra }));

(async () => {
  // A generated stand-in about the size of a real worksheet, so no private file is needed.
  const freePdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), crypto.randomBytes(450 * 1024)]);
  const plusPdf = Buffer.from('%PDF-1.7\n% local test Plus file\n%%EOF\n');
  const FREE = 'test-free-printable';
  const PLUS = 'test-plus-printable';
  const upload = (name, data) => bucket.file(name).save(data, { resumable: false, contentType: 'application/pdf' });
  await upload(`printables/${FREE}.pdf`, freePdf);
  await upload(`printables/${PLUS}.pdf`, plusPdf);
  await upload('printables/winter-answer-proof.pdf', plusPdf);
  // The catalog (written here with the Admin SDK, as the owner would) decides Free or Plus.
  await db.doc(`printables/${FREE}`).set({ access: 'free', published: true });
  await db.doc(`printables/${PLUS}`).set({ access: 'plus', published: true });
  await db.doc('printables/winter-answer-proof').set({ access: 'free', published: true });

  await db.doc('printableSettings/limits').set({ freeDailyLimit: 1000, paidDailyLimit: 1000 }); // keep older groups clear of the daily limits

  const free = await signUp('free');
  await db.doc(`users/${free.uid}`).set({ plan: 'free', activitiesCreated: 5 });
  const fresh = await signUp('fresh'); // no user document at all
  const manualPlus = await signUp('manual-plus');
  await db.doc(`users/${manualPlus.uid}`).set({ plan: 'plus' });
  const manualFamily = await signUp('manual-family');
  await db.doc(`users/${manualFamily.uid}`).set({ plan: 'family' });

  // 1. signed out
  await test('1 Signed out', 'no token: Free and Plus refused', async () => {
    await expectStatus(null, FREE, 'UNAUTHENTICATED'); await expectStatus(null, PLUS, 'UNAUTHENTICATED');
  });
  await test('1 Signed out', 'invalid token refused', async () => {
    const r = await callable('getPrintableDownload', null, { id: FREE }, 'not-a-real-token');
    assert.strictEqual(r.status, 'UNAUTHENTICATED'); assert(!r.result);
  });
  await test('1 Signed out', 'anonymous sign-in refused', async () => {
    const anon = await signUp('anon', true);
    await expectStatus(anon, FREE, 'UNAUTHENTICATED');
  });

  // 2. Free
  await test('2 Free', 'downloads a 450 KB Free PDF, byte for byte', () => expectFile(free, FREE, freePdf));
  await test('2 Free', 'account with no user document downloads Free', () => expectFile(fresh, FREE, freePdf));
  await test('2 Free', 'refused Plus (plus-required)', async () => {
    for (const u of [free, fresh]) {
      const r = await expectStatus(u, PLUS, 'PERMISSION_DENIED'); assert.strictEqual(r.details.reason, 'plus-required');
    }
  });
  await test('2 Free', 'browser-supplied plan ignored', async () => {
    const r = await download(free, PLUS, { plan: 'plus', tier: 'free' }); assert.strictEqual(r.status, 'PERMISSION_DENIED');
  });
  await test('2 Free', 'answer-key id and path tricks refused', async () => {
    for (const id of ['winter-answer-proof', `../plus/${PLUS}`, `plus/${PLUS}`]) await expectStatus(free, id, 'INVALID_ARGUMENT');
    await expectStatus(free, 'no-such-file', 'NOT_FOUND');
  });
  const firestoreAs = (user, method, docPath, fields, query = '') => fetch(
    `http://${FS}/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}${query}`,
    { method, headers: { ...(user ? { Authorization: `Bearer ${user.token}` } : {}), 'Content-Type': 'application/json' }, body: fields === undefined ? undefined : JSON.stringify({ fields }) });
  await test('2 Free', 'cannot give itself Plus (firestore.rules)', async () => {
    const str = (v) => ({ stringValue: v });
    const update = await firestoreAs(free, 'PATCH', `users/${free.uid}`, { plan: str('plus') }, '?updateMask.fieldPaths=plan');
    const create = await firestoreAs(fresh, 'PATCH', `users/${fresh.uid}`, { plan: str('plus') });
    const sub = await firestoreAs(free, 'PATCH', `customers/${free.uid}/subscriptions/fake`, { status: str('active'), literacyArcadePlan: str('plus') });
    assert.deepStrictEqual([update.status, create.status, sub.status], [403, 403, 403]);
    assert.strictEqual(await plan(free.uid), 'free');
    // control: the same request shape is accepted for a field the rules allow
    const ok = await firestoreAs(free, 'PATCH', `users/${free.uid}`, { displayName: str('t') }, '?updateMask.fieldPaths=displayName');
    assert.strictEqual(ok.status, 200);
  });

  // 3. paid + manual
  await test('3 Plus/Family', 'manual Plus (plan field only) downloads both', async () => {
    await expectFile(manualPlus, FREE, freePdf); await expectFile(manualPlus, PLUS, plusPdf);
  });
  await test('3 Plus/Family', 'manual Plus Family (plan field only) downloads both', async () => {
    await expectFile(manualFamily, FREE, freePdf); await expectFile(manualFamily, PLUS, plusPdf);
  });
  for (const [label, price, expected] of [['Plus', PRICE.plus, 'plus'], ['founding-price', PRICE.founding, 'plus'], ['Family', PRICE.family, 'family']]) {
    await test('3 Plus/Family', `active Stripe ${label} subscription syncs to ${expected} and downloads both`, async () => {
      const u = await signUp(label.toLowerCase());
      await setSub(u.uid, 's1', 'active', price);
      assert.strictEqual(await plan(u.uid), expected);
      await expectFile(u, FREE, freePdf); await expectFile(u, PLUS, plusPdf);
    });
  }

  // 4. lifecycle through the real sync trigger, same sign-in token throughout
  const life = await signUp('lifecycle');
  const check = async (expected) => {
    assert.strictEqual(await plan(life.uid), expected);
    await expectFile(life, FREE, freePdf);
    if (expected === 'free') await expectStatus(life, PLUS, 'PERMISSION_DENIED'); else await expectFile(life, PLUS, plusPdf);
  };
  const steps = [
    ['trialing keeps access', () => setSub(life.uid, 's1', 'trialing'), 'plus'],
    ['active, set to cancel at period end, keeps access', () => setSub(life.uid, 's1', 'active', PRICE.plus, { cancel_at_period_end: true }), 'plus'],
    ['canceled loses Plus immediately', () => setSub(life.uid, 's1', 'canceled'), 'free'],
    ...['past_due', 'unpaid', 'incomplete', 'incomplete_expired', 'paused'].flatMap((status) => [
      [`resubscribed (before ${status})`, () => setSub(life.uid, 's1', 'active'), 'plus'],
      [`${status} loses Plus`, () => setSub(life.uid, 's1', status), 'free'],
    ]),
    ['old canceled plus a new active subscription keeps access', async () => { await setSub(life.uid, 's2', 'active'); await setSub(life.uid, 's1', 'canceled'); }, 'plus'],
    ['deleted subscription record loses Plus', () => waitForSync(life.uid, () => db.doc(`customers/${life.uid}/subscriptions/s2`).delete()), 'free'],
  ];
  for (const [name, change, expected] of steps) await test('4 Subscriptions', name, async () => { await change(); await check(expected); });

  await test('4 Subscriptions', 'OBSERVE: status "active" with a past period end', async () => {
    const u = await signUp('stale');
    await setSub(u.uid, 's1', 'active', PRICE.plus, { current_period_end: Timestamp.fromMillis(Date.now() - 40 * 864e5) });
    const r = await download(u, PLUS);
    findings.push(`Active status with period end 40 days ago -> plan "${await plan(u.uid)}", Plus download ${r.status}`);
  });

  await test('4 Grants', 'a dated manual grant allows Plus downloads only until it ends', async () => {
    const u = await signUp('dated');
    const ends = Date.now() + 7000;
    await waitForSync(u.uid, () => db.doc(`planGrants/${u.uid}`).set({ plan: 'plus', expiresAt: Timestamp.fromMillis(ends) }));
    await expectFile(u, PLUS, plusPdf);
    await sleep(Math.max(0, ends - Date.now()) + 750);
    await expectStatus(u, PLUS, 'PERMISSION_DENIED'); await expectFile(u, FREE, freePdf);
  });

  // 5. direct storage access with client credentials
  const plusUser = manualPlus;
  const objectUrl = (name, q = '') => `http://${ST}/v0/b/${BUCKET}/o/${encodeURIComponent(name)}${q}`;
  // Separate files: touching a file through the Firebase endpoint can attach a download token.
  const targets = ['printables/direct-test.pdf', 'printables/direct-test-plus.pdf'];
  await upload(targets[0], freePdf);
  await upload(targets[1], plusPdf);
  await test('5 Direct Storage', 'control: emulator admin can read the same URLs', async () => {
    for (const name of targets) assert.strictEqual((await fetch(objectUrl(name, '?alt=media'), { headers: { Authorization: 'Bearer owner' } })).status, 200);
  });
  for (const [who, user] of [['signed out', null], ['Free', free], ['Plus', plusUser], ['Family', manualFamily]]) {
    await test('5 Direct Storage', `${who}: read, metadata, list, upload, overwrite, delete all refused`, async () => {
      const headers = user ? { Authorization: `Firebase ${user.token}` } : {};
      const seen = [];
      const hit = async (label, url, init = {}) => {
        const r = await fetch(url, { ...init, headers: { ...headers, ...(init.headers || {}) } });
        if (![401, 403].includes(r.status)) seen.push(`${label} -> ${r.status}`);
      };
      for (const name of targets) {
        await hit('read ' + name, objectUrl(name, '?alt=media'));
        await hit('metadata ' + name, objectUrl(name));
        await hit('delete ' + name, objectUrl(name), { method: 'DELETE' });
      }
      for (const prefix of ['printables/', '']) {
        await hit('list ' + prefix, `http://${ST}/v0/b/${BUCKET}/o?prefix=${encodeURIComponent(prefix)}&delimiter=%2F`);
      }
      for (const name of ['printables/new.pdf', targets[0], 'anything/else.txt']) {
        await hit('upload ' + name, `http://${ST}/v0/b/${BUCKET}/o?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: '%PDF-bad' });
      }
      assert.deepStrictEqual(seen, []);
      assert.strictEqual(sha((await bucket.file(targets[0]).download())[0]), sha(freePdf), 'file changed');
      assert.strictEqual((await bucket.file('printables/new.pdf').exists())[0], false);
      assert.strictEqual((await bucket.file(targets[1]).exists())[0], true);
    });
  }
  await test('5 Direct Storage', 'OBSERVE: tokens after privileged reads through the Firebase endpoint', async () => {
    const [meta] = await bucket.file(targets[0]).getMetadata();
    findings.push(`File read by an administrator through the Firebase endpoint now has a download token: ${Boolean(meta.metadata?.firebaseStorageDownloadTokens)}`);
  });
  await test('5 Direct Storage', 'OBSERVE: a file that carries a download token', async () => {
    const name = 'printables/token-demo.pdf';
    await upload(name, plusPdf);
    await db.doc('printables/token-demo').set({ access: 'plus', published: true });
    await bucket.file(name).setMetadata({ metadata: { firebaseStorageDownloadTokens: 'local-test-token' } });
    const withToken = (await fetch(objectUrl(name, '?alt=media&token=local-test-token'))).status;
    const wrong = (await fetch(objectUrl(name, '?alt=media&token=wrong'))).status;
    findings.push(`Signed out with the file's download token -> HTTP ${withToken}; with a wrong token -> HTTP ${wrong}`);
  });
  await test('5 Direct Storage', 'the function refuses to serve a file that carries a token', async () => {
    await expectStatus(manualPlus, 'token-demo', 'FAILED_PRECONDITION');
  });

  // 6. catalog, daily limits, tracking
  const mk = async (label, fields) => { const u = await signUp(label); if (fields) await db.doc(`users/${u.uid}`).set(fields); return u; };
  const setLimits = (freeDailyLimit, paidDailyLimit) => db.doc('printableSettings/limits').set({ freeDailyLimit, paidDailyLimit });
  const recordsOf = async (uid) => (await db.collection('printableDownloads').where('uid', '==', uid).get()).docs.map((d) => d.data());
  const statuses = (results) => results.reduce((t, r) => ({ ...t, [r.status]: (t[r.status] || 0) + 1 }), {});
  await test('6 Catalog', 'the owner can change Free/Plus, unpublish and disable with no redeploy', async () => {
    const u = await mk('catalog', { plan: 'free' }); const p = await mk('catalog-plus', { plan: 'plus' });
    const id = 'catalog-switch'; await upload(`printables/${id}.pdf`, plusPdf);
    await expectStatus(u, id, 'NOT_FOUND'); // no catalog entry
    await db.doc(`printables/${id}`).set({ access: 'plus', published: false }); await expectStatus(p, id, 'NOT_FOUND');
    await db.doc(`printables/${id}`).set({ access: 'plus', published: true }); await expectStatus(u, id, 'PERMISSION_DENIED'); await expectFile(p, id, plusPdf);
    await db.doc(`printables/${id}`).set({ access: 'free', published: true }); await expectFile(u, id, plusPdf);
    await db.doc(`printables/${id}`).set({ access: 'free', published: true, disabled: true }); await expectStatus(p, id, 'NOT_FOUND');
    await db.doc(`printables/${id}`).set({ published: true }); await expectStatus(u, id, 'PERMISSION_DENIED'); // missing access means Plus
  });
  await test('6 Catalog', 'signed-out callers and anonymous sign-in cannot download a Free resource', async () => {
    await expectStatus(null, FREE, 'UNAUTHENTICATED'); await expectStatus(await signUp('anon', true), FREE, 'UNAUTHENTICATED');
  });
  await test('6 Catalog', 'browsers can read only published catalog entries (disabled ones are hidden by the page) and nothing else new', async () => {
    const u = await mk('reader', { plan: 'free' });
    await db.doc('printables/rules-draft').set({ access: 'free', published: false });
    await db.doc('printables/rules-off').set({ access: 'free', published: true, disabled: true });
    await db.doc('internalAccounts/someone').set({ note: 'x' });
    const get = (who, p) => firestoreAs(who, 'GET', p).then((r) => r.status);
    assert.deepStrictEqual([await get(u, `printables/${FREE}`), await get(null, `printables/${FREE}`)], [200, 200]);
    assert.deepStrictEqual([await get(u, 'printables/rules-draft'), await get(u, 'printables/rules-off'), await get(null, 'printables/rules-draft')], [403, 200, 403]);
    for (const p of ['printableSettings/limits', 'internalAccounts/someone', 'printableDownloads/x', 'printableDownloads/x_2026-01-01_1']) assert.strictEqual(await get(u, p), 403, p);
    const str = (v) => ({ stringValue: v });
    for (const p of [`printables/${FREE}`, 'printables/new-one', 'printableSettings/limits', `internalAccounts/${u.uid}`, 'printableDownloads/forged']) assert.strictEqual((await firestoreAs(u, 'PATCH', p, { access: str('free'), freeDailyLimit: { integerValue: '999999' } })).status, 403, p);
  });
  await test('6 Limits', 'with no setting, Free is limited to 10 a day and Plus and Plus Family to 100 a day (exact boundary)', async () => {
    await db.doc('printableSettings/limits').delete(); // no setting: the defaults apply
    const f = await mk('lim-free', { plan: 'free' });
    const out = []; for (let i = 0; i < 11; i += 1) out.push(await download(f, FREE));
    assert.deepStrictEqual(out.map((r) => r.status), [...Array(10).fill('OK'), 'RESOURCE_EXHAUSTED'], 'Free: first 10 allowed, 11th refused');
    assert.strictEqual(out[10].details?.reason, 'daily-limit');
    // Paid: pre-create slots 1 to 99 for today (exactly the records 99 earlier downloads would have made), so the 100th is allowed and the 101st refused.
    for (const plan of ['plus', 'family']) {
      const m = await mk(`lim-${plan}`, { plan }); const day = chicagoDay(Date.now()); const batch = db.batch();
      for (let n = 1; n <= 99; n += 1) batch.create(db.doc(`printableDownloads/${m.uid}_${day}_${n}`), { uid: m.uid, printableId: 'seeded', access: 'plus', membership: plan, source: 'none', internal: true, at: Timestamp.now(), expireAt: Timestamp.fromMillis(Date.now() + 365 * 864e5) });
      await batch.commit();
      const last = await download(m, PLUS); const over = await download(m, PLUS);
      assert.deepStrictEqual([plan, last.status, over.status, over.details?.reason], [plan, 'OK', 'RESOURCE_EXHAUSTED', 'daily-limit'], `${plan}: 100th allowed, 101st refused`);
    }
  });
  await test('6 Limits', 'limits change with no redeploy, and simultaneous requests cannot exceed them', async () => {
    await setLimits(4, 6);
    const f = await mk('burst-free', { plan: 'free' }); const p = await mk('burst-plus', { plan: 'plus' }); const fam = await mk('burst-fam', { plan: 'family' });
    const free12 = await Promise.all(Array.from({ length: 12 }, () => download(f, FREE)));
    assert.deepStrictEqual(statuses(free12), { OK: 4, RESOURCE_EXHAUSTED: 8 });
    const plus15 = await Promise.all(Array.from({ length: 15 }, () => download(p, PLUS)));
    assert.deepStrictEqual(statuses(plus15), { OK: 6, RESOURCE_EXHAUSTED: 9 }, 'exactly 6 downloads, 9 refused, no HTTP 500 or other status');
    assert.deepStrictEqual(statuses(await Promise.all(Array.from({ length: 9 }, () => download(fam, PLUS)))), { OK: 6, RESOURCE_EXHAUSTED: 3 });
    assert.strictEqual((await recordsOf(f.uid)).length, 4); assert.strictEqual((await recordsOf(p.uid)).length, 6);
    await setLimits(5, 7); assert.strictEqual((await download(f, FREE)).status, 'OK'); assert.strictEqual((await download(f, FREE)).status, 'RESOURCE_EXHAUSTED');
  });
  await test('6 Limits', 'lowering and raising the limit takes effect at once, with no reset and no gap', async () => {
    await setLimits(3, 3);
    const f = await mk('lim-change', { plan: 'free' });
    assert.strictEqual((await download(f, FREE)).status, 'OK'); assert.strictEqual((await download(f, FREE)).status, 'OK');
    await setLimits(1, 1); assert.strictEqual((await download(f, FREE)).status, 'RESOURCE_EXHAUSTED'); // lowered below what was used
    await setLimits(4, 4); assert.strictEqual((await download(f, FREE)).status, 'OK'); assert.strictEqual((await download(f, FREE)).status, 'OK'); assert.strictEqual((await download(f, FREE)).status, 'RESOURCE_EXHAUSTED');
    assert.strictEqual((await recordsOf(f.uid)).length, 4);
  });
  await test('6 Limits', 'refused and failed requests do not use an allowance', async () => {
    await setLimits(2, 2);
    const f = await mk('nocount', { plan: 'free' });
    await expectStatus(f, PLUS, 'PERMISSION_DENIED'); await expectStatus(f, 'no-such-resource', 'NOT_FOUND');
    await db.doc('printables/broken-one').set({ access: 'free', published: true }); await expectStatus(f, 'broken-one', 'NOT_FOUND'); // catalog but no PDF
    assert.strictEqual((await recordsOf(f.uid)).length, 0);
    await expectFile(f, FREE, freePdf); await expectFile(f, FREE, freePdf); await expectStatus(f, FREE, 'RESOURCE_EXHAUSTED');
  });
  await test('6 Tracking', 'one record per authorized download: right fields, membership types, internal flag, 12-month delete date', async () => {
    await setLimits(100, 100);
    const f = await mk('track-free', { plan: 'free', email: 'must-not-be-copied@example.com', displayName: 'Private Name' });
    const p = await mk('track-plus', { plan: 'plus', planSource: 'stripe' }); const fam = await mk('track-fam', { plan: 'family', planSource: 'manual' }); const t = await mk('track-test', { plan: 'plus' });
    await db.doc(`internalAccounts/${t.uid}`).set({ note: 'owner test account' });
    await expectFile(f, FREE, freePdf); await expectFile(p, PLUS, plusPdf); await expectFile(fam, PLUS, plusPdf); await expectFile(t, PLUS, plusPdf);
    await expectStatus(f, PLUS, 'PERMISSION_DENIED');
    for (const [u, membership, source, access, internal, id] of [[f, 'free', 'none', 'free', false, FREE], [p, 'plus', 'stripe', 'plus', false, PLUS], [fam, 'family', 'manual', 'plus', false, PLUS], [t, 'plus', 'none', 'plus', true, PLUS]]) {
      const r = await recordsOf(u.uid); assert.strictEqual(r.length, 1, membership);
      assert.deepStrictEqual(Object.keys(r[0]).sort(), ['access', 'at', 'expireAt', 'internal', 'kind', 'membership', 'printableId', 'source', 'uid']);
      assert.deepStrictEqual([r[0].membership, r[0].source, r[0].access, r[0].internal, r[0].printableId, r[0].kind], [membership, source, access, internal, id, 'student']);
      const months = (r[0].expireAt.toMillis() - r[0].at.toMillis()) / 864e5; assert(months > 364 && months < 367, `delete-after is ${months} days`);
      assert(!/must-not-be-copied|Private Name/.test(JSON.stringify(r)));
    }
  });
  await test('6 Tracking', 'downloads leave the user record, saved-activity credits and assessment credits alone', async () => {
    await setLimits(100, 100);
    const f = await mk('credits-check', { plan: 'free', activitiesCreated: 5, assessmentUses: 5 }); const before = JSON.stringify((await userDoc(f.uid)).data());
    for (let i = 0; i < 3; i += 1) await expectFile(f, FREE, freePdf);
    assert.strictEqual(JSON.stringify((await userDoc(f.uid)).data()), before);
  });
  await db.doc('printableSettings/limits').set({ freeDailyLimit: 1000, paidDailyLimit: 1000 });

  // 7. activity credits
  await test('7 Credits', 'Free account at 5/5: downloads work, user record completely unchanged', async () => {
    const before = await userDoc(free.uid);
    for (let i = 0; i < 5; i += 1) await expectFile(free, FREE, freePdf);
    const after = await userDoc(free.uid);
    assert.deepStrictEqual(after.data(), before.data()); assert(after.updateTime.isEqual(before.updateTime));
    assert.strictEqual((await db.collection(`users/${free.uid}/creationHistory`).get()).size, 0);
  });
  await test('7 Credits', 'downloading creates no user record', async () => { assert.strictEqual((await userDoc(fresh.uid)).exists, false); });
  await test('7 Credits', 'at 4/5: after 5 downloads, real createActivity still allows exactly one more', async () => {
    const u = await signUp('credits');
    await db.doc(`users/${u.uid}`).set({ plan: 'free', activitiesCreated: 4 });
    for (let i = 0; i < 5; i += 1) await expectFile(u, FREE, freePdf);
    assert.strictEqual((await userDoc(u.uid)).data().activitiesCreated, 4);
    const make = (n) => callable('createActivity', u, { requestId: `localtestrequest000${n}`, activity: { title: 't', toolType: 'read-and-race', words: ['a'] } });
    assert.strictEqual((await make(1)).status, 'OK');
    assert.strictEqual((await make(2)).status, 'RESOURCE_EXHAUSTED');
    await expectFile(u, FREE, freePdf);
    assert.strictEqual((await userDoc(u.uid)).data().activitiesCreated, 5);
  });

  // 8. teacher answer keys (kind: 'answer-key'): stored once per printable at printable-keys/<id>.pdf, never a catalog entry of its own
  const KEYED = 'test-keyed-printable'; const KEYED_FREE = 'test-keyed-free-printable'; const NO_KEY = 'test-no-key-printable';
  const keyPdf = Buffer.from('%PDF-1.7\n% local test teacher answer key\n%%EOF\n');
  await upload(`printables/${KEYED}.pdf`, plusPdf); await upload(`printable-keys/${KEYED}.pdf`, keyPdf);
  await upload(`printables/${KEYED_FREE}.pdf`, freePdf); await upload(`printable-keys/${KEYED_FREE}.pdf`, keyPdf);
  await upload(`printables/${NO_KEY}.pdf`, plusPdf); await upload(`printable-keys/${NO_KEY}.pdf`, keyPdf); // key file present, but the catalog does not offer it
  await db.doc(`printables/${KEYED}`).set({ access: 'plus', published: true, hasAnswerKey: true });
  await db.doc(`printables/${KEYED_FREE}`).set({ access: 'free', published: true, hasAnswerKey: true });
  await db.doc(`printables/${NO_KEY}`).set({ access: 'plus', published: true });
  const keyDownload = (user, id) => download(user, id, { kind: 'answer-key' });
  const expectKey = async (user, id) => {
    const r = await keyDownload(user, id);
    assert.strictEqual(r.status, 'OK', `${id}: ${r.status}`);
    assert.strictEqual(sha(Buffer.from(r.result.data, 'base64')), sha(keyPdf), 'key bytes differ');
    assert.notStrictEqual(r.result.fileName, `LiteracyArcade-${id}.pdf`);
  };
  const expectKeyStatus = async (user, id, status) => {
    const r = await keyDownload(user, id); assert.strictEqual(r.status, status, `${id}: expected ${status}, got ${r.status}`); assert(!r.result, 'a result was returned'); return r;
  };
  await test('8 Answer keys', 'signed out, invalid token and anonymous sign-in are refused a key', async () => {
    await expectKeyStatus(null, KEYED, 'UNAUTHENTICATED');
    const r = await callable('getPrintableDownload', null, { id: KEYED, kind: 'answer-key' }, 'not-a-real-token'); assert.strictEqual(r.status, 'UNAUTHENTICATED'); assert(!r.result);
    await expectKeyStatus(await signUp('anon-key', true), KEYED, 'UNAUTHENTICATED');
  });
  await test('8 Answer keys', 'Free and brand-new accounts are refused a key, even for a Free printable (browser-supplied plan ignored)', async () => {
    for (const u of [free, fresh]) {
      for (const id of [KEYED, KEYED_FREE]) { const r = await expectKeyStatus(u, id, 'PERMISSION_DENIED'); assert.strictEqual(r.details.reason, 'plus-required'); }
    }
    const r = await download(free, KEYED_FREE, { kind: 'answer-key', plan: 'plus', tier: 'plus' }); assert.strictEqual(r.status, 'PERMISSION_DENIED');
    await expectFile(free, KEYED_FREE, freePdf); // the Free student printable itself is still available to Free
  });
  await test('8 Answer keys', 'Plus and Plus Family (manual and Stripe) receive the key and the student printable, as different files', async () => {
    for (const u of [manualPlus, manualFamily]) { await expectKey(u, KEYED); await expectKey(u, KEYED_FREE); await expectFile(u, KEYED, plusPdf); }
    for (const [label, price, expected] of [['Plus', PRICE.plus, 'plus'], ['Family', PRICE.family, 'family']]) {
      const u = await signUp(`key-${label.toLowerCase()}`); await setSub(u.uid, 's1', 'active', price); assert.strictEqual(await plan(u.uid), expected);
      await expectKey(u, KEYED); await expectFile(u, KEYED, plusPdf);
    }
  });
  await test('8 Answer keys', 'a canceled subscription loses key access at once', async () => {
    const u = await signUp('key-cancel'); await setSub(u.uid, 's1', 'active'); await expectKey(u, KEYED);
    await setSub(u.uid, 's1', 'canceled'); await expectKeyStatus(u, KEYED, 'PERMISSION_DENIED');
  });
  await test('8 Answer keys', 'a key is offered only where the catalog says so (uploaded file alone, hidden, disabled, missing entry refused)', async () => {
    await expectKeyStatus(manualPlus, NO_KEY, 'NOT_FOUND'); await expectKeyStatus(manualPlus, 'no-such-printable', 'NOT_FOUND');
    await db.doc('printables/keyed-hidden').set({ access: 'plus', published: false, hasAnswerKey: true }); await upload('printable-keys/keyed-hidden.pdf', keyPdf);
    await db.doc('printables/keyed-off').set({ access: 'plus', published: true, hasAnswerKey: true, disabled: true }); await upload('printable-keys/keyed-off.pdf', keyPdf);
    await expectKeyStatus(manualPlus, 'keyed-hidden', 'NOT_FOUND'); await expectKeyStatus(manualPlus, 'keyed-off', 'NOT_FOUND');
    await db.doc('printables/keyed-nofile').set({ access: 'plus', published: true, hasAnswerKey: true }); await expectKeyStatus(manualPlus, 'keyed-nofile', 'NOT_FOUND'); // catalog says yes, file missing
  });
  await test('8 Answer keys', 'invalid kind values and invalid ids are rejected', async () => {
    for (const kind of ['', 'Answer-Key', 'answer_key', 'answer', 'key', 'teacher', null, 0, false, true, [], ['answer-key'], {}]) {
      const r = await download(manualPlus, KEYED, { kind }); assert.strictEqual(r.status, 'INVALID_ARGUMENT', JSON.stringify(kind)); assert(!r.result);
    }
    for (const id of ['../test-keyed-printable', 'printable-keys/test-keyed-printable', 'test-keyed-answer', 'Test-Keyed', '']) await expectKeyStatus(manualPlus, id, 'INVALID_ARGUMENT');
  });
  await test('8 Answer keys', 'student downloads are unchanged: kind omitted equals kind "student"; no kind ever returns the key', async () => {
    const a = await download(manualPlus, KEYED); const b = await download(manualPlus, KEYED, { kind: 'student' });
    assert.strictEqual(a.status, 'OK'); assert.strictEqual(b.status, 'OK'); assert.strictEqual(a.result.data, b.result.data);
    assert.strictEqual(sha(Buffer.from(a.result.data, 'base64')), sha(plusPdf));
  });
  await test('8 Answer keys', 'the function refuses a key file that carries a download token', async () => {
    await db.doc('printables/keyed-token').set({ access: 'plus', published: true, hasAnswerKey: true });
    await upload('printable-keys/keyed-token.pdf', keyPdf); await bucket.file('printable-keys/keyed-token.pdf').setMetadata({ metadata: { firebaseStorageDownloadTokens: 'local-test-token' } });
    await expectKeyStatus(manualPlus, 'keyed-token', 'FAILED_PRECONDITION');
  });
  await test('8 Answer keys', 'direct Storage access to a key is refused for signed-out, Free, Plus and Family', async () => {
    const name = `printable-keys/${KEYED}.pdf`; const url = `http://${ST}/v0/b/${BUCKET}/o/${encodeURIComponent(name)}`;
    for (const user of [null, free, manualPlus, manualFamily]) {
      const headers = user ? { Authorization: `Firebase ${user.token}` } : {};
      for (const [u, init] of [[`${url}?alt=media`, {}], [url, {}], [url, { method: 'DELETE' }]]) assert([401, 403].includes((await fetch(u, { ...init, headers })).status), `${init.method || 'GET'} ${u}`);
    }
    assert.strictEqual((await bucket.file(name).exists())[0], true);
  });
  await test('8 Answer keys', 'the catalog is the only thing browsers can read: no key entry or key path exists, and a key download uses no student allowance', async () => {
    await setLimits(2, 2);
    const p = await mk('key-allowance', { plan: 'plus' });
    await expectFile(p, KEYED, plusPdf); await expectKey(p, KEYED); await expectKey(p, KEYED); await expectFile(p, KEYED, plusPdf);
    await expectStatus(p, KEYED, 'RESOURCE_EXHAUSTED'); // 3rd student download over the limit of 2
    await expectKey(p, KEYED_FREE).then(() => assert.fail('third key should be over the key limit'), (e) => assert(/RESOURCE_EXHAUSTED/.test(e.message)));
    const recs = await recordsOf(p.uid); assert.deepStrictEqual(recs.map((r) => r.kind).sort(), ['answer-key', 'answer-key', 'student', 'student']);
    for (const r of recs) assert.deepStrictEqual(Object.keys(r).sort(), ['access', 'at', 'expireAt', 'internal', 'kind', 'membership', 'printableId', 'source', 'uid']);
    assert(recs.every((r) => !/@|name/i.test(JSON.stringify({ ...r, kind: undefined }))));
    assert.strictEqual((await firestoreAs(manualPlus, 'GET', 'printables/keyed-nofile').then((r) => r.status)), 200); // published catalog entries are public (they hold no key path)
    const entry = await firestoreAs(null, 'GET', `printables/${KEYED}`).then((r) => r.json()); assert(!/printable-keys|\.pdf/.test(JSON.stringify(entry)));
    await setLimits(1000, 1000);
  });

  let group = '';
  for (const [g, name, outcome] of results) { if (g !== group) { group = g; console.log(`\n${g}`); } console.log(`  ${outcome}  ${name}`); }
  console.log('\nObserved behaviour:'); findings.forEach((f) => console.log('  - ' + f));
  const failed = results.filter((r) => r[2] !== 'PASS').length;
  console.log(`\nE2E: ${results.length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
