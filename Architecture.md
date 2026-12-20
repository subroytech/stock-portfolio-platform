## Rebuild Plan — From Single-User Client-Side App to a Scalable Multi-User Platform

**Last updated:** 2026-11-04

**Why this section exists:** the user identified the single biggest shortcoming of the current app: it's a 100% client-side, single-user project (no backend, no database, no auth — `localStorage` is the only persistence layer) and therefore cannot scale beyond "one person, one browser." This doc started as a forward-looking rebuild plan and has since become a **living status document** — Section 1 tracks what's actually built, Section 2 is the immediate next action, Section 3 is the full ordered backlog. Update it as work lands rather than letting it drift back into a stale one-time plan. For a compact, fast-scan version of Section 1, see `CLAUDE.md`'s "Current Build State" — this doc carries the detail and rationale; that one carries the quick summary.

This is this repo's own copy — the source repo (`../CreateStockPortfolioViewWOSkill`) has a separate `Architecture.md` describing the plan from that app's perspective. Only this copy is kept in sync with actual backend work.

## Platform Objective

**This platform exists to be a self-directed stock investing platform for retail investors** —
a single place where an individual researches, screens, and manages their own equity portfolio,
without needing a licensed advisor or a brokerage's own walled-garden tools. Everything else in
this document (the rebuild plan, the architecture decisions, the backlog) is in service of that
objective, not an end in itself — multi-user/backend/auth/rate-limiting exist so a real
population of retail investors can use this safely and reliably, not as goals on their own.

**What "self-directed" means here, concretely:**
- The user makes their own buy/hold/sell decisions. This platform surfaces data, screens, and
  analysis — it never executes a trade and never gives personalized financial advice (the "not a
  licensed advisor" framing already used on Contrarian Comeback/Long-Term Analysis is the
  platform-wide posture, not a one-page disclaimer).
- The user's own portfolio (holdings, cost basis, cash) is the anchor for every feature that
  personalizes — there's no generic/model portfolio standing in for it.
- Research/screening tools favor decision-support over automation: filters, scores, and
  watchlists the retail investor configures and interprets themselves, not an autopilot that
  acts on their behalf.

*Added 2026-09-19, at the user's explicit direction — this had never been written down as an
explicit product objective before now. Everything above this note previously stated only the
**technical** rebuild motivation (single-user/client-side → scalable multi-user platform), never
the **product mission** that technical work is actually in service of.*

### Current Shortcomings → Remediation in New Build

| # | Shortcoming (today) | Why it matters | Remediation in the rebuild | Addressed in |
|---|---|---|---|---|
| 1 | No backend — pure static HTML/JS | Zero compute layer to enforce business logic, quotas, or security server-side | Node.js/Express backend API owning all business logic, validation, and third-party calls | Phase 1 |
| 2 | No database — `localStorage` only | Data is trapped on one browser/device; cleared cache = data loss; no backup, no history | CockroachDB Cloud with `users`/`tx_portfolios`/`tx_holdings`/`tx_cash_positions`/`tx_uploads` tables as the single source of truth | Phase 1 |
| 3 | No user accounts / auth | The app has no concept of "a user" — can't support more than one person without data collision | Real authentication (JWT or managed provider); every row in the DB scoped by `user_id` | Phase 2 |
| 4 | FMP/Finnhub API keys stored in browser `localStorage` | Visible in DevTools to anyone with access to the machine; every user must obtain and pay for their own key; no key rotation or centralized quota control | Keys live in backend environment variables only; frontend never sees them; backend is the single billable, rate-limited caller | Phase 1 |
| 5 | Every browser tab calls third-party APIs directly | No shared caching — 10 users looking at AAPL trigger 10 redundant paid API calls instead of 1 | Shared quote cache (Redis or a TTL table) behind the `GET /quotes` backend proxy | Phase 4 |
| 6 | No multi-device sync | Upload a portfolio on a laptop, it's invisible on a phone | Portfolio data lives in the DB, not `localStorage` — any device, same login, same data | Phase 2–3 |
| 7 | No server-side validation | CSV/Excel/TXT parsing happens entirely in-browser; a malformed or hostile file is only ever checked client-side | Re-run/validate parsing server-side on upload before persisting, in addition to existing client-side checks | Phase 1/backlog |
| 8 | No observability | No logs, error tracking, or usage metrics beyond what's visible in one person's browser console | Structured backend logging + error tracking (e.g. Sentry) + DB-backed usage/scan history | Phase 5 |
| 9 | No CI/CD, no automated tests | Every change is manually verified rather than a repeatable pipeline | GitHub Actions pipeline: lint + unit tests + integration tests on every PR | Phase 0 & 5 |
| 10 | No environment separation | There's no staging vs. production — `index.html` *is* the production app | Separate staging/production deploys and databases, promoted via the CI/CD pipeline | Phase 5 |
| 11 | UI not designed for multiple form factors | App is unusable/cramped on tablet or mobile; a growing multi-user base will include non-desktop users | Rebuild frontend layout with responsive breakpoints (mobile-first per component) | Phase 3 |

### Target Architecture

```
┌──────────────┐      ┌───────────────────┐      ┌──────────────────┐
│  Frontend    │◄────►│  Backend API       │◄────►│  CockroachDB Cloud│
│  (SPA/CDN)   │ HTTPS│  (Node.js/Express) │      │  (m_/tx_/sys_)    │
└──────────────┘      │  - Auth (JWT)      │      └──────────────────┘
                       │  - Portfolio CRUD  │
                       │  - Quote proxy     │      ┌──────────────────┐
                       │  - Rate limiting   │◄────►│  Redis / cache    │
                       └─────────┬──────────┘      │  (shared quotes)  │
                                 │
                                 ├──────────────────────────┐
                                 ▼                          ▼
                       ┌───────────────────┐      ┌──────────────────────┐
                       │ FMP / Finnhub APIs │      │ Python analysis      │
                       └───────────────────┘      │ microservices (later)│
                        (keys live ONLY here,      │ Momentum/Contrarian/ │
                         never sent to browser)     │ Long-Term Analysis   │
                                                    └──────────────────────┘
```

Key shifts from today:
- **Backend owns all third-party API calls.** FMP/Finnhub keys live in backend environment variables; the frontend never sees them. The backend is the single rate-limited, billable caller — and can share one cached quote across every logged-in user.
- **Database owns all portfolio data.** `users`, `tx_portfolios`, `tx_holdings`, `tx_uploads`, `tx_cash_positions` tables replace `localStorage['pf-data']`/`['pf-cash']`. Data survives across devices and browser sessions.
- **Auth scopes everything.** Every API call is tied to a `user_id`; no more shared-browser data collisions.
- **Frontend becomes a thin client.** It calls the backend's REST API instead of FMP/Finnhub directly and instead of reading/writing `localStorage` for anything beyond a short-lived offline cache.
- **Node stays the single API gateway even after Python enters the picture.** The frontend and any other future consumer only ever talk to Node/Express; Momentum/Contrarian/Long-Term analysis eventually move behind it into Python microservices (see Section 3), but that's an internal implementation detail the gateway hides — the external contract doesn't change.

---

## Section 1 — Accomplished Till 12-20 16:14

### Phase 0 — Foundations ✅ Done
- `backend/`/`frontend/` split; `frontend/index.html` is still a placeholder.
- `.github/workflows/ci.yml` — lint + test on push/PR, Node 20.

### Phase 1 — Backend API & Data Model ✅ Done

**Database platform & schema:**
- CockroachDB Cloud provisioned (superseded an earlier Aiven PostgreSQL decision — no Aiven references remain anywhere in this repo).
- 10 migrations applied live against the `stockPortfolioAnalysis` database: `001`–`005` created the core tables (`users`, `portfolios`, `holdings`, `cash_positions`, `uploads`), `006`–`008` created the reference tables (`tickers`, `index_master`, `index_constituent`), `009` renamed the 3 reference tables with an `m_` prefix, `010` renamed the 4 portfolio-scoped tables with a `tx_` prefix.
- Table naming convention settled: `m_` (master/reference data), `tx_` (transactional, portfolio-scoped), `sys_` (internal bookkeeping — `sys_schema_migrations`, renamed from `schema_migrations` via a one-off manual step since it's the table the migration runner itself depends on), `users` unprefixed (deliberately excluded from `tx_` — it's the account root, not portfolio-scoped data).
- `backend/src/db/pool.js` — CockroachDB connection pool (SSL handled automatically via `sslmode=verify-full` in the connection string; no separate CA cert needed).
- `backend/src/db/migrate.js` — idempotent migration runner (`npm run migrate`), tracks applied files in `sys_schema_migrations`.
- `backend/src/db/seedTickerData.js` — idempotent seed script (`npm run seed:tickers`) porting the existing hardcoded reference data into `m_tickers` (218 rows), `m_index_master` (14 rows), `m_index_constituent` (538 rows).
- `backend/src/db/SCHEMA.md` — full live schema documentation, including the naming convention and CockroachDB-specific quirks (non-sequential IDs from `unique_rowid()`, constraint names not following table renames).

**Services & endpoints:**
- Services ported from the source app: `parser.service.js`, `momentum.service.js`, `contrarianFinder.service.js`, `livePrices.service.js`, `marketData.service.js` — each with a matching Jest test file. Synced 2026-07-08 against source-app drift (Kelly-sizing score-gating fix, unified `fmpGet` timeout/error handling, static-only universe assembly, configurable `scanDays`, the "Strength List" screen).
- `contrarianFinder.service.js`'s `assembleUniverse()` converted from a sync function reading a hardcoded JS module to an **async function querying `m_index_constituent` live** — a platform-only enhancement with no equivalent in the source app.
- REST endpoints built: `GET /quotes`, `POST /contrarian-finder/scan`.
- Rate limiting middleware (`src/middleware/rateLimit.js`) wraps both endpoints.
- FMP/Finnhub keys live only in `backend/.env` / `src/config/env.js` — never sent to the frontend.
- Test suite: 58 Jest tests passing, lint clean. Verified against the live DB directly (not just mocks) at each major step.

**Backend migrated to TypeScript — 2026-07-11.** All 21 `src/` files and 6 test files
converted (`strict: true`); the `.js` filenames in the bullets above are historical — every
file listed is now `.ts`. New tooling: `tsconfig.json`/`tsconfig.jest.json`, `ts-jest`,
`ts-node`/`ts-node-dev` (replacing `nodemon`), `typescript-eslint`. `npm run build` compiles
to `dist/`; `npm start` runs the compiled output; `dev`/`migrate`/`seed:tickers` run straight
off `.ts` via `ts-node`. Verified: `tsc --noEmit` clean, all 58 tests still passing with zero
behavior change, lint clean, `npm run migrate` and a live `assembleUniverse()` smoke test
both re-confirmed against the real DB post-migration (348-symbol universe, unchanged).
Two incidental fixes made while converting (not scope creep — both were direct consequences
of adding types): `tests/app.test.ts` now mocks `../src/db/pool` (the original never did,
which would have crashed the suite in CI — see next bullet — since `pool.ts` throws without
`DATABASE_URL`); `quotes.controller.ts` now returns a clean 400 instead of crashing on an
array-valued `?symbols=` query param.

**CI pipeline fixed — 2026-07-11.** `.github/workflows/ci.yml` triggered on `branches: [main]`
since Phase 0, but this repo's actual default branch is `master` — the workflow had never
once fired on any push or PR. Fixed to `branches: [master]`, and a `npm run typecheck` step
(`tsc --noEmit`) was added alongside the existing lint/test steps. **Confirmed live** on the
very next push — GitHub Actions run #1, `success`, ~30s (typecheck + lint + test all passed
in a clean environment with no local `.env`, which is exactly what the `app.test.ts` pool-
mock fix above was protecting against).

**Auth: signup/login/logout built — 2026-07-12.** Roll-your-own bcrypt + JWT in an httpOnly
cookie (both confirmed with the user; see the auth-decision plan). No new migration needed —
`users.password_hash` already existed from Phase 1 schema design. New: `auth.service.ts`
(`hashPassword`/`verifyPassword`/`signToken`/`verifyToken`/`createUser`/`findUserByEmail`/
`login`, plus `EmailAlreadyExistsError`/`InvalidCredentialsError`), `requireAuth.ts`
middleware (populates `req.user`, now properly typed via a new `src/types/express.d.ts`
global augmentation — replacing the inline cast `rateLimit.ts` used to need), `auth
.controller.ts` + `auth.routes.ts` (`POST /auth/signup|login|logout`), wired into `app.ts`
with `cookie-parser` and `cors({ credentials: true, origin: env.frontendOrigin })` (new env
vars: `JWT_EXPIRES_IN`, `FRONTEND_ORIGIN`, `NODE_ENV`; `JWT_EXPIRES_IN_MS` is derived from
`JWT_EXPIRES_IN` via the `ms` package rather than configured separately, so the JWT
lifetime and the cookie's `maxAge` can't drift apart). Login returns the identical error
message for "unknown email" and "wrong password" (no user-enumeration leak) — deliberately
centralized in `auth.service.ts`'s `login()`, not left to the controller. 21 new tests (79
total). Verified live against the real CockroachDB instance via the actual dev server
(`npm run dev` + `curl`): signup → duplicate-email 409 → wrong-password 401 → login sets a
real HttpOnly JWT cookie → logout clears it with an expired date — then the smoke-test
accounts were deleted from the real `users` table. `requireAuth.ts` itself was also
exercised directly (valid/missing/garbage token) since no protected route exists yet to
test it through HTTP — that's the next item.

