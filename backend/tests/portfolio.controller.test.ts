jest.mock('../src/db/pool', () => ({ pool: { query: jest.fn(), connect: jest.fn() } }));
jest.mock('../src/services/configProperty.service', () => ({ getConfigInt: jest.fn().mockResolvedValue(0) }));
// The new Flex describe blocks below push this file's total real request count well past the
// default 30-per-user/60s limit (express-rate-limit's in-memory store persists across every
// test in this file, all using the same authCookie/user id) - not something these tests are
// meant to exercise, so bypass it here rather than tune the real limiter's config.
jest.mock('../src/middleware/rateLimit', () => ({
  __esModule: true,
  default: [(_req: unknown, _res: unknown, next: () => void) => next(), (_req: unknown, _res: unknown, next: () => void) => next()],
}));
jest.mock('../src/services/marketData.service');
// Partial mock (keeps the real MissingUserApiKeyError class so `instanceof`
// checks inside portfolio.controller.ts are against the real thing) — only
// getDecryptedKey itself is replaced.
jest.mock('../src/services/userSubscription.service', () => ({
  ...jest.requireActual('../src/services/userSubscription.service'),
  getDecryptedKey: jest.fn(),
}));
jest.mock('../src/services/usageTracking.service');
// Partial mock, Flex functions only - every other portfolio.service.ts export (list/create/
// get/update/delete/import/refreshPrices) stays real for this file's existing tests, which
// exercise the real service against a mocked pool/client exactly as before.
jest.mock('../src/services/portfolio.service', () => ({
  ...jest.requireActual('../src/services/portfolio.service'),
  createPortfolioFlex: jest.fn(),
  saveFlexTemplate: jest.fn(),
  changeFlexTemplate: jest.fn(),
}));

import request from 'supertest';
import { pool } from '../src/db/pool';
import * as marketData from '../src/services/marketData.service';
import * as userSubscription from '../src/services/userSubscription.service';
import * as usageTracking from '../src/services/usageTracking.service';
import * as portfolioService from '../src/services/portfolio.service';
import * as portfolioTemplateService from '../src/services/portfolioTemplate.service';
import { signToken } from '../src/services/auth.service';
import app from '../src/app';

const mockQuery = pool.query as unknown as jest.Mock;
const mockConnect = pool.connect as unknown as jest.Mock;
const mockGetQuotes = marketData.getQuotes as jest.Mock;
const mockGetHistorical = marketData.getHistorical as jest.Mock;
const mockGetDecryptedKey = userSubscription.getDecryptedKey as jest.Mock;
const mockLogUsage = usageTracking.logUsage as jest.Mock;
const mockCreatePortfolioFlex = portfolioService.createPortfolioFlex as jest.Mock;
const mockSaveFlexTemplate = portfolioService.saveFlexTemplate as jest.Mock;
const mockChangeFlexTemplate = portfolioService.changeFlexTemplate as jest.Mock;

// A real, validly-signed cookie so requests pass through the real
// requireAuth middleware — this suite is testing portfolio.controller.ts,
// not auth, so there's no value in re-mocking auth too.
const authCookie = `auth_token=${signToken('user-1')}`;

beforeEach(() => {
  mockQuery.mockReset();
  mockConnect.mockReset();
  mockGetQuotes.mockReset();
  mockGetHistorical.mockReset();
  mockGetHistorical.mockResolvedValue({ bars: [], realCalls: 1 }); // refreshPrices now also fetches history in parallel
  mockGetDecryptedKey.mockReset();
  mockGetDecryptedKey.mockResolvedValue('fake-fmp-key');
  mockLogUsage.mockReset();
  mockLogUsage.mockResolvedValue(undefined);
  mockCreatePortfolioFlex.mockReset();
  mockSaveFlexTemplate.mockReset();
  mockChangeFlexTemplate.mockReset();
});

describe('auth gating', () => {
  test('401 without a session cookie', async () => {
    const res = await request(app).get('/portfolios');
    expect(res.status).toBe(401);
  });
});

