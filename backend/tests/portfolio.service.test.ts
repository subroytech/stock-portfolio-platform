jest.mock('../src/db/pool', () => ({ pool: { query: jest.fn(), connect: jest.fn() } }));
jest.mock('../src/services/configProperty.service', () => ({ getConfigInt: jest.fn().mockResolvedValue(0) }));
jest.mock('../src/services/marketData.service');
// Partial mock (keeps the real MissingUserApiKeyError class, so `instanceof`
// checks in tests below are against the real thing, not an automocked
// stand-in) — only getDecryptedKey itself is replaced.
jest.mock('../src/services/userSubscription.service', () => ({
  ...jest.requireActual('../src/services/userSubscription.service'),
  getDecryptedKey: jest.fn(),
}));
// Partial mock (keeps the real error classes) - only the two calls
// createPortfolioFlex/saveFlexTemplate/changeFlexTemplate actually make into this module are
// replaced, so these tests exercise portfolio.service.ts's own orchestration logic without
// also re-testing portfolioTemplate.service.ts's own SQL (already covered in its own test file).
jest.mock('../src/services/portfolioTemplate.service', () => ({
  ...jest.requireActual('../src/services/portfolioTemplate.service'),
  getTemplateParseConfig: jest.fn(),
  createTemplate: jest.fn(),
}));
// Flex Portfolio Quota Limits (Phase 4) - createPortfolioFlex() now calls flexQuota's
// resolver. Mocked (same precedent as portfolioTemplate.service.test.ts) so these pre-existing
// tests don't need to know about Config Properties/users-override internals.
jest.mock('../src/services/flexQuota.service');

import { pool } from '../src/db/pool';
import { getConfigInt } from '../src/services/configProperty.service';
import * as marketData from '../src/services/marketData.service';
import * as userSubscription from '../src/services/userSubscription.service';
import * as portfolioTemplateService from '../src/services/portfolioTemplate.service';
import * as flexQuota from '../src/services/flexQuota.service';
import {
  listPortfolios, createPortfolio, getPortfolio, updatePortfolio, deletePortfolio,
  listBoundPortfolios, deleteBoundPortfolio, softDeleteBoundPortfolio, listUnattachedFlexPortfolios, deleteUnattachedFlexPortfolio,
  importHoldings, refreshPrices, createPortfolioFlex, saveFlexTemplate, changeFlexTemplate, countFlexPortfolios,
  listTransactionHistory,
  PortfolioNotFoundError, PortfolioNameConflictError, PortfolioStatusError, FlexTemplateStateError, PortfolioQuotaExceededError,
} from '../src/services/portfolio.service';
import { ParseResult, HoldingEntry } from '../src/services/parser.service';
import { TemplateSampleTooLargeError, MAX_TEMPLATE_SAMPLE_LINES } from '../src/services/flexParser.service';

const mockQuery = pool.query as unknown as jest.Mock;
const mockConnect = pool.connect as unknown as jest.Mock;
const mockGetQuotes = marketData.getQuotes as jest.Mock;
const mockGetHistorical = marketData.getHistorical as jest.Mock;
const mockGetDecryptedKey = userSubscription.getDecryptedKey as jest.Mock;
const mockGetTemplateParseConfig = portfolioTemplateService.getTemplateParseConfig as jest.Mock;
const mockCreateTemplate = portfolioTemplateService.createTemplate as jest.Mock;
const mockGetEffectivePortfolioLimit = flexQuota.getEffectivePortfolioLimit as jest.Mock;

beforeEach(() => {
  mockQuery.mockReset();
  mockConnect.mockReset();
  mockGetQuotes.mockReset();
  mockGetHistorical.mockReset();
  mockGetHistorical.mockResolvedValue({ bars: [], realCalls: 1 }); // refreshPrices now also fetches history in parallel - most tests here don't care about it
  mockGetDecryptedKey.mockReset();
  mockGetDecryptedKey.mockResolvedValue('fake-fmp-key'); // refreshPrices tests: real key resolution isn't under test here
  mockGetTemplateParseConfig.mockReset();
  mockCreateTemplate.mockReset();
  mockGetEffectivePortfolioLimit.mockReset().mockResolvedValue(999);
});

describe('listPortfolios', () => {
  test('maps DB rows to camelCase', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: '1', name: 'Fidelity', broker: 'Fidelity', created_at: 't1', updated_at: 't2' }] });
    const result = await listPortfolios('user-1');
    expect(result).toEqual([{ id: '1', name: 'Fidelity', broker: 'Fidelity', createdAt: 't1', updatedAt: 't2' }]);
  });
});

describe('createPortfolio', () => {
  test('inserts and returns the new portfolio', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] });
    const result = await createPortfolio('user-1', 'Fidelity', null);
    expect(result.name).toBe('Fidelity');
  });

  test('translates a unique violation (code 23505) into PortfolioNameConflictError', async () => {
    mockQuery.mockRejectedValue({ code: '23505' });
    await expect(createPortfolio('user-1', 'Fidelity', null)).rejects.toBeInstanceOf(PortfolioNameConflictError);
  });
});

