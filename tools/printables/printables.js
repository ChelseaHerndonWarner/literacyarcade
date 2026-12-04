#!/usr/bin/env node
// Owner administration for the Printable Library. EVERY command is a DRY RUN unless you add --apply.
// A dry run reads nothing and writes nothing: it checks your input and prints exactly what would change.
//
//   node tools/printables/printables.js add <id> --title "..." --skill-area vowel-teams --skill "..." \
//        --type color-by-sound --theme winter,christmas --access free|plus --description "..." \
//        [--subtitle "..."] [--skill-detail "..."] [--search "ow,snow,cow"] [--order 10] [--pages 2]
//        [--grade 4] [--has-answer-key]   (grade shows as "Grade 4"; --has-answer-key means a teacher answer key is stored privately
//        as printable-keys/<id>.pdf and is served, to Plus and Plus Family only, through the SAME entry; there is no entry or preview of a key)
//        (--pages: how many pages the student PDF has, from the make-previews.js output; previews always show page 1 only)
//        (creates an UNPUBLISHED catalog entry; refuses to overwrite an existing one)
//   node tools/printables/printables.js set-access <id> free|plus
//   node tools/printables/printables.js check <id> --pdf <student.pdf> --access free|plus [--key <teacher-answer-key.pdf>] [--live]
//        (offline: the PDF is a real student PDF and the preview images match the access; --live also compares with the
//         catalog entry and the uploaded file in the private bucket, and prints what to confirm by eye)
//   node tools/printables/printables.js publish <id> --pdf <student.pdf> [--key <teacher-answer-key.pdf>]
//        (checks previews AND that the uploaded PDF is this file; --key is required when the entry has hasAnswerKey)
//   node tools/printables/printables.js unpublish <id>
//   node tools/printables/printables.js disable <id>      (emergency stop: hidden and no downloads)
//   node tools/printables/printables.js enable <id>
//   node tools/printables/printables.js limits --free 10 --paid 100
//   node tools/printables/printables.js internal add <uid> [--note "owner test account"]
//   node tools/printables/printables.js internal remove <uid>
//   node tools/printables/printables.js list              (reads the catalog; needs credentials; changes nothing)
//   node tools/printables/printables.js purge [--apply]   (12-month retention: counts, then with --apply deletes, download
//        records whose delete-after date has passed, except records of the current and previous day (they are the account's
//        daily allowance, so a clean-up can never restore it); the count needs credentials but changes nothing)
//
// Writing (--apply) needs: administrator credentials (GOOGLE_APPLICATION_CREDENTIALS pointing at an
// owner key kept OUTSIDE this repository, or the Firestore emulator via FIRESTORE_EMULATOR_HOST) and,
// for the real project, LA_CONFIRM_PRODUCTION=literacy-arcade. Do not run --apply against production until
// the owner has approved that step. Never put keys, emails or student data in this repository.
//
// Run from the repository root so the preview images in images/printables/ can be checked.
const fs = require('fs');
const path = require('path');

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UID = /^[A-Za-z0-9]{20,40}$/;
const PROJECT = 'literacy-arcade';
const SIZES = { free: { thumb: [425, 550], preview: [850, 1100] }, plus: { thumb: [300, 388], preview: [600, 776] } };
const TAXONOMY_FILE = path.join(__dirname, '..', '..', 'printable-library-data.js');

class UserError extends Error {}
const fail = (message) => { throw new UserError(message); };

function parse(argv) {
  const positional = []; const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const name = argv[i].slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[name] = true; else { flags[name] = next; i += 1; }
    } else positional.push(argv[i]);
  }
  return { positional, flags };
}

function taxonomy() {
  const lists = require(TAXONOMY_FILE);
  const ids = (list) => list.map((item) => item.id);
  return { skills: ids(lists.PRINTABLE_LIBRARY_SKILLS), types: ids(lists.PRINTABLE_LIBRARY_TYPES), themes: ids(lists.PRINTABLE_LIBRARY_THEMES) };
}

const { decode, marginShare } = require('./png');
// A Plus preview must show the watermark (measured in the image margins, see png.js); a Free preview must be the clean page.
const WATERMARK_MIN = 0.03;
const CLEAN_MAX = 0.005;

