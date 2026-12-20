import { buildPortfolioCsv, exportFilename } from '../src/services/portfolioExport';
import type { ExportHolding, ExportInput } from '../src/services/portfolioExport';

function holding(over: Partial<ExportHolding> & { symbol: string }): ExportHolding {
  return {
    name: over.symbol, sector: 'Technology', quantity: 10, purchasePrice: 100, currentPrice: 150,
    costBasis: 1000, currentValue: 1500, gainLoss: 500, returnPct: 50, todayChangeDollar: 12.4,
    todayChangePercent: 0.83, purchaseDate: '2024-03-15', priceUpdatedAt: '2026-12-18T21:00:00.000Z',
    ...over,
  };
}

function input(over: Partial<ExportInput> = {}): ExportInput {
  return { portfolioName: 'Fidelity', holdings: [], cashAmount: 0, performanceHistory: {}, tickerMeta: {}, ...over };
}

function rows(csv: string): string[][] {
  return csv.trim().split('\r\n').map((l) => l.split(','));
}

const HEADER = [
  'portfolio_name', 'symbol', 'name', 'asset_type', 'sector', 'quantity', 'avg_cost_per_share_usd',
  'current_price_usd', 'cost_basis_usd', 'market_value_usd', 'unrealized_gain_loss_usd',
  'unrealized_return_pct', 'allocation_pct', 'sector_allocation_pct', 'today_change_usd',
  'today_change_pct', 'return_5d_pct', 'return_30d_pct', 'return_90d_pct', 'market_cap_usd',
  'first_purchase_date', 'price_as_of',
];