describe('getPortfolio', () => {
  test('returns null when not found or not owned', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await getPortfolio('user-1', 'nope')).toBeNull();
  });

  test('returns the INDIVIDUAL chart threshold from Config Properties', async () => {
    (getConfigInt as jest.Mock).mockImplementation(async (key: string) => (key === 'portfolio_chart_min_stock_value_individual' ? 100 : 7));
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const result = await getPortfolio('user-1', '1');
    expect(result?.chartMinStockValue).toBe(100);
    (getConfigInt as jest.Mock).mockReset();
    (getConfigInt as jest.Mock).mockResolvedValue(0);
  });

  test('returns full detail with computed aggregates', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '120',
          sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1200', gain_loss: '200',
          return_pct: '20', allocation_pct: null, price_updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ amount: '500' }] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await getPortfolio('user-1', '1');
    expect(result?.totalHoldingsValue).toBe(1200);
    expect(result?.totalCostBasis).toBe(1000);
    expect(result?.totalGainLoss).toBe(200);
    expect(result?.cashAmount).toBe(500);
    expect(result?.totalPortfolioValue).toBe(1700);
  });

  test('returns todayChangeDollar/todayChangePercent from tx_holdings (DB-persisted, not just the refresh-prices mutation response)', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '120',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1200', gain_loss: '200',
            return_pct: '20', allocation_pct: null, price_updated_at: '2026-07-20T10:00:00Z',
            today_change_dollar: '15.5', today_change_percent: '1.25',
          },
          {
            id: 'h2', symbol: 'MSFT', name: 'Microsoft', quantity: '5', purchase_price: '200', current_price: '200',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
            return_pct: '0', allocation_pct: null, price_updated_at: null,
            today_change_dollar: null, today_change_percent: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });

    const result = await getPortfolio('user-1', '1');
    const aapl = result?.holdings.find((h) => h.symbol === 'AAPL');
    const msft = result?.holdings.find((h) => h.symbol === 'MSFT');
    expect(aapl?.todayChangeDollar).toBe(15.5);
    expect(aapl?.todayChangePercent).toBe(1.25);
    expect(msft?.todayChangeDollar).toBeNull(); // never refreshed
    expect(msft?.todayChangePercent).toBeNull();
  });

  test('cashAmount defaults to 0 when there is no cash_positions row', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const result = await getPortfolio('user-1', '1');
    expect(result?.cashAmount).toBe(0);
  });

  // Cached trailing history for the Performance views' initial load: read-only from the shared
  // daily cache, trimmed to 130 bars with date+close only, crypto excluded like refreshPrices().
  test('performanceHistory comes from the shared daily cache (read-only), trimmed to 130 bars, skipping crypto', async () => {
    const bars = Array.from({ length: 200 }, (_, i) => ({ date: `2026-01-${String(i + 1).padStart(3, '0')}`, close: 100 + i, volume: 999 }));
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '120',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1200', gain_loss: '200',
            return_pct: '20', allocation_pct: null, price_updated_at: null,
          },
          {
            id: 'h2', symbol: 'BTC', name: 'Bitcoin', quantity: '1', purchase_price: '50', current_price: '60',
            sector: 'Crypto', purchase_date: null, cost_basis: '50', current_value: '60', gain_loss: '10',
            return_pct: '20', allocation_pct: null, price_updated_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ symbol: 'AAPL', api_result: bars }] });

    const result = await getPortfolio('user-1', '1');

    expect(result?.performanceHistory.AAPL).toHaveLength(130);
    expect(result?.performanceHistory.AAPL[0]).toEqual({ date: bars[0].date, close: bars[0].close });
    expect(result?.performanceHistory.BTC).toBeUndefined();

    const [cacheSql, cacheParams] = mockQuery.mock.calls[3];
    expect(cacheSql).toMatch(/m_fmp_daily_cache/);
    expect(cacheSql).toMatch(/api_name = 'historical-price-eod'/);
    expect(cacheParams).toEqual([['AAPL']]); // crypto never queried
  });

  test('performanceHistory also accepts the wrapped { historical: [...] } cache shape', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'MSFT', name: 'Microsoft', quantity: '5', purchase_price: '200', current_price: '200',
          sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
          return_pct: '0', allocation_pct: null, price_updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ symbol: 'MSFT', api_result: { historical: [{ date: '2026-11-13', close: '410.5' }] } }] });

    const result = await getPortfolio('user-1', '1');
    expect(result?.performanceHistory.MSFT).toEqual([{ date: '2026-11-13', close: 410.5 }]);
  });

  // 2026-11-06: holdings' sector is now a live LEFT JOIN against m_tickers (the documented
  // "single source of truth" for ticker name/sector), falling back to tx_holdings' own frozen
  // snapshot - NULLIF(t.sector, 'Unknown') is required, not plain COALESCE, so an unenriched
  // m_tickers row (still holding the literal 'Unknown' placeholder) doesn't wrongly win over a
  // real value already sitting in tx_holdings.sector.
  test('the holdings query joins m_tickers for a live sector, treating its own \'Unknown\' placeholder as equivalent to NULL', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    await getPortfolio('user-1', '1');
    const [holdingsSql] = mockQuery.mock.calls[1];
    expect(holdingsSql).toMatch(/LEFT JOIN m_tickers/);
    expect(holdingsSql).toMatch(/NULLIF\(t\.sector, 'Unknown'\)/);
  });
});

describe('listTransactionHistory', () => {
  test('returns null when not found or not owned', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    expect(await listTransactionHistory('user-1', 'nope')).toBeNull();
  });

  test('maps rows to camelCase, parsing decimal strings to numbers, and includes the ticker name from m_tickers', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] }) // ownership check
      .mockResolvedValueOnce({
        rows: [{
          id: '10', symbol: 'AAPL', ticker_name: 'Apple Inc.', action_type: 'BUY', quantity_delta: '5.5', price: '150.25',
          action_date_time: '2026-07-14T01:00:24.651Z',
        }],
      });
    const result = await listTransactionHistory('user-1', '1');
    expect(result).toEqual([{
      id: '10', symbol: 'AAPL', name: 'Apple Inc.', actionType: 'BUY', quantityDelta: 5.5, price: 150.25,
      actionDateTime: '2026-07-14T01:00:24.651Z',
    }]);
  });

  // A symbol fully sold off is gone from tx_holdings by a later import, but its m_tickers row
  // (if one was ever enriched) still has a real name - m_tickers.name itself can also be null
  // for a symbol nobody's ever enriched, which this covers too (LEFT JOIN, not INNER).
  test('name is null when m_tickers has no row (or no name) for the symbol', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: '10', symbol: 'ZZZ', ticker_name: null, action_type: 'SELL', quantity_delta: '2', price: '10',
          action_date_time: '2026-07-14T01:00:24.651Z',
        }],
      });
    const result = await listTransactionHistory('user-1', '1');
    expect(result?.[0].name).toBeNull();
  });

  test('scopes the query by portfolio_id, ordered newest-first, joined against m_tickers', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: '1' }] }).mockResolvedValueOnce({ rows: [] });
    await listTransactionHistory('user-1', '1');
    const [sql, params] = mockQuery.mock.calls[1];
    expect(sql).toContain('WHERE h.portfolio_id = $1');
    expect(sql).toContain('ORDER BY h.action_date_time DESC');
    expect(sql).toContain('LEFT JOIN m_tickers');
    expect(params).toEqual(['1']);
  });
});