describe('GET /portfolios', () => {
  test('200 with the list', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] });
    const res = await request(app).get('/portfolios').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.body.portfolios).toHaveLength(1);
  });
});

describe('POST /portfolios', () => {
  test('201 on success', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1' }] });
    const res = await request(app).post('/portfolios').set('Cookie', authCookie).send({ name: 'Fidelity' });
    expect(res.status).toBe(201);
    expect(res.body.portfolio.name).toBe('Fidelity');
  });

  test('400 on a blank name', async () => {
    const res = await request(app).post('/portfolios').set('Cookie', authCookie).send({ name: '   ' });
    expect(res.status).toBe(400);
  });

  test('409 on a duplicate name', async () => {
    mockQuery.mockRejectedValue({ code: '23505' });
    const res = await request(app).post('/portfolios').set('Cookie', authCookie).send({ name: 'Fidelity' });
    expect(res.status).toBe(409);
  });
});

describe('GET /portfolios/:id', () => {
  test('404 for a portfolio that does not exist or is not owned', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get('/portfolios/999').set('Cookie', authCookie);
    expect(res.status).toBe(404);
  });
});

describe('GET /portfolios/:id/transactions', () => {
  test('404 for a portfolio that does not exist or is not owned', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get('/portfolios/999/transactions').set('Cookie', authCookie);
    expect(res.status).toBe(404);
  });

  test('200 with every row for an owned portfolio, mapped to camelCase, including the ticker name', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] }) // ownership check
      .mockResolvedValueOnce({
        rows: [{
          id: '10', symbol: 'AAPL', ticker_name: 'Apple Inc.', action_type: 'BUY', quantity_delta: '5.5', price: '150.25',
          action_date_time: '2026-07-14T01:00:24.651Z',
        }],
      });
    const res = await request(app).get('/portfolios/1/transactions').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      transactions: [{
        id: '10', symbol: 'AAPL', name: 'Apple Inc.', actionType: 'BUY', quantityDelta: 5.5, price: 150.25,
        actionDateTime: '2026-07-14T01:00:24.651Z',
      }],
    });
  });
});

describe('PUT /portfolios/:id', () => {
  test('404 for a portfolio that does not exist or is not owned', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = await request(app).put('/portfolios/999').set('Cookie', authCookie).send({ name: 'New Name' });
    expect(res.status).toBe(404);
  });
});

describe('DELETE /portfolios/:id', () => {
  test('200 on success', async () => {
    mockQuery.mockResolvedValue({ rows: [{ id: '1' }] });
    const res = await request(app).delete('/portfolios/1').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
  });

  test('404 when nothing matched', async () => {
    mockQuery.mockResolvedValue({ rows: [] });
    const res = await request(app).delete('/portfolios/1').set('Cookie', authCookie);
    expect(res.status).toBe(404);
  });
});

