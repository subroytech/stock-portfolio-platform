// Portfolio CRUD + CSV/TXT import (reusing parser.service.ts as-is) + live-price
// refresh (reusing marketData.service.ts/livePrices.service.ts as-is). Decided
// 2026-07-12 (see Architecture.md Section 2 / the portfolio-CRUD plan).

import { pool } from '../db/pool';
import * as marketData from './marketData.service';
import type { HistoricalBar, Quote, FetchFailure } from './marketData.service';
import { classifyFmpError } from './marketData.service';
import * as userSubscription from './userSubscription.service';
import { applyLivePrices, HoldingLike } from './livePrices.service';
import { ParseResult } from './parser.service';
import { parseFlexCsv, ColumnMapping, CashConfig, assertWithinTemplateSampleLimit } from './flexParser.service';
import * as portfolioTemplateService from './portfolioTemplate.service';
import * as flexQuota from './flexQuota.service';
import { getConfigInt } from './configProperty.service';
import { mergeHoldings, findPossibleDuplicates } from './portfolioConsolidation';
import type { ConsolidatedHolding, ConsolidationInputRow, PossibleDuplicate } from './portfolioConsolidation';

// Matches an already-pair-formatted symbol (BTCUSD, BTC-USD, a USDT pair) -
// shared by isPerfSkipped below and toFmpQuoteSymbol, so a symbol that's
// already in FMP's pair format doesn't get USD appended a second time.
const USD_PAIR_SUFFIX = /USD$|-USD$|USDT$/;

// Ported from the source app's isPerfSkipped() (portfolio-performance.js) -
// BTC/ETH-style holdings don't work with trading-day EOD history math
// (Robinhood exports bare BTC/ETH; FMP expects BTCUSD), so they're excluded
// from performanceHistory.
function isPerfSkipped(symbol: string, sector: string | null): boolean {
  if (sector === 'Crypto') return true;
  return USD_PAIR_SUFFIX.test(symbol);
}

// FMP's stock-quote endpoint (getQuotes below) doesn't resolve bare crypto
// tickers - BTC/ETH need the pair format BTCUSD/ETHUSD. Robinhood exports
// (parser.service.ts) store the bare symbol, and the DB/rest of the app keeps
// using that bare symbol throughout - this mapping only exists for the live
// FMP quote request itself, and gets reversed on the way back (see
// refreshPrices) so applyLivePrices' lookup by the holding's own symbol still
// matches. Found live: BTC/ETH holdings' prices were silently never updating
// on Refresh Prices, frozen at whatever price the original import captured,
// since FMP had no match for the bare symbol and applyLivePrices treats "no
// quote returned" as "leave this one alone."
function toFmpQuoteSymbol(symbol: string, sector: string | null): string {
  if (sector === 'Crypto' && !USD_PAIR_SUFFIX.test(symbol)) return `${symbol}USD`;
  return symbol;
}

export class PortfolioNotFoundError extends Error {}
export class PortfolioNameConflictError extends Error {}
// Admin Manage Portfolio: restore/permanent-delete only apply to a portfolio in the right state
// (restore needs 'Soft-Delete'; permanent delete needs 'Soft-Delete').
export class PortfolioStatusError extends Error {}

// Lifecycle status (migration 072). Only 'Active' is ever visible to the owner. 'In-Active' is
// reserved for future use and nothing sets it yet. 'Soft-Delete' is set by the owner's Delete action.
export type PortfolioStatus = 'Active' | 'In-Active' | 'Soft-Delete';
// Every user-facing read or write of a portfolio goes through this predicate, so a non-Active
// portfolio is invisible and unchangeable by its owner.
const ACTIVE_ONLY = "status = 'Active'";
// Portfolio Upload - Flex: saveFlexTemplate()/changeFlexTemplate() refuse to run against a
// portfolio that isn't a Flex portfolio currently in the 'Flex-Err' (needs-attention) state -
// e.g. calling Save Template twice, or on a Classic/already-resolved portfolio.
export class FlexTemplateStateError extends Error {}
// Flex Portfolio Quota Limits (Phase 4) - createPortfolioFlex() throws this when the caller is
// already at/over their effective max Flex portfolio count (flex_template_status IN ('Flex',
// 'Flex-Err')).
export class PortfolioQuotaExceededError extends Error {}

const UNIQUE_VIOLATION = '23505';

export interface PortfolioSummary {
  id: string;
  name: string;
  broker: string | null;
  createdAt: string;
  updatedAt: string;
  uploadTemplateId: string | null;
  flexTemplateStatus: 'Flex' | 'Flex-Err' | null;
  status: PortfolioStatus;
}

export interface PortfolioDetailHolding {
  id: string;
  symbol: string;
  name: string | null;
  quantity: number;
  purchasePrice: number;
  currentPrice: number;
  sector: string | null;
  purchaseDate: string | null;
  costBasis: number;
  currentValue: number;
  gainLoss: number;
  returnPct: number;
  allocationPct: number | null;
  priceUpdatedAt: string | null;
  // Position-level (quantity * per-share) dollar/percent change for the day,
  // persisted by refreshPrices() alongside price_updated_at (migration 014) -
  // null until the holding's first refresh, same as priceUpdatedAt.
  todayChangeDollar: number | null;
  todayChangePercent: number | null;
}

// One day of trailing price history, as returned from the shared daily cache. Only the fields the
// Performance views read - keeps the payload small across ~85 symbols.
export interface CachedPriceBar {
  date: string;
  close: number;
}

export interface PortfolioDetail extends PortfolioSummary {
  cashAmount: number;
  holdings: PortfolioDetailHolding[];
  totalHoldingsValue: number;
  totalCostBasis: number;
  totalGainLoss: number;
  totalPortfolioValue: number;
  // Per-symbol trailing history from the shared daily cache (newest first), so the Performance
  // views have data on page load. Reads only - a fresh FMP pull still happens only when the user
  // clicks Refresh Prices, which returns its own, newer performanceHistory.
  performanceHistory: Record<string, CachedPriceBar[]>;
  // Admin-set (Config Properties) minimum position value for a stock to get a bar in the sector bar
  // charts. 0 = show everything. Display-only: totals and the Holdings table are unaffected.
  chartMinStockValue: number;
}

// Same 130-bar window refreshPrices() asks for, so both sources feed the same charts.
const CACHED_HISTORY_BARS = 130;

// Reads the trailing history refreshPrices() already left in the shared daily cache (m_fmp_daily_cache),
// for the Performance views' initial load. Never calls FMP. A symbol with no cache row is simply
// omitted, and crypto is excluded the same way refreshPrices() excludes it.
async function loadCachedPerformanceHistory(
  holdings: { symbol: string; sector: string | null }[],
): Promise<Record<string, CachedPriceBar[]>> {
  const symbols = [...new Set(holdings.filter((h) => !isPerfSkipped(h.symbol, h.sector)).map((h) => h.symbol))];
  if (symbols.length === 0) return {};

  const { rows } = await pool.query<{ symbol: string; api_result: unknown }>(
    `SELECT symbol, api_result FROM m_fmp_daily_cache
     WHERE api_name = 'historical-price-eod' AND symbol = ANY($1::text[])`,
    [symbols],
  );

  const result: Record<string, CachedPriceBar[]> = {};
  for (const row of rows) {
    // Same unwrapping as marketData.getHistorical(): a bare array, or an object with .historical.
    const raw = row.api_result as { historical?: unknown[] } | unknown[] | null;
    const bars = (Array.isArray(raw) ? raw : (raw?.historical ?? [])) as { date?: unknown; close?: unknown }[];
    const trimmed: CachedPriceBar[] = bars
      .slice(0, CACHED_HISTORY_BARS)
      .filter((b) => b && typeof b.date === 'string' && b.close != null)
      .map((b) => ({ date: b.date as string, close: Number(b.close) }));
    if (trimmed.length > 0) result[row.symbol] = trimmed;
  }
  return result;
}

