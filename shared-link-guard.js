/* Shared student-link analytics guard (single source of truth).

   Decision (owner): Literacy Arcade does not track individual shared activities or student sessions.
   A teacher-created activity opened through a shared link carries one of these URL parameters, so on
   those URLs Google Analytics and Microsoft Clarity are never loaded at all (not just muted).
   Ordinary visits to the same pages are still measured, so aggregate game and tool popularity works.

   Load this script FIRST in <head>, before the analytics calls:
     <script src="shared-link-guard.js"></script>
     <script>window.LiteracyArcadeSharedLink && LiteracyArcadeSharedLink.loadGoogleTag('G-XXXX');</script>
     <script src="clarity-optout.js"></script>
     <script>window.LiteracyArcadeSharedLink && LiteracyArcadeSharedLink.loadClarity('xxxx');</script>
   If this file ever fails to load, the calls above do nothing (analytics fail closed).

   Keep the parameter list in sync with plus-popup.js (promo exclusion) and share-activity.js;
   tests/shared-link-guard.test.js checks they agree. firebase-config.js reads isShared() from here. */
(function () {
  var PARAMS = ['activity', 'la_share', 'share', 'shareId'];
  var shared = false;
  try {
    // Pattern built from PARAMS so the list is written once. Case-sensitive, like URLSearchParams.has().
    shared = new RegExp('[?&](' + PARAMS.join('|') + ')(=|&|#|$)').test(String(window.location.search || ''));
  } catch (e) {
    shared = true; // cannot tell: treat as shared (fail closed)
  }

  window.LiteracyArcadeSharedLink = {
    params: PARAMS.slice(),
    isShared: function () { return shared; },

    // Standard Google tag, loaded dynamically. Does nothing on shared links.
    loadGoogleTag: function (measurementId) {
      if (shared) return;
      window.dataLayer = window.dataLayer || [];
      window.gtag = function () { window.dataLayer.push(arguments); };
      var s = document.createElement('script');
      s.async = true;
      s.src = 'https://www.googletagmanager.com/gtag/js?id=' + measurementId;
      document.head.appendChild(s);
      window.gtag('js', new Date());
      window.gtag('config', measurementId);
    },

    // Standard Clarity snippet. Does nothing on shared links or when this browser opted out
    // (clarity-optout.js must already have run so window.__laNoClarity is set).
    loadClarity: function (projectId) {
      if (shared || window.__laNoClarity) return;
      (function (c, l, a, r, i, t, y) {
        c[a] = c[a] || function () { (c[a].q = c[a].q || []).push(arguments); };
        t = l.createElement(r); t.async = 1; t.src = 'https://www.clarity.ms/tag/' + i;
        y = l.getElementsByTagName(r)[0]; y.parentNode.insertBefore(t, y);
      })(window, document, 'clarity', 'script', projectId);
    }
  };
})();
