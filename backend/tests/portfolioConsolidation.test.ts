import { mergeHoldings, findPossibleDuplicates, ConsolidationInputRow } from '../src/services/portfolioConsolidation';

function row(overrides: Partial<ConsolidationInputRow>): ConsolidationInputRow {
  return {
    portfolioId: 'p1', portfolioName: 'Alpha', symbol: 'AAA', name: 'Aaa Inc', sector: 'Tech',
    quantity: 10, purchasePrice: 100, currentPrice: 120, costBasis: 1000, purchaseDate: null,
    priceUpdatedAt: '2026-11-20T10:00:00Z', todayChangeDollar: null, todayChangePercent: null,
    ...overrides,
  };
}

describe('mergeHoldings', () => {
  test('a symbol held in one portfolio passes through unchanged (value, gain, return)', () => {
    const [h] = mergeHoldings([row({})]);
    expect(h).toMatchObject({ symbol: 'AAA', quantity: 10, costBasis: 1000, purchasePrice: 100, currentPrice: 120, currentValue: 1200, gainLoss: 200 });
    expect(h.returnPct).toBeCloseTo(20);
    expect(h.heldIn).toEqual([{ portfolioId: 'p1', portfolioName: 'Alpha', quantity: 10 }]);
  });

  test('a symbol in several portfolios sums quantity and cost, and uses the cost-weighted average price', () => {
    const [h] = mergeHoldings([
      row({ portfolioId: 'p1', portfolioName: 'Alpha', quantity: 10, costBasis: 1000, purchasePrice: 100 }),
      row({ portfolioId: 'p2', portfolioName: 'Beta', quantity: 30, costBasis: 6000, purchasePrice: 200 }),
    ]);
    expect(h.quantity).toBe(40);
    expect(h.costBasis).toBe(7000);
    expect(h.purchasePrice).toBe(175); // 7000 / 40, not the simple mean (150)
    expect(h.heldIn.map((x) => x.portfolioName)).toEqual(['Alpha', 'Beta']);
  });

  test('the price is taken ONCE per symbol, from the most recently refreshed row', () => {
    const [h] = mergeHoldings([
      row({ portfolioId: 'p1', quantity: 10, currentPrice: 100, priceUpdatedAt: '2026-11-18T10:00:00Z' }),
      row({ portfolioId: 'p2', quantity: 10, currentPrice: 130, priceUpdatedAt: '2026-11-20T10:00:00Z' }),
    ]);
    expect(h.currentPrice).toBe(130);
    expect(h.currentValue).toBe(2600); // 20 x 130, not 10x100 + 10x130
  });

  test('a never-refreshed (null) row loses to a refreshed one regardless of order', () => {
    const [h] = mergeHoldings([
      row({ portfolioId: 'p1', currentPrice: 50, priceUpdatedAt: null }),
      row({ portfolioId: 'p2', currentPrice: 140, priceUpdatedAt: '2026-11-20T10:00:00Z' }),
    ]);
    expect(h.currentPrice).toBe(140);
  });

  test('priceUpdatedAt is the OLDEST contributing refresh (never overclaims freshness)', () => {
    const [h] = mergeHoldings([
      row({ portfolioId: 'p1', priceUpdatedAt: '2026-11-18T10:00:00Z' }),
      row({ portfolioId: 'p2', priceUpdatedAt: '2026-11-20T10:00:00Z' }),
    ]);
    expect(h.priceUpdatedAt).toBe('2026-11-18T10:00:00Z');
  });

  test("today's change uses the freshest row's per-share change scaled to the combined quantity", () => {
    const [h] = mergeHoldings([
      row({ portfolioId: 'p1', quantity: 10, todayChangeDollar: 20, todayChangePercent: 2, priceUpdatedAt: '2026-11-18T10:00:00Z' }),
      row({ portfolioId: 'p2', quantity: 5, todayChangeDollar: 25, todayChangePercent: 5, priceUpdatedAt: '2026-11-20T10:00:00Z' }),
    ]);
    // freshest = p2: $5/share x 15 combined shares. Summing the rows (45) would mix two different days.
    expect(h.todayChangeDollar).toBe(75);
    expect(h.todayChangePercent).toBe(5);
  });

  test("today's change stays null when the freshest row has none", () => {
    const [h] = mergeHoldings([row({ todayChangeDollar: null })]);
    expect(h.todayChangeDollar).toBeNull();
  });

  test('allocation is recomputed over the merged total and sums to 100', () => {
    const merged = mergeHoldings([
      row({ symbol: 'AAA', quantity: 10, currentPrice: 100, costBasis: 500 }), // 1000
      row({ symbol: 'BBB', quantity: 30, currentPrice: 100, costBasis: 500 }), // 3000
    ]);
    expect(merged.find((h) => h.symbol === 'AAA')!.allocationPct).toBeCloseTo(25);
    expect(merged.find((h) => h.symbol === 'BBB')!.allocationPct).toBeCloseTo(75);
  });

  test('returns rows sorted by symbol and an empty list for no input', () => {
    expect(mergeHoldings([])).toEqual([]);
    const merged = mergeHoldings([row({ symbol: 'ZZZ' }), row({ symbol: 'AAA' })]);
    expect(merged.map((h) => h.symbol)).toEqual(['AAA', 'ZZZ']);
  });

  test('keeps the earliest purchase date and the first non-null name/sector', () => {
    const [h] = mergeHoldings([
      row({ portfolioId: 'p1', name: null, sector: null, purchaseDate: '2025-06-01' }),
      row({ portfolioId: 'p2', name: 'Aaa Inc', sector: 'Tech', purchaseDate: '2024-01-15' }),
    ]);
    expect(h.name).toBe('Aaa Inc');
    expect(h.sector).toBe('Tech');
    expect(h.purchaseDate).toBe('2024-01-15');
  });
});