const PORTFOLIO_COLUMNS = 'id, name, broker, created_at, updated_at, upload_template_id, flex_template_status, status';

interface PortfolioRow {
  id: string;
  name: string;
  broker: string | null;
  created_at: string;
  updated_at: string;
  upload_template_id: string | null;
  flex_template_status: 'Flex' | 'Flex-Err' | null;
  status: PortfolioStatus;
}

function mapPortfolioRow(r: PortfolioRow): PortfolioSummary {
  return {
    id: r.id, name: r.name, broker: r.broker, createdAt: r.created_at, updatedAt: r.updated_at,
    uploadTemplateId: r.upload_template_id, flexTemplateStatus: r.flex_template_status, status: r.status,
  };
}

export async function listPortfolios(userId: string): Promise<PortfolioSummary[]> {
  const { rows } = await pool.query<PortfolioRow>(
    `SELECT ${PORTFOLIO_COLUMNS} FROM tx_portfolios WHERE user_id = $1 AND ${ACTIVE_ONLY} ORDER BY created_at`,
    [userId],
  );
  return rows.map(mapPortfolioRow);
}

export async function createPortfolio(userId: string, name: string, broker: string | null): Promise<PortfolioSummary> {
  try {
    const { rows } = await pool.query<PortfolioRow>(
      `INSERT INTO tx_portfolios (user_id, name, broker) VALUES ($1, $2, $3) RETURNING ${PORTFOLIO_COLUMNS}`,
      [userId, name, broker],
    );
    return mapPortfolioRow(rows[0]);
  } catch (err) {
    if ((err as { code?: string })?.code === UNIQUE_VIOLATION) {
      throw new PortfolioNameConflictError(`A portfolio named "${name}" already exists.`);
    }
    throw err;
  }
}

interface HoldingRow {
  id: string;
  symbol: string;
  name: string | null;
  quantity: string;
  purchase_price: string;
  current_price: string;
  sector: string | null;
  purchase_date: string | null;
  cost_basis: string;
  current_value: string;
  gain_loss: string;
  return_pct: string;
  allocation_pct: string | null;
  price_updated_at: string | null;
  today_change_dollar: string | null;
  today_change_percent: string | null;
}

function mapHoldingRow(r: HoldingRow): PortfolioDetailHolding {
  return {
    id: r.id,
    symbol: r.symbol,
    name: r.name,
    quantity: parseFloat(r.quantity),
    purchasePrice: parseFloat(r.purchase_price),
    currentPrice: parseFloat(r.current_price),
    sector: r.sector,
    purchaseDate: r.purchase_date,
    costBasis: parseFloat(r.cost_basis),
    currentValue: parseFloat(r.current_value),
    gainLoss: parseFloat(r.gain_loss),
    returnPct: parseFloat(r.return_pct),
    allocationPct: r.allocation_pct == null ? null : parseFloat(r.allocation_pct),
    priceUpdatedAt: r.price_updated_at,
    todayChangeDollar: r.today_change_dollar == null ? null : parseFloat(r.today_change_dollar),
    todayChangePercent: r.today_change_percent == null ? null : parseFloat(r.today_change_percent),
  };
}

export async function getPortfolio(userId: string, portfolioId: string): Promise<PortfolioDetail | null> {
  const { rows: portfolioRows } = await pool.query<PortfolioRow>(
    `SELECT ${PORTFOLIO_COLUMNS} FROM tx_portfolios WHERE id = $1 AND user_id = $2 AND ${ACTIVE_ONLY}`,
    [portfolioId, userId],
  );
  if (!portfolioRows[0]) return null;

  // sector comes live from m_tickers when it has a real (non-'Unknown') value, falling back to
  // the frozen import-time snapshot on tx_holdings otherwise - m_tickers is documented
  // elsewhere in this file as "the single source of truth for ticker name/sector" (see
  // importHoldings() below), but this read path never actually honored that until now.
  // NULLIF(t.sector, 'Unknown') is required, not just COALESCE(t.sector, h.sector) - m_tickers
  // can itself hold the literal placeholder 'Unknown' for a symbol nobody's ever enriched, and
  // a plain COALESCE would wrongly prefer that placeholder over a holding's own real value.
  const { rows: holdingRows } = await pool.query<HoldingRow>(
    `SELECT h.id, h.symbol, h.name, h.quantity, h.purchase_price, h.current_price,
            COALESCE(NULLIF(t.sector, 'Unknown'), h.sector) AS sector,
            h.purchase_date, h.cost_basis, h.current_value, h.gain_loss, h.return_pct,
            h.allocation_pct, h.price_updated_at, h.today_change_dollar, h.today_change_percent
     FROM tx_holdings h
     LEFT JOIN m_tickers t ON t.symbol = h.symbol
     WHERE h.portfolio_id = $1
     ORDER BY h.symbol`,
    [portfolioId],
  );
  const holdings = holdingRows.map(mapHoldingRow);

  const { rows: cashRows } = await pool.query<{ amount: string }>(
    'SELECT amount FROM tx_cash_positions WHERE portfolio_id = $1',
    [portfolioId],
  );
  const cashAmount = cashRows[0] ? parseFloat(cashRows[0].amount) : 0;

  const totalHoldingsValue = holdings.reduce((s, h) => s + h.currentValue, 0);
  const totalCostBasis = holdings.reduce((s, h) => s + h.costBasis, 0);
  const performanceHistory = await loadCachedPerformanceHistory(holdingRows);
  const chartMinStockValue = await getConfigInt('portfolio_chart_min_stock_value_individual', 0);

  return {
    ...mapPortfolioRow(portfolioRows[0]),
    cashAmount,
    holdings,
    totalHoldingsValue,
    totalCostBasis,
    totalGainLoss: totalHoldingsValue - totalCostBasis,
    totalPortfolioValue: totalHoldingsValue + cashAmount,
    performanceHistory,
    chartMinStockValue,
  };
}

export interface TransactionHistoryEntry {
  id: string;
  symbol: string;
  name: string | null;
  actionType: 'BUY' | 'SELL';
  quantityDelta: number;
  price: number;
  actionDateTime: string;
}

interface TransactionHistoryRow {
  id: string;
  symbol: string;
  ticker_name: string | null;
  action_type: 'BUY' | 'SELL';
  quantity_delta: string;
  price: string;
  action_date_time: string;
}

// Backs the Holdings table's "Transaction History" tab - every tx_portfolio_action_hist row for
// this portfolio, populated by importHoldings()'s buy/sell diffing on each import (Legacy or
// Flex - both funnel through the same importHoldings() write path). Sorting happens client-side
// (same precedent as the Holdings table's own single-column sort), so this returns rows in a
// stable, deterministic order (newest action first) rather than one tied to any particular UI
// sort - small per-portfolio row counts (low hundreds at most) make client-side sort/re-sort
// cheap and instant, with no need to round-trip to the server on every sort change.
//
// name comes from m_tickers, not tx_holdings - a symbol fully sold off (down to zero quantity)
// is gone from tx_holdings entirely by the time of a later import, so joining against the
// portfolio's own current holdings would lose the name for exactly that row; m_tickers is this
// app's own standing "single source of truth for ticker name/sector" regardless of whether the
// symbol is still held.
export async function listTransactionHistory(userId: string, portfolioId: string): Promise<TransactionHistoryEntry[] | null> {
  const { rows: ownerRows } = await pool.query(`SELECT id FROM tx_portfolios WHERE id = $1 AND user_id = $2 AND ${ACTIVE_ONLY}`, [portfolioId, userId]);
  if (!ownerRows[0]) return null;

  const { rows } = await pool.query<TransactionHistoryRow>(
    `SELECT h.id, h.symbol, t.name AS ticker_name, h.action_type, h.quantity_delta, h.price, h.action_date_time
     FROM tx_portfolio_action_hist h
     LEFT JOIN m_tickers t ON t.symbol = h.symbol
     WHERE h.portfolio_id = $1
     ORDER BY h.action_date_time DESC`,
    [portfolioId],
  );
  return rows.map((r) => ({
    id: r.id,
    symbol: r.symbol,
    name: r.ticker_name,
    actionType: r.action_type,
    quantityDelta: parseFloat(r.quantity_delta),
    price: parseFloat(r.price),
    actionDateTime: r.action_date_time,
  }));
}

