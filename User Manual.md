# User Manual — Roles, API Key Access, Contrarian Finder Retention, Portfolio Upload, Config Properties, Login-as, Account Security & Candlestick Pattern Q&A

This document describes the platform's role/permission model — as it relates to FMP/Finnhub/
Anthropic API keys (who manages their own key, who doesn't, and how the app still works for the
people who don't), to the Contrarian Finder shared last-scan result, to portfolio import, to the
admin-configurable Config Properties framework, to the `admin-master`-only Login-as
troubleshooting tool, to registration/password/account-recovery, and to the Candlestick Charts +
Pattern Q&A feature. **Status: implemented and
live-verified (2026-08-02 for the API key sections; 2026-08-05 for Contrarian Finder retention;
2026-08-07 for Portfolio Upload — Flex; 2026-08-24 for Config Properties; 2026-08-27 for the Flex
guided stepper, footer/cash row markers, and template-governance admin tools; 2026-08-28 for
Login-as, with its own live two-account walkthrough closed out on 2026-09-12 — see that section
below; 2026-08-30 for Registration, Password Policy & Security Questions, including
the selectable-questions and post-login Manage Security Questions follow-ons; 2026-08-31 for
Contrarian Finder Run History; 2026-09-06 for the User Usage Dashboard, retroactively documented
here on 2026-09-07 alongside its Monthly-tab aggregation rework; 2026-09-07 for the Stock
Analysis tab; 2026-09-12 for the Dashboard sub-tab's independently-controlled charts; 2026-09-20
for extending bring-your-own + Admin-Master Fallback to a third provider, Anthropic; 2026-09-26
through 2026-10-03 for Candlestick Pattern Detection's full 4-tier/34-pattern build-out and the
Candlestick Pattern Q&A module, documented here for the first time on 2026-10-03).** Role names
below use the exact casing as created in the database: `user-contra-withKey` (capital K),
`user-contra-wokey` (lowercase), `admin-master`.

## Roles

| Role | Sees "API Keys" link? | Uses whose key? | Can Run Contrarian Finder Scan? |
|---|---|---|---|
| `user` (default) | No | `admin-master`'s (fallback) | No |
| `admin` | Yes (own, plus full Admin Console) | Own, falls back to `admin-master`'s if none on file | Yes |
| `user-contra-withKey` | **Yes** | Own | Yes |
| `user-contra-wokey` | **No** | `admin-master`'s (fallback) | Yes |
| `admin-master` | Yes | Own (this *is* the fallback key) | Yes |

- **`user-contra-withKey`** — sees the "API Keys" link at login and manages their own key,
  same as today's default bring-your-own-key experience. Granted `contrarian_finder:scan`
  ("Functional Access") in addition to `api_keys:manage_own`.
- **`user-contra-wokey`** — does **not** see the "API Keys" link at all (nothing to manage —
  they have no key of their own, by design), but can still Run Scan and use other
  key-dependent features, because the backend transparently falls back to `admin-master`'s
  key when the calling user has none on file. Granted `contrarian_finder:scan` but **not**
  `api_keys:manage_own`.
- **`admin-master`** — exactly one account across the whole application (currently
  `subrataroygcp@gmail.com`, which already holds an FMP, a Finnhub, and (2026-09-20) an
  Anthropic key). Its entire purpose is to hold the **shared fallback key**: any user whose
  role is `user`, `admin`, or `user-contra-wokey` and who has no key of their own on file gets
  `admin-master`'s key used on their behalf instead of hitting a `503`. Confirmed a full
  superset of `admin` — it holds every permission `admin` has (full Admin Console access,
  user/role/permission/function management) *plus* being the anointed fallback-key holder, not
  a narrowly-scoped role. Single-account-ness is an **operational convention, not
  code-enforced** — no uniqueness constraint exists; the app trusts the admin not to promote a
  second user to this role. The stored key can be any/all of FMP, Finnhub, and Anthropic, same
  as any other key-holding role — no special-casing needed, the existing `users_subscriptions`
  schema already supports it (`provider` is a plain string column, no allowlist beyond the
  application-level check in `userSubscription.controller.ts`).

## Contrarian Finder — shared last-scan result & retention tiers

Every signed-in user, including plain `user` (who can't run a scan at all), can **view** the
most recently completed Contrarian Finder scan — `GET /contrarian-finder/last-scan` has no
permission gate, same reasoning as the Stock Universe reference table. Only the *running* of a
scan is gated by `contrarian_finder:scan` (the table above). This view is always kept fresh:
whichever run is genuinely the newest across every role is what every viewer sees, regardless
of who ran it or how long ago they last opened the page.

How a completed run is stored depends on a second permission, `contrarian_finder:scan_history`,
granted only to `admin` and `admin-master`:

| Role | Runs a scan → | Retention |
|---|---|---|
| `admin`, `admin-master` | Appends to a shared history log | Rolling **60-run** history, oldest pruned automatically |
| `user-contra-withKey`, `user-contra-wokey` | Replaces their own prior run | Exactly **one row per account** — the next run overwrites the last |

`contrarian_finder:scan_history` only has an effect *alongside* `contrarian_finder:scan` — it's
not a separate action a role can take on its own, and the Admin Console's Manage Permission
screen enforces this: granting `scan_history` to a role that doesn't already have `scan` is
rejected, and `scan` can't be revoked from a role while it still holds `scan_history`. In the
Manage Permission checklist, `scan_history` renders indented directly under `scan` to make this
relationship visible at a glance.

## Contrarian Finder — Run History (view archived runs)

**Status: implemented and live-verified 2026-08-31.** Unlike the single-latest-run view above,
browsing *older* archived runs is a genuinely gated feature — invisible and unusable for a role
until an `admin` or `admin-master` explicitly grants it `contrarian_finder:view_history` via the
Admin Console's Manage Permission screen. Nothing is pre-granted; this is a deliberate departure
from `contrarian_finder:scan`/`last-scan`'s "viewing isn't the gated action" precedent above,
per an explicit request that Run History specifically stay opt-in per role.

A role with the permission sees a small "🕘 View archived runs" link on the Contrarian Finder
page (next to the "Last scan used" caption, or on its own if no live scan has been seen yet in
that browser tab), opening a Run History panel listing every stored run — both admin-tier
history and any user-tier "my last scan" rows, newest first, regardless of who ran them or
which retention tier they belong to. Selecting one shows that run's own results in a clearly
labeled "archived run" view (an amber banner names the run's date and doesn't let it be mistaken
for the live default view) — filtering by the drop-threshold and switching between Candidates/
Strength List both keep working against the archived data. "Back to current run," or simply
starting a new scan, immediately restores the live default view; nothing about browsing an
archived run ever alters what a viewer without this permission sees.

Unlike `contrarian_finder:scan_history`, `view_history` has **no parent-permission dependency**
— a role can be granted it independently of whether it also holds `contrarian_finder:scan`,
since viewing history and running a scan are unrelated capabilities. It's also **not**
admin-master-restricted the way `config_properties:manage`/`users:impersonate` are — any role
holding `permissions:manage` (i.e. `admin` or `admin-master`) can grant it to any other role.

**Two small readability additions, 2026-11-04**: the "Last scan used" caption now leads with a
highlighted "last ran X days and Y hours ago" readout, and the archive link itself now shows a
live count — "🕘 View Archived (#NN Runs)" — instead of a bare, unlabeled button.

**2026-12-06:** each run now carries a Complete / Incomplete status, with an "Incomplete runs only" filter and (for admin-master only) a delete icon — see "Fetch Failure Alerts, Report to admin, and Incomplete Runs" below.

## "Functional Access" = `contrarian_finder:scan`

Both `user-contra-withKey` and `user-contra-wokey` are granted "Functional Access," while only
`user-contra-withKey` gets the API-Keys link — confirmed these are two independent
permissions, not one. "Functional Access" is exactly the existing `contrarian_finder:scan`
permission, nothing broader. This doesn't affect Momentum / Long-Term Analysis / Contrarian
Comeback / Refresh Prices — those already have no permission gate at all (open to any
signed-in user); what makes them *work* for a keyless user is the API-key fallback below, not
a functional-access permission.

## API key resolution (the real engineering change)

Every feature that needs a live FMP/Finnhub call (Quotes, Contrarian Finder, Momentum,
Long-Term Analysis, Contrarian Comeback, Portfolio Refresh Prices) already funneled through one
function — `backend/src/services/userSubscription.service.ts`'s `getDecryptedKey(userId,
provider)` — so the fallback lives entirely there, not in any of the 8 call sites:

1. Look up the calling user's own key.
2. If they have one, use it (unchanged from before this feature existed).
3. If they don't, **and** their role is `user`, `admin`, or `user-contra-wokey`, look up
   `admin-master`'s key (a direct query, joining `users_subscriptions` → `users_roles` →
   `m_roles` on `name = 'admin-master'`) and use that instead of failing.
4. If they don't have one and their role isn't in that fallback list (`user-contra-withKey`,
   who is *supposed* to have their own), or the fallback source itself has no key for that
   provider either, still throw `MissingUserApiKeyError` → `503` — no silent fallback beyond
   the one designated `admin-master` account. The error message differs: a fallback-ineligible
   role gets "add one via PUT /subscriptions" (unchanged); a fallback-eligible role whose
   fallback came up empty gets "contact an admin" instead, since they may not even have
   `api_keys:manage_own` to add their own.

**Extended to a third (and fourth) provider, 2026-09-20 / 2026-10-08**: Candlestick Pattern
Q&A's free-text Ask resolves the caller's `anthropic` *or* `openai` key through this exact same
`getDecryptedKey()` call, with no new fallback logic — a role already on the
`api_key_fallback_eligible_roles` Config Property list gets the fallback key automatically the
moment `admin-master` has their own key on file for that provider. **Which provider is actually
called is itself admin-configurable**: `llmModel.service.ts` (which replaced the Anthropic-only
`anthropicClient.service.ts`) resolves both a provider and a model from two independent Config
Properties (Admin Console → Config Properties → "Candlestick Q&A" group —
`candlestick_question_answer_llm_provider` and `...llm_model`), so switching providers is a
config change, not a deploy.

**"Get Allowed Models"** — on the My API(s) tab, editing an Anthropic or OpenAI row shows a "Get
Allowed Models" button (enabled once a key is typed) and, if you already have a saved key for
that provider, a "Check Saved Key" button too — both call the provider's own real API and show a
scrollable list of every model your key can access, with a link to that provider's official
pricing page (neither provider's models-list endpoint actually returns pricing, so nothing here
is a guessed number). "Check Saved Key" never sends your raw key back to the browser — only the
resulting model list crosses back.

**Spend control, not yet built**: unlike FMP/Finnhub, an LLM key is real, metered dollar cost per
question rather than a plan-tier quota, so before loading a real balance onto the account the
platform owner asked whether the app could show `admin-master` the account's remaining $
balance. Confirmed no such query exists in either provider's API (Console-only, human read) —
see `Requirements/Candlestick-Pattern-Q&A-Module-Requirements.md` Section 9.4/11.9 for the full
finding and the recommended self-tracked budget-cap alternative, which has not been built yet.

## UI visibility rules

- **"API Keys" link/tab** (`TabShell.tsx`'s header button, `AdminPage.tsx`'s "My API(s)"
  tab): visible only for whoever holds `api_keys:manage_own` — `user-contra-withKey`, `admin`,
  `admin-master`. Invisible for `user` and `user-contra-wokey`.
- **"Run Scan"** (`ContrarianFinderPage.tsx`): visible for whoever holds
  `contrarian_finder:scan` — `admin`, `admin-master`, `user-contra-withKey`,
  `user-contra-wokey`. Invisible for plain `user`.

Both gates check the caller's actual resolved permissions (`GET /auth/me`'s `permissions`
array), not a hardcoded role name — a future role gets the same UI behavior automatically the
moment it's granted the matching permission via Manage Permission, no code change needed.

## Portfolio Upload — Flex

**Status: implemented and live-verified, 2026-08-07.**

**What changed for users**: portfolio import now has two RBAC-gated Functions —
`portfolio_upload:legacy` (today's Fidelity/Empower/Robinhood import, unchanged) and
`portfolio_upload:flex` (a new, template-driven import for any file with a header row). Import
previously had no permission gate at all — `user` was granted `portfolio_upload:legacy` by
default on rollout so nobody lost today's import; `portfolio_upload:flex` is admin-granted-only.
`admin`/`admin-master` hold both, plus the new `portfolio_template:manage_status` Admin Console
function (sets a template's approval status). The "Stock Portfolio" tab is now a "Portfolio" tab
with **Legacy** and **Flex** sub-tabs, each hidden entirely for a session without the matching
permission (same as Admin/API Keys). A session with neither permission still sees a read-only
Legacy view rather than a blank tab. Legacy and Flex portfolios are kept strictly separate in
the UI — a Flex-created portfolio never appears in the Legacy sub-tab's selector, and vice
versa, so neither importer is ever pointed at data it doesn't own.

**How Flex templates work**: a template is a saved column mapping (uploaded file's headers →
the app's required portfolio fields), reusable across future uploads instead of re-mapped every
time. Templates go through `Pending Approval` → `Approved`/`Rejected`. A user can use their own
Pending template for their own uploads immediately (pending status only hides it from other
users); the Approved list they see is filtered to templates from Admin, Admin-Master, or
themselves — not a flat everyone-sees-everything pool.

**Creating a new mapping is tied to actually proving it works**: after mapping columns and
passing a quick preview check, the portfolio is created for real and its Dashboard is shown
from genuinely imported data. From there, exactly one of two things must happen — if the
Dashboard looks right, saving the mapping as a reusable template is required (not optional,
since only a real rendered Dashboard is strong enough proof the mapping is actually correct);
if it looks wrong, the fix is deleting that portfolio and trying again with a corrected file.
A portfolio left without either resolution is flagged internally as needing attention until the
user comes back and finishes one path or the other.

### The mapping wizard — a 6-step guided walkthrough

**Status: implemented and live-verified, 2026-08-27.**

Creating a new mapping now walks through six steps, shown as a stepper bar at the top of the
wizard: **Header → Footer → Cash → Map Columns → Inspect Data → Confirm Mapping**. The current
step's own Back/Next/Skip buttons sit to the left of that bar; the step indicators themselves sit
to the right, so it's always clear both where you are and what's still ahead.

- **Header** — confirms which row in the uploaded file is the real header row.
- **Footer (optional, skippable)** — some brokers add a trailing "Totals"/disclaimer block below
  the real holdings rows. If your file has one, click the first row of that trailing block in the
  preview grid to mark it — everything at or below that row is excluded from every future import
  through this template, not just this one. If your file has no such block, click Skip.
- **Cash (optional, skippable)** — some brokers export your cash/money-market balance as its own
  row rather than a normal holding. If your file has one, click that row to mark it, then choose
  how the dollar value is represented:
  - **"Same column"** — the value sits in its own column on that row (pick which one).
  - **"Embedded in another column"** — the value is embedded inside a text cell, e.g. a
    "Description" column containing `"CASH & CASH EQUIVALENTS $12,345.67"` — click the cell
    holding that text and the app extracts the dollar figure automatically.

  If your file has no separate cash row, click Skip.
- **Map Columns** — map the file's detected headers to the app's fields (Symbol/Quantity/Current
  Price are mandatory; Purchase Price/Name/Sector/Purchase Date are optional).
- **Inspect Data** — shows a top-5-record preview of what will actually be imported, including a
  "Cash detected: $X" line if a cash row was configured. **You must scroll this preview fully
  into view before "Use This Mapping" becomes clickable** — a deliberate check to make sure the
  preview actually gets looked at before the real import runs, not skipped past. A short note
  next to the disabled button explains why it's disabled until you've scrolled.
- **Confirm Mapping** — proceeds to the real import and Dashboard, per the "actually proving it
  works" flow described above.

A template saved from this wizard remembers its footer/cash settings along with the column
mapping, so a later upload using the same template applies all three automatically — no need to
re-mark the footer row or re-identify the cash row every time.

### Admin: managing templates and stuck portfolios

**Status: implemented and live-verified, 2026-08-27.** All of the below lives in the existing
Admin Console → Portfolio Templates tab (gated by `portfolio_template:manage_status`, same as
Approve/Reject) — no new menu items.

- **Delete a template** — a `Rejected` or still-`Pending Approval` template (created by mistake,
  or superseded by a better one) can now be permanently deleted. An `Approved` template that's
  actually bound to real portfolios can never be deleted this way — only rejected, going forward.
- **Bound-portfolios pop-up** — attempting to delete a template that's still bound to one or more
  portfolios opens a list of exactly which portfolios (owner + name), each with its own delete
  button right there, instead of just a "can't delete, in use" dead end. Deleting a portfolio
  from this list is the same as deleting it from the Dashboard — permanent, cannot be undone.
- **Unattached Flex Portfolios** — a new section, further down the same tab, listing every Flex
  portfolio that was created but never resolved (the user left before either saving a template or
  deleting the portfolio — the "needs attention" state the original Flex design always allowed
  for, now finally visible somewhere). Each entry can be viewed or deleted from here directly.

## Config Properties (Admin Console)

**Status: implemented and live-verified, 2026-08-24.**

A new "Config Properties" tab in the Admin Console lets `admin-master` change certain
business-tunable values without needing a code deploy — for example, how many admin-tier
Contrarian Finder scan-history rows to keep before pruning the oldest ones (today configured to
`60`, the same default it was hardcoded to before this feature existed). This tab is visible
only to `admin-master` — not even `admin` sees it, the one deliberate exception in this app to
"every permission can be granted to any role via Manage Permission."

**How it's organized**: properties are grouped (e.g. "Data Retention Policies") purely for
browsing — a group isn't tied to a specific file or service. Each property has a type
(`integer` or `string`), and integer properties can optionally have a min/max range; saving a
value outside that range is rejected with a clear error instead of silently accepted. Every
value change is kept in a full history (which version was active when, and who changed it) —
nothing is ever overwritten or deleted, only superseded by a newer version.

**What this is not (yet)**: there's no way to schedule a value change for a future date/time —
every change takes effect immediately. There's also no caching layer, so a change here takes
effect on a service's very next read, not after a restart.

## Login-as (admin-master troubleshooting tool)

**Status: implemented and test-covered 2026-08-28; live-verified end-to-end 2026-09-12** with
two real accounts — confirmed the banner and Dashboard genuinely reflect the target's own data
(not a cached admin view), "Return to my account" restores the admin-master session cleanly,
and the audit row described below gets a non-null `ended_at` after returning (checked directly
against the database).

`admin-master` can view the app exactly as a specific user sees it, without needing their
password — a fast way to reproduce a role-specific issue someone reports, without having to ask
them to screen-share or describe every click. This is deliberately **not** available to plain
`admin` — only `admin-master`, and the permission behind it (`users:impersonate`) can only ever
be granted by directly editing the database, never through the Admin Console's Manage Permission
screen.

**How it works**:
1. From the Admin Console header, `admin-master` clicks **"Login as User"** (invisible to
   everyone else, including plain `admin`).
2. A pop-up lists every user, searchable by email. Pick one and confirm.
3. The app immediately switches to that user's identity — same Dashboard, same permissions, same
   data they'd see if they logged in themselves. A banner reading **"You are viewing as
   {email}."** stays pinned near the top of every page for as long as this is active, so it's
   never ambiguous whose account is currently being viewed.
4. Click **"Return to my account"** in that banner at any time to switch back to the
   `admin-master` session cleanly.

**Guardrails**:
- **Another admin can never be impersonated** — attempting to "Login as" any account that itself
  has Admin Console access (another `admin`/`admin-master`) is blocked outright. This tool is for
  seeing what an ordinary user sees, not a way to quietly assume another administrator's access.
- **No nested impersonation** — while viewing as someone else, "Login as" isn't available again;
  return to your own account first.
- **Time-limited automatically** — an impersonation session expires after 1 hour even if never
  explicitly ended (vs. the normal 7-day login), and expiry is handled the same way any other
  expired session is (see below) — a clean re-login prompt, not a confusing error.
- **Every session is logged** — who impersonated whom, when it started, and when it ended, kept
  for 180 days as an audit trail. Not currently viewable from any screen in the app itself.

## Session Expiry & Account Indicator

**Status: implemented and live-verified, 2026-08-27.**

- If your session ever goes stale (rare — a very old login, or reconnecting after a backend
  restart during active development), the app now recognizes this cleanly instead of showing
  scattered errors that can look like the whole service is down: you're returned to the login
  page with a "Your session ended, please log back in" message.
- Every page header now shows a small badge with your initials, next to the Log out button —
  hover over it to see the exact email and role(s) your current session is signed in as. Useful
  whenever more than one account might be in play in the same browser (e.g. testing, or after
  using Login-as above). **Since 2026-08-29, it's also clickable** — opens a small menu with
  "Change Password" and "Manage Security Questions" (see the next section).

## Registration, Password Policy & Security Questions

**Status: implemented and live-verified (2026-08-29 for the core flow; 2026-08-30 for the
selectable-questions/post-login Manage Security Questions follow-on and the 5-question reduction).**

### Registering a new account

The "Register New User" form (linked from the Login page) asks for your email, first and last
name, a password meeting the policy below, and answers to **5 of 15 security questions of your
own choosing** — 5 "Question N" slots, each a dropdown; pick a question in a slot and an answer
box appears beneath it. Each slot's dropdown only offers questions not already picked in another
slot, so you can never accidentally pick the same question twice. These questions are how you'll
prove your identity later if you forget your password — see "Forgot Password" below.

**Your account starts out `Pending`.** You can log in right away, but you won't see anything
except a message confirming your registration is under review — no tabs, no data, nothing
functional — until an admin assigns you a role and activates the account (Admin Console → Manage
Users, the same screen used for everything else account-related). This is a deliberate approval
gate, not a bug: self-registration no longer grants automatic access the way the old signup form
used to.

### Password requirements

Shown as a live checklist while you type (on Registration, Change Password, and the final step of
Forgot Password):

1. 15–25 characters
2. At least 1 uppercase letter
3. At least 1 number
4. At least 1 special character (`! @ # $ % ^ & * ( ) _ - + = ? .`)
5. Doesn't contain your first or last name
6. Doesn't contain 5 or more consecutive characters from your email address
7. Isn't a repeat of any of your last 5 passwords (checked when you submit, not while typing —
   this one needs a database lookup)