describe('updatePortfolio', () => {
  test('returns null when not found or not owned', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect(await updatePortfolio('user-1', 'nope', { name: 'New Name' })).toBeNull();
  });

  test('translates a unique violation into PortfolioNameConflictError', async () => {
    mockQuery.mockRejectedValue({ code: '23505' });
    await expect(updatePortfolio('user-1', '1', { name: 'Taken' })).rejects.toBeInstanceOf(PortfolioNameConflictError);
  });
});

describe('deletePortfolio', () => {
  test('returns true when a row was deleted', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: '1' }] });
    expect(await deletePortfolio('user-1', '1')).toBe(true);
  });

  test('returns false when nothing matched', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect(await deletePortfolio('user-1', '1')).toBe(false);
  });
});

describe('listBoundPortfolios', () => {
  test('maps DB rows including the joined owner email', async () => {
    mockQuery.mockResolvedValue({
      rows: [{ id: 'p1', name: 'Charles-Schwab', owner_email: 'a@b.com', created_at: 't1', updated_at: 't2', status: 'Active', holdings_count: '3', market_value: '1250.5' }],
    });
    const result = await listBoundPortfolios('template-1');
    expect(result).toEqual([{
      id: 'p1', name: 'Charles-Schwab', ownerEmail: 'a@b.com', createdAt: 't1', updatedAt: 't2',
      status: 'Active', holdingsCount: 3, marketValue: 1250.5,
    }]);
  });

  test('returns an empty array when nothing is bound', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect(await listBoundPortfolios('template-1')).toEqual([]);
  });
});

describe('deleteBoundPortfolio', () => {
  test('permanently deletes a Soft-Delete portfolio bound to that template', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ status: 'Soft-Delete' }] })
      .mockResolvedValueOnce({ rows: [{ id: 'p1' }] });
    expect(await deleteBoundPortfolio('template-1', 'p1')).toBe(true);
    expect(mockQuery.mock.calls[1][0]).toMatch(/AND status = 'Soft-Delete'/);
  });

  test('refuses to permanently delete an Active bound portfolio, without issuing a DELETE', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ status: 'Active' }] });
    await expect(deleteBoundPortfolio('template-1', 'p1')).rejects.toBeInstanceOf(PortfolioStatusError);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('soft-deletes only an Active portfolio bound to that template', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'p1' }] });
    expect(await softDeleteBoundPortfolio('template-1', 'p1')).toBe(true);
    expect(mockQuery.mock.calls[0][0]).toMatch(/SET status = 'Soft-Delete'/);
    expect(mockQuery.mock.calls[0][0]).toMatch(/AND status = 'Active'/);
  });

  // Proves the scoping guard: a portfolio bound to a DIFFERENT template (or not found at all)
  // never matches the WHERE clause's upload_template_id check, so nothing is deleted - this is
  // what keeps this from becoming a general delete-any-portfolio-by-id capability.
  test('returns false when the portfolio is bound to a different template (or does not exist)', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect(await deleteBoundPortfolio('template-1', 'p1')).toBe(false);
  });
});

describe('listUnattachedFlexPortfolios', () => {
  test('maps rows including holdings count/cash amount, coerced from strings', async () => {
    mockQuery.mockResolvedValue({
      rows: [{
        id: 'p1', name: 'Abandoned Mapping', owner_email: 'a@b.com', created_at: 't1',
        holdings_count: '3', cash_amount: '125.50',
      }],
    });
    const result = await listUnattachedFlexPortfolios();
    expect(result).toEqual([{
      id: 'p1', name: 'Abandoned Mapping', ownerEmail: 'a@b.com', createdAt: 't1',
      holdingsCount: 3, cashAmount: 125.5,
    }]);
  });

  test('returns an empty array when none are unattached', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect(await listUnattachedFlexPortfolios()).toEqual([]);
  });
});

describe('deleteUnattachedFlexPortfolio', () => {
  test('returns true when the portfolio is genuinely stuck in Flex-Err', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: 'p1' }] });
    expect(await deleteUnattachedFlexPortfolio('p1')).toBe(true);
  });

  // Proves the scoping guard: a resolved ('Flex') portfolio or a nonexistent id never matches
  // the WHERE clause's flex_template_status check, so nothing is deleted.
  test('returns false when the portfolio is already resolved (or does not exist)', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    expect(await deleteUnattachedFlexPortfolio('p1')).toBe(false);
  });
});

// --- importHoldings: the diff/action-hist logic is the highest-value surface here ---

interface MockClientOptions {
  ownerFound?: boolean;
  existingHoldings?: { symbol: string; quantity: string; current_price: string }[];
  uploadId?: string;
}

function makeMockClient({ ownerFound = true, existingHoldings = [], uploadId = 'upload-1' }: MockClientOptions = {}) {
  const query = jest.fn((sql: string) => {
    if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) return Promise.resolve({});
    if (sql.includes('SELECT id FROM tx_portfolios')) return Promise.resolve({ rows: ownerFound ? [{ id: 'portfolio-1' }] : [] });
    if (sql.includes('SELECT symbol, quantity, current_price FROM tx_holdings')) return Promise.resolve({ rows: existingHoldings });
    if (sql.startsWith('DELETE FROM tx_holdings')) return Promise.resolve({});
    if (sql.startsWith('INSERT INTO tx_holdings')) return Promise.resolve({});
    if (sql.startsWith('INSERT INTO tx_cash_positions')) return Promise.resolve({});
    if (sql.startsWith('INSERT INTO tx_uploads')) return Promise.resolve({ rows: [{ id: uploadId }] });
    if (sql.startsWith('INSERT INTO tx_portfolio_action_hist')) return Promise.resolve({});
    return Promise.resolve({ rows: [] });
  });
  return { query, release: jest.fn() };
}

function holding(overrides: Partial<HoldingEntry> = {}): HoldingEntry {
  return {
    symbol: 'AAPL', name: 'Apple', quantity: 10, purchasePrice: 150, currentPrice: 150,
    sector: 'Tech', purchaseDate: '', costBasis: 1500, currentValue: 1500, gainLoss: 0, returnPct: 0,
    ...overrides,
  };
}

