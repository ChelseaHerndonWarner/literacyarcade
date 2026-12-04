# Adding and managing Printable Library worksheets

Owner tool: `tools/printables/printables.js`. **Every command is a dry run** (reads and writes nothing) until you add
`--apply`. Applying needs administrator credentials kept outside this repository and, for the real project,
`LA_CONFIRM_PRODUCTION=literacy-arcade`. Never put keys, emails, student data, PDFs, answer keys or worksheet sources in this repository.

## Add a new worksheet (about ten minutes)
1. **Finish the student PDF** in the private `printable-templates/` folder (one page, file name ending `_student.pdf`).
   Keep its source, art, answer proof and output private.
2. **Make the two preview images** from the student PDF, choosing its tier. From the repository root:
   `osascript -l JavaScript printable-templates/make-previews.js <student.pdf> <id> --tier free|plus`
   Free = the complete page. Plus = reduced size with the repeated "Literacy Arcade – Preview" watermark. Look at both images.
   `<id>` is lower-case letters, digits and hyphens, for example `winter-color-by-sound-ow`.
3. **Upload the student PDF** in the Google Cloud console (never the Firebase console) to the private bucket as `printables/<id>.pdf`.
4. **Add the catalog entry** (a dry run first, then again with `--apply`):
   `node tools/printables/printables.js add <id> --title "Winter Color by Sound" --subtitle "Two Sounds of OW" --skill-area vowel-teams --skill "Phonics: two pronunciations of ow" --type color-by-sound --theme winter,christmas --access free --description "One or two sentences." --search "ow,snow,cow"`
   It creates an UNPUBLISHED entry (nothing is visible and nothing can be downloaded yet).
5. **Publish the preview images**: add `images/printables/<id>-thumb.png` and `-preview.png` to the website through a normal pull request and merge.
6. **Check, then publish.** `node tools/printables/printables.js check <id> --pdf <student.pdf> --access free|plus --live` (needs credentials) compares
   the local student PDF with the uploaded file (identical contents), the catalog entry (title, description and the other fields are present, access matches)
   and the preview images (right size and, by reading the pixels, the watermark for Plus or the clean complete page for Free). Then look at the card yourself:
   title, description, thumbnail and preview must all show THIS worksheet. Finally `node tools/printables/printables.js publish <id> --pdf <student.pdf> --apply`,
   which repeats the PDF match and refuses on any problem.
7. **Check as a member**: sign in, open the card, download it; the daily limits and download record apply.

## Teacher answer keys, grade and Roots & Reading
- Add `--grade 4` (shown as "Grade 4") and, when the printable has a teacher answer key, `--has-answer-key` to the `add` command. There is NO separate catalog entry and NO public preview of a key.
- Upload the key in the Google Cloud console (never the Firebase console) to the same private bucket as `printable-keys/<id>.pdf` (a different folder from `printables/<id>.pdf`; same 7 MB limit). The key file name should contain `teacher_answer_key`.
- `check` and `publish` take `--key <teacher-answer-key.pdf>` and compare it with the uploaded key; publishing refuses when the entry has `hasAnswerKey` and the key is missing or different.
- Members get the key from the preview ("Download Teacher Answer Key") through `getPrintableDownload` with `kind: 'answer-key'`. It always requires Plus or Plus Family, whatever the printable's own access is. A key download is recorded separately (`kind: 'answer-key'`) and does not use the student-PDF daily allowance; keys have their own allowance at the paid limit.
- Type "Roots & Reading" and skill area "Morphology & Word Study" are in `printable-library-data.js`. Use `--type roots-reading --skill-area morphology --theme none`.

## Standard descriptions
Silly Stories resources always use this description (no plot summaries): "Practice parts of speech by filling in the blanks with nouns, verbs, adjectives, and more to create a silly story."
Multi-page printables show page 1 only in the watermarked preview, and the preview dialog says so ("This printable has N pages…"). Browsing every page of a preview is a possible future enhancement.

## Everyday changes (take effect at once, no deployment)
| Task | Command |
|---|---|
| Free to Plus | first publish the watermarked previews (steps 2 and 5), then `set-access <id> plus --apply` |
| Plus to Free | `set-access <id> free --apply` (then switch to the complete-page previews) |
| Hide a worksheet | `unpublish <id> --apply` (hidden, downloads refused) |
| Emergency stop | `disable <id> --apply` (downloads refused immediately; `enable` reverses it) |
| Daily limits | `limits --free 10 --paid 100 --apply` |
| Mark a test or owner account | `internal add <user id> --note "owner test account" --apply` (copy the user ID from Firebase console > Authentication) |
| See the catalog | `list` |
| 12-month record clean-up | `purge` (dry run), then `purge --apply` |

A resource that is unpublished, disabled, missing from the catalog or missing its PDF cannot be downloaded: the download function checks
the catalog on every request, so a direct request for it is refused.