// Free resources must use the complete-page previews and Plus resources the reduced, watermarked ones.
// Checks the real pixels as well as the size, so a Free image cannot be passed off as a Plus preview.
function checkPreviews(id, access, root) {
  const problems = [];
  for (const [kind, expected] of Object.entries(SIZES[access])) {
    const rel = path.join('images', 'printables', `${id}-${kind}.png`);
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) { problems.push(`missing ${rel} (make it with make-previews.js --tier ${access})`); continue; }
    let image;
    try { image = decode(file); } catch (error) { problems.push(error.message); continue; }
    if (image.w !== expected[0] || image.h !== expected[1]) { problems.push(`${rel} is ${image.w}x${image.h}; a ${access} ${kind} must be ${expected.join('x')} (re-make it with --tier ${access})`); continue; }
    const share = marginShare(image);
    if (access === 'plus' && share < WATERMARK_MIN) problems.push(`${rel} does not show the "Literacy Arcade - Preview" watermark (re-make it with make-previews.js --tier plus)`);
    if (access === 'free' && share > CLEAN_MAX) problems.push(`${rel} has a watermark or marks in the margins; a Free ${kind} must be the complete clean page (re-make it with --tier free)`);
  }
  return problems;
}


const crypto = require('crypto');
const FORBIDDEN_PDF = /(answer|proof|\bkey\b|[_\-. ]key[_\-. ]|teacher|solution|editable|source|master)/i;