describe('buildPortfolioCsv', () => {
  test('header is the agreed column list; a single portfolio has no per-portfolio columns', () => {
    expect(rows(buildPortfolioCsv(input()))[0]).toEqual(HEADER);
  });

  test('always ends with a CASH row carrying only its value and share of the total', () => {
    const csv = buildPortfolioCsv(input({ holdings: [holding({ symbol: 'AAA', currentValue: 750 })], cashAmount: 250 }));
    const cash = rows(csv).at(-1)!;
    expect(cash[1]).toBe('CASH');
    expect(cash[3]).toBe('Cash');
    expect(cash[9]).toBe('250');
    expect(cash[12]).toBe('25.00'); // 250 / (750 + 250)
    expect(cash[5]).toBe(''); // quantity blank
  });

  test('values are whole dollars, prices and percentages two decimals', () => {
    const csv = buildPortfolioCsv(input({
      holdings: [holding({ symbol: 'AAA', purchasePrice: 99.456, currentPrice: 150.126, costBasis: 994.56, currentValue: 1500.5, gainLoss: 505.94, todayChangeDollar: 0.4 })],
    }));
    const r = rows(csv)[1];
    expect(r[6]).toBe('99.46'); // avg cost per share
    expect(r[7]).toBe('150.13'); // current price, 2dp
    expect(r[8]).toBe('995'); // cost basis, whole dollars
    expect(r[9]).toBe('1501'); // market value
    expect(r[10]).toBe('506'); // gain/loss
    expect(r[14]).toBe('0'); // a $0.40 move rounds to 0 dollars
    expect(r[15]).toBe('0.83'); // pct keeps its decimals
  });

  test('quantity keeps fractions but drops trailing zeros', () => {
    const csv = buildPortfolioCsv(input({ holdings: [holding({ symbol: 'AAA', quantity: 2.5 }), holding({ symbol: 'BBB', quantity: 0.123456789 }), holding({ symbol: 'CCC', quantity: 7 })] }));
    const qty = Object.fromEntries(rows(csv).slice(1, 4).map((r) => [r[1], r[5]]));
    expect(qty).toEqual({ AAA: '2.5', BBB: '0.123457', CCC: '7' });
  });

  test('rows are sorted by market value, largest first, with symbol as the tiebreak', () => {
    const csv = buildPortfolioCsv(input({
      holdings: [holding({ symbol: 'SMALL', currentValue: 10 }), holding({ symbol: 'ZZZ', currentValue: 500 }), holding({ symbol: 'AAA', currentValue: 500 })],
    }));
    expect(rows(csv).slice(1, 4).map((r) => r[1])).toEqual(['AAA', 'ZZZ', 'SMALL']);
  });

  test('allocation is measured against holdings plus cash; sector allocation sums the sector', () => {
    const csv = buildPortfolioCsv(input({
      holdings: [
        holding({ symbol: 'AAA', sector: 'Tech', currentValue: 400 }),
        holding({ symbol: 'BBB', sector: 'Tech', currentValue: 100 }),
        holding({ symbol: 'CCC', sector: 'Energy', currentValue: 300 }),
      ],
      cashAmount: 200,
    }));
    const byS = Object.fromEntries(rows(csv).slice(1, 4).map((r) => [r[1], r]));
    expect(byS.AAA[12]).toBe('40.00');
    expect(byS.AAA[13]).toBe('50.00'); // Tech = 500 of 1000
    expect(byS.BBB[13]).toBe('50.00');
    expect(byS.CCC[13]).toBe('30.00');
  });

  test('asset_type: Crypto by sector or pair suffix, ETF from m_tickers, otherwise Stock', () => {
    const csv = buildPortfolioCsv(input({
      holdings: [
        holding({ symbol: 'BTC', sector: 'Crypto', currentValue: 5 }),
        holding({ symbol: 'ETHUSD', sector: null, currentValue: 4 }),
        holding({ symbol: 'SPY', currentValue: 3 }),
        holding({ symbol: 'AAPL', currentValue: 2 }),
      ],
      tickerMeta: { SPY: { marketCap: null, isEtf: true } },
    }));
    const t = Object.fromEntries(rows(csv).slice(1, 5).map((r) => [r[1], r[3]]));
    expect(t).toEqual({ BTC: 'Crypto', ETHUSD: 'Crypto', SPY: 'ETF', AAPL: 'Stock' });
  });

  test('trailing returns come from the last cached close, and are blank without enough history', () => {
    const hist = Array.from({ length: 100 }, (_, i) => ({ date: `d${i}`, close: 200 - i })); // newest first: 200, 199, ...
    const csv = buildPortfolioCsv(input({
      holdings: [holding({ symbol: 'AAA', currentValue: 9 }), holding({ symbol: 'NOHIST', currentValue: 8 })],
      performanceHistory: { AAA: hist },
    }));
    const a = rows(csv)[1];
    expect(a[16]).toBe(((200 - 195) / 195 * 100).toFixed(2)); // 5D
    expect(a[17]).toBe(((200 - 170) / 170 * 100).toFixed(2)); // 30D
    expect(a[18]).toBe(((200 - 110) / 110 * 100).toFixed(2)); // 90D
    const none = rows(csv)[2];
    expect(none.slice(16, 19)).toEqual(['', '', '']);
  });

  test('a history shorter than the window leaves only that window blank', () => {
    const hist = Array.from({ length: 20 }, (_, i) => ({ date: `d${i}`, close: 100 - i }));
    const r = rows(buildPortfolioCsv(input({ holdings: [holding({ symbol: 'AAA' })], performanceHistory: { AAA: hist } })))[1];
    expect(r[16]).not.toBe('');
    expect(r[17]).toBe('');
    expect(r[18]).toBe('');
  });

  test('market cap, dates and timestamps; unknowns are blank, never "N/A"', () => {
    const csv = buildPortfolioCsv(input({
      holdings: [
        holding({ symbol: 'AAA', purchaseDate: new Date('2024-03-15T00:00:00Z'), priceUpdatedAt: new Date('2026-12-18T21:00:00Z'), currentValue: 9 }),
        holding({ symbol: 'BBB', purchaseDate: null, priceUpdatedAt: null, todayChangeDollar: null, todayChangePercent: null, currentValue: 8 }),
      ],
      tickerMeta: { AAA: { marketCap: 2_950_000_000_000.4, isEtf: false } },
    }));
    const [a, b] = rows(csv).slice(1, 3);
    expect(a[19]).toBe('2950000000000');
    expect(a[20]).toBe('2024-03-15');
    expect(a[21]).toBe('2026-12-18T21:00:00.000Z');
    expect(b.slice(14, 16)).toEqual(['', '']);
    expect(b[19]).toBe('');
    expect(b[20]).toBe('');
    expect(b[21]).toBe('');
    expect(csv).not.toMatch(/N\/A|null|undefined|NaN/);
  });

  test('text with commas or quotes is quoted; a leading formula character is defused', () => {
    const csv = buildPortfolioCsv(input({
      portfolioName: 'Roth, "Main"',
      holdings: [holding({ symbol: 'AAA', name: '=HYPERLINK("x")' }), holding({ symbol: 'BBB', name: 'Acme, Inc.', currentValue: 1 })],
    }));
    expect(csv).toContain('"Roth, ""Main"""');
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"Acme, Inc."');
  });

  test('an empty portfolio still yields a header and a CASH row', () => {
    const r = rows(buildPortfolioCsv(input({ cashAmount: 0 })));
    expect(r).toHaveLength(2);
    expect(r[1][1]).toBe('CASH');
    expect(r[1][12]).toBe(''); // no total, so no percentage
  });

  test('"All Portfolio": one in_<name> column per included portfolio, Y where held, blank elsewhere, CASH blank', () => {
    const csv = buildPortfolioCsv(input({
      portfolioName: 'All Portfolio',
      holdings: [
        holding({ symbol: 'AAA', currentValue: 9, heldIn: [{ portfolioId: '1' }, { portfolioId: '2' }] }),
        holding({ symbol: 'BBB', currentValue: 8, heldIn: [{ portfolioId: '2' }] }),
      ],
      cashAmount: 5,
      portfolioColumns: [{ id: '1', name: 'Fidelity' }, { id: '2', name: 'Roth, IRA' }],
    }));
    const lines = csv.trim().split('\r\n');
    expect(lines[0].endsWith(',in_Fidelity,"in_Roth, IRA"')).toBe(true);
    expect(lines[1].endsWith(',Y,Y')).toBe(true);
    expect(lines[2].endsWith(',,Y')).toBe(true);
    expect(lines[3].endsWith(',,')).toBe(true); // CASH row
    expect(csv).not.toContain('held_in');
  });
});

describe('exportFilename', () => {
  test('is header-safe and dated', () => {
    expect(exportFilename('Fidelity-Legacy', new Date('2026-12-20T10:00:00Z'))).toBe('Fidelity-Legacy_2026-12-20.csv');
    expect(exportFilename('Roth / "IRA"', new Date('2026-12-20T10:00:00Z'))).toBe('Roth_IRA_2026-12-20.csv');
    expect(exportFilename('***', new Date('2026-12-20T10:00:00Z'))).toBe('portfolio_2026-12-20.csv');
  });
});