function parseResult(data: HoldingEntry[], cashAmount = 0): ParseResult {
  return { data, errors: [], cashAmount };
}

function actionHistCall(client: { query: jest.Mock }) {
  return client.query.mock.calls.find((c: unknown[]) => (c[0] as string).startsWith('INSERT INTO tx_portfolio_action_hist'));
}

function tickerInsertCall(client: { query: jest.Mock }) {
  return client.query.mock.calls.find((c: unknown[]) => (c[0] as string).startsWith('INSERT INTO m_tickers'));
}

describe('importHoldings', () => {
  test('throws PortfolioNotFoundError and rolls back when not owned', async () => {
    const client = makeMockClient({ ownerFound: false });
    mockConnect.mockResolvedValue(client);
    await expect(importHoldings('user-1', 'portfolio-1', parseResult([]), 'f.csv', 'csv')).rejects.toBeInstanceOf(PortfolioNotFoundError);
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
    expect(client.release).toHaveBeenCalled();
  });

  test('a brand-new symbol produces a BUY action row at the imported price', async () => {
    const client = makeMockClient({ existingHoldings: [] });
    mockConnect.mockResolvedValue(client);
    const result = await importHoldings('user-1', 'portfolio-1', parseResult([holding({ symbol: 'AAPL', quantity: 10, currentPrice: 150 })]), 'f.csv', 'csv');
    expect(result.actionsLogged).toBe(1);
    expect(actionHistCall(client)?.[1]).toEqual(['portfolio-1', 'AAPL', 'BUY', 10, 150]);
  });

  test('a symbol dropped entirely produces a SELL action row using its last known price', async () => {
    const client = makeMockClient({ existingHoldings: [{ symbol: 'MSFT', quantity: '5', current_price: '300' }] });
    mockConnect.mockResolvedValue(client);
    const result = await importHoldings('user-1', 'portfolio-1', parseResult([]), 'f.csv', 'csv');
    expect(result.actionsLogged).toBe(1);
    expect(actionHistCall(client)?.[1]).toEqual(['portfolio-1', 'MSFT', 'SELL', 5, 300]);
  });

  test('a partial quantity increase produces a BUY with just the delta, at the new price', async () => {
    const client = makeMockClient({ existingHoldings: [{ symbol: 'AAPL', quantity: '10', current_price: '140' }] });
    mockConnect.mockResolvedValue(client);
    const result = await importHoldings('user-1', 'portfolio-1', parseResult([holding({ symbol: 'AAPL', quantity: 15, currentPrice: 150 })]), 'f.csv', 'csv');
    expect(result.actionsLogged).toBe(1);
    expect(actionHistCall(client)?.[1]).toEqual(['portfolio-1', 'AAPL', 'BUY', 5, 150]);
  });

  test('a partial quantity decrease produces a SELL with just the delta', async () => {
    const client = makeMockClient({ existingHoldings: [{ symbol: 'AAPL', quantity: '10', current_price: '140' }] });
    mockConnect.mockResolvedValue(client);
    const result = await importHoldings('user-1', 'portfolio-1', parseResult([holding({ symbol: 'AAPL', quantity: 4, currentPrice: 150 })]), 'f.csv', 'csv');
    expect(result.actionsLogged).toBe(1);
    expect(actionHistCall(client)?.[1]).toEqual(['portfolio-1', 'AAPL', 'SELL', 6, 150]);
  });

  test('an unchanged quantity produces no action row', async () => {
    const client = makeMockClient({ existingHoldings: [{ symbol: 'AAPL', quantity: '10', current_price: '140' }] });
    mockConnect.mockResolvedValue(client);
    const result = await importHoldings('user-1', 'portfolio-1', parseResult([holding({ symbol: 'AAPL', quantity: 10, currentPrice: 150 })]), 'f.csv', 'csv');
    expect(result.actionsLogged).toBe(0);
  });

  test('inserts a bare m_tickers row (symbol + resolved sector) for each imported symbol, ON CONFLICT DO NOTHING so an already-enriched row is never overwritten', async () => {
    const client = makeMockClient({ existingHoldings: [] });
    mockConnect.mockResolvedValue(client);
    await importHoldings(
      'user-1', 'portfolio-1',
      parseResult([holding({ symbol: 'AAPL', sector: 'Technology' }), holding({ symbol: 'ZZZ', sector: 'Unknown' })]),
      'f.csv', 'csv',
    );
    const call = tickerInsertCall(client);
    expect(call?.[0]).toContain('ON CONFLICT (symbol) DO NOTHING');
    expect(call?.[1]).toEqual(['AAPL', 'Technology', 'ZZZ', 'Unknown']);
  });

  test('a duplicate symbol in one import only produces one m_tickers row (deduped, not one insert per holding row)', async () => {
    const client = makeMockClient({ existingHoldings: [] });
    mockConnect.mockResolvedValue(client);
    await importHoldings(
      'user-1', 'portfolio-1',
      parseResult([holding({ symbol: 'AAPL' }), holding({ symbol: 'AAPL' })]),
      'f.csv', 'csv',
    );
    expect(tickerInsertCall(client)?.[1]).toEqual(['AAPL', 'Tech']);
  });

  test('no m_tickers insert at all when the import has zero holdings (e.g. a fully-cash portfolio)', async () => {
    const client = makeMockClient({ existingHoldings: [] });
    mockConnect.mockResolvedValue(client);
    await importHoldings('user-1', 'portfolio-1', parseResult([]), 'f.csv', 'csv');
    expect(tickerInsertCall(client)).toBeUndefined();
  });

  test('rolls back and rethrows on a mid-transaction failure', async () => {
    const client = makeMockClient();
    client.query
      .mockImplementationOnce(() => Promise.resolve({})) // BEGIN
      .mockImplementationOnce(() => { throw new Error('db exploded'); }); // ownership check
    mockConnect.mockResolvedValue(client);
    await expect(importHoldings('user-1', 'portfolio-1', parseResult([]), 'f.csv', 'csv')).rejects.toThrow('db exploded');
    expect(client.query).toHaveBeenCalledWith('ROLLBACK');
  });
});

// --- refreshPrices ---

