// Secure delivery of Printable Library PDFs (the getPrintableDownload callable).
//
// PDFs live in a private Cloud Storage bucket with public access prevention. No visitor has any
// permission on it, so this function is the only way to get one. The file is returned in the
// response itself: no download URL is ever created.
//
// Who may download what is decided by Firestore, so the owner can change it without redeploying:
//   printables/{id}              access: 'free' | 'plus' (anything else, or missing, means Plus);
//                                published: true is required; disabled: true stops downloads at once.
//                                The PDF is stored once, at printables/{id}.pdf.
//   printableSettings/limits     freeDailyLimit, paidDailyLimit (whole numbers; defaults 10 and 100).
//   internalAccounts/{uid}       exists = a test or owner account (flagged in the records).
//   printableDownloads/{uid}_{day}_{n}   one record per authorized download; see "Daily allowance" below.
// Only server code (this function and the Admin SDK) can write any of these; firestore.rules lets a
// browser read only published catalog entries.
//
// Plus and Plus Family have identical access (isPaidPlan), whether the plan comes from Stripe or a
// manual grant (entitlements.js). Their records keep the two levels apart.
//
// Daily allowance (technical safeguard against bulk downloading, not an advertised membership limit):
// the download RECORD is the allowance. Record n of an account's day has the document ID {uid}_{day}_{n}
// and is created with create() (atomic: it fails if the ID exists, it never overwrites). A request
// takes the next free slot n, counting up from the number of records already made today, and may only
// use slots 1 to the limit; when none is free it is refused. Slot numbers stop at the limit, so
// simultaneous requests can never exceed it, and no request reads-then-writes a shared document, so
// there are no locks, no waiting, and no retry loop. The day is the America/Chicago calendar day.
// The slot count uses the built-in document-ID ordering (a prefix range), so NO new Firestore index is needed.
// Order of work: checks, early allowance check (so an account already at its limit costs no storage
// reads), file checks and the whole file read, THEN the slot is claimed, then the file is returned.
// Failed, missing or refused requests therefore never use an allowance.
// Limits: a limit change applies to requests that START after it; a request already past its limit
// read may still use a slot allowed by the older limit (so at most the in-flight requests can pass a
// lowered limit). Remaining case: if the client disconnects (or the response fails) after the record is
// created, that download is still counted although the file was not received; the window is the time
// to send the response. Downloads never touch users/{uid}, so they never use a saved-activity or
// assessment credit.
//
// A record holds only: user ID, printable ID, the printable's access at the time, membership level,
// plan source, internal flag, time and a delete-after date (12 months). No name, email or student data.
// Records of the current and previous day are never removed by the retention tool, so it cannot restore
// an account's allowance.

const { effectivePlan, isPaidPlan } = require('./entitlements');

// A dedicated private Cloud Storage bucket that is NOT linked to Firebase Storage. Firebase
// "download token" links bypass storage rules, but they only work on Firebase-linked buckets.
const BUCKET_NAME = 'literacy-arcade-private-printables';
// The function runs as its own narrow service account (created before the first deploy), not the
// project's default account. It needs only: Storage Object Viewer on the bucket, Cloud Datastore
// User (it writes download records) and Logs Writer. It has no downloadable keys.
const SERVICE_ACCOUNT = 'printable-downloader@literacy-arcade.iam.gserviceaccount.com';
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID_LENGTH = 80;
// Callable responses are limited in size and base64 adds a third, so keep files well below it.
const MAX_PDF_BYTES = 7 * 1024 * 1024;
const DEFAULT_LIMITS = { free: 10, paid: 100 };
const MAX_CONFIGURED_LIMIT = 10000;
const RETENTION_MONTHS = 12;
const SOURCES = new Set(['stripe', 'manual', 'none']);
const ALREADY_EXISTS = 6; // gRPC status code of a create() on an existing document

function isValidPrintableId(id) {
  // "answer" is refused so an answer key can never be requested, even if uploaded by mistake.
  return typeof id === 'string' && id.length <= MAX_ID_LENGTH && ID_PATTERN.test(id) && !id.includes('answer');
}

const storagePath = (id) => `printables/${id}.pdf`;
const accessOf = (catalog) => (catalog?.access === 'free' ? 'free' : 'plus');
const isAvailable = (catalog) => Boolean(catalog) && catalog.published === true && catalog.disabled !== true;
const alreadyExists = (error) => error?.code === ALREADY_EXISTS || /\bALREADY_EXISTS\b/.test(String(error?.message || ''));

// A bad configured value falls back to the default instead of blocking or unlocking everyone.
function readLimits(settings) {
  const valid = (n) => Number.isInteger(n) && n >= 1 && n <= MAX_CONFIGURED_LIMIT;
  return {
    free: valid(settings?.freeDailyLimit) ? settings.freeDailyLimit : DEFAULT_LIMITS.free,
    paid: valid(settings?.paidDailyLimit) ? settings.paidDailyLimit : DEFAULT_LIMITS.paid,
  };
}

