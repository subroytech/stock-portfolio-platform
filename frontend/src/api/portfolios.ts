import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from './client';
import type { PerformanceBar } from '../lib/performanceMath';
import type { ColumnMapping, CashConfig } from './portfolioTemplates';
import { FLEX_QUOTA_STATUS_QUERY_KEY } from './flexQuota';

// Portfolio Upload - Flex (CLAUDE.md's "Portfolio Upload - Flex" section) - null for every
// portfolio created through today's Legacy import, unchanged.
export type FlexTemplateStatus = 'Flex' | 'Flex-Err' | null;

// Lifecycle status (migration 072). Only 'Active' portfolios reach the owner's own list; the other
// two are admin-visible only (Admin - Portfolio Admin - Manage Portfolio).
export type PortfolioStatus = 'Active' | 'In-Active' | 'Soft-Delete';

export interface PortfolioSummary {
  id: string;
  name: string;
  broker: string | null;
  createdAt: string;
  updatedAt: string;
  uploadTemplateId: string | null;
  flexTemplateStatus: FlexTemplateStatus;
  status: PortfolioStatus;
}

export interface PortfolioHolding {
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
  // Position-level (quantity * per-share) dollar/percent change for the day,
  // persisted in tx_holdings alongside priceUpdatedAt (backend migration
  // 014) - null until the holding's first refresh. Unlike the mutation-only
  // RefreshedHolding fields below, this is DB-backed: available on every
  // GET /portfolios/:id, surviving a portfolio switch or a page reload.
  todayChangeDollar: number | null;
  todayChangePercent: number | null;
  // Only present on the "All Portfolio" consolidated view's merged rows: which portfolios hold
  // this symbol, and how many shares in each. Absent on every single-portfolio response.
  heldIn?: HeldInEntry[];
}

export interface HeldInEntry {
  portfolioId: string;
  portfolioName: string;
  quantity: number;
}

export interface PortfolioDetail extends PortfolioSummary {
  cashAmount: number;
  holdings: PortfolioHolding[];
  totalHoldingsValue: number;
  totalCostBasis: number;
  totalGainLoss: number;
  totalPortfolioValue: number;
  // Trailing history from the shared daily cache, loaded with the portfolio. Refresh Prices
  // results (RefreshPricesResult.performanceHistory) override this only after an explicit click.
  performanceHistory: Record<string, PerformanceBar[]>;
  // Admin-set (Config Properties) minimum position value for a stock to get a bar in the sector bar
  // charts; 0 = show everything. Optional so older cached/mocked responses still type-check.
  chartMinStockValue?: number;
}

// Mirrors backend/src/services/portfolio.service.ts's RefreshedHolding/
// RefreshPricesResult field-for-field. todayChangeDollar/todayChangePercent
// and performanceHistory only ever reflect the most recent refresh - there's
// no auto-refresh hook, matching the source app's "Today ($)" precondition.
export interface RefreshedHolding {
  id: string;
  symbol: string;
  currentPrice: number;
  currentValue: number;
  gainLoss: number;
  returnPct: number;
  allocationPct: number | null;
  priceUpdatedAt: string | null;
  todayChangeDollar: number | null;
  todayChangePercent: number | null;
}

// FMP calls that failed to load during a refresh (previously swallowed silently).
export interface RefreshFailure {
  symbol: string;
  kind: 'quote' | 'history';
  reason: string;
}

export interface RefreshPricesResult {
  holdings: RefreshedHolding[];
  performanceHistory: Record<string, PerformanceBar[]>;
  failures?: RefreshFailure[];
  symbolsAttempted?: number;
}

export interface ImportResult {
  holdingsCount: number;
  cashAmount: number;
  actionsLogged: number;
  uploadId: string;
}

// Matches backend/src/services/parser.service.ts's HoldingEntry — the
// as-parsed shape, before portfolio.service.ts adds DB fields (id,
// allocationPct, priceUpdatedAt) on a real import.
export interface ParsedHoldingEntry {
  symbol: string;
  name: string;
  quantity: number;
  purchasePrice: number;
  currentPrice: number;
  sector: string;
  purchaseDate: string;
  costBasis: number;
  currentValue: number;
  gainLoss: number;
  returnPct: number;
}

export interface ImportPreviewResult {
  preview: true;
  sourceFormat: string;
  holdings: ParsedHoldingEntry[];
  cashAmount: number;
  errors: string[];
}

export function usePortfolios() {
  return useQuery({
    queryKey: ['portfolios'],
    queryFn: () => apiFetch<{ portfolios: PortfolioSummary[] }>('/portfolios').then((r) => r.portfolios),
  });
}

export function usePortfolio(id: string | null) {
  return useQuery({
    queryKey: ['portfolios', id],
    queryFn: () => apiFetch<{ portfolio: PortfolioDetail }>(`/portfolios/${id}`).then((r) => r.portfolio),
    enabled: id !== null,
  });
}

