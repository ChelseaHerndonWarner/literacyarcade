// Printable Library data. The worksheets themselves come from the Firestore catalog
// (collection `printables`), not from this file, so adding or changing a worksheet needs no code change.
//
// This file holds only the filter lists below (skill areas, worksheet types, themes) and the code that
// reads the catalog. To add a skill area, type or theme, add one line to a list and publish the website.
//
// Adding a worksheet (use the owner scripts in tools/printables/, which default to a dry run):
//   1. Finish the student PDF; keep its source, answer proof and output private (never in this repository).
//   2. Make the two preview images with the preview tool, using the worksheet's tier:
//        osascript -l JavaScript printable-templates/make-previews.js <student.pdf> <id> --tier free|plus
//      This writes images/printables/<id>-thumb.png and <id>-preview.png (commit and publish those images).
//   3. Upload the student PDF to the private bucket as printables/<id>.pdf (Google Cloud console only).
//   4. node tools/printables/printables.js add <id> ... (dry run first), then publish it.
// The page finds the images by id (images/printables/<id>-thumb.png and -preview.png); the catalog never
// supplies a file path. Free worksheets show the complete page; Plus worksheets show the reduced,
// watermarked preview. Never put a PDF path or URL in the catalog or in this repository.
//
// Catalog fields (printables/<id>): title, subtitle (optional), skillArea, skill, skillDetail (optional),
// type, theme (id or list of ids), pages (1 to 20; the preview always shows page 1 only), description, searchTerms (list), access ('free' | 'plus'), published
// (true to show), disabled (true to hide and stop downloads), order (optional number, lower first),
// grade (optional whole number 1 to 12, shown as "Grade N"), hasAnswerKey (optional; true when a teacher answer key is stored).
// Teacher answer keys: store the key PDF privately as printable-keys/<id>.pdf (same bucket, Google Cloud console only) and set
// hasAnswerKey: true on the SAME catalog entry. There is no separate entry and no preview of a key. The download function serves a
// key only to Plus and Plus Family accounts (kind: 'answer-key'), whatever the printable's own access is.
// Access control is enforced by the getPrintableDownload Cloud Function; the badge here is display only.

const PRINTABLE_LIBRARY_SKILLS = [
  { id: 'cvc', label: 'CVC & Short Vowels' },
  { id: 'digraphs', label: 'Consonant Digraphs' },
  { id: 'blends', label: 'Consonant Blends' },
  { id: 'silent-e', label: 'Silent E' },
  { id: 'vowel-teams', label: 'Vowel Teams' },
  { id: 'r-controlled', label: 'R-Controlled Vowels' },
  { id: 'heart-words', label: 'Heart Words' },
  { id: 'parts-of-speech', label: 'Parts of Speech' },
  { id: 'morphology', label: 'Morphology & Word Study' },
];

const PRINTABLE_LIBRARY_TYPES = [
  { id: 'color-by-sound', label: 'Color by Sound' },
  { id: 'color-by-code', label: 'Color-by-Code' },
  { id: 'word-sort', label: 'Word Sort' },
  { id: 'trace-write', label: 'Trace & Write' },
  { id: 'read-match', label: 'Read & Match' },
  { id: 'roll-read', label: 'Roll & Read' },
  { id: 'silly-story', label: 'Silly Story' },
  { id: 'roots-reading', label: 'Roots & Reading' },
];

const PRINTABLE_LIBRARY_THEMES = [
  { id: 'christmas', label: 'Christmas' },
  { id: 'winter', label: 'Winter' },
  { id: 'fall', label: 'Fall' },
  { id: 'spring', label: 'Spring' },
  { id: 'none', label: 'No theme (any time)' },
];

const PRINTABLE_LIBRARY_RESOURCES = []; // filled by loadPrintableCatalog() before the page draws

const PRINTABLE_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PRINTABLE_TEXT = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

// Turns one catalog document into the card shape the page uses. Returns null for anything unusable,
// so one bad entry never breaks the page. Only plain text and fixed image paths are accepted.
function printableFromCatalog(id, data) {
  if (!PRINTABLE_ID_PATTERN.test(id) || id.length > 80 || !data || typeof data !== 'object') return null;
  if (data.published !== true || data.disabled === true) return null;
  const title = PRINTABLE_TEXT(data.title, 120);
  const skill = PRINTABLE_TEXT(data.skill, 160);
  if (!title || !skill) return null;
  const knownIds = (list) => list.map((item) => item.id);
  const pick = (value, list, fallback) => (knownIds(list).includes(value) ? value : fallback);
  const themes = [].concat(data.theme || 'none').filter((t) => knownIds(PRINTABLE_LIBRARY_THEMES).includes(t));
  return {
    id,
    title,
    subtitle: PRINTABLE_TEXT(data.subtitle, 120),
    skillArea: pick(data.skillArea, PRINTABLE_LIBRARY_SKILLS, ''),
    skill,
    skillDetail: PRINTABLE_TEXT(data.skillDetail, 120),
    type: pick(data.type, PRINTABLE_LIBRARY_TYPES, ''),
    theme: themes.length > 1 ? themes : (themes[0] || 'none'),
    // Anything other than exactly 'free' is shown as Plus, matching the download function.
    plan: data.access === 'free' ? 'free' : 'plus',
    pages: Number.isInteger(data.pages) && data.pages >= 1 && data.pages <= 20 ? data.pages : 1,
    grade: Number.isInteger(data.grade) && data.grade >= 1 && data.grade <= 12 ? data.grade : null,
    hasAnswerKey: data.hasAnswerKey === true,
    isSample: false,
    thumbnail: `images/printables/${id}-thumb.png`,
    preview: `images/printables/${id}-preview.png`,
    description: PRINTABLE_TEXT(data.description, 400),
    searchTerms: [].concat(Array.isArray(data.searchTerms) ? data.searchTerms : []).map((t) => PRINTABLE_TEXT(t, 40)).filter(Boolean).slice(0, 30),
    order: Number.isFinite(data.order) ? data.order : 1000,
  };
}

// Reads the published catalog (public read, no sign-in needed) and fills PRINTABLE_LIBRARY_RESOURCES.
// Resolves to true when the catalog loaded (even if empty) and false when it could not be read.
async function loadPrintableCatalog() {
  try {
    const [{ db }, store] = await Promise.all([
      import('./firebase-config.js'),
      import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js'),
    ]);
    const snapshot = await store.getDocs(store.query(store.collection(db, 'printables'), store.where('published', '==', true)));
    const list = [];
    snapshot.forEach((doc) => { const resource = printableFromCatalog(doc.id, doc.data()); if (resource) list.push(resource); });
    list.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title));
    PRINTABLE_LIBRARY_RESOURCES.splice(0, PRINTABLE_LIBRARY_RESOURCES.length, ...list);
    return true;
  } catch (error) {
    console.warn('Printable catalog could not be loaded.', error?.code || error);
    return false;
  }
}

if (typeof module !== 'undefined') {
  module.exports = { printableFromCatalog, PRINTABLE_LIBRARY_SKILLS, PRINTABLE_LIBRARY_TYPES, PRINTABLE_LIBRARY_THEMES };
}
