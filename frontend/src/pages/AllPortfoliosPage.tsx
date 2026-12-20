import { useMemo, useState } from 'react';
import { useConsolidatedPortfolio, usePortfolios, useRefreshConsolidatedPrices } from '../api/portfolios';
import type { PortfolioSummary, RefreshPricesResult } from '../api/portfolios';
import { useSession } from '../api/auth';
import { ApiError } from '../api/client';
import { describePricesAsOf } from '../lib/format';
import RefreshFailureNotice from '../components/RefreshFailureNotice';
import DownloadCsvButton from '../components/DownloadCsvButton';
import { hasNextSectors } from '../lib/sectorBars';
import KpiCards from '../components/KpiCards';
import AllocationChart, { AllocationModeToggle } from '../components/AllocationChart';
import type { AllocationMode } from '../components/AllocationChart';
import PerformanceChart from '../components/PerformanceChart';
import HoldingsTable from '../components/HoldingsTable';
import StockPreviewChart from '../components/StockPreviewChart';

// "All Portfolio" (Portfolio tab's third sub-tab, 2026-11-27): one read-only, merged view of every
// Active portfolio the user owns - Legacy and Flex alike. Nothing here is stored; the backend
// computes the merge on every request (GET /portfolios/consolidated).
//
// Which portfolios are included is a per-browser convenience, remembered in localStorage. We store
// the EXCLUDED ids (not the included ones) so a portfolio created later is included by default.
// Every read/write is wrapped - storage can be empty/blocked (private window, cleared site data)
// and the page must work identically without it.
function storageKey(userId: string | undefined): string {
  return `all-portfolio-excluded:${userId ?? 'anon'}`;
}

function loadExcluded(userId: string | undefined): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function saveExcluded(userId: string | undefined, excluded: Set<string>): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify([...excluded]));
  } catch { /* storage unavailable - the choice just won't be remembered */ }
}

function portfolioTypeLabel(p: PortfolioSummary): string {
  return p.flexTemplateStatus === null ? 'Legacy' : 'Flex';
}