export interface TransactionHistoryEntry {
  id: string;
  symbol: string;
  name: string | null;
  actionType: 'BUY' | 'SELL';
  quantityDelta: number;
  price: number;
  actionDateTime: string;
}

// Backs the Holdings table's "Transaction History" tab - lazy (enabled only once that tab is
// actually clicked), same "no need to fetch until needed" precedent as useStockUniverse.
export function usePortfolioTransactions(id: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['portfolios', id, 'transactions'],
    queryFn: () => apiFetch<{ transactions: TransactionHistoryEntry[] }>(`/portfolios/${id}/transactions`).then((r) => r.transactions),
    enabled: id !== null && enabled,
  });
}

export function useCreatePortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; broker?: string | null }) => apiFetch<{ portfolio: PortfolioSummary }>('/portfolios', {
      method: 'POST',
      body: JSON.stringify(input),
    }).then((r) => r.portfolio),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['portfolios'] }),
  });
}

// PUT /portfolios/:id — renames tx_portfolios.name (existed server-side since
// Phase 1; this was just never wired up in the frontend). Takes the id at
// call time, not hook-construction time, since PortfolioSelector renders a
// list and any entry in it might be the one being renamed.
export function useUpdatePortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; name: string }) => apiFetch<{ portfolio: PortfolioSummary }>(`/portfolios/${input.id}`, {
      method: 'PUT',
      body: JSON.stringify({ name: input.name }),
    }).then((r) => r.portfolio),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['portfolios'] }),
  });
}

// The owner's Delete action (Lifecycle: Active -> Soft-Delete). Nothing is removed; the portfolio
// simply leaves the owner's list. Same cache handling as useDeletePortfolio below.
export function useSoftDeletePortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<{ success: true }>(`/portfolios/${id}/soft-delete`, { method: 'POST' }),
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: ['portfolios', id] });
      queryClient.invalidateQueries({ queryKey: ['portfolios'], exact: true });
    },
  });
}

export function useDeletePortfolio() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<{ success: true }>(`/portfolios/${id}`, { method: 'DELETE' }),
    onSuccess: (_data, id) => {
      // Removes (not invalidates) the deleted portfolio's own detail query - invalidating it
      // would refetch a resource that no longer exists, producing a real 404. This mutation's
      // own onSuccess runs before mutateAsync resolves, so a caller like
      // FlexResolutionBanner's handleDelete (await mutateAsync(id); onDeleted()) hasn't yet
      // switched the selected portfolio away - usePortfolio(id) is often still mounted and
      // would otherwise refetch immediately. The list query is fine to invalidate normally -
      // it just comes back with one fewer row, no 404 risk.
      queryClient.removeQueries({ queryKey: ['portfolios', id] });
      queryClient.invalidateQueries({ queryKey: ['portfolios'], exact: true });
    },
  });
}

// POST /portfolios/:id/import unconditionally REPLACES all holdings — the
// caller (UploadImportDialog) is responsible for confirming with the user
// before calling this mutation. See Architecture.md's Phase 3 plan.
export function useImportHoldings(portfolioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { filename: string; content: string }) => apiFetch<ImportResult>(`/portfolios/${portfolioId}/import`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios', portfolioId] });
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
    },
  });
}

// Dry run — the backend returns the parsed preview and never opens a DB
// transaction (see portfolio.controller.ts's dryRun branch), so nothing
// needs invalidating on success.
export function usePreviewImport(portfolioId: string) {
  return useMutation({
    mutationFn: (input: { filename: string; content: string }) => apiFetch<ImportPreviewResult>(`/portfolios/${portfolioId}/import`, {
      method: 'POST',
      body: JSON.stringify({ ...input, dryRun: true }),
    }),
  });
}

// "All Portfolio" consolidated view (2026-11-27) - a read-only, computed merge of the caller's own
// Active portfolios. Mirrors backend/src/services/portfolio.service.ts's ConsolidatedPortfolioDetail.
export interface PossibleDuplicate {
  portfolioIds: [string, string];
  portfolioNames: [string, string];
  matchingSymbols: number;
  ofSymbols: number;
}

export interface ConsolidatedPortfolioDetail extends PortfolioDetail {
  includedPortfolios: { id: string; name: string }[];
  possibleDuplicates: PossibleDuplicate[];
}

export interface ConsolidatedRefreshResponse {
  performanceHistory: Record<string, PerformanceBar[]>;
  refreshedCount: number;
  failedCount: number;
  failures?: RefreshFailure[];
  symbolsAttempted?: number;
}

// `ids` null = the portfolio list hasn't loaded yet (query stays disabled). The ids are sorted so
// ticking the same set in a different order reuses the same cache entry. Key sits under
// ['portfolios', ...] on purpose, so every existing invalidation of ['portfolios'] (import,
// refresh, rename, soft-delete) refreshes this view too.
export function useConsolidatedPortfolio(ids: string[] | null) {
  const sorted = ids ? [...ids].sort() : null;
  return useQuery({
    queryKey: ['portfolios', 'consolidated', sorted?.join(',') ?? null],
    queryFn: () =>
      apiFetch<{ portfolio: ConsolidatedPortfolioDetail }>(`/portfolios/consolidated?ids=${encodeURIComponent((sorted ?? []).join(','))}`)
        .then((r) => r.portfolio),
    // An empty selection has nothing to merge - skip the round trip (the page shows its own hint).
    enabled: sorted !== null && sorted.length > 0,
  });
}

