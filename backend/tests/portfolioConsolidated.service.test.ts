jest.mock('../src/db/pool', () => ({ pool: { query: jest.fn(), connect: jest.fn() } }));
jest.mock('../src/services/configProperty.service', () => ({ getConfigInt: jest.fn().mockResolvedValue(0) }));
jest.mock('../src/services/marketData.service');
jest.mock('../src/services/userSubscription.service', () => ({
  ...jest.requireActual('../src/services/userSubscription.service'),
  getDecryptedKey: jest.fn(),
}));
jest.mock('../src/services/portfolioTemplate.service');
jest.mock('../src/services/flexQuota.service');

import { pool } from '../src/db/pool';
import * as marketData from '../src/services/marketData.service';
import * as userSubscription from '../src/services/userSubscription.service';
import { getConfigInt } from '../src/services/configProperty.service';
import { getConsolidatedPortfolio, refreshConsolidatedPrices } from '../src/services/portfolio.service';

const mockGetConfigInt = getConfigInt as jest.Mock;
const mockQuery = pool.query as unknown as jest.Mock;
const mockGetQuotes = marketData.getQuotes as jest.Mock;
const mockGetHistorical = marketData.getHistorical as jest.Mock;
const mockGetDecryptedKey = userSubscription.getDecryptedKey as jest.Mock;

const PORTFOLIO_ROWS = [
  { id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1', upload_template_id: null, flex_template_status: null, status: 'Active' },
  { id: '2', name: 'Empower', broker: null, created_at: 't2', updated_at: 't2', upload_template_id: '9', flex_template_status: 'Flex', status: 'Active' },
];

function holding(portfolioId: string, symbol: string, quantity: string, price: string, updatedAt: string | null) {
  const cost = String(parseFloat(quantity) * 100);
  return {
    portfolio_id: portfolioId, id: `h-${portfolioId}-${symbol}`, symbol, name: symbol, quantity, purchase_price: '100',
    current_price: price, sector: 'Tech', purchase_date: null, cost_basis: cost,
    current_value: String(parseFloat(quantity) * parseFloat(price)), gain_loss: '0', return_pct: '0',
    allocation_pct: null, price_updated_at: updatedAt, today_change_dollar: null, today_change_percent: null,
  };
}

beforeEach(() => {
  mockQuery.mockReset();
  mockGetQuotes.mockReset();
  mockGetHistorical.mockReset();
  mockGetHistorical.mockResolvedValue({ bars: [], realCalls: 1 });
  mockGetDecryptedKey.mockReset();
  mockGetDecryptedKey.mockResolvedValue('fake-fmp-key');
});

describe('getConsolidatedPortfolio', () => {
  test('reports the ALL-view chart threshold from Config Properties (not the individual one)', async () => {
    mockGetConfigInt.mockImplementation(async (key: string) => (key === 'portfolio_chart_min_stock_value_all' ? 500 : 99));
    mockQuery
      .mockResolvedValueOnce({ rows: PORTFOLIO_ROWS })
      .mockResolvedValueOnce({ rows: [holding('1', 'ITB', '45', '100', null)] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const result = await getConsolidatedPortfolio('user-1');
    expect(result.chartMinStockValue).toBe(500);
    mockGetConfigInt.mockReset();
    mockGetConfigInt.mockResolvedValue(0);
  });

  test('an empty selection reports a 0 threshold', async () => {
    mockQuery.mockResolvedValueOnce({ rows: PORTFOLIO_ROWS });
    const result = await getConsolidatedPortfolio('user-1', ['nope']);
    expect(result.chartMinStockValue).toBe(0);
  });

  test('merges holdings across portfolios, sums cash, and reports which portfolios were included', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: PORTFOLIO_ROWS }) // listPortfolios
      .mockResolvedValueOnce({ rows: [holding('1', 'ITB', '45', '100', '2026-11-20T10:00:00Z'), holding('2', 'ITB', '90', '100', '2026-11-20T10:00:00Z'), holding('2', 'NFLX', '25', '50', null)] })
      .mockResolvedValueOnce({ rows: [{ amount: '7470' }, { amount: '47' }] }) // cash
      .mockResolvedValueOnce({ rows: [] }); // cached performance history

    const result = await getConsolidatedPortfolio('user-1');

    const itb = result.holdings.find((h) => h.symbol === 'ITB')!;
    expect(itb.quantity).toBe(135);
    expect(itb.heldIn.map((x) => x.portfolioName)).toEqual(['Empower', 'Fidelity']);
    expect(result.holdings).toHaveLength(2);
    expect(result.cashAmount).toBe(7517);
    expect(result.totalHoldingsValue).toBe(135 * 100 + 25 * 50);
    expect(result.totalPortfolioValue).toBe(135 * 100 + 25 * 50 + 7517);
    expect(result.includedPortfolios.map((p) => p.id)).toEqual(['1', '2']);
    expect(result.id).toBe('consolidated');
  });

  test('only reads Active portfolios (ACTIVE_ONLY) and scopes the holdings read to the ids it resolved', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: PORTFOLIO_ROWS })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    await getConsolidatedPortfolio('user-1');

    const [portfolioSql, portfolioParams] = mockQuery.mock.calls[0];
    expect(portfolioSql).toContain("status = 'Active'");
    expect(portfolioParams).toEqual(['user-1']);
    const [, holdingsParams] = mockQuery.mock.calls[1];
    expect(holdingsParams).toEqual([['1', '2']]);
  });

  test('ids are only ever INTERSECTED with what the caller owns - a foreign id is ignored', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: PORTFOLIO_ROWS })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await getConsolidatedPortfolio('user-1', ['2', '999']);

    expect(result.includedPortfolios.map((p) => p.id)).toEqual(['2']);
    expect(mockQuery.mock.calls[1][1]).toEqual([['2']]);
  });

  test('an empty selection returns an empty view without touching holdings or cash', async () => {
    mockQuery.mockResolvedValueOnce({ rows: PORTFOLIO_ROWS });

    const result = await getConsolidatedPortfolio('user-1', []);

    expect(result.holdings).toEqual([]);
    expect(result.cashAmount).toBe(0);
    expect(result.includedPortfolios).toEqual([]);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('flags a possible duplicate when two included portfolios hold the same quantities', async () => {
    const symbols = ['AAA', 'BBB', 'CCC', 'DDD'];
    mockQuery
      .mockResolvedValueOnce({ rows: PORTFOLIO_ROWS })
      .mockResolvedValueOnce({ rows: symbols.flatMap((s) => [holding('1', s, '10', '100', null), holding('2', s, '10', '100', null)]) })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await getConsolidatedPortfolio('user-1');

    expect(result.possibleDuplicates).toHaveLength(1);
    expect(result.possibleDuplicates[0].portfolioNames).toEqual(['Fidelity', 'Empower']);
  });
});