// Facts about the local student PDF; md5 (base64) is the same form Cloud Storage reports as md5Hash.
function pdfFacts(file) {
  if (!file || file === true) fail('give --pdf <the finished student PDF>');
  if (!/\.pdf$/i.test(file) || FORBIDDEN_PDF.test(file)) fail('--pdf must be the student PDF (not an answer key, proof, teacher copy or source)');
  if (!/student/i.test(path.basename(file))) fail('the PDF file name must contain "student"');
  if (!fs.existsSync(file)) fail(`${file} does not exist`);
  const bytes = fs.readFileSync(file);
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') fail(`${file} is not a PDF`);
  if (bytes.length > 7 * 1024 * 1024) fail('the PDF is larger than 7 MB, which the download function will not deliver');
  const counts = bytes.toString('latin1').match(/\/Count\s+(\d+)/g); // present only when the page tree is not compressed
  const pages = counts ? Math.max(...counts.map((c) => Number(c.replace(/\D/g, '')))) : null;
  return { pages, size: bytes.length, md5: crypto.createHash('md5').update(bytes).digest('base64'), sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

// Facts about a local teacher answer key PDF. Its name must say so, so a student PDF is never uploaded as a key by mistake.
function keyFacts(file) {
  if (!file || file === true) fail('give --key <the teacher answer key PDF>');
  if (!/\.pdf$/i.test(file) || !/(answer[_\-. ]?key|teacher)/i.test(path.basename(file))) fail('--key must be the teacher answer key PDF (its file name must contain "answer_key" or "teacher")');
  if (!fs.existsSync(file)) fail(`${file} does not exist`);
  const bytes = fs.readFileSync(file);
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') fail(`${file} is not a PDF`);
  if (bytes.length > 7 * 1024 * 1024) fail('the key PDF is larger than 7 MB, which the download function will not deliver');
  return { size: bytes.length, md5: crypto.createHash('md5').update(bytes).digest('base64'), sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

// Compares the local PDF with the uploaded one (and the catalog entry) so a worksheet cannot be published with the wrong file.
async function liveChecks({ id, pdf, key, access, db, bucketInfo, log }) {
  const problems = []; const need = ['title', 'skillArea', 'skill', 'type', 'description'];
  const catalog = await db.doc(`printables/${id}`).get();
  if (!catalog.exists) problems.push(`the catalog has no printables/${id} entry (run add first)`);
  else {
    const c = catalog.data();
    for (const f of need) if (!c[f] || (typeof c[f] === 'string' && !c[f].trim())) problems.push(`the catalog entry is missing ${f}`);
    if (pdf.pages !== null && (c.pages || 1) !== pdf.pages) problems.push(`the catalog says ${c.pages || 1} page(s) but the PDF has ${pdf.pages} (set --pages ${pdf.pages})`);
    if ((c.access === 'free' ? 'free' : 'plus') !== access) problems.push(`the catalog says ${c.access === 'free' ? 'free' : 'plus'} but --access is ${access}`);
    log(`  catalog: "${c.title}"${c.subtitle ? ` / "${c.subtitle}"` : ''} | ${c.skill} | ${c.type} | ${[].concat(c.theme || 'none').join(',')} | ${c.access || '(no access: Plus)'} | published=${c.published === true} disabled=${c.disabled === true}`);
    log(`  description: ${c.description || '(none)'}`);
  }
  const wantsKey = catalog.exists && catalog.data().hasAnswerKey === true;
  if (wantsKey && !key) problems.push('the catalog entry has hasAnswerKey: true, so give --key <the teacher answer key PDF> to check the uploaded key');
  if (!wantsKey && key && catalog.exists) problems.push('--key was given but the catalog entry does not have hasAnswerKey: true (add it with the add command, or remove --key)');
  if (wantsKey && key) {
    const k = await bucketInfo(id, 'answer-key');
    if (!k.exists) problems.push(`no uploaded teacher answer key at printable-keys/${id}.pdf in the private bucket`);
    else {
      if (k.md5Hash !== key.md5) problems.push('the uploaded teacher answer key is NOT the same file as --key (different contents)');
      if (k.metadata?.firebaseStorageDownloadTokens) problems.push('the uploaded teacher answer key carries a Firebase download token (remove it)');
      log(`  uploaded teacher answer key: ${k.size} bytes, ${k.md5Hash === key.md5 ? 'identical to the local key' : 'DIFFERENT from the local key'}`);
    }
  }
  const remote = await bucketInfo(id);
  if (!remote.exists) problems.push(`no uploaded PDF at printables/${id}.pdf in the private bucket`);
  else {
    if (remote.md5Hash !== pdf.md5) problems.push('the uploaded PDF is NOT the same file as --pdf (different contents)');
    if (remote.metadata?.firebaseStorageDownloadTokens) problems.push('the uploaded PDF carries a Firebase download token (remove it)');
    log(`  uploaded file: ${remote.size} bytes, ${remote.md5Hash === pdf.md5 ? 'identical to the local PDF' : 'DIFFERENT from the local PDF'}`);
  }
  return problems;
}

function defaultBucketInfo(root, env) {
  return async (id, kind) => {
    const { createRequire } = require('module');
    const req = createRequire(path.join(root, 'functions', 'package.json'));
    const admin = req('firebase-admin');
    if (!admin.apps.length) admin.initializeApp({ projectId: env.FIRESTORE_EMULATOR_HOST ? `demo-${PROJECT}` : PROJECT });
    const { BUCKET_NAME } = req('./printable-download');
    const file = admin.storage().bucket(BUCKET_NAME).file(kind === 'answer-key' ? `printable-keys/${id}.pdf` : `printables/${id}.pdf`);
    const [exists] = await file.exists();
    if (!exists) return { exists: false };
    const [m] = await file.getMetadata();
    return { exists: true, size: m.size, md5Hash: m.md5Hash, metadata: m.metadata };
  };
}

const text = (value, name, max, required) => {
  if (value === undefined || value === true) { if (required) fail(`--${name} is required`); return undefined; }
  const v = String(value).trim();
  if (!v && required) fail(`--${name} is required`);
  if (v.length > max) fail(`--${name} is longer than ${max} characters`);
  return v || undefined;
};
const listOf = (value, allowed, name) => {
  const items = String(value || '').split(',').map((v) => v.trim()).filter(Boolean);
  const unknown = items.filter((v) => !allowed.includes(v));
  if (!items.length || unknown.length) fail(`--${name} must use ids from: ${allowed.join(', ')}${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}`);
  return items;
};
const idArg = (value) => { if (!ID.test(value || '') || value.length > 80 || value.includes('answer')) fail('the printable id must be lower-case letters, digits and hyphens (no "answer")'); return value; };
const accessArg = (value) => { if (value !== 'free' && value !== 'plus') fail('access must be exactly "free" or "plus"'); return value; };
const pagesArg = (value) => { const n = Number(value); if (!Number.isInteger(n) || n < 1 || n > 20) fail('--pages must be a whole number from 1 to 20 (the number of pages in the student PDF)'); return n; };
const limitArg = (value, name) => { const n = Number(value); if (!Number.isInteger(n) || n < 1 || n > 10000) fail(`--${name} must be a whole number from 1 to 10000`); return n; };

// Each command returns { ops: [{ op, path, data, note }] } describing the writes it would make.
function plan(command, positional, flags, ctx) {
  const root = ctx.root;
  const [first, second] = positional;
  switch (command) {
    case 'add': {
      const id = idArg(first); const t = taxonomy();
      const access = accessArg(flags.access);
      const data = {
        title: text(flags.title, 'title', 120, true),
        subtitle: text(flags.subtitle, 'subtitle', 120),
        skillArea: listOf(flags['skill-area'], t.skills, 'skill-area')[0],
        skill: text(flags.skill, 'skill', 160, true),
        skillDetail: text(flags['skill-detail'], 'skill-detail', 120),
        pages: flags.pages === undefined ? undefined : pagesArg(flags.pages),
        type: listOf(flags.type, t.types, 'type')[0],
        theme: listOf(flags.theme || 'none', t.themes, 'theme'),
        description: text(flags.description, 'description', 400, true),
        searchTerms: String(flags.search === true ? '' : flags.search || '').split(',').map((v) => v.trim()).filter(Boolean).slice(0, 30),
        access, published: false, disabled: false,
      };
      if (flags.grade !== undefined) { const g = Number(flags.grade); if (!Number.isInteger(g) || g < 1 || g > 12) fail('--grade must be a whole number from 1 to 12'); data.grade = g; }
      if (flags['has-answer-key'] === true) data.hasAnswerKey = true;
      if (flags.order !== undefined) { const n = Number(flags.order); if (!Number.isFinite(n)) fail('--order must be a number'); data.order = n; }
      Object.keys(data).forEach((k) => data[k] === undefined && delete data[k]);
      if (data.theme.length === 1) data.theme = data.theme[0];
      return { ops: [{ op: 'create', path: `printables/${id}`, data, note: 'new entry, NOT published yet; upload the PDF and make the previews, then publish' }] };
    }
    case 'set-access': {
      const id = idArg(first); const access = accessArg(second);
      // Moving a worksheet to Plus is only allowed once its public previews are the reduced, watermarked ones.
      return { ops: [{ op: 'update', path: `printables/${id}`, data: { access }, needs: access === 'plus' ? { previewsFor: id, access: 'plus' } : undefined, note: access === 'plus' ? 'downloads change at once; the public preview images must already be the watermarked Plus versions' : 'downloads change at once; Free worksheets should show the complete-page preview' }] };
    }
    case 'publish': {
      const id = idArg(first);
      return { ops: [{ op: 'update', path: `printables/${id}`, data: { published: true, disabled: false }, needs: { previewsFor: id, pdf: flags.pdf, key: flags.key }, note: 'visible and downloadable' }] };
    }
    case 'check': {
      const id = idArg(first); const access = accessArg(flags.access);
      return { ops: [], check: { id, access, pdf: flags.pdf, key: flags.key, live: flags.live === true } };
    }
    case 'unpublish': return { ops: [{ op: 'update', path: `printables/${idArg(first)}`, data: { published: false }, note: 'hidden; downloads refused' }] };
    case 'disable': return { ops: [{ op: 'update', path: `printables/${idArg(first)}`, data: { disabled: true }, note: 'emergency stop: downloads refused at once' }] };
    case 'enable': return { ops: [{ op: 'update', path: `printables/${idArg(first)}`, data: { disabled: false } }] };
    case 'limits': {
      if (flags.free === undefined && flags.paid === undefined) fail('give --free and/or --paid');
      const data = {};
      if (flags.free !== undefined) data.freeDailyLimit = limitArg(flags.free, 'free');
      if (flags.paid !== undefined) data.paidDailyLimit = limitArg(flags.paid, 'paid');
      return { ops: [{ op: 'merge', path: 'printableSettings/limits', data, note: 'daily downloads per account; applies at once; not advertised to members' }] };
    }
    case 'internal': {
      const sub = first; const uid = second;
      if (!UID.test(uid || '')) fail('give the account user ID (copy it from Firebase console > Authentication)');
      if (sub === 'add') return { ops: [{ op: 'set', path: `internalAccounts/${uid}`, data: { note: text(flags.note, 'note', 80) || 'internal test account' }, note: 'its downloads are flagged internal and excluded from customer figures' }] };
      if (sub === 'remove') return { ops: [{ op: 'delete', path: `internalAccounts/${uid}` }] };
      return fail('use: internal add <uid> | internal remove <uid>');
    }
    case 'list': return { ops: [], read: true };
    case 'purge': return { ops: [], read: true, purge: true };
    default: return fail(`unknown command "${command || ''}". Commands: add, set-access, publish, unpublish, disable, enable, limits, internal, list`);
  }
}

async function run(argv, ctx = {}) {
  const log = ctx.log || console.log;
  const env = ctx.env || process.env;
  const root = ctx.root || process.cwd();
  const { positional, flags } = parse(argv);
  const [command, ...rest] = positional;
  const { ops, read, purge, check } = plan(command, rest, flags, { root });
  const apply = flags.apply === true;
  const out = { applied: false, ops };

  // Preview images must match the access before anything is published.
  for (const o of ops) {
    if (o.needs?.previewsFor) {
      if (!o.needs.access && !flags.access && !apply) log('note: the entry access is read from the catalog when applied, and the preview images are checked against it (add --access free|plus to check them now).');
      const access = o.needs.access || flags.access;
      if (access === 'free' || access === 'plus') {
        const problems = checkPreviews(o.needs.previewsFor, access, root);
        if (problems.length) fail(`not ready to publish:\n  - ${problems.join('\n  - ')}`);
      }
    }
  }

  if (check) {
    const problems = checkPreviews(check.id, check.access, root);
    let pdf = null;
    try { pdf = pdfFacts(check.pdf); } catch (error) { problems.push(error.message); }
    let key = null;
    if (check.key !== undefined) { try { key = keyFacts(check.key); } catch (error) { problems.push(error.message); } }
    log(`CHECK ${check.id} (${check.access}) — reads only, changes nothing`);
    if (pdf) log(`  student PDF: ${pdf.pages === null ? 'page count not readable here (confirm it from the make-previews.js output)' : `${pdf.pages} page(s)`}, ${pdf.size} bytes, sha256 ${pdf.sha256.slice(0, 16)}…, md5 ${pdf.md5}`);
    log(`  preview images: ${['thumb', 'preview'].map((k) => `${check.id}-${k}.png`).join(', ')} (size and watermark checked)`);
    if (key) log(`  teacher answer key: ${key.size} bytes, sha256 ${key.sha256.slice(0, 16)}…, md5 ${key.md5} (never previewed or published)`);
    if (check.live && pdf) {
      const env2 = ctx.env || process.env;
      if (!env2.FIRESTORE_EMULATOR_HOST && env2.LA_CONFIRM_PRODUCTION !== PROJECT) fail(`refusing: --live reads the real "${PROJECT}" project. Set LA_CONFIRM_PRODUCTION=${PROJECT} only after the owner has approved this step.`);
      const db = ctx.db || (() => { const { createRequire } = require('module'); const a = createRequire(path.join(root, 'functions', 'package.json'))('firebase-admin'); if (!a.apps.length) a.initializeApp({ projectId: env2.FIRESTORE_EMULATOR_HOST ? `demo-${PROJECT}` : PROJECT }); return a.firestore(); })();
      problems.push(...await liveChecks({ id: check.id, pdf, key, access: check.access, db, bucketInfo: ctx.bucketInfo || defaultBucketInfo(root, env2), log }));
    } else if (!check.live) log('  live checks skipped (add --live, with credentials, to compare with the catalog and the uploaded file)');
    log('  CONFIRM BY EYE: the title, description, thumbnail and preview all show THIS worksheet, and the PDF is the finished student page.');
    log(problems.length ? `NOT READY:\n  - ${problems.join('\n  - ')}` : 'READY (all automatic checks passed)');
    out.ready = problems.length === 0;
    return out;
  }

  if (!apply && !read) {
    log('DRY RUN (nothing read, nothing written). Add --apply to make these changes.');
    for (const o of ops) log(`  ${o.op.toUpperCase()} ${o.path}${o.data ? ' ' + JSON.stringify(o.data) : ''}${o.note ? `\n      ${o.note}` : ''}`);
    return out;
  }

  const emulator = Boolean(env.FIRESTORE_EMULATOR_HOST);
  if (!emulator && env.LA_CONFIRM_PRODUCTION !== PROJECT) {
    fail(`refusing: this would use the real "${PROJECT}" project. Set LA_CONFIRM_PRODUCTION=${PROJECT} only after the owner has approved this step.`);
  }
  const db = ctx.db || (() => {
    const { createRequire } = require('module');
    const admin = createRequire(path.join(root, 'functions', 'package.json'))('firebase-admin');
    admin.initializeApp({ projectId: emulator ? `demo-${PROJECT}` : PROJECT });
    return admin.firestore();
  })();

  if (purge) {
    // 12-month retention. Records are today's allowance (record id {uid}_{day}_{n}), so records of the current and previous
    // Chicago day are NEVER removed, whatever their delete-after date says: a clean-up cannot restore an account's allowance.
    const now = ctx.now ? ctx.now() : new Date();
    const chicagoDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
    const protectFrom = chicagoDay(now.getTime() - 86400000);
    let count = 0; let keptRecent = 0;
    for (;;) {
      const due = await db.collection('printableDownloads').where('expireAt', '<=', now).limit(200).get();
      if (due.empty || !due.docs.length) break;
      let removed = 0;
      for (const doc of due.docs) {
        const day = /_(\d{4}-\d{2}-\d{2})_\d+$/.exec(doc.id || '');
        if (day && day[1] >= protectFrom) { keptRecent += 1; continue; }
        count += 1;
        if (apply) { await doc.ref.delete(); removed += 1; }
      }
      if (!apply || removed === 0) break; // a dry run reports the first batch only; stop if nothing in a batch can be removed
    }
    const summary = { printableDownloads: count, keptBecauseCurrentOrPreviousDay: keptRecent };
    log(`${apply ? 'DELETED' : 'WOULD DELETE (dry run, first batch only; add --apply)'}: ${JSON.stringify(summary)}`);
    out.applied = apply; out.summary = summary;
    return out;
  }
  if (read) {
    const snap = await db.collection('printables').get();
    snap.forEach((d) => { const v = d.data(); log(`${d.id}  ${v.access || '(no access: Plus)'}  ${v.published ? 'published' : 'draft'}${v.disabled ? ' DISABLED' : ''}  ${v.title || ''}`); });
    return out;
  }

  for (const o of ops) {
    const ref = db.doc(o.path);
    const before = await ref.get();
    if (o.op === 'create' && before.exists) fail(`${o.path} already exists; use set-access, publish and the other commands to change it`);
    if (o.op === 'update' && !before.exists) fail(`${o.path} does not exist; add it first`);
    if (o.needs?.previewsFor && o.op === 'update' && o.data.published === true) {
      if (!o.needs.pdf && !flags['skip-pdf-check']) fail('publish needs --pdf <the student PDF> so the uploaded file can be matched (or --skip-pdf-check if you accept the risk)');
      if (o.needs.pdf) {
        const accessNow = before.data().access === 'free' ? 'free' : 'plus';
        const problems = await liveChecks({ id: o.needs.previewsFor, pdf: pdfFacts(o.needs.pdf), key: o.needs.key === undefined ? null : keyFacts(o.needs.key), access: accessNow, db, bucketInfo: ctx.bucketInfo || defaultBucketInfo(root, env), log: () => {} });
        if (problems.length) fail(`not ready to publish:\n  - ${problems.join('\n  - ')}`);
      }
    }
    if (o.needs?.previewsFor) {
      const access = o.needs.access || (before.data().access === 'free' ? 'free' : 'plus');
      const problems = checkPreviews(o.needs.previewsFor, access, root);
      if (problems.length) fail(`not ready to publish (${access}):\n  - ${problems.join('\n  - ')}`);
    }
    log(`${o.op.toUpperCase()} ${o.path}`);
    if (before.exists) log(`  before: ${JSON.stringify(before.data())}`);
    if (o.op === 'create') await ref.create(o.data);
    else if (o.op === 'update') await ref.update(o.data);
    else if (o.op === 'merge') await ref.set(o.data, { merge: true });
    else if (o.op === 'set') await ref.set(o.data);
    else if (o.op === 'delete') await ref.delete();
    log('  done');
  }
  out.applied = true;
  return out;
}

module.exports = { run, plan, parse, checkPreviews, pdfFacts, keyFacts, UserError };

if (require.main === module) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof UserError ? `Error: ${error.message}` : error);
    process.exit(1);
  });
}
