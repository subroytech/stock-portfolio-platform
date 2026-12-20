// Portfolio CSV download (2026-12): pure CSV builder with no DB access, so the formatting rules are
// unit-testable in isolation. portfolioExport.service.ts does the reads and calls into here.
//
// The file is meant to be pasted/uploaded into an LLM for portfolio re-adjustment analysis, so it is
// one flat table (one row per holding, plus a CASH row), raw numbers with no "$" or ",", units in the
// header names, ISO dates, and blanks (never "N/A") for anything unknown.

export interface ExportHeldIn {
  portfolioId: string;
}

export interface ExportHolding {
  symbol: string;
  name: string | null;
  sector: string | null;
  quantity: number;
  purchasePrice: number;
  currentPrice: number;
  costBasis: number;
  currentValue: number;
  gainLoss: number;
  returnPct: number;
  todayChangeDollar: number | null;
  todayChangePercent: number | null;
  purchaseDate: unknown;
  priceUpdatedAt: unknown;
  // Present on "All Portfolio" rows only: which of the included portfolios hold this symbol.
  heldIn?: ExportHeldIn[];
}

export interface ExportTickerMeta {
  marketCap: number | null;
  isEtf: boolean;
}

export interface ExportInput {
  portfolioName: string;
  holdings: ExportHolding[];
  cashAmount: number;
  // Newest-first closes per symbol, as returned by the shared daily cache.
  performanceHistory: Record<string, { date: string; close: number }[]>;
  tickerMeta: Record<string, ExportTickerMeta>;
  // "All Portfolio" only: one "in_<name>" column per included portfolio, in this order.
  portfolioColumns?: { id: string; name: string }[];
}

const FIXED_COLUMNS = [
  'portfolio_name', 'symbol', 'name', 'asset_type', 'sector', 'quantity',
  'avg_cost_per_share_usd', 'current_price_usd', 'cost_basis_usd', 'market_value_usd',
  'unrealized_gain_loss_usd', 'unrealized_return_pct', 'allocation_pct', 'sector_allocation_pct',
  'today_change_usd', 'today_change_pct', 'return_5d_pct', 'return_30d_pct', 'return_90d_pct',
  'market_cap_usd', 'first_purchase_date', 'price_as_of',
] as const;

// Same test the rest of the codebase uses for "this isn't priced with trading-day history".
const USD_PAIR_SUFFIX = /USD$|-USD$|USDT$/;

// Spreadsheet apps treat a cell starting with one of these as a formula. Names/sectors come from
// user uploads, so a leading apostrophe defuses them. Numbers never go through this path.
const FORMULA_LEAD = /^[=+\-@\t\r]/;

