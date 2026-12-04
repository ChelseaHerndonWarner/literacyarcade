/* ══ Plus promo popup logic — "Unlock More with Literacy Arcade Plus" (version plus_popup_v2).
   Shared by the landing pages that include the matching markup (id="plusPopupBackdrop" etc.),
   plus-popup.css and this script with data-la-popup="<page>", e.g.
     <script defer src="plus-popup.js" data-la-popup="shop"></script>
   LANDING PAGES ONLY (ALLOWED_PAGES below): home, assessments, build_and_play, fluency, shop, teacher_tools.
   Never add it to games, active assessments or student-facing activities: a page whose data-la-popup is
   missing or not in ALLOWED_PAGES does nothing, as a safeguard.
   Who sees it: signed-out visitors and Free members only. If membership cannot be verified for a signed-in user
   the popup is NOT shown (fail closed), so a paying member is never shown it by mistake.
   Frequency: 25 s after load; 7 days after any dismissal, 30 days after clicking "Explore Plus Plans". All pages share
   the laPlusPopupSuppressUntil localStorage key (per browser), so closing it anywhere suppresses it everywhere.
   Banner coordination: on a browser session's first landing-page view, while the announcement banner
   (site-announcement.js, .la-announcement) is showing, the popup waits; it is not locked out, it simply does not
   open on that view. Later views, or a dismissed banner, behave normally.
   Tracking: existing GA/Clarity event names are unchanged; every event now also carries popup_location (the page)
   and popup_version. Bump POPUP_VERSION whenever the wording or behavior changes. ══ */
