# Frontend

React 19, Vite 8, and Tailwind CSS 4. See the [project overview](../README.md)
for the application and repository layout. Run the commands below from
`frontend/` unless stated otherwise.

## Setup

Requires Node.js 20.19+ on the 20.x line or 22.12+ on newer supported lines.

```text
npm ci
npm run dev
```

Open the URL printed by Vite. The development `/api` proxy forwards requests to
`http://127.0.0.1:8000`. Start the local backend using the
[backend setup](../backend/README.md#setup). Production builds default to the
deployed API; see [deployment](#deployment) for overrides.

## Deployment

| Setting | Value |
| --- | --- |
| Repository-root build command | `npm --prefix frontend ci && npm --prefix frontend run build` |
| Publish directory | `frontend/dist` |
| Build-time API address | `VITE_API_BASE_URL` |

Production and preview default to `https://maplestory-calcs-1.onrender.com`.
Set `VITE_API_BASE_URL` before building to use another backend. An explicitly
empty value uses same-origin `/api` requests and requires an API proxy on that
host; Vite preview does not provide one. This variable is embedded in public
JavaScript, so never place secrets in it. Configure the backend's
`CORS_ALLOWED_ORIGINS` for the deployed frontend origin.

Use the route rewrites in [routing and requests](#routing-and-requests) to serve
each prerendered document before the SPA fallback.

### OCR assets and Render headers

OCR runs locally and loads only when screenshot import is used. Deploy the whole
`dist/ocr/tesseract-7.0.0-core-7.0.0-eng-1.0.0/` directory, including licenses.
Keep `tesseract.js` and `tesseract.js-core` at **7.0.0**, and
`@tesseract.js-data/eng` at **1.0.0**. Use `npm ci` with the committed lockfile;
the build needs dev dependencies (Vite), not a production-only install.

In Render's [static-site header settings](https://render.com/docs/static-site-headers):

- Set `Cache-Control: public, max-age=31536000, immutable` for
  `/ocr/tesseract-7.0.0-core-7.0.0-eng-1.0.0/*`. Do not apply this to HTML.
- Preserve JavaScript MIME types for worker and `.wasm.js` files,
  `application/wasm` for `.wasm`, and `application/gzip` or
  `application/octet-stream` for `.traineddata.gz`. Do not manually add
  `Content-Encoding: gzip` merely because the filename ends in `.gz`.
- Merge OCR requirements into any existing CSP: `worker-src 'self'`,
  `script-src 'self' 'wasm-unsafe-eval'`, and `connect-src 'self'` plus the
  configured API origin (default `https://maplestory-calcs-1.onrender.com`).
  Apply the policy to worker responses as well as HTML. OCR needs neither
  a CDN nor general JavaScript `'unsafe-eval'`. Preserve other application
  allowances, including inline styles used by the UI and equipment images
  from `https://maplestory.io`; these are not OCR uploads.

Render serves [existing static files before rewrite rules](https://render.com/docs/redirects-rewrites).
An expected worker, core or language URL must return its actual asset, never
the SPA HTML. Keep the existing prerender route rewrites above the catch-all.
Local browser tests verify MIME, cache headers, nested base URLs and real OCR
with CSP applied to page and worker responses; they do not configure Render.

After an authorized deployment, check:

1. Expected OCR URLs return 200 with the right MIME/body and versioned cache
   headers; notices are accessible and no asset response is SPA HTML.
2. A fresh page has no OCR asset traffic before opening/using import. First
   recognition works without CSP violations; a later session reuses language
   caching and stays on the configured origins.
3. Single and multiple imports require review, ambiguous slot selection and
   applicable consent; Apply changes only the draft, Save persists, and
   Discard/cancel/navigation preserve saved equipment.
4. Test one supported tooltip and an unsupported/malformed input on desktop
   and mobile. Check both themes, focus/progress/errors and cleanup. Network
   requests contain only canonical option parameters, never image/OCR data.

No OCR deployment was authorized or inspected during the release audit.
Do not use `test:deployed` against production until its live form submissions
are explicitly authorized.

### OCR maintenance and local verification

The engine owns a native worker immediately so cancellation works during
initialization. It uses Tesseract's **internal** `load`, `loadLanguage`,
`initialize`, `recognize` and `FS` message protocol, not a stable public API.
For any OCR package upgrade, review that protocol and transferable buffers,
bump the versioned asset/language-cache namespace, update distribution notices,
and rerun protocol, cancellation and real-image tests before release.
The English npm package declares MIT metadata, while its distributed traineddata
repository uses Apache-2.0; the emitted `THIRD_PARTY.txt` records this distinction
and includes core/worker dependency notices. Do not remove those assets.

The local API must be running for real equipment validation. From the repo root:
`python -m uvicorn backend.api.main:app --host 127.0.0.1 --port 8000`.
From `frontend`:

```powershell
npm test
npm run lint
npm run test:prerender
npm run test:ocr-browser
npm run test:ocr-review
npm run test:ocr-batch-ui
node scripts/ocr-benchmark.mjs release-audit
$env:OCR_LIFECYCLE_ROUNDS = '3'
node scripts/ocr-batch.test.mjs batch-release-audit
```

The optional lifecycle count is bounded to 0–5 additional full batches.
Audit labels preserve the reviewed accuracy/performance baselines. Chrome
tests use isolated profiles and accept `CHROME_BINARY`; no real browser data
or deployed service is needed. Detailed limits, fixture coverage, performance
observations and remaining limitations are in
[OCR_IMPLEMENTATION.md](../docs/OCR_IMPLEMENTATION.md).

## Styling

Use Tailwind utility classes for component styling, including responsive, focus,
hover, and ARIA states. `src/index.css` is the sole stylesheet: it contains the
Tailwind imports, theme tokens, and document defaults expressed with `@apply`.
Keep dynamic choices as complete class names so Tailwind can discover them.
Semantic class names retained on components are DOM/test hooks, not CSS rules.
The prerendered navigation and shared public content use the same utilities.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start Vite with the `/api` development proxy. |
| `npm run build` | Build production assets and prerender public pages in `dist/`. |
| `npm run test:prerender` | Build and validate static page content, metadata, links, and sitemap. |
| `npm run preview` | Serve the production build locally; no development API proxy. |
| `npm run lint` | Run Oxlint. |
| `npm test` | Run Node data-helper and API-client tests. |
| `npm run test:browser` | Run UI regressions in an isolated headless Firefox profile. |
| `npm run test:deployed` | Submit real forms sequentially against the deployed services. |
| `npm run benchmark:render` | Build and measure production frontend loading. |

Browser scripts require Firefox and geckodriver on `PATH`, or `GECKODRIVER_PATH`
pointing to its executable. The regression and benchmark scripts also accept
`FIREFOX_BINARY`. Live smoke tests accept `SMOKE_SITE_URL` and `SMOKE_API_URL`;
by default they contact the production Render services. They are not part of
`npm test`. See [test coverage](../FRONTEND_TESTS.txt).

The rendering benchmark accepts `BENCHMARK_OUTPUT` for its output JSON path.
For benchmarks that should use same-origin API URLs, build with
`VITE_API_BASE_URL` set to an empty string.

## Tests and verification

The 2026-12-07 OCR release audit passed **210 Node tests**, lint, production
build, six-page prerender validation, Firefox navigation/persistence regression,
the 12-test Chrome UI regression, and five OCR browser tests (protocol/lifecycle,
single review and batch review in both themes). The real 21-image single/batch
import regressions retain 156/156 supported comparisons. Three additional full
batch cycles passed cleanup and recognition checks. These are development
fixtures; unseen-image accuracy and deployed hosting remain unverified.
See [OCR implementation and audit results](../docs/OCR_IMPLEMENTATION.md).

`scripts/.tmp-landing-review.mjs` is a tracked, standalone landing-page screenshot
and mobile-layout check. It is not invoked by the package scripts or included in
the Node helper tests. See [the test inventory](../FRONTEND_TESTS.txt) for its scope.

## Routing and requests

Production builds generate one HTML document per public route, including the bug
report page. Titles, descriptions, canonical URLs, headings, examples, and source
links come from `src/data/pageContent.js`. The static and interactive pages share
`PublicPageContent.js`, so their guides remain consistent. Calculator controls
and saved user equipment still load in the browser; this is prerendered public
content, not server rendering of personalized calculations. No extra service or
build-time API calls are required.

`scripts/prerender.mjs` generates the production sitemap from the route list.
`public/sitemap.xml` provides the same URLs in development. Deploy using
`npm run build` and publish `dist/`. Builds include both directory index files
and `.html` aliases for static hosts. Render serves existing static resources
before fallback rewrite rules. To ensure clean URLs serve their own HTML, place
these **Rewrite** rules above the existing `/*` → `/index.html` fallback:

| Source | Destination |
| --- | --- |
| `/calculators/:tool` | `/calculators/:tool/index.html` |
| `/equipment` | `/equipment/index.html` |
| `/bug-report` | `/bug-report/index.html` |

After deployment, inspect the raw HTML at each calculator URL to confirm its
unique heading and canonical URL, then resubmit `sitemap.xml` in Search Console.
See [Render routing](https://render.com/docs/redirects-rewrites) and
[Google JavaScript SEO guidance](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics).

Metadata also updates on in-app navigation and browser history changes. Unknown
client routes receive `noindex`. Calculator loading messages explain that the
free backend may need to wake after inactivity; they do not promise a fixed wait.

[Routes](src/data/routes.js) map `/` to the landing page, `/calculators/potential`,
`/calculators/flames`, and `/calculators/starforce` to calculators, and `/equipment`
to the equipment planner. Navigation uses browser history. Pages load on demand
and remain mounted after their first visit to preserve form state.

[api.js](src/api.js) selects the API base URL and handles cancellation, errors,
and the 90-second request timeout. [main.jsx](src/main.jsx) sends one background
health request on page load to start waking the backend. Calculations are not
automatically retried after failure.

The development proxy in [vite.config.js](vite.config.js) targets the local
backend at `http://127.0.0.1:8000`. Production and preview default to
`https://maplestory-calcs-1.onrender.com`. An explicit `VITE_API_BASE_URL`
overrides API routing; see [deployment](#deployment).

## Potential line odds

The Potential form displays each obtainable value's marginal chance for lines 1–3,
using the restriction-aware `probabilities` field returned by `/api/item-options`.
These odds describe one cube roll and do not change calculator results or request
payloads. Older responses without the field show “Odds unavailable.” See the
[backend endpoint documentation](../backend/README.md#api).

## Code map

- [App.jsx](src/App.jsx), [preloadPage.js](src/preloadPage.js), and
  [DeferredPage.jsx](src/components/DeferredPage.jsx): page layout and loading.
- [useEquipmentPlanner.js](src/hooks/useEquipmentPlanner.js): shared equipment,
  class selections, settings, and browser persistence.
- [useCalculationRequest.js](src/hooks/useCalculationRequest.js): cancellable
  requests whose results are associated with the submitted inputs.
- `src/components/`: calculator forms, results, equipment editors, and upgrade views.
- `src/data/`: bundled equipment, request builders, and import/export helpers.
- `tests/`: helper and API-client unit tests.
- `scripts/`: prerendering, browser regressions, live smoke checks, and benchmarks.
- `src/index.css` and Tailwind classes in components: presentation.

Equipment setup previews selections, removals, class changes, and imports until
**Save equips** is clicked; **Discard changes** restores the saved set. Stats and
upgrade settings still save automatically. Equipment and settings use local storage.
JSON import/export is handled by
[data helpers](src/data/equipmentSave.js); storage and legacy-cookie migration
are handled by [equipmentStorage.js](src/data/equipmentStorage.js).

## Public files and data

Files in `public/` are copied to the site root. The build then regenerates
`sitemap.xml` from the route list; keep the development copy in sync as well. The favicon, heading logo, `robots.txt`, and Google
verification file also live here.

Equipment data is bundled, so ordinary development needs no refresh. See the
[backend data tools](../backend/README.md#data-and-examples) for refresh commands,
and [sample builds](../examples/equipment/README.md) for importable equipment.

## Laddering equipment upgrades

In **Equipment → Stats & upgrades**, enable laddering on each item and choose its
starting star. The calculator determines minimum flame/potential scores for each
target star by comparing total weighted scores. Use **Second copy** to
record that item's spare stars, flame lines, and potential lines. Both copies are
saved locally and included in equipment JSON exports. An unrecorded second copy
defaults to 0 stars with zero flame/potential scores; an
explicitly recorded copy uses its actual stats, including zero values.

Enabling laddering on an item automatically enforces it in **Overall**; there is
no separate global switch to enable. Calculate and open **Overall**.
At the selected star, the projection enhances the spare while preserving the
equipped copy. It includes catch-up Star Force costs and any rolls needed to reach
the minimum scores, then swaps only when the combined weighted Star Force,
flame, and potential score improves. The former equipped copy becomes the next
spare. Better rolls can justify a swap at equal or lower stars.

These are projected upgrades, not edits to saved equipment. Recalculate after
actual rolls. Copies are assumed owned and potential is assumed Legendary;
acquisition and tier-up costs are excluded. Required preparation is priced using
enabled roll categories. The planner chooses the cheapest attainable pair of
stopping scores that guarantees a total-score improvement for each target star;
it then compares the resulting upgrades by expected gain per meso. Recorded copies
and automatic targets are rescored when weights change. Older saved manual minimums
are ignored. Astra secondaries and cooldown-minimum hats are not supported in laddering.
Individual category tabs continue to show standard upgrade rankings.

## Source of Suffering transfers

SoS laddering offers a Gollux transfer mode with two alternatives in each step:
transfer onto the equipped SoS (retain its flame; rebuild potential) or onto a
spare (include needed flame and potential preparation). Each shows its own target,
roll costs, total cost, and separate SoS/Gollux booms. Targets are optimized
independently; only the option labeled **Used for ranking** contributes to totals.

Transfer mode prioritizes fewer SoS booms, then meso efficiency. Transfers land
at least at 22 stars and the equipped star level; subsequent SoS taps stay within
its cap. Boom recovery restores the trace and transfers a rebuilt donor. Enter
the expected Legendary tier-up cost explicitly. Initial donor/spare copies are
assumed owned; missing spare stats count as zero. Recalculate after one SoS
sequence with actual results and remaining inventory.

The equipped option includes optional +2-donor tapping advice; that advice is
not part of the cost model. Legacy `restore_trace` values are accepted but ignored.
See the [transfer guide](../examples/laddering/GOLLUX_TRANSFER.md) and
[importable example](../examples/laddering/gollux-transfer.json).

### OCR final comparison

Batch uploads are read automatically from start to finish. Fix only flagged items, then choose **Review Changes**; clean items need no individual confirmation. Single-image imports use the same final comparison. Compare the current setup draft with the proposed result, select equipment, and explicitly approve replacements or conflicting slot removals. **Apply Selected Changes** updates the draft; only **Save equips** persists it. Back retains recognition results, Cancel leaves the draft untouched, and a changed draft requires Refresh before application. See [implementation and validation results](../docs/OCR_IMPLEMENTATION.md#final-review-changes-step-2026-12-10).

Batch import also accepts pasted images: focus the paste area and press Ctrl+V
(Command+V on Mac), waiting for current reading/edits to finish before adding
another image. Review details start collapsed and include combined flame stats
from retained canonical options, without additional API requests. Enhancements
the matched equipment cannot have are marked **Not applicable** and do not
trigger attention or incomplete-import consent. Supported unreadable/partial
stats still require review; changing identity cannot retain an inapplicable
flame-consent requirement.

### Final pre-deployment verification (2026-12-15)

**READY for controlled frontend deployment**, covering the OCR branch and the
reviewed working-tree fixes. No backend/schema migration is required. Final
checks passed 234 frontend tests, 185 backend tests, lint, production build,
six-page prerender checks, real OCR protocol/lifecycle tests, single/batch UI
tests, and existing Firefox/Chrome calculator/manual regressions. Production
single/batch fixtures retain 21/21 IDs, 19/19 supported stars, 56/56 flame pairs,
60/60 ordered potential lines and zero incorrect accepted values. The actual
`dist` application also passed all six routes/refreshes and the real 21-image
batch through Save and JSON export against a local backend with explicit CORS.

`node --test scripts/ocr-production.test.mjs` tests the real production app;
`OCR_PRODUCTION=1` switches the existing screenshot harnesses to production
build/preview. See [reproduction commands, complete audit and limitations](../docs/OCR_IMPLEMENTATION.md#final-branch-and-production-audit-2026-12-15-including-post-122-fixes).
Do not deploy a build containing the localhost audit API override: rebuild with
the intended production `VITE_API_BASE_URL`. Live Render headers/CORS/CSP, real
low-memory devices and unseen-image accuracy remain unverified; use the
[post-deployment checklist](#ocr-assets-and-render-headers).

Rollback by redeploying the preceding known-good frontend artifact/commit with
its matching API configuration. Preserve localStorage and any desired exported
draft; the storage key and JSON format are unchanged. Keep old versioned assets
available for existing tabs and recheck routes, manual import and Save.

### Firefox OCR correction (2026-12-17)

Original PNGs exposed browser differences in color decoding and image enlargement.
OCR now uses consistent decoding and a shared bicubic enlargement path, handles
unreadable compound flame-tier icons, and recognizes an exceptional-stat footer
with a missing closing parenthesis. All 21 original screenshots match supported
stats in Chrome and Firefox, including Destiny Axe's STR+INT +42 flame and Cursed
Red Spellbook. The earlier Firefox audit covered manual workflows only.

With the local API on port 8000, `npm run test:ocr-firefox` runs all original
screenshots; setting `OCR_BATCH=1` checks the reported Axe/Spellbook batch.
Geckodriver and Firefox must be installed. See the
[fix and reproduction notes](../docs/OCR_IMPLEMENTATION.md#firefox-original-image-regression-2026-12-17).
This frontend fix requires redeployment; model retraining and backend changes
are unnecessary for the reproduced failures.

The deployed fix was verified on 2026-12-18 in Windows Firefox 162.0.1, Chrome
159.0.8154.110, and Edge 159.0.4402.55: the reported single images and all 21
batch items matched expected saved stats. Safari and mobile browsers remain
unverified. Run `npm run test:ocr-deployed` with `OCR_BROWSER` set to `firefox`,
`chrome`, or `edge` for isolated live OCR checks. See the
[deployed-browser audit](../docs/OCR_IMPLEMENTATION.md#deployed-desktop-browser-ocr-verification-2026-12-18).

### Destiny second Transcendence

Select Destiny's state in the Starforce Calculator or Equipment Setup. First
Transcendence is fixed at 22 stars; second starts at 22 and supports recorded
12–25 stars, with a 25-star upgrade limit. New second-state items default to a
configurable 10B replacement cost; existing explicit overrides are retained.
Stats & upgrades also provides scrolling ATT/MATT (zero for Heroic). See
[mechanics, source assumptions, compatibility and tests](../docs/DESTINY_STARFORCE.md).
