import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as client from '../api/client';
import AllPortfoliosPage from './AllPortfoliosPage';
import type { ConsolidatedPortfolioDetail, PortfolioSummary } from '../api/portfolios';

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AllPortfoliosPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const SUMMARY_BASE = { broker: null, createdAt: 't1', updatedAt: 't1', uploadTemplateId: null, status: 'Active' as const };
const PORTFOLIOS: PortfolioSummary[] = [
  { ...SUMMARY_BASE, id: '1', name: 'Fidelity', flexTemplateStatus: null },
  { ...SUMMARY_BASE, id: '2', name: 'Empower', flexTemplateStatus: 'Flex', uploadTemplateId: 't9' },
];

function consolidated(overrides: Partial<ConsolidatedPortfolioDetail> = {}): ConsolidatedPortfolioDetail {
  return {
    ...SUMMARY_BASE, id: 'consolidated', name: 'All Portfolio', flexTemplateStatus: null,
    cashAmount: 100, totalHoldingsValue: 20000, totalCostBasis: 15000, totalGainLoss: 5000, totalPortfolioValue: 20100,
    performanceHistory: {},
    includedPortfolios: [{ id: '1', name: 'Fidelity' }, { id: '2', name: 'Empower' }],
    possibleDuplicates: [],
    holdings: [
      {
        id: 'consolidated:ITB', symbol: 'ITB', name: 'iShares Home Construction', quantity: 135, purchasePrice: 100, currentPrice: 148,
        sector: 'Industrials', purchaseDate: null, costBasis: 13500, currentValue: 20000, gainLoss: 6500, returnPct: 48,
        allocationPct: 100, priceUpdatedAt: '2026-11-20T10:00:00Z', todayChangeDollar: null, todayChangePercent: null,
        heldIn: [
          { portfolioId: '2', portfolioName: 'Empower', quantity: 90 },
          { portfolioId: '1', portfolioName: 'Fidelity', quantity: 45 },
        ],
      },
    ],
    ...overrides,
  };
}

function mockApi(opts: { portfolios?: PortfolioSummary[]; consolidated?: ConsolidatedPortfolioDetail; refreshResponse?: unknown } = {}) {
  return vi.spyOn(client, 'apiFetch').mockImplementation((url: string) => {
    if (url === '/auth/me') return Promise.resolve({ id: 'u1', email: 'a@b.com', roles: ['user'], permissions: ['portfolio_upload:legacy'] });
    if (url === '/portfolios') return Promise.resolve({ portfolios: opts.portfolios ?? PORTFOLIOS });
    if (url.startsWith('/portfolios/consolidated?')) return Promise.resolve({ portfolio: opts.consolidated ?? consolidated() });
    if (url === '/portfolios/consolidated/refresh-prices') {
      return Promise.resolve(opts.refreshResponse ?? { performanceHistory: {}, refreshedCount: 2, failedCount: 0 });
    }
    return Promise.resolve({});
  });
}