describe('POST /portfolios/:id/import', () => {
  // Now gated by requirePermission('portfolio_upload:legacy') (migration 024) - queue the
  // permission-pass response first so it's consumed before any test's own mockQuery/
  // mockConnect sequence, same ordering every other gated-route test file already relies on.
  beforeEach(() => {
    mockQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
  });

  function makeMockClient() {
    const query = jest.fn((sql: string) => {
      if (sql.startsWith('BEGIN') || sql.startsWith('COMMIT') || sql.startsWith('ROLLBACK')) return Promise.resolve({});
      if (sql.includes('SELECT id FROM tx_portfolios')) return Promise.resolve({ rows: [{ id: '1' }] });
      if (sql.includes('SELECT symbol, quantity, current_price FROM tx_holdings')) return Promise.resolve({ rows: [] });
      if (sql.startsWith('INSERT INTO tx_uploads')) return Promise.resolve({ rows: [{ id: 'upload-1' }] });
      return Promise.resolve({});
    });
    return { query, release: jest.fn() };
  }

  test('200, reports holdings/cash/actions counts', async () => {
    mockConnect.mockResolvedValue(makeMockClient());
    const csv = 'Symbol,Quantity,Current Price\nAAPL,10,150';
    const res = await request(app).post('/portfolios/1/import').set('Cookie', authCookie).send({ filename: 'x.csv', content: csv });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ holdingsCount: 1, actionsLogged: 1, uploadId: 'upload-1' });
  });

  test('400 on blank content', async () => {
    const res = await request(app).post('/portfolios/1/import').set('Cookie', authCookie).send({ content: '' });
    expect(res.status).toBe(400);
  });

  test('400 when the CSV is missing required columns', async () => {
    const res = await request(app).post('/portfolios/1/import').set('Cookie', authCookie).send({ content: 'Foo,Bar\n1,2' });
    expect(res.status).toBe(400);
  });

  test('dryRun: true returns the parsed preview and never opens a DB transaction', async () => {
    const csv = 'Symbol,Quantity,Current Price\nAAPL,10,150';
    const res = await request(app).post('/portfolios/1/import').set('Cookie', authCookie).send({ filename: 'x.csv', content: csv, dryRun: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ preview: true, sourceFormat: 'csv', cashAmount: 0, errors: [] });
    expect(res.body.holdings).toHaveLength(1);
    expect(res.body.holdings[0]).toMatchObject({ symbol: 'AAPL', quantity: 10 });
    expect(mockConnect).not.toHaveBeenCalled();
  });

  test('dryRun: true still 400s on a malformed CSV, same as a real import', async () => {
    const res = await request(app).post('/portfolios/1/import').set('Cookie', authCookie).send({ content: 'Foo,Bar\n1,2', dryRun: true });
    expect(res.status).toBe(400);
    expect(mockConnect).not.toHaveBeenCalled();
  });
});