export async function updatePortfolio(
  userId: string,
  portfolioId: string,
  updates: { name?: string; broker?: string | null },
): Promise<PortfolioSummary | null> {
  const setClauses: string[] = [];
  const params: unknown[] = [];

  if (updates.name !== undefined) {
    params.push(updates.name);
    setClauses.push(`name = $${params.length}`);
  }
  if (updates.broker !== undefined) {
    params.push(updates.broker);
    setClauses.push(`broker = $${params.length}`);
  }
  setClauses.push('updated_at = now()');

  params.push(portfolioId);
  const idParam = params.length;
  params.push(userId);
  const userIdParam = params.length;

  try {
    const { rows } = await pool.query<PortfolioRow>(
      `UPDATE tx_portfolios SET ${setClauses.join(', ')} WHERE id = $${idParam} AND user_id = $${userIdParam} AND ${ACTIVE_ONLY}
       RETURNING ${PORTFOLIO_COLUMNS}`,
      params,
    );
    return rows[0] ? mapPortfolioRow(rows[0]) : null;
  } catch (err) {
    if ((err as { code?: string })?.code === UNIQUE_VIOLATION) {
      throw new PortfolioNameConflictError(`A portfolio named "${updates.name}" already exists.`);
    }
    throw err;
  }
}

// Hard delete, deliberately narrowed (2026-11-14): only ever removes a Flex creation that was never
// resolved (flex_template_status = 'Flex-Err') - the lifecycle abort the Flex resolution banner
// offers. A user can never hard-delete a resolved portfolio; that goes through softDeletePortfolio().
export async function deletePortfolio(userId: string, portfolioId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `DELETE FROM tx_portfolios WHERE id = $1 AND user_id = $2 AND flex_template_status = 'Flex-Err' AND ${ACTIVE_ONLY} RETURNING id`,
    [portfolioId, userId],
  );
  return rows.length > 0;
}

// The owner's Delete action: hides the portfolio from their Portfolio tab (status -> 'Soft-Delete').
// Nothing is removed. Only an admin can restore it, from Admin - Portfolio Admin - Manage Portfolio.
export async function softDeletePortfolio(userId: string, portfolioId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE tx_portfolios SET status = 'Soft-Delete', updated_at = now()
     WHERE id = $1 AND user_id = $2 AND ${ACTIVE_ONLY} RETURNING id`,
    [portfolioId, userId],
  );
  return rows.length > 0;
}

// --- Admin: Portfolio Admin - Manage Portfolio (portfolio_admin:manage) ---

export type PortfolioType = 'Legacy' | 'Flex';

export interface ManagedPortfolio {
  id: string;
  name: string;
  ownerUserId: string;
  ownerEmail: string;
  portfolioType: PortfolioType;
  // The Flex template this portfolio is bound to (its name). null for Legacy portfolios, and for a
  // Flex portfolio whose template was never saved (Flex-Err) - nothing is bound yet.
  templateName: string | null;
  status: PortfolioStatus;
  createdAt: string;
  updatedAt: string;
  holdingsCount: number;
  marketValue: number;
}

// Per-portfolio holdings count and total market value (2026-11-15). Correlated subqueries, so every
// row gets its own numbers without a GROUP BY that would fight the rest of each query.
const HOLDINGS_METRICS_SQL = `(SELECT count(*) FROM tx_holdings h WHERE h.portfolio_id = p.id) AS holdings_count,
            (SELECT COALESCE(sum(h.current_value), 0) FROM tx_holdings h WHERE h.portfolio_id = p.id) AS market_value`;

export interface ManagedPortfolioFilters {
  userId?: string;
  portfolioType?: PortfolioType;
  status?: PortfolioStatus;
}

// Every portfolio across every status - the only place a non-Active portfolio is visible. Single-
// select filters, all optional. Default sort: user email, then type (Legacy before Flex), then
// status, then portfolio name, all ascending.
export async function listManagedPortfolios(filters: ManagedPortfolioFilters): Promise<ManagedPortfolio[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.userId) {
    params.push(filters.userId);
    where.push(`p.user_id = $${params.length}`);
  }
  if (filters.portfolioType === 'Legacy') where.push('p.flex_template_status IS NULL');
  if (filters.portfolioType === 'Flex') where.push('p.flex_template_status IS NOT NULL');
  if (filters.status) {
    params.push(filters.status);
    where.push(`p.status = $${params.length}`);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

  const { rows } = await pool.query<{
    id: string; name: string; user_id: string; owner_email: string;
    flex_template_status: string | null; status: PortfolioStatus; created_at: string; updated_at: string;
    template_name: string | null; holdings_count: string; market_value: string;
  }>(
    `SELECT p.id, p.name, p.user_id, u.email AS owner_email, p.flex_template_status, p.status, p.created_at, p.updated_at,
            t.template_name, ${HOLDINGS_METRICS_SQL}
     FROM tx_portfolios p
     JOIN users u ON u.id = p.user_id
     LEFT JOIN m_portfolio_template_mapping_master t ON t.id = p.upload_template_id
     ${whereSql}
     ORDER BY u.email,
              CASE WHEN p.flex_template_status IS NULL THEN 0 ELSE 1 END,
              p.status,
              p.name`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    ownerUserId: r.user_id,
    ownerEmail: r.owner_email,
    portfolioType: r.flex_template_status == null ? 'Legacy' : 'Flex',
    templateName: r.template_name,
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    holdingsCount: Number(r.holdings_count),
    marketValue: parseFloat(r.market_value),
  }));
}

// Restore: only a 'Soft-Delete' portfolio can be restored, and it returns to 'Active'. If the owner
// has since created another active portfolio with the same name, the restore is refused rather than
// breaking the per-user name rule (migration 073).
export async function restorePortfolio(portfolioId: string): Promise<PortfolioSummary | null> {
  const { rows: current } = await pool.query<{ status: PortfolioStatus; name: string }>(
    'SELECT status, name FROM tx_portfolios WHERE id = $1',
    [portfolioId],
  );
  if (!current[0]) return null;
  if (current[0].status !== 'Soft-Delete') {
    throw new PortfolioStatusError('Only a Soft-Delete portfolio can be restored.');
  }
  try {
    const { rows } = await pool.query<PortfolioRow>(
      `UPDATE tx_portfolios SET status = 'Active', updated_at = now()
       WHERE id = $1 AND status = 'Soft-Delete' RETURNING ${PORTFOLIO_COLUMNS}`,
      [portfolioId],
    );
    return rows[0] ? mapPortfolioRow(rows[0]) : null;
  } catch (err) {
    if ((err as { code?: string })?.code === UNIQUE_VIOLATION) {
      throw new PortfolioNameConflictError(
        `Can't restore: this user already has an active portfolio named "${current[0].name}".`,
      );
    }
    throw err;
  }
}

// Permanent delete - the irreversible step behind the Manage Portfolio DELETE icon. Only a
// 'Soft-Delete' portfolio can be removed this way. Child rows (holdings, cash, uploads, action
// history) go with it via the existing ON DELETE CASCADE foreign keys.
export async function permanentlyDeleteSoftDeletedPortfolio(portfolioId: string): Promise<boolean> {
  const { rows: current } = await pool.query<{ status: PortfolioStatus }>(
    'SELECT status FROM tx_portfolios WHERE id = $1',
    [portfolioId],
  );
  if (!current[0]) return false;
  if (current[0].status !== 'Soft-Delete') {
    throw new PortfolioStatusError('Only a Soft-Delete portfolio can be permanently deleted.');
  }
  const { rows } = await pool.query(
    `DELETE FROM tx_portfolios WHERE id = $1 AND status = 'Soft-Delete' RETURNING id`,
    [portfolioId],
  );
  return rows.length > 0;
}

