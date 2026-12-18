# OCR implementation reference

Audited 2026-12-02 on branch `ocr`, commit `5aa9586`; working tree was clean. OCR infrastructure added 2026-12-03; see the implementation status below before following the remaining plan. Paths below are repository-relative. Use this reference for subsequent implementation prompts; recheck only affected contracts if they change.

## Scope and invariants

- Run recognition and image preprocessing entirely in the browser with Tesseract.js and Canvas API. No image, crop, or raw recognized text goes to the backend, telemetry, or bug reports.
- Preserve existing FastAPI architecture, Python/Cython calculation engines, request contracts, JSON format, persistence key, manual editing, and UI conventions.
- Load OCR only after explicit use; keep screenshots and recognition intermediates transient. Existing backend calculation/option requests and remote equipment icons are separate from OCR.
- The original audit was documentation-only. The subsequent infrastructure change is confined to frontend OCR modules, dependency/build configuration, and focused tests; backend, schemas, calculators, and manual workflows are unchanged.

## Implemented infrastructure (2026-12-03)

Reusable screenshot input, preprocessing, tooltip layout detection and enhancement parsers now feed a unified recognition pipeline. It returns editable, revalidated import proposals independently of equipment state. Equipment Setup now lazily opens screenshot review and applies accepted proposals through the existing imported-draft workflow. Persistence still occurs only through Save equips. Unsupported equipment is rejected, and supported fields can be accepted independently. Do not infer schema expansion from the generic recognition result.

| Path | Implemented contract |
| --- | --- |
| `frontend/src/ocr/session.js` | `createOcrSession()` is side-effect-free. `recognize(canvas, {signal, onProgress, timeoutMs})` alone dynamically imports the engine. Sequential calls reuse one worker; overlapping requests reject instead of retaining a queue of screenshots. Default total timeout 90 seconds, configurable 1–300000 ms. `cancel()` terminates current work and allows explicit retry; `close()` is final/idempotent. Stale completion/progress is ignored. |
| `frontend/src/ocr/canvas.js` | Accepts only local HTMLCanvasElement/OffscreenCanvas, not file URLs, remote images, or strings. Requires nonzero dimensions, at most 4096 pixels per side and 4,194,304 pixels total; PNG encoding is limited to 16 MiB. Transfers encoded bytes without data URLs. The screenshot utilities below enforce decoding limits before Canvas allocation. Caller owns canvas cleanup. |
| `frontend/src/ocr/engine.js` | Owns the native English LSTM worker immediately, including initialization. Returns `{text, confidence, words: [{text, confidence, bbox: {x0,y0,x1,y1}}]}`; coordinates are in the supplied canvas pixels and confidence is Tesseract's 0–100 scale, not a calibrated correctness probability. Progress callbacks receive `{status, progress}` with per-stage 0–1 progress, not overall progress. Removes encoded `/input` scratch data after recognition; no text/image storage or logging. |
| `frontend/src/ocr/lifecycle.js`, `useOcrSession.js` | Screenshot review uses `useOcrSession({open, active, hostRef})` with the mounted import-container ref and explicit route/tab activity. It creates sessions only from `recognize`, never mounting/effects. Close, cancellation, prop changes, unmount, `pagehide`, `popstate`, detached host and `[hidden]` ancestors terminate workers. Mutation observation handles existing retained hidden pages; custom CSS-only hiding must also set `active=false`. Caller must clear its own returned results/previews on close. |
| `frontend/src/ocr/assets.js`, `viteAssets.js`, `frontend/vite.config.js` | Build plugin serves assets during dev and emits them into production output from installed packages. No checked-in binaries or runtime CDN dependency. Vite base paths are respected. Preview/dev assets get immutable caching headers; English traineddata also uses a versioned IndexedDB cache key. |

Exact dependency pins: `tesseract.js@7.0.0`, `tesseract.js-core@7.0.0`, `@tesseract.js-data/eng@1.0.0`, recorded in `frontend/package.json` and lockfile. The worker/core/English assets live at `ocr/tesseract-7.0.0-core-7.0.0-eng-1.0.0/`; all six core variants and WASM companions are emitted, but the worker loads only the supported LSTM variant and English `4.0.0_best_int` data. Bump the namespace with any asset upgrade. Only language data is persisted in IndexedDB; recognition results remain caller-owned memory. Native/WASM working memory can retain the current image until replaced or terminated, so closing the session is required.

