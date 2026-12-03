/* Announces the Printable Library (printable-library.html) for Plus and Plus Family members.
   data-la-promo="home"      → homepage: dismissible banner for every visitor, signed in or out.
   data-la-promo="dashboard" → Teacher Dashboard: dismissible banner (the page already requires sign-in).
   Both banners share one localStorage dismissal key, so closing it on either page hides it on both.
   Tracking: GA events printable_banner_view / _click / _dismiss carry banner_location ("home" or "dashboard");
   the CTA also carries data-clarity-promo so Clarity's promo_callout_click records printable_library_<location>.
   No user, student or account identifiers are sent. */
(function () {
  'use strict';

  var TARGET = 'printable-library.html';
  var BANNER_DISMISS_KEY = 'laPrintableLibraryBannerDismissedV1';

  var script = document.currentScript;
  var mode = script && script.getAttribute('data-la-promo');

  function safeGet(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }
  function safeSet(key, value) {
    try { window.localStorage.setItem(key, value); return window.localStorage.getItem(key) === value; }
    catch (e) { return false; }
  }
  function track(name) {
    if (typeof window.gtag === 'function') {
      window.gtag('event', name, { promo_name: 'printable_library', banner_location: mode });
    }
  }

  function mountBanner() {
    if (safeGet(BANNER_DISMISS_KEY) === '1' || document.querySelector('.la-printable-banner')) return;

    var banner = document.createElement('aside');
    banner.className = 'la-printable-banner' + (mode === 'dashboard' ? ' la-printable-banner--card' : '');
    banner.setAttribute('aria-label', 'New: Printable Library for Plus and Plus Family Members');
    banner.innerHTML =
      '<div class="la-printable-banner__inner">' +
        '<p class="la-printable-banner__text"><strong>New! Printable Library for Plus and Plus Family Members!</strong> ' +
        'Explore printable literacy resources by skill, activity type, and season.</p>' +
        '<a class="la-printable-banner__cta" href="' + TARGET + '" data-clarity-promo="printable_library_' + mode + '">Explore Printables</a>' +
        '<button class="la-printable-banner__dismiss" type="button" aria-label="Dismiss announcement">&times;</button>' +
      '</div>';

    banner.querySelector('.la-printable-banner__cta').addEventListener('click', function () { track('printable_banner_click'); });
    banner.querySelector('.la-printable-banner__dismiss').addEventListener('click', function () {
      safeSet(BANNER_DISMISS_KEY, '1');
      track('printable_banner_dismiss');
      banner.remove();
    });

    if (mode === 'dashboard') {
      var main = document.querySelector('main');
      if (!main) return;
      main.insertBefore(banner, main.firstChild);
    } else {
      var header = document.querySelector('body > header');
      if (!header) return;
      header.insertAdjacentElement('afterend', banner);
    }
    track('printable_banner_view');
  }

  function start() {
    if (mode !== 'dashboard' && mode !== 'home') return;
    mountBanner();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
