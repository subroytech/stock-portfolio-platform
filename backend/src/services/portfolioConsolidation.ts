// "All Portfolio" consolidated view (Portfolio tab's third sub-tab, 2026-11-27): pure merge logic
// with no DB access, so the math is unit-testable in isolation. portfolio.service.ts does the
// reads and calls into here. Nothing in this file is ever persisted - the consolidated view is
// always computed fresh from the owner's own Active portfolios.

// One holding row from one portfolio, already numeric (the service maps raw DB strings first).
export interface ConsolidationInputRow {
  portfolioId: string;
  portfolioName: string;
  symbol: string;
  name: string | null;
  sector: string | null;
  quantity: number;
  purchasePrice: number;
  currentPrice: number;
  costBasis: number;
  purchaseDate: string | null;
  priceUpdatedAt: string | null;
  todayChangeDollar: number | null;
  todayChangePercent: number | null;
}

export interface HeldInEntry {
  portfolioId: string;
  portfolioName: string;
  quantity: number;
}

// Same fields as PortfolioDetailHolding (portfolio.service.ts), so every existing Portfolio
// component can render this unchanged, plus heldIn for the "Held in" column.
export interface ConsolidatedHolding {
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
  todayChangeDollar: number | null;
  todayChangePercent: number | null;
  heldIn: HeldInEntry[];
}

export interface PossibleDuplicate {
  portfolioIds: [string, string];
  portfolioNames: [string, string];
  matchingSymbols: number;
  ofSymbols: number;
}

// A pair of portfolios is flagged when at least this share of the SMALLER one's symbols appear in
// the other with the identical quantity - the signature of the same account uploaded twice.
const DUPLICATE_MATCH_SHARE = 0.8;
// Below this many symbols a match proves nothing (two tiny portfolios can coincide by chance).
const DUPLICATE_MIN_SYMBOLS = 3;
const QUANTITY_EPSILON = 1e-6;

// Timestamps are compared as instants, not strings - the DB driver may hand back either a
// Date-like string or an ISO string depending on the caller.
function toMillis(t: string | null): number | null {
  if (t == null) return null;
  const ms = new Date(t).getTime();
  return Number.isNaN(ms) ? null : ms;
}

// The row whose price we trust for a symbol: the most recently refreshed one. A row that has never
// been refreshed (null) loses to any row that has. Ties keep the earlier row, so the result is
// deterministic.
function freshestRow(rows: ConsolidationInputRow[]): ConsolidationInputRow {
  let best = rows[0];
  let bestMs = toMillis(best.priceUpdatedAt);
  for (const r of rows.slice(1)) {
    const ms = toMillis(r.priceUpdatedAt);
    if (ms != null && (bestMs == null || ms > bestMs)) {
      best = r;
      bestMs = ms;
    }
  }
  return best;
}

// Merges every symbol held in more than one portfolio into a single row. The price is taken ONCE
// per symbol (from the freshest row) and the value/gain/return are recomputed from the combined
// quantity, so the same symbol is never priced two different ways inside one view. Allocation is
// recomputed over the merged total. priceUpdatedAt is the OLDEST contributing refresh - the same
// "don't overclaim freshness" rule the single-portfolio Dashboard uses.
export function mergeHoldings(rows: ConsolidationInputRow[]): ConsolidatedHolding[] {
  const bySymbol = new Map<string, ConsolidationInputRow[]>();
  for (const r of rows) {
    const list = bySymbol.get(r.symbol);
    if (list) list.push(r);
    else bySymbol.set(r.symbol, [r]);
  }

  const merged: ConsolidatedHolding[] = [];
  for (const [symbol, group] of bySymbol) {
    const quantity = group.reduce((s, r) => s + r.quantity, 0);
    const costBasis = group.reduce((s, r) => s + r.costBasis, 0);
    const purchasePrice = quantity > 0 ? costBasis / quantity : 0;

    const fresh = freshestRow(group);
    const currentPrice = fresh.currentPrice;
    const currentValue = quantity * currentPrice;
    const gainLoss = currentValue - costBasis;
    const returnPct = purchasePrice > 0 ? ((currentPrice - purchasePrice) / purchasePrice) * 100 : 0;

    // Each row's todayChangeDollar is quantity x per-share change from ITS OWN last refresh, so
    // summing them could mix days. Take the freshest row's per-share change instead and scale it
    // by the combined quantity.
    const todayChangeDollar =
      fresh.todayChangeDollar != null && fresh.quantity > 0
        ? (fresh.todayChangeDollar / fresh.quantity) * quantity
        : null;

    const stamps = group.map((r) => r.priceUpdatedAt).filter((t): t is string => t != null);
    const oldestStamp = stamps.length > 0
      ? stamps.reduce((a, b) => ((toMillis(a) ?? 0) <= (toMillis(b) ?? 0) ? a : b))
      : null;

    const dates = group.map((r) => r.purchaseDate).filter((d): d is string => d != null).sort();

    merged.push({
      id: `consolidated:${symbol}`,
      symbol,
      name: group.find((r) => r.name != null)?.name ?? null,
      quantity,
      purchasePrice,
      currentPrice,
      sector: group.find((r) => r.sector != null)?.sector ?? null,
      purchaseDate: dates[0] ?? null,
      costBasis,
      currentValue,
      gainLoss,
      returnPct,
      allocationPct: null, // filled in below, once the merged total is known
      priceUpdatedAt: oldestStamp,
      todayChangeDollar,
      todayChangePercent: fresh.todayChangePercent,
      heldIn: group
        .map((r) => ({ portfolioId: r.portfolioId, portfolioName: r.portfolioName, quantity: r.quantity }))
        .sort((a, b) => a.portfolioName.localeCompare(b.portfolioName)),
    });
  }

  const total = merged.reduce((s, h) => s + h.currentValue, 0);
  for (const h of merged) h.allocationPct = total > 0 ? (h.currentValue / total) * 100 : 0;
  return merged.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

// Flags pairs of portfolios that look like the same account uploaded twice. A heuristic only -
// the UI words it as "possible", and the user decides (toggles one off).
export function findPossibleDuplicates(
  portfolios: { id: string; name: string }[],
  rows: ConsolidationInputRow[],
): PossibleDuplicate[] {
  const quantitiesByPortfolio = new Map<string, Map<string, number>>();
  for (const p of portfolios) quantitiesByPortfolio.set(p.id, new Map());
  for (const r of rows) {
    const m = quantitiesByPortfolio.get(r.portfolioId);
    if (m) m.set(r.symbol, (m.get(r.symbol) ?? 0) + r.quantity);
  }

  const result: PossibleDuplicate[] = [];
  for (let i = 0; i < portfolios.length; i++) {
    for (let j = i + 1; j < portfolios.length; j++) {
      const a = quantitiesByPortfolio.get(portfolios[i].id)!;
      const b = quantitiesByPortfolio.get(portfolios[j].id)!;
      const [small, large] = a.size <= b.size ? [a, b] : [b, a];
      if (small.size < DUPLICATE_MIN_SYMBOLS) continue;
      let matching = 0;
      for (const [symbol, qty] of small) {
        const other = large.get(symbol);
        if (other != null && Math.abs(other - qty) < QUANTITY_EPSILON) matching++;
      }
      if (matching / small.size >= DUPLICATE_MATCH_SHARE) {
        result.push({
          portfolioIds: [portfolios[i].id, portfolios[j].id],
          portfolioNames: [portfolios[i].name, portfolios[j].name],
          matchingSymbols: matching,
          ofSymbols: small.size,
        });
      }
    }
  }
  return result;
}
