# Database Schema

**The database is CockroachDB Cloud, not PostgreSQL** — worth stating plainly since the two are
easy to conflate. CockroachDB is PostgreSQL **wire-compatible**: the backend connects to it with
the standard `pg` npm package (`backend/package.json`), the same driver you'd use for real
Postgres, and most SQL here reads like ordinary Postgres. But it is a different database engine
under the hood (distributed, not Postgres's own storage/replication), and that leaks through in a
few concrete ways already hit in this codebase:
- `SERIAL` in a migration's raw SQL compiles to `INT8 DEFAULT unique_rowid()` once actually
  built — a random 64-bit id, not a true incrementing sequence. This doc mirrors what
  CockroachDB actually built (via `SHOW CREATE TABLE`), not the raw migration SQL, precisely
  because of divergences like this one.
- `node-pg` returns CockroachDB's `INT8` columns as JS **strings**, not numbers — several
  services (`marketData.service.ts`, `roles.service.ts`, `contrarianFinder.service.ts`, others)
  have an explicit `Number(...)` coercion specifically because of this.
- Some Postgres features/extensions don't exist or behave differently (e.g. no partial-unique-
  index `ON CONFLICT` inference relied on anywhere in this schema by design — see
  `tx_shared_contrarian_run`'s user-tier upsert, which does an explicit `DELETE` + `INSERT`
  instead, precisely to avoid depending on that).

Database `stockPortfolioAnalysis` on CockroachDB Cloud. Source of truth is
`backend/src/db/migrations/*.sql`, applied via `npm run migrate` (see `migrate.js`).

**How to regenerate this doc / check live state yourself:** run `SHOW CREATE TABLE <name>;`
in the CockroachDB console's SQL Shell, or `SHOW TABLES FROM "stockPortfolioAnalysis".public;`
to list all tables. Don't trust the console's Databases *overview* page — it caches table
counts and can show 0 even when tables exist (see `SHOW TABLES`/SQL Shell instead).

## Naming convention

Tables are prefixed by category (settled 2026-07-10):
- **`m_`** — master/reference data (`m_tickers`, `m_index_master`, `m_index_constituent`,
  `m_roles`, `m_role_permissions`, `m_function_master`,
  `m_portfolio_template_mapping_master`/`_dtls`, `m_config_group`, `m_config_property`,
  `m_config_property_value`, `m_security_question`).
- **`tx_`** — transactional, portfolio-scoped data (`tx_portfolios`, `tx_holdings`,
  `tx_cash_positions`, `tx_uploads`). **Exception: `tx_shared_contrarian_run`** (added
  2026-08-04) is `tx_`-prefixed despite being neither portfolio-scoped nor per-user — the
  user's own call: running a Contrarian Finder scan is itself a **transaction performed by a
  role**, not an admin-exclusive system job — both `admin` and the `user-contra-*` roles can
  trigger one — so `tx_` still fits the "record of an action a user took" sense the other
  `tx_` tables carry, even though this particular action's *result* (one row per completed
  scan) is shared/global rather than scoped to that one user's own portfolio. This also sets
  the precedent for the still-open "what prefix for non-user-scoped shared/cache data"
  question `user_evt_`'s own note below flags (e.g. the on-hold shared quote cache) — future
  shared/global tables can follow this same `tx_` precedent instead of inventing a new bucket.
- **`sys_`** — internal bookkeeping, not app data (`sys_schema_migrations`;
  `sys_usage_aggregation_watermark` added 2026-09-05, Usage Audit Phase 1).
- **unprefixed** — `users`, `users_subscriptions`, `users_roles`, `users_security_answers`
  (added 2026-08-29, Self-Registration & Password Policy). Deliberately left out of the
  `tx_` bucket (they're account-level, not portfolio-scoped transactional data) and don't fit
  `m_`/`sys_` either. `users_subscriptions` (added 2026-07-12), `users_roles` (added
  2026-07-31), and `users_security_answers` are all grouped with `users` rather than given
  their own prefix, since each is a child of the account itself — per-user assignment data,
  not reference/static data (that's what keeps `users_roles` out of `m_`, even though it's
  *about* roles, and `users_security_answers` out of `m_` despite being *about*
  `m_security_question`).
- **`user_evt_`** — per-user event/log data (added 2026-07-31: `user_evt_usage`,
  `user_evt_usage_summary_monthly`; `user_evt_impersonation_log` added 2026-08-28;
  `user_evt_password_history` added 2026-08-29). A new bucket, added when usage tracking
  didn't fit any of the other three: `tx_` is explicitly portfolio-scoped (usage events are
  user-scoped, not portfolio-scoped), `sys_` is explicitly internal-bookkeeping-not-app-data
  (usage events are real business data), and `m_`/unprefixed are both for relatively static,
  non-growing data (the opposite of an append-only event log). Does **not** apply to
  non-user-scoped event/cache data (e.g. a future shared quote cache, keyed by symbol not by
  user) — that would need its own bucket if/when it's built. **`user_evt_password_history` is
  the one table in this bucket with no TTL** — every other `user_evt_` table expires old rows
  automatically; this one needs "last 5" to survive indefinitely per account, so it's pruned
  by application code (`passwordHistory.service.ts`) instead. Still belongs in this bucket
  (per-user append log, real business data) despite the TTL exception.

Tables were originally created unprefixed (migrations 001–008) and renamed in two follow-up
migrations: `009_rename_master_tables.sql` (the 3 `m_` tables) and
`010_rename_transactional_tables.sql` (the 4 `tx_` tables). `sys_schema_migrations` was
renamed via a one-off manual `ALTER TABLE` (see its section below for why that one couldn't
go through a normal migration file). Internal constraint/index names (e.g.
`holdings_pkey`, `index_constituent_pkey`) were **not** renamed by CockroachDB's
`ALTER TABLE ... RENAME TO` — they still carry the original, unprefixed table name. That's
expected — only the table names themselves changed.

## Entity relationships

```
users (1) ──< tx_portfolios (many)
     │            │
     │            ├──< tx_holdings (many)
     │            ├──< tx_cash_positions (1, unique per portfolio)
     │            ├──< tx_uploads (many)
     │            ├──< tx_portfolio_action_hist (many)
     │            └──> m_portfolio_template_mapping_master (1, via upload_template_id, nullable)
     │
     ├──< users_subscriptions (many, one per provider e.g. fmp/finnhub)
     ├──< users_roles (many) >── m_roles (1) ──< m_role_permissions (many) >── m_function_master (1, via FK on permission_key)
     ├──< users_security_answers (many, one per answered question) >── m_security_question (1)
     ├──< user_evt_usage (many)
     ├──< user_evt_usage_summary_monthly (many)
     ├──< user_evt_impersonation_log (many, via admin_user_id AND target_user_id — 2 FKs to users)
     ├──< user_evt_password_history (many)
     └──< m_portfolio_template_mapping_master (many, via created_by/reviewed_by, both nullable)

m_index_master (1) ──< m_index_constituent (many)

m_portfolio_template_mapping_master (1) ──< m_portfolio_template_mapping_dtls (many)

m_config_group (1) ──< m_config_property (many) ──< m_config_property_value (many)
     m_config_property_value.changed_by ──> users (many, nullable, ON DELETE SET NULL)

m_tickers  — standalone reference table, not FK'd from anywhere
```

All child tables cascade-delete when their parent is deleted (`ON DELETE CASCADE`).

`m_tickers` and `m_index_constituent.symbol` are intentionally **not** foreign-keyed to
each other or to `tx_holdings.symbol` — they're reference/lookup data, and a symbol
appearing in a portfolio or an index shouldn't be blocked by missing metadata coverage.

## Tables

