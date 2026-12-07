# 3. Test Details

*Written for a beginner. Read `01-Environment-Details.md` and
`02-Functional-Code-Workflow.md` first if you haven't.*

"Testing" here actually means **four different kinds of checks**, plus a manual QA
process. This document explains what each one is for, how to run it yourself, and — since
this app was largely built via AI-assisted ("vibe coding") development — *why testing
matters even more* in that workflow.

---

## 3.1 Why bother with automated tests at all (especially for vibe-coded projects)

When code is written quickly, often by an AI assistant, on your behalf, **automated tests
are the main thing that lets you trust a change didn't quietly break something else** you
weren't looking at. A test is a small script that:

1. Sets up a known starting situation (e.g. "a user with $10,000 in AAPL stock"),
2. Runs one piece of code (e.g. "calculate the portfolio's total value"),
3. Checks the result is *exactly* what's expected,
4. And fails loudly, immediately, if it isn't.

The practical benefit: every time a change is made anywhere in this codebase, **hundreds
of these small checks re-run automatically** (see CI, below) — so a change to, say, the
CSV parser can't silently break the Dashboard's math without something turning red first.

---

## 3.2 The four kinds of automated tests

| Kind | Tool | Where | Tests what |
|---|---|---|---|
| **Backend unit/integration tests** | Jest | `backend/tests/*.test.ts` | Every service function and controller — e.g. "does `parseGenericCsv` correctly handle a row with a missing price?", "does `POST /portfolios/:id/import` reject a request with no login cookie?" |
| **Frontend component tests** | Vitest + Testing Library | `frontend/src/**/*.test.tsx` | Individual React components and pages — e.g. "does `HoldingsTable` switch to card view below a certain screen width?", "does the login form show an error on bad credentials?" |
| **Python tests** | pytest | `analysis-service/tests/` | The scoring math in `app/scoring/*.py` — e.g. "does the momentum score match this known input/output pair, ported directly from the original TypeScript version's own test fixtures?" |
| **End-to-end (E2E) tests** | Playwright + Cucumber | `e2e/features/*.feature`, `e2e/steps/*.ts` | Full user journeys through a *real, running* app and a *real* (but dedicated test-only) database — e.g. "can a brand-new user sign up, log in, create a portfolio, import a CSV, and see correct KPI numbers on the Dashboard?" |

**Unit/component/Python tests** are fast (seconds), run against fake/mocked data, and
check one small piece of logic in isolation. **E2E tests** are slower (they open an actual
browser), but they're the only kind that proves the *whole stack* — frontend, backend, and
database — genuinely works together, the way a real user would experience it.

### How to run each one yourself

```bash
# Backend (from backend/)
npm test              # run once
npm test -- --watch   # re-run automatically as you edit

# Frontend (from frontend/)
npm test

# Python analysis-service (from analysis-service/)
poetry run pytest

# End-to-end (from e2e/) — needs the backend+frontend actually running,
# and E2E_DATABASE_URL / e2e/.env.e2e pointed at the dedicated test DB
npm test
```

Each service also has `typecheck` and `lint` scripts (`npm run typecheck`, `npm run
lint`) — these aren't "tests" in the strict sense, but they catch a large class of bugs
(wrong types, unused variables, obvious mistakes) even faster than a test would, without
needing to write one.

**Use `npm run typecheck`, not an ad-hoc `tsc` invocation** — a real bug found live
2026-08-30: `frontend/`'s `tsconfig.json` is a `references`-only root config
(`{ "files": [], "references": [...] }`, the standard modern Vite scaffold shape). Running
plain `tsc --noEmit -p tsconfig.json` against it checks *nothing* and exits clean no matter
what's actually wrong — `-p` alone doesn't build referenced projects, only `tsc -b` does.
`npm run typecheck` already runs the correct `tsc -b --noEmit` (see `frontend/package.json`),
so always prefer the npm script over typing `tsc` directly, in this repo or any other
using TypeScript project references.

---

## 3.3 What Continuous Integration (CI) enforces automatically

