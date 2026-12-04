/* Literacy Arcade site analytics: the ONE place Google Analytics is initialised, plus an allowlisted event sender.

   Load after shared-link-guard.js on every page that should be measured:
     <script src="shared-link-guard.js"></script>
     <script src="site-analytics.js"></script>
   (Clarity is configured separately and is not touched here.)

   What it guarantees
   - One property: G-CL8QW5CGB2 (the original "Literacy Arcade" property). Firebase Analytics is no longer initialised.
   - Collects only on the production site (literacyarcade.com, www). Localhost, previews, github.io, firebaseapp, file:// and
     anything else send nothing.
   - Never runs on a shared student link (activity, la_share, share, shareId): no tag, no events. If shared-link-guard.js is
     missing it also does nothing (fail closed).
   - One `config` call per page, so a page can never be counted twice by this code.
   - The page URL and referrer sent to Google have sensitive parameters removed (share ids, sign-in links, return paths) and no
     fragment. GA's own redaction settings are a second layer.
   - Events go through LiteracyArcadeSite.event(): only approved event names, only approved parameter names, only approved
     values (stable ids and short enums). Anything else is dropped as a whole event, so typed words, titles, scores, names or
     emails cannot be sent by accident. Existing promo events (plus_popup_*, printable_banner_*, tool_open, category_open,
     report_print_*) still call gtag directly and are unchanged.

   Tool pages declare themselves with data-la-tool and data-la-tool-type on the loader tag; that sends one tool_view per page load
   and gives gates and page hooks their tool_id through LiteracyArcadeSite.pageEvent().

   Parameter names below must each be a registered GA custom dimension (tests/site-analytics.test.js keeps that list honest). */