describe('refreshConsolidatedPrices', () => {
  test('refreshes every included portfolio and sums the real FMP call counts', async () => {
    mockQuery.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes('FROM tx_portfolios WHERE user_id')) return Promise.resolve({ rows: PORTFOLIO_ROWS });
      if (sql.includes('SELECT id FROM tx_portfolios')) return Promise.resolve({ rows: [{ id: params[0] }] });
      if (sql.includes('FROM tx_holdings h')) {
        const portfolioId = String(params[0]);
        return Promise.resolve({ rows: [{ ...holding(portfolioId, 'AAPL', '10', '100', null) }] });
      }
      if (sql.includes('UPDATE tx_holdings')) return Promise.resolve({ rows: [{ price_updated_at: '2026-11-27T00:00:00Z' }] });
      return Promise.resolve({ rows: [] });
    });
    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 1, changePercent: 1, name: 'Apple' } }, realCalls: 1 });
    mockGetHistorical.mockResolvedValue({ bars: [{ date: '2026-11-20', close: 149, low: 148 }], realCalls: 1 });

    const result = await refreshConsolidatedPrices('user-1');

    expect(result.refreshedCount).toBe(2);
    expect(result.failedCount).toBe(0);
    expect(result.fmpQuoteCallCount).toBe(2); // 1 per portfolio's own getQuotes()
    expect(result.fmpHistoricalCallCount).toBe(2);
    expect(result.performanceHistory.AAPL).toEqual([{ date: '2026-11-20', close: 149, low: 148 }]);
  });

  test('with no included portfolios it does nothing and costs nothing', async () => {
    mockQuery.mockResolvedValueOnce({ rows: PORTFOLIO_ROWS });

    const result = await refreshConsolidatedPrices('user-1', []);

    expect(result).toEqual({ performanceHistory: {}, fmpQuoteCallCount: 0, fmpHistoricalCallCount: 0, refreshedCount: 0, failedCount: 0, failures: [], symbolsAttempted: 0 });
    expect(mockGetQuotes).not.toHaveBeenCalled();
  });

  test('rethrows the first error when EVERY portfolio fails (so the controller can map a missing key to 503)', async () => {
    class KeyErr extends Error {}
    mockGetDecryptedKey.mockRejectedValue(new KeyErr('No fmp API key on file.'));
    mockQuery.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes('FROM tx_portfolios WHERE user_id')) return Promise.resolve({ rows: PORTFOLIO_ROWS });
      if (sql.includes('SELECT id FROM tx_portfolios')) return Promise.resolve({ rows: [{ id: params[0] }] });
      if (sql.includes('FROM tx_holdings h')) return Promise.resolve({ rows: [holding(String(params[0]), 'AAPL', '10', '100', null)] });
      return Promise.resolve({ rows: [] });
    });

    await expect(refreshConsolidatedPrices('user-1')).rejects.toThrow('No fmp API key on file.');
  });

  test('one portfolio failing does not sink the others - it is counted, not thrown', async () => {
    let refreshCall = 0;
    mockQuery.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes('FROM tx_portfolios WHERE user_id')) return Promise.resolve({ rows: PORTFOLIO_ROWS });
      if (sql.includes('SELECT id FROM tx_portfolios')) {
        // Second portfolio is no longer found (e.g. soft-deleted mid-refresh) -> PortfolioNotFoundError.
        refreshCall++;
        return Promise.resolve({ rows: refreshCall === 1 ? [{ id: params[0] }] : [] });
      }
      if (sql.includes('FROM tx_holdings h')) return Promise.resolve({ rows: [holding(String(params[0]), 'AAPL', '10', '100', null)] });
      if (sql.includes('UPDATE tx_holdings')) return Promise.resolve({ rows: [{ price_updated_at: '2026-11-27T00:00:00Z' }] });
      return Promise.resolve({ rows: [] });
    });
    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 1, changePercent: 1, name: 'Apple' } }, realCalls: 1 });

    const result = await refreshConsolidatedPrices('user-1');

    expect(result.refreshedCount).toBe(1);
    expect(result.failedCount).toBe(1);
  });
});