**Adapter decision:** Tesseract 7's public `createWorker` resolves only after initialization and does not expose an early cancellation handle. The isolated engine therefore sends the pinned package's `load`, `loadLanguage`, `initialize`, `recognize`, and `FS` worker messages directly. This avoids leaking a worker during a hung download/init and permits transferable input buffers. This is an internal protocol dependency: rerun the real-browser contract test before upgrading. Reference: [official API](https://github.com/naptha/tesseract.js/blob/v7.0.0/docs/api.md); installed `src/createWorker.js` and `src/worker-script/index.js` were inspected for the actual v7 protocol (including relaxed-SIMD support).

EquipmentWindow dynamically imports ScreenshotImport only when Import Screenshot is opened. No OCR modules are added to `preloadPage.js` or shared UI exports. Production emits separate ScreenshotImport and engine chunks; the engine/worker/assets load only on explicit recognition. Static assets are published but not requested on normal page loads.

**Verification:** `npm test` passes 188 tests, including 18 OCR lifecycle/boundary/protocol tests, eight screenshot/preprocessing tests, ten tooltip-layout tests, ten equipment/Star Force tests, twelve flame-extraction tests, ten potential-extraction tests and thirteen pipeline integration tests; lint passes. Production build, existing prerender checks (six public pages) and browser checks passed during infrastructure implementation. `npm run test:ocr-browser` builds an isolated fixture under `/ocr-check/`, uses an isolated Chrome profile (`CHROME_BINARY` override), and exercises real local recognition, bounds/confidence/progress, worker reuse/termination, hidden-page/back-navigation cleanup, and development React StrictMode effect replay in a Vite bundle. It observes page and worker network traffic: same-origin GETs only, no eager OCR requests, and one English download reused through a language-only IndexedDB cache. The browser test needs execution outside this environment's sandbox because the sandboxed Chrome renderer does not answer automation commands. Only synthetic local PNG/JPEG fixtures are used; the test also covers upload, paste, drop, manual crop, Canvas pixel output and repeated cleanup. No backend access or screenshot uploads are used.

## Unified recognition pipeline (implemented 2026-12-03)

- `frontend/src/ocr/recognitionPipeline.js`: `createRecognitionPipeline()` creates no worker. Explicit `recognize({source, equipmentClass, slot, itemId}, options)` starts a full-tooltip pass, then at most two targeted passes recommended by the layout detector. `itemId` identifies the current editor item for stale-result checks, not a trusted recognition match. Options include `preprocessing`, `retryPreprocessing`, `layoutConfig`, `maxRetries` (0–2), `signal`, `onProgress`, and `timeoutMs` (default 120 seconds, maximum 300 seconds across OCR and API work). Passes are sequential; each entire `source.process` consumer finishes and releases its canvas before another crop starts. No recursive processing or image queue. The same lazy OCR session/English worker is reused until cancellation or close.
- `recognitionCoordinates.js` maps every word box from scaled/cropped canvas coordinates to original-image coordinates before layout detection. Retry crops round outwards and stay inside the initial tooltip crop. Retry evidence can supplement an empty section only when its heading agrees; agreeing nonempty evidence retains the original, and conflicting evidence blocks that field pending correction. Failed retries preserve full-pass evidence. Missing sections are not guessed. Geometry and retry decisions remain inspectable on the candidate.
- `recognitionOptions.js` reuses existing flame/potential context builders and loaders. Both needed option sets share one `/api/item-options` request with canonical item parameters. A bounded session cache retains at most eight keyed snapshots; optional `seeds: {flame, potential}` reuses matching existing loader responses. Keys include canonical item, slot and request parameters; manual identity/class changes cannot reuse incompatible options. Only these configuration parameters reach the backend, never screenshots or recognized text. API failures block dependent fields while equipment/Star Force remain available.
- `recognize`/`revalidate` return `{status, fields, updates, retries, confidenceMeaning}`. Each equipment/Star Force/flame/potential field includes value, validation status, rejection reason, OCR confidence indicator, original/current evidence and parser details. Confidence is not a correctness probability; manually corrected fields have no OCR confidence. Unsupported identity prevents enhancement proposals and API requests. Unsupported/missing/invalid enhancements produce no updates, preserving existing values when the future consumer merges the proposal.
- `revalidate(candidate, corrections, options)` accepts bounded text corrections: `identity: {name, level, requiredJob, type}` (null clears evidence), canonical `selectionId` and `slot`, `starForce` text, `flames: string[]`, and `potential: {rank, lines: string[]}`. These run through the same catalog, class, Star Force, flame and potential validators; there is no direct trusted-value bypass. Original OCR evidence is retained for review. Potential rows keep their original positions and duplicates; any invalid row blocks the entire potential update. Incomplete flames need explicit `acceptPartialFlames: true`.
- `accept(candidate, {fields, acceptPartialFlames, ...options})` revalidates the internal record and returns only `{equipment, updates, omitted}`; mutating a returned candidate cannot bypass validation. `fields` selects `starForce`, `flames` and/or `potential` (all by default). Explicit partial-flame acceptance must be supplied again here. Only selected fields require option loading. Acceptance never mutates equipment, settings or persistence. A new operation invalidates previous candidates; use the candidate returned by the latest `revalidate`.
- Lifecycle ownership: the caller owns the screenshot source and must call `setContext({source, equipmentClass, slot, itemId})` immediately when editor context changes, `cancel()` for cancellation, and `close()` on dialog close/navigation/inactivity. Existing `bindOcrLifecycle(pipeline, host)` handles navigation, detached hosts and retained `[hidden]` pages; CSS-only hiding still needs explicit close. The pipeline cancels OCR and API requests together, rejects late results and clears its cache/internal records on close. `screenshotSession` now exposes `revision` and `signal`; source replacement/closure invalidates candidates and aborts active work. Caller-owned results/previews must also be cleared. The review UI below binds this lifecycle; no route preload or shared OCR export was added.

**Validation:** `frontend/tests/recognitionPipeline.test.js` has thirteen synthetic integration tests covering success, combined/cached/seeded option requests, unsupported and ambiguous equipment, partial flames, invalid potential positions, manual corrections, coordinate transforms, sequential retries, conflicts, API failures, cancellation, source/class/item/slot staleness and deadlines. It uses real screenshot-session processing with injected Canvas/OCR/API doubles and existing option fixtures. All 185 frontend tests and lint pass. Real-image accuracy, final review UI behavior and device memory measurements remain unverified until representative screenshots and UI integration are available.

**Deployment limits:** Vite dev/preview asset resolution, MIME types, caching and nested-base behavior are verified; live Render headers are not. Configure static-host caching for the versioned `/ocr/*` assets (e.g. `Cache-Control: public, max-age=31536000, immutable`); serve JavaScript/WASM as such and preserve existing static-before-SPA routing. If hosting adds CSP, allow same-origin workers/scripts/connects and WASM compilation; no Blob worker or external CDN is required. No service worker was added and first-use offline support is not promised. npm audit reports two high-severity findings in the pre-existing Vite/source-map stack; unrelated dependency upgrades were left out.

## Equipment Setup review and draft integration (implemented 2026-12-03)

- `frontend/src/components/EquipmentWindow.jsx` adds an action-only `React.lazy` boundary, with **Import Screenshot** beside JSON transfer controls in `EquipmentSetupView.jsx`. `EquipmentPlanner.jsx` and `EquipmentPage.jsx` pass explicit route/setup activity. Review is inline, single-image and keyboard-accessible, uses existing theme tokens, controls and reduced-motion conventions, focuses its heading on open, supports Escape/cancel and restores trigger focus on close.
- `frontend/src/ocr/ScreenshotImport.jsx` owns transient review state, the pipeline, progress and field inclusion choices. It uses `ScreenshotInput` for upload/paste/drop/cropping and `useOcrSession({open, active, hostRef})` for lazy worker ownership. Full-image preprocessing conservatively fits existing Canvas limits without changing color; the original bitmap stays available for retries. Changing source/crop or destination invalidates pending work. External class/slot/item/profile changes remount review, releasing old screenshots/results. Close, cancel, navigation, retained hidden pages and inactivity abort work and clear transient state. There is no batch queue.
- Matching uses the existing class-filtered catalog and shared `SelectField` controls; icons reuse `EquipmentIcon`. `EquipmentAnalysis.jsx` accepts optional `reviewOptions` and `potentialReadOnly` props. In review it uses pipeline-cached data and the existing current-stars, potential-row and flame-table editors; `secondCopy` hides target/strategy/settings controls. Its normal manual-editor behavior and request path are unchanged. `recognitionPipeline.getOptions(candidate)` returns a validated candidate's option snapshots; `reviewOptions: true` obtains canonical supported editor options through the same combined request/cache, including missing/conflicted evidence that needs correction.
- Every field displays its status, rejection reason, OCR indicator and expandable text evidence. Low-confidence readings are marked uncertain. Invalid potential rows retain their positions in the editor; non-Legendary/unsupported or missing-rank potential remains unchanged and cannot be silently relabeled by the editor. Retry with a clearer crop when rank evidence is absent. Bonus Potential is always excluded.
- Editor changes stay local and disable confirmation until **Validate corrections** runs existing parsers and item-option validation again. `importDraft.js:editorCorrections` converts selections to bounded parser input using existing labels/API values, preserving potential positions, duplicates and signed cooldown values. Incomplete flames require a separate explicit checkbox, including when shortened corrections are validated. Users can instead omit flames and accept other valid fields. Confirmation revalidates selected fields once more.
- `importDraft.js:mergeRecognitionDraft(profile, accepted)` imports the current full exported setup, merges only accepted current enhancement fields, preserves unrelated equipment/score settings and same-item unrecognized fields/settings, and initializes replacements from fresh catalog choices. It exports and validates the **complete** merged profile through existing contracts before calling `importEquipmentJson`. Overall/bottom conflicts block import with the existing error; no other slot is silently removed. There are no `updateEquipmentRoll` calls, direct saved-state changes or persistence writes during review. Imported draft semantics preserve same-ID changes on Save equips; Discard changes restores the saved set.

**Verification:** all 188 frontend tests and lint pass. Three tests in `tests/ocrImportDraft.test.js` cover full-profile preservation, replacement defaults/conflicts and correction serialization. `npm run test:ocr-review` passes an isolated production-bundle Chrome/StrictMode test using synthetic OCR and existing option fixtures: review, explicit flame consent, correction/validation, invalid potential preservation, corrected duplicate/sign/position preservation, confirmation, same-ID Save equips, discard/cancel, unrelated gear/settings, 390px layout, both themes, lazy loading, option-request reuse and hidden-page cancellation during recognition. Test-only Vite substitution affects the fixture build, never production. The existing two real OCR browser checks also pass, as do production build and prerender checks for six public pages. Browser harnesses require unsandboxed Chrome in this environment. Real in-game accuracy and lower-memory-device measurements remain unverified.

## Screenshot input and preprocessing (implemented 2026-12-03)

- `frontend/src/ocr/ScreenshotInput.jsx`: reusable component consumed by the lazy screenshot review; not exported by shared UI or imported by application routes. Props: `open`, `active`, `onChange`. Upload, scoped clipboard paste and drag/drop each accept exactly one local image. Uses existing `InputField`/`SecondaryButton` conventions, an original preview, numeric keyboard-accessible crop controls, and a crop overlay. No clipboard permission/API read or global paste listener is needed. `onChange({source, region})` reports the current source/crop; `onChange(null)` invalidates prior work. The component owns the source and closes it on replacement, unmount, close/inactivity, navigation or hidden ancestors, reattaching cleanup when reopened. Consumers must clear their own results when notified of invalidation.
- `screenshot.js`: accepts still PNG and baseline/progressive JPEG only; rejects other MIME types (including SVG/GIF/WebP), APNG, MIME/signature mismatches, corrupt headers and multiple JPEG frames before decoding. Maximum input is 12 MiB, decoded dimensions 8192 per side and 16,777,216 total pixels. Header dimensions are checked before `createImageBitmap`; actual decoded dimensions are checked again, allowing JPEG EXIF orientation swaps. Decoder failures/cancellation release any resulting bitmap. Browser decoding is not interruptible; late completion is discarded and closed rather than retained.
- `screenshotSession.js`: `createScreenshotSession()` owns one immutable original bitmap, preserving it for targeted retries; no original Blob, data URL or object URL is retained. `load(file)` releases the old bitmap before replacement decode, including failed replacements. Concurrent load/process calls reject, with no queue. `drawPreview(canvas)` draws an original preview bounded to 1000 pixels on its longest side (at most 1 MP); its caller owns that canvas. `close()` is idempotent and aborts processing consumers, closes the bitmap, and clears the temporary canvas.
- `preprocess.js`: `preprocessingPlan`, `cropRegion`, `splitColumns`, `drawProcessed`, `transformPixels`. Default scale 1, color preserved, contrast 1, no inversion/threshold. Options: scale 0.25–4, grayscale boolean, contrast 0–3 (linear around 128), invert boolean, threshold null or integer 0–255. Thresholding uses luminance, after contrast/inversion. Transparent pixels composite onto white; upscaling uses nearest-neighbor sampling. Invalid or out-of-bounds crops reject rather than silently clamp. Equal-width column splitting supports 1–8 columns and preserves all pixels, including remainder pixels.
- `source.process({region, columns, ...options}, async (canvas, metadata) => {...})` processes columns left-to-right using one temporary canvas, awaits each consumer, and releases the canvas in `finally`. All plans are validated before allocating: at most 4096 pixels per output side and 4,194,304 processed pixels, matching the existing OCR boundary. Oversized output rejects with crop/split/reduce-scale guidance; no silent resizing or parallel variants. Metadata includes original-pixel `source` rectangle, `scaleX`, `scaleY`, column `index` and session `signal`. Use these to map recognized boxes back to the original. Consume the canvas before resolving; do not retain its reference.

Integration example (future review controller, no equipment parsing implied):

```js
await selection.source.process({ region: selection.region, columns: 1 }, async (canvas, { signal, source, scaleX, scaleY }) => {
  const result = await ocr.recognize(canvas, { signal, onProgress })
  // Review result transiently; source/scaleX/scaleY map boxes to original pixels.
})
```

No OpenCV or new dependencies were added. There is no preprocessing variant cache: retries redraw from the immutable original. Peak application-owned image allocations are bounded independently (one original up to 16 MP, one preview up to 1 MP, one processing canvas up to 4 MP plus its temporary pixel buffer); browser decoder/WASM overhead is additional. Actual tooltip accuracy and memory behavior on lower-memory devices remain unmeasured.

## Tooltip layout detection (implemented; synthetic validation only)

- `frontend/src/ocr/tooltipLayout.js`: pure `detectTooltipLayout(result, config?)` consumes the existing `{text, words: [{text, confidence, bbox}]}` OCR result. It returns a transient version-1 layout: ordered `rows`, overall `bbox`, identity fields (`name`, `requiredJob`, `level`, `type`, `starForce`), section occurrences, unlocated text and diagnostics. Identity fields expose `missing`/`candidate`/`ambiguous` plus original evidence; they are **not validated equipment values**. No IDs, job eligibility, flame tiers, potential effects or star counts are inferred. Later parsers must resolve against existing schemas/catalog and reject unsupported values while retaining independently supported fields.
- Sections expose `kind`, `supported`, `status` (`detected`, `empty`, `ambiguous`), `header`, body `rows`, evidence `bbox`, retry `region`, and optional Bonus Stats column layout. Kinds include `bonusStats`, `mainPotential`, `bonusPotential`, and other configured `unsupported` boundaries. Missing optional sections are absent, not zero-valued. Duplicate headings remain ambiguous. Bonus/Additional Potential is unsupported and terminates the preceding supported section; explicit Rare/Epic/Unique main-potential headings are also marked unsupported. `supported=true` only denotes a section eligible for later parsing, not proof of legal rolls or legendary rarity.
- `layoutGeometry.js` groups words into rows by relative vertical overlap and cells by gaps measured in text heights; no screenshot coordinates or absolute pixel thresholds. Bonus Stats uses an intersecting gutter supported by at least two two-cell rows to infer left/right columns; otherwise it retains cells and reports `unresolved`. Column cells remain top-to-bottom, with rows retained for alternate interpretations. No flame interpretation or preprocessing tuning is involved.
- `layoutConfig.js` holds replaceable English heading regexes, metadata anchors, title exclusions, geometry/confidence thresholds and workload limits. Defaults allow at most 5000 words and two targeted passes. Regexes are matched without mutable global/sticky state. Invalid boxes are discarded with a diagnostic; text without usable boxes remains unlocated and never gets invented coordinates. Optional `config.bounds` must contain all positioned words; otherwise detection rejects. Without bounds, only observed text extents are known.
- `targetedLayoutRequests(layout, config?)` recommends retries only for positioned low-confidence candidates, empty supported sections or unresolved Bonus Stats columns. It skips unsupported/duplicate sections and does not retry merely absent optional sections. Section retry regions end at the next known heading, preventing Bonus Potential from entering a Main Potential retry. With image bounds, empty/bottom sections can include space below their heading. Without image bounds, empty final regions cannot recover unseen space.
- `recognizeTooltipLayout(canvas, {recognize, retryRegion?, config?, signal?, onProgress?})` invokes the existing recognition function on the **full supplied tooltip canvas first**, then computes the layout. If a retry callback is supplied, only recommended regions run sequentially within the configured cap. Results return as `{layout, requests, targeted}`; targeted evidence does not automatically overwrite full-pass boundaries. Abort checks prevent stale subsequent passes. The callback is responsible for using the existing screenshot session and OCR signal and returning region-local evidence. Do not recursively call screenshot processing from inside an active `source.process` consumer; finish the full-image consumer before drawing retry regions.

Coordinates always refer to the full-pass OCR canvas. Before cropping the preserved original, map them through preprocessing metadata: original x = `source.x + bbox.x / scaleX`, similarly for y; round outward and validate with `cropRegion`. Retry result boxes are local to their own crop/scale and must be remapped before any later comparison. Nothing writes to profiles, browser storage, backend services, shared exports or route preloads.

**Verification and assumptions:** ten focused tests in `frontend/tests/tooltipLayout.test.js` use `tests/fixtures/tooltipLayout.js` synthetic OCR boxes, not real screenshot transcriptions. They cover identity/stars, optional sections, variable heights, translations/scales, shuffled words, one/two-column Bonus Stats, ambiguous gutters/headings, unsupported boundaries/tiers, malformed geometry, configurable aliases, confidence-based retry caps/order and cancellation. Combined frontend suite: 140 tests; lint passes. No image-processing/runtime dependency changed.

Unverified until real screenshots arrive: English header spellings, labeled job/level/type rows, top-of-tooltip name positioning, row overlap/gutter thresholds, and whether expanded stat columns are independently aligned. Unlabeled job banners (including color-coded allowed jobs), star glyph/color accuracy, wrapped titles, multiple simultaneous tooltips, unknown/misrecognized section headings and cropped-off headers are not reliably resolved. Unknown headings can remain body evidence, so downstream parsers must validate each line and decline ambiguous input. No fuzzy OCR substitutions, hardcoded tooltip heights, stat-value inference, or real-image accuracy claim is introduced. Refine configuration/fixtures first when screenshots become available.

## Equipment identification and Star Force extraction (implemented)

- `frontend/src/ocr/equipmentIdentification.js`: `identifyEquipment({name, level?, job?, type?}, {equipmentClass, slot?, selectionId?})` returns `resolved`, `manual-selection` or `rejected`. Resolved equipment contains only an existing numeric `id`, compatible position `slot`, and fresh canonical `item` from `equipmentChoices`. Input names are bounded to 200 characters. Matching proceeds through exact names, normalized Unicode/case/punctuation/spacing, conservative character-repair keys (0/O, 1/I/l, pipe/l, rn/m), then bounded Levenshtein distance (at most four edits and 16% of name length, minimum six characters). Repairs/fuzzy suggestions always require explicit `selectionId`, even when only one candidate remains; exact/normalized collisions never silently select a winner.
- Candidate eligibility always comes from `flameEquipment.js`/`equipmentChoices`, including exact secondary-job restrictions and weapon kind/series restrictions. Names first match the whole bundled catalog: an exact class-incompatible or unsupported item cannot fall back to a similar eligible name. Parsed level, job/family and catalog equipment type/slot narrow candidates; conflicting metadata rejects, unreadable metadata requires correction/manual review. A small label/type alias layer handles existing terms such as Gloves/Glove, not new equipment coverage. OCR numeric corrections apply only to labeled numeric metadata. The user-selected class is authoritative and is never changed by OCR.
- Repeated ring/pendant positions return all compatible slots and require explicit `slot` selection. Android, fixed `ring-4`, unknown positions and catalog entries unavailable in the picker reject. Manual ID selection must still belong to the eligible, metadata-compatible candidate list. Unknown metadata cannot be bypassed merely by supplying an ID. `identifyEquipmentFromLayout` consumes the existing identity evidence and requires manual correction for ambiguous fields instead of treating unrelated text as an equipment name.
- `frontend/src/ocr/starforceExtraction.js`: `extractStarForce(textOrLines, resolvedEquipment)` accepts explicit labeled text such as `Star Force : 25 Star (Max 30-Star)` (also optional maximum, plural Stars, zero, Unicode punctuation, and context-limited O/0, I/l/1, S/5 number repairs). Uses `supportsStarForce` AND `maxStarForceForEquipment`; out-of-range current stars or a displayed maximum conflicting with the canonical item limit reject without clamping. Conflicting duplicate readings, signed/fractional numbers, glyph-only rows, extra unsupported text and malformed lines require review. Missing text is `missing`, never an assumed zero.
- Accepted extraction returns `{status: 'accepted', current, observedMaximum, itemLimit, updates: {currentStarForce}}`. The displayed maximum is evidence only: **no `maxStarForce` target, mode, Safeguard, event setting or other item field is imported or mutated**. `extractStarForceFromLayout` reads only identified star evidence. `extractEquipmentFromLayout(layout, context)` combines identity and star proposals: an unsupported/unreadable star field leaves a resolved item available with empty updates for equipment-only import. Unresolved identity prevents star import. These helpers do not apply a profile or modify state; the existing preview/Save flow remains the future commit boundary.

Ten focused synthetic tests in `frontend/tests/ocrEquipment.test.js` cover exact/normalized/repaired/fuzzy names, metadata narrowing, manual confirmation, class/secondary/weapon restrictions, repeated/fixed slots, canonical IDs, zero/current/max stars, Tyrant limits, unsupported enhancements, contradictory readings and partial proposals. Combined suite: 150 tests; lint passes. Modules remain outside route preloads and shared exports; no dependencies, backend/calculation changes or equipment/schema expansion. Real-image correction accuracy and thresholds remain unverified pending screenshots; fuzzy scores are not probabilities. Job lists/color-coded banners and missing catalog coverage still require manual correction or rejection.

## Expanded Bonus Stats flame extraction (implemented)

- `frontend/src/ocr/flameExtraction.js`: `extractFlamesFromLayout(layout, resolvedEquipment, {options, offenseStat, acceptPartial=false})` reads **only** the single supported `bonusStats` section. Missing/empty/duplicate sections, unresolved columns, unresolved equipment, stale/missing option data, or more than four lines remain unresolved with no update. It never reads top-level aggregate stats, other sections, star-force contributions or potential. Two-column sections consume the layout detector's established columns; no new pixel heuristics were added.
- `parseFlameLine(text)` maps labels and narrow aliases onto existing `FLAME_LABELS` identifiers. It recognizes all existing single/dual stats, HP/MP, percentages, ATT/MATT, defense, level reduction, movement speed and jump, subject to the API's equipment eligibility. Supported tier forms include `Tier 4`, `Stage 4`, `[T4]`, prefix/suffix markers, and unreadable placeholders. Clear tiers outside 1–7 reject; missing/unreadable tiers may be inferred only from a unique matching API stage. Bare numeric values are never treated as tiers. Signed displayed values are preserved; percentage units must be present in the label or value for percentage options and absent for flat options.
- Dual stats require an explicit dual label, such as `STR + DEX`. Two displayed values map to the named stats (including reversed label order); a single displayed value means the same amount for both and is accepted only if the API agrees for both stats. No decomposition of combined aggregate stats occurs. Missing values, inconsistent units, unsupported options, conflicting tier/value readings and duplicate options are flagged individually. Every duplicate occurrence is excluded, rather than silently picking one. Extra lines are never truncated to four.
- Validation uses `flame_options`, `flame_stages` and `flame_values[].values[{stage, values:[{stat,value}]}]` from the existing `/api/item-options` response. Explicit tiers must match the displayed values; otherwise inference considers all available API stages and requires exactly one match. Values are compared at the same two-decimal display precision used by EquipmentAnalysis; rounding collisions remain ambiguous. No flame value tables, scoring or probability formulas were introduced in runtime code. Final proposals reuse `validEquipmentLine`, `restoreEquipmentLines` and `LINE_FIELDS.current_flames.limit`.
- Results contain `status` (`accepted`, `partial`, `manual-review`, or `unresolved`), validated `flames: [{option, stage}]`, transient per-line evidence/reasons, and `updates`. Complete results propose only `{currentFlames: flames}`. Partial results expose valid lines but have empty updates until the review caller explicitly passes `acceptPartial:true`; this prevents accidentally replacing existing flames with an incomplete scan. Zero accepted lines or a missing Bonus Stats section never propose an empty flame array. Equipment/current-star proposals remain independently usable. No persistence or profile mutation was added.
- `frontend/src/ocr/flameOptions.js`: `loadFlameOptions(resolvedEquipment, {offenseStat, signal})` reuses `apiRequest` for the existing endpoint, sending only canonical level/type/boss/base-offense configuration. For weapons, the caller supplies the confirmed class's `CLASS_STATS[equipmentClass].offense` (`ATT`/`MATT`). It requests no screenshot-derived text or pixels. `flameOptionsContext` creates a key covering item ID, position and request configuration; extraction requires `{key,data}` for the current item, rejecting stale data after selection/config changes. The caller may wrap already-fetched matching option data with this key instead of fetching again, and must abort outstanding requests on close/navigation. No automatic fetch, retry, cache, backend change or offline table was added. If option data is unavailable, flames remain unresolved while other fields can still be reviewed.

**Validation:** twelve focused tests in `frontend/tests/flameExtraction.test.js`; all 162 frontend tests and lint pass. Tests cover every returned armor/attack-weapon/magic-weapon option, four-line/two-column layouts, dual-stat values, API-constrained inference, ambiguous tiers, invalid tiers/values/units, duplicates/overflow, partial acceptance, missing sections, non-boss ranges, stale/malformed tables and cancellation/privacy of option requests. `tests/fixtures/flameItemOptions.json` is test-only output captured by calling unchanged `backend.api.main.item_options(**parameters)` locally; each fixture records its parameters. It includes level-200 boss armor, level-200 boss ATT/MATT weapons with base offense 295/353, and level-150 non-boss armor. Regenerate snapshots through that function if its contract changes; never import the snapshots into frontend runtime modules. OCR text/layouts are synthetic; real-game Bonus Stats notation, tier glyphs and recognition accuracy remain unverified until screenshots arrive.

## Legendary main potential extraction (implemented)

- `frontend/src/ocr/potentialExtraction.js`: `extractPotentialFromLayout(layout, resolvedEquipment, {options})` returns distinct `missing`, `unsupported`, `invalid`, or `accepted` outcomes with a reason, transient rank/line evidence, `potential: [{effect,value}]`, `updates`, and explicit `unsupportedSections` feedback. It reads only the detected Main Potential section. Bonus Potential is never imported; a bonus-only tooltip is `unsupported`, while absent main and bonus sections are `missing`. A valid main section can still be accepted alongside feedback that its Bonus Potential was excluded.
- Legendary rank must be explicit: a `Legendary Potential` / `Potential (Legendary)` / `Main Potential (Legendary)` heading, a standalone rank row at the start of that section, or a recognized `(Legendary Item)` banner above all enhancement sections. Rare/Epic/Unique are unsupported. Conflicting rank evidence or absent/unreadable rank is invalid, even when line values happen to match legendary tables. Rank is transient evidence, not a new persisted schema field. The item-banner interpretation and actual in-game rank placement still require screenshot validation.
- `parsePotentialLine` derives labels from `POTENTIAL_LABELS` with narrow aliases (ATT, Magic ATT, Boss Monster Damage, Ignore Monster DEF/Defense, IED, All Skill Cooldowns, etc.). It preserves percent/seconds units and signed numeric values, including negative `COOLDOWN_SEC`. It never guesses a missing unit or flips a positive cooldown number into a reduction. Unicode punctuation is normalized; bounded O/0, I/l/1 numeric corrections and 0/O, 1/l, pipe/l label corrections must resolve to one existing effect and a value available at that exact line position. Arbitrary fuzzy substitutions and unknown effects remain invalid; extra digits in a label are not silently removed.
- Up to three rows are accepted in their original order, including duplicates. Explicit units can occur after the value or, for percentages, in the label. Each row is checked with `validEquipmentLine`, the API's `potential.effects`, and its `values_by_line` entry for the original 1-based line number. Only an entirely valid potential field produces `{currentPotential: [...]}` through `restoreEquipmentLines`. Invalid rows are never dropped/compacted, which would move later rolls into different positional tables. Other independently validated equipment/star/flame proposals remain importable with no potential update. Targets, cooldown minimums, cube/event settings and existing saved data are untouched.
- `frontend/src/ocr/potentialOptions.js`: `loadPotentialOptions(equipment, {signal})` uses the existing `apiRequest` and `potentialEquipmentType` mapping (including outfit/secondary distinctions). It requests existing `/api/item-options` values with canonical level/type and `cube_type=black`, matching the recorded-stat editor; no OCR text/image is transmitted. `potentialOptionsContext` binds snapshots to item ID, slot and query parameters. Stale/malformed/missing snapshots cannot validate a field; `potential.available=false` is unsupported. A caller may reuse matching previously fetched data as `{key,data}` and must abort requests on close/navigation. No automatic requests, persisted cache, tier expansion, probabilities or value tables were added to runtime code.

**Validation:** ten focused tests in `frontend/tests/potentialExtraction.test.js`, including every effect/value returned by the captured per-line tables for hats, gloves, weapons and accessories; duplicates/cooldown signs, explicit/missing/conflicting/non-legendary ranks, Bonus Potential exclusion, units, corrected/unknown text, level/type/line-position restrictions, invalid-row preservation, stale/malformed snapshots and cancellation/privacy. `tests/fixtures/potentialItemOptions.json` records test-only responses from unchanged local `backend.api.main.item_options(**parameters)` for level-200 hat/gloves/weapon/accessory and level-150 hat, using black cubes. All 172 frontend tests and lint pass.

**Limits:** endpoint values are per-line domains, not a joint-combination validator. No joint-roll probability or restriction engine is duplicated or called by OCR. Real-image accuracy, wrapped potential lines, unsupported rank/label variants and color-only rank evidence remain unverified; unresolved text requires correction rather than schema expansion. The reusable extraction modules remain outside application route preloads/shared exports, with UI review/profile application still pending.

## Equipment model and state

| Path | Contract / reusable functionality |
| --- | --- |
| `frontend/src/data/flameEquipment.js` | Canonical catalog adapter: `equipmentChoices`, `equipInSlot`, `compatibleEquipment`, `potentialEquipmentType`, `EQUIPMENT_SLOTS`, `SLOT_LABELS`, `FLAME_SLOTS`, `CLASS_FAMILIES`, `withFixedRing`. |
| `frontend/src/hooks/useEquipmentPlanner.js` | React state owner; no external state store. Owns saved equipment/class, setup draft, selected slot, weights, upgrade settings, and storage feedback. `selectEquipment` changes draft; `updateEquipmentRoll` changes saved equipment immediately. |
| `frontend/src/components/EquipmentPlanner.jsx`, `EquipmentPage.jsx` | Planner composition and setup/stats views; setup consumes draft state, stats consumes saved state. |
| `frontend/src/data/equipmentSave.js` | Serialization, strict import validation, tolerant restoration, and reconstruction from catalog IDs. |

Runtime equipment is a map keyed by exact position (`hat`, `ring-1`, `pendant-2`, etc.). Each item has numeric `id`, `name`, base `slot`, `overall`, `icon`, `color`, `config`, and `needsFlameType`; config includes equipment type/level and boss status, plus weapon metadata where applicable. Mutable fields include `currentStarForce`, `currentPotential`, `currentFlames`, `currentFlameType`, `currentBossEquipment`, replacement cost, star limits/modes/safeguards, cooldown minimum, and laddering data. There is no formal frontend TypeScript/schema library: constructors and validators define the contract.

Canonical identity is the catalog's numeric `itemid`, exposed as runtime `id`; names are matching inputs, never new IDs. Class names must match existing keys (including `NightLord`). Position keys distinguish copies of the same item; an item ID alone cannot identify the equipped copy.

Setup imports replace the preview via `importEquipmentJson`, then `saveEquipmentSetup` applies it. Ordinary setup saves preserve saved stats for unchanged item IDs; drafts marked `imported: true` supply their own stats. OCR must use an imported-style validated draft, otherwise same-item OCR edits can be overwritten on save. Discard must leave saved gear intact. Do not call `updateEquipmentRoll` while merely reviewing OCR.

## Catalog and slot rules

- `frontend/src/data/equipment_140_250.json` and `.meta.json`: bundled 736-item GMS v270 catalog; numeric ID, name, slot, broad class families, level, equipment type, boss reward. Metadata documents filters and exact-name deduplication retaining the lowest ID. Coverage is intentionally incomplete: primarily selected level 140–250 sets/weapons, plus secondaries and selected hearts. It is not a complete item/base-stat database.
- `backend/scripts/fetch_equipment_data.py` maintains the source. Reuse the bundled catalog; do not fetch a replacement catalog during recognition.
- `flameEquipment.js` indexes by slot once, maps `overall` to `top`, filters job eligibility, and creates fresh runtime objects. `flameWeapons.js` supplies `CLASS_WEAPONS`/`getWeaponConfig`; `secondaryEquipment.js` supplies exact job restrictions. Raw catalog presence does not imply picker eligibility (e.g. unsupported weapon series or mounts).
- Repeated ring/pendant positions share a base type; ask the user to select a position when ambiguous. `equipInSlot` removes incompatible top/overall or bottom. `ring-4` is fixed Ring of Restraint, ID `1113098`, omitted from exports/calculations and restored automatically. Android is unavailable; null grid positions are layout placeholders.
- `equipmentIconUrl` uses maplestory.io. Never draw remote icons into the screenshot canvas: they are unnecessary and can taint it.

## Enhancement data and validation

| Path | Reuse and limits |
| --- | --- |
| `frontend/src/data/starforce.js` | `supportsStarForce`, `maxStarForceForEquipment`, `replacementCostForEquipment`. Check both eligibility and item-specific maximum; maximum alone does not establish support. |
| `frontend/src/data/equipmentLines.js` | `POTENTIAL_LABELS`, `FLAME_LABELS`, `LINE_FIELDS`, `validEquipmentLine`, `restoreEquipmentLines`, `equipmentLinesForRequest`. Potential: up to 3 `{effect, value}` rows; flames: up to 4 unique `{option, stage}` rows. Stages are integer 1–7. |
| `frontend/src/data/equipmentUpgrade.js` | Weight/settings restoration and `buildUpgradeRequest`; converts editor fields to existing API fields, excludes fixed ring, preserves laddering. |
| `frontend/src/data/potentialTargets.js`, `classStats.js`, `cubeCosts.js` | Existing target conversion, class main/secondary/offense mapping, cube costs. Do not recreate these in OCR. |
| `frontend/src/data/laddering.js`, `equipmentGroups.js` | Copy/transfer validation and grouping/strategy application. OCR must preserve these settings; initially target equipped copies explicitly. |
| `frontend/src/components/EquipmentAnalysis.jsx` | Existing star/potential/flame editor. Fetches `/api/item-options`, uses per-line potential values and flame option/stage values. |
| `backend/api/main.py` | Pydantic request validation; `/api/item-options` supplies potential values/probabilities, flame options/stages/tier ranges and stat values. Existing validation remains authoritative for calculations. |
| `backend/data/potential_data.json`, `backend/calc/maplestory_potential.py` | Bundled potential tables and restrictions; legendary GMS main-potential model with bundled KMS roll probabilities. |
| `backend/calc/maplestory_flames.py` | Flame tier probabilities, configuration, `option_values`, coefficient/scoring helpers. |
| `backend/calc/starforce_calculator.py`, `equipment_upgrade.py`, `backend/native/` | Calculation/planning engines and native budget implementation: leave unchanged. |

Important distinctions:

- Label keys differ: potential magic attack is `MAGIC_ATT_PCT`; flame magic attack is `MATT`. Preserve units and line order. `COOLDOWN_SEC` accepts negative values; follow existing editor/API conventions instead of blindly stripping signs.
- Line validation deliberately permits partially filled editor rows; potential numeric validation is broader than actual obtainable rolls. Strict JSON import is structural validation, not proof that a screenshot describes a legal roll. Reviewed OCR needs eligibility and available-value checks too.
- Flames store **tiers**, not displayed stat totals. Combined single/dual-stat contributions can make reverse inference ambiguous. Never copy a displayed `+stat` into `stage`, or infer flames from total stats containing base/scroll/Star Force contributions.
- There is no persisted potential rarity or bonus-potential field; current calculations assume legendary main potential. Unsupported tiers/bonus potential need an explicit unsupported result, not silent reinterpretation.
- Detailed roll tables are backend-side, not bundled frontend utilities. Recognition/parsing can be local while existing option lookup remains unchanged. If full offline semantic validation is later required, a versioned generated frontend subset needs separate design; do not duplicate engine formulas. Initially use existing option data when available and require manual correction/leave unresolved fields unchanged otherwise.

## JSON and persistence

`equipmentSave.js` exports `{format: 'maplestory-equipment', version: 1, equipment_class, equipment, score_weights?}`. Equipment entries contain `id` and snake_case saved fields such as `current_star_force`, `current_potential`, `current_flames`. `importEquipment` strips a BOM, validates class/slots/IDs/fields/conflicts, and restores catalog-backed objects. `restoreEquipment` is intentionally forgiving (drops unsupported entries, clamps values); it is not the OCR acceptance gate.

`equipmentStorage.js` uses localStorage key `maplestory-flame-equipment`, with legacy cookie recovery and cookie retirement after successful localStorage writes. The hook automatically persists saved equipment, both classes, weights and upgrade settings; storage failure is shown to the user. This is one browser-local selection, not named/cloud profiles or user accounts. MongoDB is for bug reports only.

`EquipmentWindow.jsx` implements JSON file import (1 MB limit), transfer feedback, and Blob/object-URL download with URL cleanup. `EquipmentSetupView.jsx` hosts transfer actions and Save/discard. Reuse this flow; use separate image byte/pixel limits rather than treating the JSON limit as an image policy. Never persist images, raw OCR text, confidence metadata, or temporary URLs in equipment JSON/localStorage.

## UI, bundling, deployment and tests

- Reuse `frontend/src/ui/{layout,controls,feedback,loading,equipment}.jsx`: cards, buttons, fields, `Modal`, `Toast`, error/loading states, equipment display. `WorkshopEquipmentGrid.jsx`, `EquipmentIcon.jsx`, `EquipmentDetails.jsx` preserve familiar presentation. Follow `src/ui/README.md`: native dialog focus behavior, readable status/errors, reduced motion, controlled field types, stable component keys, mobile action layout.
- Style using current theme/Tailwind conventions. Actual sources also import shared `src/ui/*.css` and component workshop styles; the frontend README's “sole stylesheet” statement is not a complete description of current imports.
- `frontend/package.json`/`package-lock.json`: React 19, Vite 8, Tailwind 4, Framer Motion, plus the exact OCR pins listed above. `vite.config.js` retains React/Tailwind plugins and development `/api` proxy to port 8000, with the local OCR asset plugin added.
- `src/preloadPage.js` uses dynamic imports; `DeferredPage.jsx` retains visited pages while hidden. OCR needs its own lazy boundary; do not include it in route preloads or shared UI exports. Cleanup must handle close/navigation, not just unmount. `main.jsx` uses StrictMode and sends an existing backend health request.
- Build: `npm --prefix frontend run build` runs Vite plus `scripts/prerender.mjs`; output `frontend/dist`. Deployment documented in `frontend/README.md`: Render static hosting, route-specific rewrites before SPA fallback; `VITE_API_BASE_URL` sets the API base. `src/api.js` handles timeout/cancellation. Backend deployment is documented in `backend/README.md` (FastAPI, one Uvicorn worker, optional native build). No root deployment YAML/Docker/nginx configuration was found; live hosting headers were not audited.
- Unit tests: Node `node:test`/strict assertions via `npm test`. Reuse `tests/equipmentSave.test.js`, `equipmentStorage.test.js`, `flameEquipment.test.js`, `equipmentUpgrade.test.js`, `starforce.test.js`, `laddering.test.js`, and sample fixtures under `examples/equipment` / `examples/laddering`.
- Browser harnesses: `scripts/browser-regressions.test.mjs`, `ui-regression.test.mjs`, `benchmark-rendering.test.mjs`; Firefox/geckodriver requirements are documented. `scripts/prerender.test.mjs` checks generated pages. `test:deployed` contacts live services and is opt-in. Backend regression coverage is in `backend/tests/`. Historical README test counts are not a current verification result.

## Proposed implementation sequence

1. **Local input and lazy boundary ? reusable input implemented; equipment integration remains.** Reuse ScreenshotInput and add an “Import screenshot” action beside JSON transfer, with an isolated lazy review component. Start with one user-selected equipment tooltip and selected class/slot; offer local crop and manual correction. Keep existing JSON actions unchanged. New OCR helpers can live under `frontend/src/ocr/`; these paths are proposals, not existing modules.
2. **Bounded image pipeline ? implemented in the screenshot utilities above.** Validate image type/bytes and decoded dimensions; reject oversized pixel allocations. Decode locally, crop to relevant regions, downscale to a measured bound, then apply limited grayscale/contrast variants with Canvas. Process sequentially; avoid base64 copies, full-image history, and parallel canvases. Close ImageBitmaps, revoke object URLs, release canvas buffers, and clear references on replacement/close/error.
3. **Recognition lifecycle — implemented.** Reuse the session and hook described above; wire the future import UI's open/active state and transient result cleanup into them.
4. **Static assets and privacy — implemented locally.** Reuse the pinned asset plugin and verified dynamic boundary. Live hosting headers remain a deployment check; do not introduce a CDN or persist screenshot-derived data.
5. **Pure parsing and review: layout, identity, current stars, expanded flames and legendary main potential implemented; review remains.** Reuse tooltipLayout.js for section boundaries and identity evidence. Normalize text locally, match eligible `equipmentChoices` by name with level/slot corroboration, and present ambiguous candidates. Resolve to existing numeric IDs only. Parse stars and main potential into canonical keys; flag uncertain star glyphs, units, tier headings and unknown lines. Keep source snippets/confidence transient. Leave flame tiers unresolved unless supported evidence uniquely identifies them; allow existing manual tier selection.
6. **Atomic draft application.** Merge accepted fields into the current setup preview, preserving unrelated slots/settings and unrecognized fields on the same item. For replacement items, use fresh catalog defaults instead of carrying old stats. Resolve overall/bottom conflicts visibly. Validate the complete candidate through existing export/import contracts plus semantic checks, then feed the resulting profile to `importEquipmentJson` (imported-style draft). Do not accidentally replace the entire set with a one-item OCR result. Apply only on Save equips; discard/cancel must preserve saved state. Detect class/slot/item changes while recognition is running before applying results.
7. **Focused verification.** Add pure parser/matcher fixtures and malformed/ambiguous cases; test canonical IDs, repeated slots, fixed ring, class eligibility, unsupported tiers, signs/units, flame ambiguity and JSON round trips. Browser checks should cover review/save/discard, same-item updates, preservation of unrelated gear/laddering, storage failure, cancellation/stale results and repeated import cleanup. Verify OCR assets are absent from initial loads, no image/text network requests, bounded memory, responsive controls and worker asset loading under production preview. Run existing affected tests, lint, build/prerender and relevant browser regressions; report missing harness prerequisites explicitly.

## Potential blockers / decisions for implementation

### Real screenshot baseline (2026-12-04)

- The user supplied 21 PNGs in `frontend/tests/fixtures/ocr/screenshots/`. `OCR_RESULTS.txt` contains actual raw Tesseract output and layout/identity/Star Force diagnostics for every image, saved explicitly at the user's request. These developer fixtures and the report are not public application assets or runtime persistence.
- Rerun with `node scripts/ocr-screenshots.mjs` from `frontend` (isolated local Chrome; requires unsandboxed execution in this environment). Uses the existing browser screenshot/Canvas/session modules and packaged English worker, processing one full image at native scale at a time. No filters, targeted retries, backend calls, flame/potential API validation or profile mutation. Fixture filename supplies class/slot context explicitly; it is not inferred from OCR.
- All 21 OCR calls completed; engine confidence indicators ranged from 54 to 64. The unchanged layout detector found no enhancement sections, and all 21 identity proposals required manual selection; no current-star proposals were accepted. Raw text often contains readable item names and enhancement lines, so completion must not be confused with successful structured extraction. Parser adaptation and ground-truth accuracy checks remain pending. Lint passes for the runner.

- The initial audit lacked screenshots. The real-fixture validation below supersedes that limitation for the supplied development images; independent validation images are still unavailable.
- Filtered catalog coverage prevents recognizing every valid game item; unsupported items must remain unresolved rather than expanding schemas or guessing IDs.
- Flame reverse inference and non-legendary/bonus potential exceed current stored semantics. Manual review is the safe initial boundary; engine/schema expansion is outside this plan.
- Runtime compatibility and local asset hosting are verified by the infrastructure tests above. Live hosting headers and recognition quality/memory on representative real screenshots and lower-memory devices remain to be measured with representative screenshots and lower-memory devices.

### Real screenshot corrections and export-grounded regression (2026-12-04)

This section supersedes earlier statements that real-image extraction is unverified. It does not establish accuracy on unseen images or lower-memory devices.

The scores and four discrepancies in this section describe the initial, uncorrected export. The user-authorized export corrections and latest results below supersede them; historical baseline/experiment reports retain their original measurements.

**Ground truth and isolation.** The supplied 21 PNGs and original `maplestory-equipment-demon-slayer(4).json` remain under `frontend/tests/fixtures/ocr/screenshots/`. `mapping.json` in the parent directory assigns every screenshot to a numeric ID and exact destination slot. The export passes `importEquipment`; only current stars, current flames and current potential are compared. Targets, laddering, replacement costs, preferences and weights never enter accuracy comparisons. All 21 images have unique matches; none are ambiguous or unmatched. Superior Gollux Ring → ring-1, Whisper of the Source → ring-2, Endless Terror → ring-3; Source of Suffering → pendant-1, Oath of Death → pendant-2. Genesis Badge has no screenshot; fixed ring-4 is not exported or scored. No same-ID duplicate copies occur in this set; future ambiguous copies require explicit mapping, never name-only matching.

Every original image was visually inspected against the export's current enhancements. Four source discrepancies were confirmed and recorded separately in the mapping:

| Screenshot | Export | Visible screenshot |
| --- | --- | --- |
| Berserked | STR potential 13%, 10%, 13% | STR 13%, 13%, 10% |
| Endless Terror | STR 13%, STR 13%, All Stats 10% | STR 13%, STR 10%, STR 13% |
| Whisper of the Source | STR 13%, 10%, 13% | STR 13%, 13%, 10% |
| Commanding Force Earring | STR+INT flame tier 5 | STR+LUK flame tier 5; other flames agree |

These remain mismatches against the primary export. The harness separately identifies when accepted recognition equals the visually verified screenshot. It never silently edits the export, reorders potential lines, or calls these export matches. The other 17 screenshots are visually consistent with the export. Flame comparisons ignore display order; potential comparisons preserve positions and duplicates.

**Observed causes and targeted changes.**

- `layoutConfig.js` / `tooltipLayout.js`: recognize icon-prefixed headings, `Potential : Legendary`, `Can't Enhance`, Exceptional/Soul/footer boundaries and isolated right-border strokes. Rank is explicitly parsed; unsupported ranks and Bonus Potential still cannot enter the stored main-potential schema. Known footer labels stop extraction; arbitrary extra lines still block acceptance.
- `equipmentIdentification.js`: discriminate a unique catalog-matching name row from stars, categories and trade notices; preserve ambiguity when multiple rows match. Handle `Required Level Lv./Ly.` and `Required Job Shared`. Exact picker eligibility, class restrictions and metadata conflicts remain enforced; no fixture ID is passed to recognition.
- `starForceExtraction.js`: strip heading icons and accept the textual `Fully Enhanced` suffix as descriptive text. The current numeric star count must still satisfy the existing model limit. The suffix does not override the calculator's limit or imply a target (Destiny Axe visibly shows 22, while the existing calculator model permits a larger maximum).
- `layoutGeometry.js`: group rows against median word bounds instead of expanding union bounds. A tall cursor recognized as `_` had bridged Dreamy Belt's Star Force and Bonus Stats rows, despite correct raw text. Recover a narrow flame gutter only after a complete value and before a second stat label, retaining repeated geometric column evidence. This handles long Boss Damage/Attack Power labels without screenshot coordinates.
- `flameExtraction.js`: comma-separated dual stats, numbered icon prefixes and bounded unreadable icon forms. Low-confidence standalone numeric icons (<60 engine indicator) are missing tier evidence; high-confidence digits and textual Tier/Stage markers remain explicit and must agree with the API value table. A missing tier is inferred only from one unique existing option/value match. No OCR correction to a displayed number, replicated flame formula, or equipment-specific adjustment was added. Contradictory explicit tiers still reject; incomplete sets still require explicit partial-flame consent.
- `potentialExtraction.js`: colon rank placement, bullet prefixes, supported labels/units, duplicate lines and signed cooldown values. Adjacent wrapped lines join only when their combined syntax is valid, with bounded relative alignment/gap and no preceding numeric value. Wrapped lines are covered synthetically; these real fixtures did not require wrapping. Per-line API domains remain authoritative.
- `recognitionCoordinates.js` / `recognitionPipeline.js`: compare semantic potential effects/values and flame option/displayed-value evidence across retries instead of treating bullet/spacing differences as contradictions. Missing tier evidence can agree with an explicit tier but two conflicting explicit tiers cannot. Unreadable/lost retry rows preserve readable full-pass evidence; differing recognized values still block the field. Retry crops add half a median text height of padding, clipped to the user's crop. Tight crops had changed Shoulder level 250 to 230. A valid footer in a retry no longer invalidates its requested section merely because more than one section was detected.
- `preprocess.js` / `ScreenshotImport.jsx`: shared `tooltipPreprocessing` uses 2× high-quality Canvas interpolation, grayscale and inversion, scaling down as necessary to existing dimension/pixel caps. Original resolution, 2×/3× nearest-neighbor, interpolated grayscale/inversion, and contrast/threshold variants were measured selectively. 3× nearest-neighbor misread 13 as 12 and damaged Star Force suffixes; thresholding did not improve the probes. Settings/results are summarized in `preprocessing-experiments.json`. This is a selected combination, not an exhaustive factorial comparison of each filter independently.

**Reusable harness.** `npm run test:ocr-screenshots` (from `frontend`) runs `scripts/ocr-benchmark.mjs`, using local Chrome, the actual Tesseract worker, screenshot-session preprocessing, recognition pipeline, unchanged local `/api/item-options`, `pipeline.accept`, `mergeRecognitionDraft`, and `importEquipment`. Start the existing API first from the repository root: `.\.venv\Scripts\python.exe -m uvicorn backend.api.main:app --host 127.0.0.1 --port 8000`. `CHROME_BINARY` can override Chrome. In this environment both server startup and browser automation required sandbox escalation.

The Node harness alone imports the expected export and verified discrepancy values. The browser receives only the file, class and explicitly selected destination slot, matching normal UI context. No expected ID, enhancement, seed or correction enters the OCR pipeline. It merges accepted fields into a clean exported profile and checks that the actual importer preserves every accepted update; omitted fields cannot inherit expected enhancements. Separate review-browser tests exercise full-profile preservation, confirmation, Save equips and discard. One image at a time; this is developer benchmarking, not batch import UI.

Default runs use the same shared preprocessing and `reviewOptions` as the UI. `OCR_SETTINGS` permits explicit experimental pipeline options; `OCR_FILES` restricts a probe. The default `after` run asserts all supported fields remain exact or equal a separately verified source discrepancy, importer identity matches, and retries stay at most two. The comparison utility distinguishes exact, incorrect accepted, unresolved, unsupported and missing results. Unsupported fields are excluded from applicable denominators, never counted as successful empty recognition. Full four-field exact counts remain available separately. The saved `benchmark-before.json` captures the original pipeline; `benchmark-after.json` captures the corrected pipeline. Intermediate experiments used evolving parsers and are diagnostic, not controlled isolated algorithm comparisons.

Only canonical recognized values, status/reasons, counts, timings and retry decisions are saved. New raw OCR text/boxes and runtime screenshots remain transient. The earlier explicitly requested `OCR_RESULTS.txt` is preserved as a historical test artifact. Tests, the export, mapping and benchmark modules are outside public assets and production imports; the production build was checked for fixture files/identifiers and benchmark code.

**Measured accuracy (development fixtures, primary export).**

| Metric | Before | After |
| --- | --- | --- |
| Equipment ID + selected destination slot | 0/21 | 21/21 (100%) |
| Supported current Star Force | 0/19 | 19/19 (100%) |
| Flame option identities | 0/56 | 55/56 (98.2%) |
| Flame option/tier pairs | 0/56 | 55/56 (98.2%) |
| Complete supported flame sets | 0/14 | 13/14 (92.9%) |
| Potential effect/value lines, ordered | 0/60 | 54/60 (90%) |
| Complete supported potentials | 0/20 | 17/20 (85%) |
| Equipment with all applicable fields exact against export | 0/21 | 17/21 (81.0%) |
| Strict four-field exact (unsupported fields not successes) | 0/21 | 11/21 |
| Accepted field mismatches against export | 0 | 4/74 applicable fields (5.4%) |
| Accepted errors excluding visually verified source discrepancies | 0 (nothing accepted) | 0 observed |
| Equipment needing correction/unresolved-field review, excluding source discrepancies | 21/21 | 0/21 |
| Retry passes / images with retries | 19 / 15 of 21 | 37 / 21 of 21 |

The four remaining export-mismatched fields account for all nonexact flame/potential values. Against the separately reviewed screenshot state, all applicable fields were recognized in this run. This does not change the primary export scores above. Seven unsupported flame fields, two unsupported Star Force fields and one unsupported potential field remain unsupported; they are not empty-value successes. The manual-correction measure is an automated proxy, not an observed human correction rate; final user review remains required.

Mean recognition latency was approximately 0.65 seconds before and 0.9 seconds after on this desktop (exact timings in reports). Baseline failures never reached enhancement option validation; final timing includes actual option API validation and retries, so it is not an engine-only speed comparison. Each image uses a fresh session/worker with browser-cached language assets, and time starts after image decoding. Network cold starts and device variation were not measured. Pixel buffers at 2× use four times the native image pixels, still capped at 4,194,304 pixels and processed sequentially. At most two targeted retries and the existing 120-second total deadline remain; no parallel images, runtime caches of images/text, or new schema fields were introduced. Peak browser/WASM memory on low-memory devices is unmeasured.

**Verification:** 196 Node tests passed, including new real-fixture mapping/comparison and focused geometry, tier, retry, wrap and size-limit regressions. Lint passed without warnings. All 21 real screenshot/import regressions passed; the existing real-worker browser suite passed 2 tests; the review/Save/discard browser suite passed 1 test. Production build and the six-page prerender check passed; bundle inspection confirmed fixture exclusion and separate lazy ScreenshotImport/engine chunks. Fixture-browser builds retain their existing chunk-size advisory. Backend engines, API schemas, manual workflows and batch-import scope are unchanged. No unseen screenshot set was supplied, so all reported image accuracy is development-set accuracy.

### User-confirmed export corrections and rerun (2026-12-04)

The user confirmed that all four discrepancies were export errors and authorized correcting the test export. Updated only the current potential arrays for Berserked (STR 13/13/10), Endless Terror (STR 13/10/13), and Whisper of the Source (STR 13/13/10), plus Commanding Force Earring's current STR+INT tier-5 flame to STR+LUK tier 5. Existing import validation passed; structural comparisons verified unrelated fields were preserved. Mapping entries now have no active discrepancies and retain correction notes. Production recognition code was unchanged; expected data remains test-only.

Reran `npm run test:ocr-screenshots` against the corrected export using real Chrome OCR, the local item-options API, acceptance and the actual importer. Latest results are in `frontend/tests/fixtures/ocr/benchmark-after.json`:

| Metric | Corrected export rerun |
| --- | --- |
| Equipment ID and selected destination slot | 21/21 |
| Supported current Star Force | 19/19 |
| Flame option/tier pairs | 56/56 |
| Complete supported flame sets | 14/14 |
| Ordered potential effect/value lines | 60/60 |
| Complete supported potential sets | 20/20 |
| Equipment with every applicable field exact | 21/21 |
| Incorrect accepted / unresolved supported fields | 0 / 0 |
| Mean recognition latency | 0.83 seconds |
| Retry passes / images with retries | 37 / 21 |

The two unsupported Star Force fields, seven unsupported flame fields and one unsupported potential field remain excluded, not counted as empty successes. Strict four-field exact count is 13/21; all applicable fields match for every image. Ten affected fixture/import tests and lint also passed. These remain development-fixture results, not unseen-image accuracy.

## Batch screenshot import (2026-12-06)

Batch importing is now implemented; this section supersedes prior single-image-only scope statements. Recognition parsers, semantic validators and `tooltipPreprocessing` defaults are unchanged from the corrected 21-image baseline.

### Entry, review and application

- The existing lazy Import Screenshot entry retains its single-image flow and adds **Import multiple screenshots**. `BatchScreenshotImport.jsx` accepts multiple PNG/JPEG files through upload or drag-and-drop, shows per-image state/progress/evidence, and offers review, original preview, retry and removal. The active operation can be cancelled without discarding queued files; cancelling/closing the importer discards the entire transient queue.
- `batchSession.js` orchestrates the existing recognition pipeline sequentially. Unambiguous slots resolve automatically without a selected-item ID. Rings and pendants retain `needs-destination` until the user chooses a compatible position; occupied/empty positions and export fixtures are never used to guess it. Manual identity choices reuse `equipmentChoices`; enhancement editing reuses `EquipmentAnalysis` and `editorCorrections`, then the existing pipeline revalidation. Fixed ring-4 and class-ineligible equipment remain unavailable.
- SHA-256 of original file bytes detects identical uploads, including renamed files; duplicates are reported and skipped. Different images with the same equipment ID are permitted, including legitimate repeated ring/pendant copies. This is exact-byte deduplication, not perceptual image matching. Destination conflicts are separately displayed and rejected before combined confirmation/application.
- **Confirm this screenshot** and **Confirm all screenshots** stage internal approvals, not application changes. Replacement of a different existing item and incomplete/omitted supported enhancements require separate explicit per-item consent. Partial flames require their own consent as well. Editing, destination changes and retries invalidate approval; retries reset exceptional consents. Unsupported fields are omitted and cannot be enabled by a checkbox.
- **Apply confirmed screenshots** revalidates approved items and produces one complete imported draft through `mergeRecognitionDrafts`. Duplicate destinations and overall/bottom conflicts fail before application. It does not silently delete a conflicting bottom/overall: remove or change that equipment through normal setup before reopening/reconfirming. Unrelated slots, same-item settings, replacement values, weights and laddering remain intact; a different replacement item uses fresh catalog defaults, consistent with single import. An error or cancellation produces no partial profile update. Only Save equips persists; Discard changes restores saved equipment.
- Dirty local review edits disable retry/switch/apply until validated or explicitly discarded. Review controls and source evidence are local; no screenshots, OCR text or queue records are written to storage, telemetry or API payloads.

### Ownership and limits

| Resource | Bound / ownership |
| --- | --- |
| Source files | At most 24 files, 48 MiB total, 12 MiB each; admission is atomic for invalid/over-limit selections |
| Formats / decoded input | Existing still PNG/JPEG header checks, 8192 pixels per side and 16,777,216 pixels per image |
| Decoded originals | One image at a time, only during recognition or explicit original preview; released afterward |
| Processing | One OCR worker, sequential passes, existing 4,194,304-pixel canvas cap, at most two targeted retries and 120-second pipeline deadline per image |
| Preview | Existing maximum 1000-pixel side; at most one preview canvas; released when processing, removing, closing or changing selected review |
| Review evidence | 16 MiB accounting budget across retained candidates/options: `4 * JSON.stringify(candidate).length + 2 * JSON.stringify(options).length`; multiplied to account for private layout copies. Oversized evidence is dropped and that item gets a retryable error |
| Item options | One shared session cache with the existing eight-entry bound and canonical item/slot/configuration keys; API loads are sequential, abortable and never contain OCR evidence |

The review budget is a serialized-evidence allocation bound, not a measurement or hard cap on JavaScript object heap size. File admission reads/hashes one bounded byte buffer at a time. The existing image allocation limits still allow an original RGBA bitmap up to 64 MiB, a processing canvas up to 16 MiB plus its pixel/encoding buffers, and a preview up to approximately 4 MiB; decoder/WASM/browser overhead is additional. Low-memory-device peak heap remains unmeasured. No parallel decoding, OCR workers or unbounded request queues were introduced.

Each item has an independent pipeline validation context. `screenshotSession.releaseImage()` releases the bitmap without invalidating its revision/signal, permitting later validation of transient textual evidence. Reload and close retain their original invalidation semantics. Batch ownership lends a single lazy OCR session to these contexts; context disposal does not terminate another row's shared worker. `createRecognitionPipeline({sharedOptions})` borrows rather than clears the queue-owned option cache. `accept()` additionally returns the newly validated candidate so another confirmation/apply attempt uses the current internal record instead of its expired predecessor. These are lifecycle/ownership extensions, not recognition changes.

The queue serializes admission, recognition, preview, edits and confirmation. Cancellation aborts the active pipeline/API signal, closes the active image and terminates OCR; later images remain queued. A generation check rejects late decode/hash/OCR/API completions. Close/navigation/hidden host/unmount additionally clear files, evidence, cache, preview and worker. A changed setup profile/class remounts the importer through the existing parent key and cannot apply stale results.

### Verification and reproduction

- `npm run test:ocr-batch`: real Chrome/Tesseract regression over all 21 existing screenshots, using the unchanged local item-options API. Start the backend as documented above. It checks exact-byte duplicate rejection, rejection of confirmation before the five ambiguous destinations are selected, baseline field equality, canonical full imported equipment and preservation of unrelated badge/settings/weights/laddering. Current enhancements are blanked in the test's initial draft so missing recognition cannot inherit expected values. Only the test harness reads the expected export/baseline; recognition receives files and class, followed by explicit destination choices. No production fixture dependency was added.
- Result: equipment 21/21, supported Star Force 19/19, flame pairs 56/56, ordered potential lines 60/60, and complete applicable equipment 21/21. Unsupported fields remain excluded. One shared worker was created; peak worker count and peak decoded-source count were both one. After close, live workers, decoded sources and queued records were zero. The measured initial review accounting total was 4,171,748 bytes; initial recognition took about 15.4 seconds across the 21 images on this desktop. See `frontend/tests/fixtures/ocr/benchmark-batch.json`; timings are device-dependent and exclude later destination selection/confirmation.
- `npm run test:ocr-batch-ui`: Chrome/StrictMode UI regression with synthetic recognition covers multi-upload, drag-and-drop, individual/bulk confirmation, mandatory incomplete/partial consent, duplicate destinations, removal, manual edits/revalidation, mobile width, atomic draft application, Save, discard, active cancellation and hidden-page cleanup.
- `tests/ocrBatch.test.js`: ten focused tests cover count/byte/evidence budgets, duplicate bytes versus distinct copies, one-worker/one-image sequencing, matching option-cache reuse, ambiguous rings, atomic merging, replacement/partial consent, invalid manual values, OCR/API cancellation, active removal, late admission completion, snapshot tampering, unsupported items, fixed-slot/overall conflicts and source release/reload invalidation.
- Existing single-image review and real-worker browser suites pass unchanged. The real batch field comparison uses the preserved corrected `benchmark-after.json` rather than rewriting the baseline. No unseen images were supplied; this remains a development-fixture regression, not a general accuracy claim. No backend engine/schema changes, recognition optimization or deployment was performed.

Final checks: all 206 Node unit/integration tests passed; lint passed without warnings. Real-image batch, batch UI, single-image review, and both OCR browser contract tests passed. Production build and the six-page prerender regression passed. Bundle inspection confirmed test fixture/export/benchmark exclusion; screenshot and batch code remain behind the existing lazy ScreenshotImport boundary. No implementation blockers remain; lower-memory-device heap measurements and unseen-image validation remain unmeasured limitations.

## Performance validation and targeted changes (2026-12-07)

### Conditions and accuracy

Extended the existing `ocr-benchmark.mjs` and `ocr-batch.test.mjs` harnesses and their browser fixtures. Test-only `scripts/ocr-performance.mjs` and `scripts/fixtures/ocr-performance.js` collect worker protocol timings (action names only), item-option request counts, source dimensions, queue snapshot costs, timer delays, long tasks, renderer heap samples, isolated Chrome process memory and asset traffic. Expected equipment remains exclusively in the Node comparison/import harness. No production instrumentation, screenshots, OCR text or expected values were added to runtime storage or requests.

Measured on Windows 10 build 19045, AMD Ryzen 7 7700X, 16 logical processors, 33,517,953,024 bytes host RAM; headless Chrome **158.0.8127.108**, Vite development server and unchanged API on localhost. Each run starts with a fresh Chrome profile; later workers reuse its caches. No CPU/network throttling. CDP worker attachment and periodic PowerShell memory sampling add overhead. These timings are not directly comparable with the earlier uninstrumented 15.4-second batch. Fixture dimensions range from 310–325 pixels wide and 381–628 high; every file's dimensions and latency are recorded in the summary artifact. UI preprocessing remains bounded 2× grayscale/invert.

Both single-image runs and every batch optimization checkpoint preserved equipment **21/21**, supported Star Force **19/19**, flame option/tier pairs **56/56**, ordered potential lines **60/60**, and complete supported equipment **21/21**: **156/156**, zero incorrect accepted values, unresolved supported fields, missing supported sections or enhancement corrections. Batch identity/destination equality is measured after the five explicit ring/pendant selections; those selections are required review, not automatic slot inference. The real importer starts with cleared current enhancements and verifies the full corrected export plus unrelated settings. Commanding Force Earring was independently rechecked against the image: its second dual-stat flame is **STR/LUK tier 5**, consistent with the corrected fixture. No further export change was necessary.

Rejection is separate: all **10 unsupported fields** (2 Star Force, 7 flame, 1 potential) stay excluded, with zero accepted unsupported values. Strict four-field exact equipment remains 13/21 because unsupported fields are not successes. Eight images need review of omitted unsupported fields; five batch positions need explicit selection. The existing synthetic rejection/geometry/semantic tests cover non-legendary and Bonus Potential, malformed/missing/ambiguous evidence, cooldown lines, fixed-slot/class restrictions and repeated IDs. There are **no unseen equipment screenshots or real whole-image negative fixtures** in the supplied set. Unseen accuracy, real malformed-tooltip rejection rates and generalization across other UI scales/backgrounds remain unavailable; 156/156 is a development-fixture result only.

### Measured changes

1. Progress notifications previously cloned all completed candidates and option tables repeatedly. The benchmark now subscribes exactly as the UI does; 1,321 notifications cost **8,450.9 ms** in snapshot copying. `snapshot({immutable:true})` reuses detached, recursively frozen candidate/option presentation copies through a WeakMap, cloning only small mutable row metadata each time. The UI uses this mode; default mutable snapshots remain detached. Validation always uses private records. Updated candidates/options receive new copies; removed/replaced records do not acquire a strong cache owner. Final snapshot time was **201.6 ms**, about **97.6% lower**. This is CPU work across the complete queue/review exercise, not time to subtract directly from OCR wall time (worker work overlaps).
2. Recognition loaded 16 option responses; five ambiguous slots loaded their options after selection. Confirm and Apply then refetched 42 responses as the bounded eight-entry cache evicted earlier entries. Revalidation now supplies the row's already-retained private snapshots through the existing `seeds` API. Existing canonical item/slot/configuration checks decide reuse; changed identities/configurations cannot use mismatched seeds. The cache bound and semantic validation are unchanged. Requests across recognition, destination selection, confirmation and application fell **63 → 21**; the two extra lifecycle imports make whole-harness totals **65 → 23**. Final Confirm + Apply made **zero** requests.
3. Removing network awaits exposed a main-thread scheduling problem: cached confirmation/application chained microtasks for approximately 450–502 ms without serving the 50-ms heartbeat. Bulk acceptance now yields once per row and checks cancellation again before validation. Final maximum heartbeat delay was **18.0 ms**; confirmation plus application took **697.9 ms**, with no partial application. This deliberately trades a little total confirmation time for input/cancellation responsiveness. A focused test cancels at that yield and verifies no approvals or import are committed.

No recognition, preprocessing, Tesseract protocol, schema, equipment coverage or backend changes were made. Encoding still transfers a bounded PNG byte buffer to the worker; source/canvas allocation remains sequential. Measured snapshot churn and redundant requests justified the above changes; no evidence justified replacing encoding, changing interpolation or removing OCR retries. React render/paint cost itself was not profiled: the performance fixture measures the real queue and its UI snapshot subscription, while separate browser tests exercise the actual React UI.

### Latency and responsiveness

| Metric | Before | Final after |
| --- | ---: | ---: |
| Single-image first recognition, fresh browser assets | 1,194.9 ms | 1,132.1 ms |
| Single-image median / worst | 1,172.4 / 1,430.5 ms | 1,132.1 / 1,353.5 ms |
| Single cold worker initialization | 247.2 ms | 222.3 ms |
| Single cached-assets worker initialization median | 98.0 ms | 95.3 ms |
| Batch first image, including decode | 1,118.0 ms | 1,109.1 ms |
| Batch cold worker initialization | 206.2 ms | 214.2 ms |
| Batch warm images median / worst (remaining 20) | 1,022.0 / 1,218.7 ms | 949.6 / 1,216.5 ms |
| Full 21-image queue processing | 21,309.5 ms | 19,902.5 ms |
| Queue snapshot CPU time | 8,450.9 ms | 201.6 ms |
| Observed batch long tasks (≥50 ms) | 10 | 0 |
| Maximum batch heartbeat delay beyond 50-ms interval | 46.7 ms | 18.0 ms |

Single harness timing starts after decode, includes preprocessing/retries/options, and ends before acceptance; it creates a new worker per image. Its cached-assets timings are **not warm-worker timings**. No single-image optimization was made; its before/after variation is not a claimed speedup. Batch image timing includes decode through review capture and uses one warm worker. Total queue time excludes later manual destination selection/confirmation. The final batch reduction was about **6.6%**; intermediate optimized runs were 19.75–20.20 seconds, so this is a desktop observation, not a guaranteed percentage. Worker initialization runs from constructor to initialized response, including debugger attachment, core and language initialization.

Each 21-image recognition run still uses **58 passes**: 21 full passes and 37 targeted retries, retries on 21/21 images, maximum two per image. Batch lifecycle checks add six passes for two repeat imports, yielding 64 completed passes in its full report. No extra optimization passes were introduced. Two post-close imports took 1,103.5 and 1,024.2 ms; cached worker initialization averaged 105.3 ms. Cancelling a newly active real worker rejected in 0.6 ms and left zero active workers. These short lifecycle checks establish cleanup behavior, not long-duration leak freedom.

### Memory, limits and cleanup

| Sampled metric | Single before → after | Batch before → after |
| --- | ---: | ---: |
| Peak renderer JS heap | 51.34 → 47.11 MiB | 44.22 → 48.60 MiB |
| Peak isolated-browser private committed bytes | 473.07 → 478.66 MiB | 525.20 → 502.85 MiB |

Renderer heap is sampled every 50 ms with Chrome's precise memory flag; it excludes worker/WASM/GPU memory. Browser private committed bytes sum the isolated browser's process IDs from CDP and Windows process counters approximately once per second; this measures committed private virtual memory, **not physical RAM**. Raw reports also retain working-set sums, which can double-count shared pages and are not reported as unique RAM. Sampling misses short peaks; transient process-query failures skipped 1–3 samples per run and are counted in the artifact. `measureUserAgentSpecificMemory` was unavailable. No forced GC was used.

Final single heap was about 9.48 MiB after all 21 fresh sessions. Final batch renderer heap was about 43.59 MiB after close/repeats/cancellation, versus 38.43 MiB before; browser private bytes ended about 430.70 MiB versus 434.86 MiB before, above the initial browser baseline. Cached immutable presentation copies reduce allocation churn but can increase live presentation data; **no heap reduction or leak-free claim** follows from these numbers. Browser/JIT/allocator retention and benchmark metadata remain after worker termination. Functional counters verify one peak worker and one decoded source during the batch, then zero live workers, decoded sources and queue records after close. Low-memory/mobile, maximum-dimension inputs, long-running repeated batches and OS physical-memory peaks remain unmeasured.

Reviewed bounds are unchanged: 24 files/48 MiB queue, 12 MiB per file, 8192-side/16-megapixel original cap, 4096-side/4-megapixel processing cap, 16 MiB serialized review accounting, one decoded original/worker and at most two targeted retries. The accounting budget is an estimate, not a hard JS heap cap; existing multipliers account for private/presentation copies. `createOcrSession` defaults to **90 seconds** when called directly; the recognition pipeline supplies its existing **120-second** timeout and bounds the full operation to 120 seconds. This distinction was verified rather than silently shortening either timeout based on fast desktop fixtures. Queue/API cancellation and generation checks remain intact.

### Production assets and browser caching

The current production entry file is 265,358 bytes. Its static JS import graph totals **555,339 bytes** (including loading/catalog/line modules); this excludes route prefetches, CSS/images and deferred OCR. `ScreenshotImport` (single + batch) is **73,067 bytes**, computed gzip **24,164 bytes**; the deferred engine adapter is **1,966 bytes** (gzip 963). Worker JS is **111,307 bytes**. The selected relaxed-SIMD LSTM `.wasm.js` is **3,905,767 bytes** and embeds WASM; the separately emitted `.wasm` is **2,862,266 bytes**, but was not independently downloaded in these runs. English `.traineddata.gz` is **2,952,873 bytes**. All emitted fallback-core sizes are in the artifact. Gzip sizes were computed locally with Node zlib, not measured deployment transfers.

Cold CDP transfers were **3,905,992 bytes** for the selected core and **2,953,107 bytes** for English, including response overhead. Subsequent new workers loaded the core from disk cache with zero recorded encoded network bytes and made no further English download; the language-only IndexedDB cache was reused. Worker-script completion byte counts were unavailable in the CDP capture, so no total cold-download byte count is invented. Local production sizes and real production worker/lazy-loading contracts were checked separately; deployed CDN compression/headers and cold-network latency were not measured. Screenshot fixtures, export, mapping, benchmark code and raw results remain outside production bundles. No production deployment occurred.

### Artifacts and reproduction

`frontend/tests/fixtures/ocr/benchmark-after.json` remains the reviewed recognition baseline. New **`benchmark-performance-summary.json`** is versionable and records before/after accuracy, per-image timing/dimensions, conditions, memory, cache traffic and asset sizes. Detailed local reports remain ignored under existing `benchmark-*.json` rules: `benchmark-performance-before.json`, `benchmark-performance-after.json`, `benchmark-batch-performance-before.json`, intermediate `benchmark-batch-performance-after-{1,2,3}.json`, and final `benchmark-batch.json`. Earlier historical `benchmark-before.json` describes recognition development, not the performance baseline.

From `frontend`, with the local backend running as above:

```powershell
npm run build
node scripts/ocr-benchmark.mjs performance-after
npm run test:ocr-batch
node --input-type=module -e "import {writePerformanceSummary} from './scripts/ocr-performance.mjs'; await writePerformanceSummary(process.cwd())"
```

The summary command requires the saved before reports; capture them before an optimization, using `performance-before` for the single runner and copying the initial `benchmark-batch.json` to `benchmark-batch-performance-before.json`. Do not overwrite historical before measurements with optimized code. Chrome/backend required authorized local execution outside the sandbox in this environment. Full single runs with default settings now enforce the accuracy gate regardless of report label.

Final validation: **209 Node tests passed**, including frozen snapshot isolation/refresh, cache eviction with corrected-field validation, and cancellation during cached confirmation; lint passed without warnings. All 21 images passed single and batch real-worker comparisons and actual import validation. Batch UI, single-image UI and both production/development OCR browser contract tests passed; the final yielding change also passed a fresh batch UI run. Production build and the prerender regression over all six public pages passed. Browser fixture builds retain the existing large-chunk advisory; no test failed. Remaining measurement limitations are listed above; no implementation blocker remains.

## Final production-readiness audit (2026-12-07)

**Decision: ready for a controlled deployment, with no confirmed code/test blocker.** Merge and deployment remain manual. There was no authorized OCR deployment to inspect, so live routing, response headers, CSP and actual-device behavior still require the post-deployment checklist in [frontend/README.md](../frontend/README.md#ocr-assets-and-render-headers). Unsupported equipment/enhancements are intentional scope restrictions. Development-fixture accuracy is not unseen-image accuracy.

### Confirmed fixes and dependency exposure

- Online `npm audit` initially reported two high-severity packages: Vite 8.3.1 and source-map-js 1.2.1. Vite's findings concern the development server/editor middleware, including the [Windows editor-launch issue](https://github.com/advisories/GHSA-587h-7wmj-h5pm); [source-map-js](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) concerns malicious indexed source maps. `npm ls` traced source-map-js through Tailwind's build tooling and Vite/PostCSS. Neither tool runs in the published static browser application; production-only audit was already clean. Development servers/build inputs were the relevant exposure, not screenshot recognition in production.
- Updated Vite to **8.3.3** (manifest minimum `^8.3.3`) and the compatible transitive source-map-js resolution to **1.3.0**. Only those package resolutions changed; no forced upgrade or unrelated dependency update. The full online audit then reported **zero vulnerabilities**. Keep the lockfile and use `npm ci`; do not expose a development server as production hosting. This is an advisory snapshot, not a guarantee against future findings.
- OCR pins remain exactly `tesseract.js@7.0.0`, `tesseract.js-core@7.0.0`, and `@tesseract.js-data/eng@1.0.0`. A focused test checks manifest/lockfile pins, asset namespace and distributed notices. The optional npm funding postinstall was not approved; it is not required for recognition or asset copying.
- The build previously omitted `worker.min.js.LICENSE.txt`, even though the distributed worker references that file. It now copies the upstream notice alongside the worker and emits `THIRD_PARTY.txt`, retaining source URLs and license/README texts for worker libraries and the core's v7.0.0 submodule revisions. Existing Apache-2.0 worker/core licenses remain. The language npm wrapper declares MIT metadata, whereas the [distributed traineddata repository](https://github.com/naptha/tessdata/blob/gh-pages/LICENSE) carries Apache-2.0; no wrapper code is bundled and the data notice is included. Core dependencies include Leptonica, image libraries, zlib and openlibm; their upstream notices and libwebp patent notice are preserved. These are static distribution files, not eager runtime downloads. The reproducible browser asset test verifies their presence.
- The required broader UI regression exposed an existing 320-pixel Star Force guide overflow. Desktop `:nth-child(4/5)` placement rules outranked the mobile/tablet reset for five-card guides, leaving unintended columns and an offscreen chevron. Two responsive selectors now match that specificity. The unchanged viewport assertion and full 12-test UI suite pass. No calculator behavior or manual workflow changed. Temporary diagnostic output was removed, as was an unused no-op `closeOcr` in the benchmark fixture; the separate raw-screenshot harness's real close hook remains.

### Correctness, privacy and lifecycle review

The existing corrected export, mapping and baselines were reused. Final real single-image and batch import checks still give **156/156 supported comparisons**, **21/21 complete supported-equipment matches**, zero incorrect accepted values, and all **10 unsupported fields excluded**. Canonical option seeds must match item/slot/configuration keys; batch seeds come from private retained API snapshots. Immutable presentation copies are detached and recursively frozen, while default snapshots remain detached mutable copies. Confirmation revalidates private candidates, yields between rows and checks cancellation before committing approvals. Existing tests cover edits, seed/cache eviction, tampering, partial acceptance, replacements, ambiguous/repeated slots, fixed rings and overall conflicts.

Real review tests exercise imported-style same-item drafts, explicit consent, Save/discard, localStorage, preservation of unrelated equipment/settings and hidden-page cancellation; JSON/laddering preservation remains covered by importer and batch comparisons. The general Firefox regression verifies persistence/navigation, and the Chrome UI regression verifies manual workflows, keyboard focus, tooltips, retained pages and 320–1440-pixel layouts. The batch review workflow additionally passes at 390 pixels in both light and dark themes. This is automated accessibility coverage, not a full screen-reader or contrast certification.

No recognition/preprocessing/default timeout/resource-limit change was needed. Unit tests retain pre-decode rejection of malformed, disguised, animated and oversized images; canvas/queue limits, timeout recovery, stale results, API cancellation and StrictMode are covered by the existing suites. The browser contract test now applies the actual CSP **response header to worker assets as well as the document**, and real OCR still passes without general JavaScript `unsafe-eval`. Same-origin worker/core/language loading, nested base paths, versioned caching, WASM/gzip MIME/body checks and language-only IndexedDB reuse pass. Route preload and lazy-boundary review found no eager OCR import. Browser traffic checks and runtime source review found no screenshot/raw-text payload, telemetry, console logging or persistence path: only canonical option GET parameters leave recognition, and only explicitly saved normalized equipment values enter profile storage.

The existing batch harness accepts an optional bounded `OCR_LIFECYCLE_ROUNDS` (0–5) and an output label. The release run used **three additional full 21-image cycles**, after the original batch and two small repeat imports/cancellation. All **84 full-batch image results** remained equal; every repeated cycle closed with zero workers, decoded sources and queue records, and maxima of one concurrent worker and decoded source. Seven workers were created across the complete exercise, including the cancelled initialization; all terminated. The extended exercise recorded 238 completed OCR passes including the two small repeats. Post-close renderer heap samples were **24,685,230**, **13,661,719** and **24,819,974 bytes** after the three cycles. These fluctuating unforced-GC samples and ownership counters support cleanup behavior, not physical-RAM measurements or leak freedom. Browser private memory includes allocator/JIT retention, and two process samples were unavailable.

The existing **19.90-second** batch, **97.6%** snapshot CPU reduction, **66.7%** option-request reduction and zero observed long tasks remain historical environment-specific performance observations in `benchmark-performance-summary.json`. Audit timing was not used to replace them: the new runs validate correctness/lifecycle, with concurrent local test activity and extended instrumentation. No extensive performance retuning was performed.

### Verification results and release requirements

| Check | Final result |
| --- | --- |
| Complete frontend Node suite | **210 passed** (209 existing + pin/notice regression) |
| Complete backend discovery suite | **185 passed**, no skips; no backend edits |
| Lint | Passed, no warnings |
| Production build / prerender | Passed; all six public pages verified |
| Real OCR browser contracts | **2 passed**, including CSP on worker responses |
| Single review / batch review | **1 + 2 passed**, batch in both themes |
| General Firefox regression | **1 passed** |
| General Chrome UI regression | **12 passed**, including corrected mobile overflow |
| 21-image single + actual importer | **156/156**, zero supported mismatches |
| 21-image batch + actual importer | **21/21**, all 156 comparisons preserved; draft/settings checks passed |
| Additional full batches | **3/3 passed**, unchanged fields and post-close ownership counters |
| npm audit after targeted fixes | **0 vulnerabilities** |

Local audit reports are `frontend/tests/fixtures/ocr/benchmark-release-audit.json` and `benchmark-batch-release-audit.json`; they remain ignored generated diagnostics. Reviewed `benchmark-after.json` and `benchmark-performance-summary.json` were not overwritten. Production output contains no screenshots, character exports, expected values, benchmark modules/reports or raw OCR results. The new notices are deliberately included. Existing isolated browser-fixture builds emit a large-chunk advisory; it is not a failed build or an eager production OCR download.

Deployment uses the whole static build, existing prerender-before-SPA rewrites and versioned OCR asset directory. [Render serves existing resources before rewrites](https://render.com/docs/redirects-rewrites); actual hosting has not been tested here. Configure [Render headers](https://render.com/docs/static-site-headers) for immutable versioned assets, correct MIME types and the OCR CSP allowances described in the frontend README. Do not blanket-cache HTML, serve worker/WASM/data URLs as SPA HTML, or assume local preview config configures Render. For an OCR upgrade, review the internal worker message contract and transfer/FS behavior, update exact pins and cache namespace together, refresh notices and rerun real-browser plus screenshot regressions.

**Confirmed blockers: none remaining in local code/tests.** Live deployment verification remains a release gate after an authorized deployment, not a claimed completed check. Optional follow-ups: collect genuinely unseen/negative tooltips, test low-memory mobile browsers and larger images, conduct longer soak/physical-memory profiling and manual assistive-technology review. No universal accuracy, memory or latency claim is made. No merge or deployment was performed.


## Clipboard input discoverability (2026-12-09)

The single-image input now has a separate, clearly labeled paste control: click it, then press Ctrl+V (Command+V on Mac). The existing file input still opens the file picker. The paste control only focuses a target for the existing clipboard event handler; it does not read the clipboard programmatically, request permissions, accept file paths or change recognition. Existing image validation and lifecycle cleanup are reused.

The browser regression verifies that clicking the paste control focuses it without clicking the file input, then delivers an image clipboard event to that focused control and checks image replacement/cleanup. Both OCR browser contracts and the single-image review test passed (three tests); lint passed. Batch upload behavior is unchanged.

## Automatic destination selection (2026-12-09)

Single-image recognition now uses the same automatic slot resolution as batch recognition, without constraining detection to the equipment slot where the importer was opened. Both review screens hide destination selection for uniquely placed equipment and show only eligible positions for ambiguous rings/pendants (excluding fixed ring-4). The detected slot remains visible alongside the matched item. A shared review helper reuses existing class-eligible picker choices, deduplicates repeated equipment IDs, and allows manual identity correction across equipment types without a separate generic slot picker. Choosing a different identity revalidates it with automatic slot resolution; rings/pendants still require an explicit position. Recognition heuristics, schemas, conflict checks and draft/Save behavior are unchanged.

Validation: all 212 Node tests passed; single-review browser coverage verifies hidden unique-slot controls, manual cross-type correction, eligible ring positions and blocking confirmation before position selection. Batch browser workflows passed in both themes and assert no destination control for unique equipment. Lint, production build and six-page prerender validation passed. No new performance or unseen-image accuracy claim is made.

## Final Review Changes step (2026-12-10)

Single and batch imports now finish inside the existing modal with Review Changes. The workflow indicator covers upload, recognition, recognition review, comparison, draft application and Save equips. Compact slot cards show Current/After Import icons and canonical enhancement differences, counts, filters, selection, omitted-field explanations and text-labeled theme colors. Unchanged cards collapse unless an omitted field requires attention. Back preserves recognition review; Cancel makes no draft change. Apply Selected Changes updates only the setup draft; Save equips remains the persistence boundary.

Architecture:
- `importChanges.js` performs a pure comparison of the current exported setup draft against the actual imported result. Flames compare by option/stage independently of order; potentials preserve positions and duplicate effects. Missing recognition fields stay omitted, so same-item values/settings are preserved and replacements receive existing fresh defaults.
- Compact frozen summary entries contain accepted values and field dispositions, not raw OCR text/images. Existing canonical option snapshots revalidate acceptance without extra API requests. Selection changes recompute the actual atomic imported-style result; rendering/progress notifications do not independently clone full profiles.
- Duplicate destinations and selecting both an overall and bottom block application. Replacing equipment and removing an existing conflicting overall/bottom require explicit approval. Conflict removal is opt-in to the shared draft merger; existing default callers still reject conflicts. Existing partial-flame consent and batch incomplete-import consent remain enforced.
- The baseline is the current draft, including unsaved changes. A changed draft disables Apply until Refresh recomputes comparisons and clears replacement/removal approvals. Class changes reopen the importer. No direct roll mutation or storage write is introduced.
- Entering the summary releases decoded images/previews and terminates the OCR worker. Bounded source files and review data remain only for Back/Retry. Back restores a bounded preview without OCR; Retry waits for preview decoding to finish before loading its source. Existing queue limits, sequential processing, timeout and preprocessing defaults are unchanged.

Validation:
- Complete frontend Node suite: **223 passed**, including nine diff/selection/fixture tests and two batch summary/cache/cancellation tests.
- Single review browser regression and both light/dark batch review regressions passed. Coverage includes no mutation before Apply, selection, Back without new OCR/API calls, stale draft blocking/refresh, summary cancellation, actual imported drafts, Save and Discard.
- Both real OCR browser protocol/lifecycle tests passed, including clipboard source replacement and StrictMode cleanup. Existing Firefox navigation/persistence regression passed.
- Production build, lint and six-page prerender validation passed. OCR summary remains in the lazy importer chunk; test fixtures/harnesses remain outside production imports. Isolated browser-fixture builds retain their existing chunk-size advisory.
- All 21 real screenshots traversed the single summary/import path: **156/156 supported comparisons**, **21/21 complete supported equipment**, **zero incorrect accepted values**, **10 unsupported fields excluded**.
- All 21 traversed batch confirmation, summary and atomic import against the corrected export: **21 updated slots**, **10 excluded fields**, unrelated badge/settings/score weights preserved. Confirmation + summary + application made **zero item-option requests**. Ownership counters were maximum one worker/decoded source and zero active workers/decoded sources at summary/application. Repeated single-session imports and active cancellation passed.

Reproduce with `node scripts/ocr-benchmark.mjs changes-review` and `node scripts/ocr-batch.test.mjs batch-changes-review` from frontend with the local API running. Generated reports are ignored test-only `benchmark-changes-review.json` and `benchmark-batch-changes-review.json`; reviewed baseline artifacts remain unchanged. Latest batch recognition was 16.47 seconds and confirmation/summary/application 529.9 ms in this environment. These regression observations are not a controlled speedup claim. Windows process-memory sampling reported two failed samples; no physical-memory/leak-freedom claim or replacement performance baseline is made.

Accuracy remains development-fixture accuracy: no unseen screenshots were available. No recognition heuristics, preprocessing, OCR dependency pins, backend engines or deployment were changed for this step. No confirmed blocker remains.

## Targeted Review Changes audit (2026-12-10, after Prompt 12.1)

**Decision: ready for controlled release; no confirmed local blocker remains.** The completed production-readiness audit's backend, dependency/security, hosting and deployment findings still apply. This audit changed only summary behavior and focused test tooling; no recognition/preprocessing, engine, dependency, resource-limit or deployment changes were needed.

Confirmed fixes:
- Fixed a shadowed workflow-step variable that prevented the active recognition-review step from receiving `aria-current`.
- Added a synchronous Apply guard and disabled successful submission, preventing repeated clicks from invoking the imported-draft callback twice. Validation failure remains recoverable.
- Corrected deselection explanations: a deselected screenshot is not applied, but another selected screenshot can still change its destination. Empty deselected slots now classify as unchanged. Blocked conflicting selections no longer claim their fields were imported. Exclusion totals and the attention/changed filters now follow selection; the UI explains the count scope.
- Reused batch replacement approval instead of asking twice. A private WeakMap ties that approval to the exact draft confirmed by the batch; changing the draft before summary preparation or refreshing the summary requires new approval. Private approval state does not enlarge queue presentation snapshots.
- Focus now moves to the summary heading during layout commit and returns to the visible recognition-review heading on Back. Change labels remain added/modified/removed/unchanged; no numerical change is labeled an improvement.

Verified contracts: canonical flame order independence, ordered duplicate potential lines, same-item preservation, fresh replacement defaults, explicit overall/bottom removals, current-draft comparisons, stale refresh, selective atomic application, saved-state isolation until Save equips, and unrelated gear/targets/replacement settings/laddering preservation remain covered by the existing tests plus new assertions. Summary computations remain memoized independently of OCR progress; no new OCR passes or option requests are introduced. Existing lazy loading, lifecycle termination and bounds remain intact.

Validation results:

| Check | Result |
| --- | --- |
| Complete frontend suite | **226 passed** |
| Single summary and light/dark batch browser workflows | **3 passed**, including focus, Back, stale refresh, repeated Apply, Cancel, Save/Discard and mobile width |
| OCR asset/protocol/lifecycle browsers | **2 passed** |
| Existing Firefox persistence/navigation regression | **1 passed** |
| Existing Chrome manual-workflow/responsive UI suite | **12 passed** |
| Lint, production build, six-page prerender validation | Passed |
| Real single-image accuracy regression | IDs **21/21**, stars **19/19**, flames **56/56**, ordered potentials **60/60**; zero incorrect accepted values, all **10 unsupported fields excluded** |
| Real batch through summary, planner, Save and JSON export | **21/21**; exported values equal the proposed draft |

The existing batch harness now includes a test-only React bridge (`scripts/fixtures/ocr-summary-audit.jsx`). It renders the actual 21-card summary at 390px in both themes, exercises individual/bulk selection and filters, verifies no horizontal overflow or premature persistence, double-clicks Apply, and compares the real planner's draft and saved JSON export with the exact proposed result. The baseline and expected export remain harness-only. The batch reports one application, zero extra item-option requests during confirmation/summary/application, maximum one worker and decoded source, and zero active workers/decoded sources at summary/application. The existing repeated-import/cancellation check also passes. Browser UI interactions settled within the harness's bounded waits; this is functional responsiveness evidence, not a new performance benchmark or screen-reader certification.

Ignored diagnostic reports: `benchmark-summary-audit.json` and `benchmark-batch-summary-audit.json`. Reproduce with `node scripts/ocr-benchmark.mjs summary-audit` and `node scripts/ocr-batch.test.mjs batch-summary-audit`, with the local API running. Historical accuracy/performance baselines were not overwritten. Timings and memory samples collected by the existing harness are not promoted to a new performance baseline; extended performance benchmarking was unnecessary.

**Limitations and optional improvements:** accuracy is still measured on development fixtures, with no new unseen-image evidence. Manual assistive-technology review, low-memory-device testing and authorized live-host verification remain optional follow-up/release checks from the prior audit. Automated theme/width/focus checks do not establish full visual or accessibility certification. No physical-RAM or leak-freedom claim is made. Unsupported equipment/enhancements are intentional restrictions. No merge or deployment was performed.

## Batch results UI and automatic preparation (2026-12-14)

Batch upload/drop now starts sequential processing immediately and reads every queued screenshot before offering Review Changes. Clean batches need no per-image approval and no separate Confirm all step. The results view shows compact equipment cards with name/icon, destination, Star Force, flame tiers and potential values. One batch progress indicator replaces internal Tesseract-stage messages; raw OCR evidence, parser status codes and the six-step indicator are removed from the batch preparation view. Evidence remains transient inside the existing pipeline for validation, not exposed in the normal batch UI.

Only exceptions require action: ambiguous rings/pendants, duplicate destinations, failed recognition and missing/partial supported fields. Users can fix an item, retry or remove it after processing finishes. Optional editors reuse existing equipment controls and now have explicitly sized, aligned checkboxes, with focus/scroll moving to the selected editor. Partial flames are labeled incomplete and still require explicit consent. Ready items show their recognized values without expanding the editor. Unsupported enhancements remain excluded and clearly labeled.

`prepareSummary(profile, { all: true })` revalidates every result using retained canonical option snapshots, blocks unfinished screenshots and builds the existing final comparison without per-item confirmation. Replacement approval is deferred to the final comparison; it is not bypassed. Existing partial-import consent, conflict validation, stale-draft protection, atomic application, Save/Discard semantics, worker reuse and all file/memory limits are preserved. Recognition and preprocessing are unchanged.

Validation: **228 frontend tests passed**, including new whole-batch readiness/approval checks; lint, production build and six-page prerender validation passed. Both batch theme browser tests and the single-image browser regression passed. Browser coverage now verifies automatic upload/drop processing, no per-image approval for a clean batch, missing-stat and duplicate-slot blocking, compact checkbox sizing, correction, cancellation, navigation, Save and Discard. Desktop (1200px) and mobile (390px) screenshots were inspected in light/dark themes. Optional test-only captures can be generated with `OCR_UI_SCREENSHOT=1` when running `scripts/ocr-batch-ui.test.mjs`; images are written to the OS temporary directory.

The existing 21-image real-worker batch harness now exercises whole-batch preparation directly. All **21 equipment results** and **156 supported comparisons** remain equal to the reviewed baseline, with **10 unsupported fields excluded**, and summary/Save/JSON export checks pass. Generated local report: `benchmark-batch-results-ui.json` (ignored). No dependency, backend, deployment or recognition changes were made; unseen-image and real mobile-device limitations remain unchanged.

### Combined flame stats in batch results (2026-12-14)

Batch cards now show signed combined flame stats beneath the option/tier list, including percentage units for All stats and other percentage bonuses. Totals use the row's retained canonical item-option response and the same summation helper as the existing equipment editor; dual-stat lines contribute to both stats. No new requests, recognition passes or saved fields are introduced. Partial results explicitly say "recognized lines only"; excluded, unsupported or unresolved flames and missing option lookups do not display invented totals. These are flame bonuses, not the equipment's base stats or Star Force bonuses.

Validation: all 230 frontend tests, both batch theme browser tests, the single review browser test, lint and production build/prerender passed. Focused cases cover overlapping dual-stat lines, order independence, percentages, negative level reduction and unavailable values. Recognition logic is unchanged.

### Review Changes panel styling fix (2026-12-14)

The summary had rendered outside the importer's ContentCard, leaving text directly on the page background. It now owns a themed ContentCard with an opaque surface, padding and bounded comparison layout. Scoped styles reset the workflow list markers (preventing duplicate numbers), add explicit step/action spacing, align count values in responsive tiles, and size summary checkboxes consistently in both single and batch imports. Import/recognition behavior is unchanged.

Both batch theme browser regressions and the single review test passed, including new assertions for a nontransparent summary background, list-marker reset and step spacing. Captured desktop/mobile summaries were visually inspected; lint, production build and six-page prerender validation passed. Optional `OCR_UI_SCREENSHOT=1` captures now target the final summary, saved as `ocr-summary-{theme}-{width}.png` in the OS temporary directory.

### Class-specific equipment rejection messages (2026-12-14)

Known exact/normalized catalog names now distinguish equipment unavailable for the selected class, incompatible destination slots and generally unsupported equipment using existing picker eligibility. When decorative name rows surround a uniquely identified catalog item, the layout adapter preserves that item's rejection rather than discarding it and reporting an ambiguous name. Truly ambiguous/unknown readings still require review; rejected items never become accepted candidates. Single and batch UIs show readable class/slot messages, and low-confidence guidance now says "verify against the screenshot." A known class/slot rejection is not mislabeled as an uncertain equipment reading.

Validation: 231 frontend tests passed, including wrong-family armor, class-specific secondary, incompatible slot and decorative-row rejection cases. Single and both batch theme browser regressions, lint, production build and prerender checks passed. No equipment coverage, enhancement schema or preprocessing changes were made.
`benchmark-class-rejection-messages.json` also verifies the 21 real screenshots retain all 156 supported comparisons, zero incorrect accepted values and all 10 unsupported fields excluded; this remains development-fixture accuracy.

### Hide numeric OCR confidence (2026-12-14)

Removed the numeric OCR indicator and probability disclaimer from screenshot review. Actionable uncertain-reading warnings remain; confidence data stays internal and recognition/validation is unchanged. Lint and the single-review browser regression passed, including an assertion that the indicator is absent.

### Readable single-image results and identity gating (2026-12-14)

Single-image review now uses a compact equipment card and three responsive stat cards with actual values, combined flame totals, short actionable statuses and aligned import checkboxes. Raw evidence dumps and internal parser-status/reason lists are removed from this normal results view. Existing manual editors and partial-flame consent remain available for supported equipment.

Until equipment identity and destination are resolved, enhancement cards, import toggles, partial-consent controls and enhancement editors are hidden. Rejected items show one equipment-specific reason and recovery guidance. Batch queue cards and editors follow the same identity gate. Recognition, eligibility, semantic validation and storage behavior are unchanged; unsupported identity still produces no item-option request.

Validation: the single-image browser test and both batch-theme browser tests passed, including new incompatible-equipment cases asserting no enhancement stats/checkboxes and no option requests. Desktop/mobile captures of supported and rejected single-image results were inspected. Lint, production build and six-page prerender checks passed. Optional `OCR_SINGLE_SCREENSHOT=1` produces test-only captures in the OS temporary directory.

## Final branch and production audit (2026-12-15, including post-12.2 fixes)

**Decision: READY for controlled frontend deployment.** No confirmed code blocker remains. This covers `ocr` at `c0f5be1` plus the reviewed working-tree changes; those changes must be included in the release. No commit, merge, push, deployment or live configuration change was performed.

### Scope and decisions

- Remote `main` was verified read-only at `5aa9586a2a4f85439892b44d3f78d873aa252397`, matching local `main` and the branch's ancestor. There are no competing production commits to merge or conflict markers/whitespace errors. Both OCR commits and subsequent uncommitted/untracked source files were reviewed. The only backend change is documentation; backend engines, API contracts, requirements, equipment schema/storage/import/export and planner persistence code are unchanged from `main`. A frontend-only release is sufficient against that backend revision; the actual deployed backend revision was not independently inspected.
- The previously audited responsive guide CSS correction is the only intentional non-OCR runtime change. The tracked `scripts/.tmp-landing-review.mjs` predates this branch, is not imported by production, and was left untouched. Local `.env`, generated diagnostics, browser profiles and audit screenshots are not release assets. No new credentials, machine-specific production paths, debug logging, duplicate OCR implementation or eager OCR import was found.
- Recent fixes now covered: automatic batch preparation, compact single/batch result cards and identity gating, class-specific rejection messages, theme/checkbox/summary styling, hidden numeric confidence, combined flame stats, collapsed details, batch clipboard paste, and shared enhancement-applicability rules. Unsupported enhancements remain explicitly labeled and absent from accepted updates; they no longer inflate unresolved counts or require attention. The 10 unsupported fixture fields still remain excluded from import even though summary exclusion/problem count is now zero.
- Confirmed edge-case fix during this audit: a partial-flame consent flag could survive manual identity correction to a ring/other non-flame item. Single review now gates that consent by the matched item's flame support; batch review clears it when revalidation establishes that flames are not applicable. Supported partial flames still require explicit consent. Added unit and single-browser regressions. Recognition heuristics, preprocessing, timeouts, worker protocol and resource limits were not changed.
- Test tooling: added optional production build/preview mode to the existing real-image harnesses, corrected their obsolete unsupported-status/count expectations without modifying historical baselines, and added `scripts/ocr-production.test.mjs` to exercise the actual application in `dist`. Test fixtures and instrumentation remain outside the production entry graph.

### Final verification

| Check | Result |
| --- | --- |
| Complete frontend Node suite | **234 passed** |
| Complete backend unittest discovery | **185 passed**, no skips, including native parity |
| Lint | Passed without warnings |
| Production application build and prerender regression | Passed; **six public pages** |
| Real OCR protocol/assets/lifecycle browser suite | **2 passed**, including nested base, CSP, MIME, cache and English recognition |
| Single review and light/dark batch UI browsers | **3 passed**, including paste, corrections, Back, cancellation, consent, Save/Discard and summary totals |
| Existing Firefox persistence/navigation regression | **1 passed** |
| Existing Chrome calculator/manual/UI regression | **12 passed** |
| Actual production application browser | **1 passed**: all six routes and refreshes, no eager OCR downloads, old JSON import/reload, real single shoulder import, all 21 real screenshots through batch UI, explicit five ring/pendant destinations, both themes at 390px, selection/Back, draft isolation, Save and JSON export |
| Production-built 21-image single harness | IDs **21/21**, supported stars **19/19**, flame option/tier pairs **56/56**, ordered potentials **60/60**, zero incorrect accepted values |
| Production-built 21-image batch harness | **21/21**, all accepted values/settings preserved, **10 inapplicable fields excluded from updates**, zero unresolved summary fields |
| Dependency audit | Online `npm audit`: **0 vulnerabilities**; manifest/lockfile and installed dependency tree consistent |

The actual production UI run used the unchanged backend on an isolated local port with explicit CORS origins, not Vite's development proxy or a mocked API. It observed no console exceptions/errors, failed requests or HTTP error responses. All 21 saved/exported equipment values equal the corrected reference after canonical numeric/flame-order comparison; unrelated badge, weights, costs, targets and laddering settings are preserved. Separate existing tests cover replacements, conflicting removals, stale drafts, unresolved/unselected fields and manual calculator contracts.

The initial sandbox could not launch Python or communicate with Chrome; rerunning the authorized tests outside it resolved those prerequisites. New production-test failures during development were test synchronization/storage-format/numeric-comparison assumptions, corrected to use existing contracts. There are no remaining failed local checks. The backend emits the existing Starlette/httpx deprecation notice; isolated fixture builds emit the existing chunk-size advisory.

### Resource, privacy and artifact findings

Production batch measurements: **15.48 seconds** recognition, **462.6 ms** confirmation/summary/application including the summary UI audit, **zero** additional item-option requests for confirmation/summary/application. Maximum **one worker / one decoded source**, both zero at summary/application; queue rows zero after close. Repeated sessions and active cancellation passed. Four Windows process-memory samples failed; no physical-RAM or leak-freedom claim is made. These are targeted regression observations, not a new performance baseline or speedup claim. The final lazy importer is approximately **95.1 kB / 30.3 kB gzip**; its additional UI remains deferred, with no observed eager OCR traffic or functional responsiveness regression.

The engine still accepts only bounded Canvas bytes, transfers them to a local worker, removes worker input scratch data, suppresses raw worker errors and caches only the pinned English language data. Runtime OCR modules have no screenshot/raw-text logging, telemetry or persistent-results path. Backend traffic uses canonical item-option GET parameters; existing saved normalized equipment is the only OCR-derived profile data. Malformed/oversized images, queue/memory limits, cancellation and cleanup remain covered by existing tests.

OCR dependency pins remain `7.0.0 / 7.0.0 / 1.0.0`. All six core variants, English data and required licenses/notices are emitted; no runtime CDN is introduced. Production output was checked for fixture/export/benchmark/raw-result identifiers, scripts, source maps, local paths and secrets. None were bundled. The local audit builds used an explicit localhost API override only for verification; the final ordinary build restores the existing production API default. Do not publish the localhost-configured audit build.

Generated diagnostics are ignored `benchmark-final-production-single.json` and `benchmark-final-production-batch.json`. Historical baseline files were not overwritten. Reproduce from `frontend` in PowerShell (start the backend separately from the repository root):

```powershell
$env:CORS_ALLOWED_ORIGINS='http://127.0.0.1:4173,http://127.0.0.1:4174'
.\.venv\Scripts\python.exe -m uvicorn backend.api.main:app --host 127.0.0.1 --port 8001
```

```powershell
$env:VITE_API_BASE_URL='http://127.0.0.1:8001'
npm run build
node --test scripts/ocr-production.test.mjs
$env:OCR_PRODUCTION='1'
node scripts/ocr-benchmark.mjs final-production-single
node scripts/ocr-batch.test.mjs final-production-batch
Remove-Item Env:OCR_PRODUCTION
Remove-Item Env:VITE_API_BASE_URL
npm run build
```

### Deployment, remaining limits and rollback

No new Render-specific code/configuration is required beyond the previously documented OCR setup. There is no deployment YAML in this repository. Use repository-root build command `npm --prefix frontend ci && npm --prefix frontend run build`, publish `frontend/dist`, and set `VITE_API_BASE_URL` to the intended API origin before building (default `https://maplestory-calcs-1.onrender.com`). The backend must permit the frontend origin in `CORS_ALLOWED_ORIGINS`.

Verify the existing route rewrites and apply versioned OCR cache headers as described in [frontend deployment instructions](../frontend/README.md#ocr-assets-and-render-headers). Current Render documentation confirms [static files take precedence over rewrites](https://render.com/docs/redirects-rewrites) and [custom header paths support wildcards](https://render.com/docs/static-site-headers). Preserve JavaScript/WASM/gzip MIME types, never return SPA HTML for OCR assets, and merge worker/WASM/same-origin plus API allowances into any existing CSP. Local CSP tests passed; live Render headers/CSP/CORS and deployed backend version remain unverified. No live calculator submissions were made.

After deployment: verify six direct URLs/refreshes; confirm worker/core/English/notices return correct bodies, MIME and caching; check no eager OCR requests; import a supported single tooltip and a batch in both themes, explicitly resolve destinations, inspect totals/selection and test Cancel/Discard/Save/reload/export; check malformed input rejection, network privacy, console errors and cleanup. See the README checklist for exact headers and allowances.

Rollback: export any desired current draft first, redeploy the preceding known-good frontend commit/artifact with its matching build-time API configuration, and repeat route/manual JSON/Save smoke checks. Do not clear localStorage or change backend/schema: storage format and key are unchanged. Old versioned OCR cache entries are inert without the importer and need not be deleted. Keep old versioned assets accessible while older tabs may still reference them.

Remaining non-blocking limits: development-fixture accuracy only; unseen screenshots, real low-memory/mobile hardware and manual assistive-technology coverage are unverified. Combined flame totals show unavailable when no matching canonical options exist (for example, the old item in a replacement). New batch pastes wait until current reading or edits finish. Live hosting checks remain the controlled-deployment smoke gate.

## Firefox original-image regression (2026-12-17)

The deployed Firefox report involved the original Destiny Axe and Cursed Red
Spellbook PNGs in single and batch imports. The Axe's STR+INT +42 flame was
missing. The earlier Firefox audit covered calculator/manual workflows, not
real-image OCR; Chrome-only screenshot results did not establish Firefox parity.

Local Firefox reproduced the failures. Browser color conversion and native
Canvas enlargement produced different OCR input pixels for identical PNGs.
Decoding now disables color conversion, and smoothed enlargement uses a shared
Catmull-Rom bicubic sampler with four cached scanlines. Existing canvas size
limits still apply; downscaling retains native Canvas interpolation. This is an
image-processing/parser correction, not a model or training-data change.

Low-confidence compound tier icons such as `£2` now count as unreadable tier
evidence. Their stat values must still match exactly one canonical API tier;
explicit tier markers and conflicting values retain the existing validation.
The exceptional-stat footer also terminates potential parsing when OCR misses
its final parenthesis, preventing unrelated stats from becoming potential lines.

Validation: all 21 original screenshots match supported fields in both Chrome
and Firefox: 21 IDs, 19 star counts, 56 flame pairs, and 60 ordered potential
lines, with zero incorrect accepted values. The reported Axe and Spellbook also
pass Firefox batch recognition and worker/image cleanup. Frontend unit tests:
239 passed; lint and production build passed. The full Chrome batch regression
also passed all 21 imports, review/application, repeated sessions and cancellation.
These are local regression results,
not a claim of unseen-image accuracy or a deployed fix.

Start the local API on port 8000, then run from `frontend`:

```powershell
npm run test:ocr-firefox
$env:OCR_BATCH='1'
npm run test:ocr-firefox
Remove-Item Env:OCR_BATCH
node scripts/ocr-benchmark.mjs firefox-fix
node scripts/ocr-batch.test.mjs firefox-fix-batch
```

The Firefox batch regression defaults to the two reported items. The single-image
run covers all 21 fixtures. `GECKODRIVER_PATH` and `FIREFOX_BINARY` can override
local executable discovery. Reports contain canonical fields only and remain
ignored; no screenshot text or diagnostic pixel probes are retained. Redeploy
the frontend with the intended API configuration to deliver this fix; no backend
or saved-equipment migration is needed.

## Deployed desktop-browser OCR verification (2026-12-18)

Verified the live application at `https://maplestory-calculator.onrender.com`
against its deployed API, using isolated browser profiles and only repository
fixtures. No existing browser profile or user equipment was modified. The loaded
importer was `/assets/ScreenshotImport-BFGvuda2.js`.

| Browser on Windows | Version | Reported single images | Full batch |
| --- | --- | --- | --- |
| Firefox | 162.0.1 | Axe and Spellbook exact | 21/21 exact after Save |
| Chrome | 159.0.8154.110 | Axe and Spellbook exact | 21/21 exact after Save |
| Edge | 159.0.4402.55 | Axe and Spellbook exact | 21/21 exact after Save |

Edge also passed a repeat run in InPrivate mode with implicit sign-in disabled.

Each test imports a blank fixture profile, recognizes the two reported images
individually, applies and saves each result, then imports the complete batch.
Ambiguous ring/pendant destinations are explicitly selected. Every saved item
matches the reference profile, including ordered potentials and canonical flame
tiers. No unreadable supported fields, captured runtime errors, or failed
page-level OCR/API fetches were observed. This is live OCR workflow coverage;
it is not a comprehensive calculator, accessibility, or browser-version audit.
Safari/WebKit, iOS/iPadOS, Android, other browsers, and older releases remain
unverified. Desktop viewport emulation is not evidence of mobile compatibility.

Reproduce from `frontend` with installed browsers and geckodriver (no local API
or development server is used):

```powershell
$env:OCR_BROWSER='firefox' # or chrome / edge
npm run test:ocr-deployed
Remove-Item Env:OCR_BROWSER
```

`SMOKE_SITE_URL` overrides the frontend URL. Executable overrides are
`FIREFOX_BINARY`, `GECKODRIVER_PATH`, `CHROME_BINARY`, and `EDGE_BINARY`.
Temporary browser profiles and fixture files are removed after each run.