describe('POST /portfolios/flex', () => {
  // Gated by requirePermission('portfolio_upload:flex') - queue the permission-pass response
  // first, same ordering the /:id/import describe block above relies on.
  beforeEach(() => {
    mockQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
  });

  const validBody = { name: 'My Portfolio', columnMapping: { symbol: 'Ticker' }, filename: 'f.csv', content: 'Ticker\nAAPL' };

  test('403 without portfolio_upload:flex', async () => {
    mockQuery.mockReset(); // override this describe's own beforeEach permission-pass
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(403);
    expect(mockCreatePortfolioFlex).not.toHaveBeenCalled();
  });

  test('400 on a blank name', async () => {
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send({ ...validBody, name: '  ' });
    expect(res.status).toBe(400);
  });

  test('400 on blank content', async () => {
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send({ ...validBody, content: '' });
    expect(res.status).toBe(400);
  });

  test('400 when neither uploadTemplateId nor columnMapping is given', async () => {
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send({ name: 'X', filename: 'f.csv', content: 'x' });
    expect(res.status).toBe(400);
    expect(mockCreatePortfolioFlex).not.toHaveBeenCalled();
  });

  test('201 on success', async () => {
    mockCreatePortfolioFlex.mockResolvedValue({
      portfolio: { id: '1', name: 'My Portfolio', broker: null, uploadTemplateId: null, flexTemplateStatus: 'Flex-Err' },
      importResult: { holdingsCount: 1, cashAmount: 0, actionsLogged: 1, uploadId: 'u1' },
    });
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(201);
    expect(res.body.portfolio.flexTemplateStatus).toBe('Flex-Err');
    expect(mockCreatePortfolioFlex).toHaveBeenCalledWith('user-1', {
      name: 'My Portfolio', broker: null, uploadTemplateId: undefined, columnMapping: { symbol: 'Ticker' },
      filename: 'f.csv', content: 'Ticker\nAAPL',
    });
  });

  test('409 on a duplicate portfolio name', async () => {
    mockCreatePortfolioFlex.mockRejectedValue(new portfolioService.PortfolioNameConflictError('exists'));
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(409);
  });

  test('409 when the caller is at their effective Flex Portfolio Quota Limit', async () => {
    mockCreatePortfolioFlex.mockRejectedValue(new portfolioService.PortfolioQuotaExceededError('limit reached'));
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('limit reached');
  });

  test('404 when uploadTemplateId does not resolve to a real template', async () => {
    mockCreatePortfolioFlex.mockRejectedValue(new portfolioTemplateService.TemplateNotFoundError('gone'));
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send({ ...validBody, uploadTemplateId: '999', columnMapping: undefined });
    expect(res.status).toBe(404);
  });

  test('dryRun: true returns the parsed preview, requires no name, and never creates a portfolio', async () => {
    const csv = 'Ticker,Shares,Price\nAAPL,10,150';
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send({
      columnMapping: { symbol: 'Ticker', quantity: 'Shares', currentPrice: 'Price' }, filename: 'f.csv', content: csv, dryRun: true,
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ preview: true, cashAmount: 0, errors: [] });
    expect(res.body.holdings).toHaveLength(1);
    expect(mockCreatePortfolioFlex).not.toHaveBeenCalled();
  });

  test('dryRun: true 400s a brand-new-mapping sample file over the template size limit', async () => {
    const oversizedCsv = new Array(203).fill('a,b,c').join('\n');
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send({
      columnMapping: { symbol: 'Ticker', quantity: 'Shares', currentPrice: 'Price' }, filename: 'f.csv', content: oversizedCsv, dryRun: true,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('at most 202 rows');
  });

  test('dryRun: true 400s when the mapping does not match the file headers', async () => {
    const res = await request(app).post('/portfolios/flex').set('Cookie', authCookie).send({
      columnMapping: { symbol: 'Nope', quantity: 'Shares', currentPrice: 'Price' }, filename: 'f.csv', content: 'Ticker,Shares,Price\nAAPL,10,150', dryRun: true,
    });
    expect(res.status).toBe(400);
    expect(mockCreatePortfolioFlex).not.toHaveBeenCalled();
  });
});

describe('POST /portfolios/:id/flex-template', () => {
  beforeEach(() => {
    mockQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
  });

  const validBody = { templateName: 'Fidelity CSV', columnMapping: { symbol: 'Ticker' }, samplePreview: [] };

  test('403 without portfolio_upload:flex', async () => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(403);
  });

  test('400 when templateName is missing', async () => {
    const res = await request(app).post('/portfolios/1/flex-template').set('Cookie', authCookie).send({ columnMapping: {} });
    expect(res.status).toBe(400);
  });

  test('400 when columnMapping is missing or not an object', async () => {
    const res = await request(app).post('/portfolios/1/flex-template').set('Cookie', authCookie).send({ templateName: 'X' });
    expect(res.status).toBe(400);
  });

  test('200 on success', async () => {
    mockSaveFlexTemplate.mockResolvedValue({
      portfolio: { id: '1', flexTemplateStatus: 'Flex', uploadTemplateId: 'template-1' },
      template: { id: 'template-1', templateName: 'Fidelity CSV', status: 'Pending Approval' },
    });
    const res = await request(app).post('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(200);
    expect(res.body.portfolio.flexTemplateStatus).toBe('Flex');
    expect(mockSaveFlexTemplate).toHaveBeenCalledWith('user-1', '1', {
      ...validBody, headerRowIndex: 1, dataStartColumnIndex: 1, footerMarkerColumnIndex: null, footerMarkerText: null,
      cashConfig: null, howToUseDescription: undefined,
    });
  });

  test('409 when the portfolio is not currently unresolved (Flex-Err)', async () => {
    mockSaveFlexTemplate.mockRejectedValue(new portfolioService.FlexTemplateStateError('already resolved'));
    const res = await request(app).post('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(409);
  });

  test('404 when the portfolio does not exist', async () => {
    mockSaveFlexTemplate.mockRejectedValue(new portfolioService.PortfolioNotFoundError('gone'));
    const res = await request(app).post('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(404);
  });

  test('409 on a duplicate template name', async () => {
    mockSaveFlexTemplate.mockRejectedValue(new portfolioTemplateService.DuplicateTemplateNameError('exists'));
    const res = await request(app).post('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(409);
  });
});

describe('PUT /portfolios/:id/flex-template', () => {
  beforeEach(() => {
    mockQuery.mockResolvedValueOnce({ rows: [{ '?column?': 1 }] });
  });

  const validBody = { columnMapping: { symbol: 'Ticker' }, filename: 'f.csv', content: 'Ticker\nAAPL' };

  test('403 without portfolio_upload:flex', async () => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).put('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(403);
  });

  test('400 on blank content', async () => {
    const res = await request(app).put('/portfolios/1/flex-template').set('Cookie', authCookie).send({ ...validBody, content: '' });
    expect(res.status).toBe(400);
  });

  test('400 when neither uploadTemplateId nor columnMapping is given', async () => {
    const res = await request(app).put('/portfolios/1/flex-template').set('Cookie', authCookie).send({ filename: 'f.csv', content: 'x' });
    expect(res.status).toBe(400);
  });

  test('200 on success', async () => {
    mockChangeFlexTemplate.mockResolvedValue({
      portfolio: { id: '1', flexTemplateStatus: 'Flex-Err', uploadTemplateId: null },
      importResult: { holdingsCount: 1, cashAmount: 0, actionsLogged: 1, uploadId: 'u1' },
    });
    const res = await request(app).put('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(200);
    expect(mockChangeFlexTemplate).toHaveBeenCalledWith('user-1', '1', {
      uploadTemplateId: undefined, columnMapping: { symbol: 'Ticker' }, filename: 'f.csv', content: 'Ticker\nAAPL',
    });
  });

  test('409 when the portfolio is not currently resolved (Flex)', async () => {
    mockChangeFlexTemplate.mockRejectedValue(new portfolioService.FlexTemplateStateError('not resolved yet'));
    const res = await request(app).put('/portfolios/1/flex-template').set('Cookie', authCookie).send(validBody);
    expect(res.status).toBe(409);
  });
});

describe('POST /portfolios/:id/refresh-prices', () => {
  test('200 with updated holdings', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '100',
          sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
          return_pct: '0', allocation_pct: '100', price_updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] });
    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 50, changePercent: 50, name: 'Apple' } }, realCalls: 1 });
    mockGetHistorical.mockResolvedValue({ bars: [{ date: '2026-07-01', close: 145, low: 140 }], realCalls: 1 });

    const res = await request(app).post('/portfolios/1/refresh-prices').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.body.holdings[0]).toMatchObject({
      symbol: 'AAPL', currentPrice: 150, priceUpdatedAt: '2026-07-12T00:00:00Z',
      todayChangeDollar: 500, todayChangePercent: 50, // quantity (10) * per-share change (50)
    });
    expect(res.body.performanceHistory.AAPL).toEqual([{ date: '2026-07-01', close: 145, low: 140 }]);
    expect(mockLogUsage).toHaveBeenCalledWith('user-1', 'portfolio_refresh', { fmp_quote: 1, fmp_historical: 1 });
  });

  test('a failed usage log does not turn a successful response into a 500 (fire-and-forget)', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ id: '1' }] })
      .mockResolvedValueOnce({
        rows: [{
          id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '100',
          sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
          return_pct: '0', allocation_pct: '100', price_updated_at: null,
        }],
      })
      .mockResolvedValueOnce({ rows: [{ price_updated_at: '2026-07-12T00:00:00Z' }] });
    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 50, changePercent: 50, name: 'Apple' } }, realCalls: 1 });
    mockLogUsage.mockRejectedValue(new Error('usage log db exploded'));

    const res = await request(app).post('/portfolios/1/refresh-prices').set('Cookie', authCookie);
    expect(res.status).toBe(200);
  });

  test('404 for a portfolio that does not exist or is not owned', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/portfolios/999/refresh-prices').set('Cookie', authCookie);
    expect(res.status).toBe(404);
  });

  test('503 when the caller has no FMP key on file', async () => {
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
    const res = await request(app).post('/portfolios/1/refresh-prices').set('Cookie', authCookie);
    expect(res.status).toBe(503);
    expect(mockGetQuotes).not.toHaveBeenCalled();
  });
});