describe('refreshPrices', () => {
  test('throws PortfolioNotFoundError when not owned', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(refreshPrices('user-1', 'nope')).rejects.toBeInstanceOf(PortfolioNotFoundError);
  });

  // Same live-sector join as getPortfolio() above (2026-11-06) - refreshPrices() reads its own
  // holdings separately, so this needed its own matching fix, not just getPortfolio()'s.
  test('its own holdings query also joins m_tickers for a live sector, same as getPortfolio', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({ rows: [] });
    mockGetQuotes.mockResolvedValue({ quotes: {}, realCalls: 0 });

    await refreshPrices('user-1', '1');
    const [holdingsSql] = mockQuery.mock.calls[1];
    expect(holdingsSql).toMatch(/LEFT JOIN m_tickers/);
    expect(holdingsSql).toMatch(/NULLIF\(t\.sector, 'Unknown'\)/);
  });

  test('persists price_updated_at only for holdings that got a quote, leaves the rest untouched', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '100',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
            return_pct: '0', allocation_pct: '50', price_updated_at: null,
          },
          {
            id: 'h2', symbol: 'MSFT', name: 'Microsoft', quantity: '5', purchase_price: '200', current_price: '200',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
            return_pct: '0', allocation_pct: '50', price_updated_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] }); // UPDATE for AAPL only

    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 50, changePercent: 50, name: 'Apple' } }, realCalls: 2 }); // MSFT absent

    const result = await refreshPrices('user-1', '1');
    const aapl = result.holdings.find((r) => r.symbol === 'AAPL');
    const msft = result.holdings.find((r) => r.symbol === 'MSFT');

    expect(aapl?.currentPrice).toBe(150);
    expect(aapl?.priceUpdatedAt).toBe('2026-07-12T00:00:00Z');
    expect(aapl?.todayChangeDollar).toBe(500); // quantity (10) * per-share change (50), not the raw per-share change
    expect(aapl?.todayChangePercent).toBe(50);
    expect(msft?.currentPrice).toBe(200); // unchanged, stale
    expect(msft?.priceUpdatedAt).toBeNull(); // left untouched
    expect(msft?.todayChangeDollar).toBeNull(); // no quote match this refresh
  });

  test('a holding with no fresh quote this refresh keeps its previously-persisted today_change_dollar/percent, same honesty principle as price_updated_at', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'MSFT', name: 'Microsoft', quantity: '5', purchase_price: '200', current_price: '200',
          sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
          return_pct: '0', allocation_pct: '50', price_updated_at: '2026-07-10T00:00:00Z',
          today_change_dollar: '25', today_change_percent: '1.5',
        }],
      });
    mockGetQuotes.mockResolvedValue({ quotes: {}, realCalls: 1 }); // MSFT absent this refresh

    const result = await refreshPrices('user-1', '1');
    const msft = result.holdings.find((r) => r.symbol === 'MSFT');
    expect(msft?.todayChangeDollar).toBe(25); // stale but real - not blanked to null
    expect(msft?.todayChangePercent).toBe(1.5);
  });

  test('todayChangeDollar is the POSITION dollar change (quantity * per-share change), not the raw per-share change', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '2.5', purchase_price: '100', current_price: '100',
          sector: 'Tech', purchase_date: null, cost_basis: '250', current_value: '250', gain_loss: '0',
          return_pct: '0', allocation_pct: '100', price_updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] });
    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 4, changePercent: 2.7, name: 'Apple' } }, realCalls: 1 });

    const result = await refreshPrices('user-1', '1');
    const aapl = result.holdings.find((r) => r.symbol === 'AAPL');
    expect(aapl?.todayChangeDollar).toBe(10); // 2.5 shares * $4/share, not $4
    expect(aapl?.todayChangePercent).toBe(2.7); // percent is a ratio - unaffected by quantity
  });

  test('returns empty holdings/performanceHistory when the portfolio has no holdings (skips key resolution entirely)', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: '1' }] }).mockResolvedValueOnce({ rows: [] });
    const result = await refreshPrices('user-1', '1');
    expect(result).toEqual({ holdings: [], performanceHistory: {}, fmpQuoteCallCount: 0, fmpHistoricalCallCount: 0, failures: [], attemptedSymbols: [] });
    expect(mockGetDecryptedKey).not.toHaveBeenCalled();
    expect(mockGetQuotes).not.toHaveBeenCalled();
  });

  test('fetches ~130-day history in parallel for each held symbol, keyed by symbol, excluding crypto', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '100',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
            return_pct: '0', allocation_pct: '50', price_updated_at: null,
          },
          {
            id: 'h2', symbol: 'BTC', name: 'Bitcoin', quantity: '1', purchase_price: '30000', current_price: '30000',
            sector: 'Crypto', purchase_date: null, cost_basis: '30000', current_value: '30000', gain_loss: '0',
            return_pct: '0', allocation_pct: '50', price_updated_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] });

    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 5, changePercent: 3 } }, realCalls: 1 });
    mockGetHistorical.mockResolvedValue({ bars: [{ date: '2026-07-01', close: 145, low: 140 }], realCalls: 1 });

    const result = await refreshPrices('user-1', '1');

    expect(mockGetHistorical).toHaveBeenCalledTimes(1); // only AAPL, not the crypto holding
    expect(mockGetHistorical).toHaveBeenCalledWith('AAPL', 'fake-fmp-key', 130);
    expect(result.performanceHistory).toEqual({ AAPL: [{ date: '2026-07-01', close: 145, low: 140 }] });
    expect(result.performanceHistory.BTC).toBeUndefined();
  });

  test('maps a bare crypto symbol to FMP\'s pair format for the quote fetch, then applies the result back under the original bare symbol', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'BTC', name: 'Bitcoin', quantity: '0.02', purchase_price: '60000', current_price: '60000',
          sector: 'Crypto', purchase_date: null, cost_basis: '1200', current_value: '1200', gain_loss: '0',
          return_pct: '0', allocation_pct: '100', price_updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] });

    mockGetQuotes.mockResolvedValue({ quotes: { BTCUSD: { price: 71393, changeDollar: 1000, changePercent: 1.4, name: 'Bitcoin' } }, realCalls: 1 });

    const result = await refreshPrices('user-1', '1');

    expect(mockGetQuotes).toHaveBeenCalledWith(['BTCUSD'], 'fake-fmp-key');
    const btc = result.holdings.find((r) => r.symbol === 'BTC');
    expect(btc?.currentPrice).toBe(71393); // live price applied under the bare symbol, not left stale
    expect(btc?.priceUpdatedAt).toBe('2026-07-12T00:00:00Z');
  });

  test('a symbol already in FMP pair format (e.g. imported as BTCUSD) is queried as-is, not double-suffixed', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'BTCUSD', name: 'Bitcoin', quantity: '0.02', purchase_price: '60000', current_price: '60000',
          sector: 'Crypto', purchase_date: null, cost_basis: '1200', current_value: '1200', gain_loss: '0',
          return_pct: '0', allocation_pct: '100', price_updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] });

    mockGetQuotes.mockResolvedValue({ quotes: { BTCUSD: { price: 71393, changeDollar: 1000, changePercent: 1.4, name: 'Bitcoin' } }, realCalls: 1 });

    await refreshPrices('user-1', '1');
    expect(mockGetQuotes).toHaveBeenCalledWith(['BTCUSD'], 'fake-fmp-key'); // not BTCUSDUSD
  });

  test('propagates MissingUserApiKeyError when the user has no FMP key on file', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '100',
          sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
          return_pct: '0', allocation_pct: '100', price_updated_at: null,
        }],
      });
    mockGetDecryptedKey.mockRejectedValue(new userSubscription.MissingUserApiKeyError('No fmp API key on file.'));
    await expect(refreshPrices('user-1', '1')).rejects.toBeInstanceOf(userSubscription.MissingUserApiKeyError);
    expect(mockGetQuotes).not.toHaveBeenCalled();
  });

  // getQuotes()/getHistorical() now route through the shared daily FMP cache (2026-09-12) and
  // report back how many symbols were real calls vs. served from cache - fmpQuoteCallCount/
  // fmpHistoricalCallCount must reflect that real count, not a flat "how many symbols" tally,
  // so the Usage Audit reflects actual cost.
  test('fmpQuoteCallCount/fmpHistoricalCallCount reflect real (non-cached) calls, not the raw symbol count', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '100',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
            return_pct: '0', allocation_pct: '50', price_updated_at: null,
          },
          {
            id: 'h2', symbol: 'MSFT', name: 'Microsoft', quantity: '5', purchase_price: '200', current_price: '200',
            sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
            return_pct: '0', allocation_pct: '50', price_updated_at: null,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] });

    // 2 symbols requested, but only 1 was a real FMP call (the other was a same-day cache hit).
    mockGetQuotes.mockResolvedValue({
      quotes: {
        AAPL: { price: 150, changeDollar: 5, changePercent: 3 },
        MSFT: { price: 300, changeDollar: 2, changePercent: 1 },
      },
      realCalls: 1,
    });
    mockGetHistorical
      .mockResolvedValueOnce({ bars: [{ date: '2026-07-01', close: 145, low: 140 }], realCalls: 1 })
      .mockResolvedValueOnce({ bars: [{ date: '2026-07-01', close: 295, low: 290 }], realCalls: 0 });

    const result = await refreshPrices('user-1', '1');

    expect(result.fmpQuoteCallCount).toBe(1);
    expect(result.fmpHistoricalCallCount).toBe(1);
  });
});