describe('AllPortfoliosPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  test('shows one tick-box per portfolio (all ticked), the included count, and the merged holdings', async () => {
    const spy = mockApi();
    renderPage();

    expect(await screen.findByLabelText('Include Fidelity')).toBeChecked();
    expect(screen.getByLabelText('Include Empower')).toBeChecked();
    expect(screen.getByTestId('all-portfolio-included-count')).toHaveTextContent('2 of 2 portfolios included');
    expect(await screen.findByText('Holdings')).toBeInTheDocument();
    expect(screen.getByTestId('holdings-row-ITB')).toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith('/portfolios/consolidated?ids=1%2C2');
  });

  test('the merged table has a "Held in" column and no Transaction History tab (it is portfolio-specific)', async () => {
    mockApi();
    renderPage();

    await screen.findByTestId('holdings-row-ITB');
    expect(screen.getByRole('columnheader', { name: 'Held in' })).toBeInTheDocument();
    expect(within(screen.getByTestId('holdings-row-ITB')).getByText('2 portfolios')).toBeInTheDocument();
    expect(screen.queryByTestId('holdings-tab-history')).not.toBeInTheDocument();
  });

  test('unticking a portfolio re-requests the view with only the remaining ids, and updates the count', async () => {
    const spy = mockApi();
    renderPage();

    await userEvent.click(await screen.findByLabelText('Include Empower'));

    expect(screen.getByLabelText('Include Empower')).not.toBeChecked();
    expect(screen.getByTestId('all-portfolio-included-count')).toHaveTextContent('1 of 2 portfolios included');
    await waitFor(() => expect(spy).toHaveBeenCalledWith('/portfolios/consolidated?ids=1'));
  });

  test('the selection is remembered across a remount (excluded ids kept in localStorage), per user', async () => {
    mockApi();
    const first = renderPage();
    await userEvent.click(await screen.findByLabelText('Include Empower'));
    await waitFor(() => expect(localStorage.getItem('all-portfolio-excluded:u1')).toBe('["2"]'));
    first.unmount();

    mockApi();
    renderPage();
    expect(await screen.findByLabelText('Include Empower')).not.toBeChecked();
    expect(screen.getByLabelText('Include Fidelity')).toBeChecked();
  });

  test('works even when storage is unavailable (a throwing localStorage never breaks the page)', async () => {
    mockApi();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    renderPage();

    await userEvent.click(await screen.findByLabelText('Include Empower'));
    expect(screen.getByLabelText('Include Empower')).not.toBeChecked();
  });

  test('with nothing ticked it shows a hint and never requests the combined view', async () => {
    const spy = mockApi();
    renderPage();

    await userEvent.click(await screen.findByLabelText('Include Fidelity'));
    await userEvent.click(screen.getByLabelText('Include Empower'));

    expect(screen.getByText(/tick at least one portfolio/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh Prices' })).not.toBeInTheDocument();
    expect(spy.mock.calls.filter(([u]) => String(u).startsWith('/portfolios/consolidated?ids=1%2C2')).length).toBeGreaterThan(0);
    expect(spy.mock.calls.some(([u]) => u === '/portfolios/consolidated?ids=')).toBe(false);
  });

  test('with no portfolios at all it explains where to create one', async () => {
    mockApi({ portfolios: [] });
    renderPage();
    expect(await screen.findByText(/no portfolios yet/i)).toBeInTheDocument();
  });

  test('shows a "possible duplicate" warning naming both portfolios, and does not block anything', async () => {
    mockApi({
      consolidated: consolidated({
        possibleDuplicates: [{ portfolioIds: ['1', '2'], portfolioNames: ['Fidelity', 'Empower'], matchingSymbols: 9, ofSymbols: 10 }],
      }),
    });
    renderPage();

    const warning = await screen.findByTestId('all-portfolio-duplicate-warning');
    expect(warning).toHaveTextContent('Fidelity');
    expect(warning).toHaveTextContent('Empower');
    expect(warning).toHaveTextContent('9 of 10 symbols');
    expect(screen.getByTestId('holdings-row-ITB')).toBeInTheDocument();
  });

  test('no warning is shown when there are no possible duplicates', async () => {
    mockApi();
    renderPage();
    await screen.findByTestId('holdings-row-ITB');
    expect(screen.queryByTestId('all-portfolio-duplicate-warning')).not.toBeInTheDocument();
  });

  test('shows the OLDEST price timestamp as "Prices as of"', async () => {
    mockApi();
    renderPage();
    expect(await screen.findByText(/prices as of/i)).toBeInTheDocument();
  });

  test('Refresh Prices posts only the INCLUDED ids and reports a partial failure', async () => {
    const spy = mockApi({ refreshResponse: { performanceHistory: {}, refreshedCount: 1, failedCount: 1 } });
    renderPage();

    await userEvent.click(await screen.findByLabelText('Include Empower'));
    await userEvent.click(await screen.findByRole('button', { name: 'Refresh Prices' }));

    await waitFor(() => expect(spy).toHaveBeenCalledWith('/portfolios/consolidated/refresh-prices', { method: 'POST', body: JSON.stringify({ ids: ['1'] }) }));
    expect(await screen.findByText(/1 portfolio could not be refreshed/i)).toBeInTheDocument();
  });
});