export function useRefreshConsolidatedPrices(ids: string[]) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiFetch<ConsolidatedRefreshResponse>('/portfolios/consolidated/refresh-prices', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      }),
    // Prices changed inside every refreshed portfolio, so invalidate the whole ['portfolios'] tree,
    // not just the consolidated entry.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['portfolios'] }),
  });
}

export function useRefreshPrices(portfolioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<RefreshPricesResult>(`/portfolios/${portfolioId}/refresh-prices`, { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['portfolios', portfolioId] }),
  });
}

// Portfolio Upload - Flex (CLAUDE.md's "Portfolio Upload - Flex" section) below.

// Either uploadTemplateId (an existing Approved/own-Pending template) or columnMapping (a
// brand new one, from the mapping wizard) must be given — mirrors backend/src/controllers/
// portfolio.controller.ts's createFlex validation.
export interface CreateFlexInput {
  name: string;
  broker?: string | null;
  uploadTemplateId?: string;
  columnMapping?: ColumnMapping;
  headerRowIndex?: number;
  dataStartColumnIndex?: number;
  footerMarkerColumnIndex?: number;
  footerMarkerText?: string;
  cashConfig?: CashConfig;
  filename: string;
  content: string;
}

export interface FlexCreateResult {
  portfolio: PortfolioSummary;
  importResult: ImportResult;
}

// "Inspect Data" — the mapping wizard's preview step. Pure/no DB write (same guarantee as
// Legacy's usePreviewImport), so it never actually creates a portfolio; a `name` is not
// required at this stage. dryRun: true.
export function useFlexPreview() {
  return useMutation({
    mutationFn: (input: Omit<CreateFlexInput, 'name' | 'broker'>) => apiFetch<ImportPreviewResult>('/portfolios/flex', {
      method: 'POST',
      body: JSON.stringify({ ...input, dryRun: true }),
    }),
  });
}

// The real Create Portfolio action — persists for real (tx_portfolios + tx_holdings) and
// returns a genuine Dashboard-ready portfolio immediately. flexTemplateStatus comes back
// 'Flex-Err' for a brand-new mapping (Save Template is still pending) or 'Flex' immediately
// when uploadTemplateId pointed at an already-proven template.
export function useCreatePortfolioFlex() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateFlexInput) => apiFetch<FlexCreateResult>('/portfolios/flex', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
      queryClient.invalidateQueries({ queryKey: FLEX_QUOTA_STATUS_QUERY_KEY });
    },
  });
}

export interface SaveFlexTemplateInput {
  templateName: string;
  columnMapping: ColumnMapping;
  samplePreview: unknown;
  headerRowIndex: number;
  dataStartColumnIndex: number;
  footerMarkerColumnIndex?: number | null;
  footerMarkerText?: string | null;
  cashConfig?: CashConfig | null;
  howToUseDescription?: string;
}

export interface SaveFlexTemplateResult {
  portfolio: PortfolioSummary;
  template: { id: string; templateName: string; status: string; createdBy: string | null; createdAt: string };
}

// POST /portfolios/:id/flex-template — the forced Save Template action. Only valid while the
// portfolio is genuinely unresolved ('Flex-Err'); the backend 409s otherwise.
export function useSaveFlexTemplate(portfolioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveFlexTemplateInput) => apiFetch<SaveFlexTemplateResult>(`/portfolios/${portfolioId}/flex-template`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios', portfolioId] });
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
      queryClient.invalidateQueries({ queryKey: ['portfolioTemplates'] });
      queryClient.invalidateQueries({ queryKey: FLEX_QUOTA_STATUS_QUERY_KEY });
    },
  });
}

export interface ChangeFlexTemplateInput {
  uploadTemplateId?: string;
  columnMapping?: ColumnMapping;
  headerRowIndex?: number;
  dataStartColumnIndex?: number;
  footerMarkerColumnIndex?: number;
  footerMarkerText?: string;
  cashConfig?: CashConfig;
  filename: string;
  content: string;
}

// PUT /portfolios/:id/flex-template — re-imports against the new mapping/template first (the
// "Inspect Data before swap" rule), then rebinds on success. Also the mechanism for a routine
// re-upload against an already-bound template: pass its own current uploadTemplateId back.
export function useChangeFlexTemplate(portfolioId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ChangeFlexTemplateInput) => apiFetch<FlexCreateResult>(`/portfolios/${portfolioId}/flex-template`, {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['portfolios', portfolioId] });
      queryClient.invalidateQueries({ queryKey: ['portfolios'] });
    },
  });
}