describe('findPossibleDuplicates', () => {
  const portfolios = [{ id: 'p1', name: 'Fidelity-Legacy' }, { id: 'p2', name: 'Fidelity-Subroy' }, { id: 'p3', name: 'Other' }];
  const same = (portfolioId: string, symbol: string, quantity: number) => row({ portfolioId, symbol, quantity });

  test('flags two portfolios holding the same symbols in identical quantities', () => {
    const rows = ['A', 'B', 'C', 'D'].flatMap((s, i) => [same('p1', s, 10 + i), same('p2', s, 10 + i)]);
    const dups = findPossibleDuplicates(portfolios, rows);
    expect(dups).toHaveLength(1);
    expect(dups[0]).toMatchObject({ portfolioIds: ['p1', 'p2'], matchingSymbols: 4, ofSymbols: 4 });
  });

  test('does not flag portfolios that share symbols but with different quantities', () => {
    const rows = ['A', 'B', 'C', 'D'].flatMap((s) => [same('p1', s, 10), same('p2', s, 99)]);
    expect(findPossibleDuplicates(portfolios, rows)).toEqual([]);
  });

  test('does not flag tiny portfolios (fewer than 3 symbols) that coincide by chance', () => {
    const rows = [same('p1', 'A', 10), same('p2', 'A', 10), same('p1', 'B', 5), same('p2', 'B', 5)];
    expect(findPossibleDuplicates(portfolios, rows)).toEqual([]);
  });

  test('measures the match against the SMALLER portfolio (a subset of a bigger one is still a duplicate)', () => {
    const rows = [
      ...['A', 'B', 'C'].map((s) => same('p1', s, 10)),
      ...['A', 'B', 'C', 'D', 'E', 'F'].map((s) => same('p2', s, 10)),
    ];
    expect(findPossibleDuplicates(portfolios, rows)).toHaveLength(1);
  });

  test('needs at least 80% of the smaller portfolio to match', () => {
    // 3 of 5 = 60% -> not flagged
    const rows = [
      ...['A', 'B', 'C', 'D', 'E'].map((s) => same('p1', s, 10)),
      ...['A', 'B', 'C'].map((s) => same('p2', s, 10)),
      ...['X', 'Y'].map((s) => same('p2', s, 7)),
    ];
    expect(findPossibleDuplicates(portfolios, rows)).toEqual([]);
  });
});