export default function AllPortfoliosPage() {
  const { data: session } = useSession();
  const userId = session?.id;
  const { data: portfolios, isLoading: portfoliosLoading } = usePortfolios();

  const [excludedState, setExcludedState] = useState<{ userId: string | undefined; ids: Set<string> } | null>(null);
  // Re-read storage if the session identity changes (e.g. Login-as), rather than carrying one
  // person's selection into another's view.
  const stored = useMemo(() => loadExcluded(userId), [userId]);
  const excluded = excludedState && excludedState.userId === userId ? excludedState.ids : stored;

  const [previewSymbol, setPreviewSymbol] = useState<string | null>(null);
  const [allocationMode, setAllocationMode] = useState<AllocationMode>('todayDollar');

  const includedIds = useMemo(
    () => (portfolios ? portfolios.filter((p) => !excluded.has(p.id)).map((p) => p.id) : null),
    [portfolios, excluded],
  );
  const includedKey = includedIds ? [...includedIds].sort().join(',') : null;

  const { data: portfolio, isLoading: consolidatedLoading, isError, error } = useConsolidatedPortfolio(includedIds);
  const refresh = useRefreshConsolidatedPrices(includedIds ?? []);

  // The last Refresh Prices click's history, tagged with the selection it was for - so ticking a
  // different set of portfolios never shows history computed for another set.
  const [refreshState, setRefreshState] = useState<{ key: string | null; result: RefreshPricesResult; failedCount: number } | null>(null);
  const refreshResult = refreshState && refreshState.key === includedKey ? refreshState.result : undefined;
  const failedCount = refreshState && refreshState.key === includedKey ? refreshState.failedCount : 0;

  function toggle(id: string) {
    const next = new Set(excluded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setExcludedState({ userId, ids: next });
    saveExcluded(userId, next);
  }

  function handleRefresh() {
    if (!includedIds || includedIds.length === 0) return;
    const keyAtClick = includedKey;
    refresh.mutate(undefined, {
      onSuccess: (res) =>
        setRefreshState({ key: keyAtClick, result: { holdings: [], performanceHistory: res.performanceHistory, failures: res.failures, symbolsAttempted: res.symbolsAttempted }, failedCount: res.failedCount }),
    });
  }

  // The OLDEST refresh across the merged holdings (the backend already reports each merged row's
  // oldest contributing refresh) - same "don't overclaim freshness" rule as the Dashboard.
  const pricesAsOf = portfolio ? describePricesAsOf(portfolio.holdings.map((h) => h.priceUpdatedAt)) : null;

  const total = portfolios?.length ?? 0;
  const includedCount = includedIds?.length ?? 0;

  return (
    <>
      <main className="flex flex-col gap-6 p-4 sm:p-6">
        <RefreshFailureNotice failures={refreshState && refreshState.key === includedKey ? refreshState.result.failures : undefined} attempted={refreshState?.result.symbolsAttempted} portfolioLabel="All Portfolio" />
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2" data-testid="all-portfolio-toggles">
              {(portfolios ?? []).map((p) => {
                const checked = !excluded.has(p.id);
                return (
                  <label
                    key={p.id}
                    className={`inline-flex cursor-pointer items-center gap-2 rounded-btn border px-3 py-1.5 text-sm transition-colors ${
                      checked ? 'border-accent bg-accent/10 text-text-primary' : 'border-border text-text-secondary hover:bg-bg-primary'
                    }`}
                  >
                    <input type="checkbox" checked={checked} onChange={() => toggle(p.id)} aria-label={`Include ${p.name}`} />
                    <span>{p.name}</span>
                    <span className="text-xs text-text-muted">{portfolioTypeLabel(p)}</span>
                  </label>
                );
              })}
            </div>
            {total > 0 && (
              <p className="text-xs text-text-muted" data-testid="all-portfolio-included-count">
                {includedCount} of {total} {total === 1 ? 'portfolio' : 'portfolios'} included
              </p>
            )}
          </div>

          {includedCount > 0 && (
            <div className="flex flex-wrap items-start gap-3">
            <DownloadCsvButton
              path={`/portfolios/consolidated/export.csv?ids=${(includedIds ?? []).join(',')}`}
              fileLabel="All Portfolio"
            />
            <div className="flex flex-col items-end gap-1">
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refresh.isPending}
                className="rounded-btn bg-accent px-3 py-1.5 text-sm text-white transition-colors hover:bg-accent-hover disabled:opacity-60"
              >
                {refresh.isPending ? 'Refreshing…' : 'Refresh Prices'}
              </button>
              {refresh.isError && (
                <p className="text-xs text-danger">
                  {refresh.error instanceof ApiError ? refresh.error.message : 'Refresh failed.'}
                </p>
              )}
              {failedCount > 0 && (
                <p className="text-xs text-warning">
                  {failedCount} {failedCount === 1 ? 'portfolio' : 'portfolios'} could not be refreshed.
                </p>
              )}
              {pricesAsOf && (
                <p className="text-xs text-text-muted">
                  Prices as of {pricesAsOf.label}
                  {pricesAsOf.notUpdated > 0 && <span className="text-warning"> · {pricesAsOf.notUpdated} of {pricesAsOf.total} not updated</span>}
                </p>
              )}
            </div>
            </div>
          )}
        </div>

        {portfolio && portfolio.possibleDuplicates.length > 0 && (
          <div role="alert" data-testid="all-portfolio-duplicate-warning" className="rounded-card border border-warning/40 bg-warning/10 p-3 text-sm text-text-primary">
            <p className="font-medium">Possible duplicate portfolios</p>
            <ul className="mt-1 list-disc pl-5 text-text-secondary">
              {portfolio.possibleDuplicates.map((d) => (
                <li key={d.portfolioIds.join('-')}>
                  “{d.portfolioNames[0]}” and “{d.portfolioNames[1]}” hold identical quantities for {d.matchingSymbols} of {d.ofSymbols} symbols.
                </li>
              ))}
            </ul>
            <p className="mt-1 text-xs text-text-muted">If these are the same account, untick one so it isn't counted twice.</p>
          </div>
        )}

        {portfoliosLoading && <p className="text-sm text-text-secondary">Loading portfolios…</p>}
        {!portfoliosLoading && total === 0 && (
          <p className="text-sm text-text-secondary">You have no portfolios yet — create one in the Legacy or Flex tab first.</p>
        )}
        {total > 0 && includedCount === 0 && (
          <p className="text-sm text-text-secondary">Tick at least one portfolio above to see the combined view.</p>
        )}

        {includedCount > 0 && consolidatedLoading && <p className="text-sm text-text-secondary">Loading combined view…</p>}
        {includedCount > 0 && isError && (
          <p className="text-sm text-danger">{error instanceof ApiError ? error.message : 'Could not load the combined view.'}</p>
        )}

        {includedCount > 0 && portfolio && (
          <>
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="flex min-w-0 flex-col gap-2">
                <KpiCards portfolio={portfolio} group="allocation" />
                <div className="rounded-card bg-bg-card p-4 shadow-card">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-text-primary">Allocation</h2>
                    <AllocationModeToggle mode={allocationMode} onChange={setAllocationMode} showNextSectors={hasNextSectors(portfolio.holdings)} />
                  </div>
                  <div className="h-96">
                    <AllocationChart holdings={portfolio.holdings} mode={allocationMode} minStockValue={portfolio.chartMinStockValue} />
                  </div>
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-2">
                <KpiCards portfolio={portfolio} group="performance" />
                <div className="flex flex-1 flex-col rounded-card bg-bg-card p-4 shadow-card">
                  <div className="min-h-0 flex-1">
                    <PerformanceChart holdings={portfolio.holdings} refreshResult={refreshResult} cachedHistory={portfolio.performanceHistory} minStockValue={portfolio.chartMinStockValue} />
                  </div>
                </div>
              </div>
            </div>

            <div>
              <h2 className="mb-3 text-sm font-semibold text-text-primary">Holdings</h2>
              <HoldingsTable holdings={portfolio.holdings} onSymbolClick={setPreviewSymbol} />
            </div>
          </>
        )}
      </main>

      {previewSymbol && <StockPreviewChart symbol={previewSymbol} onClose={() => setPreviewSymbol(null)} />}
    </>
  );
}