describe('GET /portfolios/consolidated ("All Portfolio" view)', () => {
  const PORTFOLIO = { id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1', upload_template_id: null, flex_template_status: null, status: 'Active' };
  const HOLDING = {
    portfolio_id: '1', id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '150',
    sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1500', gain_loss: '500', return_pct: '50',
    allocation_pct: null, price_updated_at: '2026-11-20T10:00:00Z', today_change_dollar: null, today_change_percent: null,
  };

  test('403 when the caller holds neither portfolio_upload:legacy nor :flex', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] }); // requireAnyPermission
    const res = await request(app).get('/portfolios/consolidated').set('Cookie', authCookie);
    expect(res.status).toBe(403);
  });

  test('200 with the merged view - and "consolidated" is never captured by /:id', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] }) // requireAnyPermission
      .mockResolvedValueOnce({ rows: [PORTFOLIO] })          // listPortfolios
      .mockResolvedValueOnce({ rows: [HOLDING] })            // holdings
      .mockResolvedValueOnce({ rows: [{ amount: '250' }] })  // cash
      .mockResolvedValueOnce({ rows: [] });                  // cached history
    const res = await request(app).get('/portfolios/consolidated').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.body.portfolio.id).toBe('consolidated');
    expect(res.body.portfolio.holdings[0]).toMatchObject({ symbol: 'AAPL', quantity: 10, currentValue: 1500 });
    expect(res.body.portfolio.cashAmount).toBe(250);
    expect(res.body.portfolio.totalPortfolioValue).toBe(1750);
  });

  test('the ids query param narrows the included portfolios, and junk ids are dropped', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] })
      .mockResolvedValueOnce({ rows: [PORTFOLIO, { ...PORTFOLIO, id: '2', name: 'Other' }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get('/portfolios/consolidated?ids=2,abc,%27%3B--').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.body.portfolio.includedPortfolios.map((p: { id: string }) => p.id)).toEqual(['2']);
  });
});