export interface BoundPortfolio {
  id: string;
  name: string;
  ownerEmail: string;
  createdAt: string;
  updatedAt: string;
  status: PortfolioStatus;
  holdingsCount: number;
  marketValue: number;
}

// Admin Console's Portfolio Templates screen only - what's shown in the "bound portfolios"
// pop-up when a Delete is blocked because the template is still in use (see
// portfolioTemplate.service.ts's deleteTemplate). Lives here, not portfolioTemplate.service.ts,
// since that file is already imported BY this one (createPortfolioFlex/saveFlexTemplate) - the
// reverse import would be circular.
export async function listBoundPortfolios(templateId: string): Promise<BoundPortfolio[]> {
  const { rows } = await pool.query<{
    id: string; name: string; owner_email: string; created_at: string; updated_at: string; status: PortfolioStatus;
    holdings_count: string; market_value: string;
  }>(
    `SELECT p.id, p.name, u.email AS owner_email, p.created_at, p.updated_at, p.status, ${HOLDINGS_METRICS_SQL}
     FROM tx_portfolios p JOIN users u ON u.id = p.user_id
     WHERE p.upload_template_id = $1
     ORDER BY p.created_at`,
    [templateId],
  );
  return rows.map((r) => ({
    id: r.id, name: r.name, ownerEmail: r.owner_email, createdAt: r.created_at, updatedAt: r.updated_at,
    status: r.status, holdingsCount: Number(r.holdings_count), marketValue: parseFloat(r.market_value),
  }));
}

// Deliberately requires BOTH ids to match (not a bare delete-by-portfolio-id) - this is the
// scoping guard that keeps an admin's ability to delete another user's portfolio from becoming
// a general-purpose capability: it can only ever delete a portfolio that is still actually
// bound to the specific template being cleaned up. Same single-statement shape as
// deletePortfolio() above - already relies on the same child-table cascade FKs that function
// has always trusted.
// Permanent delete from the bound-portfolios pop-up. Only a Soft-Delete portfolio can be removed this
// way (2026-11-14): an Active one must first be soft-deleted with softDeleteBoundPortfolio, so the
// lifecycle is never skipped. Returns false when nothing is bound to this template under that id.
export async function deleteBoundPortfolio(templateId: string, portfolioId: string): Promise<boolean> {
  const { rows: current } = await pool.query<{ status: PortfolioStatus }>(
    'SELECT status FROM tx_portfolios WHERE id = $1 AND upload_template_id = $2',
    [portfolioId, templateId],
  );
  if (!current[0]) return false;
  if (current[0].status !== 'Soft-Delete') {
    throw new PortfolioStatusError('Soft-delete this portfolio first, then permanently delete it.');
  }
  const { rows } = await pool.query(
    `DELETE FROM tx_portfolios WHERE id = $1 AND upload_template_id = $2 AND status = 'Soft-Delete' RETURNING id`,
    [portfolioId, templateId],
  );
  return rows.length > 0;
}

// Soft-delete an Active portfolio that is still bound to this template - the admin-side route to
// unblock a template without skipping the lifecycle. Returns false when no Active portfolio matches.
export async function softDeleteBoundPortfolio(templateId: string, portfolioId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `UPDATE tx_portfolios SET status = 'Soft-Delete', updated_at = now()
     WHERE id = $1 AND upload_template_id = $2 AND status = 'Active' RETURNING id`,
    [portfolioId, templateId],
  );
  return rows.length > 0;
}

export interface UnattachedFlexPortfolio {
  id: string;
  name: string;
  ownerEmail: string;
  createdAt: string;
  holdingsCount: number;
  cashAmount: number;
}

// Admin Console's Portfolio Templates screen only - Flex portfolios stuck in 'Flex-Err' (the
// owning user created them via Flex but never completed Save Template or Delete Portfolio, the
// only two ways out of that state). Visible to only that one user otherwise - if they abandon
// it, nothing else in the app ever surfaces it again. holdingsCount/cashAmount give an admin
// enough to judge without needing a full detail view.
export async function listUnattachedFlexPortfolios(): Promise<UnattachedFlexPortfolio[]> {
  const { rows } = await pool.query<{
    id: string; name: string; owner_email: string; created_at: string; holdings_count: string; cash_amount: string;
  }>(`
    SELECT p.id, p.name, u.email AS owner_email, p.created_at,
           COUNT(h.id) AS holdings_count, COALESCE(c.amount, 0) AS cash_amount
    FROM tx_portfolios p
    JOIN users u ON u.id = p.user_id
    LEFT JOIN tx_holdings h ON h.portfolio_id = p.id
    LEFT JOIN tx_cash_positions c ON c.portfolio_id = p.id
    WHERE p.flex_template_status = 'Flex-Err' AND p.status = 'Active'
    GROUP BY p.id, u.email, p.created_at, c.amount
    ORDER BY p.created_at
  `);
  // COUNT/NUMERIC come back from CockroachDB as strings, not numbers - same node-pg gotcha
  // handled elsewhere in this codebase (roles.service.ts, marketData.service.ts).
  return rows.map((r) => ({
    id: r.id, name: r.name, ownerEmail: r.owner_email, createdAt: r.created_at,
    holdingsCount: Number(r.holdings_count), cashAmount: parseFloat(r.cash_amount),
  }));
}

// Deliberately scoped to the 'Flex-Err' state itself (not a bare delete-by-id) - the same
// "can't become a general delete-any-portfolio capability" guard as deleteBoundPortfolio, just
// keyed on status instead of a template binding. upload_template_id IS NULL is implied by the
// documented invariant whenever flex_template_status = 'Flex-Err', so the status check alone is
// sufficient - same invariant-trust precedent already used by deleteTemplate() etc.
export async function deleteUnattachedFlexPortfolio(portfolioId: string): Promise<boolean> {
  const { rows } = await pool.query(
    "DELETE FROM tx_portfolios WHERE id = $1 AND flex_template_status = 'Flex-Err' RETURNING id",
    [portfolioId],
  );
  return rows.length > 0;
}

export interface ImportResult {
  holdingsCount: number;
  cashAmount: number;
  actionsLogged: number;
  uploadId: string;
}

type ActionType = 'BUY' | 'SELL';