### `users`
| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `email` | `VARCHAR(255)` | `NOT NULL`, unique |
| `password_hash` | `VARCHAR(255)` | nullable; bcrypt hash, set/read by `auth.service.ts` since 2026-07-12 |
| `first_name` / `last_name` | `VARCHAR(50)` | nullable; added by migration `033`, 2026-08-29 (Self-Registration & Password Policy). Required by self-registration (`POST /auth/signup`), needed for the password policy's own name-substring rule — nullable so existing rows and admin-created accounts (`users.service.ts`'s `createUserAccount`, which still doesn't collect a name) are unaffected; that rule just silently doesn't apply when these are `NULL` |
| `flex_max_pending_templates_override` / `flex_max_approved_templates_override` / `flex_max_portfolios_override` | `INT8` | nullable; added by migration `039`, 2026-09-05 (Flex Portfolio Quota Limits, Phase 3). Per-user overrides of the 3 global `Flex Portfolio Limits` Config Properties (`portfolio_flex_max_pending_templates`/`_approved_templates`/`portfolio_flex_max_portfolios`) — `NULL` means "use the global default", a set value overrides it for that one user. Schema only as of `039`; not yet read by any enforcement code |
| `created_at` | `TIMESTAMPTZ` | default `now()` |
| `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `users_pkey` (PK), `users_email_key` (unique).

### `users_subscriptions`
Added by migration `013`, 2026-07-12. Per-user, per-provider API key + subscription
metadata — one row per `(user_id, provider)`, so adding a future provider beyond
FMP/Finnhub needs zero schema changes (just a new value in
`userSubscription.controller.ts`'s `ALLOWED_PROVIDERS` allowlist, not a DB constraint).
Built for the "bring-your-own API key" model (Option A) the user chose over a shared
pooled backend key.

**`api_key_encrypted` is always ciphertext** — AES-256-GCM via `backend/src/utils
/encryption.ts` (Node's built-in `crypto`, no external dependency), storing
`iv:authTag:ciphertext` (hex, colon-delimited) as one string. The raw key is decrypted
server-side only to compute a masked display value (`••••••••` + last 4 chars) —
`userSubscription.service.ts`'s `listSubscriptions()`/`upsertSubscription()` never return
the plaintext key in their result. Requires `API_KEY_ENCRYPTION_KEY` (32-byte hex, separate
from `JWT_SECRET`) in the environment — validated eagerly at module load, same as
`pool.ts`'s fail-fast pattern for `DATABASE_URL`.

**Wired into every FMP/Finnhub call site as of 2026-07-12** — `quotes.controller.ts`,
`contrarianFinder.controller.ts`, `momentum.controller.ts`, `analysis.controller.ts`,
`stockPreview.controller.ts`, and `portfolio.service.ts`'s `refreshPrices` all resolve +
decrypt the calling user's own key from this table via `userSubscription.service
.getDecryptedKey()`, instead of the global `env.fmpApiKey`. See Architecture.md Section 1.

**Admin-Master Fallback API Key (User Manual.md, added 2026-08-02)**: a user with no row here
for a given provider no longer always gets a hard `503` — `getDecryptedKey()` now falls back
to the single `admin-master`-role account's own key first, for callers whose role is `user`,
`admin`, or `user-contra-wokey` (not `user-contra-withkey`, whose entire purpose is bring-
your-own). Only if that fallback source ALSO has no key does the caller finally get a
`MissingUserApiKeyError` → `503`, with a message pointed at "contact an admin" rather than
"add your own key," since a fallback-eligible role may not even have `api_keys:manage_own`.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` |
| `provider` | `VARCHAR(50)` | `NOT NULL` — e.g. `'fmp'`, `'finnhub'`; validated against an app-level allowlist, not a DB constraint |
| `api_key_encrypted` | `TEXT`/`STRING` | `NOT NULL` — always ciphertext, never plaintext |
| `plan_tier` | `VARCHAR(50)` | nullable, free text (no DB-level enum — deliberate, per the user's own call) |
| `status` | `VARCHAR(20)` | `NOT NULL`, default `'active'` — free text, not constrained to a fixed set |
| `renewal_date` | `DATE` | nullable, **informational/self-reported only** — no automatic enforcement based on this date. Note: `node-pg` returns `DATE` columns as JS `Date` objects with a local-midnight quirk (observed live: `2027-01-01` round-tripped through the API as `2027-01-01T05:00:00.000Z`) — cosmetic, but worth knowing before a frontend renders this naively |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `users_subscriptions_pkey` (PK), `users_subscriptions_user_id_provider_key`
(unique on `user_id, provider` — this is what makes `upsertSubscription()`'s
`ON CONFLICT (user_id, provider) DO UPDATE` update-in-place instead of erroring/duplicating).

### `m_roles`
Added by migration `015`, 2026-07-31 (Architecture.md Section 3 item 6 — Functional
Authorization). Role catalog — master/reference data, same bucket as `m_index_master`.
Seeded with exactly two rows, `'user'` (every existing account was backfilled into this role
by the same migration) and `'admin'`.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `name` | `VARCHAR(50)` | `NOT NULL`, unique |
| `created_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_roles_pkey` (PK), `m_roles_name_key` (unique).

### `users_roles`
Added by migration `015`. Which role(s) each user has — per-account assignment data, so
unprefixed like `users_subscriptions` rather than `m_`-prefixed (it's not itself reference
data, even though it's *about* a reference table). Schema supports many-to-many (a user could
have multiple roles), but `roles.service.ts`'s `setUserRole()` enforces a single-role-per-user
business rule for now — it replaces, not appends.

| Column | Type | Notes |
|---|---|---|
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE`, part of composite PK |
| `role_id` | `INT8` | FK → `m_roles(id)`, `ON DELETE CASCADE`, part of composite PK |

Indexes: `users_roles_pkey` (composite PK on `user_id, role_id`).

### `m_role_permissions`
Added by migration `015`. Which permissions each role grants — static configuration, child of
`m_roles`, mirroring how `m_index_constituent` is the child of `m_index_master`.
`permission_key` is free-text (app-enforced vocabulary, e.g. `'contrarian_finder:scan'`,
`'roles:manage'`) rather than a DB enum, so gating a new feature never needs a schema change —
just a new `INSERT`. Checked by `requirePermission(key)` middleware.

| Column | Type | Notes |
|---|---|---|
| `role_id` | `INT8` | FK → `m_roles(id)`, `ON DELETE CASCADE`, part of composite PK |
| `permission_key` | `VARCHAR(100)` | `NOT NULL`, part of composite PK |

Indexes: `m_role_permissions_pkey` (composite PK on `role_id, permission_key`).
`permission_key` also carries a **FK** to `m_function_master(permission_key)` as of migration
`016` — a role can never be granted a permission key that isn't a real registered function.

**One key, `config_properties:manage`, is additionally app-level restricted to only ever be
granted to the `admin-master` role** (added 2026-08-24, alongside `m_config_property` below) —
a small hardcoded `ADMIN_MASTER_ONLY_PERMISSIONS` set in `roles.service.ts`'s
`grantPermission()`, not a DB constraint. This is a deliberate, narrow exception to "every gate
in this app is DB-driven, never a hardcoded role-name check" — the permission mechanism itself
stays fully DB-driven (still a real, revocable row here, still checked by `requirePermission`
like everything else); only *which role this one specific key can be granted to* is hardcoded.

### `m_function_master`
Added by migration `016`, 2026-08-01 (Admin Console, Architecture.md Section 3 item 6
follow-up). Catalogs only the app "functions" that are genuine **exceptions** to the default
"any signed-in user can use it" rule — deliberately **not** a row for every application
function (Momentum, Long-Term Analysis, Contrarian Comeback, and Portfolio Refresh Prices have
no row here and no `requirePermission` gate, since none of them are exceptions). Feeds the
"View/Edit Permission" screen's fixed-dropdown picker (filtered to `active`+`QA-Test` —
`Dev-WIP`/`inactive` hidden since granting those wouldn't do anything yet) and the "View/Manage
Functions" admin screen. `status` lifecycle is app-enforced (`functionMaster.service.ts`'s
`isValidStatus()`), not a DB check constraint.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `permission_key` | `VARCHAR(100)` | `NOT NULL`, unique — referenced by `m_role_permissions.permission_key`'s FK |
| `name` | `VARCHAR(100)` | `NOT NULL` |
| `description` | `TEXT`/`STRING` | nullable |
| `status` | `VARCHAR(20)` | `NOT NULL`, default `'active'` — `'active'`\|`'inactive'`\|`'Dev-WIP'`\|`'QA-Test'` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_function_master_pkey` (PK), `m_function_master_permission_key_key` (unique).

Seeded with exactly 5 rows: `contrarian_finder:scan` (pre-existing, migration 015) plus the 4
new admin-capability keys this migration introduces — `roles:manage` (**re-keyed** here: used
to gate `PUT /users/:id/role`, now gates `POST /roles` instead — the existing `admin` grant row
from migration 015 didn't move, its *meaning* just shifted), `permissions:manage`,
`users:manage_roles` (takes over gating `PUT /users/:id/role`), `functions:manage`.

### `user_evt_usage`
Added by migration `015`. Raw per-user usage event log — one row per tracked action
(Momentum run, Contrarian Finder scan, Long-Term Analysis, Contrarian Comeback, Portfolio
Refresh Prices, Stock Preview), written by `usageTracking.service.ts`'s insert-only `logUsage()`.
In normal operation, rows are actively deleted by the app-level daily sweep
(`maybeRunDailyUsageAggregation()`) once they turn 3 days old — see
`user_evt_usage_summary_monthly` below. CockroachDB's native row-level TTL
(`WITH (ttl_expire_after = '35 days')`) is only a backstop for when the sweep hasn't run (e.g. no
logins for an extended period) and should rarely if ever actually fire.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` |
| `feature` | `VARCHAR(50)` | `NOT NULL` — free text (app-enforced vocabulary, not a DB enum) |
| `created_at` | `TIMESTAMPTZ` | default `now()` |
| `api_call_details` | `JSONB` | nullable, added migration `038` (Phase 1, 2026-09-05) — per-event breakdown of real external API calls, e.g. `{"fmp_quote": 20, "fmp_historical": 22}` for one `portfolio_refresh` event. `NULL` for low-volume features where one event already means ~1 call and `feature`/`event_count` already cover it. Schema-only as of `038` — stays `NULL` on every row until a later phase wires `logUsage()` to populate it. |

Indexes: `user_evt_usage_pkey` (PK).

### `user_evt_usage_summary_monthly`
Added by migration `015`. One row per `(user_id, feature, month)`. **Not** touched in real time by
`logUsage()` (that call is insert-only, straight into `user_evt_usage` above) — both `event_count`
and `api_call_details` are written exclusively by the same watermark-gated daily sweep
(`maybeRunDailyUsageAggregation()`, `usageTracking.service.ts`), which rolls every raw event row
older than 3 days into an `INSERT ... ON CONFLICT ... DO UPDATE` here, then deletes those raw rows.
A brand-new `(user_id, feature, month)` triplet has no row here at all until the sweep first runs
for it — up to ~3 days after that combination's first-ever event — which is exactly the gap the
User Usage Dashboard's Monthly tab surfaces via its "data reflects until `<cutoff>`" banner rather
than hiding. Retained via TTL
(`WITH (ttl_expire_after = '366 days')`) for the ~12-month cap. **Note on how the TTL actually
behaves**: CockroachDB's TTL clock resets on every row `UPDATE` (confirmed live via
`SHOW CREATE TABLE`: `ON UPDATE current_timestamp() + '366 days'`), not just at row creation —
in practice this is still correct for this table's purpose, since a given month's row only
gets updated while events for *that* month are still arriving; once the month ends, that row
stops being touched and its TTL naturally starts counting down from its last update, which is
effectively "~12 months after that month's activity finished," not "~12 months after the row
was first created."

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` |
| `feature` | `VARCHAR(50)` | `NOT NULL` — free text, same vocabulary as `user_evt_usage.feature` |
| `month` | `DATE` | `NOT NULL` — first of the month, e.g. `2026-08-01` |
| `event_count` | `INT8` | `NOT NULL`, default `0` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |
| `api_call_details` | `JSONB` | nullable, added migration `038` (Phase 1, 2026-09-05) — CUMULATIVE per-identifier call-count sums for this `(user_id, feature, month)`, e.g. `{"fmp_quote": 940, "fmp_historical": 968}`. Intentionally **not** written by the real-time upsert above — `event_count` stays the only real-time field; this column is meant to be populated only by a once-daily aggregation job (not yet built as of `038`) that merges `user_evt_usage.api_call_details` into it, keeping the hot path exactly as cheap as before. |

Indexes: `user_evt_usage_summary_monthly_pkey` (PK),
`user_evt_usage_summary_monthly_user_id_feature_month_key` (unique on `user_id, feature,
month` — this is what makes the `ON CONFLICT` upsert work).

### `user_evt_impersonation_log`
Added by migration `032`, 2026-08-28 ("Login-as" Impersonation). Audit trail for
`admin-master`-only "Login-as" sessions — one row per impersonation session started via
`POST /auth/impersonate`, closed via `POST /auth/stop-impersonating`. Retained via TTL
(`WITH (ttl_expire_after = '180 days')`) — deliberately longer than `user_evt_usage`'s 35 days
or `user_evt_usage_summary_monthly`'s 366 days' per-row reset behavior would suggest at a
glance; this is a security audit trail, not ordinary usage telemetry, so it's kept longer on
its own fixed schedule rather than reusing either existing retention window.

`ended_at` stays `NULL` if the impersonation session simply expires (the shorter
`impersonationExpiresIn`, default `1h`) or is abandoned rather than explicitly ended via
"Return to my account" — accepted as the normal shape for an ungraceful end, not treated as a
gap needing a background sweeper.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `admin_user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` — the impersonating admin-master account |
| `target_user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` — the account being viewed as |
| `started_at` | `TIMESTAMPTZ` | default `now()` |
| `ended_at` | `TIMESTAMPTZ` | nullable — set by `endImpersonation()` on an explicit "Return to my account"; stays `NULL` on expiry/abandonment, see above |

Indexes: `user_evt_impersonation_log_pkey` (PK).

### `tx_portfolios`
| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK |
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` |
| `name` | `VARCHAR(100)` | `NOT NULL` |
| `broker` | `VARCHAR(50)` | nullable |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |
| `upload_template_id` | `INT8` | nullable; added by migration `023`, Portfolio Upload — Flex. FK → `m_portfolio_template_mapping_master(id)`, `ON DELETE SET NULL`. `NULL` for every Classic/Legacy portfolio; set once a Flex portfolio's mapping is either an already-Approved template or its own new mapping has been saved via Save Template |
| `flex_template_status` | `VARCHAR(20)` | nullable; added by migration `023` — `'Flex'` \| `'Flex-Err'` \| `NULL`, app-enforced, no DB check constraint. `'Flex-Err'` is the "needs attention" state (portfolio created, mapping not yet proven/saved); `'Flex'` means resolved. App-enforced invariant (not DB-enforced): `flex_template_status = 'Flex'` iff `upload_template_id IS NOT NULL` |

| `status` | `VARCHAR(20)` | `NOT NULL`, default `'Active'` (migration `072`, 2026-11-14). `'Active'` \| `'In-Active'` \| `'Soft-Delete'`, app-enforced. Only `'Active'` is visible to the owner. `'Soft-Delete'` is set by the owner's Delete action (`POST /portfolios/:id/soft-delete`) and reversed only by an admin (`POST /portfolio-admin/portfolios/:id/restore`). `'In-Active'` is reserved; nothing sets it yet |

Indexes: `portfolios_pkey` (PK), `portfolios_user_id_name_active_key` (unique partial index on
`user_id, name` `WHERE status = 'Active'`, migration `073` — replaced the old inline
`UNIQUE (user_id, name)`). One active portfolio name per user; a soft-deleted portfolio releases its
name, and restoring it is refused if the name has been taken since.

### `tx_holdings`
| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK |
| `portfolio_id` | `INT8` | FK → `tx_portfolios(id)`, `ON DELETE CASCADE` |
| `symbol` | `VARCHAR(15)` | `NOT NULL` |
| `name` | `VARCHAR(200)` | nullable |
| `quantity` | `DECIMAL(18,6)` | `NOT NULL` |
| `purchase_price` | `DECIMAL(18,4)` | `NOT NULL` |
| `current_price` | `DECIMAL(18,4)` | `NOT NULL` |
| `sector` | `VARCHAR(50)` | nullable — a frozen, import-time snapshot only. `getPortfolio()`/`refreshPrices()` (`portfolio.service.ts`) read sector live via `LEFT JOIN m_tickers`, falling back to this column only when `m_tickers.sector` is still `NULL`/`'Unknown'` — see `m_tickers`' own section below (2026-11-06) |
| `purchase_date` | `DATE` | nullable |
| `cost_basis` | `DECIMAL(18,4)` | `NOT NULL` |
| `current_value` | `DECIMAL(18,4)` | `NOT NULL` |
| `gain_loss` | `DECIMAL(18,4)` | `NOT NULL` |
| `return_pct` | `DECIMAL(10,4)` | `NOT NULL` |
| `allocation_pct` | `DECIMAL(7,4)` | nullable |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |
| `price_updated_at` | `TIMESTAMPTZ` | nullable; added by migration `011`, 2026-07-12. Stamped by `POST /portfolios/:id/refresh-prices` **per holding**, only for holdings that actually got a fresh quote — see `tx_portfolio_action_hist` section below for why this is per-holding, not per-portfolio |
| `today_change_dollar` / `today_change_percent` | `DECIMAL` (unconstrained) | nullable; added by migration `014`, 2026-07-31. Position-level (quantity × per-share) dollar change and percent change for the day, set alongside `price_updated_at` on every refresh — persisted so `GET /portfolios/:id` can drive the Dashboard's "Today's $" views directly from DB state, not just the ephemeral refresh-prices response |

Indexes: `holdings_pkey` (PK), `idx_holdings_portfolio_id`, `idx_holdings_symbol`.

### `tx_cash_positions`
| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK |
| `portfolio_id` | `INT8` | FK → `tx_portfolios(id)`, `ON DELETE CASCADE`, unique (one row per portfolio) |
| `amount` | `DECIMAL(18,4)` | `NOT NULL`, default `0` |
| `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `cash_positions_pkey` (PK), `cash_positions_portfolio_id_key` (unique).

### `tx_uploads`
| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK |
| `portfolio_id` | `INT8` | FK → `tx_portfolios(id)`, `ON DELETE CASCADE` |
| `filename` | `VARCHAR(255)` | nullable |
| `source_format` | `VARCHAR(30)` | nullable |
| `rows_parsed` | `INT8` | `NOT NULL`, default `0` |
| `rows_skipped` | `INT8` | `NOT NULL`, default `0` |
| `errors` | `JSONB` | nullable |
| `uploaded_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `uploads_pkey` (PK), `idx_uploads_portfolio_id`.

### `tx_portfolio_action_hist`
Added by migration `012`, 2026-07-12. Buy/sell history — one row per symbol whose quantity
changed on a given `POST /portfolios/:id/import`, populated by diffing the old holdings
snapshot against the newly parsed one (`delta = newQty − oldQty`; `delta > 0` → `BUY`,
`delta < 0` → `SELL`, `delta === 0` → no row — this covers partial quantity changes, not
just brand-new/fully-closed positions). A symbol dropped entirely still gets a `SELL` row,
using its last-known price (the new import has no price for a symbol it doesn't contain).

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `portfolio_id` | `INT8` | FK → `tx_portfolios(id)`, `ON DELETE CASCADE` |
| `symbol` | `VARCHAR(15)` | `NOT NULL` |
| `action_type` | `VARCHAR(4)` | `NOT NULL` — `'BUY'` or `'SELL'` |
| `quantity_delta` | `DECIMAL(18,6)` | `NOT NULL`, always positive — direction comes from `action_type` |
| `price` | `DECIMAL(18,4)` | `NOT NULL` — the imported price, or the last-known price for a fully-sold symbol |
| `action_date_time` | `TIMESTAMPTZ` | default `now()` |

Indexes: `tx_portfolio_action_hist_pkey` (PK — this table was created post-rename, so
unlike the other `tx_`/`m_` tables its constraint name actually matches the live table
name), `idx_portfolio_action_hist_portfolio_id`.

### `tx_shared_contrarian_run`
Added by migration `020`, 2026-08-04. Persists the last completed Contrarian Finder scan
server-side, shared across every user — closes a real gap confirmed live the same day: since
only Admin/Admin-Master/`user-contra-*` roles can run a scan and regular users can only
*view* the outcome, a regular user (or the same admin on a different device/session) saw
nothing at all before this table existed, because results lived only in the running
browser's `sessionStorage`, never anywhere shared. See `tx_` naming-convention exception note
above for why this non-portfolio-scoped table still uses the `tx_` prefix.

**2026-12-06 update — `status`/`failed_count` now exist** (migration `076`, see the column table below): the "no `status` column / every row is a completed run" statement in the next paragraph is historical. A run is now `Complete` or `Incomplete` (>10% of symbols failed to load from FMP); viewers' last scan and retention pruning ignore `Incomplete` rows, and an admin-master can delete any run from the Run History drawer (`contrarian_finder:delete_run`, migration `077`).

**Write-once-per-scan, not per-batch**: the client-orchestrated batch-scan flow
(`useContrarianBatchScan()` in `frontend/src/api/contrarianFinder.ts`) is unchanged — one row
is written only once, when a scan reaches `phase: 'done'` successfully, with the
already-fully-assembled results (fire-and-forget `POST /contrarian-finder/last-scan`, gated
by `requirePermission('contrarian_finder:scan')` — only someone who could run a scan should
be able to claim to have completed one). An abandoned/failed scan writes no row. No
`status`/`error_message` columns for the same reason — every row is, by construction, a
completed run. "The last scan" (`GET /contrarian-finder/last-scan`, ungated — viewing isn't
the action the permission protects, same as `GET /contrarian-finder/universe`) is just
`ORDER BY completed_at DESC LIMIT 1` across every row, **regardless of tier** — the tiered
retention below is a storage/retention concern only, not a viewer-facing one (confirmed with
the user).

**Tiered retention, added by migration `021`, 2026-08-05** — `saveLastScan()`
(`contrarianFinder.service.ts`) branches on the caller's tier, resolved by the controller via
`contrarian_finder:scan_history` (a dedicated permission, not a hardcoded role-name check —
granted to `admin`/`admin-master` in this DB; any future role could be granted it too):
- **`run_tier = 'admin'`** — plain `INSERT`, appending to a shared history log, then pruned
  back to the 60 most recent admin-tier rows (`ADMIN_HISTORY_LIMIT`) after every insert.
- **`run_tier = 'user'`** — every other `contrarian_finder:scan`-permitted role
  (`user-contra-withKey`/`user-contra-wokey`). Upserts **one row per user**, not per-tier —
  a transactional `DELETE ... WHERE started_by = $1 AND run_tier = 'user'` followed by a
  fresh `INSERT`, rather than a partial-unique-index `ON CONFLICT` (simpler to reason about,
  and avoids relying on CockroachDB's partial-index `ON CONFLICT` inference). Live-verified
  2026-08-05: two runs from the same `user-contra-withKey` account leave exactly one row
  (the second run's), while two admin-tier runs leave two.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `started_by` | `INT8` | FK → `users(id)`, `ON DELETE SET NULL` (not `CASCADE`) — this is shared data meant to outlive any individual account; deleting the admin who ran it shouldn't delete the result everyone's been viewing. Stored but **not yet exposed** via the API — a deliberate "store now, decide how to surface later" call |
| `completed_at` | `TIMESTAMPTZ` | `NOT NULL`, default `now()` |
| `universe_size` | `INT8` | `NOT NULL` |
| `scanned` | `INT8` | `NOT NULL` |
| `params` | `JSONB` | `NOT NULL` — the run's actual parameters (threshold, batch size, quality preset, etc.), same shape as the frontend's `RunParams` |
| `results` | `JSONB` | `NOT NULL` — the full `ScanResult[]` array. No JSONB-specific size cap in CockroachDB (bounded by overall row size, soft limit ~64 MiB); a real 348-symbol payload is ≈125KB (measured live via `pg_column_size`), nowhere close |
| `status` | `VARCHAR(12)` | `NOT NULL`, default `'Complete'` (migration `076`, 2026-12-06) — `'Complete'` \| `'Incomplete'`, app-enforced. A run flips to `Incomplete` once the cumulative failed share (`failed_count` / `scanned`) exceeds 10%. `getLastScan()` and the admin-tier retention prune consider only `Complete` rows |
| `failed_count` | `INT8` | `NOT NULL`, default `0` (migration `076`) — symbols whose FMP calls failed to load (timeout / rate limit / network), accumulated per batch by `appendRunProgress` |
| `run_tier` | `VARCHAR(20)` | `NOT NULL`, default `'admin'` (migration `021`'s backfill value for the 2 pre-existing rows, both genuinely admin-run) — `'admin'` \| `'user'`, app-enforced vocabulary, not a DB check constraint, same convention as other free-text status columns in this schema |

Indexes: `tx_shared_contrarian_run_pkey` (PK), `idx_shared_contrarian_run_started_by_run_tier`
(migration `026`, 2026-08-23 — composite on `(started_by, run_tier)`, covering the user-tier
upsert's `DELETE ... WHERE started_by = $1 AND run_tier = 'user'` and partially covering the
admin-tier prune's `ORDER BY completed_at DESC LIMIT 60` scan). Previously both did a full
table scan — accepted while the table was small; closed once asked about explicitly.

**Run History reads, added 2026-08-31** (no schema change — same table, two additional read
paths, both gated by the new `contrarian_finder:view_history` permission, migration `036`, zero
default grants — unlike `GET /contrarian-finder/last-scan` above, browsing *older* runs is
deliberately opt-in per role): `GET /contrarian-finder/run-history` (`listRunHistory()` —
`SELECT id, completed_at, universe_size, scanned, params ... ORDER BY completed_at DESC`,
**excluding `results`** to keep the list call cheap against a ~150KB-per-row average) and
`GET /contrarian-finder/run-history/:id` (`getRunById()` — the same shape `getLastScan()`
returns, keyed by `id` instead of "most recent"). Both are tier-agnostic, same "viewing ignores
`run_tier`" philosophy as `getLastScan()` — tier is a retention/storage concept only.

### `m_tickers`
Stock/ETF metadata reference table — **the single source of truth for ticker
name/sector** (confirmed 2026-08-02), fed continuously from three independent paths, not just
the one-time seed. As of 2026-11-06, `portfolio.service.ts`'s `getPortfolio()`/`refreshPrices()`
also *read* this table live (`LEFT JOIN`, `NULLIF(t.sector, 'Unknown')` guarding against the
literal `'Unknown'` placeholder string so it never wins over a real `tx_holdings.sector` value)
— a holding's displayed sector improves automatically as this table gets enriched, with no
re-import needed:
1. **`portfolio.service.ts`'s `importHoldings()`** — every real CSV/TXT import inserts a bare
   `(symbol, sector)` row (sector from whatever `parser.service.ts` already resolved) for any
   symbol `m_tickers` doesn't know yet, `ON CONFLICT (symbol) DO NOTHING` — never overwrites a
   symbol already enriched by path 2 below.
2. **`backend/src/db/backfillTickerData.ts`** (`npm run backfill:ticker-data -- <fmp-key>`) —
   re-runnable, fetches name+sector from FMP's `/profile` endpoint
   (`marketData.service.ts`'s `getProfiles()`) for every symbol currently in
   `m_index_constituent` (the Contrarian Finder scan universe) and upserts both fields,
   `COALESCE`d so a `null` FMP response never blanks out an already-good value. Same mechanism
   backs the Admin Console's "Run Scan (+ Mkt Cap)"/"Delta Update"/"Sync Portfolio-Held Tickers"
   actions, all via the shared `refreshTickerDataBatch()` (`contrarianFinder.service.ts`).
3. **`syncHeldSymbolsToUniverse()`** (`contrarianFinder.service.ts`, 2026-11-06) — the Admin
   Console "Sync Portfolio-Held Tickers" action: finds `tx_holdings` symbols missing from the
   scan universe or still unenriched here, validates each one live via FMP (no hardcoded
   exclusion list), and enriches this table for every validated symbol regardless of whether it
   turns out to be a stock, ETF, or crypto — only the *scan universe* (`m_index_constituent`
   below) excludes ETFs/crypto, this table doesn't.

Originally seeded 2026-07-10 from `backend/src/db/seed/ticker_sectors.js` (218 rows, still
read directly by `parser.service.js` for CSV-import sector fallback — a separate, unrelated
list from the scan universe's own `cf_static_universe.js`). Confirmed 2026-08-02 these two
seed files are two independently hand-typed datasets with no enforced relationship: of the
scan universe's 348 symbols, 208 had zero `m_tickers` row at all, and 78 `m_tickers` rows
were for symbols not even in the current universe — paths 1/2 above are what closes that gap
going forward, rather than a one-time fix.

| Column | Type | Notes |
|---|---|---|
| `symbol` | `VARCHAR(15)` | PK |
| `name` | `VARCHAR(200)` | nullable — see the two population paths above |
| `sector` | `VARCHAR(50)` | nullable — see the two population paths above |
| `is_etf` | `BOOLEAN` | default `false` — populated from FMP's `/profile` `isEtf` field by `refreshTickerDataBatch()`/`syncHeldSymbolsToUniverse()` (2026-11-06); always written fresh (not `COALESCE`-guarded like name/sector/market_cap) since FMP always returns a definite value whenever it returns a profile at all |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

### `m_index_master`
One row per tracked index/sector ETF. Seeded 2026-07-10 (14 rows: `DJ30`, `NDX100`,
`SP500`, and the 11 SPDR sector ETFs `XLK`...`XLRE`) via the same seed script. **One deliberate
exception, added by migration `071` (2026-11-06)**: a 15th row, `USER_HELD` — not a real market
index/ETF ticker, but a synthetic bucket holding `tx_holdings` symbols that aren't in any of the
14 curated sources (see `m_index_constituent` below). This is the only row in this table ever
written by the running app itself rather than the one-time seed script.

| Column | Type | Notes |
|---|---|---|
| `index_id` | `VARCHAR(10)` | PK |
| `index_description` | `VARCHAR(200)` | `NOT NULL` — e.g. "Dow Jones Industrial Average" |

### `m_index_constituent`
Index/ETF membership, one row per `(index, symbol)` pair — **a symbol held under multiple
indices (e.g. AAPL in DJ30 + SP500 + XLK) gets multiple rows**, so `count(*)` on this table is
NOT the scan universe's deduped symbol count; use `count(DISTINCT symbol)` (`assembleUniverse()`'s
own `CF_MAX` cap is on the deduped count — a 2026-11-06 bug found live mixed these two up, see
`contrarianFinder.service.ts`'s `syncHeldSymbolsToUniverse()`). Seeded 2026-07-10 from
`backend/src/db/seed/cf_static_universe.js`'s `CF_STATIC` object (538 unique rows) via the
same seed script. **Live source of truth for `contrarianFinder.service.js`'s
`assembleUniverse()`** as of 2026-07-10 — the service queries this table directly instead
of importing `cf_static_universe.js` (that JS file is now only read by the one-time seed
script, not by the live request path). **Also grown live, not just seeded, as of 2026-11-06**:
`syncHeldSymbolsToUniverse()` inserts new rows under the `USER_HELD` index (see
`m_index_master` above) for genuine stocks found held in a user's portfolio — the only writer
to this table outside the one-time seed script.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `index_id` | `VARCHAR(10)` | FK → `m_index_master(index_id)`, `ON DELETE CASCADE` |
| `symbol` | `VARCHAR(15)` | `NOT NULL`, not FK'd |

Indexes: `index_constituent_pkey` (PK), `index_constituent_index_id_symbol_key` (unique on
`index_id, symbol`), `idx_index_constituent_symbol`. (Constraint/index names retain the
pre-rename table name — see the naming-convention note above.)

**Re-seeding:** `npm run seed:tickers` is idempotent (`ON CONFLICT` upserts) — safe to
re-run after `cf_static_universe.js`/`ticker_sectors.js` change, to push updates into the DB.

### `m_portfolio_template_mapping_master`
Added by migration `022`, Portfolio Upload — Flex. One row per user-defined column-mapping
template — `m_`-prefixed despite being user-authored (not seeded) because it's master-data-
shaped (a fixed catalog every user picks from) and grown by live activity rather than a
one-time seed, the same characteristic that already justifies `m_tickers`' `m_` prefix.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `template_name` | `VARCHAR(100)` | `NOT NULL`, unique — backs the searchable Approved-template list |
| `status` | `VARCHAR(20)` | `NOT NULL`, default `'Pending Approval'` — `'Pending Approval'` \| `'Approved'` \| `'Rejected'`, app-enforced, no DB check constraint |
| `created_by` / `reviewed_by` | `INT8` | both FK → `users(id)`, `ON DELETE SET NULL`, both nullable — `created_by` drives the "Admin/Admin-Master/yourself" visibility filter on the Approved list; `reviewed_by` records who approved/rejected it |
| `reviewed_at` | `TIMESTAMPTZ` | nullable |
| `sample_preview` | `JSONB` | nullable — the top-5-mapped-records snapshot captured at "Inspect Data" time, so an admin reviewing a Pending template later doesn't need the original file re-uploaded |
| `footer_marker_row` | `INT8` | nullable; added by migration `028`, 2026-08-25 (Footer & Cash Row Markers). The row index (within the uploaded file, above which real holdings data ends) the user clicked to mark as "everything at/below this row is a trailing footer/summary block" — `flexParser.service.ts` truncates before parsing. `NULL` means no footer marker was set for this template (most files don't need one) |
| `cash_config` | `JSONB` | nullable; added by migration `031`, 2026-08-27, **replacing 3 flat columns added and dropped the same week by migration `030`** (never shipped to a real release — no backfill concern). Discriminated union: `{ rowMarker: string; value: { kind: 'column'; column: string } \| { kind: 'embedded'; pattern: string } } \| null` — `rowMarker` identifies which row holds the cash/money-market position; `value.kind: 'column'` covers a broker exporting cash's dollar value in its own adjacent column, `value.kind: 'embedded'` covers a broker embedding it as text inside a labelled cell (e.g. a "Description" column literally containing `"CASH & CASH EQUIVALENTS $12,345.67"`), parsed via `flexParser.service.ts`'s `extractEmbeddedCashAmt()`/`coerceCashConfig()`. `NULL` means no cash row identified for this template |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_portfolio_template_mapping_master_pkey` (PK),
`m_portfolio_template_mapping_master_name_key` (unique on `template_name`).

### `m_portfolio_template_mapping_dtls`
Added by migration `022`. One row per mapped field within a template.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `template_id` | `INT8` | FK → `m_portfolio_template_mapping_master(id)`, `ON DELETE CASCADE` |
| `target_field` | `VARCHAR(50)` | `NOT NULL` — one of the app's fixed portfolio fields (`symbol`/`quantity`/`currentPrice`/`purchasePrice`/`name`/`sector`/`purchaseDate`), app-enforced vocabulary, not a DB enum |
| `source_header` | `VARCHAR(200)` | `NOT NULL` — the uploaded file's actual header text mapped to that field, normalized the same way `parser.service.ts`'s `mapHeaders()` already normalizes — resilient to column reordering on a later upload against the same template |

Indexes: `m_portfolio_template_mapping_dtls_pkey` (PK),
`m_portfolio_template_mapping_dtls_template_id_target_field_key` (unique on
`template_id, target_field`).

### `m_config_group`
Added by migration `027`, 2026-08-24 (Config Properties framework — CLAUDE.md's "Config
Properties framework" section). A free-standing category label for admin-configurable
settings — not tied to a specific file/service (that's now what `m_config_property.description`
documents instead), since one property's group could plausibly apply to a value used by
multiple services.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `name` | `VARCHAR(100)` | `NOT NULL`, unique |
| `description` | `TEXT`/`STRING` | nullable |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_config_group_pkey` (PK), `m_config_group_name_key` (unique).

### `m_config_property`
Added by migration `027`. The property *definition* — metadata only, never itself versioned
(that's `m_config_property_value` below). `property_key` is globally unique and immutable
after creation, same reasoning as `m_function_master.permission_key`: real code (e.g.
`contrarianFinder.service.ts`'s `getConfigInt()` call) looks it up directly by string. A
property can never exist with zero value rows — `configProperty.service.ts`'s
`createProperty()` inserts the definition and its initial value transactionally.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `group_id` | `INT8` | FK → `m_config_group(id)` |
| `property_key` | `VARCHAR(150)` | `NOT NULL`, unique |
| `name` | `VARCHAR(150)` | `NOT NULL` |
| `description` | `TEXT`/`STRING` | nullable — the one place documenting which file/service reads this property |
| `value_type` | `VARCHAR(20)` | `NOT NULL` — `'integer'` \| `'string'` today (`'date'` deliberately deferred — the `TEXT`-typed `value`/`min_value`/`max_value` columns need zero schema change to add it later), app-enforced vocabulary, not a DB check constraint |
| `min_value` / `max_value` | `TEXT`/`STRING` | nullable — only enforced when `value_type` is numeric; ignored for `'string'` |
| `status` | `VARCHAR(20)` | `NOT NULL`, default `'active'` — `'active'`\|`'inactive'`, never delete, only status-change, mirroring `m_function_master` |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_config_property_pkey` (PK), `m_config_property_property_key_key` (unique).

### `m_config_property_value`
Added by migration `027`. **Append-only value history** — every change inserts a new row and
flips the previous active row's `is_active` to `false`, transactionally
(`configProperty.service.ts`'s `setPropertyValue()`), the same "transactional flip" shape as
`roles.service.ts`'s `setUserRole()` and `contrarianFinder.service.ts`'s `saveLastScan()`
user-tier branch. Real consumers read via `getConfigValue()`/`getConfigInt()` — always a live
`SELECT ... WHERE is_active = true`, no caching layer.

`effective_timestamp` always equals `created_at` today — no real future-dated scheduling logic
is built yet, but the column exists as its own field (separate from `created_at`) specifically
so that can be added later with zero migration. `version` increments per `property_id` from 1.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `property_id` | `INT8` | FK → `m_config_property(id)`, `ON DELETE CASCADE` |
| `value` | `TEXT`/`STRING` | `NOT NULL` — always stored as text regardless of `value_type`, parsed/validated at the app layer |
| `version` | `INT8` | `NOT NULL` — increments per `property_id`, starting at 1 |
| `effective_timestamp` | `TIMESTAMPTZ` | `NOT NULL`, default `now()` — see note above |
| `is_active` | `BOOL` | `NOT NULL`, default `true` — exactly one `true` row per `property_id` at a time, app-enforced (transactional flip), not a DB partial-unique-index |
| `changed_by` | `INT8` | nullable FK → `users(id)`, `ON DELETE SET NULL` — audit trail, same pattern as `tx_shared_contrarian_run.started_by` |
| `created_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_config_property_value_pkey` (PK), `idx_config_property_value_property_id`
(covers both the live-read `WHERE property_id = $1 AND is_active = true` lookup and the
value-history list's `WHERE property_id = $1 ORDER BY version DESC`).

### `m_security_question`
Added by migration `034`, 2026-08-29 (Self-Registration & Password Policy — security-question-
based Forgot Password, since this repo has no email-sending capability). `m_`-prefixed: a
static, admin-seeded catalog nobody user-authors a new row into, same bucket as
`m_function_master`. Seeded with all 15 questions (drafted by the assistant in the style of 4
examples the user provided, then 3 edited by the user before finalizing) — `status` lets a
question be retired later without breaking already-saved `users_security_answers` rows that
reference it.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `question_text` | `VARCHAR(100)` | `NOT NULL`, unique |
| `status` | `VARCHAR(20)` | `NOT NULL`, default `'active'` — `'active'`\|`'inactive'`, app-enforced, no DB check constraint |
| `created_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_security_question_pkey` (PK), `m_security_question_question_text_key` (unique).

The 15 seeded questions: *Your father's middle name*; *Your mother's maiden name*; *Your
paternal grandfather's birth city*; *Your favourite childhood cartoon character*; *Your maternal
grandmother's first name*; *Your first pet's name*; *Your first school's name*; *Your childhood
best friend's first name*; *Your favourite childhood teacher's first name*; *The city where your
mother was born*; *Your first car's make and model*; *Your favourite childhood sport*; *The
street you grew up on*; *Your first employer's name*; *Your favourite subject in middle school*.

### `users_security_answers`
Added by migration `034`. Unprefixed: per-user assignment data, a child of the account itself —
same bucket as `users_roles`/`users_subscriptions` (not `m_`, since it's not itself reference
data, even though it's *about* `m_security_question`). `answer_hash` is always bcrypt ciphertext,
never plaintext — these are personal-identity answers, the same treatment as
`users.password_hash`, not throwaway trivia. `securityQuestion.service.ts`'s
`replaceUserAnswers()` does a full `DELETE` + re-`INSERT` on every update (Manage Security
Questions), never a partial edit — there's no way to "keep" an existing answer silently anyway,
since a hash can't be read back and re-shown.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` |
| `question_id` | `INT8` | FK → `m_security_question(id)` |
| `answer_hash` | `VARCHAR(255)` | `NOT NULL` — always bcrypt ciphertext |
| `created_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `users_security_answers_pkey` (PK), `users_security_answers_user_id_question_id_key`
(unique on `user_id, question_id` — mirrors `users_subscriptions`' own `(user_id, provider)`
shape). Exactly 5 rows per account that has completed registration or Manage Security Questions
(reduced from 7, 2026-08-30 — "Setting up 7 Questions is a little exhausting"; Forgot Password's
own challenge count dropped in step, from 4-of-7 to 3-of-5, both driven by explicit count
parameters passed into `securityQuestion.service.ts`'s functions, not a schema change); 0 rows for
an admin-created account that hasn't set any up yet (Forgot Password 404s for such an account
until it does).

### `user_evt_password_history`
Added by migration `035`. Backs password policy rule 7 ("not a repeat of the last 5 passwords") —
see the **exception note** in the naming-convention section above: unlike every other
`user_evt_` table, this one has **no TTL**, since "last 5" must survive indefinitely per account
rather than expire on a fixed window. `passwordHistory.service.ts`'s `recordPassword()` inserts
the new hash then prunes back to the 5 most-recent rows for that user on every call — same
insert-then-prune shape as `contrarianFinder.service.ts`'s admin-tier scan history pruning.
Written on every successful registration, password change, and password reset.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` |
| `password_hash` | `VARCHAR(255)` | `NOT NULL` — bcrypt ciphertext, same as `users.password_hash` |
| `created_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `user_evt_password_history_pkey` (PK), `idx_password_history_user_id` (composite on
`(user_id, created_at)` — covers both `recordPassword()`'s prune query and
`isPasswordReused()`'s "last 5 for this user" read, both ordered by `created_at DESC`).

### `users_support_tickets` / `users_support_ticket_messages`
Added by migration `037`, 2026-09-05 (Support Tickets — the first in-app channel for a user to
reach an admin at all, since this repo has no email capability, and the only one reachable while
a self-registered account is still `status: 'pending'`). Unprefixed — child data of the account
itself, same bucket as `users_roles`/`users_subscriptions`. `status` (`'new'` | `'open'` |
`'on_hold'` | `'closed'`, app-enforced, no DB check constraint) doubles as the *admin*-side unread
flag: the status on creation, and whatever a ticket flips back to the instant its owner sends a
fresh message regardless of prior status (the reopen mechanic). Deliberately no `description`
column on the ticket itself — the description is just message #1 in the thread, avoiding storing
it twice; deliberately no `is_admin_reply` column on a message either — derived for free as
`sender_user_id !== ticket.user_id`, immune to a sender's role changing later.

**`user_last_read_at`, added by migration `043`, 2026-09-18** — the *owner*-side unread flag,
needed since `status` can't do double duty for it (it can land on any of the 3 admin-owned resting
states regardless of whether the owner has seen the latest reply). Unread-by-owner is **derived,
not stored**, as `user_last_read_at < updated_at`: an owner's own reply stamps both columns
together (read); an admin reply only moves `updated_at` forward (unread); opening the ticket as
its owner stamps `user_last_read_at = now()` (cleared) — see `supportTicket.service.ts`'s
`markOpenedByUser()`, the mirror of the existing `markOpenedByAdmin()` status-based read-receipt.
`DEFAULT now()` (not `NULL`) means any ticket with a genuinely-unread admin reply already sitting
in it *before* this migration ran reads as "read" once deployed — an accepted, one-time rollout
gap, not worth a conditional backfill.

| Column (`users_support_tickets`) | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `user_id` | `INT8` | FK → `users(id)`, `ON DELETE CASCADE` |
| `subject` | `VARCHAR(150)` | `NOT NULL` |
| `status` | `VARCHAR(20)` | `NOT NULL`, default `'new'` — see above |
| `created_at` | `TIMESTAMPTZ` | default `now()` |
| `updated_at` | `TIMESTAMPTZ` | default `now()`, bumped by application code on every new message or status change — no DB trigger |
| `user_last_read_at` | `TIMESTAMPTZ` | `NOT NULL`, default `now()` — added by migration `043`, see above |

| Column (`users_support_ticket_messages`) | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `ticket_id` | `INT8` | FK → `users_support_tickets(id)`, `ON DELETE CASCADE` |
| `sender_user_id` | `INT8` | FK → `users(id)`, `ON DELETE SET NULL` — SET NULL, not CASCADE, so an admin's own account being deleted later doesn't erase their reply from someone else's ticket history |
| `body` | `TEXT` | `NOT NULL` |
| `created_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `idx_support_tickets_user_id`; `idx_support_tickets_status_updated` (composite on
`(status, updated_at DESC)` — serves the admin's per-status filtered list, its newest-activity-
first sort, and the summary page's per-status counts, all at once); `idx_support_ticket_messages
_ticket_id` (composite on `(ticket_id, created_at)`).

### `sys_schema_migrations`
Internal bookkeeping table created/maintained by `migrate.js` (not part of the app schema)
— tracks which files in `migrations/` have been applied, so re-running `npm run migrate`
is a no-op for files already applied.

Renamed from `schema_migrations` on 2026-07-10 via a **manual, one-off `ALTER TABLE`** —
not a numbered migration file. This table is what the migration loop itself depends on for
bookkeeping: replaying the rename through the normal apply-then-record flow would have the
loop try to write its own tracking row to a table it had just renamed out from under itself,
crashing. `migrate.js` was updated in the same commit to reference the new name. A brand-new
environment never needs this manual step — `migrate.js`'s `CREATE TABLE IF NOT EXISTS` just
creates `sys_schema_migrations` directly from the start.

| Column | Type | Notes |
|---|---|---|
| `filename` | `VARCHAR(255)` | PK |
| `applied_at` | `TIMESTAMPTZ` | default `now()` |

### `sys_usage_aggregation_watermark`
Added by migration `038`, 2026-09-05 (Usage Audit Phase 1). Single-row table (`id` fixed to
`1` via a `CHECK` constraint) tracking how far `usageTracking.service.ts`'s daily sweep
(`maybeRunDailyUsageAggregation()`) has progressed. As of the 2026-09-07 batch-only rework, the
sweep rolls up **both** `event_count` and `api_call_details` from `user_evt_usage` into
`user_evt_usage_summary_monthly` for every raw row older than 3 days (originally, at migration
`038`, this job didn't exist yet and only `api_call_details` was ever planned to be batched —
`event_count` was real-time-incremented until the later rework). `sys_` bucket — internal
bookkeeping, same category as `sys_schema_migrations`, not app/business data. Seeded with one
row (`last_aggregated_at = '2000-01-01'`) so the first real run always finds itself "overdue" —
`getUsageAggregationCutoff()` also treats this exact sentinel value as "the sweep has never run"
(returns `null`) rather than computing a nonsense cutoff 3 days before the year 2000.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT2` | PK, `DEFAULT 1`, `CHECK (id = 1)` — enforces exactly one row |
| `last_aggregated_at` | `TIMESTAMPTZ` | `NOT NULL`, default `'2000-01-01'` |

### `m_fmp_daily_cache`
Added by migration `042`, 2026-09-07 (shared daily FMP cache). One row per `(symbol, api_name)`
— a new day's fetch `UPSERT`s over the prior day's row rather than keeping history. Symbol-keyed,
not per-user: this is pure market data, identical no matter who fetched it, so the first user to
look up a symbol on a given day pays the real FMP cost for its cacheable calls and every other
user looking up that same symbol the same day pays nothing for them. Read/written exclusively
through `fmpDailyCache.service.ts`'s `getOrFetch()`. Originally consumed by `longTermAnalysisData
.service.ts`/`contrarianComebackData.service.ts` alone; **extended 2026-09-12** into
`marketData.service.ts`'s `getQuotes()`/`getHistorical()` — the two shared functions behind
Refresh Prices (Legacy and Flex both use the same route), Momentum, Stock Preview, and
`GET /quotes` — so all six features now read/write the same cache rows for a given symbol.
`getHistorical()` always fetches the largest limit any caller needs (matching Contrarian
Comeback's own `historical-price-eod` request) and slices locally per-caller, so a smaller
request never overwrites the fuller dataset a larger one needs. `m_` bucket despite being far
more volatile than other `m_` tables (daily churn, not stable reference data) — grouped there
anyway since it's shared/global rather than portfolio- or user-scoped, matching this table's own
precedent for what `m_` means (master/shared data) over a stricter "rarely changes" reading.

| Column | Type | Notes |
|---|---|---|
| `symbol` | `VARCHAR(20)` | part of PK |
| `api_name` | `VARCHAR(50)` | part of PK — e.g. `profile`, `quote`, `income-statement`, `grades`, `historical-price-eod` |
| `api_call_description` | `VARCHAR(255)` | nullable, human-readable (e.g. the actual FMP URL called, including the limit requested) |
| `cache_date` | `DATE` | `NOT NULL` — a row is treated as a cache hit only if this equals today's US-Eastern date; any older date is a miss and gets overwritten |
| `api_result` | `JSONB` | `NOT NULL` — the raw FMP response for this symbol+endpoint |
| `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_fmp_daily_cache_pkey` (PK, `symbol, api_name`). No TTL — rows are overwritten in
place on the next day's fetch rather than expired/deleted, so the table's size is bounded by
`(distinct symbols ever looked up) × (distinct api_name values)`, not by time.

### `m_stock_ticker_candlestick_cache`
Added by migration `044`, 2026-09-18 (Stock Analysis — Candlestick Charts). Shared,
`(symbol, time_interval)`-keyed cache for intraday OHLCV bars (`5min`/`15min`/`30min`/`1hour`/
`4hour`) plus their precomputed technical indicators, so every viewer of the same symbol+interval
benefits from one real FMP call instead of paying for their own — same shared-cache precedent as
`m_fmp_daily_cache` above, but with a **time-based (10-minute) freshness rule** instead of a
calendar-day one, since intraday bars turn over far faster than daily data. `1day` candlestick
charts deliberately reuse the *existing* `m_fmp_daily_cache`/`marketData.service.ts` path instead
— this table only covers the five new sub-daily intervals. `time_interval`, not `interval`, as the
column name — `interval` collides with CockroachDB's own `INTERVAL` type. `bars`/`indicators` are
both JSONB rather than normalized rows, same precedent as `m_fmp_daily_cache`'s own `api_result`
column — a whole bar series (or indicator series) is always read/written as one unit, never
queried bar-by-bar. Read/written through `fmpIntradayCache.service.ts`'s `getCached()` (read-only,
never calls FMP) and `fetchAndStore()` (the only path that ever makes a real fetch, always called
behind `candlestick.service.ts`'s own per-user rate-limit check).

`1min` was considered and dropped before this table was created — live-verified against a real
FMP account's stored key: `GET /historical-chart/1min` returns a genuine HTTP 402 ("Restricted
Endpoint... not available under your current subscription"), confirmed via a raw fetch (not just
this app's own 402-collapses-to-null wrapper) and confirmed not a market-hours artifact (an
explicit past-date range got the identical 402).

| Column | Type | Notes |
|---|---|---|
| `symbol` | `VARCHAR(20)` | part of PK |
| `time_interval` | `VARCHAR(10)` | part of PK — one of `5min`/`15min`/`30min`/`1hour`/`4hour` |
| `bars` | `JSONB` | `NOT NULL` — the raw OHLCV bar series for this symbol+interval |
| `indicators` | `JSONB` | `NOT NULL` — precomputed technical indicators over the same bar series (see `candlestick.service.ts`'s history-dependent vs. window-relative split) |
| `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `m_stock_ticker_candlestick_cache_pkey` (PK, `symbol, time_interval`);
`idx_stock_ticker_candlestick_cache_updated_at` (on `updated_at DESC` — backs
`listCachedSymbols()`'s newest-activity-first left-panel list). **Priority backlog item, not built
yet**: row deletion/retention here needs a nuanced, interval-aware policy to manage DB size — e.g.
`5min`/`15min` rows likely need pruning far sooner than `1hour`/`4hour` rows, since a stale
5-minute bar from weeks ago has little ongoing use. No TTL or sweep job exists yet; this table
grows unbounded (one row per `(symbol, time_interval)` ever looked up, upserted in place) until
that's designed.

### `m_candlestick_pattern` / `m_candlestick_question_answer_entry` / `user_evt_candlestick_question_answer_log`
Added by migration `047`, 2026-09-20 through 2026-10-03 (Candlestick Pattern Q&A), with schema
refinements in migrations `048`–`051`/`053`–`055`, and the deterministic-first cascade tables
below added by migrations `056`–`070` (2026-10-04 through 10-12). A curated candlestick-*pattern* knowledge base
(Doji/Hammer/Engulfing/etc.), distinct from the indicator-relevance content behind the earlier
Candlestick Quick Reference feature. Two ways to get an answer: browse an already-curated
question (instant, direct DB read) or ask a free-text question, answered by an LLM via
function-calling strictly against this same curated content — falling through to an honest
"unable to answer" rather than guessing. `m_` prefix for the pattern catalog and its Q&A entries,
matching `m_portfolio_template_mapping_master`/`_dtls`'s own "master content, grown by live
activity, not a one-time seed" precedent.

**`m_candlestick_pattern`** — one row per pattern. `complexity_tier` (`VARCHAR(10)`, no DB `CHECK`
— app-validated) is a plain rule-of-thumb: tier = candle count (`Simple` = 1, `Composite` = 2,
`Advanced` = 3, `Complex` = 5) — deliberately a rule a self-directed investor can reason about
("more candles to track = harder to use correctly"), not an arbitrary difficulty label.
`is_day_trading`/`is_medium_term`/`is_long_term` are three explicit booleans (not an array) —
horizon-relevance is a property of the *pattern* ("does a Doji matter for day-trading?"), not
re-decided per Q&A entry, and a genuinely fixed 3-value concept doesn't need an array's own
extensibility. Both `complexity_tier` and the three horizon columns were added as safe, non-
breaking column adds (`DEFAULT 'Simple'` / `DEFAULT false`) with the real per-pattern values
backfilled in a separate migration each time — CockroachDB doesn't reliably make a schema change
visible to dependent DML submitted in the same multi-statement batch, so every DDL-then-backfill
pair in this feature is deliberately split across two migration files.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `pattern_name` | `VARCHAR(100)` | unique — the exact display name, also what the frontend's `PATTERN_LABELS`/diagram lookup key on by hand-maintained convention |
| `formation_description` | `TEXT` | |
| `status` | `VARCHAR(20)` | `'active'` \| `'inactive'`, app-enforced |
| `is_day_trading` / `is_medium_term` / `is_long_term` | `BOOLEAN` | added by migration `048`, default `false` |
| `complexity_tier` | `VARCHAR(10)` | added by migration `050`; `'Simple'` \| `'Composite'` \| `'Advanced'` \| `'Complex'` — `'Composite'` was renamed from `'Complex'` by migration `053` once the new 5-candle tier needed that name instead |
| `signal_type` | `VARCHAR(20)` | added by migration `054`; `'reversal'` \| `'continuation'` \| `'indecision'` |
| `directional_bias` | `VARCHAR(20)` | added by migration `054`; `'bullish'` \| `'bearish'` \| `'neutral'` \| `'context-dependent'` — the latter covers Marubozu/Belt Hold, whose direction depends on which candle they're attached to, not the pattern name itself |
| `requires_gap` | `BOOLEAN` | added by migration `054`, default `false` — derived directly from each detector's own code (e.g. Piercing Line/Dark Cloud Cover check `curr.open < prev.low`/`> prev.high`), not a judgment call; only 8 of 34 patterns are `true` |
| `trend_context` | `VARCHAR(20)` | added by migration `054`, default `'none'`; `'prior-downtrend'` \| `'prior-uptrend'` \| `'either'` \| `'none'` — the trend context that makes the pattern meaningful (for a reversal, the trend about to reverse; for a continuation, the trend already in progress) |
| `synonyms` | `JSONB` | added by migration `054`, nullable — array of alternate names (e.g. `["Inside Bar"]` for Harami); deliberately sparse, excluding genuinely ambiguous terms like "Pin Bar" |
| `mirror_pattern_id` | `INT8` | added by migration `054`; self-referencing FK → `m_candlestick_pattern(id)`, `ON DELETE SET NULL`, nullable. Links true directional-opposite pairs only (Bullish Engulfing ↔ Bearish Engulfing, Hammer ↔ Shooting Star) — deliberately **not** used for same-shape-different-context pairs like Hammer/Hanging Man, which share identical geometry but aren't mirrors of each other |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

Migration `054`'s six columns back `filter_patterns_by_metadata` (built 2026-10-04/05, Phase 1 of
a ReAct-style upgrade to the Ask path below) — deterministic, structured lookups like "which
patterns are bullish continuation signals" or "what's the mirror of Tweezer Bottom," answered
without any LLM call, shared by both the LLM's own tool-calling loop and the question-template
cascade below. Backfilled for all 34 existing patterns by migration `055`, grouped by identical
value-tuples to keep that file auditable (e.g. every bullish, no-gap, prior-downtrend reversal
pattern shares one `UPDATE ... WHERE pattern_name IN (...)` statement) rather than 34
near-duplicate rows. Name/synonym lookups against this table fall back to word-by-word
Levenshtein matching on an exact-match miss (2026-10-10), after a whole-string `pg_trgm`
similarity approach was tested live and found unsafe for this vocabulary — several genuinely
*different* same-shaped pattern names (e.g. "Three Inside Up" vs. "Three Outside Up") scored
higher than real typos.

**`m_candlestick_question_answer_entry`** — one or more Q&A entries per pattern. `category`
(added by migration `048`, app-validated, no `CHECK`) is a fixed, difficulty-ordered sequence —
`Definition` → `Interpretation` → `Reliability` → `How to Use` → `Common Mistakes` — with
`Definition`/`Interpretation` mapping to `tier 101` and the other three to `tier 201`; `tier 301`
is reserved for not-yet-built content that combines multiple patterns into one interpretation.
The entry's own `horizon` column (originally mirroring the frontend's `HorizonId` type) was
dropped entirely by migration `048` once horizon-relevance moved onto the *pattern* row above —
one mechanism, not a hybrid. `status` mirrors `m_portfolio_template_mapping_master`'s own
`'Pending Approval'` → `'Approved'`/`'Rejected'` lifecycle exactly, though every entry seeded or
admin-authored so far is `'Approved'` — no pending-review queue exists yet for this content.
`source_question_answer_log_id` is a forward-looking audit pointer (which log row, if any,
originated this entry) deliberately **not** a DB-enforced FK — a mutual hard FK with the log
table below would be circular, since that table has its own FK back to this one.

| Column | Type | Notes |
|---|---|---|
| `id` | `INT8` | PK, default `unique_rowid()` |
| `pattern_id` | `INT8` | FK → `m_candlestick_pattern(id)`, `ON DELETE CASCADE` |
| `tier` | `INT2` | `101` \| `201` \| `301` |
| `category` | `VARCHAR(30)` | added by migration `048`; `Definition`/`Interpretation`/`Reliability`/`How to Use`/`Common Mistakes` |
| `question_text` / `answer_text` | `TEXT` | |
| `status` | `VARCHAR(20)` | default `'Pending Approval'`; every current row is `'Approved'` |
| `created_by` / `reviewed_by` | `INT8` | FK → `users(id)`, `ON DELETE SET NULL` |
| `reviewed_at` | `TIMESTAMPTZ` | nullable |
| `source_question_answer_log_id` | `INT8` | not DB-enforced — see above |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `idx_candlestick_qa_entry_pattern` (on `pattern_id`); `idx_candlestick_qa_entry_tier_
category_status` (composite, added by migration `048` replacing the original horizon-based
index once `horizon` was dropped from this table — backs both the curated picker's browse/search
and the LLM's own `search_question_answer_entries` tool call).

**`user_evt_candlestick_question_answer_log`** — **slimmed down by migration `059`, 2026-10-05**,
once `m_candlestick_asked_question` (below) took over gap-analysis/content duties. Every column
except `id`/`user_id`/`created_at` was dropped — this table's only remaining job is backing
`candlestickQuestionAnswerRateLimit.service.ts`'s rolling-window rate limit
(`COUNT(*) WHERE user_id = $1 AND created_at > now() - window`), which only ever touched those two
columns. Gained this repo's **first** `ALTER TABLE ... SET (ttl_expire_after = ...)` — every
earlier TTL elsewhere was set at `CREATE TABLE` time — set to `'1 day'`, far longer than any
reasonable rate-limit window while still bounding the table's size. **A real behavior change**:
only the LLM-calling branch of the resolution cascade below writes a row here now — a cache hit
or a template match costs nothing real and must never consume rate-limit budget, unlike before
this phase, when every ask (including `unable_to_answer`) always called the LLM and always wrote
a row.

| Column | Type | Notes |
|---|---|---|
| `id` | `SERIAL` | PK |
| `user_id` | `INTEGER` | FK → `users(id)`, `ON DELETE CASCADE` |
| `created_at` | `TIMESTAMPTZ` | default `now()`; `ttl_expire_after = '1 day'` — see above |

Indexes: `idx_candlestick_qa_log_user_created` (composite on `(user_id, created_at DESC)`).

### `m_candlestick_asked_question` / `m_question_template` — deterministic-first Ask cascade
Added by migrations `056`–`070`, 2026-10-04 through 10-12, closing out this Section's "not yet
consumed by any backend code" note above and, per direct follow-on request, making the LLM the
*last* resort in the Ask path rather than the only option. Three layers now resolve a question,
cheapest first: a cache hit on the table below, then a regex question-template match, and only
then (permission-gated) the LLM loop described above. See `02-Functional-Code-Workflow.md`
§2.7e for the full cascade walk-through.

**`m_candlestick_asked_question`** — one row per distinct question ever resolved via Ask,
doubling as both the answer-reuse cache (a repeat ask is served from here, never regenerated)
and the source for the "Popular Questions" list. Originally unique on `(normalized_question_text,
horizon)`; migration `070` (2026-10-10) dropped `horizon` from that key entirely once horizon
stopped being exclusionary anywhere in this feature (see `m_candlestick_pattern`'s horizon
columns below are unaffected — this is about which *cached answer* gets served, not pattern
relevance) — `horizon` stays as a plain recorded column, just outside the uniqueness constraint.
`question_status` is `'Answered'` (eligible for Popular Questions) or `'Unable_To_Answer'`
(admin gap-analysis only). A migration-`070` data-cleanup step merged one real pre-existing
duplicate pair found live in the dev DB before the new index could be created.

| Column | Type | Notes |
|---|---|---|
| `id` | `SERIAL` | PK |
| `question_text` | `TEXT` | original, as-typed wording, for display/audit |
| `normalized_question_text` | `TEXT` | lowercase/trimmed/trailing-punctuation-stripped (`normalizeQuestionText()`) — deliberately simple, not real semantic clustering; what the uniqueness constraint and all lookups actually key on |
| `horizon` | `VARCHAR(20)` | the horizon recorded at write time — no longer part of the uniqueness key (migration `070`) |
| `answer_text` | `TEXT` | nullable |
| `matched_pattern_names` | `JSONB` | nullable; each entry `{ patternName, relevantForHorizon }` — the relevance badges are computed once, at write time, for whichever horizon the row was written under, and only re-enriched on read if a cache hit's request horizon differs |
| `question_status` | `VARCHAR(20)` | `'Answered'` \| `'Unable_To_Answer'`, app-validated |
| `resolved_via` | `VARCHAR(20)` | added by migration `066`, nullable; `'llm'` \| `'template'` \| `'none'` — which cascade layer produced this answer, surfaced as an "LLM"/"Template" badge on Popular Questions; `'none'` can only pair with `'Unable_To_Answer'` |
| `from_general_knowledge` | `BOOLEAN` | added by migration `067`, `NOT NULL DEFAULT false`; `true` only when the LLM itself answered from its own general knowledge rather than curated content (see `candlestickQuestionAnswerAsk.service.ts`'s loosened scope, 2026-10-09) |
| `question_asked_count` | `INT8` | default `1`, incremented on every repeat; a migration-`070` conflict-upgrade guard (see `recordAskedQuestion()`) also lets a later *successful* attempt overwrite an existing row's `answer_text`/`question_status`/etc. in place, but only when the existing row isn't already `'Answered'` — "first successful answer wins," not "first answer, period" |
| `last_asked_at` | `TIMESTAMPTZ` | default `now()` |
| `created_at` | `TIMESTAMPTZ` | default `now()` |

Indexes: `idx_candlestick_asked_question_normalized` (unique, on `normalized_question_text` alone
as of migration `070`; originally `(normalized_question_text, horizon)`);
`idx_candlestick_asked_question_status_count` (composite, backs the Popular Questions query —
`WHERE question_status = 'Answered' ORDER BY question_asked_count DESC`).

**`m_question_template`** — a small, hand-curated library of recognized question *shapes* (not a
general free-text parser), the cascade's second, LLM-free layer — available to every role
holding `candlestick_question_answer:ask`, regardless of LLM access. `filter_mapping` is a small
declarative DSL (`fixedFilters`/`groupFilters`, mapping a fixed value or a regex capture-group
index onto one of `filterPatternsByMetadata()`'s existing filter fields) rather than executable
code, so new templates can be added via the Admin Console without a deploy. 10 templates exist as
of migration `068`. **A recurring bug class, caught twice (migrations `057` and `060`) by reading
the applied SQL, not by any test**: a lazy `(.+?)` capture group with nothing mandatory after it
has no reason to expand past the bare minimum — every `regex_pattern` here is deliberately
anchored with a trailing `$`.

| Column | Type | Notes |
|---|---|---|
| `id` | `SERIAL` | PK |
| `template_key` | `VARCHAR(50)` | unique |
| `regex_pattern` | `TEXT` | matched case-insensitively against the raw question text; stored without delimiters/flags |
| `response_mode` | `VARCHAR(10)` | `'single'` (expects exactly one matching pattern) \| `'list'` (expects zero-or-more), app-validated |
| `filter_mapping` | `JSONB` | `{ fixedFilters, groupFilters }` — see above |
| `answer_template` | `TEXT` | a string with `{placeholder}` tokens filled from the matched pattern(s)' own fields |
| `example_phrasing` | `TEXT` | added by migration `061`, `NOT NULL` as of `063`; a real example question that matches this template's own `regex_pattern` — purely descriptive/display-only, backs the Ask form's "(i)" info popover |
| `status` | `VARCHAR(20)` | default `'active'`; `'active'` \| `'inactive'`, app-validated |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | default `now()` |

**Two new permissions on the existing RBAC tables** (not new tables — rows in
`m_function_master`/`m_role_permissions`): `candlestick_question_answer:llm_calling` (migration
`058`, a `PERMISSION_REQUIRES` child of `:ask` — granted to every role that already held `:ask`
at rollout so nobody downgraded) gates the LLM layer specifically; `candlestick_question_answer
:delete_history` (migration `069`, also a child of `:ask`, zero default grants) gates deleting a
row from Popular Questions.

## CockroachDB-specific notes

- `SERIAL PRIMARY KEY` in the migration SQL compiles to `INT8 DEFAULT unique_rowid()` —
  IDs are unique but **not sequential** (not `1, 2, 3...` like Postgres/Aiven would give).
  This is expected CockroachDB behavior, not a bug.
- `idx_holdings_portfolio_id`, `idx_uploads_portfolio_id` etc. were created explicitly by
  the migration files; CockroachDB also auto-indexes FK columns, so in practice these are
  effectively redundant with the FK's own backing index. Harmless either way.
- `ALTER TABLE ... RENAME TO` does not rename dependent constraint/index names — see the
  naming-convention note above.