Covered in more detail in `01-Environment-Details.md` §1.6 — the short version: every push
and pull request to `master` automatically runs all four suites above in parallel on
GitHub's servers. All four jobs — `backend`, `frontend`, `analysis-service`, and, **as of
2026-10-08, `e2e` too** — are hard gates: if any test fails, or `typecheck`/`lint` fails,
that's flagged clearly and blocks the build. The `e2e` job ran with `continue-on-error: true`
from 2026-07-21 until 2026-10-08 while it proved itself stable; that safety valve was removed
once a real signup-step regression (caught and fixed the same day, see
`02-Functional-Code-Workflow.md`) demonstrated the suite itself was trustworthy, and the
non-blocking window had actually let that regression run for weeks unnoticed.

---

## 3.4 Manual testing — `Manual-TestScript/`

Not everything is covered by an automated test yet. Some features are new enough, or
involve enough real-world judgment (does this *look* right in the browser? does this
third-party API actually behave the way the code assumes?), that they get a **hand-written
QA checklist** instead — a step-by-step script a human follows, clicking through the real
app, confirming each expected outcome by eye.

These live in `Manual-TestScript/` as Markdown files, one per feature. Currently:

- **`portfolio-upload-flex-test-plan.md`** — the QA plan for the Flex upload feature
  described in `02-Functional-Code-Workflow.md` §2.5. Covers scenarios across different
  user roles/permissions (Legacy-only user, Flex-permitted user, admin doing template
  approval), since RBAC-gated behavior is hard to fully exercise with a single automated
  test account.