// Replaces every holding for this portfolio with the freshly parsed set,
// inside a transaction, and logs a BUY/SELL row for every symbol whose
// quantity changed (delta > 0 -> BUY, delta < 0 -> SELL, delta === 0 -> no
// row) - not just brand-new or fully-closed positions. This is the backend
// endpoint's unconditional contract; a future UI is expected to confirm with
// the user before ever calling it (see the plan this was built from).
export async function importHoldings(
  userId: string,
  portfolioId: string,
  parsed: ParseResult,
  filename: string,
  sourceFormat: string,
): Promise<ImportResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: ownerRows } = await client.query(`SELECT id FROM tx_portfolios WHERE id = $1 AND user_id = $2 AND ${ACTIVE_ONLY}`, [portfolioId, userId]);
    if (!ownerRows[0]) throw new PortfolioNotFoundError('Portfolio not found.');

    const { rows: existingRows } = await client.query<{ symbol: string; quantity: string; current_price: string }>(
      'SELECT symbol, quantity, current_price FROM tx_holdings WHERE portfolio_id = $1',
      [portfolioId],
    );
    const oldHoldings = new Map<string, { quantity: number; price: number }>();
    for (const r of existingRows) oldHoldings.set(r.symbol, { quantity: parseFloat(r.quantity), price: parseFloat(r.current_price) });

    const newHoldings = new Map<string, { quantity: number; price: number }>();
    for (const h of parsed.data) newHoldings.set(h.symbol, { quantity: h.quantity, price: h.currentPrice });

    const allSymbols = new Set([...oldHoldings.keys(), ...newHoldings.keys()]);
    const actionRows: { symbol: string; actionType: ActionType; quantityDelta: number; price: number }[] = [];
    for (const symbol of allSymbols) {
      const old = oldHoldings.get(symbol);
      const fresh = newHoldings.get(symbol);
      const delta = (fresh?.quantity ?? 0) - (old?.quantity ?? 0);
      if (delta === 0) continue;
      // Prefer the freshly-imported price; fall back to the last-known price
      // for symbols that dropped out of the new import entirely (fully sold).
      const price = fresh?.price ?? old?.price ?? 0;
      actionRows.push({ symbol, actionType: delta > 0 ? 'BUY' : 'SELL', quantityDelta: Math.abs(delta), price });
    }

    await client.query('DELETE FROM tx_holdings WHERE portfolio_id = $1', [portfolioId]);

    if (parsed.data.length > 0) {
      const values: string[] = [];
      const params: unknown[] = [];
      parsed.data.forEach((h, idx) => {
        const b = idx * 12;
        values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}, $${b + 8}, $${b + 9}, $${b + 10}, $${b + 11}, $${b + 12})`);
        params.push(
          portfolioId, h.symbol, h.name, h.quantity, h.purchasePrice, h.currentPrice,
          h.sector, h.purchaseDate || null, h.costBasis, h.currentValue, h.gainLoss, h.returnPct,
        );
      });
      await client.query(
        `INSERT INTO tx_holdings
           (portfolio_id, symbol, name, quantity, purchase_price, current_price, sector, purchase_date, cost_basis, current_value, gain_loss, return_pct)
         VALUES ${values.join(', ')}`,
        params,
      );

      // m_tickers is the single source of truth for ticker name/sector
      // (2026-08-02) - fed from both this import path and the Contrarian
      // Finder universe's own seed/backfill script. A real import is real
      // evidence a symbol exists; insert a bare row (sector from whatever
      // parser.service.ts already resolved) for anything m_tickers doesn't
      // know yet. ON CONFLICT DO NOTHING - never overwrites a symbol already
      // enriched (e.g. by backfillTickerData.ts's FMP-sourced name/sector).
      const uniqueSymbols = [...new Map(parsed.data.map((h) => [h.symbol, h.sector])).entries()];
      const tickerValues = uniqueSymbols.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(', ');
      const tickerParams = uniqueSymbols.flatMap(([symbol, sector]) => [symbol, sector || null]);
      await client.query(
        `INSERT INTO m_tickers (symbol, sector) VALUES ${tickerValues} ON CONFLICT (symbol) DO NOTHING`,
        tickerParams,
      );
    }

    await client.query(
      `INSERT INTO tx_cash_positions (portfolio_id, amount) VALUES ($1, $2)
       ON CONFLICT (portfolio_id) DO UPDATE SET amount = excluded.amount, updated_at = now()`,
      [portfolioId, parsed.cashAmount],
    );

    const { rows: uploadRows } = await client.query<{ id: string }>(
      `INSERT INTO tx_uploads (portfolio_id, filename, source_format, rows_parsed, rows_skipped, errors)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [portfolioId, filename, sourceFormat, parsed.data.length, parsed.errors.length, JSON.stringify(parsed.errors)],
    );

    if (actionRows.length > 0) {
      const values: string[] = [];
      const params: unknown[] = [];
      actionRows.forEach((a, idx) => {
        const b = idx * 5;
        values.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5})`);
        params.push(portfolioId, a.symbol, a.actionType, a.quantityDelta, a.price);
      });
      await client.query(
        `INSERT INTO tx_portfolio_action_hist (portfolio_id, symbol, action_type, quantity_delta, price) VALUES ${values.join(', ')}`,
        params,
      );
    }

    await client.query('COMMIT');
    return {
      holdingsCount: parsed.data.length,
      cashAmount: parsed.cashAmount,
      actionsLogged: actionRows.length,
      uploadId: uploadRows[0].id,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { /* best-effort */ });
    throw err;
  } finally {
    client.release();
  }
}

// Portfolio Upload - Flex (CLAUDE.md's "Portfolio Upload - Flex" section has the full
// narrative). Either `uploadTemplateId` (an existing Approved/own-Pending template - already
// proven correct at approval time, so this resolves immediately) or `columnMapping` (a brand
// new, unproven mapping - leaves the portfolio in 'Flex-Err' pending the forced Save Template
// or Delete Portfolio resolution) must be given, never both/neither.
export interface CreatePortfolioFlexInput {
  name: string;
  broker: string | null;
  uploadTemplateId?: string;
  columnMapping?: ColumnMapping;
  headerRowIndex?: number;
  dataStartColumnIndex?: number;
  footerMarkerColumnIndex?: number;
  footerMarkerText?: string;
  cashConfig?: CashConfig;
  filename: string;
  content: string;
}

// Flex Portfolio Quota Limits - shared by createPortfolioFlex()'s enforcement below and the
// new read-only GET /flex-quota/status endpoint, so both always agree on the same count.
export async function countFlexPortfolios(userId: string): Promise<number> {
  const { rows } = await pool.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM tx_portfolios WHERE user_id = $1 AND ${ACTIVE_ONLY} AND flex_template_status IN ('Flex', 'Flex-Err')`,
    [userId],
  );
  return rows[0].count;
}

export async function createPortfolioFlex(
  userId: string,
  input: CreatePortfolioFlexInput,
): Promise<{ portfolio: PortfolioSummary; importResult: ImportResult }> {
  let mapping: ColumnMapping;
  let headerRowIndex = 1;
  let dataStartColumnIndex = 1;
  let footerMarkerColumnIndex: number | undefined;
  let footerMarkerText: string | undefined;
  let cashConfig: CashConfig | undefined;
  let uploadTemplateId: string | null = null;
  let flexTemplateStatus: 'Flex' | 'Flex-Err';

  if (input.uploadTemplateId) {
    const config = await portfolioTemplateService.getTemplateParseConfig(input.uploadTemplateId);
    mapping = config.columnMapping;
    headerRowIndex = config.headerRowIndex;
    dataStartColumnIndex = config.dataStartColumnIndex;
    footerMarkerColumnIndex = config.footerMarkerColumnIndex ?? undefined;
    footerMarkerText = config.footerMarkerText ?? undefined;
    cashConfig = config.cashConfig ?? undefined;
    uploadTemplateId = input.uploadTemplateId;
    flexTemplateStatus = 'Flex';
  } else if (input.columnMapping) {
    assertWithinTemplateSampleLimit(input.content);
    mapping = input.columnMapping;
    headerRowIndex = input.headerRowIndex ?? 1;
    dataStartColumnIndex = input.dataStartColumnIndex ?? 1;
    footerMarkerColumnIndex = input.footerMarkerColumnIndex;
    footerMarkerText = input.footerMarkerText;
    cashConfig = input.cashConfig;
    flexTemplateStatus = 'Flex-Err';
  } else {
    throw new Error('Either uploadTemplateId or columnMapping is required.');
  }

  // Parse (and therefore validate the mapping against real data) BEFORE ever creating a
  // portfolio row - a bad mapping or empty/malformed file must never leave a ghost portfolio
  // behind.
  const parsed = parseFlexCsv(input.content, mapping, {
    headerRowIndex, dataStartColumnIndex, footerMarkerColumnIndex, footerMarkerText, cashConfig,
  });

  // Flex Portfolio Quota Limits (Phase 4) - checked only once the request is otherwise valid
  // (past input-shape/sample-size/parse validation above), immediately before the actual
  // write, so an already-invalid request still fails on its own terms with zero DB round-trips
  // rather than spending one on a quota check first. Counts both 'Flex' and 'Flex-Err'
  // portfolios (confirmed requirement: an unresolved Flex-Err portfolio still counts against
  // the cap).
  const [portfolioLimit, portfolioCount] = await Promise.all([
    flexQuota.getEffectivePortfolioLimit(userId),
    countFlexPortfolios(userId),
  ]);
  if (portfolioCount >= portfolioLimit) {
    throw new PortfolioQuotaExceededError(
      `You already have ${portfolioCount} Flex portfolio(s) (limit ${portfolioLimit}). Ask an admin to raise your limit or delete an existing one.`,
    );
  }

  let portfolio: PortfolioSummary;
  try {
    const { rows } = await pool.query<PortfolioRow>(
      `INSERT INTO tx_portfolios (user_id, name, broker, upload_template_id, flex_template_status)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${PORTFOLIO_COLUMNS}`,
      [userId, input.name, input.broker, uploadTemplateId, flexTemplateStatus],
    );
    portfolio = mapPortfolioRow(rows[0]);
  } catch (err) {
    if ((err as { code?: string })?.code === UNIQUE_VIOLATION) {
      throw new PortfolioNameConflictError(`A portfolio named "${input.name}" already exists.`);
    }
    throw err;
  }

  // Reuses the existing, already-tested importHoldings() write path unchanged - same
  // transaction/diffing/tx_uploads audit row as Legacy, just fed Flex-parsed data.
  const importResult = await importHoldings(userId, portfolio.id, parsed, input.filename, 'flex');

  return { portfolio, importResult };
}

