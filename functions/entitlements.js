// The single definition of "which plan does this account have right now".
//
// Access can come from two independent sources:
//   - Stripe: subscription records under customers/{uid}/subscriptions, written by the extension.
//   - Manual grant: planGrants/{uid}, written only by an administrator (Firebase console or
//     Admin SDK). Fields: plan ('plus' | 'family'), expiresAt (Timestamp, or absent for no end
//     date) and an optional note.
// The higher of the two wins, so neither source can lower the other. Grants are created only by an
// administrator; nothing creates them automatically, and editing users/{uid}.plan by hand is not a
// grant (the next sync overwrites it). plan-sync.js stores the
// result on users/{uid} (plan, planSource, planExpiresAt, planAfterExpiry), which every page,
// security rule and function reads. Server code must call effectivePlan() so that an expired
// grant stops working immediately, even before the scheduled sweep rewrites the user document.

const PLAN_RANK = new Map([['free', 0], ['plus', 1], ['family', 2]]);
const PAID_PLANS = new Set(['plus', 'family']);

const rank = (plan) => PLAN_RANK.get(plan) || 0;
const isPaidPlan = (plan) => PAID_PLANS.has(plan);
const toMillis = (value) => (value && typeof value.toMillis === 'function' ? value.toMillis() : null);

// A grant is well formed only if it has exactly the fields we define: plan ('plus' | 'family'),
// optional expiresAt (a Timestamp; absent or null means an intentional "no end date") and an
// optional note (text). Anything else, including a misspelled end-date field such as `expiresat`,
// is malformed: it must never be read as "no end date", which would mean paid access forever.
const GRANT_FIELDS = new Set(['plan', 'expiresAt', 'note']);

// Returns null when the grant is well formed, otherwise a short reason (no grant values are included).
function grantProblem(grant) {
  if (typeof grant !== 'object' || Array.isArray(grant)) return 'not a record';
  const unknown = Object.keys(grant).filter((key) => !GRANT_FIELDS.has(key));
  if (unknown.length) return `unknown field(s): ${unknown.join(', ')}`;
  if (!isPaidPlan(grant.plan)) return 'plan is not exactly "plus" or "family"';
  if (grant.note !== undefined && typeof grant.note !== 'string') return 'note is not text';
  if (grant.expiresAt !== undefined && grant.expiresAt !== null && toMillis(grant.expiresAt) === null) {
    return 'expiresAt is not a Timestamp';
  }
  return null;
}

// state: 'none' | 'active' | 'expired' | 'invalid'. 'invalid' (malformed) gives no access by itself;
// plan-sync.js then keeps the account's last valid manual terms instead (see heldTerms).
function readGrant(grant, nowMs) {
  if (!grant) return { state: 'none' };
  const problem = grantProblem(grant);
  if (problem) return { state: 'invalid', problem };
  if (grant.expiresAt === undefined || grant.expiresAt === null) {
    return { state: 'active', plan: grant.plan, expiresAt: null };
  }
  const expiresMs = toMillis(grant.expiresAt);
  if (expiresMs <= nowMs) return { state: 'expired' };
  return { state: 'active', plan: grant.plan, expiresAt: grant.expiresAt };
}

// The manual terms last applied by the server, taken ONLY from the stored user document, never from
// the malformed grant. Browsers cannot write these fields (firestore.rules serverOnlyUserFields) and
// only plan-sync.js writes planSource 'manual'. Used while a grant is malformed, so a typo can neither
// remove a customer's access nor extend or remove its end date. null when the account's current
// level did not come from a manual grant.
function heldTerms(userData) {
  if (userData?.planSource !== 'manual' || !isPaidPlan(userData.plan)) return null;
  const expiresAt = userData.planExpiresAt === undefined ? null : userData.planExpiresAt;
  return { plan: userData.plan, expiresAt };
}

// What should be stored on users/{uid}, given both sources.
function resolveEntitlement({ stripePlan = 'free', hasStripeRecords = false, grant = null, nowMs }) {
  const manual = readGrant(grant, nowMs);
  const manualWins = manual.state === 'active' && rank(manual.plan) > rank(stripePlan);
  const expiring = manualWins && manual.expiresAt !== null;
  return {
    plan: manualWins ? manual.plan : stripePlan,
    planSource: manualWins ? 'manual' : hasStripeRecords ? 'stripe' : 'none',
    planExpiresAt: expiring ? manual.expiresAt : null,
    // What remains when the grant ends (a lower Stripe plan, or Free).
    planAfterExpiry: expiring ? stripePlan : null,
    grantState: manual.state,
  };
}

// The plan to enforce for a users/{uid} document. It can only ever lower the stored plan.
// Mirrored by isEditLocked() in firestore.rules.
function effectivePlan(userData, nowMs = Date.now()) {
  const stored = isPaidPlan(userData?.plan) ? userData.plan : 'free';
  const expiry = userData?.planExpiresAt;
  if (expiry === undefined || expiry === null) return stored;
  const expiresMs = toMillis(expiry);
  if (expiresMs !== null && expiresMs > nowMs) return stored;
  const after = isPaidPlan(userData.planAfterExpiry) ? userData.planAfterExpiry : 'free';
  return rank(after) < rank(stored) ? after : stored;
}

module.exports = { effectivePlan, grantProblem, heldTerms, isPaidPlan, rank, readGrant, resolveEntitlement };