**When to reach for a manual test script instead of an automated test**: right after a
feature is first built and verified live (as most features in this repo's history have
been — see `Architecture.md`'s "verified live" notes throughout), *before* deciding which
parts are worth the effort of a permanent automated E2E scenario. Not every manual check
needs to graduate into an automated one — some are genuinely one-time "does this actually
work against the real FMP API" sanity checks.

---

## 3.5 A note on "verified live"

Throughout this project's build history (see `Architecture.md` and `CLAUDE.md`), you'll
see the phrase **"verified live"** a lot. This means: beyond passing automated tests
(which often use fake/mocked data), someone actually ran the real app against the real
CockroachDB Cloud database and real third-party APIs (FMP/Finnhub), and confirmed the
feature worked end-to-end with real data. This has caught several real bugs that mocked
tests couldn't have caught — for example, an external API returning data in a shape
subtly different from what the code assumed. **Passing tests proves the code does what the
tests describe; "verified live" proves the tests described the right thing.** Both matter,
and neither substitutes for the other.

---

## 3.6 Current state (as of 2026-12-06)

- **Backend (Jest):** 60 suites, 1191 tests, all passing. New: `concurrency.test.ts` (limiter and rolling rate window), failure classification in `marketData.service.test.ts`, run status / `isIncompleteRun` / `deleteRun` / fetch-error reporting in `contrarianFinder.service.test.ts`; existing run-persistence and refresh tests updated for the new `status`, `failed_count` and `failures` shapes.
- **Frontend (Vitest):** 82 files, 957 tests, all passing. New: `lib/pricesAsOf.test.ts` (market-session labelling), `RefreshFailureNotice.test.tsx` (banner and Report-to-admin ticket), status/filter/delete tests in `ContrarianRunHistoryDrawer.test.tsx`; the Dashboard "Prices as of" test updated to the market-date label.
- **analysis-service (pytest):** 153 tests, all passing. New: Sunday, Monday pre-open, Friday-after-8PM-ET and market-hours cases for the scan window (`test_contrarian_finder_scoring.py`).
- **Typecheck:** `tsc -b --noEmit` (frontend) and `tsc --noEmit` (backend) both clean. ESLint was not run for this round.
- **Not covered by automated tests:** the failure banners and countdown dial were not clicked through in a real browser; a full end-to-end scan with the new throttle was not run at the time of writing.

## Previous state (as of 2026-11-16)

- **Backend (Jest):** 57 suites, 1146 tests, all passing. New since 11-04: `portfolioStatus.service.test.ts` (lifecycle status, soft delete, restore, permanent delete, admin filters), plus bound-portfolio, transaction and cached-history tests in `portfolio.service.test.ts`.
- **Frontend (Vitest):** 79 files, 920 tests, all passing. New since 11-04: `lib/sectorBars.test.ts` (Top-6 maths, market hours, axis and header formatters), `pages/ManagePortfolioPage.test.tsx` (filters, template column, restore, permanent delete), Flex pill rename and soft-delete tests, bound-portfolio pop-up tests, and Performance view-dropdown tests.
- **Typecheck:** `tsc -b --noEmit` (frontend) and `tsc --noEmit` (backend) both clean.
- **Not covered by automated tests:** the scrolling ticker's appearance and the Top-6 layout on phone widths. These were checked by eye in the browser only.

## Previous state (as of 2026-11-04)

- **1095 backend / 852 frontend tests passing** (up from 1095/845 as of 2026-10-12) — backend
  untouched this round, all 7 new tests are frontend-only, from three small Contrarian Finder/
  Candlestick-reuse UI updates (see `CLAUDE.md`'s matching dated entry): `formatElapsedSince()`'s
  own edge cases (singular/plural, exact-day, under-an-hour, clock-skew), a strengthened
  `CandlestickPopup.tsx` "Ask about patterns" test that now renders from a non-trivial route (not
  just `/`) to prove the forwarded router state is real, and a new regression test proving the
  Pattern Q&A page's Back link returns to Contrarian Comeback even when the session also holds
  `stock_analysis:view`. `tsc`/lint clean both sides.
- **A real testing-library gotcha hit while adding the elapsed-time caption**: `getByText(regex)`
  stopped matching Contrarian Finder's "Last scan used" line once its text was split across new
  `<strong>`/`<span>` elements (added for bold/underline styling) — RTL's default text matching
  does not aggregate text split across sibling elements the way a human reading the rendered page
  would. Fixed by querying a new `data-testid="last-scan-caption"` and asserting with jest-dom's
  `toHaveTextContent` instead, which correctly reads an element's full text regardless of internal
  markup — worth remembering any time inline styling (bold/underline/color spans) gets added to
  previously-plain-text UI that existing tests already query by text content.

## 3.6a Previous state (as of 2026-10-12)

- **1095 backend / 845 frontend tests passing** (up from 904/516 as of 2026-09-19), `tsc`/lint
  clean both sides. Almost all of this growth is from the Candlestick Pattern Q&A module's
  2026-10-04 through 10-12 work (see `02-Functional-Code-Workflow.md` §2.7e): new backend test
  files/coverage for `candlestickQuestionTemplate.service.ts` (template matching + the two
  substring-collision/grammar bug fixes), `candlestickAskedQuestion.service.ts` (the asked-
  question cache, including the horizon-dropped-from-key and frozen-failure-upgrade fixes),
  `llmModel.service.ts`/`llmProviderModels.service.ts` (the AI-SDK rewrite and "Get Allowed
  Models"), and `candlestickQuestionAnswer.service.ts`'s metadata filter/typo-tolerant matching;
  new frontend coverage for the Stock-Analysis-independent nav popover (`TabShell.test.tsx`), the
  horizon-relevance badges, the "(i)" info popover, and Popular Questions' delete control.
- `candlestickQuestionAnswerAsk.service.test.ts` was substantially rewritten, not just extended,
  when the hand-rolled Anthropic loop was replaced by Vercel AI SDK's `generateText` — rather than
  re-simulate the SDK's own internal multi-step loop (its own tested implementation detail), the
  rewrite mocks `generateText` wholesale for `ask()`'s outcome-mapping logic, and tests the two
  real-logic tools' `execute()` functions directly and independently of any loop machinery.
- **A real, live-caught bug worth noting for future test design, 2026-10-08**: a brand-new LLM-
  permitted role got a *worse* outcome than a non-LLM role for the same question, because the
  original cascade sent `:llm_calling` roles straight past the free template layer — every
  existing test passed, because none of them exercised "a role with LLM access asks a question a
  template could already answer." Fixed by making the template layer run unconditionally; a new
  test explicitly asserts the LLM/key/rate-limit paths are never touched when a template matches,
  specifically to guard against this exact regression recurring.
- **A real regex bug caught by reading an applied migration file, not by any test**, twice
  (migrations `057` and `060`): a lazy capture group (`(.+?)`) with nothing mandatory after it in
  the pattern silently matches far less text than intended, because it has no reason to expand
  past the bare minimum. Worth remembering for any future admin-authored question template:
  always anchor with a trailing `$` when the capture group is followed only by optional tokens.

## 3.6b Previous state (as of 2026-09-19)

- **904 backend / 516 frontend tests passing** (up from 845/488 as of 2026-09-12), `tsc`/lint
  clean both sides. New backend test files from the Candlestick Charts build (2026-09-18):
  `candlestick.controller.test.ts`, `candlestick.service.test.ts`,
  `candlestickIndicators.service.test.ts`, `candlestickRateLimit.service.test.ts`,
  `fmpIntradayCache.service.test.ts`; new frontend test files `CandlestickPopup.test.tsx` and
  `CandlestickSymbolList.test.tsx`. `fmpDailyCache.service.test.ts` gained coverage for its new
  in-flight request-coalescing behavior (the dev-mode double-billing fix, 2026-09-18).
  `marketData.service.test.ts`, `longTermAnalysisData.service.test.ts`, and
  `contrarianComebackData.service.test.ts` all gained a direct `jest.mock('../src/db/pool', ...)`
  — see the CI-fix bug note below.
- **A real, live-caught bug worth noting for future test design**: a candlestick chart cached
  under an earlier code version — before the current per-bar-series shape existed for several
  indicator fields — crashed on reopen with `TypeError: series is not iterable`, because
  `getSnapshot()` never recomputed a cached row's indicators on read. Every existing test passed,
  because none of them exercised reading back a row shaped like an *old* version of the code would
  have written it — a reminder to test not just "does fresh data round-trip correctly" but also
  "does previously-written data in an older shape still read back safely," whenever a stored
  JSON/JSONB shape changes. Fixed with a self-healing check plus a new regression test covering
  exactly this stale-shape scenario.
- **A real CI-only bug found the same week**: `marketData.service.test.ts` and two other backend
  test files mocked a service module in a way that still forced Node to load the *real* file
  underneath the mock (either via `jest.mock(path)` with no factory, which still needs the real
  module to build an automatic mock, or via `jest.requireActual(path)` inside the factory). That
  real file imports the real database connection module, which throws at import time if
  `DATABASE_URL` isn't set — exactly the case in CI's `backend` job, which deliberately never sets
  it (unit tests shouldn't need a real database). This passed locally every time, because a local
  `.env` file always supplies a real `DATABASE_URL`, masking the problem completely — a good
  example of a CI-only failure that's invisible in local development no matter how many times you
  run the suite, and worth remembering if a test file ever passes locally but fails in a GitHub
  Actions log. Fixed by mocking the database module directly in all three files, so the real
  service file can load safely underneath any mocking style without ever touching a real
  connection.

## 3.6c Previous state (as of 2026-09-12)

- **845 backend / 488 frontend tests passing** (up from 817/483 as of 2026-09-07), `tsc`/lint
  clean both sides. New/rewritten backend test files from the 2026-09-09 through 2026-09-12
  work: `usageTracking.service.test.ts` extended for the new `roles` field and the
  `getUsageRankingForDay()` day endpoint; `quotes.controller.test.ts` (new file — this
  controller had zero direct tests before); `marketData.service.test.ts` gained its first-ever
  direct coverage for `getQuotes()`/`getHistorical()` (previously only tested transitively
  through each caller's own full-module mocks, which could never have caught a caching bug
  inside `marketData.service.ts` itself); `momentum.controller.test.ts`,
  `stockPreview.controller.test.ts`, `portfolio.service.test.ts`, and
  `portfolio.controller.test.ts` all updated for the new `{ data, realCalls }` return shape.
  Frontend gained `UsageDashboardCards.tsx`'s own test coverage plus a substantially rewritten
  `UsageAuditPage.test.tsx` for the Dashboard sub-tab's independently-controlled charts.
- **A real, live-caught bug worth noting for future test design**: `getAvailableUsageMonths()`'s
  timezone-shift bug (see `02-Functional-Code-Workflow.md`'s §2.7b) passed every existing test,
  because the mocked `pool.query` in `usageTracking.service.test.ts` never exercised the real
  `node-postgres` `DATE`-to-JS-`Date` parsing path that only shows up against a real Cockroach
  connection — a reminder that some classes of bugs are only visible via live verification
  against the real DB, not unit tests with a mocked pool, however thorough.

## 3.6d Previous state (as of 2026-09-07)

- **817 backend / 483 frontend tests passing** (up from 689/413 as of 2026-08-31), `tsc`/lint
  clean both sides. New test files added for the four features shipped 2026-09-07: backend's
  `fmpDailyCache.service.test.ts` and `contrarianComebackCache.test.ts` (the two new FMP-call
  caches), `flexQuota.controller.test.ts` (the quota status endpoint); frontend's
  `StockAnalysisQuadrant.test.tsx`, `stockAnalysisTickers.test.ts`, `StockAnalysisPage.test.tsx`,
  and `stockPreview.test.tsx` (the new Stock Analysis tab).
- Usage Audit's `usageTracking.service.test.ts` was substantially rewritten the same day to
  match its new batch-only aggregation behavior (see `CLAUDE.md`'s "Usage Audit — Batch-Only
  Monthly Summary + Function/FMP/Finnhub Split" entry) — a good example of a test file needing
  a real rewrite, not just new cases added, when the underlying design itself changes.

## 3.6e Previous state (as of 2026-08-31)

- All four CI jobs (backend, frontend, analysis-service, e2e) have been green together
  multiple times (see `CLAUDE.md`'s "Contrarian Finder Stock Universe" entry onward).
- The Flex upload feature's manual QA pass (`Manual-TestScript/
  portfolio-upload-flex-test-plan.md`) is complete — 3 real bugs were found and fixed during
  that pass, and all throwaway test accounts/data were cleaned up afterward.
- Self-Registration, Password Policy & Security-Question Recovery is built, fully tested, and
  live-verified across all three build rounds — core flow, the selectable-questions/dropdown
  redesign, and the 7→5 question-count reduction (Forgot Password's challenge dropped 4-of-7 →
  3-of-5 in step) — against the real dev database with throwaway accounts, cleaned up after each.
  See `CLAUDE.md`'s section of the same name for full detail, including the two real bugs found
  during its build — one of which (§3.2's callout above, `tsc -b` vs. plain `tsc`) is worth
  reading regardless of whether you touch this feature, since it affects how frontend
  typechecking should be run going forward in this repo.
- **Real bug found+fixed 2026-08-31, reported live**: a wrong current password on Change
  Password (or Manage Security Questions) was force-logging the user out with a "Your session
  ended" message — that check reused the same `401` status the frontend's global session-expiry
  handler treats as "the login itself is invalid." Fixed across all 5 affected responses
  (Change Password, Manage Security Questions, and Forgot Password's 3 failure cases) to return
  `400` instead. New regression test in `client.test.ts` exercises the real `apiFetch`, not a
  mock of it — the existing per-page tests all mocked `apiFetch` directly, which is exactly why
  this shipped uncaught.
- Contrarian Finder Run History (new) is built and live-verified against the real dev database's
  actual stored run history — a new `contrarian_finder:view_history` permission (zero default
  grants) gates a non-destructive "browse an old run" side panel. Confirmed live: `403` before
  granting the permission, `200` with the real run list and no `results` blob in the list
  payload, a real run's full detail matching its own `scanned` count, and a `404` on an unknown
  id.
- **689 backend / 413 frontend tests passing** (up from 678/398 before this update), `tsc`/lint
  clean both sides using the corrected `tsc -b` command.
- Known gap, still open: **"Login-as" impersonation is built and fully test-covered, but its
  own live two-real-account walkthrough hasn't been run yet** — see `Architecture.md`
  Section 2 for the exact checklist (banner correctness, clean return-to-admin, blocked
  same-admin impersonation, the audit log's `ended_at` populating).
- Known gap, unchanged: the `analysis-service/Dockerfile` has never actually been built/run,
  because Docker isn't installed on the current dev machine — only the plain `poetry run
  uvicorn` path has been tested. This isn't invisible risk being ignored — it's tracked
  explicitly in both `Architecture.md` and `CLAUDE.md` as a known, deliberate gap to close
  before any real deployment.