describe('countFlexPortfolios', () => {
  test('counts both Flex and Flex-Err portfolios', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ count: 4 }] });
    expect(await countFlexPortfolios('user-1')).toBe(4);
    expect(mockQuery.mock.calls[0][0]).toContain("IN ('Flex', 'Flex-Err')");
  });
});

describe('createPortfolioFlex', () => {
  const csv = 'Ticker,Shares,Price\nAAPL,10,150';
  const mapping = { symbol: 'Ticker', quantity: 'Shares', currentPrice: 'Price' };

  function mockPortfolioInsert(row: Partial<{ id: string; upload_template_id: string | null; flex_template_status: string | null }> = {}) {
    mockQuery.mockResolvedValueOnce({ rows: [{ count: 0 }] }); // quota count query
    mockQuery.mockResolvedValueOnce({
      rows: [{
        id: 'portfolio-1', name: 'My Portfolio', broker: null, created_at: 't1', updated_at: 't1',
        upload_template_id: null, flex_template_status: null, ...row,
      }],
    });
  }

  test('an existing (already-approved) template resolves immediately to flexTemplateStatus "Flex"', async () => {
    mockGetTemplateParseConfig.mockResolvedValue({ columnMapping: mapping, headerRowIndex: 1, dataStartColumnIndex: 1 });
    mockPortfolioInsert({ upload_template_id: 'template-1', flex_template_status: 'Flex' });
    mockConnect.mockResolvedValue(makeMockClient({ existingHoldings: [] }));

    const result = await createPortfolioFlex('user-1', { name: 'My Portfolio', broker: null, uploadTemplateId: 'template-1', filename: 'f.csv', content: csv });

    expect(mockGetTemplateParseConfig).toHaveBeenCalledWith('template-1');
    expect(result.portfolio.uploadTemplateId).toBe('template-1');
    expect(result.portfolio.flexTemplateStatus).toBe('Flex');
    expect(result.importResult.holdingsCount).toBe(1);
    const [insertSql, insertParams] = mockQuery.mock.calls[1];
    expect(insertSql).toContain('INSERT INTO tx_portfolios');
    expect(insertParams).toEqual(['user-1', 'My Portfolio', null, 'template-1', 'Flex']);
  });

  test('applies the template\'s saved header row/data start column, not just row 1/column 1', async () => {
    const preambleCsv = 'Positions for account XXXX\nTicker,Shares,Price\nAAPL,10,150';
    mockGetTemplateParseConfig.mockResolvedValue({ columnMapping: mapping, headerRowIndex: 2, dataStartColumnIndex: 1 });
    mockPortfolioInsert({ upload_template_id: 'template-1', flex_template_status: 'Flex' });
    mockConnect.mockResolvedValue(makeMockClient({ existingHoldings: [] }));

    const result = await createPortfolioFlex('user-1', { name: 'My Portfolio', broker: null, uploadTemplateId: 'template-1', filename: 'f.csv', content: preambleCsv });

    expect(result.importResult.holdingsCount).toBe(1); // would have failed to parse at all if the offset weren't applied
  });

  test('a brand-new mapping leaves flexTemplateStatus "Flex-Err", unresolved, with no bound template', async () => {
    mockPortfolioInsert({ upload_template_id: null, flex_template_status: 'Flex-Err' });
    mockConnect.mockResolvedValue(makeMockClient({ existingHoldings: [] }));

    const result = await createPortfolioFlex('user-1', { name: 'My Portfolio', broker: null, columnMapping: mapping, filename: 'f.csv', content: csv });

    expect(mockGetTemplateParseConfig).not.toHaveBeenCalled();
    expect(result.portfolio.uploadTemplateId).toBeNull();
    expect(result.portfolio.flexTemplateStatus).toBe('Flex-Err');
    const [, insertParams] = mockQuery.mock.calls[1];
    expect(insertParams).toEqual(['user-1', 'My Portfolio', null, null, 'Flex-Err']);
  });

  test('throws when neither uploadTemplateId nor columnMapping is given', async () => {
    await expect(createPortfolioFlex('user-1', { name: 'X', broker: null, filename: 'f.csv', content: csv }))
      .rejects.toThrow(/Either uploadTemplateId or columnMapping/);
    expect(mockQuery).not.toHaveBeenCalled(); // never even attempts to create a portfolio
  });

  test('never creates a portfolio row when the file fails to parse (e.g. mapping does not match the file)', async () => {
    await expect(createPortfolioFlex('user-1', {
      name: 'X', broker: null, columnMapping: { symbol: 'Ticker', quantity: 'Shares', currentPrice: 'DoesNotExist' }, filename: 'f.csv', content: csv,
    })).rejects.toThrow();
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('maps a unique-violation on the portfolio name to PortfolioNameConflictError', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ count: 0 }] }); // quota count query
    mockQuery.mockRejectedValueOnce({ code: '23505' });
    await expect(createPortfolioFlex('user-1', { name: 'Dup', broker: null, columnMapping: mapping, filename: 'f.csv', content: csv }))
      .rejects.toBeInstanceOf(PortfolioNameConflictError);
  });

  test('blocks creation with PortfolioQuotaExceededError when at the effective portfolio cap, without ever attempting the insert', async () => {
    mockGetEffectivePortfolioLimit.mockResolvedValue(6);
    mockQuery.mockResolvedValueOnce({ rows: [{ count: 6 }] }); // quota count query
    await expect(createPortfolioFlex('user-1', { name: 'X', broker: null, columnMapping: mapping, filename: 'f.csv', content: csv }))
      .rejects.toBeInstanceOf(PortfolioQuotaExceededError);
    expect(mockQuery).toHaveBeenCalledTimes(1);
  });

  test('a per-user override raises the effective cap above the global default', async () => {
    mockGetEffectivePortfolioLimit.mockResolvedValue(10);
    mockQuery.mockResolvedValueOnce({ rows: [{ count: 6 }] }); // would block at the global default of 6
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: 'portfolio-1', name: 'X', broker: null, created_at: 't1', updated_at: 't1', upload_template_id: null, flex_template_status: 'Flex-Err' }],
    });
    mockConnect.mockResolvedValue(makeMockClient({ existingHoldings: [] }));

    await expect(createPortfolioFlex('user-1', { name: 'X', broker: null, columnMapping: mapping, filename: 'f.csv', content: csv }))
      .resolves.toMatchObject({ portfolio: { id: 'portfolio-1' } });
  });

  test('rejects a brand-new-mapping sample file over the template size limit, before ever creating a portfolio row', async () => {
    const oversizedCsv = new Array(MAX_TEMPLATE_SAMPLE_LINES + 1).fill('a,b,c').join('\n');
    await expect(createPortfolioFlex('user-1', { name: 'X', broker: null, columnMapping: mapping, filename: 'f.csv', content: oversizedCsv }))
      .rejects.toBeInstanceOf(TemplateSampleTooLargeError);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  test('does not apply the sample size limit when reusing an existing template (uploadTemplateId given)', async () => {
    const largeCsv = 'Ticker,Shares,Price\n' + new Array(MAX_TEMPLATE_SAMPLE_LINES + 50).fill('AAPL,10,150').join('\n');
    mockGetTemplateParseConfig.mockResolvedValue({ columnMapping: mapping, headerRowIndex: 1, dataStartColumnIndex: 1 });
    mockPortfolioInsert({ upload_template_id: 'template-1', flex_template_status: 'Flex' });
    mockConnect.mockResolvedValue(makeMockClient({ existingHoldings: [] }));

    const result = await createPortfolioFlex('user-1', { name: 'My Portfolio', broker: null, uploadTemplateId: 'template-1', filename: 'f.csv', content: largeCsv });
    expect(result.importResult.holdingsCount).toBe(MAX_TEMPLATE_SAMPLE_LINES + 50);
  });
});

