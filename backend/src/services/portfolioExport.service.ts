// Portfolio CSV download (2026-12) - the DB glue. Reuses getPortfolio()/getConsolidatedPortfolio()
// so the file always matches what the screen shows, adds one m_tickers read (market cap, ETF flag),
// and hands everything to the pure builder in portfolioExport.ts. Read-only: no FMP calls, no writes.

import { pool } from '../db/pool';
import { getPortfolio, getConsolidatedPortfolio } from './portfolio.service';
import { buildPortfolioCsv, exportFilename } from './portfolioExport';
import type { ExportTickerMeta } from './portfolioExport';

export interface PortfolioCsvFile {
  filename: string;
  csv: string;
}

async function loadTickerMeta(symbols: string[]): Promise<Record<string, ExportTickerMeta>> {
  const unique = [...new Set(symbols)];
  if (unique.length === 0) return {};
  const { rows } = await pool.query<{ symbol: string; market_cap: string | null; is_etf: boolean | null }>(
    'SELECT symbol, market_cap, is_etf FROM m_tickers WHERE symbol = ANY($1::text[])',
    [unique],
  );
  const result: Record<string, ExportTickerMeta> = {};
  for (const r of rows) {
    const cap = r.market_cap == null ? null : Number(r.market_cap);
    result[r.symbol] = { marketCap: cap != null && Number.isFinite(cap) ? cap : null, isEtf: r.is_etf === true };
  }
  return result;
}

// One of the caller's own Active portfolios. null = not found / not theirs (the controller's 404).
export async function buildPortfolioExport(userId: string, portfolioId: string): Promise<PortfolioCsvFile | null> {
  const portfolio = await getPortfolio(userId, portfolioId);
  if (!portfolio) return null;
  const tickerMeta = await loadTickerMeta(portfolio.holdings.map((h) => h.symbol));
  return {
    filename: exportFilename(portfolio.name),
    csv: buildPortfolioCsv({
      portfolioName: portfolio.name,
      holdings: portfolio.holdings,
      cashAmount: portfolio.cashAmount,
      performanceHistory: portfolio.performanceHistory,
      tickerMeta,
    }),
  };
}

// The "All Portfolio" merge, optionally narrowed to `ids` (same semantics as GET /portfolios/consolidated).
export async function buildConsolidatedExport(userId: string, ids?: string[]): Promise<PortfolioCsvFile> {
  const portfolio = await getConsolidatedPortfolio(userId, ids);
  const tickerMeta = await loadTickerMeta(portfolio.holdings.map((h) => h.symbol));
  return {
    filename: exportFilename('All Portfolio'),
    csv: buildPortfolioCsv({
      portfolioName: 'All Portfolio',
      holdings: portfolio.holdings,
      cashAmount: portfolio.cashAmount,
      performanceHistory: portfolio.performanceHistory,
      tickerMeta,
      portfolioColumns: portfolio.includedPortfolios,
    }),
  };
}
