/* Site announcement banner: the ONE place to edit a promotional announcement.
   Every page that shows it loads this file with data-la-promo="<page>", e.g.
     <script defer src="site-announcement.js" data-la-promo="shop"></script>
   and links site-announcement.css. Nothing else needs editing to change or replace a campaign.

   TO RUN A NEW CAMPAIGN edit ANNOUNCEMENT below and give it its OWN values:
     id          unique campaign id (letters, digits, underscores). Sent to GA as promo_name and used in the Clarity tag.
     eventPrefix GA event names are <eventPrefix>_view / _click / _dismiss. Use a new prefix so reports never mix campaigns.
     dismissKey  localStorage key remembering a dismissal. A NEW key makes the new campaign appear for everyone, including
                 visitors who dismissed an earlier one. Reusing a key keeps those visitors dismissed.
   Never reuse an old campaign's id, eventPrefix or dismissKey for a different campaign.

   Visibility: shown to every visitor (signed out, Free, Plus, Plus Family). No membership or account data is read.
   Dismissal: stored per browser, shared by every page, so closing it once hides it everywhere in that browser.
   Tracking: GA events carry promo_name (campaign) and banner_location (the page: home, dashboard, shop, ...). The CTA also
   carries data-clarity-promo="<id>_<page>" so Clarity's promo_callout_click records which page it came from.
   No user, student or account identifiers are sent.
   Only load this script on teacher/parent-facing pages: never on games, active assessments or student activities.
   Pages using it: index (home), teacher-dashboard (dashboard), assessments, build-and-play (build_and_play), fluency,
   plus-subscriptions (plus_subscriptions), shop, teacher-tools (teacher_tools). */
(function () {
  'use strict';

  var ANNOUNCEMENT = {
    active: true,
    id: 'printable_library',
    eventPrefix: 'printable_banner',
    dismissKey: 'laPrintableLibraryBannerDismissedV1',
    heading: 'New! Printable Library for Plus and Plus Family Members!',
    description: 'Explore printable literacy resources by skill, activity type, and season.',
    buttonLabel: 'Explore Printables',
    href: 'printable-library.html',
    ariaLabel: 'New: Printable Library for Plus and Plus Family Members'
  };

  var script = document.currentScript;
  var page = script && script.getAttribute('data-la-promo');

  function safeGet(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }
  function safeSet(key, value) {
    try { window.localStorage.setItem(key, value); return window.localStorage.getItem(key) === value; }
    catch (e) { return false; }
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function track(suffix) {
    if (typeof window.gtag === 'function') {
      window.gtag('event', ANNOUNCEMENT.eventPrefix + '_' + suffix, { promo_name: ANNOUNCEMENT.id, banner_location: page });
    }
  }

  function mountBanner() {
    if (!ANNOUNCEMENT.active) return;
    if (!page || !/^[a-z0-9_]+$/.test(page)) return;
    if (safeGet(ANNOUNCEMENT.dismissKey) === '1' || document.querySelector('.la-announcement')) return;

    var card = page === 'dashboard';
    var banner = document.createElement('aside');
    banner.className = 'la-announcement' + (card ? ' la-announcement--card' : '');
    banner.setAttribute('aria-label', ANNOUNCEMENT.ariaLabel);
    banner.innerHTML =
      '<div class="la-announcement__inner">' +
        '<p class="la-announcement__text"><strong>' + esc(ANNOUNCEMENT.heading) + '</strong> ' + esc(ANNOUNCEMENT.description) + '</p>' +
        '<a class="la-announcement__cta" href="' + esc(ANNOUNCEMENT.href) + '" data-clarity-promo="' + esc(ANNOUNCEMENT.id + '_' + page) + '">' +
          esc(ANNOUNCEMENT.buttonLabel) + '</a>' +
        '<button class="la-announcement__dismiss" type="button" aria-label="Dismiss announcement">&times;</button>' +
      '</div>';

    banner.querySelector('.la-announcement__cta').addEventListener('click', function () { track('click'); });
    banner.querySelector('.la-announcement__dismiss').addEventListener('click', function () {
      safeSet(ANNOUNCEMENT.dismissKey, '1');
      track('dismiss');
      banner.remove();
    });

    if (card) {
      var main = document.querySelector('main');
      if (!main) return;
      main.insertBefore(banner, main.firstChild);
    } else {
      var header = document.querySelector('body > header');
      if (!header) return;
      header.insertAdjacentElement('afterend', banner);
    }
    track('view');
  }

  function start() { mountBanner(); }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
