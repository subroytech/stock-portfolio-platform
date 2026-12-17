# 2. Functional Code Workflow

*Written for a beginner. Read `01-Environment-Details.md` first if you haven't — this doc
assumes you know what the frontend/backend/analysis-service split is.*

This document explains **how a click in the browser turns into a database change (or an
answer), and how the code is organized so that's traceable.** It ends with two full
walk-throughs of real features.

---

## 2.1 The layering pattern (used almost everywhere in the backend)

Nearly every backend feature is built out of the same four layers, always in this order:

```
Route  →  Middleware  →  Controller  →  Service  →  Database / external API
```

| Layer | Lives in | Job | Analogy |
|---|---|---|---|
| **Route** | `backend/src/routes/*.routes.ts` | Declares "this URL + this HTTP verb exists" and which controller function handles it | A street address |
| **Middleware** | `backend/src/middleware/*.ts` | Code that runs *before* the controller, on every matching request — checks "is this user logged in?", "are they allowed to do this?", "are they sending too many requests?" | A security guard at the door |
| **Controller** | `backend/src/controllers/*.controller.ts` | Reads what the browser sent, calls the right service function, and shapes the response (success JSON, or the right error code) | A receptionist — takes your request, hands it to the right department, brings back the result |
| **Service** | `backend/src/services/*.service.ts` | The actual logic: SQL queries, calls to FMP/Finnhub, calls to the Python service, calculations | The department that actually does the work |

**Why split it up this way, instead of one big function?** Each layer only knows about the
layer directly below it. A controller never writes raw SQL. A service never reads
`req.headers`. This means:
- You can test a service's logic (e.g. "does this discount math work?") without needing a
  fake HTTP request at all.
- Changing *how* something is stored (a new table, a different query) never requires
  touching the route or controller.
- Every route's security rule is visible in one place — `app.ts` — instead of buried
  inside individual functions.

You can see this pattern declared explicitly in `backend/src/app.ts`, where every route
group is wired up like:

```ts
app.use('/portfolios', requireAuth, rateLimiters, portfolioRoutes);
```

Read right-to-left-to-right: *any* request to `/portfolios/...` first passes through
`requireAuth` (must be logged in), then `rateLimiters` (not making too many requests), and
only then reaches `portfolioRoutes`, which routes it to the specific controller function
for that exact URL.

---

## 2.2 The frontend's matching pattern

The frontend mirrors this same idea, just with different names:

| Layer | Lives in | Job |
|---|---|---|
| **Page** | `frontend/src/pages/*.tsx` | One file per screen — assembles components, decides what's shown |
| **Component** | `frontend/src/components/*.tsx` | A reusable, self-contained piece of UI (a table, a chart, a modal) |
| **API function** | `frontend/src/api/*.ts` | The *only* place that actually calls `fetch()` against the backend — one file per feature area |
| **lib helper** | `frontend/src/lib/*.ts` | Pure logic with no UI and no network call (e.g. `kelly.ts`'s position-sizing math, `csvHeaders.ts`'s header-normalizing) |

Pages never call `fetch()` directly — they call a function from `api/`, wrapped in
**TanStack Query** (`useQuery`/`useMutation`), which handles loading states, caching, and
re-fetching automatically.

---

## 2.3 Authentication & authorization, in plain terms

These are two different questions the app answers separately:

- **Authentication ("who are you?")** — Signup/Login (`POST /auth/signup`, `POST
  /auth/login`) hash the password with **bcrypt** (so the real password is never stored),
  and on success issue a **JWT** (a signed token proving "this is user #42") stored in an
  **httpOnly cookie** — a cookie JavaScript in the browser can't read or tamper with,
  which protects against a common attack (XSS token theft). Every subsequent request
  automatically carries this cookie; the `requireAuth` middleware checks it's present and
  valid before letting the request through.

