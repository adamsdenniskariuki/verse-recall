# Verse Recall — Bible Memory

**By Made by Favor. Inspired by Joshua 1:8.**
A quiet place to learn Scripture, practise recall and return to the words you keep.
Live at **<https://verserecall.madebyfavor.com/>**.

- **Practise:** Read → Fill → Arrange → Recall → Results, with no timer. Hints, including
  first letters, are recorded and never count as unaided recall.
- **Content:** ten curated memory plans (Foundations, Psalm 23, the Romans Road, the
  Beatitudes, the Lord’s Prayer, Fruit of the Spirit, the Armour of God, comfort for
  anxious days, promises, and a verse a week for a year), a verse of the day, and the
  whole 66-book Bible in **WEB British**, **BSB** and the **KJV** via a book/chapter/verse picker.
  **KJV is the default** for new or unset choices; existing saved translation choices are kept.
  Verse references show the actual displayed version across the library, practice, plans, picker
  and search. Personal labels are marked unverified; live citations do not infer a speaker's version.
  You can also add personal passages. Official passages have **Open in** links to the same
  reference on Bible Gateway (NKJV, AMP, MSG, NLT, ESV); pick your preferred one in Settings.
- **Find a verse:** type a half-remembered phrase, a few words or a reference (“John three
  sixteen”, “1 Cor 13 4”, “psalm xxiii”) and get ranked matches with highlighted words, nearby
  verses and a WEB/BSB/KJV toggle. Ask for a topic (“verses about anxiety”), or use live mode to
  list the verses quoted in a sermon. See [Find a verse](#find-a-verse).
- **Rhythm:** spaced reviews, gentle streaks with saved streak freezes, XP and badges.
- **Comfort:** serif scripture with a clean interface, a dyslexia-friendly reading font,
  several colour themes, light/dark mode that follows the system, and optional
  read-aloud using the browser’s own voices.
- **Private and offline:** no account, analytics or backend. Progress stays in browser
  storage. The app installs as a PWA, and the Bible chapters you open are cached for
  offline use. A versioned JSON backup moves progress between devices.

## Find a verse

```mermaid
flowchart LR
  S[Speech] -->|browser service or on-device Whisper| T[Editable text]
  T --> Q[Typed words or reference]
  Q --> R[Reference parser]
  Q --> K[Fuzzy keyword index]
  Q --> P[Topic lists]
  Q -.->|optional download| E[Meaning: on-device embeddings]
  R --> M[Merge and rank]
  K --> M
  P --> M
  E --> M
  M --> V[Top matches with context]
```

- **Reference parser** (`src/search/reference.ts`): written and spoken forms, abbreviations,
  ordinals (“first”, “1st”, “I”), Roman numerals, number words (“one nineteen one oh five”),
  ranges, and typo-tolerant book names. Impossible verses are ignored.
- **Keyword index** (`src/search/keyword.ts`, `normalize.ts`): one index over WEB British, BSB
  and KJV. Words are stemmed, archaic forms are folded (thee/thou/hath/-eth), and typos and
  sound-alike words (“feat” → “feet”) still match. Words that appear together in order rank higher.
- **Topics** (`src/search/topic-data.ts`, `topics.ts`): 29 original topic lists written for Verse
  Recall (anxiety, comfort, forgiveness, courage…); no published topical index is copied. Questions
  such as “verses about anxiety” or “verses for when I am afraid” (typos allowed) return the list in
  its curated order, labelled **Topic**, alongside keyword matches. Topics can also be browsed.
- **Ranking** (`src/search/rank.ts`): results are merged; a verse found by more than one strategy
  gets a small bonus (topic lists keep their curated order). Each result shows a confidence and which strategy found it.
- **Build:** `npm run build:search` (`tools/build-search-index.ts`) writes
  `public/search/<id>/` (meta 128 KB + postings 645 KB; about 565 KB gzipped) and
  `src/search/version.ts`. The app verifies both files by SHA-256, and the service worker keeps
  them for offline use. A unit test fails if the committed index is stale.
- **Quality:** `tests/search-golden.ts` holds 44 paraphrase → verse cases; the unit suite
  requires 85% top-3 accuracy (currently 44/44).
- **Privacy:** search runs entirely on the device. Recent searches (up to 20) are stored
  locally and included in backups; older backups without them still import.

### Voice input

Tap **Speak**; the words appear in the search box and a completed phrase searches automatically
when the browser finishes listening (pause or tap **Stop**). Private voice searches after you
tap **Stop**, or its 30-second limit. Interim words do not trigger searches. The transcript stays
editable: correct it and press **Search** to try again. New searches, edits and leaving Find
discard stale results; leaving Find also cancels pending voice input. Search labels separate
reference matches, wording similarity, related meanings and curated topics. Scores rank matches;
they are not quotation probabilities, and keyword similarity is not proof of quotation. The
microphone is requested only then, and audio is never saved. Choose the engine under
**Settings → Voice input** (stored locally and in backups; older saves default to the browser):

| Engine | Where audio goes | Download |
|---|---|---|
| Browser speech service (Web Speech API) | The browser may send it to its provider; **in Chrome it goes to Google** | None |
| Private · Standard (Whisper tiny.en, 8-bit) | Stays on the device | 58 MB, once |
| Private · More accurate (Whisper base.en, 8-bit) | Stays on the device | 94 MB, once |

Private voice (`src/voice/*`, lazy chunk plus a worker) downloads only after the user agrees.
Each file is pinned by URL and SHA-256 in `src/voice/models.ts`: the model from Hugging Face
([onnx-community/whisper-tiny.en](https://huggingface.co/onnx-community/whisper-tiny.en),
[whisper-base.en](https://huggingface.co/onnx-community/whisper-base.en), pinned commits;
Whisper by OpenAI, Apache-2.0), and transformers.js 4.3.1 (Apache-2.0) and the
onnxruntime-web WASM runtime (MIT) from jsDelivr. Files are kept in the `verse-recall-voice`
cache only after they pass their checks, so private voice then works offline. The engine
reads only that cache, re-verifies it before use and never fetches at run time. Recording
stops after 30 seconds. Find a verse can remove the download.

While phrase search or live mode is listening, a waveform and labelled input-level meter
show real microphone samples, not a simulated animation. Private voice reuses its recording
stream. Web Speech does not expose its stream, so after its listening/permission event the
waveform opens a separate local microphone stream; those samples are never uploaded or saved.
If sampling or Web Audio is unavailable, an explicit note replaces the waveform and speech
recognition continues. Reduced-motion mode shows only the slowly updated input level.
Stopping, cancelling, leaving Find, changing engines or an error releases the analyser and
its audio context; microphone tracks are stopped as well, including late permission responses.

### Meaning search

Optional and off until the user opens **Search options**, taps **Turn on meaning search** in Find a verse and agrees to
a one-time download (about 58 MB). It then finds verses that say the same thing in other words
(“arrogance comes before a downfall” → Proverbs 16:18) and is merged into the ranking as **Meaning**.

- **Model:** [BAAI bge-small-en-v1.5](https://huggingface.co/BAAI/bge-small-en-v1.5) (MIT), the
  8-bit ONNX export [Xenova/bge-small-en-v1.5](https://huggingface.co/Xenova/bge-small-en-v1.5)
  at a pinned commit (34 MB), run in a worker with the same transformers.js/ONNX runtime as
  private voice (about 15 MB, reused when private voice is already downloaded).
- **Verse vectors** (`public/meaning/<id>/`, served with the app, 8.5 MB): one vector per
  verse, the mean of its WEB British, BSB and KJV embeddings (so KJV adds no size), reduced from
  384 to 256 dimensions by PCA and stored as int8 with a per-verse scale, in shards of 4,096 verses.
- **Build:** `pip install onnxruntime tokenizers numpy`, then `python tools/build_meaning_index.py`
  (about 6 minutes, in parallel single-threaded processes with fixed batches, so output is reproducible). It writes the vectors,
  `src/semantic/version.ts` and `tests/fixtures/meaning-queries.json` (query embeddings for the
  golden tests). Rebuild it whenever the keyword index changes; a unit test checks this.
- **Integrity and privacy:** every file is pinned by SHA-256 (`src/semantic/models.ts`), stored in
  the `verse-recall-meaning` cache only after it passes, and read only from that cache, so meaning
  search works offline and queries never leave the device.
- **Quality:** `GOLDEN_MEANING` holds 16 paraphrases with few shared words. Top-3 accuracy:
  15/16 merged (keywords alone 10/16), and the main golden set stays at 44/44. “lamp for my feet”
  ranks Psalm 119:105 first.

### Live mode

Find keeps typed/spoken search and its results together, above the separate **Continuous
listening** section. Bible version controls apply to displayed search/suggestion text, not
the unidentified version a speaker used. Optional model controls live under **Search options**;
download consent, progress and errors remain visible outside that disclosure. Result cards
lead with the reference, actual version and verse text, with wording/related-idea labels
separate from the lower-priority search score.
**Search options**, examples, topics and recent searches stay above the results.
Choosing or changing a topic updates the verses below those controls without moving
focus or scrolling back up; the search status announces the result count.
A live verse's **Show** action still reveals its search results without animation,
since continuous listening is below the result area. Typing, spoken-phrase completion
and background live updates do not trigger this jump.

For a sermon or Bible study: tap **Start live listening** and Verse Recall lists each verse that is
**quoted** or **referenced**, with the time and the words heard. A recording indicator, timer and
**Stop** button stay visible. Listening ends after 90 minutes, on leaving Find, or when the voice
setting changes. Audio is never stored; heard words stay only in memory.

- **Engines:** private voice (Whisper on this device, in 8-second pieces), or the browser speech
  service after a consent note that says where audio goes (in Chrome, to Google).
- **Detector** (`src/live/detect.ts`, lazy chunk): spoken references go through the reference
  parser; quotes are found by keyword search over overlapping 12-word windows, keeping verses whose
  words appear in order (typos and sound-alikes allowed) in WEB British, BSB or KJV wording. Each
  verse is reported once, and near-identical parallel verses are folded together.
- **Related suggestions** are a separate, opt-in mode (off on page load). It searches the latest
  completed speech with the same keyword/topic ranking and, only if already downloaded, meaning
  search. Up to three suggestions with verified Bible text appear in their own **not quotations**
  panel, never in the quoted/referenced list. No meaning model is enabled or downloaded by this
  switch. New speech replaces suggestions; switching them off discards them. These transcripts and
  suggestions stay in memory, not backups or recent searches, unless you explicitly open a verse.
  Detection is conservative but still depends on transcription accuracy; neither detection nor
  suggestions can reliably establish a speaker's intended citation.

## Run locally

Requires Node.js 22.12+ and a current Chromium, Firefox or Safari. Use the loopback URL,
not `file://`, because content hashing uses Web Crypto.

```powershell
npm ci
npm run dev -- --port 5178 --strictPort   # http://127.0.0.1:5178/
npm run build                             # typecheck + production build into dist
npm run preview -- --port 4178 --strictPort
```

The service worker is registered only in production builds. Browser storage is per
origin, so data does not move automatically between localhost and the live site.
Export a backup on one and import it on the other.

## Tests

```powershell
npm test               # unit, content-fidelity and migration tests (node:test via tsx)
npm run test:browser   # Playwright against the dev server
npm run build; npm run test:pages   # full browser suite + PWA/offline checks on the production build at /
npm run test:mutations # deliberately breaks code per test, expects a failing assertion, then restores
```

`npm run test:pages` blocks service workers for the shared suite, so request mocks still
apply. `tests/pages.spec.ts` opts in to verify the manifest, icons, the precached shell and
an offline reload of an opened chapter. Mutation logs are written to the ignored
`verification/` folder. Responsive layouts are checked at 360, 768 and 1440 px, and every
theme’s text and accent pairs are tested against WCAG AA contrast.

## Deploy (GitHub Pages)

- **Source:** *Settings → Pages → Build and deployment → GitHub Actions*.
  `.github/workflows/pages.yml` runs on every push to `main`: `npm ci`, unit tests, build,
  then the production browser suite. Only `dist` is uploaded. A failing test blocks the deploy.
- **Permissions:** the actions are pinned by SHA. Only the deploy job gets `pages: write` and
  `id-token: write`, and no secrets are used.
- **Domain:** Vite builds for the root `/`, not `/verse-recall/`. `public/CNAME` and the
  repository's Pages custom-domain setting must both be `verserecall.madebyfavor.com`. The DNS
  record is a DNS-only `CNAME verserecall → adamsdenniskariuki.github.io`, with proxying off for
  certificate issuance. Do not change the apex or other subdomains. HTTPS is enforced; after
  any DNS or certificate change, check the Actions run and the Pages settings.
- **Offline:** Vite emits `sw.js` at build time (`vite.config.ts` + `tools/service-worker.js`).
  It precaches the hashed shell, uses network-first for pages and cache-first for
  `/bibles/<snapshot>/` chapters. Old app caches and chapters from other snapshots are pruned
  on activation.
- **Icons:** `public/icons/icon.svg` is the source. Regenerate the PNGs with
  `node tools/make-icons.mjs`.

## Compatibility

Verse Recall was previously called WordKeep. These identifiers must not change, because
existing saves and backups depend on them:

| What | Value |
|---|---|
| Save keys | `localStorage["wordkeep.prototype.v2"]` (current) and `wordkeep.prototype.v1` (migrated in memory; the original value is kept untouched) |
| Backup | `{ "format": "wordkeep-backup", "version": 2, "exportedAt", "state" }` |
| Bulk verse template | `{ "format": "wordkeep-verses", "version": 1, "verses": [...] }` |
| Passage IDs/versions | Curated IDs, `user-<uuid>` personal IDs with SHA-256 revisions, official snapshot references |
| Test setting | `WORDKEEP_TEST_URL` |

Later additions are optional keys with explicit validation, so older saves load unchanged.
These additions are appearance flags (unchosen defaults move to the new look; explicit
choices, including Consolas or Purple, are kept), plan progress, the welcome tour and the
`journey` (streak/XP) and `searches` (Find a verse history). Damaged saves are never silently replaced: the user sees a notice and
must choose to replace. Imports are fully validated, previewed and merged conservatively
before confirmation.

**Limits:** 100 personal entries (1–120 words, 2,000 characters each), 100 added official
selections, JSON files up to 1 MiB, and ranges within one chapter. Backups are
**unencrypted** and contain typed answers, so keep them private. One active exercise per
device; no multi-tab sync.

## Content provenance and rights

Bundled texts are WEB British (public domain), BSB (CC0) and KJV (public domain in most countries,
with the UK exception below). **NIV, ESV and NKJV are not included**, and no
licence is claimed for them. The **Open in** links only open biblegateway.com in a new tab
(`rel="noopener noreferrer"`); no text from those translations is fetched, bundled or cached. Shuffled or hidden text is presented as a learning exercise,
not an altered translation.

| Translation | Source | Rights |
|---|---|---|
| WEB British Edition (2020 stable) | [eng-webbe VPL](https://ebible.org/Scriptures/eng-webbe_vpl.zip) via [ebible.org](https://ebible.org/find/details.php?id=eng-webbe); not the American WEB | [Public domain](https://ebible.org/eng-webbe/copyright.htm). “World English Bible” is a trademark. |
| Berean Standard Bible | [bsb.txt](https://bereanbible.com/bsb.txt) from [official downloads](https://berean.bible/downloads.htm), snapshot 20 September 2026 | [CC0 / public domain](https://berean.bible/terms.htm) since 30 April 2023 |
| King James Version (1769 standardised text) | [eng-kjv VPL](https://ebible.org/Scriptures/eng-kjv_vpl.zip) via [ebible.org](https://ebible.org/find/details.php?id=eng-kjv), files dated 26 September 2026; Apocrypha not included | Public domain in most countries; see the note below |

**KJV rights note** (general information, not legal advice): the KJV is in the public domain
in most countries. In the United Kingdom, rights are vested in the Crown and administered by
Cambridge University Press. See Cambridge’s
[rights and permissions](https://www.cambridge.org/gb/universitypress/bibles/about/rights-and-permissions)
page. KJV is the default for new or missing translation preferences; existing users keep their
saved choice, including WEB British, BSB or personal collections. An absent preference is filled
on load/import without changing saved passage keys, snapshots, progress or exercises. Invalid
translation values are still rejected. Plans and the Bible picker use KJV when no Bible is selected.

BSB attribution: “The Holy Bible, Berean Standard Bible, BSB is produced in cooperation with
Bible Hub, Discovery Bible, unfoldingWord, Bible Aquifer, OpenBible.com, and the Berean
Bible Translation Committee.”

- `sources/official-verses.json` holds independent receipts (URL, time, SHA-256) for the
  starter verses. The fidelity test compares the bundled text to them.
- `sources/bible-catalog-receipt.json` records input hashes and coverage: 31,098 WEB British,
  31,086 BSB and 31,102 KJV references across 66 books. Blank source references are listed explicitly.
- `tools/build_bible_catalog.py` rebuilds `public/bibles/<snapshot>/` (1,189 chapter files per
  translation plus a manifest) from the official downloads. WEB British and BSB share the
  `v1-…` snapshot; KJV has its own `kjv1-…` snapshot, added with `--kjv-only` so the
  published v1 files stay byte-identical. KJV pilcrows and the brackets marking supplied
  words are removed, and Psalm superscriptions (USFM `\d` headings) are not included in
  verse 1, as in printed editions. `src/bible-version.ts` pins the manifest
  hash, and each manifest entry pins its chapter hash. Chapters load on demand and are
  verified. Git attributes disable newline conversion so the hashes hold on every OS.
- Every curated plan verse is tested to resolve in all three editions. Keep old snapshot
  folders when publishing a new one, because saves reference them.
- API.Bible and other licensed translations remain deferred until rights for hiding,
  shuffling, caching and offline use are granted in writing.

## Architecture

Vanilla TypeScript + Vite, with no UI framework or runtime dependencies.

| Area | Files |
|---|---|
| Controller and screens | `src/main.ts`, `src/ui.ts`, `src/views/*` (shell, today/library/review/progress, plans, practice) |
| Learning engine | `src/engine.ts` (stages, hints, scoring, review intervals), `src/journey.ts` (streaks, XP, badges) |
| Find a verse | `src/search/*` (lazy chunk), `src/views/find.ts`, `tools/build-search-index.ts`; voice in `src/find-voice.ts` and `src/voice/*` (lazy chunk and worker); meaning search in `src/find-meaning.ts`, `src/semantic/*` (lazy chunk and worker) and `tools/build_meaning_index.py`; topics in `src/search/topic*.ts`; live mode in `src/find-live.ts` and `src/live/*` |
| Content | `src/content.ts`, `src/plans.ts`, `src/bible-catalog.ts`, `src/bible-picker.ts` |
| Saves and transfer | `src/store.ts` (validation, migration), `src/transfer.ts`, `src/personal.ts`, `src/preferences.ts` |
| Look and sound | `src/theme.ts`, `src/styles/*.css`, `src/speech.ts`, `src/assets/verse-recall-mark.svg` |
