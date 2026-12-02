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
//   printableDownloads/{auto}    one record per authorized download (see below).
//   printableDownloadCounters/{uid}_{day}   daily count per account, changed only in the transaction.
// Only server code (this function and the Admin SDK) can write any of these; firestore.rules lets a
// browser read only published catalog entries.
//
// Plus and Plus Family have identical access (isPaidPlan), whether the plan comes from Stripe or a
// manual grant (entitlements.js). Their records keep the two levels apart.
//
// Daily limits are technical safeguards against bulk downloading, not advertised membership limits.
// The count is checked and increased, and the record written, in ONE Firestore transaction, so
// simultaneous requests cannot get past the limit. The day is the America/Chicago calendar day.
// Downloads never touch users/{uid}, so they never use a saved-activity or assessment credit.
//
// A record holds only: user ID, printable ID, the printable's access at the time, membership level,
// plan source, internal flag, time and a delete-after date (12 months). No name, email or student data.

const { effectivePlan, isPaidPlan } = require('./entitlements');

// A dedicated private Cloud Storage bucket that is NOT linked to Firebase Storage. Firebase
// "download token" links bypass storage rules, but they only work on Firebase-linked buckets.
const BUCKET_NAME = 'literacy-arcade-private-printables';
// The function runs as its own narrow service account (created before the first deploy), not the
// project's default account. It needs only: Storage Object Viewer on the bucket, Cloud Datastore User
// (it writes download records and counters) and Logs Writer. It has no downloadable keys.
const SERVICE_ACCOUNT = 'printable-downloader@literacy-arcade.iam.gserviceaccount.com';
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_ID_LENGTH = 80;
// Callable responses are limited in size and base64 adds a third, so keep files well below it.
const MAX_PDF_BYTES = 7 * 1024 * 1024;
const DEFAULT_LIMITS = { free: 10, paid: 100 };
const MAX_CONFIGURED_LIMIT = 10000;
const RETENTION_MONTHS = 12;
const COUNTER_KEEP_DAYS = 3;
const SOURCES = new Set(['stripe', 'manual', 'none']);
// Several requests for one account at the same instant contend for its counter document. Firestore then aborts the
// losers of a transaction (gRPC code 10, "Too much contention"). That is not a failure of the limit, so each request
// retries with a short random delay; the limit is checked again on every attempt. If the counter stays busy the
// request is refused with a clear, retryable error (never an internal error, never counted).
const MAX_TRANSACTION_ATTEMPTS = 8;
const isContention = (error) => error?.code === 10 || /\bABORTED\b|too much contention/i.test(String(error?.message || ''));
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isValidPrintableId(id) {
  // "answer" is refused so an answer key can never be requested, even if uploaded by mistake.
  return typeof id === 'string' && id.length <= MAX_ID_LENGTH && ID_PATTERN.test(id) && !id.includes('answer');
}

const storagePath = (id) => `printables/${id}.pdf`;
const accessOf = (catalog) => (catalog?.access === 'free' ? 'free' : 'plus');
const isAvailable = (catalog) => Boolean(catalog) && catalog.published === true && catalog.disabled !== true;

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

// Dependencies are passed in so the access rules can be tested without Firebase.
function createPrintableDownloadHandler({ db, getBucket, HttpsError, logger, FieldValue, Timestamp, now = () => Date.now(), sleep = defaultSleep }) {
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
    const [head] = await file.download({ start: 0, end: 4 });
    if (head.toString('latin1') !== '%PDF-') {
      logger.error('Printable file is not a PDF.', { id });
      throw new HttpsError('failed-precondition', 'This printable cannot be downloaded right now.');
    }

    // Limit check, count and record in one transaction.
    const nowMs = now();
    const day = chicagoDay(nowMs);
    const counterRef = db.collection('printableDownloadCounters').doc(`${uid}_${day}`);
    const settingsRef = db.collection('printableSettings').doc('limits');
    const internalRef = db.collection('internalAccounts').doc(uid);
    const recordRef = db.collection('printableDownloads').doc();
    const source = SOURCES.has(userData?.planSource) ? userData.planSource : 'none';

    const countAndRecord = () => db.runTransaction(async (tx) => {
      const [counterSnap, settingsSnap, internalSnap] = await Promise.all([tx.get(counterRef), tx.get(settingsRef), tx.get(internalRef)]);
      const limits = readLimits(settingsSnap.exists ? settingsSnap.data() : undefined);
      const limit = paid ? limits.paid : limits.free;
      const used = counterSnap.exists && Number.isInteger(counterSnap.data().count) ? counterSnap.data().count : 0;
      if (used >= limit) {
        throw new HttpsError('resource-exhausted', 'Daily download limit reached. Please try again tomorrow.', { reason: 'daily-limit' });
      }
      tx.set(counterRef, {
        uid,
        day,
        count: used + 1,
        expireAt: Timestamp.fromMillis(nowMs + COUNTER_KEEP_DAYS * 86400000),
      });
      tx.create(recordRef, {
        uid,
        printableId: id,
        access,
        membership: plan, // 'free' | 'plus' | 'family'
        source,
        internal: internalSnap.exists,
        at: FieldValue.serverTimestamp(),
        expireAt: Timestamp.fromMillis(addMonths(nowMs, RETENTION_MONTHS)),
      });
    });

    for (let attempt = 1; ; attempt += 1) {
      try {
        await countAndRecord();
        break;
      } catch (error) {
        if (error instanceof HttpsError) throw error; // the daily limit, decided inside the transaction: never retried
        if (!isContention(error)) throw error; // a genuine failure: not hidden, not retried
        if (attempt >= MAX_TRANSACTION_ATTEMPTS) {
          logger.warn('Printable download counter stayed busy; request refused.', { uid, id });
          throw new HttpsError('aborted', 'Too many downloads were started at once. Please try again in a moment.', { reason: 'busy' });
        }
        await sleep(Math.round((30 + Math.random() * 90) * attempt));
      }
    }

    const [contents] = await file.download();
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
  MAX_TRANSACTION_ATTEMPTS,
  isContention,
  SERVICE_ACCOUNT,
  DEFAULT_LIMITS,
  MAX_PDF_BYTES,
  RETENTION_MONTHS,
  chicagoDay,
  createPrintableDownloadHandler,
  isValidPrintableId,
  readLimits,
  storagePath,
};