function csvText(value: string | null | undefined): string {
  if (value == null || value === '') return '';
  let s = String(value);
  if (FORMULA_LEAD.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Whole dollars (values), two decimals (prices, percentages). A rounded negative zero prints "0".
function whole(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '';
  const r = Math.round(n);
  return String(r === 0 ? 0 : r);
}

function fixed2(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return '';
  const s = n.toFixed(2);
  return s === '-0.00' ? '0.00' : s;
}

// Share counts keep their fractions (fractional shares, crypto), trimmed of trailing zeros.
function quantityText(n: number): string {
  if (!Number.isFinite(n)) return '';
  return String(Number(n.toFixed(6)));
}

function isoDate(v: unknown): string {
  if (v == null || v === '') return '';
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function isoTimestamp(v: unknown): string {
  if (v == null || v === '') return '';
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

function assetType(h: ExportHolding, meta: ExportTickerMeta | undefined): string {
  if (h.sector === 'Crypto' || USD_PAIR_SUFFIX.test(h.symbol)) return 'Crypto';
  if (meta?.isEtf) return 'ETF';
  return 'Stock';
}

// Percent change over the trailing N trading bars, measured on the last cached close. Blank when the
// symbol has no cached history (e.g. crypto) or fewer than N+1 bars.
function trailingReturnPct(history: { close: number }[] | undefined, days: number): number | null {
  if (!history || history.length <= days) return null;
  const end = history[0]?.close;
  const start = history[days]?.close;
  if (!end || !start || start <= 0) return null;
  return ((end - start) / start) * 100;
}

export function buildPortfolioCsv(input: ExportInput): string {
  const { portfolioName, cashAmount, performanceHistory, tickerMeta, portfolioColumns } = input;

  const holdings = [...input.holdings].sort(
    (a, b) => b.currentValue - a.currentValue || a.symbol.localeCompare(b.symbol),
  );

  // Allocation is measured against holdings PLUS cash, so the rows (CASH included) add up to 100%.
  const holdingsTotal = holdings.reduce((s, h) => s + h.currentValue, 0);
  const grandTotal = holdingsTotal + cashAmount;
  const pctOfTotal = (v: number): number | null => (grandTotal > 0 ? (v / grandTotal) * 100 : null);

  const sectorValue = new Map<string, number>();
  for (const h of holdings) {
    if (!h.sector) continue;
    sectorValue.set(h.sector, (sectorValue.get(h.sector) ?? 0) + h.currentValue);
  }

  const columns = portfolioColumns ?? [];
  const header = [...FIXED_COLUMNS, ...columns.map((p) => `in_${p.name}`)].map((c) => csvText(c));
  const lines: string[] = [header.join(',')];

  for (const h of holdings) {
    const hist = performanceHistory[h.symbol];
    const meta = tickerMeta[h.symbol];
    const sectorTotal = h.sector ? sectorValue.get(h.sector) : undefined;
    const cells = [
      csvText(portfolioName),
      csvText(h.symbol),
      csvText(h.name),
      assetType(h, meta),
      csvText(h.sector),
      quantityText(h.quantity),
      fixed2(h.purchasePrice),
      fixed2(h.currentPrice),
      whole(h.costBasis),
      whole(h.currentValue),
      whole(h.gainLoss),
      fixed2(h.returnPct),
      fixed2(pctOfTotal(h.currentValue)),
      fixed2(sectorTotal == null ? null : pctOfTotal(sectorTotal)),
      whole(h.todayChangeDollar),
      fixed2(h.todayChangePercent),
      fixed2(trailingReturnPct(hist, 5)),
      fixed2(trailingReturnPct(hist, 30)),
      fixed2(trailingReturnPct(hist, 90)),
      whole(meta?.marketCap ?? null),
      isoDate(h.purchaseDate),
      isoTimestamp(h.priceUpdatedAt),
      ...columns.map((p) => (h.heldIn?.some((e) => e.portfolioId === p.id) ? 'Y' : '')),
    ];
    lines.push(cells.join(','));
  }

  // CASH row: only its value and share of the total are meaningful.
  const cashCells: string[] = new Array(FIXED_COLUMNS.length + columns.length).fill('');
  cashCells[FIXED_COLUMNS.indexOf('portfolio_name')] = csvText(portfolioName);
  cashCells[FIXED_COLUMNS.indexOf('symbol')] = 'CASH';
  cashCells[FIXED_COLUMNS.indexOf('name')] = 'Cash';
  cashCells[FIXED_COLUMNS.indexOf('asset_type')] = 'Cash';
  cashCells[FIXED_COLUMNS.indexOf('market_value_usd')] = whole(cashAmount);
  cashCells[FIXED_COLUMNS.indexOf('allocation_pct')] = fixed2(pctOfTotal(cashAmount));
  lines.push(cashCells.join(','));

  return `${lines.join('\r\n')}\r\n`;
}

// A filename safe for a Content-Disposition header: letters, digits, dot, dash, underscore.
export function exportFilename(portfolioName: string, now: Date = new Date()): string {
  const base = portfolioName.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'portfolio';
  return `${base}_${now.toISOString().slice(0, 10)}.csv`;
}