describe('saveFlexTemplate', () => {
  const input = {
    templateName: 'Fidelity CSV', columnMapping: { symbol: 'Ticker' }, samplePreview: [],
    headerRowIndex: 1, dataStartColumnIndex: 1,
  };

  test('creates the template (via the shared transaction client) and binds it, only while flex_template_status is Flex-Err', async () => {
    const client = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: 'Flex-Err' }] }) // ownership+state check
        .mockResolvedValueOnce({ // UPDATE ... RETURNING
          rows: [{ id: 'portfolio-1', name: 'P', broker: null, created_at: 't1', updated_at: 't2', upload_template_id: 'template-1', flex_template_status: 'Flex' }],
        })
        .mockResolvedValueOnce(undefined), // COMMIT
      release: jest.fn(),
    };
    mockConnect.mockResolvedValue(client);
    mockCreateTemplate.mockResolvedValue({ id: 'template-1', templateName: 'Fidelity CSV', status: 'Pending Approval', createdBy: 'user-1', createdAt: 't1', howToUseDescription: null });

    const result = await saveFlexTemplate('user-1', 'portfolio-1', input);

    expect(mockCreateTemplate).toHaveBeenCalledWith(
      {
        templateName: 'Fidelity CSV', columnMapping: { symbol: 'Ticker' }, samplePreview: [],
        headerRowIndex: 1, dataStartColumnIndex: 1, howToUseDescription: undefined, createdBy: 'user-1',
      },
      client, // the same connection, not a fresh one - proves this is one atomic transaction
    );
    expect(result.portfolio.uploadTemplateId).toBe('template-1');
    expect(result.portfolio.flexTemplateStatus).toBe('Flex');
    expect(client.query).toHaveBeenNthCalledWith(4, 'COMMIT');
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  test('passes a non-default header row/data start column and a how-to-use description through to createTemplate', async () => {
    const client = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: 'Flex-Err' }] })
        .mockResolvedValueOnce({
          rows: [{ id: 'portfolio-1', name: 'P', broker: null, created_at: 't1', updated_at: 't2', upload_template_id: 'template-1', flex_template_status: 'Flex' }],
        })
        .mockResolvedValueOnce(undefined),
      release: jest.fn(),
    };
    mockConnect.mockResolvedValue(client);
    mockCreateTemplate.mockResolvedValue({ id: 'template-1', templateName: 'Schwab CSV', status: 'Pending Approval', createdBy: 'user-1', createdAt: 't1', howToUseDescription: 'Headers on row 3' });

    await saveFlexTemplate('user-1', 'portfolio-1', {
      ...input, headerRowIndex: 3, dataStartColumnIndex: 2, howToUseDescription: 'Headers on row 3',
    });

    expect(mockCreateTemplate).toHaveBeenCalledWith(
      expect.objectContaining({ headerRowIndex: 3, dataStartColumnIndex: 2, howToUseDescription: 'Headers on row 3' }),
      client,
    );
  });

  test('throws PortfolioNotFoundError when not owned', async () => {
    const client = {
      query: jest.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce(undefined), // BEGIN, state check, ROLLBACK
      release: jest.fn(),
    };
    mockConnect.mockResolvedValue(client);
    await expect(saveFlexTemplate('user-1', 'portfolio-1', input)).rejects.toBeInstanceOf(PortfolioNotFoundError);
    expect(mockCreateTemplate).not.toHaveBeenCalled();
  });

  test('throws FlexTemplateStateError when the portfolio is not currently in Flex-Err (e.g. already resolved, or Legacy)', async () => {
    const client = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: 'Flex' }] }) // state check
        .mockResolvedValueOnce(undefined), // ROLLBACK
      release: jest.fn(),
    };
    mockConnect.mockResolvedValue(client);
    await expect(saveFlexTemplate('user-1', 'portfolio-1', input)).rejects.toBeInstanceOf(FlexTemplateStateError);
    expect(mockCreateTemplate).not.toHaveBeenCalled();
  });
});