export interface SaveFlexTemplateInput {
  templateName: string;
  columnMapping: ColumnMapping;
  samplePreview: unknown;
  headerRowIndex: number;
  dataStartColumnIndex: number;
  howToUseDescription?: string;
  footerMarkerColumnIndex?: number | null;
  footerMarkerText?: string | null;
  cashConfig?: CashConfig | null;
}

// The forced-resolution action - only callable while the portfolio is genuinely in the
// 'Flex-Err' (unresolved) state, i.e. only once, right after a brand-new mapping's Dashboard
// has actually rendered. One transaction: create the template (via portfolioTemplate
// .service.ts's createTemplate(), passed this same client so it doesn't open its own),
// then bind it - so a template is never created without also being bound, or vice versa.
export async function saveFlexTemplate(
  userId: string,
  portfolioId: string,
  input: SaveFlexTemplateInput,
): Promise<{ portfolio: PortfolioSummary; template: portfolioTemplateService.TemplateSummary }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows } = await client.query<{ id: string; flex_template_status: string | null }>(
      `SELECT id, flex_template_status FROM tx_portfolios WHERE id = $1 AND user_id = $2 AND ${ACTIVE_ONLY}`,
      [portfolioId, userId],
    );
    if (!rows[0]) throw new PortfolioNotFoundError('Portfolio not found.');
    if (rows[0].flex_template_status !== 'Flex-Err') {
      throw new FlexTemplateStateError('This portfolio has no unresolved Flex mapping to save as a template.');
    }

    const template = await portfolioTemplateService.createTemplate(
      {
        templateName: input.templateName, columnMapping: input.columnMapping, samplePreview: input.samplePreview,
        headerRowIndex: input.headerRowIndex, dataStartColumnIndex: input.dataStartColumnIndex,
        howToUseDescription: input.howToUseDescription, createdBy: userId,
        footerMarkerColumnIndex: input.footerMarkerColumnIndex, footerMarkerText: input.footerMarkerText,
        cashConfig: input.cashConfig,
      },
      client,
    );

    const { rows: updatedRows } = await client.query<PortfolioRow>(
      `UPDATE tx_portfolios SET upload_template_id = $1, flex_template_status = 'Flex', updated_at = now()
       WHERE id = $2 RETURNING ${PORTFOLIO_COLUMNS}`,
      [template.id, portfolioId],
    );

    await client.query('COMMIT');
    return { portfolio: mapPortfolioRow(updatedRows[0]), template };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => { /* best-effort */ });
    throw err;
  } finally {
    client.release();
  }
}

export interface ChangeFlexTemplateInput {
  uploadTemplateId?: string;
  columnMapping?: ColumnMapping;
  headerRowIndex?: number;
  dataStartColumnIndex?: number;
  footerMarkerColumnIndex?: number;
  footerMarkerText?: string;
  cashConfig?: CashConfig;
  filename: string;
  content: string;
}

// Changing an already-resolved portfolio's bound template - only callable while
// flex_template_status is already 'Flex' (a portfolio still in 'Flex-Err' uses
// saveFlexTemplate for its first resolution instead; a Classic/Legacy portfolio was never
// Flex to begin with). Always re-runs the real import against the new mapping first ("Inspect
// Data before swap" - never a silent template change), reusing importHoldings() exactly like
// createPortfolioFlex does.
export async function changeFlexTemplate(
  userId: string,
  portfolioId: string,
  input: ChangeFlexTemplateInput,
): Promise<{ portfolio: PortfolioSummary; importResult: ImportResult }> {
  const { rows } = await pool.query<{ id: string; flex_template_status: string | null }>(
    `SELECT id, flex_template_status FROM tx_portfolios WHERE id = $1 AND user_id = $2 AND ${ACTIVE_ONLY}`,
    [portfolioId, userId],
  );
  if (!rows[0]) throw new PortfolioNotFoundError('Portfolio not found.');
  if (rows[0].flex_template_status !== 'Flex') {
    throw new FlexTemplateStateError('Only a portfolio with an already-resolved Flex template can have it changed.');
  }

  let mapping: ColumnMapping;
  let headerRowIndex = 1;
  let dataStartColumnIndex = 1;
  let footerMarkerColumnIndex: number | undefined;
  let footerMarkerText: string | undefined;
  let cashConfig: CashConfig | undefined;
  let uploadTemplateId: string | null;
  let flexTemplateStatus: 'Flex' | 'Flex-Err';

  if (input.uploadTemplateId) {
    const config = await portfolioTemplateService.getTemplateParseConfig(input.uploadTemplateId);
    mapping = config.columnMapping;
    headerRowIndex = config.headerRowIndex;
    dataStartColumnIndex = config.dataStartColumnIndex;
    footerMarkerColumnIndex = config.footerMarkerColumnIndex ?? undefined;
    footerMarkerText = config.footerMarkerText ?? undefined;
    cashConfig = config.cashConfig ?? undefined;
    uploadTemplateId = input.uploadTemplateId;
    flexTemplateStatus = 'Flex';
  } else if (input.columnMapping) {
    assertWithinTemplateSampleLimit(input.content);
    mapping = input.columnMapping;
    headerRowIndex = input.headerRowIndex ?? 1;
    dataStartColumnIndex = input.dataStartColumnIndex ?? 1;
    footerMarkerColumnIndex = input.footerMarkerColumnIndex;
    footerMarkerText = input.footerMarkerText;
    cashConfig = input.cashConfig;
    uploadTemplateId = null;
    flexTemplateStatus = 'Flex-Err'; // same forced-resolution rule applies to a brand-new replacement mapping
  } else {
    throw new Error('Either uploadTemplateId or columnMapping is required.');
  }

  const parsed = parseFlexCsv(input.content, mapping, {
    headerRowIndex, dataStartColumnIndex, footerMarkerColumnIndex, footerMarkerText, cashConfig,
  });
  const importResult = await importHoldings(userId, portfolioId, parsed, input.filename, 'flex');

  const { rows: updatedRows } = await pool.query<PortfolioRow>(
    `UPDATE tx_portfolios SET upload_template_id = $1, flex_template_status = $2, updated_at = now()
     WHERE id = $3 RETURNING ${PORTFOLIO_COLUMNS}`,
    [uploadTemplateId, flexTemplateStatus, portfolioId],
  );

  return { portfolio: mapPortfolioRow(updatedRows[0]), importResult };
}

export interface RefreshedHolding {
  id: string;
  symbol: string;
  currentPrice: number;
  currentValue: number;
  gainLoss: number;
  returnPct: number;
  allocationPct: number | null;
  priceUpdatedAt: string | null;
  // Both null when this holding had no fresh quote this refresh (same
  // partial-failure tolerance as every other field above) - driven by the
  // Dashboard's Performance/Allocation "Today ($)" modes, which only ever
  // read the most recent refresh's values, never re-fetch on their own.
  // todayChangeDollar is the POSITION's dollar change (quantity * FMP's
  // per-share change), matching the source app's getTodayDollarChanges() -
  // NOT the raw per-share change FMP's quote endpoint returns.
  todayChangeDollar: number | null;
  todayChangePercent: number | null;
}