describe('CSV download routes (2026-12)', () => {
  const PORTFOLIO = { id: '1', name: 'Fidelity Main', broker: null, created_at: 't1', updated_at: 't1', upload_template_id: null, flex_template_status: null, status: 'Active' };
  const HOLDING = {
    id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '150',
    sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1500', gain_loss: '500', return_pct: '50',
    allocation_pct: null, price_updated_at: '2026-11-20T10:00:00Z', today_change_dollar: null, today_change_percent: null,
  };

  test('GET /portfolios/:id/export.csv returns a CSV attachment with the holding and the CASH row', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [PORTFOLIO] })                         // portfolio
      .mockResolvedValueOnce({ rows: [HOLDING] })                           // holdings
      .mockResolvedValueOnce({ rows: [{ amount: '250' }] })                 // cash
      .mockResolvedValueOnce({ rows: [] })                                  // cached history
      .mockResolvedValueOnce({ rows: [{ symbol: 'AAPL', market_cap: '3000000000000', is_etf: false }] }); // m_tickers
    const res = await request(app).get('/portfolios/1/export.csv').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="Fidelity_Main_\d{4}-\d{2}-\d{2}\.csv"$/);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0].startsWith('portfolio_name,symbol,name,asset_type')).toBe(true);
    expect(lines[1]).toContain('Fidelity Main,AAPL,Apple,Stock,Tech,10,100.00,150.00,1000,1500,500,50.00');
    expect(lines[1]).toContain(',3000000000000,');
    expect(lines[2]).toContain('CASH');
    expect(lines[2]).toContain(',250,');
  });

  test('GET /portfolios/:id/export.csv is 404 for a portfolio the caller does not own', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).get('/portfolios/999/export.csv').set('Cookie', authCookie);
    expect(res.status).toBe(404);
  });

  test('GET /portfolios/consolidated/export.csv is 403 without a Portfolio Upload permission', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] }); // requireAnyPermission
    const res = await request(app).get('/portfolios/consolidated/export.csv').set('Cookie', authCookie);
    expect(res.status).toBe(403);
  });

  test('GET /portfolios/consolidated/export.csv adds a Y column per portfolio - and is not captured by /:id/export.csv', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ '?column?': 1 }] })                 // requireAnyPermission
      .mockResolvedValueOnce({ rows: [PORTFOLIO, { ...PORTFOLIO, id: '2', name: 'Roth' }] }) // listPortfolios
      .mockResolvedValueOnce({ rows: [{ ...HOLDING, portfolio_id: '1' }] }) // holdings
      .mockResolvedValueOnce({ rows: [] })                                  // cash
      .mockResolvedValueOnce({ rows: [] })                                  // cached history
      .mockResolvedValueOnce({ rows: [] });                                 // m_tickers
    const res = await request(app).get('/portfolios/consolidated/export.csv').set('Cookie', authCookie);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/All_Portfolio_\d{4}-\d{2}-\d{2}\.csv/);
    const lines = res.text.trim().split('\r\n');
    expect(lines[0].endsWith(',in_Fidelity Main,in_Roth')).toBe(true);
    expect(lines[1].endsWith(',Y,')).toBe(true);
    expect(lines[0]).not.toContain('held_in');
  });
});