(function () {
  var MEASUREMENT_ID = 'G-CL8QW5CGB2';
  var PRODUCTION_HOSTS = ['literacyarcade.com', 'www.literacyarcade.com'];
  // Removed from page_location and page_referrer. Share parameters come from shared-link-guard.js; the rest are sign-in and return paths.
  var EXTRA_SENSITIVE_PARAMS = ['returnTo', 'oobCode', 'apiKey', 'mode', 'continueUrl', 'email', 'token'];

  var guard = window.LiteracyArcadeSharedLink;
  var ownScript = document.currentScript; // <script src="site-analytics.js" data-la-tool="word_forge" data-la-tool-type="public_game">

  // ── Approved vocabulary (v1) ──────────────────────────────────────────────
  var TOOL_IDS = ['word_wizard_quest', 'word_wizard_custom', 'word_forge', 'spellbound', 'read_and_race', 'reading_word_spinner',
    'robot_word_builder', 'sentence_spinner', 'magic_word_road', 'comprehension_spinner', 'digital_reading_flashcards',
    'vocabulary_flashcards', 'repeated_reading_raceway', 'repeated_reading_rockets', 'phoneme_counter', 'letterbox_lesson',
    'orf_fluency_calculator', 'quick_letter_knowledge', 'quick_letter_sound', 'phonics_knowledge_check', 'printable_library'];
  var ACCESS_STATES = ['signed_out', 'free', 'paid'];
  var RESOURCE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/; // stable printable ids from printable-library-data.js
  var ENUMS = {
    tool_id: TOOL_IDS,
    tool_type: ['public_game', 'custom_game', 'instruction', 'assessment', 'library', 'calculator'],
    access_state: ACCESS_STATES,
    source: ['lesson_pdf', 'report_print', 'assessment_gate', 'printable_download', 'activity_save', 'activity_share', 'plus_popup', 'plus_page'],
    filter_type: ['category', 'skill', 'type', 'season', 'access', 'search_used'],
    filter_value: null, // validated as a short id (approved values come from the library catalog) or the literal "yes"
    reason: ['plus_required', 'limit', 'sign_in', 'unavailable', 'error'],
    item_count_bucket: ['1_3', '4_6', '7_10', '11_plus'],
    method: ['google', 'email_password', 'email_link'],
    plan: ['plus_monthly', 'plus_annual', 'plus_family_annual'],
    state_program: ['tx', 'al', 'ar', 'nh', 'sc', 'wv'],
    destination_type: ['marketplace', 'portal', 'email_request', 'cart', 'letterbox_product'],
    resource_id: RESOURCE_ID
  };
  // Approved events and the parameters each may carry. (No `purchase`: it is deferred until it can be verified server-side.)
  var EVENTS = {
    tool_view: ['tool_id', 'tool_type'],
    activity_create: ['tool_id'],
    activity_save: ['tool_id'],
    activity_share: ['tool_id'],
    upgrade_prompt_view: ['source', 'tool_id'],
    upgrade_click: ['source', 'tool_id'],
    lesson_generate: ['tool_id', 'item_count_bucket'],
    lesson_pdf_request: ['tool_id', 'access_state'],
    lesson_pdf_download: ['tool_id'],
    printable_filter: ['filter_type', 'filter_value'],
    printable_preview: ['resource_id', 'access_state'],
    printable_download_request: ['resource_id', 'access_state'],
    printable_download_complete: ['resource_id'],
    printable_download_denied: ['resource_id', 'reason'],
    printable_answer_key_request: ['resource_id', 'access_state'],
    printable_answer_key_complete: ['resource_id'],
    printable_answer_key_denied: ['resource_id', 'reason'],
    assessment_open: ['tool_id', 'access_state'],
    assessment_complete: ['tool_id'],
    sign_up: ['method'],
    plan_select: ['plan'],
    begin_checkout: ['plan'],
    state_purchase_click: ['state_program', 'destination_type'],
    external_purchase_click: ['destination_type']
  };

  // ── Environment ──────────────────────────────────────────────────────────
  function isProduction() {
    try { return PRODUCTION_HOSTS.indexOf(String(window.location.hostname || '').toLowerCase()) !== -1; } catch (e) { return false; }
  }
  function isShared() {
    return !guard || typeof guard.isShared !== 'function' || guard.isShared(); // missing guard: fail closed
  }
  function enabled() { return isProduction() && !isShared(); }

  // ── URL sanitising ───────────────────────────────────────────────────────
  function sanitizeUrl(raw) {
    var text = String(raw || '');
    if (!text) return '';
    try {
      var url = new URL(text, window.location.href);
      var drop = (guard && guard.params ? guard.params : []).concat(EXTRA_SENSITIVE_PARAMS);
      drop.forEach(function (name) { url.searchParams.delete(name); });
      url.hash = '';
      return url.toString();
    } catch (e) {
      return ''; // cannot parse: send nothing rather than the raw value
    }
  }

  // ── Loader (once per page) ───────────────────────────────────────────────
  function start() {
    if (window.__laGaStarted || !enabled()) return false;
    window.__laGaStarted = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { window.dataLayer.push(arguments); };
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + MEASUREMENT_ID;
    document.head.appendChild(s);
    window.gtag('js', new Date());
    var config = { page_location: sanitizeUrl(window.location.href) };
    var referrer = sanitizeUrl(document.referrer);
    if (referrer) config.page_referrer = referrer;
    window.gtag('config', MEASUREMENT_ID, config);
    return true;
  }

  // ── Allowlisted sender ───────────────────────────────────────────────────
  function valueOk(key, value) {
    var rule = ENUMS[key];
    var text = String(value);
    if (key === 'filter_value') return text === 'yes' || RESOURCE_ID.test(text);
    if (rule instanceof RegExp) return rule.test(text);
    return Array.isArray(rule) && rule.indexOf(text) !== -1;
  }
  // Returns true only if the event was handed to Google Analytics.
  function event(name, params) {
    if (!enabled() || typeof window.gtag !== 'function') return false;
    var allowed = Object.prototype.hasOwnProperty.call(EVENTS, name) ? EVENTS[name] : null;
    if (!allowed) return false;
    var clean = {};
    var keys = params && typeof params === 'object' ? Object.keys(params) : [];
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      if (allowed.indexOf(key) === -1 || !valueOk(key, params[key])) return false; // reject the whole event
      clean[key] = String(params[key]);
    }
    clean.transport_type = 'beacon'; // survives navigation (e.g. leaving for checkout)
    window.gtag('event', name, clean);
    return true;
  }

  // ── Page context: which tool this page is (from data-la-tool / data-la-tool-type on this script tag) ──
  function attr(name) { try { return ownScript && ownScript.getAttribute ? ownScript.getAttribute(name) : null; } catch (e) { return null; } }
  var toolId = TOOL_IDS.indexOf(attr('data-la-tool')) !== -1 ? attr('data-la-tool') : '';
  var toolType = ENUMS.tool_type.indexOf(attr('data-la-tool-type')) !== -1 ? attr('data-la-tool-type') : '';

  // Saved-activity type slugs ("read-and-race", "letterbox-lesson") map to tool ids; anything unknown maps to ''.
  function toolIdFor(slug) {
    var id = String(slug || '').replace(/-/g, '_');
    return TOOL_IDS.indexOf(id) !== -1 ? id : '';
  }
  // Entitlement status words used by the gates ("signed-out", "free", "paid") to access_state values; anything else is ''.
  function accessState(status) {
    var v = String(status || '').replace(/-/g, '_');
    return ACCESS_STATES.indexOf(v) !== -1 ? v : '';
  }
  // Sends an event for this page's tool: tool_id is added when the event allows it and the page declares one.
  // Extra params whose value is '' are left out (e.g. an access state that is not known).
  function pageEvent(name, params) {
    var merged = {};
    var allowed = Object.prototype.hasOwnProperty.call(EVENTS, name) ? EVENTS[name] : [];
    if (toolId && allowed.indexOf('tool_id') !== -1) merged.tool_id = toolId;
    Object.keys(params || {}).forEach(function (k) { if (params[k] !== '' && params[k] != null) merged[k] = params[k]; });
    return event(name, merged);
  }
  var once = {};
  // Like pageEvent, but only the first call per page load per event name is sent (completion screens that can re-render).
  function pageEventOnce(name, params) {
    if (once[name]) return false;
    once[name] = true;
    return pageEvent(name, params);
  }

  // ── Purchase-path clicks (a click is never a purchase) ───────────────────
  // State pages declare their program with data-la-state on this script tag; the Letter Box link on the shop is marked data-la-external.
  var stateProgram = ENUMS.state_program.indexOf(attr('data-la-state')) !== -1 ? attr('data-la-state') : '';
  function destinationFor(target) {
    if (!target || !target.closest) return '';
    if (target.closest('a[href^="https://educationfreedom.texas.gov/"]')) return 'portal'; // Texas TEFA portal
    if (target.closest('[data-invoice-trigger]')) return 'email_request'; // invoice request (AL, AR, NH, SC)
    if (target.closest('.wv-add, #checkoutBtn')) return 'cart'; // West Virginia cart and TheoPay checkout
    return '';
  }
  function onPurchaseClick(e) {
    try {
      var external = e.target && e.target.closest && e.target.closest('[data-la-external]');
      if (external) { event('external_purchase_click', { destination_type: external.getAttribute('data-la-external') }); return; }
      if (!stateProgram) return;
      var destination = destinationFor(e.target);
      if (destination) event('state_purchase_click', { state_program: stateProgram, destination_type: destination });
    } catch (err) { /* analytics must never affect the page */ }
  }
  if (enabled() && document.addEventListener) document.addEventListener('click', onPurchaseClick, true);

  window.LiteracyArcadeSite = {
    measurementId: MEASUREMENT_ID,
    isProduction: isProduction,
    stateProgram: stateProgram,
    enabled: enabled,
    sanitizeUrl: sanitizeUrl,
    event: event,
    pageEvent: pageEvent,
    pageEventOnce: pageEventOnce,
    toolIdFor: toolIdFor,
    accessState: accessState,
    toolId: toolId,
    toolType: toolType,
    eventNames: Object.keys(EVENTS),
    parameterNames: Object.keys(ENUMS),
    schema: JSON.parse(JSON.stringify(EVENTS))
  };

  start();
  // One tool_view per page load on tool pages (never on shared links or non-production hosts: event() refuses).
  if (toolId && toolType) event('tool_view', { tool_id: toolId, tool_type: toolType });
})();