**Portfolio CRUD + CSV import + live-price refresh + buy/sell history — 2026-07-12.**
`GET/POST/PUT/DELETE /portfolios`, `POST /portfolios/:id/import`,
`POST /portfolios/:id/refresh-prices` — all behind `requireAuth`, all scoped by `user_id`
(a `null`/not-owned lookup 404s either way, same user-enumeration-safety principle as
login). 2 new migrations: `011` adds `tx_holdings.price_updated_at` (per-holding, not
per-portfolio — see below), `012` creates `tx_portfolio_action_hist`. New
`portfolio.service.ts`/`portfolio.controller.ts`/`portfolio.routes.ts`.
- **Import reuses `parser.service.ts` as-is** (JSON body `{ filename, content }`, not
  multipart — no `multer` dependency needed before a frontend exists to actually send a
  real file upload). Re-import **replaces all holdings** inside a DB transaction
  (`pool.connect()`/`BEGIN`/`COMMIT`/`ROLLBACK` — new pattern for this codebase, everywhere
  else used single independent `pool.query` calls) — this is the backend endpoint's
  unconditional contract; a future UI is expected to confirm with the user before ever
  calling it (see Section 3 item 2's frontend note).
- **Buy/sell diffing**: every import diffs old vs. new holdings per symbol
  (`delta = newQty − oldQty`; `delta > 0` → `BUY` row in `tx_portfolio_action_hist`,
  `delta < 0` → `SELL`, `delta === 0` → no row) — not just brand-new/fully-closed positions,
  partial quantity changes too. A symbol dropped entirely still gets logged, falling back
  to its last-known price since the new import has no price for it anymore.
- **`price_updated_at` is per-holding, not per-portfolio** (caught during plan review,
  before any code was written): `marketData.getQuotes()` tolerates partial per-symbol
  failures, and `livePrices.service.ts`'s `applyLivePrices()` only updates holdings that
  got a match — a single portfolio-level timestamp would falsely claim every holding was
  fresh even when some weren't.
- 34 new tests (113 total) — heaviest coverage on the diff logic (new/closed/partial-
  increase/partial-decrease/unchanged, each independently verified). Verified live against
  the real DB via the actual dev server, reusing the `demo-user@example.test` account:
  created a portfolio, imported a CSV (AAPL 10 + MSFT 5 → 2 `BUY` rows), imported a second
  CSV (AAPL 15, GOOGL 3, no MSFT) and confirmed the exact 3 resulting action-hist rows
  directly in the DB (`AAPL BUY +5`, `GOOGL BUY +3`, `MSFT SELL -5 @ its last price`),
  confirmed `refresh-prices` correctly 503s without a configured `FMP_API_KEY` (this repo
  has never had a real key set — all FMP-touching tests already mock `fetch` for exactly
  this reason), deleted the portfolio and confirmed cascade cleanup across all 4 child
  tables directly in the DB.

**User-owned API keys: `users_subscriptions` table — 2026-07-12.** User picked **Option
A** for the API-key model (bring-your-own key, not a shared pooled key) — see below.
Unprefixed table (grouped with `users`, not `tx_`, since it's account-level not portfolio-
scoped), one row per `(user, provider)` so adding a future provider beyond FMP/Finnhub is a
zero-schema-change allowlist edit. Migration `013`. New
`src/utils/encryption.ts` — AES-256-GCM via Node's built-in `crypto`, **no new npm
dependency** — encrypts every key before it touches the DB; `api_key_encrypted` stores
`iv:authTag:ciphertext` (hex, colon-delimited). New env var `API_KEY_ENCRYPTION_KEY`
(32-byte, separate from `JWT_SECRET` — a secret shouldn't do double duty), validated
eagerly at module load matching `pool.ts`'s fail-fast pattern for `DATABASE_URL`.
`userSubscription.service.ts`/`.controller.ts`/`.routes.ts` — `GET/PUT/DELETE
/subscriptions`, behind `requireAuth`. **The raw key is never returned in any response** —
`GET`/`PUT` responses only ever include a masked value (`••••••••` + last 4 chars); `list
Subscriptions()` decrypts server-side only long enough to compute that mask. 13 new tests
(126 total). Verified live: added a real key, confirmed the DB column holds genuine
ciphertext (not plaintext, decrypts back correctly), confirmed masked-only responses,
updated the same provider in place (row count stayed at 1 — the `UNIQUE (user_id,
provider)` upsert works), deleted it, confirmed a second delete correctly 404s.
**Scope boundary, explicit:** this only builds key *storage* — `quotes.controller.ts`/
`contrarianFinder.controller.ts`/`portfolio.controller.ts`'s refresh-prices still call FMP
using the global `env.fmpApiKey`, not a per-user key yet. That rewiring is now Section 2's
next step, kept separate since it touches multiple existing services' call signatures.
Also noticed live: `node-pg` returns `DATE` columns as JS `Date` objects with a
local-midnight timezone quirk (`renewal_date` of `2027-01-01` round-tripped as
`2027-01-01T05:00:00.000Z`) — cosmetic only since this field is informational/unenforced,
but worth knowing if a future frontend renders it naively.

### Phase 2 — Auth & Multi-Tenancy ✅ Done
Auth (signup/login/logout), per-request `user_id` scoping (portfolio CRUD), the user
API-key model decision (Option A, bring-your-own, storage built above), and per-user keys
now actually wired into every FMP call site (below) are all resolved.

**Per-user FMP keys wired into the actual call sites — 2026-07-12.** `users_subscriptions`
storage existed but nothing read from it; now `GET /quotes`, `POST /contrarian-finder/scan`,
and `portfolio.service.ts`'s `refreshPrices` all resolve and decrypt the *calling user's own*
FMP key instead of the global `env.fmpApiKey`. Confirmed during planning: **Finnhub still has
zero real implementation anywhere** (only config vars + an allowlist entry) — this pass is
FMP-only in practice, there's no Finnhub-consuming code to wire a key into.
- New `userSubscription.service.ts` export: `getDecryptedKey(userId, provider)` (throws a new
  `MissingUserApiKeyError` if no row exists for that user/provider) and the
  `MissingUserApiKeyError` class itself.
- `marketData.service.ts`'s `getQuotes`/`getHistorical` now take an explicit `apiKey` param
  instead of reading one internally — `requireFmpKey()`/`MissingApiKeyError` deleted (zero
  remaining callers, confirmed via grep). `env.fmpApiKey`/`FMP_API_KEY` itself stays (still
  useful for ops/seed-script purposes), only the dead read-it-internally function is gone.
- **Breaking change, intentional:** `GET /quotes` and `POST /contrarian-finder/scan` are now
  `requireAuth`-gated — previously anonymous/public endpoints. This is the direct consequence
  of bring-your-own-key: an anonymous caller has no key to resolve. No real external consumers
  exist yet (no frontend), so blast radius was just the test suite.
- **No fallback to the global key.** An authenticated user with no FMP key on file gets a
  clear `503 { error: "No fmp API key on file. Add one via PUT /subscriptions/fmp." }` from
  all three surfaces — never a silent fallback to `env.fmpApiKey`.
- 3 test files updated (`portfolio.service.test.ts`, `portfolio.controller.test.ts`,
  `app.test.ts`) — each partial-mocks `userSubscription.service` (`jest.requireActual(...)`
  spread + only `getDecryptedKey` replaced) rather than full-automocking the module, so the
  real `MissingUserApiKeyError` class survives for `instanceof` checks in tests. 130 tests
  passing (up from 126), `tsc --noEmit` clean on both configs, lint clean (0 errors).
- Verified live against the real CockroachDB instance via the actual dev server: signed up a
  throwaway user, confirmed `GET /quotes`/`POST /contrarian-finder/scan` 401 with no cookie,
  503 with a valid cookie but no FMP key, added a real (fake-value) key via
  `PUT /subscriptions/fmp`, then confirmed both endpoints got *past* the 503 — `/quotes`
  reached real FMP and got back "Invalid or expired FMP API key" (expected, no real key
  available in this environment), `/contrarian-finder/scan` completed a full 348-symbol scan
  (per-symbol FMP failures are already tolerated by `contrarianFinder.service.ts`, so an
  invalid key there degrades to zero candidates rather than an error). Throwaway user deleted
  afterward, confirmed `users_subscriptions` cascade-deleted with it.

### Phase 3 — React frontend ✅ Done

**Scaffold (2026-07-13):** Vite + React + TypeScript in `frontend/` (first real code there —
was a single placeholder `index.html`). **Tailwind v4**, not v3 as originally planned — npm
resolved the current major version, which moved config from `tailwind.config.ts` to a
CSS-first `@theme` block; source app's design tokens (`css/styles.css`'s `:root`/
`[data-theme="dark"]` custom properties) ported directly into `src/index.css`'s `@theme`,
so `[data-theme="dark"]` still flips every color via cascading CSS vars, same mechanism as
the source app. React Router (pages, not modals, for every major surface — matches the
source app's separate-page pattern more than a SPA-modal pattern would), TanStack Query
(server state + the attempt-and-catch-401 session check — no dedicated `GET /auth/me`
endpoint needed), Chart.js via `react-chartjs-2` (reuses the source app's chart configs
conceptually). Vitest + React Testing Library, mirroring the backend's Jest discipline.

**2 new backend endpoints**, both following the exact `requireAuth` +
`userSubscription.getDecryptedKey(userId,'fmp')` + 503-on-missing-key pattern already
established:
- **`GET /momentum/:symbol`** — `momentum.service.ts` gained `assembleMomentumAnalysis()`,
  completing the port its own header comment had flagged as pending (volume ratio, entry/
  stop/target/R:R, 5-part 0-10 scoring, signal classification, flags/extras), ported from the
  source app's `analyzeMomentum()`. `calcKellySizing()` stays a call the **frontend** makes
  client-side (capital is a live-editable input, no reason to round-trip on every keystroke).
- **`GET /stock-preview/:symbol`** — thin proxy (`marketData.getQuotes`+`getHistorical`), the
  trivial 8-window period-return math stays client-side. Uncovered a real gap while building
  this: `marketData.service.ts`'s `Quote` type had no `isActivelyTrading` field (needed to
  decide the chart's live-vs-last-close rightmost point) — added to `getQuotes()`'s mapping,
  additive/non-breaking, no consumer needed updating.

**6 pages/widgets shipped:** Login/Signup, Dashboard (portfolio selector/create, CSV/TXT
import with the required replace-confirmation, KPI cards, allocation + gain/loss charts,
`refresh-prices`, responsive Holdings table), Subscriptions (add/update/delete the FMP key;
notes Finnhub is storable but unused by any feature), Contrarian Finder (scan controls +
responsive results table), Momentum (ticker lookup, score breakdown, trade setup, client-side
Kelly sizing), Stock Preview Chart (modal, triggered by clicking a symbol in either table).

**Deferred, per an explicit scope decision during planning** (checked each unbuilt page's
actual complexity before committing to scope, not assumed): Long-Term Analysis (already
backlog, no existing implementation anywhere) and **Contrarian Comeback Analysis** — the
full `contrarian-analysis.html` detail page (distinct from the small Stock Preview Chart
widget) turned out to have ~500+ lines of real logic with zero backend equivalent (weekly
RSI/OBV built from scratch, Fibonacci levels, a 5-factor weighted scoring model,
fundamental-ratio thresholds, staged entry/stop math, a stateful gate-check workflow) —
comparable in size to Long-Term Analysis, not a quick port. Both are now Section 3 backlog
items (below).

**Responsive-design fix (shortcoming #11), the actual point of this phase:** both the
Holdings table and the Contrarian Finder results table render as stacked cards below `md`
instead of the source app's horizontal-scroll-only tables — verified via component tests
asserting both markups exist simultaneously (Tailwind's `md:hidden`/`hidden md:block` just
toggle visibility) and via the user's own manual browser walkthrough.

**3 real bugs found during that manual walkthrough, all fixed same day:**
1. Holdings table didn't switch to card view on first resize (only after navigating away and
   back) — root cause was `AllocationChart`/`PerformanceChart`'s Chart.js canvases having no
   explicit height-constrained parent, so they held onto a desktop-measured width and pushed
   the whole page into horizontal scroll until something forced a remount. Fixed: wrapped
   both charts in a fixed-height (`h-64`) container + `maintainAspectRatio: false` (a pattern
   already correctly used by `StockPreviewChart` but missed on the dashboard). Contrarian
   Finder's results table, which has no charts above it, switched correctly on the very first
   try — the differential symptom that pointed at Chart.js rather than the table CSS itself.
2. Momentum page showed only the total score, not its breakdown — added a "Score Breakdown"
   card (RSI/MACD/Volume/Trend/R:R, each 0-2 with a mini progress bar).
3. Contrarian Finder's scan (batches against ~348 symbols with a ~60s wait between batches,
   so genuinely 1-3 minutes) showed a bare "Scanning…" with zero feedback — added a spinner +
   elapsed-second counter + explanatory text (no real progress bar, since the API is a single
   synchronous response, not a polled job — that would be a separate, larger feature).

**Import preview ("Proceed w/o Replace") — built 2026-07-13, a follow-up feature request**
after Phase 3 landed: the replace-confirmation modal only offered Cancel/Replace. Added a
third option that parses the newly-picked file and shows the result **without writing
anything** — confirmed live via direct DB row-count checks (`tx_holdings`/`tx_uploads`/
`tx_portfolio_action_hist` counts identical before/after). Backend: `POST
/portfolios/:id/import` gained a `dryRun: true` early-return branch that calls the already-
pure `parseFile()` and returns before ever reaching `portfolioService.importHoldings` — no
new route, since parsing has no portfolio context to scope by `:id` in the first place.
Frontend: a new `/portfolios/:id/import-preview` page (not a modal, matching the rest of
Phase 3's page-not-dialog pattern) reached via React Router navigation state, showing an
"⚠ Unsaved" banner, the parsed holdings (reusing `HoldingsTable` via a small adapter, keeping
the responsive card/table behavior rather than a second table), and — a first — the parser's
per-row `errors` array, which existed all along in `tx_uploads.errors` but was never
surfaced to any user before. Import Now / Discard actions.

**Test counts**: backend 153 Jest tests (up from 130 pre-Phase-3), frontend 22
Vitest tests (0 before, since `frontend/` had no code). Both sides: `tsc`/`vite build`/lint
clean throughout.

**Verification caveat, worth knowing**: this session's browser-automation tool could not
reach `localhost` on this machine (confirmed: a real external site loaded fine, `localhost`/
`127.0.0.1` on the dev-server ports both showed as an error page — an environment network
boundary, not an app bug). Automated tests, full curl-based API walkthroughs, and direct
DB row-count checks were used throughout instead; the actual visual/responsive/mobile-viewport
walkthrough was done by the user directly in their own browser, which is what surfaced the
3 bugs above.

### Python service scaffolding — analysis-service ✅ Done

**Built 2026-07-24.** First Python code and first Docker artifact in this repo. New
`analysis-service/` (fourth sibling to `backend/`/`frontend/`/`e2e/`, its own independent
project): FastAPI app (`app/main.py`) exposing `GET /health` via a Pydantic `HealthResponse`
model — using `response_model` even for one field deliberately, to establish the
Pydantic/OpenAPI pattern before real analysis logic (Section 3 items 2-3) needs it.
Dependency management via **Poetry** (`pyproject.toml`/`poetry.lock`, `package-mode = false`
since this is an application, not an installable library) — first use of Poetry in this repo,
chosen over plain `requirements.txt` for its dependency locking. `pytest` via FastAPI's
`TestClient`, zero external dependencies (no DB, no live Node). `Dockerfile`: single-stage
`python:3.12-slim`, Poetry installed in-image with `virtualenvs.create false` (installs
straight into system site-packages, standard practice for Dockerized Poetry apps), non-root
`appuser`, `uvicorn` as the run command.

**Node-side proxy**, following the existing `stockPreview.controller.ts` thin-proxy shape
exactly: new `backend/src/services/analysisService.ts` (`checkHealth()` — a small
purpose-built `fetch`-with-timeout wrapper, deliberately NOT copying `marketData.service.ts`'s
`fmpGet` FMP-specific quirks like 402-as-no-data, since there's nothing FMP-shaped to
distinguish when talking to an internal same-infra service), `analysis.controller.ts`,
`analysis.routes.ts`, wired into `app.ts` as `GET /analysis/health`. **Decision**: this route
is `requireAuth`-gated, consistent with every other proxied route (`/stock-preview`,
`/momentum`) — no special-casing a public route now that has to be walked back later once
real paid analysis logic (Section 3 items 2-3) sits behind it. New `ANALYSIS_SERVICE_URL` env
var (`backend/src/config/env.ts` + `.env.example`), defaults to `http://localhost:8000`. 3 new
backend tests (`analysis.controller.test.ts`: 401/200/503) using the established
partial-mock-for-Error-subclass pattern (`AnalysisServiceError` needs to survive `instanceof`
checks, so `jest.mock` uses `jest.requireActual(...)` spread + only `checkHealth` replaced —
same pattern `userSubscription.service`'s tests already use). 158 backend tests total,
`tsc`/lint clean.

New independent `analysis-service` CI job in `.github/workflows/ci.yml` (first Python job in
this repo, via `actions/setup-python@v5` + Poetry installed via `pipx` before the cache step)
— `poetry run pytest`, no `continue-on-error` since it has zero external dependencies (unlike
`e2e`'s CockroachDB Cloud dependency), so it's a hard gate from day one like `backend`.

**Verified live — the actual Section 2 test gate** ("a trivial health-check endpoint
round-trips through the Node gateway"): `poetry run uvicorn` on port 8000 (`curl
localhost:8000/health` → `{"status":"ok"}`, `/docs` → 200 Swagger UI) + `npm run dev` on port
4000, then via curl: no-cookie → `401`; signed-up throwaway user, authenticated → `200
{"status":"ok"}` (the actual round-trip: client → Node auth-check → Python FastAPI → back
through Node → client); killed the Python process, re-curled authenticated → `503
{"error":"Analysis service unavailable."}` — not a crash, confirming `analysisService.ts`'s
timeout/error handling degrades gracefully. Throwaway user deleted from the real DB afterward.

**Known gap**: Docker itself is not installed on the machine this was built on, so the
`Dockerfile` has not been build/run-verified end-to-end (only the direct `poetry run uvicorn`
path was live-tested). Revisit — build and run the image, confirm `/health`/`/docs` work
identically from inside the container — once Docker is available, ideally before Phase 5
(Docker for the rest of the stack) assumes this Dockerfile as a working template.

**2026-08-14 — Python version pin corrected 3.12 → 3.14**: this machine never had Python 3.12
installed at all — only 3.14 (`C:\Python314`) — so `pyproject.toml`'s original `python =
"^3.12"` constraint had been silently satisfied by 3.14 the entire time Poetry's virtualenv
was in use; the `Dockerfile`'s `python:3.12-slim` base and CI's `actions/setup-python
python-version: '3.12'` both claimed a version that had never actually been exercised on this
project (compounded by the Docker gap directly above — the 3.12 container path was never
built, so the mismatch had no chance to surface). Repinned all three to `3.14`
(`pyproject.toml`, `Dockerfile`'s `python:3.14-slim`, and the CI step) and regenerated
`poetry.lock` accordingly. **Verified**: `poetry check` clean, `poetry install` resolved with
no changes needed, all 149 Python tests pass under the new lock. **Known gap still open,
now also covers this**: `python:3.14-slim` actually pulling and building successfully in
Docker remains unverified for the same reason as above — only the constraint/lock/local-venv
side of this change has been confirmed live.

`e2e/SCENARIOS.md`: explicitly not updated — this phase adds zero new browser-facing flow
(the health-check round-trip is server-to-server only), per CLAUDE.md's E2E-coverage-decision
rule.

### Long-Term Analysis (Section 3 item 2) ✅ Done

**Built 2026-07-26** — the first real business logic in `analysis-service`, and the first
full exercise of the Node→Python gateway pattern end to end. Ported the deterministic
point-scoring model from the source app's `lt-analysis.html` (NOT the newer, qualitative
`lt-mt-stock-analyzer` Claude skill — that requires an LLM+web-search workflow, which isn't
deployable as a stateless FastAPI endpoint; the two now serve different surfaces with no
conflict).

**Python** (`analysis-service/app/models/long_term.py`, `app/scoring/long_term.py`): pure
functions — `bucket_grades` (regex classification + dedupe-to-latest-per-firm, ported
verbatim from the source's client-side logic, now server-side), `compute_financial_growth`,
`compute_earnings_surprise_pct` (most recent quarter only, matching source), `compute_valuation`,
`derive_conviction` (the exact ported mt/lt point rules), `build_bull_bear_signals`. New
`POST /long-term-analysis` endpoint in `app/main.py`. **Two source-app bugs/quirks
deliberately preserved or fixed, both flagged during `/plan`**: (1) the source's `epsGrowth`
variable name inside `deriveConviction()` was actually net-income growth, not EPS growth —
kept as a distinct `netIncomeGrowthPct` field, separate from the genuine `eps.yoyPct` used
by bull/bear signals, so the two don't get silently conflated; (2) the source's forward-P/E
scoring rule was dead code in production (it read `profile.pe`, which doesn't exist in FMP's
`/stable` tier, so `fwdPe` was always `0` and the rule never fired) — **now activated with a
real forward P/E** (confirmed sourceable via FMP's `/stable/financial-estimates` `epsAvg`
field), so conviction scores now genuinely reflect forward valuation for the first time.
33 new pytest cases (`test_long_term_scoring.py`, `test_long_term_endpoint.py`), covering
every threshold boundary in the point-scoring rules.

**V1 scope beyond the ported model**: Forward P/E, EV/EBITDA (subject + peers, from FMP's
`/stable/key-metrics`), and a peer-group-average "sector" approximation (labeled as such in
the UI — it's an average of ≤4 peers, not a true sector index). Finnhub company-news was
also pulled into V1 (a mid-session scope addition) — **the first feature in the whole
platform to actually consume a user's stored Finnhub key**; `SubscriptionsPage.tsx`'s
"not used by any feature yet" copy is now stale-and-fixed to reflect this.

**Node** (`backend/src/services/longTermAnalysisData.service.ts`, new): owns every external
call (FMP + optional Finnhub) and the user's decrypted keys — reuses `marketData.service.ts`'s
`fmpGet` wrapper, adds ~10 new FMP endpoints never called elsewhere in this repo (profile,
income-statement, earnings-calendar, price-target-consensus, grades, stock-peers,
financial-estimates, key-metrics). Runs in parallel (`Promise.allSettled`) rather than the
source app's sequential-for-loading-UI shape, since that UX reason doesn't apply
server-side — worth noting this means one analysis request fires ~12-20 FMP calls at once.
Grades are passed through **raw and undeduplicated**; Python does the bucketing — Node's job
is data-fetching/field-selection only, never scoring (same data-ownership split recommended
for the later Contrarian Analysis extraction, Section 3 item 5). `analysisService.ts` gained
`computeLongTermAnalysis()` with its own 20s timeout (vs. `checkHealth`'s 5s — this call does
real computation over a larger payload). New `GET /analysis/long-term/:symbol` route,
`requireAuth`-gated like every other proxied route; a missing FMP key is a 503, a missing
Finnhub key silently degrades to an empty news list (optional, never blocks the report). 15
new backend tests. 170 backend tests total, `tsc`/lint clean.

**Frontend**: new `LongTermAnalysisPage.tsx` (`frontend/src/pages/`), following
`MomentumPage.tsx`'s ticker-form/mutation-hook shape exactly (`useLongTermAnalysis()` in a
new `api/longTermAnalysis.ts`, mirroring the Python response model field-for-field — no
shared-schema codegen in this repo, so Python/Node/frontend types are 3 hand-maintained
copies of the same shape, same caveat as every other proxied feature here). Reuses
`StockPreviewChart` as a click-triggered modal, same pattern as `ContrarianFinderPage.tsx`.
New nav link + route registration. 2 new frontend tests (first test file for this
"mutation/form-submit page" shape, adapted from `SubscriptionsPage.test.tsx`'s structure).
29 frontend tests total, `tsc`/lint clean.

**Manually verified live against a real FMP account, 2026-07-26/27 — 3 real bugs found and
fixed, 1 confirmed plan-tier limitation (not a bug):**
1. **Peers were always empty.** `/stable/stock-peers` returns the peer list as a flat array
   of peer objects directly — the code was reading a `peersList` wrapper field that doesn't
   exist in this API tier. Fixed.
2. **Earnings-surprise data was wrong.** `/stable/earnings-calendar?symbol=X` silently
   **ignores the symbol parameter** and returns that day's market-wide earnings calendar —
   not AAPL-specific data at all. Fixed to use `/stable/earnings?symbol=X`, the correct
   per-symbol actual-vs-estimate history. A second latent bug was caught alongside it: an
   upcoming, not-yet-reported quarter (`epsActual: null`) could sort ahead of the last
   genuinely reported one, corrupting the surprise-% calc — fixed by filtering on
   `epsActual != null` before sorting.
3. **Peer P/E was always null.** `/stable/quote` has no `pe` field at all — confirmed live,
   the same gap as `profile.pe` (which is *why* the forward-P/E scoring rule was dead code
   in the source app to begin with). Fixed by deriving peer P/E from `1/earningsYield`, a
   field already being fetched via `key-metrics` for EV/EBITDA — no extra API call needed.
4. **Forward P/E stays `null` — confirmed a real account-plan limitation, not a bug.**
   `/stable/financial-estimates` returns `[]` for both AAPL and MSFT on the test account
   used. The code degrades gracefully exactly as designed (`forwardPe: null`, the scoring
   rule simply doesn't fire) — this would need a higher FMP plan tier to actually populate,
   not a code fix.

All fixes verified against real AAPL data: peer P/E/EV-EBITDA/market cap and 4 genuinely
reported quarterly EPS surprises all populate with sensible real values. 170 backend / 33
Python / 29 frontend tests still green after the fixes.

`e2e/SCENARIOS.md`: not updated this pass — no new pilot-scenario-relevant flow (the pilot
covers Signup→Login→Portfolio, not this feature); revisit once E2E coverage expands beyond
the single golden path.

### Contrarian Comeback Analysis (Section 3 item 3) ✅ Done

**Built 2026-07-28** — the second full business-logic feature in `analysis-service`, greenfield
in Python (no legacy JS output to diff against), across 3 formally-planned phases: Phase 1
(gate/auto-checks + 5-factor score + verdict), Phase 2 (Fundamental Health + Catalyst
Pipeline), Phase 3 (Staged Entry + Recovery Targets + Thesis Invalidation). Ported from the
source app's `contrarian-analysis.html`, re-read verbatim rather than assumed from the
earlier Phase-3 scoping note. Stateless two-endpoint pattern: `POST
/contrarian-comeback/gate` (auto-check preview) and `POST /contrarian-comeback` (full submit
with the user's checklist answers) — both independently re-fetch/recompute, same philosophy
as Contrarian Finder's per-batch `assembleUniverse()`. New `ContrarianComebackPage.tsx`.
Real bug found and fixed during live validation: `/v4/insider-trading` is a retired FMP
legacy endpoint (403 on accounts created after 2025-08-31) — switched to
`/stable/insider-trading/search`. Merged via PR #3.

### Top-Level UI Restructure, Cross-Tab Launchers, and Data Fixes ✅ Done

**Built 2026-07-29.** Three bundled pieces of follow-on work:
- **Persistent-tabs restructure**: the 5 tools (Dashboard + 4 analysis pages) collapsed from
  separate React-Router routes into one always-mounted `TabShell.tsx` (single `path="/*"`
  route) — switching tabs no longer unmounts/resets in-progress state. API Keys became a
  modal (`SubscriptionsPage.tsx` now takes `onClose`) instead of its own `/subscriptions`
  route.
- **Cross-tab analysis launchers**: a new `frontend/src/lib/tickerHandoff.ts` context lets
  Contrarian Finder's Candidates/Strength List rows and Momentum's Strength List/result
  header launch Long-Term Analysis or Contrarian Comeback directly for a symbol (Contrarian
  Comeback auto-runs Check Eligibility only — the checklist step still needs manual input).
  LT/CC buttons live in their own table column, not inline next to the symbol.
- **Contrarian Comeback data/UX fixes**: trailing P/E was always `null` (derived from
  price/EPS instead of FMP's `/stable` fields, which don't carry `pe` — same gap Long-Term
  Analysis hit); added Volume Ratio %/Volume Climax detection to Technical Indicators;
  Free Cash Flow now uses compact (M/B/T) currency formatting; added context-aware tooltips
  (Volume Climax true/false, insider SEC Form 4 transaction codes); merged the header/ticker-
  form/Contra Score into one card with per-factor score hints and a new Value Dislocation
  card.

Merged via PR #4. Full detail in this session's own history — see commit `229a169`.

### Momentum Analysis extraction (Section 3 item 4) ✅ Done

**Built 2026-07-29** — the first **extraction** (not greenfield build) of the Python
microservices work: `momentum.service.ts`'s pure math (SMA/EMA/RSI/MACD/Bollinger Bands, the
5-factor 0-10 score, entry/stop/target math) ported to `analysis-service/app/scoring/
momentum.py` as a **faithful line-for-line transliteration**, not a reformulation — TS
numbers and Python floats are both IEEE 754 doubles, so matching operation order exactly is
what makes value-for-value parity possible. `calcKellySizing()` was deliberately **not**
ported — it stays client-side only (`frontend/src/lib/kelly.ts`), unchanged, since capital is
a live-editable UI input.

**Shadow-test discipline** (this service has a documented history of a subtle bug — the
Kelly-sizing score-gate — regressing silently, so parity mattered more here than for the
greenfield features): rather than a live dual-engine comparison (no real production traffic
to shadow against at this project's scale), parity was proven **statically** — the relevant
Jest cases from `backend/tests/momentum.service.test.ts` (everything except the
`calcKellySizing` describe block) were ported 1:1 into `analysis-service/tests/
test_momentum_scoring.py`, same input fixtures, same already-trusted expected outputs.
17 new Python tests (139 total).

**Zero frontend changes, zero route/wire-contract changes** — `GET /momentum/:symbol` and
`frontend/src/api/momentum.ts`'s response shape are byte-identical before and after. Only
`momentum.controller.ts`'s `analyze()` handler changed internally: it now calls a new
`analysisService.computeMomentumAnalysis()` (POSTs to `/momentum-analysis`) instead of the
local `momentum.assembleMomentumAnalysis()` directly — same Node-fetches/Python-computes
split as Long-Term Analysis/Contrarian Comeback. **`momentum.service.ts` and its 22-test
Jest file stay in the repo, unmodified and undeleted** — the explicit rollback path (a
regression only needs the one controller line swapped back); deleting the now-dead TS file
is an explicit future cleanup, not done here. 1 new backend test (a 503-on-`AnalysisServiceError`
case, matching the other proxied controllers) — 201 backend tests total. `tsc`/lint clean on
both sides. Verified live against a real FMP account: `GET /momentum/AAPL` through the new
Python path returns a fully self-consistent result (score components summing correctly to
the documented signal threshold).

---

### Contrarian Finder extraction (Section 3 item 5) ✅ Done

**Built 2026-07-29** — the second extraction, and the last backend service still doing
scan-scoring math in TypeScript. **Data-ownership decision** (via a pros/cons comparison):
Node stays the sole DB owner — `assembleUniverse()`/`fetchSectorMap()`'s two read-only
`SELECT`s against static `m_index_constituent`/`m_tickers` reference data (538 rows, rarely
re-seeded) were judged too small to justify giving Python its own CockroachDB connection,
credential surface, and pool management for the first time; every other Python feature
already follows "Node fetches, Python computes," and there was no real technical case to
break that here.

**The real complexity**: unlike Momentum, `scanStock()` *interleaved* the FMP fetch and the
scoring math in one function — the fetch/compute split didn't already exist in the code. This
extraction introduced it: `contrarianFinder.service.ts` gained `fetchStockData()` (the
FMP-fetch half only, normalizing into `RawStockData` with bars kept unfiltered/null-preserved
so index-based lookups still line up) and `assembleScanBatch()` (fetches sector map + all
stocks' raw data in parallel, POSTs the whole batch to Python in **one call**, overlays the
sector-map fallback afterward). `analysis-service/app/scoring/contrarian_finder.py`
(`compute_scan_result`/`assemble_scan_batch`) is a faithful port of `scanStock()`'s post-fetch
logic, **reusing `mw_sma`/`mw_rsi`/`mw_bb` from the already-ported `momentum.py`** — no
re-porting needed, the direct payoff of having done Momentum first. New
`POST /contrarian-finder/scan-batch` endpoint.

**Today's `scanStock()`/`scanBatch()`/`filterCandidates()` stay in the file, unmodified and
undeleted** — same rollback-path precedent as `momentum.service.ts`
(`filterCandidates()` was already dead-server-side before this, from the 2026-07-27
gap-fix work — pre-existing, not something this extraction changed).

**Shadow-test discipline**: the 6 relevant `scanStock` Jest cases ported 1:1 into
`test_contrarian_finder_scoring.py` (filterFail thresholds, noData, changePct/changeSinceDate
math including the mktClosed branch, the strength-screen qualification case), plus a new
null-quote case (the real shape a failed FMP fetch takes, since `fetchStockData` never
rejects) — 10 new Python tests (149 total). 8 new backend tests (209 total) — 1 controller
503-on-`AnalysisServiceError` case, 6 new `fetchStockData`/`assembleScanBatch` unit tests
(after discovering and fixing a design mistake: an initial `Promise.allSettled`/error-branch
in `assembleScanBatch` was dead code, since `fetchStockData` can't actually reject — simplified
to a plain `Promise.all`, with the real defensive case being "Python returns fewer rows than
requested," not "a raw fetch failed"). `tsc`/lint clean. **Zero frontend/route changes** —
verified live against a real FMP account: a real 15-symbol batch scan through the new path
returned correct sector overlays, pricing, and strength scoring.

This was the last Section 3 backlog item before Phase 4.

### Functional Authorization (RBAC) + Admin Console (Section 3 item 6) ✅ Done

**Built across 8 phases, 2026-07-31–08-02.** Full RBAC schema: migrations `015` (`m_roles`,
`m_role_permissions`, `users_roles`, `user_evt_usage`/`user_evt_usage_summary_monthly` per the
design settled in the original scoping note), `016` (`m_function_master` — catalogs only the
app "functions" that are genuine *exceptions* to "any signed-in user can use it," not a row
per feature), `017` (user status + a `create` permission), `018` (`api_keys:manage_own`).
New `requirePermission(key)` middleware (DB-backed, checks the caller's actual
`m_role_permissions` join — not a hardcoded role-name check anywhere). Closed the `/auth/me`
gap flagged in the original scoping: `GET /auth/me` now returns `{ id, email, roles,
permissions }`, replacing the old probe-`/portfolios`-and-catch-401 session-detection hack.

**Dedicated `/admin` console** (`AdminPage.tsx`) replacing the earlier dropdown-of-modals —
5 tabs (My API(s), Manage Users, Manage Functions, Manage Permission, Manage Role), edit-then-
save UX, role deletion. **Permission-based UI gating throughout, not role-name checks** — a
new `hasAdminConsoleAccess()` helper (`api/auth.ts`) checks for *any* of 4 admin-console
permissions rather than `roles.includes('admin')`, specifically so a differently-named
superset role (see Admin-Master below) gets the same access without being called "admin"
literally. Contrarian Finder's "Run Scan" button and the API Keys link/tab are both gated the
same way. Manage Users gained email/status/role filters and a sticky, one-line-per-user
desktop/tablet layout.

**Admin-Master Fallback API Key** — the user's own design, implemented as a single-function
change once traced: every key-dependent feature already funneled through
`userSubscription.service.ts`'s `getDecryptedKey()`, so the fallback (an account with no FMP
key of its own transparently uses a designated `admin-master`-role account's key) lives
entirely there. Models a 3-role bring-your-own-key-or-not split (`user`/`admin` fall back,
`user-contra-wokey` falls back, `user-contra-withKey` deliberately doesn't — bring-your-own is
its whole purpose). Documented in full in the repo-root `User Manual.md`.

**Real bugs found live and fixed**: `admin-master` initially saw a plain "API Keys" button
instead of the "Admin" link (the hardcoded role-name check couldn't recognize a
differently-named superset role — this is exactly what `hasAdminConsoleAccess()` above was
built to fix); logout still 401'd on `/portfolios` after an earlier fix only special-cased the
`['session']` query key — fixed with a general two-stage `setQueryData`-then-deferred-`clear()`
ordering that protects *any* active query observer, not just session's own; `listRoles()`'s
`userCount` was silently a string (CockroachDB's `COUNT()`/`INT8` columns round-trip as JS
strings via `node-pg`, not numbers) — caught only via a live curl check, not by unit tests
(which had been mocking numeric literals directly, masking the real driver behavior).

### Contrarian Finder Stock Universe + m_tickers sync (Section 3 item 7 — revised scope) ✅ Done

**Built 2026-08-02–03, tackled from a different angle than originally scoped.** The original
open question (item 7 below) was "keep hand-curating the static DJ30/NDX100/SP500/ETF
constituent lists, or source live index membership from FMP" — **that question is still
open**; the constituent lists themselves are untouched. What got built instead: making the
*metadata about* each universe symbol (name/sector/market cap) actually usable, since
`m_tickers` — the only table that could hold it — turned out to be 0% populated for name and
massively out of sync with the real 348-symbol universe (208 of 348 symbols had no
`m_tickers` row at all; confirmed live, not assumed).

- **`GET /contrarian-finder/universe`** — a new Stock Universe reference table (Symbol / Name
  / Sector / Market Cap / a ✓ column per index, sorted by index-membership count) on the
  Contrarian Finder page, visible to everyone (not gated behind `contrarian_finder:scan` —
  it's read-only reference data, not an action).
- **`m_tickers` is now the single source of truth for name/sector/market_cap** (migration
  `019` adds `market_cap`), kept populated from two live paths rather than a one-time static
  seed: **Portfolio Update** (`importHoldings()` inserts a bare row for any symbol a real CSV
  import introduces that `m_tickers` doesn't know yet) and a shared
  **`refreshTickerDataBatch()`** (FMP `/profile`, one consistent source for all three fields)
  reused by two different triggers — **"Run Scan (+ Mkt Cap)"** (a de-emphasized, confirm-
  gated link next to the primary "Run scan" button; piggybacks a full refresh onto the scan's
  own batch/pacing, no new rate-limit logic needed) and the Admin Console's new **"Master
  Data"** tab's **Delta Update** (missing-only refresh, admin-only, gated by the same
  `contrarian_finder:scan` permission as Run Scan so the two stay in sync).
- **Real bugs found live**: BTC/ETH holdings' prices silently never updated on Refresh Prices
  — FMP's stock-quote endpoint doesn't resolve bare crypto tickers (`BTC`), it needs the pair
  format (`BTCUSD`); fixed by mapping crypto symbols to FMP's pair format for the quote fetch
  only, reversed on the way back so the rest of the app keeps using the bare symbol. A
  `HoldingsTable.tsx` regression (built the same week, see below) was caught by the E2E golden
  path failing for real.

**HoldingsTable Major/Minor allocation tabs** (a smaller, standalone UI change, same week):
holdings split into "Major" (>2.5% of portfolio) and "Minor" (≤2.5%) tabs, default-sorted by
$ value descending. **Regression found via E2E, not manual testing**: a fresh CSV import never
sets `allocation_pct` (only `refreshPrices()` ever computes it), so every newly-imported
holding had `null` allocation — the initial `?? 0` default bucketed all of them into Minor,
meaning a brand-new portfolio showed "0 stocks" in the default (Major) tab until the user
thought to click Refresh Prices first. Fixed: null allocation now defaults to Major (unknown
weight should default to *shown*, not *hidden*).

**CI/E2E, same investigation**: a flaky `useLogout` test (raced a real 10ms wall-clock wait
against a deferred `setTimeout(0)`) failed for real in GitHub Actions after being reliably
green locally — fixed with fake timers advanced by exactly 0ms (not `vi.runAllTimers()`,
tried first, which also fires React Query's own ~5min `gcTime` eviction timer and garbage-
collects the unobserved session query). The `tab-navigation.feature` E2E scenario's "API Keys
modal" check was testing an assumption Phase 8's permission-gating had already invalidated (a
brand-new signup has no `api_keys:manage_own` by default, by design) — fixed by granting the
permission via a dedicated, self-contained E2E-only role rather than relying on any
dev-database-only manually-created role. **All 4 GitHub Actions jobs (backend/frontend/
analysis-service/e2e) confirmed green** on the resulting commit, checked directly via the
Checks API — e2e had been reliably green on every commit since it was scaffolded (2026-07-23)
and had never actually failed before this round, confirming these were real regressions worth
fixing properly, not pre-existing flakiness.

### Contrarian Finder — shared last-scan persistence ✅ Done

**Built 2026-08-04.** The user, using the app normally, noticed the Contrarian Finder page
showed no results on a fresh visit and asked whether there was some "was this run today"
staleness check hiding old data. There wasn't — the actual cause was more basic: a completed
scan's results had never been persisted anywhere shared. `useContrarianBatchScan()`'s data
only ever lived in that browser tab's React Query cache and `sessionStorage`. Since only
Admin/Admin-Master/`user-contra-*` roles can run a scan (Functional Authorization, above) and
every other role can only *view* the outcome, this was a real, user-facing gap: a regular
user — or the same admin on a different device or a fresh session — saw nothing at all,
regardless of how recently a scan had actually completed.

**New `tx_shared_contrarian_run` table** (migration `020`) — one row per completed scan,
written once at the very end of a successful run, never per-batch and never for an
abandoned/failed one. Deliberately `tx_`-prefixed despite not being portfolio-scoped, a
documented departure from `SCHEMA.md`'s naming convention (the user's own call): running a
scan is itself a **transaction performed by a role** — not just an admin-exclusive system
job, but something both `admin` and the `user-contra-*` roles can trigger — so the `tx_`
prefix still fits the same "transactional record of an action a user took" sense the other
`tx_` tables carry, even though this particular transaction's *result* is shared/global
rather than scoped to that one user's own portfolio. This also sets the precedent for the
still-open "what prefix for non-user-scoped shared/cache data" question the on-hold shared
quote cache (Section 3 item 8 below) will eventually need answered. `started_by` (FK → `users`, `ON DELETE SET NULL`) is
stored but deliberately **not yet exposed** via the API — a "store now, decide how to surface
later" call, confirmed explicitly with the user during planning. No `status`/`error_message`
columns, since every row is by construction a completed run; "the last scan" is just
`ORDER BY completed_at DESC LIMIT 1`, with no cleanup/TTL needed (scans run infrequently).

- **`POST /contrarian-finder/last-scan`** — `requirePermission('contrarian_finder:scan')`
  (only someone who could run a scan should be able to claim to have completed one). Called
  fire-and-forget by the frontend the moment a scan's batch loop reaches `phase: 'done'`
  successfully — mirrors the existing `usageTracking.logUsage(...).catch(...)` non-blocking
  pattern already used server-side for the same event.
- **`GET /contrarian-finder/last-scan`** — no extra permission, same "viewing isn't the
  gated action" reasoning as `GET /contrarian-finder/universe`. Returns
  `{ lastScan: LastScanRecord | null }`, never a 404, so "nothing saved yet" is a normal
  frontend state, not an error branch.
- **New `useLastScanFallback()` hook** — originally `enabled` only when a `useRef` frozen at
  first render found neither the shared cache nor `sessionStorage` already held a scan; revised
  2026-08-05 (see the follow-up bug below) to always check on every mount, applying the result
  only when it's actually newer than what's currently shown.
- `ContrarianFinderPage`'s existing "Last scan used: ..." line now also shows the run's
  `completedAt` (sourced from whichever path populated `scan.data` — a locally-run scan
  stamps its own client-side timestamp the moment it finishes; a fallback-sourced scan uses
  the server's `completed_at` — no separate UI branch needed for the two cases).

**Real bug found+fixed via live verification, not by inspection**: a two-throwaway-account
test (one granted `admin`, one left as plain `user`, separate cookie jars against the real
dev DB) revealed `universe_size`/`scanned` (`INT8` columns) round-tripping through `node-pg`
as strings, not numbers — the same driver quirk already known from `roles.service.ts`
(`userCount`) and `marketData.service.ts` (`marketCap`), just not yet hit on this new query.
Fixed with the same `Number(...)` coercion in `getLastScan()`. Confirmed live end-to-end after
the fix: a plain `user` session saw `{ lastScan: null }` before any scan existed, got a real
`403` attempting the `POST` directly, and then — from a completely separate session/cookie
jar — saw the `admin` account's saved scan appear via `GET`, with `universeSize`/`scanned`
now genuine numbers. Throwaway accounts and the test's own scan row were deleted afterward,
confirmed via a direct row check.

10 new backend tests (service: `saveLastScan`/`getLastScan` INSERT/SELECT + JSONB round-trip;
controller: 403 without `contrarian_finder:scan`, 400 on a malformed body, 200 saving under
the caller's own `user_id`, `GET` 200 for any authenticated session with and without a saved
row — 385 total). 4 new frontend tests (fires the save call with the right body shape once
`phase` reaches `'done'`, does *not* fire it on a scan error, shows results sourced from the
server fallback for a session with empty local cache/`sessionStorage` including the
`completedAt` line, and one covering the original mount-gating logic below, later revised — 229
total across the frontend suite). Adding the new background `apiFetch` calls (the fallback
`GET` on mount, the fire-and-forget save `POST`) required updating several pre-existing
`ContrarianFinderPage` tests whose call-count assertions had implicitly assumed `apiFetch` was
only ever hit for the scan-batch endpoint — switched to a `scanBatchCalls()` filter helper
rather than raw `toHaveBeenCalledTimes()` against the whole mock, so those assertions stay
meaningful now that the same mock fields three different endpoints. `tsc`/lint clean both
sides.

**Follow-up bug found+fixed 2026-08-05, reported by the user in real use, not found by
inspection**: a plain-`user` account reported seeing an old (Aug 4) Contrarian Finder result
while the admin had already run two newer scans since, including one moments earlier the same
day (Aug 5). Root cause: `useLastScanFallback()`'s original mount-gating logic (previous
bullet) meant the *first* time any viewer's browser had zero local scan data, the fallback
fetch ran once, cached whatever the shared result was at that exact moment into both the
QueryClient cache and `sessionStorage`, and then — because local data now existed — never
fired again for that browser session, not even across a page reload (`sessionStorage` survives
a refresh; only a closed tab clears it). The viewer was permanently frozen on a stale snapshot.
Confirmed live before assuming where the bug was: the backend itself was correct the whole
time — a fresh throwaway account with zero local cache always received the true newest record
from `GET /contrarian-finder/last-scan`. Fixed by removing the mount-gate entirely:
`useLastScanFallback()` now checks on every mount unconditionally (a cheap, ungated,
single-row GET — negligible cost), and a new `isNewerCompletedAt()` comparison (ISO 8601
timestamps compare correctly as plain strings) decides whether to actually apply the result —
only when it's genuinely newer than whatever's currently shown, and never while `isPending`
(an active run in this same session), so a viewer's stale view now self-heals on its own next
visit/refetch instead of requiring a manual `sessionStorage` clear, while a session's own
freshly-completed run still can never be clobbered by an older result racing in behind it. The
"skipped entirely when `sessionStorage` already has a persisted scan" test (previous paragraph)
was replaced with two tests matching the corrected behavior: a stale pre-existing entry gets
upgraded once the fallback resolves something newer, and a fresh local run is never downgraded
by a deliberately-stale fallback response. 231 frontend tests total, `tsc`/lint clean.

### Contrarian Finder — tiered last-scan retention ✅ Done

**Built 2026-08-05.** After seeing `tx_shared_contrarian_run` (above) accumulate one row per
completed scan indefinitely, the user asked for tiered retention instead of unbounded growth:
a rolling **60-run history** for `admin`/`admin-master`, but a **single upserted row per user**
for every other `contrarian_finder:scan`-permitted role (`user-contra-withKey`/
`user-contra-wokey`) — confirmed explicitly this is per-user, not one shared row across all
non-admin runners, since the user's own framing was "my last scan," a different mental model
than the admin tier's shared history log.

- **Migration `021`** adds `run_tier VARCHAR(20) NOT NULL DEFAULT 'admin'` (backfilled `'admin'`
  for the 2 pre-existing rows — both genuinely admin-run) and a new
  `contrarian_finder:scan_history` permission. Granted to `admin` via the migration itself;
  `admin-master` needed a separate direct grant, since that role is a manually-created runtime
  row, never migration-seeded (same caveat as its other custom-role grants throughout this
  project).
- **`saveLastScan()` branches on tier**: `'admin'` does a plain `INSERT` into the history log,
  then prunes back to the most recent `ADMIN_HISTORY_LIMIT` (60) admin-tier rows via a second
  query. `'user'` does a transactional `DELETE ... WHERE started_by = $1 AND run_tier = 'user'`
  followed by a fresh `INSERT`, wrapped in `BEGIN`/`COMMIT`/`ROLLBACK` — the same DELETE+INSERT
  pattern `roles.service.ts`'s `setUserRole()` already established, chosen over a partial-
  unique-index `ON CONFLICT` target (simpler to reason about and test, avoids relying on
  CockroachDB's partial-index `ON CONFLICT` inference for a single one-off case).
- **Tier resolution is permission-based**, not a hardcoded `role === 'admin'` check: the
  controller calls `rolesService.getUserPermissions(userId)` and checks for
  `contrarian_finder:scan_history` — consistent with the rest of this RBAC system
  (`requirePermission` is DB-backed throughout, never a role-name string check).
- **`GET /contrarian-finder/last-scan` is deliberately unaffected** — still just the single
  most recent row across both tiers, `ORDER BY completed_at DESC LIMIT 1`. Confirmed explicitly
  with the user this is a storage/retention change only, not a change to who sees what.

5 new backend tests (service: admin-tier insert+prune, user-tier upsert, user-tier
rollback-on-failure; controller: tier resolves to `'admin'` when the caller has
`contrarian_finder:scan_history`, `'user'` otherwise), `tsc`/lint clean. **Live-verified with
two throwaway accounts** against the real dev DB: an `admin` account running the save twice
left 2 accumulating `run_tier='admin'` rows (in order); a `user-contra-withKey` account running
twice left exactly 1 `run_tier='user'` row, whose content was the *second* run's (confirming
upsert-replace, not accumulate). Cleaned up afterward, confirmed via a direct row check.

### Permission dependency guard + Manage Permission UI indent ✅ Done

**Built 2026-08-05, same day.** A follow-on question about the new `contrarian_finder
:scan_history` permission — "should it and `contrarian_finder:scan` be mutually exclusive?" —
surfaced that the real relationship is the opposite: `scan_history` is a strict **child** of
`scan`, since the tier-check code only ever runs after `requirePermission('contrarian_finder
:scan')` has already let the request through. A role holding `scan_history` without `scan`
would never reach that check at all — granting it alone via the Admin Console's Manage
Permission screen would be a silent no-op, indistinguishable from a real, working grant.

- **`roles.service.ts`** gets a small `PERMISSION_REQUIRES: Record<string, string>` map
  (currently one entry — deliberately not a general dependency graph, extend by adding a line
  if a second such pair ever comes up) enforced in both directions: `grantPermission()` throws
  a new `MissingParentPermissionError` if the child's required parent isn't already granted to
  the role; `revokePermission()` throws a new `ParentPermissionInUseError` if any granted child
  still depends on the permission being revoked.
- **`roles.controller.ts`** maps these to `400` (grant) and `409` (revoke) respectively,
  matching this file's existing error-handling conventions (e.g. `RoleInUseError` → `409` for
  `DELETE /roles/:id`).
- **`RolePermissionsPage.tsx`** mirrors the same relationship for **display only** — a new
  `withParentChildOrder()` reorders the function checklist (normally alphabetical by name, per
  `GET /functions`'s `ORDER BY name`) so a child renders indented (`↳`, `marginLeft`) directly
  under its parent, rather than sorting to its own alphabetical position ("Contrarian Finder
  Scan History" would otherwise land well *before*, not after, "Run Contrarian Finder Scan").
  The backend stays the sole source of enforcement; a drift between the two maps would only
  ever cause a display glitch, never a bypass of the real guard.

6 new backend tests (4 service, 2 controller), 1 new frontend test, `tsc`/lint clean both
sides. **Live-verified via the real Admin Console API** against a throwaway role: granting the
child without the parent → `400`; granting the parent then the child → both `200`; revoking the
parent while the child is still granted → `409`; revoking the child then the parent → both
`200`. Cleaned up afterward.

### Contrarian Finder — SP500 tier expanded to top 400 ✅ Done

**Built 2026-08-05.** Resolved Section 2's "static constituent lists" open question (below) in
favor of a live-data-driven *regeneration* of the static file, not a runtime FMP dependency —
`cf_static_universe.ts`'s `sp500` array grows from 200 to 400 tickers, ranked by real market
cap, fully replacing the old list rather than appending to it (this also fixes a real,
previously-confirmed gap: MU, INTC, AMAT, ORCL, PLTR, PANW were all missing). `dj30`/`ndx100`/
`etf` stay completely untouched, by design — confirmed live before and after (30/88/20-per-ETF,
byte-for-byte unchanged).

**Data source, chosen after a live feasibility check, not assumed**: the official S&P 500
membership endpoint doesn't work on the current FMP plan (`/stable/sp500-constituent` 402s;
legacy `/v3/sp500_constituent` is fully retired) — confirmed by trying both live before falling
back to `/stable/company-screener`'s real market-cap ranking as a proxy (the user's own
explicit call, weighing an FMP plan upgrade against this zero-cost alternative). Getting a
clean top-400 out of that screener took several rounds of hand-verified filtering, not a single
pass: the raw results mixed in preferred stock/notes/trusts with bogus inflated market caps, an
OTC-traded utility-subsidiary instrument, and at least one outright **private company**
(`SPCX`/SpaceX, despite `isActivelyTrading: true`) — all caught by spot-checking suspicious
symbols directly against `/stable/quote` before trusting them. Duplicate-feed artifacts for the
same company (`APO`/`APOS`, `MMC`/`MRSH`) were resolved to the real primary ticker (`MMC`
specifically never appeared in the screener's own result set at all, despite resolving fine via
a direct quote lookup — a genuine FMP data-completeness gap, not a filtering bug); genuine
dual-class companies (`GOOG`/`GOOGL`, `FOX`/`FOXA`) keep both, matching the precedent the file's
own `etf.XLC` list already set. **Known, accepted residual risk** (same tradeoff class as the
original 200-symbol list): a handful of very recently IPO'd/spun-off large-cap companies (e.g.
`HONA`, `CBRS`, `Q`, `P`, `VG`, `MDLN`) clear the market-cap bar but may not yet be official
S&P 500 members — documented directly in the source file's own header comment.

**Real bug this surfaced**: `assembleUniverse()`'s `CF_MAX = 450` cap would have silently
truncated the ETF tier out of every actual scan once SP500 grew, since ETFs are added last in
tier order and `add()` stops the moment the running deduped total hits the cap — raised to
`600`. The live dedup simulation used to justify this during planning estimated ~540-600; the
real post-expansion total, re-simulated against the actual updated table, came in lower at
**458** (the real top-400 list overlaps more with the ETF tier than the pre-implementation
estimate assumed) — confirmed via a real `POST /contrarian-finder/scan-batch` call
(`universeSize: 458`, `totalBatches: 4` at the default batch size). Frontend's default
`maxBatches` raised 3→5 (625 symbols) so a plain "Run scan" click covers the full universe
without needing the Advanced panel — the idle-state explainer copy ("Scans up to N stocks...")
updated to match both the new cap and the corrected "S&P 500 Top 400" wording.

`m_index_constituent`'s seeding (`upsertConstituents()`) is upsert-only and never removes stale
rows, so `npm run seed:tickers` alone would have left the 35 tickers that didn't make the new
top-400 list still in the table — a one-time manual `DELETE ... WHERE index_id = 'SP500' AND
symbol NOT IN (...)` pruned those, confirmed via a before/after row count (200 → 435 → 400).

1 new backend test (`assembleUniverse`'s `CF_MAX` boundary — mocks a large-enough tier to prove
the raised cap is actually enforced at runtime, not just that the constant compiles — 396
total). Several pre-existing frontend tests updated for the new `maxBatches` default (both the
outgoing request body and the "Last scan used: ... max N batches ..." display text — one
test's own fixture data deliberately keeps `maxBatches: 3`, since it represents a *historical*
server-fallback record from a past run, not the live form default — 230 total). `tsc`/lint
clean both sides.

### Portfolio Upload — Flex ✅ Done

**Built 2026-08-07**, across 5 formally-planned phases in one continuous "auto mode" session
(scoped through extensive discussion 2026-08-06/07, `/plan`-approved, then executed
phase-by-phase without pausing — see `CLAUDE.md`'s "Portfolio Upload — Flex" section for the
full settled functional spec, including the forced Save-Template-or-Delete-Portfolio
resolution rule and the `flex_template_status` state machine). A new, parallel import path
alongside today's working "Legacy" import (`parser.service.ts`, untouched): any CSV/XLS file
with a header row, mapped by the user to the app's fixed portfolio fields via a UI, saved as a
reusable, admin-governed template.

**Backend**: migrations 022-024 add `m_portfolio_template_mapping_master`/`_dtls`, 2 new
`tx_portfolios` columns (`upload_template_id`, `flex_template_status`), and 3 new RBAC
permissions (`portfolio_upload:legacy` granted to `user` by default so nobody loses today's
import; `portfolio_upload:flex` and `portfolio_template:manage_status` admin-granted-only).
`parser.service.ts`'s per-row parsing logic was extracted into an exported
`buildHoldingsFromMappedRows()` — a pure refactor verified by the pre-existing `parseGenericCsv`
tests passing unchanged — so the new `flexParser.service.ts` (`resolveMapping()`/
`parseFlexCsv()`) reuses the exact same value-parsing/derivation code as Legacy, just fed a
user-defined mapping instead of `HEADER_ALIASES`. New `portfolioTemplate.service.ts` owns
template CRUD/governance, including a composable-transaction `createTemplate(input, client?)`
so Save Template can atomically create-and-bind a template to a portfolio in one transaction.
`portfolio.service.ts` gained `createPortfolioFlex()`/`saveFlexTemplate()`/
`changeFlexTemplate()`, reusing the existing, already-tested `importHoldings()` write path
unchanged. New `POST /portfolios/flex` (supports a `dryRun` preview branch for the mapping
wizard's "Inspect Data" step, mirroring Legacy's own `dryRun` precedent),
`POST`/`PUT /portfolios/:id/flex-template`, and the `/portfolio-templates` router. 472 backend
tests (up from 467), `tsc`/lint clean.

**Frontend**: `ColumnMappingWizard` (file → header/field mapping → Inspect Data → top-5
preview), `FlexTemplatePicker` (searchable Approved list + personal Pending-Approval dropdown),
`FlexResolutionBanner` (the forced-resolution UI — re-runs the wizard if the original mapping
isn't still in browser session state, since a `Flex-Err` portfolio's mapping was never
persisted anywhere), `FlexPortfolioPage` (the new Flex sub-tab, reusing `KpiCards`/
`AllocationChart`/`PerformanceChart`/`HoldingsTable` unchanged), and
`PortfolioTemplateApprovalPage` (new Admin Console "Portfolio Templates" tab). The "Stock
Portfolio" tab became a "Portfolio" tab with **Legacy**/**Flex** sub-tabs in `TabShell.tsx`,
each hidden entirely for a session lacking the matching permission; a session with neither
falls back to a read-only Legacy view (`DashboardPage`'s new `readOnly` prop) rather than a
blank tab — the same defensive-default precedent `ContrarianFinderPage` already used. 256
frontend tests (up from 231), `tsc`/lint clean.

**Real bug found live and fixed same day**: the Legacy sub-tab's `PortfolioSelector` wasn't
filtered by `flexTemplateStatus`, so a Flex-created portfolio also appeared under Legacy, where
its header-alias-guessing importer would have silently overwritten data no longer matching the
portfolio's bound Flex template. `PortfolioSelector` gained an optional `filter` prop, wired
from `TabShell` as `p => p.flexTemplateStatus === null` for the Legacy sub-tab only — confirmed
live (and via a new test) that a Flex portfolio no longer leaks into the Legacy selector while
still appearing correctly under Flex.

**Verified live end-to-end** against the real dev server + CockroachDB Cloud instance, all
throwaway accounts/rows cleaned up afterward: brand-new-mapping creation → real Dashboard from
real persisted data → `flex_template_status: 'Flex-Err'` → Save Template → atomically bound
(`Flex` + `upload_template_id`, confirmed via direct row query) and appearing in the creator's
own Pending list; reusing that still-Pending template by id on a second portfolio → resolves
immediately to `Flex`; changing an already-resolved portfolio's template → re-import + rebind;
a plain `user` session correctly 403s on `POST /portfolios/flex`; the Admin Console's Portfolio
Templates tab lists a Pending template, shows its mapping + sample preview on expand, and
Approve flips it to `Approved` — immediately visible in a completely unrelated plain user's own
Approved-template list, confirming the full template-governance loop end-to-end.

### Config Properties framework ✅ Done

**Built 2026-08-24** — requirements settled through conversation first (per the user's explicit
"discuss and finalize the requirement before Plan and DB" instruction), then `/plan`-approved
and implemented. A general-purpose, admin-configurable settings framework: business-tunable
values that previously lived as hardcoded constants now live in the DB and can be changed by
`admin-master` alone, without a code deploy. Deliberately built as reusable infrastructure, not
a one-off fix — the user named future candidates ("Max Portfolios Allowed," "Max Stocks in a
Portfolio Allowed") without building them yet, and this pass proves the pattern end-to-end with
exactly one real consumer wired up. Kept deliberately distinct from `m_function_master`/"Manage
Functions" (the pre-existing RBAC permission catalog) — a naming collision risk flagged and
resolved early in the requirements conversation.

**Requirements settled in conversation**: only `admin-master` manages properties (confirmed
"System level," not a general-admin capability); a bad value is rejected at save time,
optionally against a min/max range; values are stored as `TEXT` (string now, since a future
`'date'` type is anticipated, not just numeric); a schema-level `effective_timestamp` +
`version` + `is_active` shape is built now even though real future-dated scheduling isn't
(`effective_timestamp` always equals `created_at` today — the column exists purely so
scheduling logic can be added later with zero migration); reads are always live (no caching) —
confirmed acceptable since values change rarely (admin-only writes) and the one consumer wired
up (`saveLastScan`) runs once per completed scan, not a hot path; `property_key` is globally
unique, not scoped per-group (Option B, chosen for flexibility over the discussion's Option A).

**Data model** — migration `027_create_config_properties.sql` adds three new `m_`-prefixed
tables:
- **`m_config_group`** — a free-standing category label (not tied to a specific file/service,
  since Group no longer implies a single owning file once `property_key` and `description`
  carry that information instead). `id`, `name` (unique), `description`, `created_at`/
  `updated_at`.
- **`m_config_property`** — the property *definition*, metadata only, never itself versioned.
  `id`, `group_id` (FK), `property_key` (globally unique, immutable after creation — same
  reasoning as `m_function_master.permission_key`: real code looks it up directly), `name`,
  `description` (now the one place documenting which file/service reads a given property),
  `value_type` (`'integer'`\|`'string'`, app-enforced vocabulary not a DB check, same
  convention as `FunctionStatus`), `min_value`/`max_value` (nullable `TEXT`, so a future
  `'date'` type needs zero schema change; only enforced when `value_type` is numeric),
  `status` (`'active'`\|`'inactive'` — never delete, only status-change, mirroring
  `m_function_master`), `created_at`/`updated_at`.
- **`m_config_property_value`** — append-only value history. `id`, `property_id` (FK,
  cascade), `value` (`TEXT`), `version` (increments per property from 1),
  `effective_timestamp` (always equals `created_at` for now — see above), `is_active` (exactly
  one `true` row per `property_id` at a time, enforced by an **application-level transactional
  flip** — `pool.connect()` → `BEGIN` → flip old row's `is_active` → insert new row → `COMMIT`/
  `ROLLBACK`/`finally release()` — the same shape already used twice in this codebase:
  `roles.service.ts`'s `setUserRole()` and `contrarianFinder.service.ts`'s `saveLastScan()`
  user-tier branch), `changed_by` (nullable FK → `users(id)`, `ON DELETE SET NULL`, same audit
  pattern as `tx_shared_contrarian_run.started_by`), `created_at`. A property can never exist
  with zero value rows — `createProperty()` inserts the definition and its initial value
  transactionally, so every read path can assume "found or not found," never "definition
  exists, no value yet."

The migration also seeds: the `config_properties:manage` `m_function_master` row (**not**
granted to any role by the migration itself, matching migration 021's precedent for
`admin-master` — that role is never migration-seeded); one group ("Data Retention Policies");
one property (`contrarian_finder_admin_history_retention_count`, `integer`, range `1`–`500`);
its initial value row (`60` — unchanged behavior on deploy).

**One deliberate exception to "never hardcode a role name"**: `config_properties:manage` can
only ever be granted to `admin-master`, confirmed explicitly with the user as acceptable since
this is genuinely system-level configuration. `roles.service.ts` gets a small hardcoded
`ADMIN_MASTER_ONLY_PERMISSIONS` set, checked inside `grantPermission()` before the existing
`PERMISSION_REQUIRES` parent-permission check — a role-name lookup (`SELECT name FROM m_roles
WHERE id = $1`, mirroring `setUserRole()`'s own inverse query) throws a new
`RoleNotAllowedForPermissionError` (→ `400`) if the target role isn't literally `'admin-master'`.
The permission-check *mechanism* itself stays fully DB-driven and consistent with the rest of
the app — this is the one specific key that additionally carries an "and only this role" rule,
not a general pattern.

**Backend**: `configProperty.service.ts` (new) — groups CRUD, properties CRUD
(`property_key`/`value_type` immutable after creation), `setPropertyValue()` (the transactional
value-flip write), `listPropertyValueHistory()`, and the two read functions real consumers use:
`getConfigValue(propertyKey)` (live, no cache) and `getConfigInt(propertyKey, fallback)`
(parses/validates, `console.warn`s and returns the caller's fallback — never throws — on a
missing or unparseable row, so a business-critical limit can never silently become
`0`/`NaN`/undefined). New error classes (`InvalidValueTypeError`, `InvalidConfigValueError`,
`DuplicateConfigGroupError`, `DuplicatePropertyKeyError`) mapped to `400`/`409` in
`configProperty.controller.ts`, following the existing `instanceof`-based convention. Every
route (`GET/POST /groups`, `PUT /groups/:id`, `GET/POST /properties`, `PUT /properties/:id`,
`PUT /properties/:id/value`, `GET /properties/:id/history`) gated by a single
`requirePermission('config_properties:manage')` — unlike `m_function_master`, which splits
read/write gating, every operation here is admin-master-only anyway. Mounted in `app.ts` as
`/config-properties`. `contrarianFinder.service.ts`'s previously-hardcoded
`const ADMIN_HISTORY_LIMIT = 60` removed; `saveLastScan()`'s admin-tier branch now calls
`getConfigInt('contrarian_finder_admin_history_retention_count', 60)` before the prune query —
the literal `60` fallback stays in-file too, matching the seeded DB value. 53 new backend
tests (groups/properties CRUD, the transactional value-flip shape, validation for both value
types, `getConfigInt`'s fallback-and-warn behavior, status-code mapping) plus updates to
`roles.service.test.ts`/`roles.controller.test.ts` (the new admin-master-only guard, including
a regression check that granting an unrelated permission never triggers the extra role-name
lookup) and `contrarianFinder.service.test.ts`'s admin-tier `saveLastScan` test (now a 3-call
sequence — config read → insert → prune — plus two new tests for the missing-row and
unparseable-value fallback paths). 542 backend tests total, `tsc`/lint clean.

**Frontend**: `api/configProperties.ts` (new) — TanStack Query hooks mirroring
`portfolioTemplates.ts`'s pattern (`useConfigGroups`, `useCreateConfigGroup`,
`useUpdateConfigGroup`, `useConfigProperties`, `useCreateConfigProperty`,
`useUpdateConfigProperty`, `useSetConfigPropertyValue`, `useConfigPropertyValueHistory`).
`ConfigPropertiesPage.tsx` (new) combines `FunctionsPage.tsx`'s create-form-plus-list pattern
with `PortfolioTemplateApprovalPage.tsx`'s expandable-row-plus-detail pattern: a "create group"
form, a "create property" form (group/type/range/initial value — min/max inputs only shown when
type is `integer`), and a property list where each row expands to a metadata-edit form, a
"set new value" form, and the value-history table. `AdminPage.tsx` gained a `configProperties`
tab, a `canManageConfigProperties` boolean derived from `session?.permissions`, and the same
hidden-not-disabled double-guard (tab visibility + rendered-content check) already used for
every other gated tab. 18 new frontend tests (API hooks + page behavior + the new tab's
visibility gating in `AdminPage.test.tsx`), 290 frontend tests total, `tsc`/lint clean.

**Verified live**: migration applied against the real CockroachDB Cloud dev DB, confirmed via
`SHOW CREATE TABLE` for all three new tables plus the seeded group/property/value rows and the
`config_properties:manage` function row. `config_properties:manage` granted to `admin-master`
directly (same manual-grant precedent as `contrarian_finder:scan_history`), confirmed via query
that no other role holds it.

**Second real consumer — migration `029`, the Admin-Master Fallback API Key model.** The
`user`/`admin`/`user-contra-wokey`-fall-back-to-admin-master's-key logic (Functional
Authorization, above) had `FALLBACK_ELIGIBLE_ROLES` hardcoded as a TS array in
`userSubscription.service.ts`. Converted to a `string`-typed config property,
`api_key_fallback_eligible_roles` (group "API Key Access Policies"), storing role names as a
comma-separated list — the first real use of `value_type: 'string'` since the framework was
built type-agnostic from the start. **What actually motivated this**: not a bug in the existing
three roles, but a new custom role — `user-premium` — that had no FMP/Finnhub key of its own and
had no way to become fallback-eligible short of a code deploy, since the list lived in a TS
constant. Exactly the "business-tunable value that shouldn't need a deploy" case this framework
was built for. Resolution (`getDecryptedKey()`'s fallback branch) now calls the new
`getConfigStringList('api_key_fallback_eligible_roles', fallback)` live on every call, no
caching — same "reads always live" principle as the integer consumer. The role-fetch
(`rolesService.getUserRoles()`) and this config read now run **concurrently** via `Promise.all`
rather than adding a second sequential round-trip to what was already there.

**New `ROLE_LIST_PROPERTY_KEYS` validation**: a bare `string`-typed property has no natural
min/max range check the way `integer` does, so without additional validation
`api_key_fallback_eligible_roles` could be saved as any opaque text, including a typo'd role name
that would silently exclude a role from fallback forever. `configProperty.service.ts` gained a
small `ROLE_LIST_PROPERTY_KEYS` set (currently one entry, same "extend by adding a line" pattern
as `PERMISSION_REQUIRES`) — when a property's key is in that set, `setPropertyValue()` calls
`validateRoleListValue()`, which splits the incoming value on `,`, trims each entry, and confirms
every one names a role that actually exists in `m_roles` (a live `SELECT ... WHERE name = ANY($1)`),
rejecting with `InvalidConfigValueError` (`400`) listing the unknown name(s) otherwise. The new
`getConfigStringList()` read function applies the same trim-and-drop-empty normalization on the
way out, so a defensively-written value round-trips identically to how it was validated at write
time. `getConfigInt()`'s existing "never throws, warns and falls back" contract is mirrored here
too — a missing or empty-after-parsing config row logs a warning and returns the caller's own
fallback array rather than ever leaving `FALLBACK_ELIGIBLE_ROLES` empty/undefined.

### Portfolio Upload — Flex: Footer & Cash Row Markers ✅ Done

**Built 2026-08-25–27** — two follow-on rounds to the original Flex wizard (above), both driven
by real broker export files the user tried mid-testing that broke the original "one clean header
row, then straight data rows" assumption the wizard was designed around.

**Footer marker (migration `028`)**: several exports append a trailing summary/disclaimer block
below the genuine holdings rows — "Totals," "Prices as of [date]," legal boilerplate — that
`flexParser.service.ts` had no way to exclude. Depending on the row's shape, this either broke
parsing outright (non-numeric cells landing in a numeric-mapped column) or, worse, silently
ingested the block as one or more bogus holdings. New optional wizard step: after Inspect Data's
top-5 preview, the user can click any row in a full-file preview grid to mark it — and every row
below it — as the footer; the parser truncates the row set to everything strictly above that
marker before running `buildHoldingsFromMappedRows()`. Persisted as a nullable
`footer_marker_row INT` on `m_portfolio_template_mapping_master`, so once a template is saved, a
later reused upload auto-truncates at the same *relative* row position without re-asking — a
template genuinely captures "this broker's export always has N holdings rows, then a footer,"
not just the column mapping. **Real bug found+fixed live**: manually retyping a bad cell value in
the wizard (a legitimate correction path, not a re-upload) didn't go through the same
row-derivation code as a fresh file parse, so the stored footer-marker index could point past the
edited row count if the edit changed which row was "last." Fixed by re-deriving the marker
position against the *current* in-memory row array on every edit, not against the original
upload's row count captured at file-read time.

**Cash row identifier v1 (migration `030`)**: a second real gap — some brokers export the
portfolio's cash/money-market balance as its own row rather than a value the app's
`tx_cash_positions` table can already receive through a normal field mapping. Without a way to
flag it, that row either got silently dropped (no sensible `Quantity`×`Current Price` combination
existed for it) or worse, miscounted directly into holdings totals. V1 covered exactly one
pattern: click a row to mark it "this is the cash row," then map which column on that row holds
its dollar value — a `cashValueColumn` marker, mirroring the footer marker's click-to-set
interaction. 3 new flat columns on `m_portfolio_template_mapping_master` for this.

**Cash row identifier v2 — JSON redesign (migration `031`)**: continued testing surfaced a second
real cash pattern v1 structurally couldn't express — some exports embed the cash figure *inside*
a labelled text cell (e.g. a "Description" column literally containing
`"CASH & CASH EQUIVALENTS $12,345.67"`) rather than a clean adjacent numeric column. Rather than
bolt a fourth flat column onto the table for this second pattern, replaced all 3 of v1's flat cash
columns with a single `cash_config JSONB` column holding a small discriminated union:
```ts
type CashValueSource =
  | { kind: 'column'; column: string }     // Pattern #1: value lives in its own column
  | { kind: 'embedded'; pattern: string }; // Pattern #2: value is embedded text in the marked cell
type CashConfig = { rowMarker: string; value: CashValueSource } | null;
```
New `extractEmbeddedCashAmt()` (regex-extracts a dollar figure out of free text given the stored
`pattern`) and `coerceCashConfig()` (validates/normalizes a `cash_config` value read back from the
DB) in `flexParser.service.ts`. The wizard's cash step now presents an explicit toggle — "Same
column" (Pattern #1, unchanged UX) vs. "Embedded in another column" (Pattern #2, new) — rather
than inferring which pattern applies. **Real bug found+fixed live**: switching the toggle from
Pattern #1 to Pattern #2 left the preview grid's click-target state defaulted to `'marker'`
instead of auto-advancing to `'value'`, so the user's very next click (intended to pick the cell
holding the embedded value) silently overwrote the already-correct row marker instead of setting
the value target. Fixed by having the "Embedded in another column" option's `onClick` also call
`setCashPickTarget('value')` on entry. **Second bug, same week**: the Inspect Data preview step
never surfaced the detected cash amount at all, so a user proceeding through the wizard had no
confirmation the cash config was actually working before committing — fixed by adding a
"Cash detected: $X" line to that step, sourced from running the same extraction logic
client-side against the preview rows.

Migration `030`'s 3 flat columns never shipped to a real user-facing release before `031`
superseded them the same week — no backfill or dual-write concern, `031`'s migration drops them
outright.

### Portfolio Upload — Flex: Guided Stepper ✅ Done

**Built 2026-08-26–27.** Across the footer-marker and both cash-identifier rounds above, the
wizard had organically grown to 4-plus loosely sequenced *optional* steps ahead of Inspect Data,
each shown/hidden by its own local boolean rather than governed by any single flow. Manual testing
surfaced a real behavioral problem this produced: users learned they could skip straight from
"Map Columns" to "Use This Mapping" without ever scrolling down to actually look at the top-5
preview — which quietly defeats the entire premise the original Flex design rests on ("a template
can only ever be saved once it's been proven against a real, rendered Dashboard from real data,"
per the original Flex build's step-4 rationale) if the human in the loop never looked at the one
intermediate checkpoint meant to catch an obviously-wrong mapping before it reaches the Dashboard.

**Replaced the flat toggle row with a real 6-step stepper**: **Header → Footer → Cash → Map
Columns → Inspect Data → Confirm Mapping**, rendered as one combined bar rather than a stepper
row plus a separate actions row — a left `stageActions` zone (the current step's own
Back/Next/Skip controls, a visually distinct background) and a right stepper zone (`bg-bg-card`,
one indicator per `DISPLAY_STEPS` entry) separated by a visible divider. A `stepStatus()` function
derives each indicator's done/current/upcoming visual state purely from the wizard's existing
state machine — no new state was introduced to drive the stepper itself, it's a derived view over
state that already existed for each step's own logic.

**Scroll-to-review gate, the actual behavioral fix**: "Use This Mapping" now stays disabled until
the user has genuinely scrolled the top-5 preview into view. A `hasSeenPreview` boolean flips true
the first time an `IntersectionObserver` (watching a `previewEndRef` sentinel element placed
immediately after the last preview row) reports that sentinel entering the viewport, plus a
visible remark next to the disabled button explaining why it's disabled. Once triggered,
`hasSeenPreview` stays `true` permanently for that wizard session even if the user scrolls back up
— the gate only needs to confirm the preview was seen once, not that it's currently on-screen,
so it can't be re-triggered into a false "not yet seen" state by ordinary scrolling.

**Test infrastructure**: `ColumnMappingWizard.test.tsx`/`FlexPortfolioPage.test.tsx` needed a
`vi.stubGlobal('IntersectionObserver', ...)` mock, since jsdom (this repo's test DOM) has no real
`IntersectionObserver` implementation — a `vi.fn()` constructor function (not an arrow function,
since arrow functions can't be used with `new`) capturing every registered callback in an array,
plus a `simulatePreviewScrolledIntoView()` test helper that invokes those captured callbacks
wrapped in React Testing Library's `act()` — required because the callback synchronously updates
component state from outside any real DOM event handler, which React Testing Library otherwise
flags as an unwrapped-state-update warning/failure.

### Portfolio Template Governance — Delete, Bound-Portfolios & Unattached Portfolios ✅ Done

**Built 2026-08-27** — a cluster of admin-side template-lifecycle gaps surfaced organically while
manually testing the Flex wizard work above, all scoped to the existing Portfolio Templates admin
tab rather than new top-level UI, following the "admin acts on another user's resource, tightly
scoped" pattern already established twice in this repo (the bound-portfolios pop-up below reuses
it a third time within the same feature).

**Hard-delete a template**: the original Flex design deliberately made templates permanent
("never deleted, only status-changed" — accepted then as a "don't over-build" tradeoff for a
`Rejected` template's cleanup story). Manual testing accumulated enough mistake/throwaway
`Rejected`/`Pending Approval` templates that the user asked for a real delete path. New delete
action restricted to those two statuses only — an `Approved` template that's actually in use by
real portfolios can never be hard-deleted, only rejected going forward (status-changed, same as
before) — and blocked outright, independent of status, if any `tx_portfolios` row currently has
`upload_template_id` pointing at it.

**Bound-portfolios pop-up, resolving the block without a dead end**: rather than surfacing a bare
"can't delete, currently in use" error and leaving the admin to go hunt through Manage
Users/Dashboards for the offending portfolio(s), a blocked delete attempt now opens a pop-up
listing every portfolio still bound to that template (owner email + portfolio name), each with
its own inline delete action — the block resolves from the same screen. **Real bug found+fixed
live**: deleting a bound portfolio from inside this pop-up hit the exact same
`useDeletePortfolio` query-cache race the standalone Dashboard delete flow had already been fixed
for once (see Global 401 Self-Healing Session below for the general shared-hook fix) — the
pop-up's own portfolio list was fetching independently rather than going through the already-fixed
`removeQueries`-based hook, so a just-deleted portfolio could still flash back into the list until
the next full refetch. Fixed by wiring the pop-up onto the same shared `useDeletePortfolio` hook
instead of a bespoke fetch-and-refresh.

**Unattached Flex Portfolios (View + Delete)**: while testing the above, the user found a real
orphaned portfolio in the dev DB — "Charles-Schwab - Complete," stuck at
`flex_template_status = 'Flex-Err'` (created via Flex, then abandoned before either Save Template
or Delete Portfolio, exactly the "needs attention" state the original design anticipated) — with
no UI anywhere surfacing that it existed; the original design's own caveat ("a web app can't
literally force a user to stay on a page and choose... left in an explicit error/needs-attention
state") had never been paired with anything that actually *showed* that state to anyone. **Per the
user's explicit placement instruction** — inside the existing Admin Module → Portfolio Templates
tab, not an independent menu item — new `listUnattachedFlexPortfolios()`/
`deleteUnattachedFlexPortfolio()` in `portfolio.service.ts`, scoped strictly to
`flex_template_status = 'Flex-Err'` (a resolved `'Flex'` portfolio or any Legacy portfolio is
never touched by either function, by construction of the `WHERE` clause, not by an extra
application-level check). New `GET`/`DELETE /portfolio-templates/unattached-portfolios(/:portfolioId)`
routes, gated by the same `portfolio_template:manage_status` permission already governing the rest
of that tab — no new permission needed, since this is squarely template-governance work, not a
new capability. New `UnattachedFlexPortfoliosSection` component in
`PortfolioTemplateApprovalPage.tsx`. **Live-verified**: the real orphaned Charles-Schwab
portfolio appeared in the new section and was cleanly deleted; confirmed via a direct row check
that its `tx_holdings`/`tx_uploads`/`tx_portfolio_action_hist` children cascade-deleted with it,
same as any other portfolio deletion.

### Header Persona Badge ✅ Done

**Built 2026-08-27** — a small usability gap noticed while the user juggled multiple test
accounts across different roles during manual RBAC/Flex QA: nothing in the header confirmed which
account/role a given browser session was actually authenticated as, short of opening Admin →
Manage Users or inspecting `GET /auth/me` directly. New `UserPersonaBadge.tsx` — an
initials-seal badge (`data-testid="user-persona-badge"`) rendered in both `TabShell.tsx`'s and
`AdminPage.tsx`'s headers, with a native `title` attribute tooltip showing the full email and
role(s) on hover — no new dependency for a custom tooltip component, since the browser's own
title-attribute tooltip was judged sufficient for this use case. Purely derived from the
already-fetched `useSession()` data; no new migration, endpoint, or backend change of any kind.

### Global 401 Self-Healing Session ✅ Done

**Built 2026-08-27** — root-caused a recurring "the app looks like the backend is down" report
that turned out to be entirely client-side, not an infra issue (all three services — frontend,
backend, `analysis-service` — were confirmed healthy throughout via direct port/health checks
each time this was investigated). `useSession()` was configured with `staleTime: Infinity`, so
once the httpOnly `auth_token` cookie went stale for any reason (natural JWT expiry, or a backend
restart during local dev rotating the signing secret and invalidating every existing token), the
frontend kept trusting its cached "logged in" query state indefinitely and let every subsequent
authenticated call fail with an uncaught `401` instead of ever re-prompting login. First surfaced
indirectly, as a question about whether logging into two different roles from the same browser
tab was supported — it isn't (the `auth_token` cookie is scoped per-origin, not per-tab, so a
second login in another tab silently switches identity for both) — but chasing that question is
what surfaced the real underlying staleness bug.

**Fix — a single global choke point, not per-page handling.** New `frontend/src/lib/
queryClient.ts` exports: `SESSION_EXPIRED_STORAGE_KEY` and `clearSession(client: QueryClient,
options: { markExpired?: boolean } = {})` — clears the cached session/portfolio/etc. query state
off the passed-in `QueryClient` instance, and, when `markExpired` is set, drops a
`sessionStorage` flag for the very next page load to notice. `frontend/src/api/client.ts`'s
`apiFetch` — the one function every API call in the frontend already funnels through — now calls
`clearSession(queryClient, { markExpired: true })` on *any* `401` response from *any* call site,
before throwing, rather than requiring every page to implement its own 401 handling.
`useLogout` was refactored to reuse the same `clearSession()` (without `markExpired`, since an
intentional logout isn't a "session ended unexpectedly" event) for the ordinary logout path,
rather than keeping a separate, slightly different clearing routine. `LoginPage.tsx` checks and
clears the `sessionStorage` flag on mount and shows a "Your session ended, please log back in"
banner (`data-testid="login-session-expired"`) when it was set.

**Real bug found+fixed during design, not after**: the first version of `clearSession` closed
over the app's singleton `queryClient` import directly rather than taking one as a parameter —
this broke `useLogout`'s pre-existing test, which constructs its own local `QueryClient` instance
for isolation (never the app's real singleton). Fixed by making `clearSession` take the
`QueryClient` as an explicit parameter, so every caller — real app code and tests alike — always
passes the specific instance it actually means, rather than the function silently assuming which
one is "the" client.

**Also fixed the same day, found during the same investigation**: a `useDeletePortfolio` `404`
console error on ordinary delete — a blanket `invalidateQueries(['portfolios'])` after a
successful delete was refetching the *just-deleted* portfolio's own detail query before the
caller's own state update had a chance to navigate the user away from it, producing a real (if
harmless) `404` in the console on every delete. Fixed by switching to
`queryClient.removeQueries({ queryKey: ['portfolios', id] })` for the specific deleted portfolio
(no refetch possible — the query is gone, not just marked stale) plus an `exact`-scoped
`invalidateQueries({ queryKey: ['portfolios'] })` for the list query only. This is the same
shared hook later reused by the bound-portfolios pop-up's own delete action above, closing that
race in a second call site for free.

### "Login-as" Impersonation ✅ Done

**Built 2026-08-28**, `/plan`-approved following a same-session design discussion the user opened
with a direct question — "Heavy Lift or OK Lift?" — for an admin tool to view the app exactly as
a specific user sees it, without their password, as a non-intrusive way to reproduce and
troubleshoot role-specific issues during the ongoing multi-role rollout. Assessed as an OK lift:
this codebase already had JWT/httpOnly-cookie auth, DB-backed RBAC permissions, an existing admin
user list endpoint, and — from this same session's bound-portfolios/unattached-portfolios work
directly above — the exact "admin acts regarding another user's identity/resource, tightly
scoped" pattern this needs, just applied to a login session instead of a portfolio row. Per the
user's explicit direction, the permission is **admin-master-only and granted via direct SQL
only** — never through the Admin Console's Manage Permission screen — the same deliberate
backend-only rollout precedent already used for `config_properties:manage`/
`contrarian_finder:scan_history`.

**Auth mechanism — a dual-identity JWT, not a second session store.**
`auth.service.ts`'s `TokenPayload` gains an optional `impersonatedBy` (the admin's own user id,
present only during an impersonation session):
```ts
export interface TokenPayload {
  userId: string;
  impersonatedBy?: string;
}
export function signToken(
  userId: string,
  options?: { impersonatedBy?: string; expiresIn?: string },
): string { ... }
```
`requireAuth.ts` populates `req.user = impersonatedBy ? { id: userId, impersonatedBy } : { id:
userId }` straight from the verified token — never re-derived from a lookup — and
`types/express.d.ts`'s `Request.user` carries the same optional field. One cookie, one token,
both identities always recoverable from it; no second cookie or session-store table needed.
**Deliberately shorter expiry while impersonating** — new `env.impersonationExpiresIn` (default
`1h`, vs. the normal 7-day `JWT_EXPIRES_IN`) — a tighter blast radius for a session that's
elevated-but-borrowed. When it lapses, the Global 401 Self-Healing Session work directly above
already handles it gracefully with zero new plumbing — a genuine same-session synergy, not a
coincidence: the impersonation design was written with that existing mechanism in mind.

**New `impersonation.service.ts`**:
- `startImpersonation(adminId, targetUserId)` — `404`s (`TargetUserNotFoundError`) if the target
  doesn't exist; blocks with `403` (`CannotImpersonateAdminError`) if the target holds *any*
  admin-console permission (`roles:manage`/`permissions:manage`/`users:manage_roles`/
  `functions:manage` — the exact same set `frontend/src/api/auth.ts`'s `hasAdminConsoleAccess`
  already checks, mirrored backend-side so the two can never silently drift) — impersonating
  another admin is a privilege-escalation path dressed as a support tool, blocked unconditionally,
  not just discouraged in the UI. Inserts an audit row, returns the target's `{ id, email }`.
- `endImpersonation(adminId, targetUserId)` — stamps `ended_at = now()` on the matching open audit
  row.

**New migration `032`**: an `m_function_master` row for `users:impersonate` — **not** granted to
any role by the migration itself, matching the `config_properties:manage`/
`contrarian_finder:scan_history` precedent exactly (grant to `admin-master` is a separate, direct
`INSERT INTO m_role_permissions` run manually against the DB, never through the Admin Console).
New `user_evt_impersonation_log` table (the `user_evt_` bucket — per-user event data, same
category as `user_evt_usage`): `id`, `admin_user_id` FK, `target_user_id` FK, `started_at`,
`ended_at` nullable, `WITH (ttl_expire_after = '180 days')` — deliberately longer than
usage-tracking's own TTLs, since this is a security audit trail worth retaining longer than
ordinary usage telemetry. `ended_at` stays `null` if a session simply expires or is abandoned
rather than explicitly ended via "Return to my account" — accepted as how most audit systems
handle an ungraceful end, not treated as a gap needing a background sweeper.
`roles.service.ts`'s `ADMIN_MASTER_ONLY_PERMISSIONS` set gains `'users:impersonate'` — the actual
enforcement point, same mechanism `config_properties:manage` already established.

**Auth controller — two new handlers**: `impersonate` (`requireAuth` +
`requirePermission('users:impersonate')`) rejects nested impersonation with `409` if
`req.user.impersonatedBy` is already set — no impersonating from within an impersonation session,
always return to your own account first — otherwise calls `startImpersonation`, signs a new
short-lived token for the target with `impersonatedBy: req.user.id`, sets the cookie, and responds
with the same session shape as `/auth/me`. `stopImpersonating` (`requireAuth` only — if you're
holding a valid impersonation token, you're always allowed to end it, no separate permission
gate) `400`s if `req.user.impersonatedBy` is unset, otherwise ends the audit row and signs a fresh
normal-length token for the *original* admin identity. `GET /auth/me` gains one new field,
`impersonating: boolean` (`!!req.user.impersonatedBy`) — everything else in that response
(`email`/`roles`/`permissions`) already correctly reflects "whoever the token's primary `userId`
currently is," impersonating or not, with no extra logic needed.

**Frontend**: `User.impersonating: boolean`; new `switchIdentity(queryClient, user)` helper
(`queryClient.clear()` — every cached query, portfolios/roles/everything, belongs to the identity
being left — followed by a synchronous `setQueryData(['session'], user)`, avoiding a flash of
"logged out" the same way `useLogin`/`useSignup` already do). **Deliberately no
`clearSession`-style deferred-clear race guard here** — unlike the logout/expiry case, there's no
window to protect: the new cookie is already valid by the instant `switchIdentity` runs, so any
still-mounted query observer's immediate refetch (e.g. the Dashboard's `usePortfolios()`) just
correctly returns the *new* identity's data rather than erroring against a cookie that's already
gone. New `LoginAsModal.tsx` reuses the *existing* `useUsersWithRoles()`
(`GET /users`, already gated by `users:manage_roles` — confirmed `admin-master` already holds
that permission before deciding not to build a second, near-duplicate user-list endpoint) —
search/filter, pick a user, an explicit confirm step, and a failed-attempt path that surfaces the
backend's own error message inline rather than closing the modal. New
`ImpersonationBanner.tsx` (`data-testid="impersonation-banner"`), rendered in both
`TabShell.tsx` and `AdminPage.tsx` whenever `session.impersonating === true` — "You are viewing as
{email}." plus a "Return to my account" button (`data-testid="return-to-my-account"`) that calls
`useStopImpersonating()` then navigates back to `/admin`. `AdminPage.tsx` gains a "Login as User"
header trigger, rendered only when `session.permissions.includes('users:impersonate')` — hidden
entirely (not disabled) for every other admin, the same permission-gating pattern already used
throughout that page's header controls.

**Tests**: new `impersonation.service.test.ts` (4 tests — succeeds for an ordinary user, blocks a
target holding any admin-console permission, `404`s a nonexistent target, `endImpersonation`
stamps `ended_at`); extended `auth.controller.test.ts` (`403` without the permission, `409` if
already impersonating, `200` sets a new cookie for the target on `/auth/impersonate`; `400` if not
impersonating, `200` restores the admin's own session on `/auth/stop-impersonating`; `GET
/auth/me` returns `impersonating: true` mid-impersonation); new `LoginAsModal.test.tsx` (4 tests
— lists users, search filters by email, requires the confirm step before calling
`POST /auth/impersonate` with the right id, surfaces a failed attempt's error without closing);
new `ImpersonationBanner.test.tsx` (3 tests — hidden when not impersonating, shows the right
email when impersonating, "Return to my account" calls `POST /auth/stop-impersonating` and
navigates to `/admin`); extended `AdminPage.test.tsx` (2 new tests for the header trigger's
permission gating); `UserPersonaBadge.test.tsx` updated for the new `impersonating` field on the
test `User` fixture (typecheck fallout from the interface change, not a behavior change).
`tsc`/lint clean both sides.

**Live verification — closed 2026-09-12.** Every layer above was already unit/integration-tested
and `tsc`/lint-clean; the plan's own verification section called for a live, two-real-account
walkthrough, which has now been run: admin-master `subrataroygcp@gmail.com` impersonated plain
user `Joinbb@gmail.com` from the actual app, confirming the banner and Dashboard genuinely reflect
the target's real data (not a cached admin view) and that "Return to my account" cleanly restores
the admin-master session. The one sub-check needing DB access rather than the browser — confirming
`user_evt_impersonation_log` gets a non-null `ended_at` after returning — was confirmed by a direct
query against the real dev DB: the session's row shows `ended_at` populated ~14 seconds after
`started_at`. No longer listed in Section 2.

### Flex Wizard — Progress-Bar Stepper Redesign ✅ Done

**Built 2026-08-29** — a pure visual-design pass, prompted by live feedback: the guided stepper's
(above) "current step" indicator reused the exact same `bg-accent`/`text-white` solid-pill styling
as the wizard's own Next/Skip buttons, so a user could reasonably read it as another clickable
button rather than a progress indicator. Redesigned into a genuine numbered-circle track — done
steps render as filled green circles with a checkmark and a green connecting line to the next;
the current step is an **accent-outlined, not solid-filled**, circle with a bold accent label
underneath; upcoming steps are plain gray-outlined circles with muted labels — deliberately never
reusing the buttons' solid-fill treatment for any step state, so the two element types stay
visually distinct at a glance.

Two secondary text-color fixes landed in the same pass, from the same feedback: "Confirm the
header row to continue" (shown in place of the Next button until the header row is confirmed) was
plain muted gray, easy to miss as a real blocking condition — now bold `text-warning` (amber), a
distinct "action needed" register from both ordinary secondary text and the buttons' own blue. The
Header/Footer/Cash stage's own instructional paragraphs ("Click the cell where...") were also
plain muted gray, indistinguishable from dozens of other secondary captions throughout the app —
recolored to a soft `text-accent/80` (normal font weight, unchanged) so guidance text reads as its
own category rather than blending in.

No `data-testid`/`data-state` attributes changed anywhere in this pass, so the existing
`ColumnMappingWizard.test.tsx` suite needed no updates — confirmed via a full test run before and
after. Verified visually via the existing component tests' rendered output plus a manual review of
the new class names against the app's own `index.css` token palette (no new colors introduced —
`text-warning`/`text-accent`/`text-success`/`text-border` are all pre-existing tokens).

### Self-Registration, Password Policy & Security-Question Recovery ✅ Done

**Built 2026-08-29–30**, `/plan`-approved, across three rounds — the core feature fully scoped and
confirmed in conversation first (password-complexity rules, the security-question mechanism, and
the exact "how many new DB tables" question the user asked directly, answered as 3 before any code
was written), then two follow-on refinements requested after live use. Closes a real, previously-
unaddressed gap: until now, only an admin could rewrite a user's password (via Manage Users), and
public signup (`POST /auth/signup`) was a bare email + 8-character-password form that immediately
granted an active `user` account with no further verification.

**Scope decision, settled in conversation before planning**: Forgot Password is **security-
question-based, not email-based** — this repo has no email-sending capability at all (confirmed
absent when this was first discussed as a hypothetical "what would email-based reset need"
question), and building one would have meant provisioning a whole new external service. Security
questions sidestep that dependency entirely while still providing genuine identity verification.

**New DB schema** — 3 new tables (as directly confirmed with the user before implementation) plus
one non-table change:
- **Migration `033`** — `users.first_name`/`last_name` (nullable `VARCHAR(50)`), needed for the
  password policy's own name-substring rule to have anything to check against. Nullable so
  existing rows and the admin-created-account path (`users.service.ts`'s `createUserAccount`,
  which still doesn't collect a name) are unaffected — that rule just silently doesn't apply when
  these are null, same graceful-degradation precedent as `configProperty.service.ts`'s
  `getConfigInt()` missing-value fallback.
- **Migration `034`** — `m_security_question` (the 15-question master catalog, `m_`-prefixed as
  static/admin-seeded reference data, same bucket as `m_function_master`) and
  `users_security_answers` (unprefixed, account-child assignment data, same bucket as
  `users_roles`/`users_subscriptions` — `UNIQUE (user_id, question_id)`, `answer_hash` always
  bcrypt ciphertext).
- **Migration `035`** — `user_evt_password_history` (`user_evt_`-prefixed per-user append log,
  same bucket as `user_evt_usage`/`user_evt_impersonation_log`, but deliberately **no TTL** —
  unlike usage/audit logs, "last 5" must survive indefinitely per account rather than expire on a
  fixed window; pruned to the 5 most-recent rows per user on every insert instead, same
  insert-then-prune shape as `contrarianFinder.service.ts`'s admin-tier scan history).

**The 15 security questions** were drafted by the assistant in the same style as 4 examples the
user provided (`Your father's middle name`, etc.), then the user edited 3 of them in review before
they were finalized and seeded via migration `034` — see `backend/src/db/SCHEMA.md` for the full
list.

**Password policy** (`backend/src/utils/passwordPolicy.ts`, the sole enforcement authority — every
password-accepting endpoint calls it, nothing duplicates the logic inline) — 7 rules, negotiated
one at a time in conversation before any code existed:
1. 15–25 characters
2. ≥1 uppercase letter
3. ≥1 number
4. ≥1 special character — the exact allowed set (`! @ # $ % ^ & * ( ) _ - + = ? .`) was proposed
   by the assistant and confirmed by the user, since the original request didn't name specific
   characters
5. Doesn't contain the user's first or last name (whole-name substring, case-insensitive) — no
   minimum-length floor, since matching the *whole* name however short is what was asked
6. Doesn't contain 5+ consecutive characters that also appear consecutively in the email's
   local-part (before `@`), case-insensitive — the "5+" floor and "local-part only" scope were
   both explicit user decisions (a literal "any substring" reading would reject almost every
   password via chance overlap)
7. *(server-only, can't be checked while typing — needs a DB round-trip)* Isn't a repeat of any of
   the last 5 passwords

Mirrored client-side in `frontend/src/lib/passwordPolicy.ts` for live-typing feedback — two
independently hand-maintained copies, same precedent this codebase already follows elsewhere (no
shared-schema mechanism exists between frontend and backend here). `PasswordRequirementsChecklist
.tsx` renders rules 1–6 as a live ✓ checklist and rule 7 as static text, shared by three separate
flows (Registration, Change Password, Forgot Password's final step) rather than three copies of
the same UI.

**Registration flow**: `SignupPage.tsx` rewritten into "Register New User" — email, first/last
name, password (+ confirm), and answers to the user's own choice of 5 of the 15 security questions
(see "Round 2"/"Round 3" below for how the question-selection UX and count evolved). The account is
created with
`status: 'pending'` — this value already existed in `users.status`'s enum from the RBAC work, so no
schema change was needed for the status itself — and, deliberately, **no role is assigned**
(`rolesService.setUserRole()` is not called at all for self-registration, removing the old
signup's automatic `user`-role grant). `auth.service.ts`'s `login()` gate changed from
`status !== 'active'` to only blocking `'deactivated'`/`'cancelled'` — `'pending'` now logs in
successfully, since the requirement was explicit that a pending user "can login... but will only
see a banner," not that they're locked out of authenticating entirely. New full-screen
`PendingReviewPage.tsx` ("Thanks for Registering. Your Registration Request is under Review...");
`ProtectedRoute.tsx` renders it in place of `<Outlet />` for any `status === 'pending'` session,
applied once at the routing layer so it covers every protected route uniformly rather than needing
a per-page check.

**Forgot Password — 3 stateless endpoints**, each hands a short-lived signed token to the next
step rather than persisting a reset-session row (a deliberate choice, confirmed with the user
against the alternative of a 4th DB table): `POST /auth/forgot-password/start` (email → 404 if
unknown or no saved answers, else 3 of the account's 5 saved questions chosen at random +
a `password-reset-challenge`-purpose JWT carrying exactly which 3 question ids were offered) →
`POST /auth/forgot-password/verify` (the 3 answers; a `purpose` claim on the token means a
challenge token can never be replayed as a reset token or vice versa; any single wrong answer
produces the same generic rejection as all of them being wrong, never revealing which failed) →
`POST /auth/forgot-password/reset` (a `password-reset`-purpose token + new password, same policy +
history checks as everywhere else). `GET /auth/security-questions` (public) and
`POST /auth/change-password` (`requireAuth`, current + new password) round out the new `/auth`
surface — all mounted under the router's existing `rateLimiters` wrapping, no new rate-limit
wiring needed.

**Round 2 — two follow-on requests after live use, both scoped and built the same way**:
1. *"Make the 15 questions selectable by the user for the 7 he wants to set."* The registration
   form originally called `GET /auth/security-questions/random`, which server-side-shuffled and
   handed back a random subset. Renamed to `GET /auth/security-questions` (no more randomness
   there — it returns all 15) and rebuilt the registration UI around a new
   `SecurityQuestionPicker.tsx`. First built as a flat checkbox list (all 15 shown, the user checks
   any N, an (N+1)th selection blocked once N are checked, each checked question revealing its own
   answer input inline) — then, per explicit live feedback that a checkbox list "is not a good
   idea," redesigned into fixed **"Question N" dropdown slots**: slot 1 offers all 15 questions,
   each later slot's dropdown options exclude whatever's already picked in a *different* slot (a
   slot's own current pick stays selectable, so switching back to it remains possible), and an
   answer input only appears under a slot once it has picked a question. `securityQuestion
   .service.ts`'s `saveUserAnswers()` needed no behavior change for either UI — it already
   validated "exactly N distinct, real, active question ids," never against a server-tracked "what
   was offered" (there never was one, by design — the GET endpoint is stateless), so accepting
   user-chosen ids instead of server-random ones was already safe.
2. *"We'd also need to set the Password Reset Q&A inside the application after login, from the
   user icon."* New `GET /auth/security-questions/mine` (which questions, id+text only — never
   the answers — this account currently has saved) and `PUT /auth/security-questions`
   (`{ currentPassword, securityAnswers[N] }`, current-password-confirmed, always a **full
   replace** — `securityQuestion.service.ts`'s new `replaceUserAnswers()` deletes the existing set
   and inserts the new one transactionally; since answers are one-way hashed there's no way to
   "keep" an existing one silently, even a re-picked question needs its answer retyped). New
   `ManageSecurityQuestionsPage.tsx` reuses the same `SecurityQuestionPicker.tsx`, pre-filling
   whichever questions are already saved into the first slots via the `/mine` read. This is also,
   incidentally, how an admin-created account — which never collects any Q&A at creation — gets to
   set them up for the first time; no separate "create" code path was needed since a `DELETE`
   against zero existing rows is simply a no-op.

   Reaching this screen required a small header restructure, confirmed via an explicit two-option
   choice put to the user (turn the user-icon badge into a dropdown vs. add a second standalone
   link): `UserPersonaBadge.tsx` is now a clickable dropdown trigger (backdrop-click-to-close, same
   pattern already established by `TabShell.tsx`'s API Keys modal) holding both "Change Password"
   and "Manage Security Questions" — the old standalone "Change Password" header link was removed
   from both `TabShell.tsx` and `AdminPage.tsx`, consolidated into this one menu.

**Round 2 also fixed a live-reported UX bug**: *"if no char has been entered none of the Gate
Indicators should be ON... they should show up only after 4 or more characters."* The checklist's
name/email rules use negated logic ("doesn't contain X"), so an empty password trivially read as
satisfying them (an empty string never "contains" anything). Fixed with a
`MIN_CHARS_BEFORE_GATING = 4` floor in the frontend-only `passwordPolicy.ts`: below 4 characters,
every rule (not just name/email — applied uniformly) reads as not-yet-passed, regardless of what
its individual check would say. Display-only; `allPasswordRulesPass()`'s real submit-gating
behavior is unaffected, since any password long enough to actually pass rule 1 (15+ characters) is
already well past the 4-character floor.

**Round 3 — question count reduced from 7 to 5**, live-reported the same day: *"Setting up 7
Questions is a little exhausting.. Lets reduce it to 5 Question & Answer and Password Reset will
still continue to pick 3 random Questions from the 5 Q&A setup."* A pure count change, not a schema
change — `securityQuestion.service.ts`'s `saveUserAnswers()`/`replaceUserAnswers()`/
`getRandomChallengeQuestions()` were already generic on an explicit count parameter, so nothing in
the service layer moved. Two backend constants (`auth.controller.ts`'s
`REGISTRATION_QUESTION_COUNT` 7→5 and `CHALLENGE_QUESTION_COUNT` 4→3) and two frontend constants
(`SignupPage.tsx`/`ManageSecurityQuestionsPage.tsx`'s `REQUIRED_QUESTION_COUNT` 7→5) drive the new
counts everywhere — `SecurityQuestionPicker.tsx` itself needed no change at all, since it was
already fully generic on a `requiredCount` prop from the Round 2 redesign. All affected
comments/tests updated to match (test fixtures/fixtures-lengths, not test *behavior*). Verified
live against the real dev DB with a throwaway account: a 5-answer signup succeeds, a 6-answer
signup is rejected `400` with the updated `"Exactly 5 security question answers are required."`
message, and a `POST /auth/forgot-password/start` call against that account returns exactly 3
randomly-chosen questions.

**Two real bugs found and fixed during this build**:
1. The special-character regex's character-class construction escaped every regex-metacharacter
   *except* `-`, which — unescaped inside `[...]` — creates a range (`_-+` parses as "everything
   from `_` through `+`" in ASCII, an unintended and essentially-random accept set). This crashed
   the entire `auth.controller.test.ts` suite at import time with `SyntaxError: Invalid regular
   expression`, caught immediately by the very first test run, not by `tsc` (a runtime `RegExp`
   construction error, not a type error). Fixed by including `-` in the escape set.
2. **The frontend's own typecheck command had been a silent no-op for this entire feature's build,
   and possibly longer.** `npx tsc --noEmit -p tsconfig.json` — the command used throughout this
   session — checks nothing against this project's `references`-based root `tsconfig.json`
   (`{ "files": [], "references": [...] }`); `-p` alone doesn't build referenced projects, only
   `-b` does. The correct command, matching `package.json`'s own `"typecheck": "tsc -b --noEmit"`
   script, is `npx tsc -b --noEmit`. Running it for real (prompted by writing this feature's own
   tests) surfaced 3 genuine, previously-undetected compile errors: two test fixtures
   (`UserPersonaBadge.test.tsx`, `ImpersonationBanner.test.tsx`) missing the newer `status`/
   `firstName`/`lastName` fields on their `User` object literals, and one stale `useSignup` test
   call in `auth.test.tsx` using the old two-field signup shape. All three fixed immediately.
   Runtime tests (Vitest, which transforms via esbuild/babel rather than depending on `tsc`) were
   never affected by this gap — it was a compile-check-only blind spot, not a functional one — but
   it means any prior "tsc clean" claim made against this specific invocation in this repo's
   history should be treated with appropriate skepticism; the correct command is used from this
   point forward.

**Test counts**: 678 backend tests (up from 664 before this feature — `passwordPolicy.test.ts`,
`passwordHistory.service.test.ts`, `securityQuestion.service.test.ts` new, `auth.controller
.test.ts`/`auth.service.test.ts` extended), 398 frontend tests (up from 373 —
`PasswordRequirementsChecklist.test.tsx`, `SecurityQuestionPicker.test.tsx`, `ManageSecurity
QuestionsPage.test.tsx`, `PendingReviewPage.test.tsx`, `ChangePasswordPage.test.tsx`,
`ForgotPasswordPage.test.tsx`, `ProtectedRoute.test.tsx`, `frontend/src/lib/passwordPolicy
.test.ts` all new, `SignupPage.test.tsx`/`UserPersonaBadge.test.tsx` rewritten/extended). `tsc`
(the corrected command)/lint clean on both sides.

**Verified live across all three rounds, against the real dev database, throwaway accounts cleaned
up (cascade-delete confirmed) after each**:
- *Core flow*: registered a real account → confirmed `status: 'pending'`, `roles: []` → the exact
  same session cookie, with no re-login, showed `status: 'active'` plus real resolved permissions
  immediately after the DB-level equivalent of an admin's Manage-Users approval step → full Forgot
  Password round trip (a deliberately wrong answer generically rejected; all correct answers →
  reset token → new password → successful login) → attempting to reuse a password from history
  correctly rejected, a genuinely new one accepted.
- *Round 2*: registered with a deliberately scattered (non-sequential, e.g. every other question)
  selection to prove genuine free choice works end-to-end, confirmed `GET .../mine` matched
  exactly → replaced the entire set via `PUT /auth/security-questions` with completely different
  questions → confirmed `GET .../mine` reflected only the new set → confirmed Forgot Password's
  next challenge drew its questions exclusively from the new set, never the deleted one.
- *Round 3*: registered a throwaway account with exactly 5 answers (succeeded), confirmed a
  6-answer signup attempt is rejected `400`, and confirmed `POST /auth/forgot-password/start`
  against that account returns exactly 3 randomly-chosen questions from its 5 saved ones.

**Known gaps, not yet closed, named explicitly rather than silently accepted**: no email-based
recovery path exists at all (by design — but worth remembering as a real limitation if a user ever
loses access to both their password and their memory of their own security-question answers, with
no admin-recoverable fallback beyond a full admin-driven password reset via Manage Users); no
rate-limiting/lockout specific to repeated `forgot-password/verify` attempts beyond the existing
generic per-IP `rateLimiters` already wrapping all of `/auth`; `forgot-password/start` is not
anti-enumeration-safe (a plain `404` on an unknown email reveals account existence) — a deliberate
simplicity tradeoff, consistent with this app's own pre-existing precedent of not hiding account
existence universally (e.g. signup's `409` on a duplicate email already does the same).

**Real bug found+fixed 2026-08-31, live-reported**: entering a wrong current password on Change
Password (or Manage Security Questions) immediately logged the user out with a "Your session
ended" message, which the user correctly identified as a bug rather than intended behavior. Root
cause: `changePassword`/`updateSecurityQuestions` returned `401` for "current password is
incorrect" — a validation failure on an otherwise-perfectly-valid, still-authenticated session —
which collided with `apiFetch`'s Global 401 Self-Healing Session rule (above) that treats *any*
`401`, from *any* endpoint, as proof the session token itself is invalid, and force-logs the user
out. While auditing every `401` in `auth.controller.ts` for the same class of bug, three more
were found in Forgot Password (`verify`'s invalid-challenge-token and wrong-answers cases,
`reset`'s invalid-reset-token case) — all public/logged-out endpoints, so the immediate symptom
was milder, but the same mislabeled `401` could still prime a spurious "session ended" banner for
whoever logged in normally right after. All five changed to `400`; `requireAuth`'s own genuine
session-invalid `401`s are untouched. A new regression test was added to `client.test.ts`
(`apiFetch - global 401 handling`) that exercises the real `apiFetch`, not a mock of it — the
existing per-page tests (`ChangePasswordPage.test.tsx` etc.) all mock `apiFetch` itself, which is
exactly why the original bug shipped without being caught: the interceptor that actually causes
the bug never ran in those tests at all. Verified live: a wrong current password now returns `400`
and a follow-up `GET /auth/me` on the same cookie confirms the session is still valid.

---

## Contrarian Finder — Run History (view archived runs) ✅ Done

**Built 2026-08-31**, `/plan`-approved after a two-turn design conversation held entirely before
any code was written: first a feasibility analysis (confirming `tx_shared_contrarian_run` already
stored everything needed — full `params`+`results` JSONB per completed scan, up to a
Config-Properties-driven admin-tier retention cap, currently 30 — and that the only read path,
`GET /contrarian-finder/last-scan`, always returned just the single newest row with no way to
browse older ones), then a full UI/UX design proposal (a right-side drawer + a non-destructive
"archived run" viewing mode, explicitly *not* a silent state swap, modal, or separate route — see
rationale below) which the user approved with one addition: **the feature itself must be a gated
Admin-Console Function**, invisible until an Admin or Admin-Master explicitly grants it to a role.

**Design rationale, as proposed and approved** (why a drawer, not the alternatives): a dropdown
that silently swapped the live view for an old run was rejected as the same category of bug just
fixed above (401-triggered logout) — the user would have no reliable way to tell "is this live or
archived" without checking a timestamp. A full separate route was rejected as too heavy — it would
lose the live page's own in-progress state (threshold, Advanced panel, active tab) for what's
often a quick glance at an old run. A centered modal was rejected because it occludes the live
controls entirely, and browsing history while still being able to see (or start) a live scan was
the explicit point of "without disturbing the current default view."

**Gated Function, zero default grants** — migration `036` inserts one `m_function_master` row for
`contrarian_finder:view_history` and nothing else, precedented by migrations `027`/`032`
(`config_properties:manage`/`users:impersonate`, both also zero-default-grant on creation). Unlike
those two, this permission is **not** added to `roles.service.ts`'s `ADMIN_MASTER_ONLY_PERMISSIONS`
set — the user's own explicit phrasing was "Admin **or** Admin-Master," i.e. the normal,
unrestricted grant path (any role holding `permissions:manage` can grant it to any role), not an
admin-master-exclusive one. Because `RolePermissionsPage.tsx` sources its Manage Permission
checklist live from `GET /functions` (confirmed by reading the component, not assumed), the new
Function appeared there automatically the moment the migration ran — zero admin-console frontend
changes were needed for the grant mechanism itself.

**Backend** — two new `contrarianFinder.service.ts` functions, both tier-agnostic (mirroring
`getLastScan()`'s own established "viewing ignores `run_tier` — tier is a retention/storage
concept only" philosophy, rather than inventing a second rule for history specifically):
- `listRunHistory()` — `SELECT id, completed_at, universe_size, scanned, params ... ORDER BY
  completed_at DESC`, **deliberately excluding `results`** (measured live at ~150KB/row average)
  to keep the list call cheap regardless of retention-cap size; no pagination yet, an accepted MVP
  simplification at today's row counts.
- `getRunById(id)` — the same shape `getLastScan()` already returns, keyed by `id` instead of
  "most recent," so both can render through identical frontend components.

New `GET /contrarian-finder/run-history` / `GET /contrarian-finder/run-history/:id`, both gated by
`requirePermission('contrarian_finder:view_history')` — the actual enforcement (a missing
permission 403s at the route level regardless of what the frontend does or doesn't render), same
backend-primary/frontend-UX split already established for `contrarian_finder:scan`.

**Frontend** — new `ContrarianRunHistoryDrawer.tsx`, a right-side slide-over (same
backdrop-click-to-close mechanics as every other overlay in this app, just positioned right-0/
h-full instead of centered) listing every stored run newest-first with the same "vocabulary" as
the page's existing "Last scan used" caption (threshold, scan window, quality preset, scanned
count, timestamp via the existing `formatAsOf()` helper — no new relative-time formatter
introduced, staying consistent with the app's one existing precedent rather than adding a second).
`ContrarianFinderPage.tsx` gained a genuinely separate `archivedRunId` state, fed through a new
`useRunHistoryDetail()` hook — selecting an archived run **never** writes into `scan.data`,
`sessionStorage`, or the TanStack cache slot the live view owns, which is what makes "without
disturbing the current default view" true at the state-management level, not just visually. An
amber banner ("📁 Viewing an archived run from … [← Back to current run]") replaces the "Last scan
used" caption while archive mode is active; the existing drop-threshold filter and Candidates/
Strength List tabs keep working unmodified against the archived data, since both were already pure
client-side derivations decoupled from where `results` came from. Starting a new scan, or clicking
"Back to current run," both immediately clear `archivedRunId` back to `null` — a fresh scan always
wins over a passive archive view, no confirmation needed.

**Real bug found+fixed during the build**: the page's pre-existing cross-page Strength List cache
sync (`STRENGTH_LIST_QUERY_KEY`, read by `MomentumPage.tsx` to reuse Contrarian Finder's own
strength-screen results) was initially wired to read from the same archive-aware `strengthList`
display variable — meaning viewing an archived run would have silently overwritten Momentum's
shared cache with that old run's strength list, exactly the kind of cross-feature disturbance this
whole build was meant to prevent. Fixed by keeping the cache-sync effect keyed strictly to
`scan.data` (live-only) and computing an independent `liveStrengthList` for that one purpose,
decoupled from the archive-aware display variable.

689 backend tests (11 new — `contrarianFinder.service.test.ts`/`contrarianFinder.controller
.test.ts` extended), 411 frontend tests (12 new — `ContrarianRunHistoryDrawer.test.tsx` new,
`ContrarianFinderPage.test.tsx` extended with a dedicated "Run History" describe block), `tsc`/
lint clean both sides. **Verified live against the real dev database and its 9 real stored runs**:
confirmed `403` for a throwaway role before any grant → granted `contrarian_finder:view_history`
directly (the DB-level equivalent of the Admin Console's own Manage Permission grant action,
same precedent already used elsewhere in this doc for "admin approval" steps) → confirmed `200`
with the real 9-run list, newest-first, no `results` blob in the payload → fetched one real run's
full detail (348 genuine results, matching that run's own `scanned` count) → confirmed an unknown
id `404`s → cleaned up the throwaway role/grant/account afterward. **Known gap**: the drawer/
banner/archive-mode UI itself was verified via the 5 new frontend integration tests rather than a
live interactive browser walkthrough — a deliberately lighter verification pass than this
project's usual "verified live" standard, offered but not yet requested.

## Usage Audit + Flex Portfolio Quota Limits ✅ Done

Built 2026-09-05/06 across 7 `/plan`-approved phases, one phase per turn — each scoped, built,
tested, and live-verified before the next was even planned. Closed two requests from the same
conversation: making Usage Tracking's write-only data (`user_evt_usage`/
`user_evt_usage_summary_monthly`, the RBAC item's own unfinished leftover) actually accurate and
eventually reportable, and adding per-user caps on Portfolio Upload — Flex creation. Full
phase-by-phase narrative lives in `CLAUDE.md`'s matching section; the design rationale worth
carrying here:

- **The retention/reporting design conflict.** The original Usage Audit design (Phase 2) had
  the daily aggregation job delete a feature's raw detail rows as soon as they were folded into
  the monthly summary, within ~24h. That was fine until the later User Usage Dashboard needed a
  full 3-day rolling raw-data window — at which point the two designs directly conflicted. Rather
  than bolt on a workaround, the aggregation job's own merge/delete criterion was changed
  (`created_at < now() - interval '3 days'`) so a row is never touched while still inside any
  display window that might need it. This is the kind of retroactive design correction this doc
  exists to record — the *first* design wasn't wrong for what it needed to do at the time, it
  just needed revisiting once a new consumer of the same data showed up.
- **Quota enforcement timing.** `createTemplate()` checks both the Pending *and* Approved counts
  at creation time, not at approval time — confirmed against the user's explicit rule ("once a
  user has the max Approved templates, they can't create any more until an admin raises their
  quota"), even though a brand-new template always starts Pending. `setTemplateStatus()` (the
  approval action itself) has no matching check — the cap only ever gates *creation*.
  `createPortfolioFlex()` counts `Flex` + `Flex-Err` portfolios together, since an unresolved
  Flex-Err portfolio still occupies a real slot.
- **Override architecture.** Global defaults reuse the existing Config Properties framework
  (migration `027`) unchanged; per-user overrides are a genuinely new pattern for this schema —
  3 plain nullable `INT8` columns directly on `users`, resolved override-first-then-global-
  default by a small new `flexQuota.service.ts`, confirmed live to read the *current* global
  value (not a stale/hardcoded fallback) by bumping the config mid-test and watching a
  never-overridden user's effective limit track it in real time.

764+ backend tests, 450+ frontend tests by the end of Phase 7, `tsc`/lint clean both sides
throughout, every phase live-verified with throwaway data cleaned up after each. **Known gaps,
tracked in Section 2**: `GET /quotes` still has zero usage tracking; Momentum/Long-Term
Analysis/Contrarian Comeback still only log a plain event count, not call-level API detail; the
quota-exceeded `409` errors render via pre-existing generic error scaffolding with no dedicated
styling, pre-submission guard, or client-side limit visibility.

## Admin Console UI Cleanup — Grouped Tabs + Filter Alignment ✅ Done

Built 2026-09-06. `AdminPage.tsx`'s 9 flat top-level tabs collapsed to 6 — Manage Users/
Functions/Permission/Role now live under one "Manage User Attribute" parent, revealing the 4 as
sub-tabs on click (reusing the sub-tab bar pattern `TabShell.tsx` already established for
Portfolio's Legacy/Flex split, rather than inventing a second nested-tab convention). Pure
navigation regrouping, no permission-gating change. Also fixed a same-session regression the
Flex Quota Overrides UI had introduced in Manage Users' filter header (a "Password" label that
no longer matched its now-fixed-width input, and a missing header placeholder for the new "Flex
Quotas" column) — caught and fixed before ever shipping in the broken state.

## User Usage Dashboard ✅ Done

Built 2026-09-06 — the first read/reporting surface over the Usage Audit data above, which had
been write-only since it was built. New Admin Console "User Usage" tab: **Last 3 Days**
(default) and **Monthly** (with a month picker, since the summary table already retains ~12
months) sub-tabs, landing on users ranked by a usage score that sums real API-call counts where
known and falls back to a plain event count otherwise — directly enabled by, and the reason for,
the retention-window fix described above. New `GET /usage-audit/{last-3-days,monthly,
available-months}`, gated by a new zero-default-grant `usage_audit:view` permission (migration
`040`). 778 backend tests (25 new), 458 frontend tests (7 new). Live-verified: correct scoring,
the exact 3-day retention boundary (2-day-old row survives, 4-day-old row merges and is
deleted), and the Monthly view's designed (not buggy) lag on very recent activity.

## Stock Analysis Tab ✅ Done

Built 2026-09-07. New top-level tab, gated Function `stock_analysis:view` (migration `041`, zero
default grants). Four independent, simultaneously-visible stock-preview quadrants, backed by a
new `useStockAnalysisTickers()` hook (`sessionStorage`-persisted, same lifecycle as Contrarian
Finder's scan results). `StockPreviewChart.tsx`'s body extracted into a shared
`StockPreviewBody.tsx` so the existing standalone modal and the 4 quadrants reuse one
implementation. First usage-tracking call site for Stock Preview
(`{ fmp_historical: 1, fmp_quote: 1 }`). Fixed a React StrictMode double-fetch bug found during
the build (`useStockPreview` wasn't threading the query's `AbortSignal` into `fetch()`).

## Long-Term Analysis / Contrarian Comeback — Shared Daily FMP Cache ✅ Done

Built 2026-09-07. New `m_fmp_daily_cache` (migration `042`) — a shared, symbol-keyed,
US-Eastern-day-boundary cache used by both Long-Term Analysis and Contrarian Comeback via one
reusable `fmpDailyCache.service.ts`'s `getOrFetch()`, so a symbol looked up by either feature
benefits the other for free the same day. Only each feature's own live `quote` call stays
realtime during market hours, folding into the day-cache after close; every other call
(profile, financials, ratings, insider filings, price history, peer quotes) is always
day-cached. Fixed a real cross-feature inconsistency (`grades`'s `limit` param differed between
the two callers, and the cache doesn't key on query params) by standardizing both on the more
inclusive value. `apiCallCounts` for both features became a real, live count of calls not served
from cache, replacing fixed formulas. Removed `financial-estimates` entirely from Long-Term
Analysis after confirming live it returns empty on this account's FMP plan tier for every symbol
tried, not just some.

Separately, a short-lived per-`(userId, symbol)` in-memory cache (`contrarianComebackCache.ts`,
30-minute TTL, not DB-backed, not shared across users — a different mechanism from the day-cache
above) stops Contrarian Comeback's Gate and Submit steps from independently re-fetching the same
~10 FMP calls within one user's own round trip. Momentum's `logUsage()` call also gained a real
`{ fmp_historical: 1, fmp_quote: 1 }` breakdown. 817 backend tests, `tsc`/lint clean. Live-
verified cross-feature reuse: a Contrarian Comeback run for a symbol Long-Term Analysis had
already looked up that day cost only 4 real FMP calls instead of ~10.

## Flex Portfolio Quota Status Indicator ✅ Done

Built 2026-09-07, closing the Flex Portfolio Quota Limits' own known UX gap (a `409` was
previously the only signal a user got, after the fact). New `GET /flex-quota/status` backs a
`QuotaIndicator` shown on both Save Template and Flex Portfolio creation, disabling each action
once at or over the effective limit rather than waiting for a failed request.

## Usage Audit — Batch-Only Monthly Summary + Function/FMP/Finnhub Split ✅ Done

Built 2026-09-07, correcting a real divergence between the Usage Audit's original stated design
and its actual implementation: `logUsage()` was updating `user_evt_usage_summary_monthly`'s
`event_count` in real time on every call, while only `api_call_details` was deferred to the
existing 3-day-gated daily sweep. `logUsage()` is now insert-only; the sweep rolls up both
`event_count` and `api_call_details` together for every raw row older than 3 days (previously
rows without detail were skipped entirely). A new `getUsageAggregationCutoff()` backs a "data
reflects until `<cutoff>`" banner on the Monthly tab, since Monthly is now genuinely a few days
behind by design. The single blended usage "score" was also replaced with three distinct
numbers — Function Calls, FMP Calls, Finnhub Calls — split via the provider-prefix convention
every `logUsage()` call site's detail keys already follow; both tabs rank by combined FMP+Finnhub
volume. `user_evt_usage`/`user_evt_usage_summary_monthly` were truncated on the dev DB as a
one-time fresh start, since several features' `api_call_details` tracking only went live the
same day as this change and mixing pre/post-wiring rows would have understated their real FMP/
Finnhub volume. 817 backend tests, 483 frontend tests, `tsc`/lint clean both sides. Live-verified
against the real dev DB: insert-only confirmed (zero summary writes immediately after
`logUsage()`), a forced sweep run produced correct `event_count`/`api_call_details`/cutoff, and
both tabs' Function/FMP/Finnhub split matched real per-feature activity.

## User Usage Dashboard — Independent Per-Chart Controls + `GET /quotes` Tracking ✅ Done

Built 2026-09-12 across two rounds. **Round 1**: the Dashboard sub-tab's 2-chart-per-row layout
became 3 at ~33% width each, adding a by-user bar chart (x-axis labels hidden — users are emails,
too long for tick labels — identified via tooltip + a color legend instead) and a day picker
(Last 3 Days/Today/Yesterday/Day Before Yesterday, backed by a new `GET /usage-audit/day?offset=`
reading the raw event log directly). Per explicit direction, **all 6 cards (3 charts × 2 rows) got
independent embedded controls** rather than a shared page-level picker. `UsageRankingEntry` gained
a `roles` field (a separate query, to avoid multiplying rows against the existing per-feature
join). Real bug found+fixed, surfaced by the new independent dropdowns: `getAvailableUsageMonths()`
returned its `DATE` column as a raw `pg`-parsed JS `Date`, which JSON-serializes with a timezone
shift and never string-matched the frontend's plain-string current-month check — duplicating the
current month in every picker. Fixed via `month::text` in SQL.

**Round 2**: closed the last Usage Audit gap — `GET /quotes` (a Phase-1, 2026-07-08 standalone
batch-quote endpoint, predating most of this app) had zero usage tracking. Added `'quotes'` to
`UsageFeature` and a `logUsage(userId, 'quotes', { fmp_quote: symbols.length })` call — one real
FMP call per requested symbol, counted regardless of per-symbol success. New
`quotes.controller.test.ts` (this controller had zero direct tests before). Confirmed this route
has zero current frontend callers — a correctness close, not a live under-reporting fix.

828 backend tests, 488 frontend tests, `tsc`/lint clean both sides. Verified live against the real
dev DB and browser: the duplicate-month fix confirmed via direct API call and in the browser;
independent-per-card controls confirmed by switching one card's selection while every other stayed
put; `GET /quotes` tested against a real FMP-key-holding account — a genuine 2-symbol request
returned live quotes and wrote a `user_evt_usage` row with `api_call_details: { fmp_quote: 2 }`.

**Round 3, built 2026-09-18–19**: the Dashboard sub-tab's bar chart was regrouped from by-user to
**by-function/feature** — same combined FMP+Finnhub metric, summed per feature across the
role-filtered slice instead of per user. New `usageSharesByFeature()` in `usageShare.ts`, reusing
the `FEATURE_LABELS` map already used by `UsageAuditPage.tsx`'s per-user breakdown rows. Separately
fixed: `'stock_analysis_candlestick'` (added to the backend's `UsageFeature` union when Candlestick
Charts shipped, below) was never added to the frontend's own hand-mirrored copy of that type or to
`FEATURE_LABELS` — real usage numbers showed up correctly, but with a blank label next to them.
Fixed both files; 904 backend / 516 frontend tests (Candlestick Charts' own final count, below).

## Dev-Mode Double-Billing Fix — Lazy Tab Mounts + In-Flight FMP Request Coalescing ✅ Done

Built 2026-09-18, prompted by a session showing 16 real API calls under "Today's calls" despite no
explicit user action. Two compounding causes: `TabShell.tsx` mounted every tab unconditionally
(only CSS `hidden` toggled which was visible), so a tab's own queries fired the instant a session
logged in — confirmed live via Stock Analysis's 4 quadrants re-fetching their `sessionStorage`-
persisted leftover tickers on every login. Fixed with a `visitedTabs` set that defers a tab's first
mount until actually visited, then keeps it mounted for the rest of the session exactly as before.

Separately, `fmpDailyCache.service.ts`'s `getOrFetch()` had a real concurrent-fetch race: two
requests for the same `(symbol, apiName)` arriving before either's cache write landed both saw a
miss and both made a real, billed FMP call — reproduced live via React StrictMode's dev-only
double-mount, but able to occur in production too. Fixed by coalescing concurrent callers for the
same key through an in-flight `Promise` map.

## Stock Analysis — Candlestick Charts ✅ Done

Built across three rounds, 2026-09-18. New "Candlestick Charts" section on the Stock Analysis tab
(reuses the existing `stock_analysis:view` gate — see the known RBAC gap below), independent of
the 4 preview quadrants: a shared left-side list of already-cached symbols plus a lookup field,
opening a full-screen pop-up chart across 6 timeframes (`5min`/`15min`/`30min`/`1hour`/`4hour`/
`1day` — `1min` dropped after a live-confirmed genuine FMP plan-tier 402).

`1day` reuses the existing shared daily cache (`m_fmp_daily_cache`/`marketData.service.ts`) rather
than a new mechanism; the five sub-daily intervals get a new table,
`m_stock_ticker_candlestick_cache` (migration `044`, one row per `(symbol, time_interval)`, a
time-based 10-minute freshness rule instead of `m_fmp_daily_cache`'s calendar-day one), read/write
split into an always-free `getCached()`/`getSnapshot()` path and an explicit, rate-limited
`fetchAndStore()`/`refresh()` path mirroring `fmpDailyCache.service.ts`'s own in-flight-coalescing.

Indicators reuse this codebase's existing SMA/EMA/RSI/MACD/Bollinger Bands math
(`momentum.service.ts`), wrapped by new rolling-window/continuous-state series functions; VWAP,
Pivot Points, and Fibonacci Retracement are genuinely new. A per-interval display/buffer day-range
table bounds how much history is shown per timeframe (real bars-per-trading-day ratios, confirmed
live), split into history-dependent indicators (computed over the full buffered range so they're
accurate from the first *displayed* bar) vs. window-relative ones (VWAP/Pivot/Fibonacci/Volume/
OBV, recomputed fresh over just the displayed bars). The chart's x-axis positions bars by sequence
index rather than real elapsed time, since a real time axis was visually flattening each session's
price action around weekend/overnight gaps into a misleading staircase.

**Volume Moving Average + On-Balance Volume (OBV)**, the third round: two volume-correlated
overlays on the existing Volume panel — Volume MA is a trivial SMA reuse fed volume instead of
close; OBV (a cumulative running total) is genuinely new and needs its own secondary y-axis, since
its cumulative scale is unrelated to Volume's per-bar magnitude and can go negative.

Per-user rate limit on the only real-FMP-call action (`POST .../refresh`), admin-configurable via
Config Properties (currently 50 requests/5 minutes in the live dev environment). The two Config
Property display names were renamed 2026-09-19 (migration `045`) from "Candlestick Max New
Requests"/"Candlestick Rate Limit Window (Minutes)" to **"User's Max New Requests"**/**"User's API
Rate Limit Window (Minutes)"**, ahead of the still-backlogged all-encompassing rate limit (Section
3) — `property_key` itself is unchanged.

**Real bug found+fixed live**: a cache row written under an earlier code version — before the
full-per-bar-series shape existed for the six history-dependent indicators — still held the OLD
single-value shape, and `getSnapshot()` never recomputed on read, crashing the frontend
(`TypeError: series is not iterable`). Fixed with a self-healing `isValidHistorySeries()` check:
an invalid cached row's indicators are recomputed fresh from the already-cached raw bars (zero FMP
cost) instead of being passed through — confirmed this generalizes for free when Volume MA's new
field later showed the identical stale-row symptom on an unrelated already-cached row. A second
bug found while building the index-based x-axis: `seriesToPoints()` zipped a reversed indicator
series against the still-newest-first `bars` array by the same index, silently mismatching every
point except the exact midpoint.

**Known, still-open RBAC gap**: Candlestick Charts shares `stock_analysis:view` with the 4 preview
quadrants, with no dedicated sub-permission of its own — raised and discussed, not yet resolved.

904 backend tests (up from 828), 516 frontend tests (up from 488), `tsc`/lint clean both sides
throughout. Live-verified against the real dev DB and a real FMP account (throwaway `user-premium`
account each round): rendering, indicators, timeframe switching, freshness/rate-limit behavior, the
`1day` path, the gap-free x-axis, and — for Volume MA/OBV — a symbol cached *before* that round
shipped opening and self-healing correctly with no console error.

## Support Module — Requester Identity + Unread-Reply Indicator ✅ Done

Built 2026-09-18. New `user_last_read_at TIMESTAMPTZ NOT NULL DEFAULT now()` column on
`users_support_tickets` (migration `043`) — mirrors `status = 'new'` already doubling as the
admin-side unread flag, but a ticket's status (any of 3 admin-owned resting states) can't do
double duty for whether the *owner* has seen the latest reply, so this needed its own column.
Unread-by-owner is derived (`user_last_read_at < updated_at`), not stored — an owner's own reply
stamps both columns together (read), an admin reply only moves `updated_at` (unread), opening the
ticket as its owner stamps `user_last_read_at` (cleared), mirroring the existing admin-side
read-receipt pattern.

`supportTicket.service.ts`'s ticket queries now `JOIN users` for `userEmail`, shown as "From
`{email}`" on both the admin list and detail views (closing the "who is this from?" gap). A new
numeric red badge on `SupportWidget.tsx`'s "Support" trigger link counts tickets with an unread
reply, mirroring `UserPersonaBadge.tsx`'s existing admin-side unread-ticket-count badge.

## Refresh Prices FMP Call Reduction — Shared Cache Extended to marketData.service.ts ✅ Done

Built 2026-09-12, prompted by a direct question about reducing FMP call volume on Refresh Prices.
Real data found first: 241 total `tx_holdings` rows across only 83 distinct symbols in the dev DB
(MSFT/TSLA/META/NFLX/BA held by 7 portfolios each) - massive cross-portfolio overlap with zero
sharing. Also found `getQuotes()`/`getHistorical()` in `marketData.service.ts` are shared by
Momentum and Stock Preview too, not just Refresh Prices/`GET /quotes` - confirmed with the user to
extend the fix into those shared functions directly rather than scope it to Refresh Prices alone.

`getQuotes()` now routes each symbol through `fmpDailyCache.getOrFetch(symbol, 'quote', ...,
{forceFresh: isMarketOpenNow()})`, sharing the same cache rows Long-Term Analysis/Contrarian
Comeback's own quote calls already populate. `getHistorical()` always fetches the shared
`limit=1000` internally (matching Contrarian Comeback's own cache key) regardless of the caller's
own smaller limit (130 for Refresh Prices/Momentum, 96 for Stock Preview), then slices the most
recent N bars locally - the same "standardize on the bigger value, slice per-consumer" fix already
used once for `grades`, applied here preemptively. Both functions now return `{data, realCalls}`
instead of a bare value, so every caller's `logUsage()` reports genuine non-cached counts.

New direct unit tests for `getQuotes`/`getHistorical` (zero direct coverage existed before - only
tested transitively through each controller's own full-module mocks). 845 backend tests (up from
828), `tsc`/lint clean. Zero frontend changes. **Live-verified**: `GET /momentum/AAPL` (stale
cache) logged a real `{fmp_historical: 1, fmp_quote: 1}` and refreshed the cache under `limit=1000`
even though Momentum only asked for 130; `GET /stock-preview/AAPL` immediately after (a different
feature, `limit=96`) logged `{fmp_historical: 0, fmp_quote: 0}` - both legs served entirely from
the cache Momentum had just populated, confirmed via direct DB query.

## Anthropic API Key — Bring-Your-Own + Admin-Master Fallback ✅ Done

Built 2026-09-20. Candlestick Pattern Q&A's free-text Ask had been hard-503ing for everyone since
a single global `ANTHROPIC_API_KEY` env var was never set - wired Anthropic into the same
bring-your-own + Admin-Master Fallback machinery FMP/Finnhub already use, rather than just filling
in that one env var. `'anthropic'` added to `userSubscription.controller.ts`'s
`ALLOWED_PROVIDERS` and to `SubscriptionsPage.tsx`'s provider list (My API(s) tab) - the
underlying `users_subscriptions` table/`getDecryptedKey()` were already fully provider-agnostic,
so no schema or fallback-logic change was needed. `anthropicClient.service.ts`'s `createMessage`
now takes the resolved key as an explicit per-call argument instead of a cached singleton client
built once from `env.anthropicApiKey`, since different callers can have different keys.
`ANTHROPIC_API_KEY`/`env.anthropicApiKey` were deleted outright (never had a working real-user
path, unlike `fmpApiKey`/`finnhubApiKey`, which stayed as harmless vestiges after their own
2026-07-12 switch since real users had relied on them in production up to that point). 966 backend
tests (up from 965), 555 frontend tests (up from 554), `tsc`/lint clean both sides.

**Spend-control research, same day**: confirmed against Anthropic's current API docs that no
balance-query endpoint exists (only historical spend via a separate, org-level Admin API key
this platform's key model doesn't fit) - recommended a self-tracked $ ledger from already-logged
token counts, Config-Property-driven budget cap, and a hard-stop gate instead. Not yet built -
see `Requirements/Candlestick-Pattern-Q&A-Module-Requirements.md` Section 9.4/11.9.

## Candlestick Pattern Q&A ✅ Done

Built 2026-09-20, closing the gap the Anthropic key work above unblocked. A curated candlestick-
*pattern* knowledge base (Doji/Hammer/Engulfing/etc.), distinct from the earlier Candlestick
Quick Reference's indicator-relevance content, reachable from the Candlestick Charts panel. Two
completely independent ways to get an answer, both reading the same underlying DB rows
(`m_candlestick_pattern`/`m_candlestick_question_answer_entry`):

- **Browse** (`GET /candlestick-question-answer/entries`) — a plain, ungated SQL search/filter,
  instant and free. Every pattern has exactly 5 curated questions, one per fixed category:
  Definition → Interpretation → Reliability → How to Use → Common Mistakes.
- **Ask** (`POST /candlestick-question-answer/ask`) — a genuine agentic tool-calling loop against
  Claude (`candlestickQuestionAnswerAsk.service.ts`). The model gets exactly 3 tools: a
  non-terminal `search_question_answer_entries` (the same search Browse uses, scoped to the
  caller's chosen Trading Horizon — Day-Trading/Swing Trading/Long-Term Investment) and two
  mutually-exclusive terminal tools, `provide_answer`/`unable_to_answer`. The model's own choice
  of terminal tool **is** the sufficiency judgment — no separate confidence score anywhere, and a
  plain-text reply with no tool call is treated as a failure, never a real answer.
  `MAX_TOOL_ITERATIONS = 5` as a safety backstop.

Single permission, `candlestick_question_answer:ask`, gates both Browse and Ask (zero default
grants, "Admin or Admin-Master can grant to any role" precedent); a separate
`candlestick_question_answer:manage_content` gates a small Admin Console screen for authoring new
patterns/entries directly (Approved immediately, no pending-review queue yet). Ask is rate-limited
per user (`candlestickQuestionAnswerRateLimit.service.ts`, counting rows in
`user_evt_candlestick_question_answer_log` within a rolling window, currently 10 questions/10
minutes, admin roles exempt) since every call is a real, billed Anthropic request. A dedicated
`candlestickPatternDiagrams.ts` hand-describes each pattern's shape as plain SVG geometry, keyed
by display name (not detection key) and failing open for any pattern with no diagram yet.

Live-verified end-to-end against a real Anthropic key: Browse returns correct filtered results;
Ask correctly answers from curated content for an in-scope question, correctly refuses for an
out-of-scope one, and the rate limit genuinely blocks the 11th question in a 10-minute window.

## Candlestick Patterns — Tweezer Bottom/Top, Kicking, Abandoned Baby, Tasuki Gap ✅ Done

Built 2026-09-28 through 10-03, closing out the Section 13 pattern backlog (see
`Requirements/Candlestick-Pattern-Q&A-Module-Requirements.md`) one or two pairs at a time, each
round following the same build → test → seed → live-verify cycle. Content for every remaining
pattern pair was drafted in one pass on 2026-09-29 (per explicit direction, "do the content
creation for all of them... implement as per convenience") so later rounds never needed a
content-authoring step first — Abandoned Baby/Tasuki Gap went straight into
`seedCandlestickQuestionAnswer.ts`'s `SEED_PATTERNS`, while Rising/Falling Three Methods (needing
the not-yet-built Complex tier) was drafted as plain text in the Requirements doc instead, to
avoid a type change leaking an unbuilt tier option into live UI dropdowns.

- **Tweezer Bottom/Top** (Composite, 2026-09-28) — pure 2-bar geometric check (matching lows/
  highs within 10% tolerance of the larger candle's range), deliberately not requiring opposite
  candle colors since the curated content frames that as a reliability enhancer, not the
  definition. Badges `Tb`/`Tt`. Live-verified on BA's real 1-hour chart.
- **Bullish/Bearish Kicking** (Composite, 2026-09-28–29) — reuses the same 0.05×range wick
  threshold `detectSingleBarPattern()`'s own Marubozu check already uses, plus a zero-overlap gap
  requirement — naturally mutually exclusive with every other 2-bar pattern. Badges `K+`/`K-`.
  Live-verified as correctly rare: scanning every cached symbol found zero real matches, consistent
  with the curated content's own "rare but distinct" framing — a useful negative-side confirmation.
- **Bullish/Bearish Abandoned Baby** (Advanced, 2026-09-29) — reuses `detectMorningStar`/
  `detectEveningStar` as a base requirement plus a strictly stronger double-gap check
  (`b.high < a.low && c.low > b.high`), checked first in the if/else-if chain since the stricter
  condition always implies the weaker one holds. Badges `A+`/`A-`. Live-verified: 3 genuine
  occurrences found scanning real market data, including a confirmed island reversal on GEV
  (2026-03-26) with tooltip OHLC matching the real 3-bar sequence exactly.
- **Upside/Downside Tasuki Gap** (Advanced, 2026-10-03) — the only *continuation* patterns in the
  3-bar tier (everything else there is a reversal): two same-direction candles with a genuine gap,
  then a third opening inside the second's body and pulling back into the gap without fully
  closing it. Structurally incompatible with Engulfing-based Three Outside Up/Down (opposite
  overlap requirement), so no priority-ordering conflict. Badges `Gu`/`Gd`. Live-verified: 3 genuine
  occurrences found, including XLB (2026-08-06) with the exact gap/pullback math confirmed against
  real bar data.

807 frontend tests by the end of this round (up from 749 at Tweezer), `tsc`/lint clean throughout.

## Candlestick Popup — In-Place Symbol Switcher ✅ Done

Built 2026-09-29, `/plan`-approved. Replaces the chart popup's static ticker `<h1>` with a dropdown
(`SymbolSwitcher`) reusing `CandlestickSymbolList.tsx`'s own cached-list/new-symbol-lookup styling
exactly, calling the same `useCachedSymbolsList()` hook the left-hand panel already subscribes to
(react-query dedupes, no extra cost). The popup owns "current symbol" as its own internal
`activeSymbol` state seeded once from the `symbol` prop; switching preserves the current interval/
indicators/pattern-picker selections rather than resetting to defaults — the one deliberate
exception is `autoRefreshedRef` (the once-per-session 1-Day auto-refresh guard), which resets on
every real symbol change since it's per-symbol bookkeeping, not a user preference. 754 frontend
tests. Live-verified: switching BA→PLTR kept the interval and pattern-picker selections exactly as
they were; typing a brand-new symbol correctly hit the existing "no cached data" → Fetch flow.

## Complex (5-candle) Tier + Rising/Falling Three Methods ✅ Done

Built 2026-10-03, `/plan`-approved after two parallel Explore passes (backend schema/types,
frontend UI surfaces) confirmed the real scope before writing code. Adds the 4th and final
complexity tier, "Complex" (5 candles) — reusing the name vacated by the earlier Composite rename
— closing out the entire Section 13 backlog with its one concrete example.

**No DB migration needed**: `complexity_tier` is `VARCHAR(10)` with no `CHECK` constraint, and
`'Complex'` already fit the column width the same way `'Composite'` did — confirmed by the full
existing test suite (251 tests across both Pattern Q&A pages) passing completely unmodified, since
every page listing tiers was already generated from the shared `COMPLEXITY_TIERS` array rather
than hardcoding 3 values. `detectRisingThreeMethods`/`detectFallingThreeMethods(a,b,c,d,e)` added
as a new, genuinely 5-bar window in `detectComplexPatterns()` (parallel to the existing 2-bar/3-bar
windows): a long trend candle, three candles fully contained within its range, then a long candle
closing past the first candle's own close. New `FIVE_CANDLE_PATTERN_KEYS` array (deliberately not
named `COMPLEX_PATTERN_KEYS`, which already means the 2-candle/Composite tier internally). Badges
`Rm`/`Fm`. `CandlestickPopup.tsx` gained a 4th on-demand picker/badge-strip replicating the
Composite/Advanced precedent exactly, including recomputed connector-height math now that Complex
is the new last tier in the stack.

807 frontend tests, `tsc`/lint clean both sides. Live-verified: scanning every cached symbol/
timeframe found 9 genuine occurrences (not rare, unlike Kicking/Abandoned Baby) — confirmed one on
MSFT's real 4-hour chart in full detail (bodyRatio 0.72 trend candle, three fully-contained
candles, closing candle past the first's own close). Pattern Q&A page confirmed showing "Complex"
as a real filter value with both patterns' curated content and diagrams rendering correctly.

**Candlestick pattern backlog — fully closed, 2026-10-03.** Every item from
`Requirements/Candlestick-Pattern-Q&A-Module-Requirements.md` Section 13 has been built, seeded,
and live-verified. No further candlestick pattern work is currently queued.

## Candlestick Pattern Metadata + Deterministic-First Ask Cascade ✅ Done

Built 2026-10-04–05, two linked phases closing a real gap in Candlestick Pattern Q&A's existing
agentic Ask loop and then, per direct follow-on request, making the LLM the *last* resort rather
than the first.

**Phase 1 — pattern metadata + a second ReAct tool.** The model's only tool had been a plain
`ILIKE` substring search over curated text — silently empty for structural questions ("which
patterns are continuation signals?") or synonyms never spelled out verbatim. Six deterministic
columns added to `m_candlestick_pattern` (`signal_type`, `directional_bias`, `requires_gap`,
`trend_context`, `synonyms`, `mirror_pattern_id`), backfilled for all 34 patterns — `requires_gap`
derived by reading the real detector functions, not guessed. New `filter_patterns_by_metadata`
tool (backed by `filterPatternsByMetadata()`) runs alongside the existing search tool; the model's
system prompt frames the two as a Thought-step choice (metadata for structural questions, search
for interpretive ones). No REST/billing/rate-limit change — every `ask()` call still goes through
the LLM exactly as before.

**Phase 2 — cache → templates → LLM, in that order, for everyone.** Per explicit direction,
`askQuestion()`'s cascade became: a free cache check first → a small set of DB-stored,
admin-editable regex templates (`m_question_template`, reusing Phase 1's filter tool with zero new
query logic) → only if the caller's role holds the new `candlestick_question_answer:llm_calling`
permission (a `PERMISSION_REQUIRES` child of `:ask`, granted to every role that already held `:ask`
on rollout so nobody downgraded) does it fall to the LLM. A miss on every path is an honest
`unable_to_answer`, never a guess. New `m_candlestick_asked_question` cache table (unique on
`(normalized_question_text, horizon)` at the time — later changed, see below) backs a new Popular
Questions list. The old per-call usage log was slimmed to just `id`/`user_id`/`created_at` (its
only remaining job is the rate-limit window) and got this repo's first `ALTER TABLE ... SET
(ttl_expire_after = ...)`.

Live-verified end-to-end with a throwaway admin-master account plus a role holding `:ask` without
`:llm_calling`: the template path answered with zero LLM dependency, a repeat question was a
genuine cache hit (`question_asked_count` incremented, not re-resolved), and an unmatchable
question returned a role-aware `unable_to_answer` reason.

**The LLM's own scope loosened slightly, 2026-10-09** (direct follow-on report: "Can Tasuki Gap
be used in conjunction with other patterns?" correctly but unhelpfully returned
`unable_to_answer`, since no single curated entry covers cross-pattern questions). The system
prompt now lets the model answer from its own general candlestick-pattern knowledge when the
curated tools genuinely have nothing addressing the specific question, rather than always
refusing — the scope boundary itself (candlestick education only, never personalized advice or a
buy/sell call) is untouched, and every such answer is tagged `from_general_knowledge: true`
(migration `067`) so it's never silently indistinguishable from a curated, tool-grounded answer.

## Candlestick Pattern Q&A — Reachable Without Stock Analysis Access ✅ Done

Built 2026-10-07 across 3 rounds, closing a real bug: Pattern Q&A's backend route was correctly
gated on `candlestick_question_answer:ask` alone, but both of its only UI entry points lived
*inside* the Stock Analysis panel, hidden entirely without `stock_analysis:view` — a role holding
`:ask` but not `:view` had a working page with no way to click into it.

Round 1 made `TabShell.tsx`'s "Stock Analysis" nav link visible with **either** permission, landing
an ask-only session directly on the Q&A page, and added a 2-item sub-tab bar (Candlestick
Charts/Candlestick Tutorial) for sessions holding both. Round 2 replaced that sub-tab bar — which
cost a full extra row of layout on every page for a 2-item menu only relevant on two routes — with
a click-to-open popover reusing the same trigger/backdrop pattern already established by
`UserPersonaBadge.tsx`/column-filter dropdowns, zero persistent layout cost. Round 3 polished the
wording on both ends (the Charts panel's button now reads "Tutorial →"; the Q&A page's back-link
reads "← Charts" and navigates to `/stock-analysis` when that route is actually reachable,
falling back to plain history-back otherwise) and reworked the page into a 2-column layout
(Browse Curated Questions | Ask Your Own Question stacked above Popular Questions).

Live-verified with a throwaway `user`-role account holding exactly the real-world permission
combination that surfaced this bug.

## Question Templates — Coverage Expansion & Fixes ✅ Done

Built 2026-10-08–10 across several rounds, growing the template cascade from Phase 2's original 3
templates to 10, plus two real matching bugs found live.

- **7 more templates** (`pattern_description`, `signal_type_lookup`, `gap_requirement_lookup`,
  `trend_context_lookup`, `bias_lookup_relaxed`, `bias_list`, `gap_required_list`), closing the gap
  where only 3 very specific phrasings matched anything. **Bug found the same round**: `ILIKE`
  substring matching let "Doji" also match "Doji-Dragonfly"/"Doji-Gravestone"/"Doji-LongLegged",
  silently failing a well-formed single-pattern question — fixed by narrowing to an exact
  case-insensitive name match among multiple hits before giving up. **A second bug, caught by
  reading the applied migration, not by tests**: every new regex lost its trailing `$` anchor to
  the same dollar-quoting mistake migration `057` had already warned about — fixed in the
  migration file and via a corrective live `UPDATE`.
- **An "(i)" info popover** next to the Ask form surfacing each active template's
  `example_phrasing` (a new required, human-readable column — `regex_pattern` itself was never fit
  for display). **A more consequential bug found right after, reported live**: an LLM-permitted
  role got a worse outcome than a non-premium role for the exact same question, because the
  original Phase 2 cascade sent any `:llm_calling` role straight to the LLM branch and never fell
  back to templates on failure — with zero Anthropic key configured anywhere in this environment at
  the time, every LLM-enabled role 503'd on a question a template could have answered for free.
  Fixed, per explicit direction, by running the template cascade unconditionally for every role
  before the `:llm_calling` check — a deliberate behavior change (a template match now always wins
  over a richer LLM answer) accepted as cheaper and more resilient for everyone. **A third round**
  loosened 4 templates' rigid "the"/"a"/single-verb-form requirements (`mirror_lookup`,
  `bias_lookup`, `gap_requirement_lookup`, `gap_required_list`) after real variant phrasings
  ("What is opposite of X?", "are opposite") failed to match the original, stricter wording.
- **"What is X?" + 3 more** (Round 3, 2026-10-10): the single most natural phrasing in the whole
  feature — "What is `<pattern>`?" — had no template at all until this round, added as a 4th branch
  on `pattern_description` with a collision guard so it can never swallow a lower-priority
  template's own "what ...” shape. 3 new templates (`complexity_tier_lookup`,
  `trend_uptrend_list`, `trend_downtrend_list`). A complexity-tier list template was deliberately
  **not** added — `complexityTier` is matched by exact equality against capitalized enum values, but
  a regex capture preserves the user's original casing, so it would silently return zero rows every
  time without a case-normalization step the matcher doesn't have.

10 templates total. Live-verified at each round against the real dev DB and running server with
throwaway `:ask`-only accounts — every new/fixed phrasing resolved correctly and instantly, with
zero LLM/key dependency, and the collision guards held live, not just in unit tests.

## Candlestick Tutorial — Horizon Becomes Informational, Plus "All" Horizon Option ✅ Done

Built 2026-10-08, `/plan`-approved, closing a usability gap: perfectly well-formed questions
("What does Three Inside Up mean?") were returning a bare `unable_to_answer` because the user's
selected Trading Horizon was treated as **exclusionary** — a pattern not tagged for the selected
horizon was silently dropped from the result set, with nothing distinguishing "the engine doesn't
understand" from "this pattern just isn't tagged for your horizon." Per explicit direction, widened
from a single-lookup-only fix to cover every path — list-mode templates and the free-text LLM path
too.

Horizon stops filtering anywhere in this feature and becomes purely informational: a match is
resolved first, then annotated via a new `getPatternHorizonRelevance()` enrichment step, called
once per successful resolution. The cache-hit branch replays the already-enriched shape stored at
write time rather than re-querying (correct, since the cache key then still included horizon). New
`"All"` horizon option (feature-scoped `AskHorizon` type, not a widening of the shared `HorizonId`
used elsewhere) lets a user ask without committing to one, rendering a neutral badge. Frontend
`HorizonRelevanceBadges` renders green/red/neutral chips per matched pattern in both the Ask answer
card and Popular Questions.

Live-verified: the same question under three different horizons correctly produced three different
badge colors (and a genuine cache hit on the repeat), and a list-mode question returned several
patterns the old exclusionary filter would have silently dropped entirely.

## Candlestick Pattern Q&A — Admin-Switchable LLM Provider (Anthropic/OpenAI) ✅ Done

Built 2026-10-08, `/plan`-approved after a short research phase into whether the hand-rolled
Anthropic-only Ask loop could be made provider-switchable. Considered Pydantic AI (Python-only),
LiteLLM (a 4th deployed service), and LangChain.js against **Vercel AI SDK** — chosen as the
lighter-weight fit, confirming first that a tool with no `execute` function naturally ends the
SDK's multi-step loop, an exact match for this feature's two terminal tools.

New Config Property `candlestick_question_answer_llm_provider` (string, default `'anthropic'`,
validated against a small allowlist) alongside the existing `...llm_model` property — an admin
configures platform and model independently from the existing Config Properties page, no new UI
needed. `'openai'` added to the key-provider allowlist (`ALLOWED_PROVIDERS`/`SubscriptionsPage`).
`anthropicClient.service.ts` deleted outright, replaced by `llmModel.service.ts`'s
`getLanguageModel(provider, apiKey, modelId)`; the hand-rolled loop replaced by `generateText`/
`tool`/`stepCountIs`. **A real, build-blocking discovery**: the latest `ai` major ships ESM-only,
incompatible with this backend's CommonJS build — resolved by pinning to the last dual-CJS/ESM
majors (`ai@6.0.302` + `@ai-sdk/anthropic@3.0.128` + `@ai-sdk/openai@3.0.124`), confirmed via a
direct `require()` smoke test before committing. The deterministic cascade (cache → templates →
permission-gated LLM) was untouched by this rewrite.

Live-verified: forced the LLM branch and confirmed the error message's provider name changed when
the Config Property was flipped from `anthropic` to `openai` and back — proof the switch is read
live and threaded through end-to-end, even with no real key configured in this environment yet.

## My API(s) — "Get Allowed Models" ✅ Done

Built 2026-10-08, two rounds, a direct follow-on question ("if I give a key, can we find out which
models it has access to?"). New `llmProviderModels.service.ts` calls each provider's own
models-list endpoint directly (plain `fetch`, no SDK needed for a one-off catalog lookup) — `GET
/subscriptions/:provider/models`, gated by the same `api_keys:manage_own` permission as the rest of
the page, tests whichever key is currently typed, never an already-saved one, so the backend never
needs to decrypt a stored key just to check it.

**Round 2**, three more follow-ons the same day: (1) **saved-key support** — a new, explicit
`useSavedKey: true` flag (never inferred from an empty field) calls a new, deliberately
non-fallback-aware `getOwnDecryptedKey()` so a user checking "their" key never sees results for an
admin's fallback key they may not know exists; (2) **readability** — replaced one comma-joined
sentence with a scrollable, one-model-per-row panel; (3) **pricing** — confirmed directly against
both providers' real API responses that neither's models-list endpoint returns pricing at all, so
rather than hardcode a $/token table (explicitly rejected by the user as a real staleness risk),
added direct links to each provider's own official pricing page.

Live-verified against the real dev server: a bogus key for each provider triggered a genuine
outbound call and came back with the provider's real `401`, correctly mapped to a clean `400`
rather than a raw error — good evidence the request shape itself is correct even without a valid
key to test the success path.

## Candlestick Pattern Q&A — "Resolved Via" Tracking + "Delete Historical Questions" ✅ Done

Built 2026-10-09–10, two small additions to the Popular Questions history.

**"Resolved Via"**: prompted by the user manually confirming, by hand, whether a specific real
question had been answered by a template or the LLM. New nullable `resolved_via` column
(`'llm' | 'template' | 'none'`) on `m_candlestick_asked_question`, threaded through all three
controller write sites, surfaced as a small "LLM"/"Template" badge on each Popular Questions row.
The entire pre-existing history (13 untagged rows) was deleted per explicit request rather than
left as permanently-untagged legacy data. **Live-verified with this project's first genuine
end-to-end LLM round trip** — a real OpenAI key now exists on the admin-master account — confirming
both a template-matched question (`resolvedVia: 'template'`) and a genuinely novel one
(`resolvedVia: 'llm'`, a real billed call) resolved and tagged correctly.

**"Delete Historical Questions"**: a new `candlestick_question_answer:delete_history` permission
(zero default grants, child of `:ask`) plus a 🗑 icon with an inline confirm/cancel step on each
Popular Questions row, backed by `DELETE /candlestick-question-answer/top-questions/:id`. Live-
verified: `403` before granting, a real row created and deleted by id while every other row stayed
untouched, and a realistic-but-unknown id cleanly `404`s.

## Candlestick Pattern Metadata Lookups — Typo-Tolerant Pattern-Name Matching ✅ Done

Built 2026-10-10, prompted by a direct report that "Tasuke Gap" (a typo) and "Tasuki Gap" (correct)
weren't treated as the same pattern. Scoped deliberately to pattern-name lookups only, not the
open-ended free-text cache — a small, closed vocabulary (~34 names + synonyms) bounds the risk far
better than fuzzy-matching arbitrary questions would.

**A measured finding changed the design mid-build**: `pg_trgm` whole-string similarity scoring,
tested live against this app's own real pattern names before writing any code, proved unsafe —
several genuinely *different* patterns that merely share most of a multi-word name (e.g. "Three
Inside Up" vs. "Three Outside Up") scored *higher* than a real typo ("Dogi" vs. "Doji"). Switched
to **character-level edit distance applied per-word**, which cleanly separated every real typo
tested (1–2 character distance on the differing word) from every genuine distinguishing-word pair
(3–4 character distance). `filterPatternsByMetadata()` tries the existing exact/`ILIKE` check
first, falling back to word-by-word Levenshtein matching only on a genuine miss — shared by both
the question-template cascade and the LLM's own filter tool.

Live-verified: "Upside Tasuke Gap" → "Upside Tasuki Gap"; the dangerous mirror-pair case
specifically ("Downside Tasuke Gap") correctly resolved to Downside, never crossing to Upside; a
nonsense name correctly stayed unresolved.

## Candlestick Asked-Question Cache — Key & Upgrade Fixes ✅ Done

Built 2026-10-10, two bugs found live within the same day, both in `m_candlestick_asked_question`'s
caching logic.

**Horizon dropped from the matching key**: re-asking an identical question under the Ask form's new
default horizon ("All," changed earlier the same day) missed what should have been a cache hit,
because the unique/lookup key was still `(normalized_question_text, horizon)` — now defensible to
drop, since horizon stopped being exclusionary anywhere in this feature the same day (see above).
Migration `070` drops horizon from the key entirely (after a data-cleanup step merging one
real pre-existing duplicate pair found in the live dev DB), while `findCachedAnswer()` still
recomputes the relevance badges fresh when a hit comes from a *different* horizon than the one
that originally wrote the row.

**A later success now upgrades a frozen failure**: switching the configured model to a stronger one
got a real correct answer on retry of an already-cached `Unable_To_Answer` question — but the
stored row never changed, staying frozen forever while only its ask-count crept up. The retry logic
was already deliberately re-resolving on every ask of a failed row; the write-back of a win just
silently discarded it. Fixed with an `ON CONFLICT ... DO UPDATE` guard that upgrades the stored
answer/status/pattern-match columns only when the existing row isn't already `'Answered'` and the
new attempt is — preserving "first *successful* answer wins" including the rare genuine race
between two concurrent first-asks.

Both live-verified against the real dev DB with throwaway accounts: the horizon fix confirmed one
row surviving three repeat asks under three different horizons with correctly-recomputed badges
each time; the upgrade fix confirmed via a deterministic repro (deactivating then reactivating a
template) that a frozen failure genuinely flips to a stored success in place, same row id, without
creating a duplicate.

## Contrarian Finder — Elapsed-Time Caption + Archive Count; Candlestick Chart on LT Analysis/Contrarian Comeback ✅ Done

Built 2026-11-01–04, three small requested updates, frontend-only.

**Contrarian Finder**: the "Last scan used" caption now leads with a bold, yellow-highlighted
"last ran X days and Y hours ago" (new `formatElapsedSince()` helper) ahead of the existing
threshold/window/batch-size/run-timestamp text; both "View Archived Runs" buttons now show a live
`(#NN Runs)` count, which required promoting `useRunHistoryList()` from a lazy, drawer-open-only
fetch to an eager one for any viewer holding `contrarian_finder:view_history` — a deliberate,
acknowledged reversal of that hook's own original "no need to pull this on every page load"
design, traded for the live count (same query key, so the drawer still reuses the fetch for free).

**Candlestick chart reuse**: Long-Term Analysis and Contrarian Comeback both gained a
"Candlestick chart →" link next to the ticker's company name, opening the same `CandlestickPopup`
Stock Analysis already uses (`initialInterval="1day"`, full interactivity inherited for free).
Contrarian Comeback's ticker/company-name block was restructured onto one line to match
Long-Term Analysis's existing layout.

**A real bug found and fixed while wiring this up**: `CandlestickPopup.tsx`'s "Ask about
patterns →" link always sent the Pattern Q&A page's own Back button to a hardcoded
`/stock-analysis` — silently correct only because Stock Analysis had been its one and only caller
until now. Fixed by having the popup forward its own `location.pathname` as router state on that
navigate call (the same `location.state` convention `ImportPreviewPage.tsx` already uses
elsewhere), with `CandlestickQuestionAnswerPage.tsx`'s Back link preferring that forwarded path
over its old hardcoded guess — fixing the bug for the pre-existing Stock Analysis flow too, not
just the two new entry points.

7 new frontend tests (852 total). One existing-test gotcha hit along the way: `getByText(regex)`
stopped matching once the caption's text was split across new `<strong>`/`<span>` elements for
the bold/underline styling — fixed by querying a new `data-testid` + `toHaveTextContent` instead.
`tsc`/lint clean.

## Held-Symbol Universe Sync + Live Portfolio Sector Join ✅ Done

Built 2026-11-06, `/plan`-approved. New Admin Console "Sync Portfolio-Held Tickers" action
(`contrarianFinder.service.ts`'s `syncHeldSymbolsToUniverse()`) finds `tx_holdings` symbols
missing from the Contrarian Finder scan universe or still unenriched in `m_tickers`, validates
each one live via FMP — never a hardcoded exclusion list — and adds genuine stocks under a new
`USER_HELD` index (migration `071`, a 5th/final scan tier). ETFs/crypto are excluded from the
scan universe specifically but still get `m_tickers` enriched either way. `portfolio.service.ts`'s
holdings queries now also `LEFT JOIN m_tickers` for a live sector (`NULLIF`-guarded against the
`'Unknown'` sentinel), so a holding's displayed sector improves automatically as `m_tickers`
gets enriched, with no re-import needed — closing a real gap where a frozen import-time snapshot
never benefited from later FMP-sourced data.

**Real bug caught during live verification**: the sync's `CF_MAX` headroom check used `count(*)`
on `m_index_constituent`, which counts one row per `(index, symbol)` pair (a symbol in 3 indices
= 3 rows, not 1 universe slot) — would have reported zero headroom and misclassified every
eligible candidate as capacity-exceeded. Fixed to `count(DISTINCT symbol)`.

53 new backend tests, 8 new frontend tests, `tsc`/lint clean. **Live-verified end-to-end with a
real FMP key**: 47 held-but-missing symbols found; sync added 23 genuine stocks (including
SPCX, confirmed via live FMP data to now be listed, resolving a past build's correct-at-the-time
exclusion with no hardcoding either way) and correctly excluded 22 ETFs + 2 crypto; universe
count 458→481; COST's portfolio sector now correctly reflects `m_tickers` ("Consumer Defensive"
vs. the frozen "Consumer Staples"); re-running confirmed idempotent behavior.

## Refresh Prices — Stale Pre-Market Quote Cache Fix ✅ Done

Built 2026-11-07, closing a real user-reported bug: refreshing a portfolio showed most holdings
down 5-14% on the day, numbers that didn't match the real market. Root cause, confirmed by
decoding the raw cached FMP payload: a `'quote'` row fetched at 1:44am (before market open)
still correctly reflected the *prior* day's close at that moment, but got tagged with *today's*
cache date regardless — since nobody refreshed during that day's actual market-open window, the
stale pre-open snapshot silently blocked every later fetch for the rest of the day, even well
after the real close had already happened.

Fixed in `fmpDailyCache.service.ts`'s `getOrFetch()` with a new `requireFreshAfterOpen` option:
a same-day cache row is only trusted if it was also written at/after that day's 9:30am ET open,
once the current time has itself passed that threshold. Scoped to `'quote'` lookups only, wired
into all three call sites sharing that cache key (`marketData.service.ts`'s `getQuotes()`,
`longTermAnalysisData.service.ts`, `contrarianComebackData.service.ts`).

4 new backend tests, 4 existing assertions updated, `tsc`/lint clean. **Live-verified**: NVDA's
change flipped from a stale -9.26% to a genuine +2.78% after a re-refresh; the portfolio's split
went from a suspicious uniform ~9-14% "crash" to a realistic mixed day (22 gainers/14 losers).

---

### Silent-failure fix: surfaced FMP failures, throttling, Incomplete runs ✅ Done (2026-12-06)

Built 2026-12-06 after a Contrarian Finder scan reported 453 of 481 symbols as "filtered out" and an
"All Portfolio" Refresh Prices left most holdings on Thursday's quotes — both were really FMP
connect timeouts from firing hundreds of calls at once, swallowed by `Promise.allSettled` and
indistinguishable from normal results. Confirmed live: FMP itself was healthy (direct quote calls
for BA/INTC/MU returned Friday's close); the plan limit is **300 calls/minute per key**.

**Throttle** (`marketData.service.ts` `fmpThrottled`, `utils/concurrency.ts`): every real FMP call
for quotes, history and the scan fetch goes through a 20-in-flight limiter plus a rolling
250-calls-per-60s budget, with one retry (1.5s) on rate-limit/timeout/network errors. The scan
fetches 10 stocks at a time and waits 75s between batches (was 62s) with a circular countdown dial.

**Visible failures**: `getQuotes`/`refreshPrices`/consolidated refresh return `failures`
(`{symbol, kind, reason}`) and `symbolsAttempted`; `scan-batch` returns a `failures` summary and marks
unloaded symbols `fetchError` (not `filterFail`). New `FetchFailureBanner`/`RefreshFailureNotice`
show a red alert with the symbol list and a "Report to admin" button that files a Support ticket
through the existing helpdesk (`POST /support/tickets`) — no new admin backend needed. The "Prices as
of" note now shows the market date ("Fri, Dec 4, 2026 close") plus "N of M not updated"
(`describePricesAsOf`, frontend only).

**Incomplete runs (Option B, admin-master only)**: migration `076` adds `status` and `failed_count` to
`tx_shared_contrarian_run`; a run is `Incomplete` above 10% failed loads and is skipped by the shared
last scan and retention pruning. Migration `077` adds `contrarian_finder:delete_run` (admin-master
only, child of `view_history`) and `DELETE /contrarian-finder/run-history/:id`; the Run History drawer
shows an Incomplete badge, an "Incomplete only" filter and a gated delete icon.

**Weekend start-bar fix** (`analysis-service` `contrarian_finder.py`): "market closed" now means the
newest bar is the latest US session (Eastern time, computed without tzdata), replacing the old
UTC-date comparison that made weekend/pre-open scans start one trading day too late.

Backend 1191, frontend 957, analysis-service 153 tests passing; `tsc` clean both sides. **Known
gaps**: the banners and dial were not clicked through in a browser; the Node `scanStock` rollback path
still has the old weekend logic; no server-side admin alert table (the user-sent ticket plus a
server error log line is the whole mechanism); other users of `getQuotes` (Momentum, Stock Preview)
get the throttle and capture but show no banner; the incomplete-run threshold (10%) and the
250/min budget are constants, not Config Properties.

---

## Portfolio CSV Download (for LLM rebalancing analysis) ✅ Done (2026-12-20)

A "Download CSV" button beside Refresh Prices on the Legacy, Flex, and All Portfolio pages, built so a
portfolio can be handed to ChatGPT/Claude for re-adjustment analysis. Read-only: no FMP calls, no DB
writes, no migration, no new permission.

- **Routes:** `GET /portfolios/:id/export.csv` (owner only, 404 otherwise) and `GET /portfolios/consolidated/export.csv`
  (same `portfolio_upload:legacy`/`:flex` gate as the All Portfolio view; accepts the same `?ids=`). The
  consolidated route is registered before `/:id/export.csv`.
- **Build:** `portfolioExport.service.ts` reuses `getPortfolio()`/`getConsolidatedPortfolio()` (so the file matches the
  screen) plus one `m_tickers` read (market cap, ETF flag); `portfolioExport.ts` is the pure, unit-tested CSV builder.
- **Shape:** one flat table, one row per holding sorted by market value, plus a final `CASH` row. Columns: portfolio_name, symbol,
  name, asset_type (Stock/ETF/Crypto/Cash), sector, quantity, avg_cost_per_share_usd, current_price_usd, cost_basis_usd,
  market_value_usd, unrealized_gain_loss_usd, unrealized_return_pct, allocation_pct, sector_allocation_pct, today_change_usd,
  today_change_pct, return_5d/30d/90d_pct, market_cap_usd, first_purchase_date, price_as_of. All Portfolio adds one
  `in_<portfolio name>` column per included portfolio (`Y` where the stock is held, blank otherwise); there is no `held_in` column.
- **Formats:** dollar values are whole dollars; prices and percentages have two decimals; quantity keeps its fractions. No `$` or `,`.
  Unknown values are blank. Text starting with `=`, `+`, `-` or `@` gets a leading apostrophe so a spreadsheet won't run it as a formula.
- **Deliberate differences from the screen:** `allocation_pct` is measured against holdings **plus cash** (the on-screen Alloc % is
  holdings only), so the rows including CASH add to 100%. The 5D/30D/90D returns use the last cached close (not the live price) from
  the shared daily cache, and are blank for crypto or a symbol with no cached history. Rounded whole-dollar rows can differ from the
  portfolio total by a dollar or two.
- **Not included:** P/E and other fundamentals (FMP's `/stable` tier has no `pe` field on this plan; deriving it costs 1–2 FMP calls per symbol).
- **Tests:** 18 new backend tests (14 builder, 4 routes), 3 new frontend tests.

## Section 2 — Next Step

**All items previously queued here (Section 3 items 6, 7, and the static-constituent-lists
follow-up) are now done** — see Section 1 above for full detail (RBAC + Admin Console; Stock
Universe/`m_tickers` sync; SP500 expansion to top 400). The Usage Tracking item that used to sit
here is **also now done** — see Section 1's "Usage Audit + Flex Portfolio Quota Limits", "User
Usage Dashboard", and "User Usage Dashboard — Independent Per-Chart Controls + `GET /quotes`
Tracking" entries (real per-call detail for every FMP/Finnhub-calling feature including `GET
/quotes` itself, a daily aggregation job, and an admin-facing dashboard with independent
per-chart period/month controls). What's left, in rough priority order:

- **Two documentation gaps identified 2026-09-26 — both now closed.** The Candlestick Pattern
  Q&A module's coverage in `User Manual.md`/`User Technical Doc/02-Functional-Code-Workflow.md`
  was backfilled 2026-10-03 (Documentation Phase 1), and a new consolidated REST API reference —
  `User Technical Doc/04-REST-API-Reference.md`, covering all 97 routes across the 19
  `backend/src/routes/*.ts` files (method, path, auth/permission gate, request/response shape,
  distinctive error codes) — was built 2026-10-04 (Documentation Phase 2), deliberately distinct
  from the published "API Call Ledger" artifact's outbound-FMP/Finnhub-cost question.
- **E2E suite's signup step was out of date with the real Self-Registration form — identified and
  fixed 2026-10-08.** `e2e/steps/auth.steps.ts`'s signup step predated the mandatory first/last
  name, policy-compliant password, and 5-security-question picks the real `SignupPage.tsx` now
  requires, so every scenario starting from signup timed out waiting for a button that could never
  become clickable. Fixed by filling every mandatory field plus a new
  `e2e/scripts/activate-user.ts` (a freshly self-registered account is `'pending'`/roleless, so the
  `Then` step also now asserts the pending-review banner is *not* visible — a direct regression
  guard against a latent false-pass, since `/` renders either the dashboard or the pending-review
  page under the same route). **Confirmed green on the next CI run the same day, including all 3
  e2e scenarios** — `continue-on-error: true` was removed from the `e2e` job in
  `.github/workflows/ci.yml` immediately after, making it a genuine hard gate for the first time
  since the suite was scaffolded 2026-07-21.
- **Documentation catch-up, 2026-10-25.** This Section 1 and the four `User Technical Doc/`
  files/`User Manual.md` had gone 5 commits (2026-10-08 → 10-12, the entire Candlestick Pattern
  Metadata/Ask-cascade/LLM-provider-switch body of work above) without an update, even though
  `CLAUDE.md` itself stayed current the whole time — closed in this pass. **How to apply**: if
  this gap recurs, check `git log -1 --format=%ci -- Architecture.md` against the actual latest
  commit date before assuming the docs are current; `CLAUDE.md` being current is not proof the
  other docs are.
- **Two small known-leftover cleanups**, both flagged and deliberately left alone rather than
  touched speculatively: an orphaned `apiKeys:bringMyOwn` permission (a naming inconsistency
  from before `api_keys:manage_own` was settled on — documented in `User Manual.md`, harmless,
  not yet decided whether to rename/remove); `momentum.service.ts`'s dead-but-undeleted
  functions (`assembleMomentumAnalysis`/`calcKellySizing`'s server-side twin), kept as the
  Python extraction's rollback path.
- **Phase 4 (shared quote cache, item 8)** stays on hold — design already settled (CockroachDB
  TTL table), just deprioritized, per the user's 2026-07-29 call.

---

## Section 3 — Backlog (serial, in order)

1. **First E2E test suite — Playwright + Cucumber (`playwright-bdd`), single pilot golden-path
   scenario. ✅ Done.** New top-level `e2e/` directory (its own npm project, matching `backend/`/
   `frontend/`'s split — no workspaces exist to join). Gherkin `.feature` files for BDD
   readability, Playwright's engine underneath for speed/reliability — originally proposed as
   Selenium+Cucumber, switched to Playwright when presented with the tradeoff (auto-waiting vs.
   WebDriver flakiness, no separate driver-binary management in CI). Scope deliberately narrow:
   **Signup → Login → Create portfolio → Import CSV → View dashboard KPIs/holdings** — one
   scenario, proving the whole chain (CI, both dev servers, a dedicated CockroachDB Cloud test
   database, the browser driver, Gherkin step wiring) works before investing in full page
   coverage, mirroring this doc's own Section 2 philosophy ("a trivial health-check endpoint
   round-trips... before any real analysis logic goes in"). Test DB: a second database on the
   same CockroachDB Cloud cluster (not a new local Docker Postgres), migrated via the existing
   `backend/src/db/migrate.ts` (reused as-is, no new DB access pattern) and cleaned up
   per-scenario via a direct `DELETE FROM users WHERE email = $1` (cascades through every child
   table, already the repo's proven cleanup shape). Added 5 `data-testid` attributes (additive
   only, no behavior change) to `LoginPage.tsx`/`SignupPage.tsx`/`PortfolioSelector.tsx`/
   `UploadImportDialog.tsx`/`KpiCards.tsx`/`HoldingsTable.tsx` — the repo had none before. CI: a
   new `e2e` job in `.github/workflows/ci.yml`, gated behind the existing `backend` job, starting
   `continue-on-error: true` until proven stable over several runs. **Positioned here** —
   immediately after Section 2's Python scaffolding, before item 2 (Long-Term Analysis) — so its
   value as a regression net is available through the riskiest upcoming work (items 4-5's
   Momentum/Contrarian TS→Python extractions) and so Long-Term Analysis / Contrarian Comeback
   Analysis (items 2-3, both new pages) get E2E coverage as they're built rather than retrofitted
   later. Scaffolded 2026-07-21. **Confirmed done 2026-07-29**: the dedicated CockroachDB Cloud
   test database and the `E2E_DATABASE_URL` GitHub secret are both provisioned and working —
   verified via GitHub Actions history, the `e2e` job (which fails fast if `DATABASE_URL` is
   unset, per `migrate-test-db.ts`'s own guard) has passed on every run since at least
   2026-07-23. **Tab-shell mechanics now covered, 2026-07-29**: new
   `e2e/features/tab-navigation.feature` (2 scenarios — tab-switch state preservation, API
   Keys modal open/close), reusing `TabShell.tsx`'s existing `data-testid`s so zero new
   `data-testid`s were needed anywhere. All 3 scenarios (golden path + both new) verified
   live against the real test DB. **Deliberately still deferred**: the actual analysis tools
   (Momentum/Contrarian Finder/Long-Term Analysis/Contrarian Comeback returning real results)
   and the cross-tab launchers need either a live FMP test key in CI or Playwright
   route-mocking to exercise meaningfully — neither decided yet. **`continue-on-error: true`
   removed, 2026-10-08**: the signup step had silently drifted out of date with the real
   Self-Registration form (see Section 2's documentation-catch-up note above for the fix), and
   because the `e2e` job tolerated failure the whole time, that drift ran for weeks before anyone
   noticed. Fixed and confirmed green across all 3 scenarios on the very next CI run, then the
   job was made a genuine hard gate — a future regression now fails the build instead of passing
   through silently.
2. **Long-Term Analysis — built greenfield in Python. ✅ Done 2026-07-26** — see Section 1 for full detail. No existing backend service to migrate away from (the source app only has `lt-analysis.html` + the `lt-mt-stock-analyzer` skill), so this was new logic, not an extraction — proved the Node-gateway-to-Python pattern for real. Test gate: `pytest` coverage on the analysis logic itself was the correctness bar, since there was no legacy JS output to diff against.
3. **Contrarian Comeback Analysis — built greenfield in Python. ✅ Done 2026-07-28** — see Section 1 for full detail. Deferred from Phase 3: the full gate-check/fundamental-health/scoring/thesis workflow from `contrarian-analysis.html`, ~500+ lines of logic with zero backend equivalent today. Sized like item 1 (this doc's item numbering, not the E2E item above), not a quick port — same rationale for going straight to Python rather than a throwaway Node version. Test gate: same as item 2, `pytest` coverage is the correctness bar.
4. **Momentum Analysis — extracted from `momentum.service.ts`. ✅ Done 2026-07-29** — see Section 1 for full detail. `calcKellySizing` was not ported (stays client-side). Test gate: the relevant Jest fixtures ported 1:1 into pytest, value-for-value — the TS version stays in place, unmodified, as the rollback path.
5. **Contrarian Finder — extracted from `contrarianFinder.service.ts`. ✅ Done 2026-07-29** — see Section 1 for full detail. Node stayed the sole DB owner (pros/cons comparison favored consistency with every other Python feature over Python getting its own CockroachDB connection). Test gate: the relevant Jest fixtures ported 1:1 into pytest, value-for-value — the TS version stays in place, unmodified, as the rollback path.
6. **Functional Authorization (RBAC) + Admin Console. ✅ Done 2026-08-02** — see Section 1
   above for full detail (schema, `requirePermission`, the `/auth/me` fix, the Admin Console,
   Admin-Master Fallback API Key). **Usage Tracking is only partially done**: the
   `user_evt_usage`/`user_evt_usage_summary_monthly` tables and `usageTracking.service.ts`
   exist and log Contrarian Finder scans, but per-feature usage tracking toward subscription
   tiering wasn't extended to every analysis-triggering controller — that remains open, see
   Section 2.
7. **Contrarian Finder stock universe overhaul. ✅ Done 2026-08-03, from a revised angle** —
   see Section 1 above (Stock Universe reference table, `m_tickers` sync, "Run Scan (+ Mkt
   Cap)", Master Data Delta Update). At the time, this deliberately fixed the *metadata about*
   each universe symbol, not the universe membership itself — the constituent-list question
   itself was resolved separately, two days later: **the SP500 tier expanded from 200 to 400,
   ✅ Done 2026-08-05, see Section 1 above.** `DJ30`/`NDX100`/ETF membership stayed untouched
   (never part of that open question) and remain hand-curated.
8. **Phase 4 — Shared quote cache. ⏸ On hold (deferred by the user 2026-07-29, not started).**
   Behind `GET /quotes`, so concurrent users requesting the same symbol within e.g. 30-60
   seconds hit the cache, not FMP again. Also move the Contrarian Finder's scan-history
   tracking into the DB. **Design already discussed and settled, ready to resume from when
   picked back up:**
   - **Redis vs. Postgres/CockroachDB TTL table → TTL table wins.** CockroachDB Cloud is
     already provisioned/battle-tested in this build; a TTL table adds zero new
     infrastructure, secrets, or failure modes (Redis would mean a whole new service to
     provision, host, and handle "unreachable" for). CockroachDB's native row-level TTL
     (`WITH (ttl_expire_after = '60s')`) is a first-class feature, not a workaround. The one
     real tradeoff (DB read latency vs. in-memory Redis) doesn't matter here — the cache only
     needs to beat a live FMP call, which it does easily either way. Redis's raw throughput
     advantage isn't needed at this project's actual traffic scale.
   - **Structure: UPSERT-keyed by `symbol` (a cache, not an append-only log)** — `CREATE TABLE
     ... (symbol STRING PRIMARY KEY, price DECIMAL, ..., fetched_at TIMESTAMPTZ) WITH
     (ttl_expire_after = '60s')`. Every fresh FMP fetch `UPSERT`s the existing row rather than
     inserting a new one, so table size is bounded by the *count of distinct symbols ever
     looked up* (a few hundred to low thousands, given Contrarian Finder's own `CF_MAX = 450`
     universe cap), never by time or request volume — no unbounded growth to worry about.
   - **Retention rule: the TTL window itself is the whole rule** — no separate cleanup logic
     needed. The read path should still filter on `fetched_at` freshness explicitly
     (`WHERE fetched_at > now() - interval '60 seconds'`) rather than trusting "row exists =
     fresh," since CockroachDB's TTL deletion job runs on its own cron cadence, not instantly
     at the expiry second — it's storage housekeeping, not the correctness mechanism.
   - **Open decision, not yet resolved**: table naming. This doesn't fit the existing
     `m_`/`tx_`/`sys_`/unprefixed convention (`backend/src/db/SCHEMA.md`) — it's shared,
     ephemeral, cross-user cache data, a genuinely new category. A `cache_` prefix was
     floated but not committed to; settle this when `/plan` actually starts.
9. **Phase 5 — Production hardening.** Docker for the rest of the stack (Python services are already containerized from Section 2), structured logging + Sentry, staging/prod environment + database separation, per-IP rate limits on auth endpoints.
10. **Phase 6 — Migration & cutover tool.** One-time "import my existing portfolio" tool reading today's `localStorage['pf-data']`/`['pf-cash']` shape and POSTing it into the new account. Run both versions in parallel briefly, verify parity, then decommission the static-only deployment.

**How to apply:** before starting any item above, open with `/plan` mode to walk through that item's decisions with the user first.

## Portfolio Page Round, Lifecycle Status, Top-6 Sectors, and Admin Manage Portfolio ✅ Done (2026-11-09 → 2026-11-15, uncommitted at time of writing)

**Candlestick freshness + ETF sector (2026-11-09 / 11-11).** `deriveIsFresh()` no longer treats any closed-market candlestick row as fresh; it must have been fetched earlier the same Eastern day. ETF rows in `m_tickers` store FMP's `industry` instead of the issuer-level `sector`.

**Transaction History (2026-11-12 / 11-14).** New `GET /portfolios/:id/transactions` backs a lazily-loaded Transaction History tab on the Holdings table. Default sort is Date descending, then Value descending.

**Portfolio page controls and KPI strip (2026-11-11).** Choose File, Change Template, and Refresh Prices sit in a compact row beside the portfolio selector. The KPI strip shows eight tiles, including Today's $, Today's %, Top Gainer, and Top Loser.

**Top-6 Sectors, Allocation and Performance (2026-11-12 → 11-15).** Allocation has a "Top-6 Sectors" mode with one horizontal bar chart per sector. Performance has a view dropdown (Top-6 Sectors by default, Outlier, All). Top-6 shows per-stock gain or loss for 1D, 5D, 10D, 15D, 30D, 60D, 90D, or 120D (trading days), in dollars or percent. Sector headings show the sector total and are coloured by sign. Performance history now loads with the portfolio from the shared daily cache, with no FMP calls, so the charts work without a Refresh Prices click; a refresh still replaces it with fresh prices. The chart owns its own "Performance" heading, and a scrolling note on the first line shows the cache date.

**Portfolio lifecycle status (2026-11-14, migrations 072–074).** `tx_portfolios.status` takes `Active`, `In-Active` (reserved), or `Soft-Delete`. Portfolio names are unique per user among Active portfolios only, enforced by a partial unique index. Every owner-facing read and write filters on `status = 'Active'`. The owner's Delete action soft-deletes, from the rename form on the Legacy Dashboard and from the Flex pills. Hard delete is now limited to an unresolved Flex creation (`Flex-Err`).

**Admin → Portfolio Admin (2026-11-14).** "Portfolio Templates" is renamed "Portfolio Admin", with sub-tabs "Portfolio Template" (unchanged) and "Manage Portfolio". Manage Portfolio lists every portfolio, with single-select filters for User, Type, Portfolio Template, and Status, and a default sort of user, type, status, then name. It has a Portfolio Template column. Restore and permanent-delete icons appear only on Soft-Delete rows. It is gated by the new `portfolio_admin:manage` permission (migration 074), granted to `admin`.

**Template deletion and the bound-portfolios pop-up (2026-11-14).** A refused template delete returns 409 with a `code`. The pop-up opens only for `TEMPLATE_IN_USE`. The pop-up's own actions follow the lifecycle: an Active linked portfolio is soft-deleted first, and only a Soft-Delete one can be permanently deleted. A soft-deleted linked portfolio still blocks template deletion, because the link would otherwise be cleared and a restored portfolio would be left without its template.

**Known gaps.** The Flex-Err resolution banner's Delete stays a permanent delete for abandoned creations, while the new trash icon on the Flex pills soft-deletes. The owner's trash icon was verified by unit tests only, not in the browser. Approved templates have no Delete button in the UI.

## Summary Pills, Number Formats, Template Expander, and Sectors 7-12 ✅ Done (2026-11-15 → 2026-11-16, uncommitted at time of writing)

**Summary pills (2026-11-15/16).** The twelve pills sit in two groups of six: Allocation's group above the Allocation card, Performance's group above the Performance card. Each group is one line on a wide screen and scrolls sideways on a narrow one. Labels are bold. Widths are flex weights (widest 5, the rest 4, i.e. 80%) with a 7rem minimum. The Top Sector $ + and $ − pills are two-line sector pills (name on a deep-teal chip, signed dollar change below) and use the top 12 sectors.

**Number formats (2026-11-16).** `formatCurrency` shows whole dollars. `formatPrice` keeps two decimals for prices, average cost, and per-share values. Percentages show two decimals on the portfolio screens, the stock preview, and the Performance tooltips. The short "K" form is kept for sector headings, chart axes, and `fmtSectorTotal`. The Contrarian Comeback and Long-Term Analysis percentages still show one decimal; that is a known remaining difference.

**Dates (2026-11-15).** Manage Portfolio and Portfolio Template use `formatDateTime24`: 24-hour time with fixed English month abbreviations, so September reads "Sep" in every locale.

**Template expander (2026-11-15).** Each Portfolio Template row has a chevron button that opens the portfolios created from that template (owner, name, status, created, last updated, holdings, market value). It reuses the bound-portfolios endpoint and loads only when opened.

**Manage Portfolio columns (2026-11-15).** Last Updated, Holdings, and Market Value, computed in SQL with correlated subqueries (`HOLDINGS_METRICS_SQL`), returned by both the admin list and the bound-portfolios endpoint.

**Sectors 7-12 (2026-11-16).** `rankSectors`, `getTopSectors(holdings, count)`, `getNextSectors`, and `hasNextSectors` in `lib/sectorBars.ts`. The Allocation card and the Performance dropdown offer "7-12 Sectors" only when the portfolio has a seventh sector. Analysis of the Fidelity portfolios showed eleven sectors, so there is no value in a 13-18 view.

**Known gaps.** The Contrarian Comeback and Long-Term Analysis percentages still show one decimal. The Performance view does not yet fall back to Top-6 automatically if a portfolio loses its seventh sector while 7-12 is selected.
