import { describe, expect, test, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as client from '../api/client';
import RefreshFailureNotice from './RefreshFailureNotice';

function renderNotice(props: React.ComponentProps<typeof RefreshFailureNotice>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}><RefreshFailureNotice {...props} /></QueryClientProvider>);
}

afterEach(() => vi.restoreAllMocks());

describe('RefreshFailureNotice', () => {
  test('renders nothing when there are no failures', () => {
    const { container } = renderNotice({ failures: [], attempted: 10, portfolioLabel: 'P' });
    expect(container).toBeEmptyDOMElement();
  });

  test('shows counts and reasons, then files a support ticket with the details', async () => {
    const spy = vi.spyOn(client, 'apiFetch').mockResolvedValue({ ticket: { id: '1' } });
    renderNotice({
      failures: [
        { symbol: 'NVDA', kind: 'quote', reason: 'timeout' },
        { symbol: 'NVDA', kind: 'history', reason: 'timeout' },
        { symbol: 'BA', kind: 'quote', reason: 'rate_limit' },
      ],
      attempted: 85, portfolioLabel: 'All Portfolio',
    });
    expect(screen.getByTestId('refresh-failure-banner')).toHaveTextContent('2 of 85 symbols');
    expect(screen.getByTestId('refresh-failure-banner')).toHaveTextContent('timeout');

    await userEvent.type(screen.getByLabelText('Note for admin'), 'urgent');
    await userEvent.click(screen.getByTestId('refresh-failure-banner-report'));

    expect(await screen.findByTestId('refresh-failure-banner-sent')).toBeInTheDocument();
    const [url, opts] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/support/tickets');
    const sent = JSON.parse(String(opts.body));
    expect(sent.subject).toBe('Refresh Prices: 2 of 85 symbols failed to load');
    expect(sent.body).toContain('NVDA, BA');
    expect(sent.body).toContain('User note: urgent');
  });
});