- **Authorization ("are you allowed to do *this specific thing*?")** — This is a full
  **RBAC system** (Role-Based Access Control): every user has one or more **roles**
  (`admin`, `user`, `admin-master`, `user-contra-withKey`, ...), each role has a set of
  granted **permissions** (`contrarian_finder:scan`, `portfolio_upload:flex`, `roles
  :manage`, ...), and each permission is tied to a specific backend **function**. The
  `requirePermission('some:permission')` middleware checks the *database* for whether the
  logged-in user's role(s) actually grant that permission — nothing is hardcoded like "if
  role === 'admin'". This is why new permissions can be added, and granted/revoked per
  role, entirely from the Admin Console UI, with no code changes.

  The frontend mirrors this for UI purposes only (hiding buttons/tabs a user can't use) —
  but the *real* enforcement always happens on the backend, since a user could otherwise
  just call the API directly and skip the UI.

- **"Login-as" (impersonation)** — a special, narrower case of authentication: a single
  `admin-master` account (and only that role — enforced backend-side, not just hidden in
  the UI) can temporarily *become* another user for troubleshooting, without their
  password. Under the hood, the same JWT gains one extra field, `impersonatedBy` (the
  admin's own id) — there's no second cookie or session store, just one token that can
  prove both "who you're acting as" and "who's really behind the wheel." These sessions
  expire much sooner than a normal login (`IMPERSONATION_EXPIRES_IN`, default `1h` vs. the
  normal `7d`), and impersonating another admin is blocked outright — this is a support
  tool, not a privilege-escalation path.

- **Self-registration and the `'pending'` gate** — public signup (`POST /auth/signup`) now
  collects a full name and a 15-25 character password meeting several rules (see
  `backend/src/utils/passwordPolicy.ts`), plus answers to 5 personal security questions the
  user picks themselves (reduced from 7, 2026-08-30 — see `auth.controller.ts`'s
  `REGISTRATION_QUESTION_COUNT`). The new account is created with `status: 'pending'` and,
  unlike the old signup, is **not** given any role. `login()` deliberately still lets a
  `'pending'` account authenticate (get a valid cookie) — it's the frontend's
  `ProtectedRoute.tsx` that renders nothing but a "your registration is under review" page for
  such a session, until an admin assigns a role and flips the status to `'active'` via Manage
  Users. Forgot Password reuses those same 5 security questions instead of an email link (this
  repo has no email-sending capability) — 3 are randomly challenged (`CHALLENGE_QUESTION_COUNT`),
  all 3 must match.

---

## 2.4 Walk-through #1: Logging in

A concrete trace through every layer, for the simplest possible feature.

1. **Browser**: user types email/password on `LoginPage.tsx`, clicks Login.
2. **Frontend API layer**: `frontend/src/api/auth.ts`'s `login()` function sends `POST
   /auth/login` with the credentials.
3. **Backend route**: `auth.routes.ts` maps `POST /login` (mounted at `/auth` in `app.ts`)
   to `auth.controller.ts`'s `login` function. Note this route is *not* behind
   `requireAuth` — you can't require a login to... log in.
4. **Controller**: reads `req.body.email`/`req.body.password`, calls
   `auth.service.ts`'s `loginUser()`.
5. **Service**: looks up the user row by email, uses `bcrypt.compare()` to check the
   password against the stored hash, and if it matches, signs a JWT with
   `jsonwebtoken`.
6. **Controller**: sets that JWT as an httpOnly cookie on the response, and sends back the
   user's basic profile.
7. **Frontend**: TanStack Query's mutation succeeds, the app redirects to the Dashboard.
   Every future request from this browser tab now automatically includes that cookie.

---

## 2.5 Walk-through #2: Uploading a portfolio via "Flex" (the newest, most complex feature)

Flex is worth walking through because it touches almost every part of the system at once:
multiple pages, a multi-step wizard, template governance, and RBAC.

**The problem Flex solves**: the original ("Legacy") importer only understands a few
specific brokers' exact CSV formats. Flex lets a user upload *any* CSV/Excel file with a
header row, manually map its columns to the app's fields once, and reuse that mapping
("template") automatically on every future upload.

**The flow:**

1. User picks **Portfolio → Flex** (a sub-tab only visible if their role has the
   `portfolio_upload:flex` permission — enforced both by the frontend hiding the tab *and*
   the backend rejecting the request if bypassed).
2. **New mapping path**: they upload a file. `ColumnMappingWizard.tsx` reads its header
   row and shows it next to the app's required fields (Symbol, Quantity, Current Price)
   and optional ones (Purchase Price, Name, Sector, Purchase Date). The user drags/matches
   each one.
3. **"Inspect Data"** — a pure in-memory preview, no database writes yet. This calls `POST
   /portfolios/flex` with `dryRun: true`, which routes to `portfolioTemplate.controller.ts`
   → `flexParser.service.ts`'s `parseFlexCsv()`, which reuses the *exact same* row-parsing
   logic (`buildHoldingsFromMappedRows()`) that the Legacy importer uses — just fed a
   user-defined mapping instead of the Legacy importer's built-in header aliases. Shows a
   top-5-row preview.
4. User proceeds for real (no `dryRun`) → `portfolio.service.ts`'s
   `createPortfolioFlex()` actually writes to `tx_portfolios`/`tx_holdings` — the same
   tables and the same downstream code (`importHoldings()`) Legacy already used and had
   tested.
5. The Dashboard renders from that real, freshly-written data.
6. **The forced decision**: the user must now either —
   - **Save Template** — persists the mapping into
     `m_portfolio_template_mapping_master`/`_dtls` at `Pending Approval` status, and marks
     the portfolio `flex_template_status = 'Flex'`. Only an admin can later flip a
     template to `Approved` (visible to other users) or `Rejected`, via
     `PortfolioTemplateApprovalPage.tsx` → `PUT /portfolio-templates/:id/status`.
   - **Delete Portfolio** — if the mapping was wrong, there's no "edit" — just delete and
     retry with a corrected mapping. Nothing wrong is ever saved as reusable.
   - If the user just navigates away without choosing, the portfolio is left flagged
     `flex_template_status = 'Flex-Err'` — a "needs attention" state a banner can detect
     later (`FlexResolutionBanner.tsx`), rather than silently pretending everything's fine.
7. **Later uploads**, once a template is bound, skip the whole wizard — the saved mapping
   is applied automatically.

This single feature demonstrates the general pattern this whole app follows: **Node
(backend) owns all data access and business rules; the frontend is a thin, permission-aware
presentation layer; nothing trusts the frontend's own UI restrictions as actual security.**

**Extended since the walk-through above was written**: real broker files surfaced two more
patterns the wizard needed to handle, so step 2's "map columns" screen actually grew into a
6-step guided sequence — **Header → Footer → Cash → Map Columns → Inspect Data → Confirm
Mapping** — with a visible progress-bar stepper, plus two new optional marker steps: a
*footer marker* (click the row where a trailing "Totals"/disclaimer block starts, so it gets
excluded from parsing) and a *cash-row marker* (click the row holding a cash/money-market
balance, either as its own column or embedded inside another cell's text, e.g. `"CASH &
CASH EQUIVALENTS $12,345.67"`). Both are saved as part of the template (`footer_marker_row`,
`cash_config` on `m_portfolio_template_mapping_master`), so a reused template auto-applies
them without re-asking. The Admin Console's Portfolio Templates tab also gained template
hard-delete, a pop-up showing every portfolio still bound to a template before deleting it,
and a section listing any Flex portfolio abandoned mid-flow (`flex_template_status =
'Flex-Err'`) so it's never invisible.

---

## 2.6 Where the Python service fits in

`analysis-service/` (FastAPI) is used only for **pure, stateless number-crunching** — it
never touches the database or calls FMP/Finnhub itself. The pattern is always:

1. A Node service (e.g. `longTermAnalysisData.service.ts`) fetches whatever raw data is
   needed (stock prices, fundamentals) from FMP/Finnhub, using the calling user's own
   stored API key.
2. Node sends that raw data to the Python service over HTTP (e.g. `POST
   /analysis/long-term/:symbol`, proxied through `analysis.controller.ts`).
3. Python (e.g. `app/scoring/long_term.py`) runs the scoring math and returns a result —
   no side effects, same input always gives the same output.
4. Node relays that result back to the frontend.

Three features currently work this way: **Momentum**, **Long-Term Analysis**, and
**Contrarian Finder**'s scoring math. Each was first proven working entirely inside Node,
then had its pure-math portion extracted into Python once the pattern was validated — see
`Architecture.md` for the reasoning behind doing it in that order.

---

## 2.7 Config Properties — changing business rules without a code deploy

Some numbers in this app were originally hardcoded constants in TypeScript — e.g. "keep the
60 most recent admin scan-history rows" or "which roles fall back to the shared admin key."
Changing either used to mean editing code and redeploying. The **Config Properties**
framework moves values like this into the database instead: `admin-master` (and only that
role) can view/change them from the Admin Console's Config Properties tab, and the backend
always reads the *current* value live (no caching, no restart needed) via a small pair of
helper functions, `getConfigInt()`/`getConfigStringList()`. Every change is kept as a full
version history (never overwritten, only superseded), so it's always clear what the value
was at any point in time and who changed it. This is deliberately reusable infrastructure,
not a one-off fix — new tunable values can be added the same way going forward.

---

## 2.7a Four features shipped 2026-09-07

**Stock Analysis tab** — a new gated top-level tab (`stock_analysis:view`, migration 041,
same zero-default-grant pattern as Config Properties/Login-as — hidden entirely without the
permission). Shows 4 independent, simultaneous stock-preview quadrants, each an on-demand
ticker lookup with its own session-persisted slot. `StockPreviewChart.tsx`'s body was
extracted into a reusable `StockPreviewBody.tsx` so the existing standalone preview modal and
the 4 new quadrants share one implementation instead of duplicating it.

**Shared daily FMP cache** — Long-Term Analysis and Contrarian Comeback both make a lot of
FMP calls per run (financials, ratings, peer data, price history) that don't actually change
within a trading day. `fmpDailyCache.service.ts` gives both features one shared table,
`m_fmp_daily_cache` (one row per symbol + endpoint, refreshed once per US-Eastern calendar
day, **shared across every user** — market data is the same no matter who asks for it). Only
each feature's own live quote for its subject stock stays realtime during market hours;
everything else is served from the cache once someone's looked it up that day. A second,
smaller cache (`contrarianComebackCache.ts`, 30-minute, per-user, in-memory — not the same
mechanism) separately stops Contrarian Comeback's own two-step Gate→Submit flow from
re-fetching the same data twice within one user's own round trip.

**Flex Portfolio quota status indicator** — Flex Portfolio template/portfolio creation has
had admin-configurable caps for a while, but the only feedback a user got was a failed
request (`409`) after already trying. A new `GET /flex-quota/status` endpoint now backs a
small `QuotaIndicator` shown right on the Save Template and Create Flex Portfolio screens, so
the relevant button disables itself once the user is at their limit, instead of only finding
out from an error.

**Usage Audit rework** — the admin-facing Usage Audit dashboard tracks how much each user
uses each feature. It used to update its monthly summary table in real time on every single
action; this was changed so the summary only gets updated once a day by a batch job (matching
how a 3-day-retention raw log was always meant to work), and the dashboard now shows three
separate numbers per user — how many times they used a feature ("Function Calls"), and how
many real FMP calls vs. Finnhub calls that cost — instead of one blended number that mixed
the two together in a way that could look backwards.

---

## 2.7b Usage Dashboard redesign + shared FMP cache extended, 2026-09-09 through 2026-09-12

**Login-as live verification closed.** The impersonation feature (Section 2.7's predecessor
work) had been built and unit-tested but never walked through live with two real accounts.
That's now done: an `admin-master` account impersonated a plain user, confirmed the banner and
Dashboard genuinely reflected the target's own data, "Return to my account" restored the
admin-master session cleanly, and the `user_evt_impersonation_log` audit row was confirmed to
get a non-null `ended_at` after returning (checked via a direct DB query).

**Usage Audit's Dashboard sub-tab redesigned — every chart is now independently controlled.**
The Dashboard sub-tab (2026-09-09) originally showed 2 pie charts per row (Non-Admin Users /
Admin+Admin-Master, split by role) sharing one page-level month picker. That became 3 charts
per row at ~33% width each, and — per explicit direction — **every one of the 6 cards (3
charts × 2 rows) got its own independent embedded control**, so any card can show a different
period or month at the same time as any other:
- Chart 1 (pie): a period picker — Last 3 Days / Today / Yesterday / Day Before Yesterday,
  backed by a new `GET /usage-audit/day?offset=0|1|2` reading straight from the raw event log
  (safe, since raw rows are never swept until they're 3+ days old).
- Chart 2 (pie): a month picker, moved inside the card from the old page-level control.
- Chart 3 (new): a **bar chart** by user, same combined FMP+Finnhub metric as the pies — since
  users are identified by email (too long for x-axis tick labels), identification is via
  tooltip-on-hover plus a color-coded legend below the chart instead. Its own control combines
  both the 4 day-based options and any available month in one dropdown.

A real bug surfaced by these new independent dropdowns: `getAvailableUsageMonths()` returned
its `DATE` column as a raw value that `node-postgres` parses into a JS `Date`, which
JSON-serializes with a timezone shift — so it never matched the frontend's plain-string
"is the current month already listed" check, silently duplicating the current month in every
picker. Fixed by casting to `month::text` in SQL.

**`GET /quotes` — the last Usage Audit gap — now tracked.** This standalone batch-quote
endpoint (Phase 1, predating almost everything else in this app) had zero usage tracking. It
now logs a `'quotes'` feature event with the real (non-cached) FMP call count.

**The shared daily FMP cache extended into `marketData.service.ts` — real call reduction for
Refresh Prices, Momentum, and Stock Preview.** A direct question about reducing FMP call
volume on Refresh Prices led to two findings: (1) real overlap exists — the same popular
symbols (e.g. MSFT, TSLA, PCG) are held across many different portfolios, so multiple
Refresh Prices clicks were independently re-fetching identical data with zero sharing; and
(2) `getQuotes()`/`getHistorical()` in `marketData.service.ts` are shared by **four** features
— Refresh Prices (Legacy and Flex both use the same route), Momentum, Stock Preview, and
`GET /quotes` — not just Refresh Prices. Both functions were extended to route through the
shared daily FMP cache (`fmpDailyCache.service.ts`, built for Long-Term Analysis/Contrarian
Comeback in 2.7a above) so all four benefit at once:
- `getQuotes()` stays live during market hours and folds into the day-cache after close, same
  policy as Long-Term Analysis/Contrarian Comeback's own quote calls — and now sharing those
  exact same cache rows.
- `getHistorical()` always fetches the shared `limit=1000` internally, regardless of the
  caller's own smaller limit (130 for Refresh Prices/Momentum, 96 for Stock Preview), then
  slices the most recent N bars locally. This avoids a cache-collision bug already found once
  for `grades`'s limit param, this time applied preemptively.

Both functions now report back how many of their calls were genuinely real vs. served from
cache, so every caller's usage-tracking numbers reflect actual cost. Live-verified: a
`GET /momentum/AAPL` call populated the cache, and an immediate `GET /stock-preview/AAPL` call
(a different feature, requesting a different amount of history) was served entirely from that
same cache entry with zero additional real FMP calls — confirmed by direct DB query.

**Separately, the backend now survives a transient DB connection blip.** `pool.ts` gained a
`pool.on('error', ...)` handler — without one, an idle client hitting a network error crashes
the whole Node process (this had actually happened once). The pool now logs and discards the
broken client instead, opening a fresh one on the next query.

---

## 2.7c Stock Analysis Candlestick Charts + Support Module improvements, 2026-09-18–19

**Candlestick Charts** — a new panel on the Stock Analysis tab, alongside the existing 4 preview
quadrants, for viewing a symbol's real candlestick chart across 6 timeframes (5 minute through
1 day) with 9 toggleable indicators (Moving Averages, Bollinger Bands, VWAP, Pivot Points,
Fibonacci, RSI, MACD, and — added in a third round — Volume MA and OBV). Built across three
rounds in one day:

- **Round 1** built the core feature: a new shared cache table for the 5 sub-daily timeframes
  (the existing daily cache is reused as-is for the 1-day timeframe), a per-interval bound on how
  much history is fetched/shown so a 5-minute chart doesn't show 10+ days of noise, and a per-user
  rate limit on the only action that ever makes a real, billed API call (fetching fresh data —
  just opening the chart, or switching to an already-cached timeframe, is always free).
- **Round 2** fixed two follow-on visual problems: a real elapsed-time x-axis was drawing weekend/
  overnight gaps to scale, squashing each trading session into a narrow sliver and making moving-
  average overlays look like a flat staircase — fixed by positioning bars by their plain sequence
  number instead, recovering the real date only for tick labels and tooltips. A real pairing bug
  was also found and fixed here: an indicator line was being matched up with the wrong candlestick
  bar for every point except the exact middle of the chart.
- **Round 3** added Volume MA (a smoothed trend line over the Volume panel's bars) and OBV (a
  cumulative up/down-day running total, shown on its own axis) — the first two indicators in this
  feature that actually correlate with trading volume rather than price.

A real bug was found and fixed during this work: a chart that had been looked up *before* one of
these rounds shipped could crash when reopened, because its cached data was still in an older
internal shape the newer code didn't expect. Fixed so the app quietly recomputes that data fresh
from what's already cached (at no extra cost) instead of crashing — meaning an old, previously-
looked-up chart just works again the next time it's opened, with nothing for anyone to manually
fix.

**Support Module improvements** — the existing Support Tickets feature (any user can message an
admin; only a permission-holding role can see/manage everyone's tickets) gained two things: the
admin's ticket list and detail view now show who each ticket is from, and a user now sees a small
red count badge on their own "Support" link the moment an admin replies — the same kind of badge
an admin already saw for brand-new incoming tickets, just mirrored for the other side of the
conversation.

---

## 2.7d Candlestick Pattern Detection + Pattern Q&A, 2026-09-20 through 2026-10-03

Built across many short rounds (new patterns were added one or two pairs at a time, same build →
test → seed → live-verify cycle every time) — worth walking through as one unit since the end
result is a genuinely layered system: pure detection math, a display layer that's intentionally
decoupled from it, and a separate LLM-backed Q&A feature sharing the same content.

**Pattern detection is pure geometry on `{open, high, low, close}`, nothing else.** Two files do
all of it, both in `frontend/src/lib/`:

- `candlestickPatternDetection.ts` — single-bar patterns (Doji, Hammer, Marubozu, ...) via
  `detectSingleBarPattern()`, a fixed if/else-if chain checked in a specific order so a candle
  never matches more than one shape, plus `CandlestickPatternKey` (the master list of every
  pattern's internal identifier), `PATTERN_LABELS` (the one place each key's real display name
  lives — always identical to that pattern's name in the database, for Q&A consistency), and four
  arrays grouping keys by tier: `PATTERN_KEYS` (Simple), `COMPLEX_PATTERN_KEYS` (Composite — the
  name is a leftover from before that tier was renamed "Composite," kept to avoid a
  rename-for-its-own-sake), `ADVANCED_PATTERN_KEYS`, `FIVE_CANDLE_PATTERN_KEYS` (Complex).
- `candlestickComplexPatternDetection.ts` — every multi-candle pattern, via one function,
  `detectComplexPatterns(chronologicalBars)`, that runs **three independent sliding windows**
  (2-bar, 3-bar, 5-bar) over the same bar array in a single pass. Each window has its own
  if/else-if chain of detector functions (e.g. `detectBullishEngulfing`, `detectMorningStar`,
  `detectRisingThreeMethods`), and — a real design choice worth calling out — **a match from one
  window never suppresses a match from another window at the same bar index**: a 2-bar Harami and
  a 5-bar Three Methods pattern can both legitimately complete on the very same candle, and both
  get reported. Newer detectors frequently **reuse** an existing, already-tested detector as a
  base requirement and layer a stricter condition on top, rather than re-deriving the geometry from
  scratch — e.g. `detectBullishAbandonedBaby` calls `detectMorningStar` internally and additionally
  requires a genuine (not just body-level) gap on both sides of the middle candle; because the
  added condition is strictly *more* restrictive, a true Abandoned Baby is mathematically
  guaranteed to also satisfy the weaker Morning Star check, so checking the stricter one first in
  the chain makes it win without the two ever actually conflicting.

**The chart display layer never runs detection itself** — `CandlestickPopup.tsx` calls
`detectComplexPatterns()` once per open chart and then just decides which of the returned matches
to actually draw, based on which checkboxes are currently ticked in that tier's own picker
(`visiblePatterns`/`visibleComplexPatterns`/`visibleAdvancedPatterns`/`visibleComplex5Patterns` —
four parallel `Set<CandlestickPatternKey>` state values, one per tier, each defaulting to "all" for
Simple and "none" for the other three). Each tier renders as its own horizontal strip below the
price chart via a shared `MultiCandlePatternPanel` component — badges are positioned using the
*price chart's own* Chart.js pixel-for-value function, which only stays accurate because every
strip (including the price chart itself) is wrapped in an identical `TierLine` component that
reserves the same fixed-width label column on the left — without that, a strip's own label would
shift its content rightward relative to the chart above it and silently misalign every badge from
its candle.

**Pattern Q&A has two independent paths that both read from the exact same database rows**
(`m_candlestick_pattern` + `m_candlestick_question_answer_entry`), but answer questions completely
differently:

- **Browse** (`GET /candlestick-question-answer/entries`) is a plain, ungated SQL search/filter —
  instant, zero LLM cost, and it's also what seeds every pattern's content in the first place
  (`backend/src/db/seedCandlestickQuestionAnswer.ts`'s `SEED_PATTERNS` array, one entry per
  pattern with exactly 5 Q&A pairs — Definition/Interpretation/Reliability/How to Use/Common
  Mistakes — written once and pushed live via `npm run seed:candlestick-question-answer`, which
  can be scoped to just the new patterns in a given round via CLI args).
- **Ask** (`POST /candlestick-question-answer/ask`) is a genuine agentic loop against Claude
  (`candlestickQuestionAnswerAsk.service.ts`) — the model gets exactly 3 tools: a non-terminal
  `search_question_answer_entries` (which calls the *same* search function Browse uses, scoped to
  the caller's chosen trading horizon), and two mutually-exclusive terminal tools, `provide_answer`
  and `unable_to_answer`. The model's own choice of which terminal tool to call **is** the
  sufficiency judgment — there's no separate confidence score computed anywhere. A plain-text reply
  with no tool call at all is treated as a failure, not a real answer, since `provide_answer` is
  the only way this design considers an answer legitimately given. This path is rate-limited
  per-user (`candlestickQuestionAnswerRateLimit.service.ts` — counts rows in
  `user_evt_candlestick_question_answer_log` within a rolling, admin-configurable window, currently
  10 questions per 10 minutes, `admin`/`admin-master` exempt) since every call is a real, billed
  Anthropic request resolved through the same bring-your-own-key + admin-master-fallback machinery
  every other FMP/Finnhub-consuming feature already uses (`getDecryptedKey(userId, 'anthropic')`).

**Diagrams are a third, completely separate system** — `candlestickPatternDiagrams.ts` hand-
describes each pattern's shape as plain geometry (a small array of `{high, bodyTop, bodyBottom,
low, direction}` objects, one per candle, on a fixed 0–100 scale), rendered as inline SVG by
`CandlestickPatternDiagram.tsx`. It's keyed by the pattern's display name (the same string that's
in the database), not by its detection key, and it fails open — a pattern with no diagram entry
just renders without one, never an error. This is why a brand-new pattern needs its own small
diagram-authoring step even after its detection and Q&A content both already exist.

**Adding a whole new tier needed almost no schema work.** When the 4th tier ("Complex," 5 candles)
was added, `complexity_tier` turned out to need no database migration at all — it's a plain
`VARCHAR(10)` with no `CHECK` constraint, validated entirely in application code
(`COMPLEXITY_TIERS` in the backend service, mirrored by hand in the frontend's own copy of the same
array, same "two hand-maintained copies, no shared-types pipeline" convention this whole app
already follows everywhere else) — and `'Complex'` already fit the column width the exact same way
`'Composite'` (the renamed 2-candle tier) already did. The two existing Pattern Q&A page surfaces
that list tiers (the Browse table's Complexity filter, the Admin Console's create-pattern dropdown)
needed zero code changes either, since both were already generated by mapping over that same array
rather than hardcoding the 3 values that existed before.

**The in-popup Symbol Switcher** (`CandlestickPopup.tsx`) replaced the chart header's static ticker
text with a small dropdown that calls the same `useCachedSymbolsList()` hook the left-hand panel
already uses (react-query shares the one underlying request, so this costs nothing extra). The
popup tracks which symbol it's showing as its own internal state, seeded once from the `symbol`
prop it was originally opened with — switching symbols from inside the dropdown never needs to
notify the parent list component at all, and deliberately leaves the current interval/indicators/
pattern-picker selections untouched rather than resetting them the way opening a brand-new chart
from the left-hand panel does.

## 2.7e Pattern Q&A becomes deterministic-first, with an admin-switchable LLM provider, 2026-10-04
## through 2026-10-12

The Ask feature described in 2.7d above was always a genuine agentic LLM loop. This round, across
several linked builds, made the LLM the *last* resort instead of the only option, and made which
LLM provider gets called an admin config choice rather than a hardcoded one.

**Resolution is now a 3-layer cascade, cheapest first**, all inside `askQuestion()`
(`candlestickQuestionAnswer.controller.ts`):

1. **Cache** (`candlestickAskedQuestion.service.ts`'s `findCachedAnswer()`) — a lookup against
   `m_candlestick_asked_question`, keyed on `normalized_question_text` alone (horizon was dropped
   from the key 2026-10-10 — see below). A hit replays the stored answer/resolution origin
   verbatim, except it re-enriches the per-pattern horizon-relevance badges on the fly if the
   current request's horizon differs from the one the row was originally written under.
2. **Question templates** (`candlestickQuestionTemplate.service.ts`'s `matchTemplate()`) — tries
   every active row in `m_question_template` (admin-managed, one regex + a declarative
   `fixedFilters`/`groupFilters` mapping onto `filterPatternsByMetadata()`'s own filter fields) in
   priority order, substituting matched capture groups into a stored `answer_template` string.
   Runs **unconditionally for every role holding `:ask`**, regardless of whether that role also
   has LLM access — this was a deliberate fix (2026-10-08) after discovering the original design
   sent any LLM-permitted role straight past this cheap, free layer, making it strictly worse off
   than a non-LLM role for any question a template could already answer.
3. **The LLM** (`candlestickQuestionAnswerAsk.service.ts`'s `ask()`) — reached only on a template
   miss, and only if the caller's role additionally holds `candlestick_question_answer
   :llm_calling` (a `PERMISSION_REQUIRES` child of `:ask`, same generic parent/child mechanism
   `contrarian_finder:scan_history` already established). A miss here is an honest
   `unable_to_answer`, never a guess.

Every resolution — including a template match or an `unable_to_answer` — is written to the cache
via `recordAskedQuestion()`, so even a repeat of a previously-*failed* question gets a fresh
attempt (and, since 2026-10-10, a successful retry now genuinely overwrites a frozen failure in
place — see below — rather than being silently discarded).

**`filterPatternsByMetadata()` grew two matching improvements it now shares with both the
template layer and the LLM's own `filter_patterns_by_metadata` tool** (added in the earlier
2026-10-04/05 phase, backed by 6 new deterministic columns on `m_candlestick_pattern` —
`signal_type`, `directional_bias`, `requires_gap`, `trend_context`, `synonyms`,
`mirror_pattern_id`):

- **Horizon became informational, not exclusionary** (2026-10-08) — a pattern no longer gets
  silently dropped from a result just because it isn't tagged relevant for the request's chosen
  horizon. Instead, `getPatternHorizonRelevance()` annotates each already-matched pattern name
  with `true`/`false`/`null` (the last when horizon is `'all'`), rendered as a colored badge on
  the frontend.
- **Typo-tolerant pattern-name matching** (2026-10-10) — an exact/`ILIKE` check runs first,
  falling back to word-by-word Levenshtein distance only on a genuine miss. A whole-string
  `pg_trgm` similarity approach was tried and rejected after live testing showed it scored
  genuinely *different* same-shaped pattern names (e.g. "Three Inside Up" vs. "Three Outside Up")
  higher than real typos — per-word edit distance cleanly separated the two cases instead.

**LLM provider and model are both independent Config Properties** (2026-10-08) —
`candlestick_question_answer_llm_provider` (`'anthropic'` \| `'openai'`) and `...llm_model`.
`llmModel.service.ts`'s `getLanguageModel(provider, apiKey, modelId)` is the one place that
branches on provider, built on Vercel AI SDK's `generateText`/`tool`/`stepCountIs` rather than a
hand-rolled loop — replacing the Ask service's previous direct `@anthropic-ai/sdk` usage and the
now-deleted `anthropicClient.service.ts`. A tool declared with no `execute` function naturally
ends the SDK's own multi-step loop, which is why both terminal tools (`provide_answer`/
`unable_to_answer`) needed no redesign, just a library swap. **Pinned to `ai@6.0.302` +
`@ai-sdk/anthropic@3.0.128` + `@ai-sdk/openai@3.0.124`** specifically — the newer majors ship
ESM-only, which this backend's CommonJS build (`ts-node-dev --transpile-only`, `tsconfig.json`'s
`"module": "commonjs"`) cannot `require()` at runtime.

**`llmProviderModels.service.ts`** is a separate, simpler piece — plain `fetch()` calls (no SDK
needed for a one-off catalog lookup) against each provider's own models-list endpoint, backing
`POST /subscriptions/:provider/models` on the My API(s) page ("Get Allowed Models"/"Check Saved
Key"). `getOwnDecryptedKey()` (as distinct from the regular `getDecryptedKey()`) deliberately
never falls back to the Admin-Master Fallback key here — checking "my" key must never silently
show results for someone else's key.

**Two cache-table fixes, 2026-10-10, both in `candlestickAskedQuestion.service.ts`**:

- **Horizon dropped from the matching key** (migration `070`) — once horizon stopped filtering
  anything (above), keeping it in the cache's uniqueness constraint was actively harmful: the
  identical question, asked under a different horizon than before, missed a cache hit it should
  have gotten. The migration also merges one real pre-existing duplicate pair found live in the
  dev DB before dropping the old `(text, horizon)` index.
- **A later success now upgrades a frozen failure** — `recordAskedQuestion()`'s `ON CONFLICT ...
  DO UPDATE` previously only ever bumped `question_asked_count`/`last_asked_at`; a retry that
  actually succeeded (e.g. after an admin reconfigured the model or activated a template) never
  wrote its better outcome back, leaving the row frozen at `Unable_To_Answer` forever. Fixed with
  a `CASE WHEN ... question_status != 'Answered' AND EXCLUDED.question_status = 'Answered'`
  guard per upgradeable column — "first *successful* answer wins," not "first answer, period."

---

## 2.7f Silent-failure fix: failures surfaced, FMP throttling, Incomplete runs, 2026-12-06

**The incident.** A Contrarian scan returned 453 of 481 symbols as `filterFail`, and an "All
Portfolio" Refresh Prices left most holdings on Thursday's prices. Both fired hundreds of FMP
calls at the same instant (the scan: 125 stocks x 2 calls per batch; the refresh: every portfolio
in parallel). Node's `fetch` hit connect timeouts, and the code swallowed every rejection
(`Promise.allSettled`), so a failed load looked like a normal result.

**1. Throttle** — `marketData.service.ts` exports `fmpThrottled(task)`, wrapping every real FMP
network call (inside the cache's fetch function, never a cache lookup):
`limitFmp` (a `createLimiter(20)` worker slot cap) then `takeFmpBudget` (a rolling-window
`createRateWindow(250, 60_000)` from `utils/concurrency.ts`; FMP's plan limit is 300/min).
One retry after 1.5s for `rate_limit`/`timeout`/`network` errors (`classifyFmpError`). The
Contrarian `fetchStockData` uses the same wrapper and fetches 10 stocks at a time
(`mapWithConcurrency`, `CF_FETCH_CONCURRENCY`).

**2. Capture and report**
- `getQuotes` returns `failures: FetchFailure[]` (`{ symbol, kind, reason }`); `refreshPrices`
  adds rejected history calls and returns `failures` + `attemptedSymbols`; the consolidated refresh
  de-duplicates them across portfolios. Controllers return `failures`/`symbolsAttempted`.
- `fetchStockData` sets `fetchError` on a symbol whose call rejected. `assembleScanBatch` strips it
  before the analysis-service call and, after scoring, re-marks the result with `fetchError` and
  `filterFail:false`. `scanBatch` returns a `failures` summary and logs one error line.
- Frontend: `FetchFailureBanner` (red alert, symbol list, note box, "Report to admin" ->
  `POST /support/tickets`), `RefreshFailureNotice` (Dashboard/Flex/All Portfolio), a scan-wide banner
  in `ContrarianFinderPage`. `useContrarianBatchScan` accumulates `failures` across batches.

**3. Incomplete runs** — migration `076` adds `status` (default `Complete`) and `failed_count` to
`tx_shared_contrarian_run`. `saveLastScan`/`appendRunProgress` compute `Incomplete` when failed >
10% of scanned (`isIncompleteRun`). `getLastScan` and the admin-tier retention prune only consider
`Complete`. Migration `077` adds `contrarian_finder:delete_run` (admin-master-only via
`ADMIN_MASTER_ONLY_PERMISSIONS`; parent `view_history` via `PERMISSION_REQUIRES`) and
`DELETE /contrarian-finder/run-history/:id`. The Run History drawer shows the badge, the filter, and
the delete icon (permission-gated in the UI, enforced by the route).

**4. "Prices as of"** — `lib/format.ts` `describePricesAsOf()`/`marketSessionOf()` map each
`priceUpdatedAt` to the market session it belongs to (weekend / pre-open -> previous weekday close),
so the label is a market date, not a write time. Frontend only; no schema change.

**5. Weekend scan window** — `analysis-service/app/scoring/contrarian_finder.py`:
`mkt_closed` now means "newest bar is the latest US session" (`latest_session_date`, Eastern time
computed without tzdata incl. DST), replacing the old `hist[0].date == today (UTC)` check that never
matched on weekends/pre-open/after ~8 PM ET and started the window one trading day too late.

**6. UI** — inter-batch wait 62s -> 75s with a circular countdown dial (`WaitDial`).

## 2.8 Feature map — where to look for each screen

| Screen | Frontend page | Backend routes/controller | Backend service(s) |
|---|---|---|---|
| Login/Signup | `LoginPage.tsx`, `SignupPage.tsx` | `auth.routes.ts` | `auth.service.ts`, `securityQuestion.service.ts`, `passwordHistory.service.ts` |
| Change Password / Forgot Password | `ChangePasswordPage.tsx`, `ForgotPasswordPage.tsx` | `auth.routes.ts` (`/change-password`, `/forgot-password/start\|verify\|reset`) | `auth.service.ts`, `passwordHistory.service.ts`, `securityQuestion.service.ts` |
| Manage Security Questions | `ManageSecurityQuestionsPage.tsx` (via the header's user-icon menu, not its own nav tab) | `auth.routes.ts` (`/security-questions`, `/security-questions/mine`) | `securityQuestion.service.ts` |
| Portfolio Dashboard (Legacy) | `DashboardPage.tsx` | `portfolio.routes.ts` | `portfolio.service.ts`, `parser.service.ts` |
| Portfolio Dashboard (Flex) | `FlexPortfolioPage.tsx` | `portfolioTemplate.routes.ts`, `portfolio.routes.ts` | `flexParser.service.ts`, `portfolioTemplate.service.ts`, `portfolio.service.ts` |
| API Keys | (modal, `apiKeysModal.ts`) | `userSubscription.routes.ts` | `userSubscription.service.ts`, `encryption.ts` |
| Contrarian Finder (+ Run History) | `ContrarianFinderPage.tsx`, `ContrarianRunHistoryDrawer.tsx` | `contrarianFinder.routes.ts` (`/run-history`, `/run-history/:id`, gated by `contrarian_finder:view_history`) | `contrarianFinder.service.ts` (`listRunHistory`/`getRunById`) (+ Python `contrarian_finder.py`) |
| Momentum | `MomentumPage.tsx` | `momentum.routes.ts` | `momentum.service.ts` (+ Python `momentum.py`) |
| Long-Term Analysis | `LongTermAnalysisPage.tsx` | `analysis.routes.ts` | `longTermAnalysisData.service.ts` (+ Python `long_term.py`) |
| Contrarian Comeback | `ContrarianComebackPage.tsx` | `analysis.routes.ts` | `contrarianComebackData.service.ts` (+ Python) |
| Stock Analysis (4 quadrants) | `StockAnalysisPage.tsx`, `StockAnalysisQuadrant.tsx`, `StockPreviewBody.tsx` | `stockPreview.routes.ts` | `marketData.service.ts` |
| Stock Analysis (Candlestick Charts + Pattern Detection) | `CandlestickSymbolList.tsx`, `CandlestickPopup.tsx` (symbol switcher, 4-tier pattern pickers/badges) | `candlestick.routes.ts` | `candlestick.service.ts`, `candlestickIndicators.service.ts`, `candlestickRateLimit.service.ts`, `fmpIntradayCache.service.ts` — detection itself is frontend-only, pure functions in `frontend/src/lib/candlestickPatternDetection.ts`/`candlestickComplexPatternDetection.ts`/`candlestickPatternDiagrams.ts` |
| Candlestick Pattern Q&A (Browse + Ask + Popular Questions) | `CandlestickQuestionAnswerPage.tsx` (user), `AdminCandlestickQuestionAnswerPage.tsx` (admin, gated by `candlestick_question_answer:manage_content`, also hosts the Question Templates section) | `candlestickQuestionAnswer.routes.ts` (gated by `candlestick_question_answer:ask`; delete-history route gated by `:delete_history`; models-listing route is on `userSubscription.routes.ts` instead) | `candlestickQuestionAnswer.service.ts` (Browse/content CRUD + metadata filter/fuzzy-match), `candlestickQuestionAnswerAsk.service.ts` (the LLM leg of the cascade, via `llmModel.service.ts`), `candlestickQuestionTemplate.service.ts` (deterministic template matching), `candlestickAskedQuestion.service.ts` (the asked-question cache/Popular Questions), `candlestickQuestionAnswerRateLimit.service.ts`, `llmProviderModels.service.ts` ("Get Allowed Models") |
| Support Tickets | `SupportWidget.tsx` (every user), `AdminSupportTicketsPage.tsx` (admin, gated by `support:manage`) | `supportTicket.routes.ts` | `supportTicket.service.ts` |
| Usage Audit (admin) | `UsageAuditPage.tsx` (an Admin Console tab), `UsageDashboardCards.tsx`/`UsagePieChart.tsx`/`UsageBarChart.tsx` (Dashboard sub-tab's 6 independently-controlled charts) | `usageAudit.routes.ts` (incl. `GET /usage-audit/day`) | `usageTracking.service.ts` |
| Admin Console | `AdminPage.tsx` and its sub-pages (`RolesPage`, `RolePermissionsPage`, `UserRolesPage`, `FunctionsPage`, `MasterDataPage`, `PortfolioTemplateApprovalPage`, `ConfigPropertiesPage`) | `roles.routes.ts`, `functionMaster.routes.ts`, `users.routes.ts`, `portfolioTemplate.routes.ts`, `configProperty.routes.ts` | `roles.service.ts`, `functionMaster.service.ts`, `users.service.ts`, `configProperty.service.ts` |
| Config Properties (admin-master only) | `ConfigPropertiesPage.tsx` (an Admin Console tab, not its own route) | `configProperty.routes.ts` | `configProperty.service.ts` |
| "Login-as" (admin-master only) | `LoginAsModal.tsx` + `ImpersonationBanner.tsx` (in `TabShell.tsx`/`AdminPage.tsx`, not their own route) | `auth.routes.ts` (`/auth/impersonate`, `/auth/stop-impersonating`) | `impersonation.service.ts`, `auth.service.ts` |

For the full database structure behind all of this, see `backend/src/db/SCHEMA.md`.
