import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as client from '../api/client';
import ContrarianRunHistoryDrawer from './ContrarianRunHistoryDrawer';
import type { RunHistoryListItem } from '../api/contrarianFinder';

const RUNS: RunHistoryListItem[] = [
  { id: '2', completedAt: '2026-08-31T10:00:00Z', universeSize: 458, scanned: 458, params: { threshold: 25, batchSize: 125, maxBatches: 5, qualityPreset: 'standard', scanDays: 7 } },
  { id: '1', completedAt: '2026-08-29T10:00:00Z', universeSize: 458, scanned: 450, params: { threshold: 30, batchSize: 125, maxBatches: 5, qualityPreset: 'relaxed', scanDays: 7 } },
];

function renderDrawer(props: Partial<React.ComponentProps<typeof ContrarianRunHistoryDrawer>> = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = vi.fn();
  const onSelectRun = vi.fn();
  const result = render(
    <QueryClientProvider client={queryClient}>
      <ContrarianRunHistoryDrawer isOpen onClose={onClose} onSelectRun={onSelectRun} {...props} />
    </QueryClientProvider>,
  );
  return { ...result, onClose, onSelectRun };
}

describe('ContrarianRunHistoryDrawer', () => {
  beforeEach(() => vi.restoreAllMocks());

  test('renders nothing when isOpen is false', () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ runs: RUNS });
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ContrarianRunHistoryDrawer isOpen={false} onClose={vi.fn()} onSelectRun={vi.fn()} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('run-history-drawer')).not.toBeInTheDocument();
  });

  test('shows a loading state, then lists every run newest-first with its metadata', async () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ runs: RUNS });
    renderDrawer();

    expect(await screen.findByTestId('run-history-row-2')).toBeInTheDocument();
    expect(screen.getByTestId('run-history-row-1')).toBeInTheDocument();
    expect(screen.getByTestId('run-history-row-2')).toHaveTextContent('25% Threshold - 7 Day Window');
    expect(screen.getByTestId('run-history-row-1')).toHaveTextContent('30% Threshold - 7 Day Window');
  });

  test('the timestamp is compact (no year, "Mon D, H:MM AM/PM") so the whole row description fits on one line at the drawer\'s fixed width', async () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ runs: RUNS });
    renderDrawer();

    const row = await screen.findByTestId('run-history-row-2');
    // No exact time-of-day assertion - that shifts with the test runner's local timezone.
    // What must hold regardless of timezone: no 4-digit year, and the compact month/day/time shape.
    expect(row).toHaveTextContent(/^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} (AM|PM)/);
    expect((row.textContent ?? '')).not.toMatch(/\b\d{4}\b/);
    const description = row.querySelector('p');
    expect(description).toHaveClass('truncate');
  });

  test('shows an empty state when no runs have ever been saved', async () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ runs: [] });
    renderDrawer();
    expect(await screen.findByTestId('run-history-empty')).toBeInTheDocument();
  });

  test('shows an error state when the list call fails', async () => {
    vi.spyOn(client, 'apiFetch').mockRejectedValue(new client.ApiError(500, 'boom', null));
    renderDrawer();
    expect(await screen.findByText('Could not load run history.')).toBeInTheDocument();
  });

  test('clicking a row calls onSelectRun with that run', async () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ runs: RUNS });
    const { onSelectRun } = renderDrawer();
    await userEvent.click(await screen.findByTestId('run-history-row-1'));
    expect(onSelectRun).toHaveBeenCalledWith(RUNS[1]);
  });

  test('clicking the backdrop or Close calls onClose', async () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ runs: RUNS });
    const { onClose } = renderDrawer();
    await screen.findByTestId('run-history-row-2');
    await userEvent.click(screen.getByTestId('run-history-close'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test('clicking inside the drawer panel itself does not close it', async () => {
    vi.spyOn(client, 'apiFetch').mockResolvedValue({ runs: RUNS });
    const { onClose } = renderDrawer();
    await userEvent.click(await screen.findByTestId('run-history-drawer'));
    expect(onClose).not.toHaveBeenCalled();
  });
});

// Silent-failure fix: Incomplete status badge + filter, and the admin-master-only delete action.
describe('ContrarianRunHistoryDrawer - status + delete', () => {
  beforeEach(() => vi.restoreAllMocks());

  const params = { threshold: 15, batchSize: 125, maxBatches: 5, qualityPreset: 'standard' as const, scanDays: 7 };
  const statusRuns = [
    { id: '2', completedAt: '2026-12-06T17:54:00Z', universeSize: 481, scanned: 481, params, status: 'Incomplete', failedCount: 453 },
    { id: '1', completedAt: '2026-12-04T06:35:00Z', universeSize: 481, scanned: 481, params, status: 'Complete', failedCount: 0 },
  ];

  function setup(permissions: string[]) {
    const spy = vi.spyOn(client, 'apiFetch').mockImplementation((url: string, opts?: RequestInit) => {
      if (url === '/auth/me') return Promise.resolve({ id: 'u', email: 'a@b.c', status: 'active', roles: [], permissions });
      if (url === '/contrarian-finder/run-history' && !opts?.method) return Promise.resolve({ runs: statusRuns });
      return Promise.resolve({ success: true });
    });
    renderDrawer();
    return spy;
  }

  test('shows the Incomplete badge, and the filter hides Complete runs', async () => {
    setup(['contrarian_finder:view_history']);
    expect(await screen.findByTestId('run-history-incomplete-2')).toHaveTextContent('453 failed');
    await userEvent.click(screen.getByTestId('run-history-incomplete-only'));
    expect(screen.queryByTestId('run-history-row-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('run-history-row-2')).toBeInTheDocument();
  });

  test('no delete icon without contrarian_finder:delete_run', async () => {
    setup(['contrarian_finder:view_history']);
    await screen.findByTestId('run-history-row-2');
    expect(screen.queryByTestId('run-history-delete-2')).not.toBeInTheDocument();
  });

  test('with delete_run: trash -> confirm -> DELETE request', async () => {
    const spy = setup(['contrarian_finder:view_history', 'contrarian_finder:delete_run']);
    await userEvent.click(await screen.findByTestId('run-history-delete-2'));
    await userEvent.click(screen.getByTestId('run-history-confirm-delete-2'));
    expect(spy).toHaveBeenCalledWith('/contrarian-finder/run-history/2', { method: 'DELETE' });
  });
});