(function () {
  var POPUP_VERSION = 'plus_popup_v2';
  var ALLOWED_PAGES = ['home', 'assessments', 'build_and_play', 'fluency', 'shop', 'teacher_tools'];
  var STORAGE_KEY = 'laPlusPopupSuppressUntil';
  var SESSION_VIEWS_KEY = 'laPlusPopupSessionViews';
  var SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  var THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  var SHOW_DELAY_MS = 25000;

  var script = document.currentScript;
  var page = script && script.getAttribute('data-la-popup');
  if (ALLOWED_PAGES.indexOf(page) === -1) return;

  // Fails safely: any localStorage access is wrapped so a blocked or
  // unavailable store (private browsing, disabled storage, etc.) never
  // breaks the page — it just means the popup can't remember state.
  function safeGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* ignore */ }
  }

  // A student opening a teacher's shared link (?activity=<id>, legacy ?la_share=, ?share=, ?shareId=) is
  // never shown the Plus promo: it is aimed at teachers and parents, not at the student.
  function isSharedStudentView() {
    try {
      var params = new URLSearchParams(window.location.search);
      return ['activity', 'la_share', 'share', 'shareId'].some(function (name) { return params.has(name); });
    } catch (e) { return false; }
  }

  function isSuppressed() {
    var raw = safeGet(STORAGE_KEY);
    if (!raw) return false;
    var until = parseInt(raw, 10);
    if (isNaN(until)) return false;
    return Date.now() < until;
  }

  // Suppress for `ms`; never shortens an existing, longer suppression (e.g. 30 days after a click).
  function suppressFor(ms) {
    var until = Date.now() + ms;
    var existing = parseInt(safeGet(STORAGE_KEY), 10);
    if (!isNaN(existing) && existing > until) until = existing;
    safeSet(STORAGE_KEY, String(until));
  }

  // Counts landing-page views in this browser session (sessionStorage; no identifiers). Used only for banner coordination.
  function countSessionView() {
    try {
      var n = (parseInt(window.sessionStorage.getItem(SESSION_VIEWS_KEY), 10) || 0) + 1;
      window.sessionStorage.setItem(SESSION_VIEWS_KEY, String(n));
      return n;
    } catch (e) { return 2; } // storage blocked: cannot tell, so do not hold the popup back
  }
  var sessionViews = countSessionView();

  // First landing-page view of the session while the announcement banner is showing: let the banner go first.
  function holdForBanner() {
    return sessionViews <= 1 && !!document.querySelector('.la-announcement');
  }

  function sendEvent(name, params) {
    if (typeof gtag === 'function') {
      var all = {};
      Object.keys(params || {}).forEach(function (k) { all[k] = params[k]; });
      all.popup_location = page;
      all.popup_version = POPUP_VERSION;
      gtag('event', name, all);
    }
  }

  function sendClarityEvent(name) {
    if (window.LiteracyArcadeAnalytics) {
      window.LiteracyArcadeAnalytics.track(name, { popup_location: page, popup_version: POPUP_VERSION });
    }
  }

  // Best-effort Plus/Plus Family entitlement check, used to skip showing
  // this popup to users who already have a paid plan. Loaded lazily (only
  // once the popup is about to open, not on every page load) via a
  // same-origin dynamic import of firebase-config.js, so pages that don't
  // already use Firebase aren't given a new hard dependency just for this.
  // Mirrors the existing users/{uid}.plan check in plus-download-gate.js
  // and report-print-gate.js (the plan logic below is unchanged).
  // Resolves to 'signed_out' | 'free' | 'paid' | 'unknown'. Only 'signed_out' and 'free' may see the popup:
  // any failure (offline, blocked scripts, timeout, a read error) resolves to 'unknown' and the popup is NOT shown,
  // so a paying member is never shown it because verification failed.
  function membershipState() {
    function withTimeout(promise, ms) {
      return new Promise(function (resolve) {
        var done = false;
        var timer = setTimeout(function () {
          if (!done) { done = true; resolve(undefined); }
        }, ms);
        promise.then(function (value) {
          if (!done) { done = true; clearTimeout(timer); resolve(value); }
        }, function () {
          if (!done) { done = true; clearTimeout(timer); resolve(undefined); }
        });
      });
    }

    return withTimeout((async function () {
      var configMod = await import('./firebase-config.js');
      var authMod = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js');
      var storeMod = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');

      var user = await new Promise(function (resolve) {
        var unsubscribe = authMod.onAuthStateChanged(configMod.auth, function (u) {
          unsubscribe();
          resolve(u);
        }, function () {
          unsubscribe();
          resolve(null);
        });
      });
      if (!user) return 'signed_out';

      var snap = await storeMod.getDoc(storeMod.doc(configMod.db, 'users', user.uid));
      var data = snap.exists() ? snap.data() : {};
      var plan = String(data.plan || '').trim().toLowerCase();
      var paid = plan === 'plus' || plan === 'family';
      // A manual membership with a past end date is not a current member (mirrors firestore.rules).
      var end = data.planExpiresAt;
      if (paid && end !== undefined && end !== null) {
        var endMs = typeof end.toMillis === 'function' ? end.toMillis() : NaN;
        if (!(endMs > Date.now())) {
          var after = String(data.planAfterExpiry || '').trim().toLowerCase();
          paid = after === 'plus' || after === 'family';
        }
      }
      return paid ? 'paid' : 'free';
    })(), 8000).then(function (result) {
      return (result === 'signed_out' || result === 'free' || result === 'paid') ? result : 'unknown';
    });
  }

  var backdrop = document.getElementById('plusPopupBackdrop');
  var popup = document.getElementById('plusPopup');
  var closeBtn = document.getElementById('plusPopupClose');
  var secondaryBtn = document.getElementById('plusPopupSecondary');
  var ctaLink = document.getElementById('plusPopupCta');

  if (!backdrop || !popup || !closeBtn || !secondaryBtn || !ctaLink) return;

  var isOpen = false;
  var viewSent = false;
  var previousActiveElement = null;

  // Background containers to make inert (unreachable to interaction and
  // screen readers) while the popup is open. The popup/backdrop itself
  // is deliberately excluded — only these siblings are affected.
  var inertTargets = [
    document.querySelector('header'),
    document.querySelector('main'),
    document.querySelector('footer')
  ].filter(Boolean);
  var supportsInert = 'inert' in HTMLElement.prototype;

  function setBackgroundInert(on) {
    inertTargets.forEach(function (el) {
      if (on) {
        if (supportsInert) el.inert = true;
        // Safe fallback for browsers without inert support (and a
        // harmless belt-and-suspenders addition where inert IS
        // supported): screen readers skip it, and pointer-events:none
        // blocks clicks/taps without needing per-element handlers.
        el.setAttribute('aria-hidden', 'true');
        el.classList.add('plus-popup-inert-fallback');
      } else {
        if (supportsInert) el.inert = false;
        el.removeAttribute('aria-hidden');
        el.classList.remove('plus-popup-inert-fallback');
      }
    });
  }

  function focusableElements() {
    return [closeBtn, ctaLink, secondaryBtn];
  }

  function trapKeydown(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      closePopup('escape');
      return;
    }
    if (e.key === 'Tab') {
      var items = focusableElements();
      var first = items[0];
      var last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  function onBackdropClick(e) {
    if (e.target === backdrop) closePopup('backdrop');
  }

  function openPopup() {
    if (isOpen || isSuppressed()) return;
    // Another promo popup was already shown this page view: never stack two popups. (The banner in
    // site-announcement.js is not a popup, is separate from this logic, and does not set this flag.)
    if (window.laPromoPopupShownThisView) return;
    isOpen = true;
    previousActiveElement = document.activeElement;
    backdrop.hidden = false;
    // Force layout so the transition runs, then trigger it.
    void backdrop.offsetHeight;
    backdrop.classList.add('is-open');
    setBackgroundInert(true);
    popup.focus();
    document.addEventListener('keydown', trapKeydown, true);
    backdrop.addEventListener('click', onBackdropClick);
    if (!viewSent) {
      viewSent = true;
      sendEvent('plus_popup_view');
      sendClarityEvent('plus_popup_shown');
    }
  }

  function closePopup(reason) {
    if (!isOpen) return;
    isOpen = false;
    backdrop.classList.remove('is-open');
    setBackgroundInert(false);
    document.removeEventListener('keydown', trapKeydown, true);
    backdrop.removeEventListener('click', onBackdropClick);
    suppressFor(SEVEN_DAYS_MS);
    if (reason) {
      sendEvent('plus_popup_close', { close_method: reason });
      sendClarityEvent('plus_popup_dismiss');
    }
    window.setTimeout(function () {
      backdrop.hidden = true;
      if (previousActiveElement && typeof previousActiveElement.focus === 'function') {
        previousActiveElement.focus();
      }
    }, 250);
  }

  closeBtn.addEventListener('click', function () { closePopup('close_button'); });
  secondaryBtn.addEventListener('click', function () { closePopup('keep_exploring'); });
  ctaLink.addEventListener('click', function () {
    sendEvent('plus_popup_click');
    sendClarityEvent('plus_popup_click');
    suppressFor(THIRTY_DAYS_MS);
    // No preventDefault: the link must still navigate to
    // plus-subscriptions.html normally even if analytics is blocked.
  });

  window.addEventListener('load', function () {
    if (isSuppressed() || isSharedStudentView()) return;
    window.setTimeout(function () {
      if (isSuppressed()) return; // re-check: state may have changed during the delay
      if (holdForBanner()) return; // first view of the session with the announcement banner showing: banner goes first
      membershipState().then(function (state) {
        if ((state !== 'signed_out' && state !== 'free') || isSuppressed()) return;
        openPopup();
      });
    }, SHOW_DELAY_MS);
  });

  // Guard against the back-forward cache restoring the page with the
  // popup mid-open: force the background back to normal and the popup
  // fully hidden so nothing stays inert after navigating back.
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) {
      setBackgroundInert(false);
      isOpen = false;
      backdrop.classList.remove('is-open');
      backdrop.hidden = true;
    }
  });
})();