describe('POST /portfolios/consolidated/refresh-prices', () => {
  const PORTFOLIO = { id: '1', name: 'Fidelity', broker: null, created_at: 't1', updated_at: 't1', upload_template_id: null, flex_template_status: null, status: 'Active' };
  const HOLDING_ROW = {
    id: 'h1', symbol: 'AAPL', name: 'Apple', quantity: '10', purchase_price: '100', current_price: '100',
    sector: 'Tech', purchase_date: null, cost_basis: '1000', current_value: '1000', gain_loss: '0',
    return_pct: '0', allocation_pct: null, price_updated_at: null, today_change_dollar: null, today_change_percent: null,
  };
  function routeQueries() {
    mockQuery.mockImplementation((sql: string, params: unknown[]) => {
      if (sql.includes('FROM users_roles ur')) return Promise.resolve({ rows: [{ '?column?': 1 }] });
      if (sql.includes('FROM tx_portfolios WHERE user_id')) return Promise.resolve({ rows: [PORTFOLIO] });
      if (sql.includes('SELECT id FROM tx_portfolios')) return Promise.resolve({ rows: [{ id: params[0] }] });
      if (sql.includes('FROM tx_holdings h')) return Promise.resolve({ rows: [HOLDING_ROW] });
      if (sql.includes('UPDATE tx_holdings')) return Promise.resolve({ rows: [{ price_updated_at: '2026-11-27T00:00:00Z' }] });
      return Promise.resolve({ rows: [] });
    });
  }

  test('403 without portfolio_upload:legacy or :flex', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const res = await request(app).post('/portfolios/consolidated/refresh-prices').set('Cookie', authCookie).send({});
    expect(res.status).toBe(403);
  });

  test('200, and logs ONE usage event with the summed real call counts', async () => {
    routeQueries();
    mockGetQuotes.mockResolvedValue({ quotes: { AAPL: { price: 150, changeDollar: 5, changePercent: 3, name: 'Apple' } }, realCalls: 1 });
    mockGetHistorical.mockResolvedValue({ bars: [{ date: '2026-11-20', close: 149, low: 148 }], realCalls: 1 });

    const res = await request(app).post('/portfolios/consolidated/refresh-prices').set('Cookie', authCookie).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ refreshedCount: 1, failedCount: 0 });
    expect(res.body.performanceHistory.AAPL).toEqual([{ date: '2026-11-20', close: 149, low: 148 }]);
    expect(mockLogUsage).toHaveBeenCalledTimes(1);
    expect(mockLogUsage).toHaveBeenCalledWith('user-1', 'portfolio_refresh', { fmp_quote: 1, fmp_historical: 1 });
  });

  test('503 when the caller has no FMP key on file', async () => {
    mockGetDecryptedKey.mockRejectedValue(new userSubscription.MissingUserApiKeyError('No fmp API key on file.'));
    routeQueries();
    const res = await request(app).post('/portfolios/consolidated/refresh-prices').set('Cookie', authCookie).send({});
    expect(res.status).toBe(503);
    expect(mockLogUsage).not.toHaveBeenCalled();
  });
});