The checklist stays neutral (nothing shown as satisfied) until you've typed at least 4 characters
— fixed 2026-08-30 after a report that an *empty* password field was misleadingly showing some
rules as already passed.

### Changing your password (while logged in)

Header → your initials badge → **Change Password**. Enter your current password, then a new one
meeting the policy above.

### Forgot Password

Link on the Login page. Enter your email, then answer **3 randomly-chosen questions** out of the
5 you set up at registration — all 3 must be correct (you won't be told which one was wrong if
you get one incorrect) — then set a new password. No email is sent at any point in this flow;
everything happens on-screen.

### Managing your security questions after registration

Header → your initials badge → **Manage Security Questions**. Shows your current 5 questions
pre-filled into their slots; pick different questions in any slot if you want to change them (a
re-picked question still needs its answer retyped — answers are never stored in a way that can be
shown back to you, even to yourself), and confirm with your current password. This is also how an
account created directly by an admin (which doesn't set up security questions automatically) sets
them up for the first time — without doing this, Forgot Password won't work for that account.

### Known limitations

- There's no email-based account recovery at all — if you forget both your password and your
  security-question answers, an admin has to reset your password manually via Manage Users.
- Forgot Password will tell you outright if an email has no account (rather than staying vague
  about it) — a deliberate simplicity choice, consistent with how the app already behaves
  elsewhere (e.g. registering with an email that's already taken).

## User Usage Dashboard (Admin Console — "User Usage")

**Status: implemented and live-verified, 2026-09-06; the Monthly tab's aggregation reworked and
re-verified 2026-09-07; the Dashboard sub-tab added and redesigned with independently-controlled
charts, 2026-09-09 through 2026-09-12.** Like Contrarian Finder Run History above, browsing usage
data is a genuinely gated feature — invisible and unusable for a role until an `admin` or
`admin-master` explicitly grants it `usage_audit:view` via the Admin Console's Manage Permission
screen. Nothing is pre-granted, and it is **not** admin-master-restricted — any role holding
`permissions:manage` can grant it to any other role, the same "Admin or Admin-Master" precedent as
`contrarian_finder:view_history`.

A role with the permission sees a "User Usage" tab with three sub-tabs:

- **Dashboard** (the landing sub-tab) — two rows, Non-Admin Users and Admin/Admin-Master, split by
  each user's actual roles. Each row has 3 charts, and **every one of the 6 charts has its own
  independent control** — one card can show Today's activity while another shows last month's,
  with no shared picker between them:
  - A pie chart with a period picker (Last 3 Days / Today / Yesterday / Day Before Yesterday).
  - A pie chart with a month picker.
  - A bar chart (one bar per user) with a single control combining both the day-based options and
    any available month. Since users are identified by email — too long to fit as axis labels —
    bars are identified by hovering for a tooltip or reading the color-coded legend below the
    chart, not by reading the axis directly.

  Every chart's slices/bars are sized by that user's combined FMP + Finnhub call volume for
  whatever period is selected.
- **Last 3 Days** — always live: every user ranked by real API-call volume (FMP/Finnhub calls
  actually made) over the last rolling 3 days, split out separately by provider, alongside a
  separate Function Calls count (how many times a feature was invoked, regardless of how many
  real API calls each invocation cost). A zero-usage user still appears, at the bottom, rather
  than being hidden.
- **Monthly** — a month picker plus the same ranking, but only ever reflecting activity through a
  stated cutoff shown at the top of the tab ("this tab's data reflects cumulative call details
  until `<date/time>`"), always a few days behind the current moment by design: a daily
  background job rolls the last 3 days' worth of raw activity into the Monthly totals once a day,
  rather than updating them the instant each action happens — deliberately, since updating a
  reporting/audit view in real time on every single feature call was judged unnecessary overhead.
  (This sub-tab's own month picker is separate from the Dashboard sub-tab's per-chart pickers —
  changing one does not affect the other.)

## Stock Analysis Tab

**Status: implemented and live-verified, 2026-09-07.** A new top-level "Stock Analysis" tab —
four independent, always-visible ticker lookups side by side, each showing the same price
chart/period-return view as the existing standalone Stock Preview popup elsewhere in the app.
Gated by `stock_analysis:view`, zero default grants, same "Admin or Admin-Master can grant to any
role" pattern as `usage_audit:view` and `contrarian_finder:view_history` above — hidden entirely
from the nav for a role without it (not merely disabled), with a direct-URL guard as well, the
same treatment already given to Admin/API Keys. Each of the 4 lookups is independent and
remembered for the rest of your browser session (picking a ticker in one slot doesn't affect the
other three, and reloading the page keeps all 4 where you left them).

## Support Tickets

**Status: implemented and live-verified, 2026-09-05; requester identity and an unread-reply
indicator added 2026-09-18.** A "Support" link, visible to every signed-in user regardless of
role, opens a small ticket-submission/view panel — the only in-app way to reach an admin, and the
only one reachable while a self-registered account is still under review. Any user can create a
ticket, see their own tickets, and reply to keep a conversation going; replying to a ticket that
was previously closed or on hold reopens it automatically.

Only a role holding `support:manage` (granted the same way as any other Admin Console permission —
`admin`/`admin-master` can grant it to any role) sees the admin-side Support Tickets screen:
every user's tickets, filterable by status, with the ability to reply and change status. That
screen now shows **who each ticket is from** (the requester's email, next to the subject) — a real
gap before 2026-09-18, when only the ticket's own content was visible.

On the user side, the "Support" link now carries a small red badge with a count, the moment a new
reply from an admin arrives — mirroring the count badge an admin already sees next to their own
name for brand-new tickets awaiting a first response. The badge (and the same indicator next to
each individual ticket) clears the instant you open that ticket; sending your own reply also
clears it, since it means you've caught up on everything up to that point.

## Stock Analysis — Candlestick Charts

**Status: implemented and live-verified across three rounds, 2026-09-18.** A "Candlestick Charts"
panel on the left side of the Stock Analysis tab, alongside (not replacing) the 4 preview
quadrants above — gated by the same `stock_analysis:view` permission as the rest of that tab.

The panel lists every symbol anyone has already looked up (shared across all users — green means
looked up within the last 10 minutes, grey means still viewable but not brand-new), plus a field
to look up any new symbol. Clicking a symbol — or entering a new one — opens a full-screen chart:

- **Six timeframes** to choose from: 5 Minute, 15 Minute, 30 Minute, 1 Hour, 4 Hour, and 1 Day.
  Switching between them is instant if that timeframe has already been looked up recently; if not,
  you'll see a prompt to fetch fresh data rather than an automatic (and costly) fetch.
- **Nine toggleable indicators**, shown as small buttons above the chart: Moving Averages,
  Bollinger Bands, VWAP, Pivot Points, Fibonacci, RSI, MACD, and — added in the third round —
  **Volume MA** and **OBV**. Volume MA smooths out the Volume panel's day-to-day spikes into a
  trend line; OBV (On-Balance Volume) is a running tally that rises on days price closes higher
  and falls on days it closes lower, shown on its own left-side scale under the Volume bars —
  useful for spotting when trading volume and price direction start to disagree.
- A **Fresh/Stale** badge and "Pulled `<time>`" caption show how current the displayed data is; a
  **Refresh** link appears once data goes stale, and the initial fetch for a never-looked-up
  symbol/timeframe always requires an explicit click — nothing fetches automatically.

**Fetching fresh data is rate-limited per user** — a shared budget across every symbol and
timeframe you look up, admin-configurable (Admin Console → Config Properties → "Stock Analysis
Rate Limits" → **User's Max New Requests** / **User's API Rate Limit Window (Minutes)** — renamed
from their original "Candlestick..." labels 2026-09-19, in anticipation of this same limit
eventually covering more than just this one feature). Merely opening the chart, or switching to a
timeframe that's already been looked up recently, never counts against this limit — only the
explicit "Fetch fresh data"/"Refresh" action does.

### Also reachable from Long-Term Analysis and Contrarian Comeback

**Status: implemented and live-verified, 2026-11-04.** Both pages now show a "Candlestick
chart →" link right next to the analyzed ticker's company name, opening the exact same
full-screen chart described above — same six timeframes, same nine indicators, same symbol
switcher — defaulting to the 1 Day view. This doesn't require `stock_analysis:view`; both pages
were already reachable by any signed-in user, so this is simply a new way in, not a new gate.
The chart's own "Ask about patterns →" shortcut also correctly returns you to whichever of the
two pages you actually came from, not Stock Analysis, if you follow it into Candlestick Pattern
Q&A and then click Back.

### Switching symbols without closing the chart

**Status: implemented and live-verified, 2026-09-29.** The chart's header, which used to show the
symbol as plain text, is now a dropdown (click the ticker + ▾) — pick a different symbol from the
same cached list the left-hand panel shows, or type a brand-new one, without closing the full-screen
chart first. Switching keeps your current timeframe, active indicators, and pattern-picker
selections exactly as they were — it does **not** reset to the 1 Day/default view the way opening a
fresh chart from the left-hand panel does.

### Pattern Detection

**Status: implemented and live-verified across many rounds, 2026-09-26 through 2026-10-03.** Below
the price chart, the app automatically scans the displayed candles for candlestick patterns,
grouped into 4 tiers by how many candles each pattern takes to recognize — deliberately a rule you
can reason about ("more candles to track = harder to use correctly"), not an arbitrary difficulty
label:

| Tier | Candles | Chart badges | Shown |
|---|---|---|---|
| **Simple** | 1 | 9 (Doji and its 3 sub-types, Hammer, Shooting Star, Marubozu, Spinning Top, Belt Hold) | Always on |
| **Composite** | 2 | 10 (Engulfing, Harami, Piercing Line/Dark Cloud Cover, Tweezer Bottom/Top, Kicking) | On demand |
| **Advanced** | 3 | 12 (Morning/Evening Star, Three White Soldiers/Black Crows, Three Inside/Outside Up/Down, Abandoned Baby, Tasuki Gap) | On demand |
| **Complex** | 5 | 2 (Rising/Falling Three Methods) | On demand |

(Pattern Q&A below has one additional entry, **Hanging Man** — the exact same shape as Hammer, so
it has its own curated write-up but shows on the chart as a plain Hammer badge, since telling the
two apart requires knowing the preceding trend, which this chart's geometry-only detection
deliberately doesn't attempt.)

The Simple tier's badges are always visible; the other three tiers are **off by default** — a
"Pattern:" control above the chart groups all 4 pickers in one place, each with a checkbox list of
that tier's own patterns (and an "All" checkbox to toggle every pattern in that tier at once).
Checking a pattern shows it as a small colored badge directly under the candle where it completed;
hovering a badge draws a connector line up into the price chart so you can see exactly which
candle(s) it's pointing at, and the badge's own tooltip shows that candle's real Open/High/Low/
Close. Bullish-leaning badges are green, bearish-leaning ones are red, and badges whose meaning
depends on which candle they're attached to (Doji family, Marubozu, Belt Hold) use a neutral gray.
Every badge's 2-character label always fits: the full pattern name is in its tooltip, and the exact
same pattern name is what you'll find if you look it up in Pattern Q&A below.

## Candlestick Pattern Q&A

**Status: implemented and live-verified, 2026-09-20 through 2026-10-10.** A single permission,
`candlestick_question_answer:ask`, gates the whole feature — viewing/browsing and asking your own
question both require it, zero default grants, same "Admin or Admin-Master can grant to any role"
pattern as Stock Analysis/Usage Audit. **Reachable even without `stock_analysis:view`** (fixed
2026-10-07): the "Stock Analysis" nav link shows up with either permission; a session holding
*both* gets a "Stock Analysis ▾" popover to choose between Candlestick Charts and Candlestick
Tutorial (this page's own nav name), a session holding only `:ask` lands directly on this page.
Also reachable via "Tutorial →" on the Candlestick Charts panel, or "Ask about patterns →" inside
an open chart. There are two completely independent ways to get an answer:

### Browse Curated Questions

A searchable table of **every pattern's pre-written Q&A**, organized the same way a textbook
chapter would be — each pattern has exactly 5 questions, one per category:

1. **Definition** — "What is a _ pattern?"
2. **Interpretation** — what the pattern suggests about the shift in buying/selling control
3. **Reliability** — what makes a real occurrence of it more or less trustworthy
4. **How to Use** — how it's typically acted on in practice
5. **Common Mistakes** — the most common way people misread or misapply it

Clicking a question expands its answer inline, directly underneath — including a small diagram of
the pattern's shape where one exists (every pattern currently has one). The table can be filtered by
**Pattern**, **Complexity** (Simple/Composite/Advanced/Complex, same 4 tiers as the chart), and
**Category**, or searched by typing any pattern name or keyword. Browsing is instant and free —
nothing here ever calls an LLM.

### Ask Your Own Question

A free-text box for a question not already covered by the curated table above, plus an "(i)"
button next to the "Question" label showing real example phrasings the engine already recognizes
(added 2026-10-08, since the regex patterns behind those matches aren't something a user could
otherwise guess). Pick a **Trading Horizon** — **Day-Trading**, **Swing Trading**, **Long-Term
Investment**, or **All**. As of 2026-10-08, horizon is purely **informational**, never
exclusionary: every matched pattern name shows a small colored badge next to it — green if it's
relevant to your chosen horizon, red if it isn't, neutral if you picked "All" (nothing to compare
against) — instead of silently dropping a pattern from the answer just because it isn't tagged
for your horizon. This fixed real cases like "What does Three Inside Up mean?" returning a flat
"can't answer" under Day-Trading for no visible reason.

**Behind the scenes, an answer is resolved through three layers, cheapest first — this is
invisible to you except in how fast/cheap an answer arrives**:

1. **Cache** — if anyone has asked the exact same question before (regardless of which horizon
   they used), you get the stored answer instantly, no LLM call.
2. **Question templates** — a small, admin-maintained library of recognized question *shapes*
   ("What is X?", "Is X bullish or bearish?", "Which patterns need a prior uptrend?", etc. — see
   the "(i)" popover above for the current list) answers instantly and for free, with zero LLM
   involvement, for every role that holds `:ask` — even one without LLM access at all.
3. **The LLM** — only reached if no template matches, and only for a role additionally holding
   `candlestick_question_answer:llm_calling` (a child permission of `:ask` — granting `:ask`
   alone gets you cache + templates only). The LLM searches the curated knowledge base, possibly
   more than once, refining its search, and prefers building its answer from that curated
   content whenever it addresses the question. **As of 2026-10-09**, if the curated content has
   nothing on the specific question (e.g. "can Tasuki Gap be combined with other patterns?" — a
   cross-pattern question no single curated entry covers), it may answer from its own general
   candlestick-pattern knowledge instead of refusing — always flagged internally as
   `fromGeneralKnowledge: true` so this is never silently indistinguishable from a curated
   answer. It still never answers anything outside candlestick-pattern education, and never gives
   personalized trading advice, regardless of which source the answer came from.

Every resolution (including a template answer) is recorded, so a repeat of the exact same
question — by anyone, under any horizon — is a free cache hit going forward.

**Rate-limited per user** — but only the LLM layer above actually counts against it, since cache
hits and template answers are both free. A shared budget across every LLM question you ask,
admin-configurable (Admin Console → Config Properties → "Candlestick Q&A" group — currently 10
questions per rolling 10-minute window; `admin`/`admin-master` are exempt entirely). Browsing
curated questions never counts against this limit either way.

### Popular Questions

Below the Ask form, a list of the most-asked questions so far (by how many times each has been
asked, not when), each already expanded with its stored answer and a small "LLM" (richer,
AI-synthesized) or "Template" (instant, deterministic) badge showing how it was originally
resolved. If you hold `candlestick_question_answer:delete_history` (a child of `:ask`, zero
default grants — an admin grants it the same way as any other permission), a small 🗑 icon on
each row lets you remove it from the list with an inline confirm step.

### Managing the curated content & question templates (admin)

A separate permission, `candlestick_question_answer:manage_content`, controls a small Admin
Console screen for adding new patterns and their curated Q&A entries directly (content created
this way is Approved immediately — there's no pending-review queue for admin-authored content
today). This is how every pattern described in the Pattern Detection section above got its
curated write-up and diagram in the first place. The same admin page also has a **Question
Templates** section — create/activate/deactivate the regex-based templates the second cascade
layer above uses, each with a required example phrasing shown to end users via the "(i)" popover.

## Summary pills and number formats (2026-11-16)

### Summary pills
- Twelve pills sit above the two cards, in two groups of six.
- **Above Allocation:** Total $, Holding $, Cash, Total Gain/Loss, Today's $, % Today's.
- **Above Performance:** Top Gainer, Top Loser, % Top Gainer, % Top Loser, Top Sector $ +, Top Sector $ −.
- Each group is one line on a wide screen. On a narrow screen, each group scrolls sideways.
- Labels are bold. Total Gain/Loss and the two Top Sector pills are the widest; the others are 80% of that width.
- Top Gainer and Top Loser show a stock and its dollar change. The % pills show a stock and its percentage change, whatever the size of the holding.
- **Top Sector $ + and $ −** consider the top 12 sectors. Each shows the sector name on a deep-teal chip, with its signed dollar change below.

### Number formats
- **Dollar values** show whole dollars, for example $251,489. Sector totals on the Allocation headings keep the short form, for example $42.7K.
- **Prices, average cost, and quantities** keep two decimals, for example $64.54.
- **Percentages** show two decimals, for example +1.14%.
- **Dates** on Manage Portfolio and Portfolio Template use 24-hour time.

## Portfolio Page — Allocation, Performance, and Lifecycle (2026-11)

### Allocation card — "Top-6 Sectors"
- Choose **Top-6 Sectors** next to "By Sector". It shows one horizontal bar chart per sector, for your six largest sectors by current value.
- Each bar is one stock's current market value. Sector totals appear in the chart heading, for example "Technology ($42.7K)".

### Sectors 7-12 (only when there are more than six sectors)
- On the Allocation card, a **7-12 Sectors** button appears beside Top-6 Sectors. It shows the seventh to twelfth largest sectors, in the same layout.
- In the Performance view dropdown, **7-12 Sectors** appears under the same condition. It uses the same window and Value / Percent buttons.
- The summary pills **Top Sector $ +** and **Top Sector $ −** consider the top 12 sectors, not just the top 6.

### Performance card — one line of controls
- The first line holds the title "Performance", the period buttons, the view dropdown on the right, and a scrolling note on the left when prices are cached.
- **View dropdown:** Top-6 Sectors (the default), 7-12 Sectors (only when the portfolio has a seventh sector), Outlier, or All.
- **Top-6 Sectors** shows six charts, one per sector, for the window you pick: **1D, 5D, 10D, 15D, 30D, 60D, 90D, or 120D** (trading days). 1D is selected by default.
  - Each bar is a stock's gain or loss for that window. Green is a gain, red is a loss.
  - The **Value ($) / Percent (%)** buttons switch the bars between dollars and percent. The sector heading shows the sector's total change, signed and coloured.
  - 1D uses today's live price against yesterday's close, but only while the market is open.
- **Outlier / All** show the period tabs (1D to 120D, Custom, Today ($)) as before.
- **Scrolling note:** when the history comes from the last saved refresh instead of a fresh click, the first line shows "Cached history through [date] close. Click Refresh Prices for the latest prices." Clicking Refresh Prices replaces it with fresh prices.

### Transaction History tab
- Opens sorted by **Date, newest first**, then **Value, largest first** within the same date. You can change either sort level from the drop-down menus.

### All Portfolio — one combined view (2026-11)
- The Portfolio tab has a third button, **All Portfolio**, next to Legacy and Flex. Anyone who can use Legacy or Flex sees it. It needs no separate permission.
- It shows one read-only view of all your Active portfolios, Legacy and Flex together. Nothing is saved: the view is worked out fresh each time you open it. You can't import, rename, or delete from here, and there is no Transaction History tab.
- **Which portfolios are included:** there is a tick-box for each portfolio, all ticked by default. Untick one and every number, chart, and table updates. The line "3 of 4 portfolios included" shows what you are looking at. Your choice is remembered in this browser only. A portfolio you create later starts ticked.
- **How stocks are combined:** a stock held in several portfolios becomes one row. Quantity and cost are added together, and the average cost is weighted by cost. Each stock is priced once, using its most recently refreshed price, so the same stock never shows two prices. Allocation is worked out against the combined total, and cash from all included portfolios is added into one Cash figure.
- **Held in column:** shows the portfolio's name when only one holds the stock, or "3 portfolios" when several do. Hover to see how many shares each one holds.
- **Major and Minor** use the same rule as everywhere else (above 2.5% allocation, or $5,000 or more) but measured against the combined total.
- **Prices as of:** shows the market date of the oldest price among the included portfolios (for example "Fri, Dec 4, 2026 close"), plus "N of M not updated" when some are older, so it never claims to be fresher than it is. See "Fetch Failure Alerts" below.
- **Refresh Prices:** refreshes every included portfolio in one click, then redisplays. A stock held in several portfolios is fetched once. After the market closes, prices already fetched that day are reused, so a repeat click costs nothing extra. If one portfolio fails to refresh, the others still do, and a note says how many failed.
- **Possible duplicate warning:** if two included portfolios hold the same stocks in identical quantities (at least 80% of the smaller one's symbols), a yellow warning names them. It is only a guess. If they are the same account uploaded twice, untick one so it isn't counted twice. Nothing is blocked.

### Hiding very small stocks from the sector bar charts (2026-11)

An admin-master can set a minimum stock value so tiny positions don't crowd the six sector charts. In **Admin → Config Properties**, group **Portfolio Chart Display**, there are two settings, both in whole dollars:

- **Stock Value (Individual) - Min Threshold:** used on the Legacy and Flex pages.
- **Stock Value (All) - Min Threshold:** used on the All Portfolio tab, where a stock's value is its combined value across portfolios.

A stock worth less than the setting gets no bar in the Top-6 and 7-12 sector charts, on both the Allocation and Performance cards. Everything else still counts it: the sector header totals, the summary pills, the Holdings table and the other chart views. A small line under the charts says how many stocks are not shown, and it appears only when at least one is hidden. The default is 0, which hides nothing.

### Downloading a portfolio as a CSV file (2026-12)

Click **Download CSV**, next to Refresh Prices, on the Legacy, Flex, or All Portfolio page. It saves a spreadsheet-style file named like `Fidelity-Legacy_2026-12-20.csv`. The file is meant to be uploaded to ChatGPT, Claude, or similar when you want a second opinion on rebalancing. It costs no market-data calls.

- **One row per stock**, largest position first, and a final **CASH** row.
- **Columns:** portfolio name, symbol, name, asset type (Stock / ETF / Crypto / Cash), sector, quantity, average cost and current price per share, cost basis, market value, gain/loss in dollars and percent, allocation %, the sector's allocation %, today's change in dollars and percent, 5-, 30- and 90-day returns, market cap, first purchase date, and when the price was last updated. A blank cell means the value isn't known.
- **Number formats:** dollar amounts are whole dollars; prices and percentages have two decimals. Because of rounding, the rows can differ from the portfolio total by a dollar or two.
- **All Portfolio** adds one column per included portfolio, named `in_<portfolio name>`, with a **Y** where you hold that stock in that portfolio. Only the portfolios ticked on the page get a column.
- **Allocation includes cash:** `allocation_pct` is each position's share of holdings plus cash, so it can differ from the Alloc % column on screen, which counts holdings only.
- **Freshness:** the 5/30/90-day returns use the last saved closing price, not the live price. Click **Refresh Prices** first if you want today's figures. Crypto has no history and shows blank.
- There is no P/E column; your market-data plan doesn't supply it.
- The file contains your real holdings. Anything you upload to an outside service is outside this app's control.

### Deleting your own portfolio (Soft-Delete)
- On the Legacy Dashboard, click the pencil next to a portfolio name. The rename form shows **Save**, **Cancel**, and a **trash icon**.
- The Flex page's portfolio buttons have the same pencil and trash icons.
- Clicking the trash icon shows a warning: "This will remove the portfolio… To get it restored you will have to raise a support ticket, and restoration may not be guaranteed." Confirm to continue.
- The portfolio is hidden from your Portfolio tab. Nothing is deleted. Only an administrator can restore it, from Admin → Portfolio Admin → Manage Portfolio.
- Your Flex portfolio limit doesn't count a portfolio you've soft-deleted.
- A Flex portfolio still waiting for its template to be saved (Flex-Err) can also be soft-deleted this way. The resolution banner's own Delete is still a permanent delete for those.

### Admin → Portfolio Admin
- This tab used to be called "Portfolio Templates". It now has two sub-tabs:
  - **Portfolio Template:** the existing template approval screen, unchanged.
  - **Manage Portfolio:** every portfolio across all users and all statuses (Active, In-Active, Soft-Delete).
- **Filters** (single-select): User, Portfolio Type (Legacy or Flex), Portfolio Template, and Status.
- **Default sort:** user, then type, then status, then name.
- **Portfolio Template column:** shows the template name for each Flex portfolio. Legacy portfolios show "—".
- **Last Updated, Holdings, and Market Value** columns show when the portfolio last changed, how many holdings it has, and their total market value.
- Dates use 24-hour time, for example 15 Nov 2026, 14:30.
- **Restore** (circular-arrow icon) appears only on Soft-Delete rows. It returns the portfolio to Active. If the owner has since created an active portfolio with the same name, the restore is refused with a message.
- **Permanent delete** (trash icon) also appears only on Soft-Delete rows. It shows the warning "All records pertaining to this portfolio will be permanently deleted and can't be recovered." Confirming removes the portfolio and all its holdings, uploads, and history. This can't be undone.

### Portfolios created from a template
- On the Portfolio Template list, each template has a chevron (›) button beside its name. It turns down when open. Click it to see every portfolio created from that template, with owner, name, status, created and last-updated dates, number of holdings, and market value.
- The list includes soft-deleted portfolios, since they still use the template.

### Deleting a template that still has portfolios attached
- A template can't be deleted while any portfolio is still bound to it, including a soft-deleted one.
- When you try, the **Bound Portfolios** pop-up opens and lists the linked portfolios:
  - An **Active** portfolio shows a **Soft-Delete** button. Confirming hides it from its owner.
  - A **Soft-Delete** portfolio shows a permanent **Delete** button, with the same warning as Manage Portfolio.
- Approved templates can't be deleted at all. Reject them first.

## Fetch Failure Alerts, "Report to admin", and Incomplete Runs (2026-12-06)

**Why this exists.** On 2026-12-06 a Contrarian Finder scan and a Refresh Prices on "All Portfolio"
both appeared to succeed while most of their FMP calls had actually timed out. The scan counted the
failed symbols as "filtered out" (453 of 481), and Refresh Prices quietly left most holdings on
Thursday's prices. Failures are now shown to the user instead of hidden.

**What a user sees**
- **Refresh Prices (Dashboard, Flex and All Portfolio).** If any symbol could not be loaded, a red
  banner appears at the top of the page, for example "Prices could not be loaded for 60 of 85
  symbols (45 timeout, 15 FMP rate limit). Those prices are out of date." "Show symbols" lists them.
- **Contrarian Finder scan.** A red banner adds up the failures across all batches: "98 of 481
  symbols could not be loaded from FMP (...). These were NOT filtered out — they were never
  evaluated, so the results may be missing stocks." Symbols that loaded fine but did not pass the
  quality filter are still counted as "filtered out"; failed loads are now a separate category.
- **"Prices as of" now shows the market date.** It reads for example "Prices as of Fri, Dec 4, 2026
  close" instead of the time we wrote the row. A save made on a weekend or before the 9:30 AM ET open
  counts as the previous weekday's close; after 4 PM ET it counts as that day's close; during market
  hours it still shows the time. If some holdings are older than the latest session it adds an amber
  "· N of M not updated". It follows the oldest holding, so one stale symbol never hides behind a
  fresh-looking date. There is no holiday calendar.

**Report to admin.** Both banners have a "Report to admin" button and an optional note box. Clicking
it files a Support ticket (the same helpdesk as the Support link) with the feature, time, counts,
reasons, the symbols, and, for scans, the run id. An admin sees it under Admin → Support Tickets as
a new ticket. After sending, the button changes to "Reported to admin ✓" so one failure is not
reported twice.

**Failure reasons** shown in the banner: FMP rate limit, timeout, network error, invalid or expired
FMP key, or FMP error.

**How the app now protects itself from timeouts**
- At most 20 FMP calls are in flight at once, and at most 250 are started per rolling minute (the
  FMP plan limit is 300 per minute, so this leaves headroom). This applies to Refresh Prices,
  Momentum, Stock Preview and the Contrarian scan.
- A call that fails with a rate limit, timeout or network error is retried once after 1.5 seconds
  before it counts as a failure.
- The Contrarian scan fetches 10 stocks at a time within a batch, and waits **75 seconds** between
  batches (it used to be 62). While waiting, a circular countdown dial shows the seconds left.

**Incomplete runs (Contrarian Finder).** Each saved run now has a status. A run becomes
**Incomplete** when more than 10% of its symbols failed to load from FMP; otherwise it is Complete.
- The shared "last scan" that other users see, and the history retention count, only consider
  **Complete** runs. A bad run can never replace the last good scan for viewers.
- The Run History drawer shows a red "Incomplete (N failed)" badge on such runs, and an
  "Incomplete runs only" checkbox filters to them.
- **Deleting a run.** Only an **admin-master** holding `contrarian_finder:delete_run` sees a 🗑 icon
  on each row, followed by a Delete / Cancel confirm step. The permission is a child of
  `contrarian_finder:view_history`, has no default grants, and can only be granted to admin-master
  (like `config_properties:manage`). A plain admin sees the badges and filter but no delete icon.
- The user's own browser keeps the scan it just ran in session storage, so a deleted bad run can still
  appear on that tab until the tab is closed or the scan is re-run.

**Weekend scan window fix.** A scan run on a weekend, before the Monday open, or after about 8 PM ET
used to start its window one trading day too recently (a "10-day" scan covered 9 trading days). It
now measures exactly the chosen number of trading days back from the latest session.

## Known leftover, not cleaned up yet

`m_function_master` also has an orphaned `apiKeys:bringMyOwn` entry (and a matching
`m_role_permissions` grant on `user-contra-withKey` and `admin-master`) from an earlier,
abandoned attempt at this same feature, predating `api_keys:manage_own`. It isn't checked by
any route and is harmless, but it's dead catalog data. Left in place pending a decision on
whether to remove it via the Manage Functions screen.