function chicagoDay(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

function addMonths(ms, months) {
  const d = new Date(ms);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.getTime();
}

const slotId = (uid, day, n) => `${uid}_${day}_${n}`;

// Dependencies are passed in so the access rules can be tested without Firebase.
function createPrintableDownloadHandler({ db, getBucket, HttpsError, logger, FieldValue, Timestamp, FieldPath, now = () => Date.now() }) {
  const records = () => db.collection('printableDownloads');
  const limitError = () => new HttpsError('resource-exhausted', 'Daily download limit reached. Please try again tomorrow.', { reason: 'daily-limit' });

  return async function getPrintableDownload(request) {
    const uid = request.auth?.uid;
    if (!uid || request.auth.token?.firebase?.sign_in_provider === 'anonymous') {
      throw new HttpsError('unauthenticated', 'Sign in to download printables.');
    }

    const id = request.data?.id;
    if (!isValidPrintableId(id)) {
      throw new HttpsError('invalid-argument', 'Missing or invalid printable id.');
    }

    const [catalogSnap, userSnap] = await Promise.all([
      db.collection('printables').doc(id).get(),
      db.collection('users').doc(uid).get(),
    ]);
    const catalog = catalogSnap.exists ? catalogSnap.data() : null;
    if (!isAvailable(catalog)) {
      throw new HttpsError('not-found', 'This printable is not available.');
    }

    const userData = userSnap.exists ? userSnap.data() : undefined;
    const access = accessOf(catalog);
    const plan = effectivePlan(userData);
    const paid = isPaidPlan(plan);
    if (access === 'plus' && !paid) {
      throw new HttpsError('permission-denied', 'This printable requires Plus or Plus Family.', { reason: 'plus-required' });
    }

    // Early allowance check: an account already at its limit costs no storage reads. This count is only a hint
    // and a shortcut; the atomic slot claim below is what enforces the limit.
    const nowMs = now();
    const day = chicagoDay(nowMs);
    const [settingsSnap, internalSnap] = await Promise.all([
      db.collection('printableSettings').doc('limits').get(),
      db.collection('internalAccounts').doc(uid).get(),
    ]);
    const limits = readLimits(settingsSnap.exists ? settingsSnap.data() : undefined);
    const limit = paid ? limits.paid : limits.free;
    const prefix = `${uid}_${day}_`;
    const countSnap = await records()
      .where(FieldPath.documentId(), '>=', prefix)
      .where(FieldPath.documentId(), '<', `${prefix}`)
      .count()
      .get();
    const used = countSnap.data().count;
    if (used >= limit) throw limitError();

    // Check the file before anything is counted, so a missing or broken file never uses an allowance.
    const file = getBucket().file(storagePath(id));
    const [exists] = await file.exists();
    if (!exists) {
      logger.error('Published printable has no PDF in storage.', { id });
      throw new HttpsError('not-found', 'This printable is not available.');
    }
    const [metadata] = await file.getMetadata();
    // A token means a link may exist that works without signing in (for example the file was
    // uploaded through Firebase). Refuse to serve it so the mistake is noticed and fixed.
    if (metadata.metadata?.firebaseStorageDownloadTokens) {
      logger.error('Printable has a Firebase download token; remove it.', { id });
      throw new HttpsError('failed-precondition', 'This printable cannot be downloaded right now.');
    }
    if (!(Number(metadata.size) <= MAX_PDF_BYTES)) {
      logger.error('Printable is too large to deliver.', { id, size: metadata.size });
      throw new HttpsError('failed-precondition', 'This printable cannot be downloaded right now.');
    }
    const [contents] = await file.download();
    if (contents.subarray(0, 5).toString('latin1') !== '%PDF-') {
      logger.error('Printable file is not a PDF.', { id });
      throw new HttpsError('failed-precondition', 'This printable cannot be downloaded right now.');
    }

    // Claim the next free slot. create() is atomic and never overwrites: "already exists" means another request
    // took that slot, so try the next one. Slot numbers stop at the limit, so the limit can never be exceeded.
    const record = {
      uid,
      printableId: id,
      access,
      membership: plan, // 'free' | 'plus' | 'family'
      source: SOURCES.has(userData?.planSource) ? userData.planSource : 'none',
      internal: internalSnap.exists,
      at: FieldValue.serverTimestamp(),
      expireAt: Timestamp.fromMillis(addMonths(nowMs, RETENTION_MONTHS)),
    };
    for (let n = used + 1; ; n += 1) {
      if (n > limit) throw limitError();
      try {
        await records().doc(slotId(uid, day, n)).create(record);
        break;
      } catch (error) {
        if (!alreadyExists(error)) throw error; // a genuine failure: not hidden, not retried
      }
    }

    logger.info('getPrintableDownload', { uid, id, access, membership: plan });
    return {
      fileName: `LiteracyArcade-${id}.pdf`,
      contentType: 'application/pdf',
      data: contents.toString('base64'),
    };
  };
}

module.exports = {
  BUCKET_NAME,
  SERVICE_ACCOUNT,
  DEFAULT_LIMITS,
  MAX_PDF_BYTES,
  RETENTION_MONTHS,
  chicagoDay,
  createPrintableDownloadHandler,
  isValidPrintableId,
  readLimits,
  slotId,
  storagePath,
};