export interface RefreshPricesResult {
  holdings: RefreshedHolding[];
  // keyed by symbol, ~130-day EOD bars, crypto-excluded, only successfully-
  // fetched symbols included - the Performance widget's period-return math.
  performanceHistory: Record<string, HistoricalBar[]>;
  // Usage Audit (Phase 2) - real external FMP call counts for this refresh, surfaced so the
  // controller can log them via usageTracking.logUsage() instead of the old implicit "1 event
  // = 1 call" undercount. fmpQuoteCallCount is one call per holding (fmpQuoteSymbols.length);
  // fmpHistoricalCallCount is one call per unique non-crypto symbol (historySymbols.length).
  fmpQuoteCallCount: number;
  fmpHistoricalCallCount: number;
  // Calls that REJECTED (timeout/rate limit/...), previously swallowed - surfaced so the UI can
  // tell the user which symbols did NOT get fresh data. symbolsAttempted = distinct symbols asked.
  failures: FetchFailure[];
  attemptedSymbols: string[];
}

function toHoldingLike(r: HoldingRow): HoldingLike {
  return {
    symbol: r.symbol,
    name: r.name ?? '',
    sector: r.sector ?? '',
    quantity: parseFloat(r.quantity),
    purchasePrice: parseFloat(r.purchase_price),
    costBasis: parseFloat(r.cost_basis),
    currentPrice: parseFloat(r.current_price),
    currentValue: parseFloat(r.current_value),
    gainLoss: parseFloat(r.gain_loss),
    returnPct: parseFloat(r.return_pct),
  };
}

// Refreshes current_price/current_value/gain_loss/return_pct/allocation_pct
// from live FMP quotes and persists them - but ONLY for holdings that
// actually got a match in marketData.getQuotes()'s result (that call
// tolerates partial per-symbol failures). Holdings FMP didn't return data for
// keep their old price_updated_at untouched, honestly reflecting that
// they're still stale, rather than a portfolio-wide timestamp falsely
// claiming everything was refreshed.
//
// Also fetches each held (non-crypto) symbol's ~130-day EOD history in
// parallel with the quote refresh - one unified "Refresh Prices" drives both
// the current-price numbers above AND the Dashboard's Performance/Allocation
// widgets' period-return/Today's-$ modes, rather than a second independent
// refresh action like the source app has.
export async function refreshPrices(userId: string, portfolioId: string): Promise<RefreshPricesResult> {
  const { rows: ownerRows } = await pool.query(`SELECT id FROM tx_portfolios WHERE id = $1 AND user_id = $2 AND ${ACTIVE_ONLY}`, [portfolioId, userId]);
  if (!ownerRows[0]) throw new PortfolioNotFoundError('Portfolio not found.');

  // Same live-sector join as getPortfolio() above - isPerfSkipped()/toFmpQuoteSymbol() below
  // read sector to decide crypto handling, so a holding whose frozen sector never correctly
  // resolved to 'Crypto' now benefits from m_tickers too. sector isn't part of this function's
  // own response shape (RefreshedHolding has no sector field), so this only affects internal
  // logic here, never the HTTP response.
  const { rows: holdingRows } = await pool.query<HoldingRow>(
    `SELECT h.id, h.symbol, h.name, h.quantity, h.purchase_price, h.current_price,
            COALESCE(NULLIF(t.sector, 'Unknown'), h.sector) AS sector,
            h.purchase_date, h.cost_basis, h.current_value, h.gain_loss, h.return_pct,
            h.allocation_pct, h.price_updated_at, h.today_change_dollar, h.today_change_percent
     FROM tx_holdings h
     LEFT JOIN m_tickers t ON t.symbol = h.symbol
     WHERE h.portfolio_id = $1`,
    [portfolioId],
  );
  if (holdingRows.length === 0) return { holdings: [], performanceHistory: {}, fmpQuoteCallCount: 0, fmpHistoricalCallCount: 0, failures: [], attemptedSymbols: [] };

  const apiKey = await userSubscription.getDecryptedKey(userId, 'fmp');
  const holdings = holdingRows.map(toHoldingLike);
  const historySymbols = [...new Set(holdingRows.filter((r) => !isPerfSkipped(r.symbol, r.sector)).map((r) => r.symbol))];

  const fmpQuoteSymbols = holdingRows.map((r) => toFmpQuoteSymbol(r.symbol, r.sector));
  const [quotesResult, historyResults] = await Promise.all([
    marketData.getQuotes(fmpQuoteSymbols, apiKey),
    Promise.allSettled(historySymbols.map((symbol) => marketData.getHistorical(symbol, apiKey, 130))),
  ]);
  // Map the FMP pair-format keys (e.g. BTCUSD) back to each holding's own bare
  // symbol (e.g. BTC) - applyLivePrices looks quotes up by stock.symbol.
  const priceMap: Record<string, Quote> = {};
  holdingRows.forEach((r, i) => {
    const quote = quotesResult.quotes[fmpQuoteSymbols[i]];
    if (quote) priceMap[r.symbol] = quote;
  });
  applyLivePrices(holdings, priceMap);

  const performanceHistory: Record<string, HistoricalBar[]> = {};
  historyResults.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value.bars.length > 0) performanceHistory[historySymbols[i]] = r.value.bars;
  });
  // A cache hit can never reach a rejection (same principle as getQuotes' own realCalls above) -
  // getHistorical() only reports realCalls on its fulfilled path, so a rejected promise here is
  // counted as 1 real call itself, not silently dropped from the tally.
  const historyRealCalls = historyResults.reduce((sum, r) => sum + (r.status === 'fulfilled' ? r.value.realCalls : 1), 0);
  const failures: FetchFailure[] = [...(quotesResult.failures ?? [])];
  historyResults.forEach((r, i) => {
    if (r.status === 'rejected') failures.push({ symbol: historySymbols[i], kind: 'history', reason: classifyFmpError(r.reason) });
  });

  const results: RefreshedHolding[] = [];
  for (let i = 0; i < holdingRows.length; i++) {
    const row = holdingRows[i];
    const updatedHolding = holdings[i];

    if (!priceMap[row.symbol]) {
      results.push({
        id: row.id, symbol: row.symbol, currentPrice: parseFloat(row.current_price),
        currentValue: parseFloat(row.current_value), gainLoss: parseFloat(row.gain_loss),
        returnPct: parseFloat(row.return_pct),
        allocationPct: row.allocation_pct == null ? null : parseFloat(row.allocation_pct),
        priceUpdatedAt: row.price_updated_at,
        // Same honesty principle as priceUpdatedAt above: no fresh quote this
        // refresh keeps whatever was last persisted, rather than blanking a
        // holding that DID have a real today's-$ value from an earlier refresh.
        todayChangeDollar: row.today_change_dollar == null ? null : parseFloat(row.today_change_dollar),
        todayChangePercent: row.today_change_percent == null ? null : parseFloat(row.today_change_percent),
      });
      continue;
    }

    const todayChangeDollar = priceMap[row.symbol].changeDollar * updatedHolding.quantity;
    const todayChangePercent = priceMap[row.symbol].changePercent ?? null;

    const { rows: updatedRows } = await pool.query<{ price_updated_at: string }>(
      `UPDATE tx_holdings
       SET current_price = $1, current_value = $2, gain_loss = $3, return_pct = $4, allocation_pct = $5,
           price_updated_at = now(), today_change_dollar = $6, today_change_percent = $7
       WHERE id = $8
       RETURNING price_updated_at`,
      [
        updatedHolding.currentPrice, updatedHolding.currentValue, updatedHolding.gainLoss,
        updatedHolding.returnPct, updatedHolding.allocation ?? null,
        todayChangeDollar, todayChangePercent, row.id,
      ],
    );

    results.push({
      id: row.id, symbol: row.symbol, currentPrice: updatedHolding.currentPrice,
      currentValue: updatedHolding.currentValue, gainLoss: updatedHolding.gainLoss,
      returnPct: updatedHolding.returnPct, allocationPct: updatedHolding.allocation ?? null,
      priceUpdatedAt: updatedRows[0].price_updated_at,
      todayChangeDollar, todayChangePercent,
    });
  }
  return {
    holdings: results, performanceHistory,
    fmpQuoteCallCount: quotesResult.realCalls, fmpHistoricalCallCount: historyRealCalls,
    failures, attemptedSymbols: [...new Set(holdingRows.map((r) => r.symbol))],
  };
}