describe('changeFlexTemplate', () => {
  const csv = 'Ticker,Shares,Price\nAAPL,10,150';
  const mapping = { symbol: 'Ticker', quantity: 'Shares', currentPrice: 'Price' };

  test('re-imports against the new mapping and rebinds, only while the portfolio is already resolved (Flex)', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: 'Flex' }] }) // state check
      .mockResolvedValueOnce({ // UPDATE ... RETURNING
        rows: [{ id: 'portfolio-1', name: 'P', broker: null, created_at: 't1', updated_at: 't2', upload_template_id: null, flex_template_status: 'Flex-Err' }],
      });
    mockConnect.mockResolvedValue(makeMockClient({ existingHoldings: [] }));

    const result = await changeFlexTemplate('user-1', 'portfolio-1', { columnMapping: mapping, filename: 'f.csv', content: csv });

    expect(result.importResult.holdingsCount).toBe(1); // the real re-import actually ran
    expect(result.portfolio.flexTemplateStatus).toBe('Flex-Err'); // a brand-new replacement mapping is unresolved too, same forced-resolution rule
  });

  test('throws FlexTemplateStateError when the portfolio is still Flex-Err (should use saveFlexTemplate for its first resolution instead)', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: 'Flex-Err' }] });
    await expect(changeFlexTemplate('user-1', 'portfolio-1', { columnMapping: mapping, filename: 'f.csv', content: csv }))
      .rejects.toBeInstanceOf(FlexTemplateStateError);
  });

  test('throws FlexTemplateStateError on a Classic/Legacy portfolio (flex_template_status NULL)', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: null }] });
    await expect(changeFlexTemplate('user-1', 'portfolio-1', { columnMapping: mapping, filename: 'f.csv', content: csv }))
      .rejects.toBeInstanceOf(FlexTemplateStateError);
  });

  test('throws PortfolioNotFoundError when not owned', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    await expect(changeFlexTemplate('user-1', 'portfolio-1', { columnMapping: mapping, filename: 'f.csv', content: csv }))
      .rejects.toBeInstanceOf(PortfolioNotFoundError);
  });

  test('rejects a brand-new-mapping sample file over the template size limit, after the state check but before parsing', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: 'Flex' }] });
    const oversizedCsv = new Array(MAX_TEMPLATE_SAMPLE_LINES + 1).fill('a,b,c').join('\n');
    await expect(changeFlexTemplate('user-1', 'portfolio-1', { columnMapping: mapping, filename: 'f.csv', content: oversizedCsv }))
      .rejects.toBeInstanceOf(TemplateSampleTooLargeError);
  });

  test('does not apply the sample size limit when reusing an existing template (uploadTemplateId given)', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: 'portfolio-1', flex_template_status: 'Flex' }] }) // state check
      .mockResolvedValueOnce({
        rows: [{ id: 'portfolio-1', name: 'P', broker: null, created_at: 't1', updated_at: 't2', upload_template_id: 'template-1', flex_template_status: 'Flex' }],
      });
    mockConnect.mockResolvedValue(makeMockClient({ existingHoldings: [] }));
    mockGetTemplateParseConfig.mockResolvedValue({ columnMapping: mapping, headerRowIndex: 1, dataStartColumnIndex: 1 });
    const largeCsv = 'Ticker,Shares,Price\n' + new Array(MAX_TEMPLATE_SAMPLE_LINES + 50).fill('AAPL,10,150').join('\n');

    const result = await changeFlexTemplate('user-1', 'portfolio-1', { uploadTemplateId: 'template-1', filename: 'f.csv', content: largeCsv });
    expect(result.importResult.holdingsCount).toBe(MAX_TEMPLATE_SAMPLE_LINES + 50);
  });
});