// ---------------------------------------------------------------------------------------------
// "All Portfolio" consolidated view (Portfolio tab's third sub-tab, 2026-11-27). A computed,
// read-only merge of the caller's own Active portfolios - nothing here is stored. The merge math
// itself lives in portfolioConsolidation.ts (pure, unit-tested); this section is the DB glue.
// ---------------------------------------------------------------------------------------------

export interface ConsolidatedPortfolioDetail extends Omit<PortfolioDetail, 'holdings'> {
  holdings: ConsolidatedHolding[];
  includedPortfolios: { id: string; name: string }[];
  possibleDuplicates: PossibleDuplicate[];
}

// The caller's Active portfolios, optionally narrowed to `ids`. `ids` is only ever INTERSECTED with
// what the caller owns - a client can never pull in someone else's portfolio by guessing an id.
async function resolveIncludedPortfolios(userId: string, ids?: string[]): Promise<PortfolioSummary[]> {
  const all = await listPortfolios(userId);
  if (!ids) return all;
  const wanted = new Set(ids);
  return all.filter((p) => wanted.has(p.id));
}

export async function getConsolidatedPortfolio(userId: string, ids?: string[]): Promise<ConsolidatedPortfolioDetail> {
  const included = await resolveIncludedPortfolios(userId, ids);
  const includedIds = included.map((p) => p.id);
  const now = new Date().toISOString();

  const empty: ConsolidatedPortfolioDetail = {
    id: 'consolidated', name: 'All Portfolio', broker: null, createdAt: now, updatedAt: now,
    uploadTemplateId: null, flexTemplateStatus: null, status: 'Active',
    cashAmount: 0, holdings: [], totalHoldingsValue: 0, totalCostBasis: 0, totalGainLoss: 0,
    totalPortfolioValue: 0, performanceHistory: {}, chartMinStockValue: 0,
    includedPortfolios: included.map((p) => ({ id: p.id, name: p.name })),
    possibleDuplicates: [],
  };
  if (includedIds.length === 0) return empty;

  // Same live m_tickers sector join as getPortfolio() - see the NULLIF(..., 'Unknown') note there.
  const { rows: holdingRows } = await pool.query<HoldingRow & { portfolio_id: string }>(
    `SELECT h.portfolio_id, h.id, h.symbol, h.name, h.quantity, h.purchase_price, h.current_price,
            COALESCE(NULLIF(t.sector, 'Unknown'), h.sector) AS sector,
            h.purchase_date, h.cost_basis, h.current_value, h.gain_loss, h.return_pct,
            h.allocation_pct, h.price_updated_at, h.today_change_dollar, h.today_change_percent
     FROM tx_holdings h
     LEFT JOIN m_tickers t ON t.symbol = h.symbol
     WHERE h.portfolio_id = ANY($1::int8[])`,
    [includedIds],
  );
  const { rows: cashRows } = await pool.query<{ amount: string }>(
    'SELECT amount FROM tx_cash_positions WHERE portfolio_id = ANY($1::int8[])',
    [includedIds],
  );

  const nameById = new Map(included.map((p) => [p.id, p.name]));
  const inputRows: ConsolidationInputRow[] = holdingRows.map((r) => ({
    portfolioId: r.portfolio_id,
    portfolioName: nameById.get(r.portfolio_id) ?? '',
    symbol: r.symbol,
    name: r.name,
    sector: r.sector,
    quantity: parseFloat(r.quantity),
    purchasePrice: parseFloat(r.purchase_price),
    currentPrice: parseFloat(r.current_price),
    costBasis: parseFloat(r.cost_basis),
    purchaseDate: r.purchase_date,
    priceUpdatedAt: r.price_updated_at,
    todayChangeDollar: r.today_change_dollar == null ? null : parseFloat(r.today_change_dollar),
    todayChangePercent: r.today_change_percent == null ? null : parseFloat(r.today_change_percent),
  }));

  const holdings = mergeHoldings(inputRows);
  const cashAmount = cashRows.reduce((s, r) => s + parseFloat(r.amount), 0);
  const totalHoldingsValue = holdings.reduce((s, h) => s + h.currentValue, 0);
  const totalCostBasis = holdings.reduce((s, h) => s + h.costBasis, 0);
  const performanceHistory = await loadCachedPerformanceHistory(holdings);
  const chartMinStockValue = await getConfigInt('portfolio_chart_min_stock_value_all', 0);

  return {
    ...empty,
    cashAmount,
    holdings,
    totalHoldingsValue,
    totalCostBasis,
    totalGainLoss: totalHoldingsValue - totalCostBasis,
    totalPortfolioValue: totalHoldingsValue + cashAmount,
    performanceHistory,
    chartMinStockValue,
    possibleDuplicates: findPossibleDuplicates(included, inputRows),
  };
}

export interface ConsolidatedRefreshResult {
  performanceHistory: Record<string, HistoricalBar[]>;
  fmpQuoteCallCount: number;
  fmpHistoricalCallCount: number;
  refreshedCount: number;
  failedCount: number;
  failures: FetchFailure[];
  symbolsAttempted: number; // distinct symbols across all included portfolios
}

// Refreshes every included portfolio via the existing refreshPrices(), in PARALLEL on purpose: the
// shared FMP cache (fmpDailyCache.getOrFetch) coalesces concurrent fetches for the same symbol, so
// a symbol held in three portfolios costs one real call, not three. After the close, cached quotes
// are reused outright. A portfolio that fails (e.g. FMP error) doesn't sink the others; if EVERY
// portfolio fails the first error is rethrown so the controller can map it (503 for a missing key).
export async function refreshConsolidatedPrices(userId: string, ids?: string[]): Promise<ConsolidatedRefreshResult> {
  const included = await resolveIncludedPortfolios(userId, ids);
  if (included.length === 0) {
    return { performanceHistory: {}, fmpQuoteCallCount: 0, fmpHistoricalCallCount: 0, refreshedCount: 0, failedCount: 0, failures: [], symbolsAttempted: 0 };
  }

  const settled = await Promise.allSettled(included.map((p) => refreshPrices(userId, p.id)));
  const fulfilled = settled.filter((s): s is PromiseFulfilledResult<RefreshPricesResult> => s.status === 'fulfilled');
  const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
  if (fulfilled.length === 0 && rejected.length > 0) throw rejected[0].reason;

  const performanceHistory: Record<string, HistoricalBar[]> = {};
  for (const f of fulfilled) {
    for (const [symbol, bars] of Object.entries(f.value.performanceHistory)) {
      if (!performanceHistory[symbol]) performanceHistory[symbol] = bars;
    }
  }
  // A symbol held in several portfolios is fetched once (shared cache/coalescing) - dedupe.
  const failureMap = new Map<string, FetchFailure>();
  for (const f of fulfilled) for (const fl of f.value.failures) failureMap.set(`${fl.kind}:${fl.symbol}`, fl);
  const attempted = new Set(fulfilled.flatMap((f) => f.value.attemptedSymbols)).size;
  return {
    performanceHistory,
    failures: [...failureMap.values()],
    symbolsAttempted: attempted,
    fmpQuoteCallCount: fulfilled.reduce((s, f) => s + f.value.fmpQuoteCallCount, 0),
    fmpHistoricalCallCount: fulfilled.reduce((s, f) => s + f.value.fmpHistoricalCallCount, 0),
    refreshedCount: fulfilled.length,
    failedCount: rejected.length,
  };
}
