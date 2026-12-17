import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from './client';

export interface StrengthSignal {
  rsi: number;
  sma20: number;
  sma50: number;
  rr: number;
  kF: number;
  halfKelly: number;
}

export interface ScanResult {
  symbol: string;
  filterFail: boolean;
  noData?: boolean;
  error?: string;
  name?: string;
  sector?: string;
  price?: number;
  mktCap?: number;
  volume?: number;
  avgVol?: number;
  changePct?: number;
  changeSinceDate?: string; // the actual trading-day date changePct is measured from (YYYY-MM-DD)
  mktClosed?: boolean;
  strength?: StrengthSignal | null;
  source?: string;
  // FMP failed to load this symbol (reason code) - distinct from filterFail (loaded, didn't pass).
  fetchError?: string;
}

// Per-batch failure report from POST /scan-batch, accumulated across the whole scan.
export interface ScanFailures {
  failed: number;
  attempted: number;
  byReason: Record<string, number>;
  symbols: string[];
}

export interface BatchScanInput {
  threshold: number;
  batchSize?: number;
  maxBatches?: number;
  qualityPreset?: 'standard' | 'relaxed';
  scanDays?: number;
  // "Run Scan (+ Mkt Cap)" - piggybacks a full ("all", not just missing)
  // m_tickers name/sector/market-cap refresh onto this same scan/batch.
  updateAllTickerData?: boolean;
}

interface TickerRefreshBatchResult {
  updated: number;
  skipped: number;
}

interface BatchScanResponse {
  batchIndex: number;
  totalBatches: number;
  universeSize: number;
  results: ScanResult[];
  tickerRefresh?: TickerRefreshBatchResult;
  // Id of the shared tx_shared_contrarian_run row this batch just started or appended to -
  // threaded back into the next batch's request body so every batch of one run updates the same
  // row (resilient incremental persistence, 2026-09-19). Undefined if the backend's own
  // persistence step failed - the scan itself still succeeded, just without a durability write
  // for that particular batch.
  runRowId?: string;
  failures?: ScanFailures;
}

export interface TickerRefreshProgress {
  completed: number;
  total: number;
}

// The parameters a scan actually ran with — captured once when the scan
// starts and never touched again, so it stays a true historical record even
// if the user keeps adjusting the (still-editable) form controls afterward
// without re-running. Threshold is included even though it's never sent to
// the backend (filtering happens client-side) - it's still a parameter the
// user "overrode" for that run, so it belongs in the same read-only record.
export interface RunParams {
  threshold: number;
  batchSize: number;
  maxBatches: number;
  qualityPreset: 'standard' | 'relaxed';
  scanDays: number;
}

export interface BatchScanData {
  universeSize: number;
  scanned: number;
  results: ScanResult[];
  params: RunParams;
  // ISO timestamp of when this run finished — set client-side the moment a
  // locally-run scan reaches 'done', or sourced from the server record when
  // populated via useLastScanFallback below. Optional only for backward
  // compatibility with whatever's already sitting in a user's sessionStorage
  // from before this field existed.
  completedAt?: string;
}

// Mirrors the backend's LastScanRecord (contrarianFinder.service.ts) — the
// shared, server-persisted "last completed scan," visible to every user
// regardless of who ran it.
export interface LastScanRecord {
  completedAt: string;
  universeSize: number;
  scanned: number;
  params: RunParams;
  results: ScanResult[];
}

// A run's own intended total isn't the raw universe size - a deliberately-scoped smaller run
// (e.g. maxBatches: 2) is just as "complete" once it covers what it set out to, not the whole
// universe. Comparing scanned against this (not universeSize directly) is what lets "X of N"
// tell partial and complete apart correctly, with no separate status column needed (2026-09-19).
export function getRunCompleteness(params: RunParams, scanned: number, universeSize: number): { expectedTotal: number; isComplete: boolean } {
  const expectedTotal = Math.min(universeSize, params.maxBatches * params.batchSize);
  return { expectedTotal, isComplete: scanned >= expectedTotal };
}

export type BatchScanPhase = 'idle' | 'scanning' | 'waiting' | 'done';

export interface BatchScanProgress {
  phase: BatchScanPhase;
  currentBatch: number; // 1-indexed, for display
  totalBatches: number | null; // unknown until the first batch response arrives
  waitRemaining: number; // seconds left in the current inter-batch wait, 0 otherwise
}

// Real (not estimated) rate-limit pacing between batch requests — the
// frontend now orchestrates the scan itself (see contrarianFinder.service.ts's
// header comment for why), one HTTP request per batch, instead of the
// backend holding one request open for the whole scan. Same 62s figure the
// backend used to sleep() server-side. 0 under Vitest so tests don't need to
// juggle fake timers against userEvent/React's act() to exercise the
// multi-batch loop — same test-only-override trick the old backend
// runScan()'s injectable waitSeconds used before batching moved client-side.
// Raised 62 -> 75 on 2026-12-06 for extra rate-limit headroom.
export const BATCH_WAIT_SECONDS = 75;
const WAIT_SECONDS = import.meta.env.MODE === 'test' ? 0 : BATCH_WAIT_SECONDS;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Counts down `seconds` in 1s ticks via onTick, resolving early if
// isCancelled() ever becomes true (component unmounted / a new scan started).
async function waitWithCountdown(seconds: number, onTick: (remaining: number) => void, isCancelled: () => boolean): Promise<void> {
  for (let remaining = seconds; remaining > 0; remaining -= 1) {
    if (isCancelled()) return;
    onTick(remaining);
    await sleep(1000);
  }
  if (!isCancelled()) onTick(0);
}

// Shared cache slot for the last (in-progress or completed) scan's
// aggregated data — written on every batch update, read as this hook's
// lazy initial state, so navigating away from ContrarianFinderPage and back
// (a remount, which would otherwise reset plain useState to nothing) still
// shows the last scan's results instead of an empty page. Same mechanism
// STRENGTH_LIST_QUERY_KEY already uses to survive a Momentum-page visit,
// just also covering "leave and come back to this same page."
export const LAST_SCAN_QUERY_KEY = ['contrarianFinder', 'lastScan'] as const;

// sessionStorage backs the same data so it also survives a full page
// refresh (a reload creates a brand new QueryClient, wiping the cache
// above) — but not a closed tab/browser restart, so stale multi-day-old
// scan data doesn't linger indefinitely the way localStorage would. Only a
// fresh "Run scan" (which clears both) or the tab actually closing ever
// resets this; changing the decline threshold never touches it, since
// filtering happens client-side against whatever `results` is already held.
const LAST_SCAN_STORAGE_KEY = 'contrarianFinder:lastScan';

function readPersistedScanData(): BatchScanData | undefined {
  try {
    const raw = sessionStorage.getItem(LAST_SCAN_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as BatchScanData) : undefined;
  } catch {
    return undefined; // private-browsing storage quota, corrupt JSON, etc. - just skip restoring
  }
}

function persistScanData(data: BatchScanData | undefined): void {
  try {
    if (data) sessionStorage.setItem(LAST_SCAN_STORAGE_KEY, JSON.stringify(data));
    else sessionStorage.removeItem(LAST_SCAN_STORAGE_KEY);
  } catch {
    // non-fatal - the in-memory QueryClient cache still works for same-tab navigation
  }
}

interface LastScanResponse {
  lastScan: LastScanRecord | null;
}

// GET /contrarian-finder/last-scan - the shared server-side result, checked
// on every mount (2026-08-06: previously gated to only fire when the
// session had no local data at all - found live that this let a viewer's
// browser freeze on whatever the shared result happened to be the very
// first time they ever visited, since a fallback-sourced result gets
// persisted to sessionStorage/QueryClient cache exactly like a locally-run
// one, permanently blocking any future refetch for that session even as an
// admin ran newer scans since). Cheap, ungated GET - always safe to check;
// useContrarianBatchScan's own effect below decides whether the response is
// actually newer than what's currently shown before applying it.
export function useLastScanFallback() {
  return useQuery<LastScanResponse>({
    queryKey: ['contrarianFinder', 'lastScanFallback'],
    queryFn: () => apiFetch<LastScanResponse>('/contrarian-finder/last-scan'),
  });
}

// Run History (2026-08-31) - gated by contrarian_finder:view_history at the
// route level (a 403 here means the page should never have rendered the
// entry point that triggers this in the first place). Metadata only, no
// `results` blob - mirrors LastScanRecord minus results, plus an id to fetch
// one specific run's full record via useRunHistoryDetail below.
export interface RunHistoryListItem {
  id: string;
  completedAt: string;
  universeSize: number;
  scanned: number;
  params: RunParams;
  status?: 'Complete' | 'Incomplete';
  failedCount?: number;
}

interface RunHistoryListResponse {
  runs: RunHistoryListItem[];
}

// enabled: only fetched once the drawer is actually open - no need to pull
// the list on every page load for an entry point most sessions won't have.
export function useRunHistoryList(enabled: boolean) {
  return useQuery<RunHistoryListResponse>({
    queryKey: ['contrarianFinder', 'runHistory'],
    queryFn: () => apiFetch<RunHistoryListResponse>('/contrarian-finder/run-history'),
    enabled,
  });
}

// Admin-master only (contrarian_finder:delete_run) - removes one archived run.
export function useDeleteRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiFetch<{ success: boolean }>(`/contrarian-finder/run-history/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['contrarianFinder', 'runHistory'] });
      queryClient.invalidateQueries({ queryKey: ['contrarianFinder', 'lastScanFallback'] });
    },
  });
}

interface RunHistoryDetailResponse {
  run: LastScanRecord;
}

// enabled: only fetched once a specific row has actually been clicked - the
// ~150KB `results` blob per run is exactly what the list call above avoids
// pulling in bulk.
export function useRunHistoryDetail(id: string | null) {
  return useQuery<RunHistoryDetailResponse>({
    queryKey: ['contrarianFinder', 'runHistory', id],
    queryFn: () => apiFetch<RunHistoryDetailResponse>(`/contrarian-finder/run-history/${id}`),
    enabled: id != null,
  });
}

// ISO 8601 timestamps compare correctly as plain strings. A missing
// `candidate` is never an upgrade; a missing `current` means anything real
// is (covers both "nothing shown yet" and pre-existing sessionStorage
// entries from before `completedAt` existed).
function isNewerCompletedAt(candidate: string | undefined, current: string | undefined): boolean {
  if (!candidate) return false;
  if (!current) return true;
  return candidate > current;
}

// Orchestrates a full Contrarian Finder scan as a sequence of per-batch
// requests (POST /contrarian-finder/scan-batch), rather than one long-held
// request. Stops the moment the server-reported `totalBatches` is reached —
// never fires a request for a batch beyond what the real universe/batchSize
// combination actually produces, even if the user asked for more batches
// than that. Paces itself between requests with a real (not estimated)
// countdown, giving genuine batch-by-batch progress.
export function useContrarianBatchScan() {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [isError, setIsError] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Lazy-initialized from the shared cache (survives same-tab navigation)
  // falling back to sessionStorage (survives a full page refresh too), so a
  // remount picks up right where the last scan left off instead of blanking.
  const [data, setDataState] = useState<BatchScanData | undefined>(
    () => queryClient.getQueryData<BatchScanData>(LAST_SCAN_QUERY_KEY) ?? readPersistedScanData(),
  );
  const [progress, setProgress] = useState<BatchScanProgress>({
    phase: 'idle', currentBatch: 0, totalBatches: null, waitRemaining: 0,
  });
  // null for a normal "Run Scan" (no second progress bar shown); populated
  // only for a "+ Mkt Cap" run, accumulating each batch's tickerRefresh count.
  const [tickerRefreshProgress, setTickerRefreshProgress] = useState<TickerRefreshProgress | null>(null);
  // Accumulated FMP load failures for the scan in progress / just finished (null = none yet).
  const [failures, setFailures] = useState<(ScanFailures & { runRowId?: string; completedAt?: string }) | null>(null);

  const setData = useCallback((next: BatchScanData | undefined) => {
    setDataState(next);
    queryClient.setQueryData(LAST_SCAN_QUERY_KEY, next);
    persistScanData(next);
  }, [queryClient]);

  // Bumped on every run() call / unmount so an in-flight loop from a
  // previous (or abandoned) run stops touching state after the fact.
  const runIdRef = useRef(0);

  useEffect(() => () => { runIdRef.current += 1; }, []);

  // Always checked (see useLastScanFallback's own comment for why this used
  // to be gated and isn't anymore) - applied only when it's actually newer
  // than whatever's currently shown, and never while a run is in progress
  // (isPending guard below), so this can't clobber this session's own
  // in-flight scan with a stale shared result racing in behind it.
  const fallback = useLastScanFallback();

  useEffect(() => {
    if (isPending) return;
    const ls = fallback.data?.lastScan;
    if (ls && isNewerCompletedAt(ls.completedAt, data?.completedAt)) {
      setData({ universeSize: ls.universeSize, scanned: ls.scanned, results: ls.results, params: ls.params, completedAt: ls.completedAt });
    }
  }, [fallback.data, data, isPending, setData]);

  const run = useCallback(async (input: BatchScanInput) => {
    const myRunId = (runIdRef.current += 1);
    const isCancelled = () => runIdRef.current !== myRunId;

    // threshold is never used for server-side filtering (that stays client-side), but the
    // backend now needs it too, on batch 0, purely to store as part of this run's persisted
    // params record (resilient incremental persistence, 2026-09-19 - see scanBatch/saveLastScan
    // on the backend). wireInput goes over the network as-is; params (built from the same input)
    // stays the client's own read-only record of this run.
    const { threshold, ...wireInput } = input;
    const params: RunParams = {
      threshold,
      batchSize: wireInput.batchSize ?? 125,
      maxBatches: wireInput.maxBatches ?? 3,
      qualityPreset: wireInput.qualityPreset ?? 'standard',
      scanDays: wireInput.scanDays ?? 7,
    };

    setIsPending(true);
    setIsError(false);
    setError(null);
    setData(undefined);
    setProgress({ phase: 'scanning', currentBatch: 1, totalBatches: null, waitRemaining: 0 });
    setTickerRefreshProgress(input.updateAllTickerData ? { completed: 0, total: 0 } : null);
    setFailures(null);
    const failureAcc: ScanFailures = { failed: 0, attempted: 0, byReason: {}, symbols: [] };

    const allResults: ScanResult[] = [];
    let totalBatches = Infinity; // unknown until the first response tells us
    let batchIndex = 0;
    let tickerRefreshTotal = 0;
    let universeSize = 0;
    // Id of the shared run row this scan is writing to - undefined until batch 0's response
    // hands one back (or if that batch's persistence step itself failed). Threaded into every
    // later batch's request body so they all update the same row instead of each batch
    // (mistakenly) starting its own.
    let runRowId: string | undefined;

    try {
      while (batchIndex < totalBatches) {
        if (isCancelled()) return;
        setProgress((p) => ({ ...p, phase: 'scanning', currentBatch: batchIndex + 1 }));

        const res = await apiFetch<BatchScanResponse>('/contrarian-finder/scan-batch', {
          method: 'POST',
          body: JSON.stringify({ ...wireInput, batchIndex, threshold, runRowId }),
        });
        if (isCancelled()) return;

        runRowId = res.runRowId ?? runRowId;
        totalBatches = res.totalBatches;
        universeSize = res.universeSize;
        allResults.push(...res.results);
        if (res.failures) {
          failureAcc.failed += res.failures.failed;
          failureAcc.attempted += res.failures.attempted;
          for (const [r, n] of Object.entries(res.failures.byReason)) failureAcc.byReason[r] = (failureAcc.byReason[r] ?? 0) + n;
          failureAcc.symbols.push(...res.failures.symbols);
          setFailures(failureAcc.failed > 0 ? { ...failureAcc, byReason: { ...failureAcc.byReason }, symbols: [...failureAcc.symbols], runRowId } : null);
        }
        setData({ universeSize, scanned: allResults.length, results: [...allResults], params });
        setProgress((p) => ({ ...p, totalBatches, currentBatch: batchIndex + 1 }));
        if (input.updateAllTickerData) {
          tickerRefreshTotal += (res.tickerRefresh?.updated ?? 0) + (res.tickerRefresh?.skipped ?? 0);
          setTickerRefreshProgress({ completed: tickerRefreshTotal, total: res.universeSize });
        }

        batchIndex += 1;
        if (batchIndex < totalBatches) {
          setProgress((p) => ({ ...p, phase: 'waiting' }));
          await waitWithCountdown(
            WAIT_SECONDS,
            (remaining) => setProgress((p) => ({ ...p, waitRemaining: remaining })),
            isCancelled,
          );
        }
      }
      if (!isCancelled()) {
        const completedAt = new Date().toISOString();
        setData({ universeSize, scanned: allResults.length, results: allResults, params, completedAt });
        setProgress((p) => ({ ...p, phase: 'done', waitRemaining: 0 }));
        // No separate "save the completed scan" call needed here anymore (2026-09-19) - each
        // batch already persisted its own contribution to the shared run row as it completed
        // (scanBatch/saveLastScan+appendRunProgress on the backend), so the last batch's own
        // write already left that row in its finished state. This is also what makes the run
        // resilient to being interrupted before reaching this point: whatever batches did
        // complete are already durable, not lost just because the loop never got here.
      }
    } catch (err) {
      if (!isCancelled()) { setIsError(true); setError(err); }
    } finally {
      if (!isCancelled()) setIsPending(false);
    }
  }, [setData]);

  return { run, isPending, isError, error, data, progress, tickerRefreshProgress, failures };
}

// Shared cache slot for the last scan's Strength List — ContrarianFinderPage
// writes into this via queryClient.setQueryData() after a successful scan;
// MomentumPage reads it passively via useStrengthListCache() so it can show
// the same table if a scan has already run this session (matching the
// source app's cross-widget window.cfStrengthList placement, adapted to
// TanStack Query's cache instead of a global browser variable).
export const STRENGTH_LIST_QUERY_KEY = ['contrarianFinder', 'strengthList'] as const;

export function useStrengthListCache() {
  return useQuery<ScanResult[]>({
    queryKey: STRENGTH_LIST_QUERY_KEY,
    queryFn: () => Promise.resolve([]),
    enabled: false,
  });
}

export interface UniverseIndexInfo {
  id: string;
  description: string;
}

export interface UniverseStockRow {
  symbol: string;
  name: string | null;
  sector: string | null;
  marketCap: number | null;
  indices: string[];
}

export interface UniverseTable {
  indices: UniverseIndexInfo[];
  stocks: UniverseStockRow[];
}

// GET /contrarian-finder/universe - read-only reference data (what a scan's
// universe actually contains), not gated behind contrarian_finder:scan since
// viewing it isn't an action. `enabled` lets the page defer the fetch until
// the section is actually expanded, rather than firing on every page load.
export function useStockUniverse(enabled: boolean) {
  return useQuery<UniverseTable>({
    queryKey: ['contrarianFinder', 'universe'],
    queryFn: () => apiFetch<UniverseTable>('/contrarian-finder/universe'),
    enabled,
    staleTime: Infinity, // static reference data - doesn't change mid-session
  });
}

interface TickerDataRefreshBatchResponse {
  batchIndex: number;
  totalBatches: number;
  universeSize: number;
  updated: number;
  skipped: number;
}

export interface DeltaUpdateProgress {
  phase: 'idle' | 'running' | 'waiting' | 'done';
  currentBatch: number;
  totalBatches: number | null;
  waitRemaining: number;
}

export interface DeltaUpdateResult {
  updated: number;
  skipped: number;
  universeSize: number;
}

// Admin Console "Master Data" Delta Update - the lighter, missing-only
// sibling of "Run Scan (+ Mkt Cap)". Same batch/pacing shape as
// useContrarianBatchScan() above (reusing WAIT_SECONDS/waitWithCountdown),
// but simpler: no threshold/quality/scanDays, and each batch call hits
// POST /contrarian-finder/ticker-data-refresh-batch instead of scan-batch.
export function useTickerDataDeltaUpdate() {
  const [isPending, setIsPending] = useState(false);
  const [isError, setIsError] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<DeltaUpdateResult | null>(null);
  const [progress, setProgress] = useState<DeltaUpdateProgress>({
    phase: 'idle', currentBatch: 0, totalBatches: null, waitRemaining: 0,
  });

  const runIdRef = useRef(0);
  useEffect(() => () => { runIdRef.current += 1; }, []);

  const run = useCallback(async () => {
    const myRunId = (runIdRef.current += 1);
    const isCancelled = () => runIdRef.current !== myRunId;

    setIsPending(true);
    setIsError(false);
    setError(null);
    setResult(null);
    setProgress({ phase: 'running', currentBatch: 1, totalBatches: null, waitRemaining: 0 });

    let totalBatches = Infinity;
    let batchIndex = 0;
    let updated = 0;
    let skipped = 0;
    let universeSize = 0;

    try {
      while (batchIndex < totalBatches) {
        if (isCancelled()) return;
        setProgress((p) => ({ ...p, phase: 'running', currentBatch: batchIndex + 1 }));

        const res = await apiFetch<TickerDataRefreshBatchResponse>('/contrarian-finder/ticker-data-refresh-batch', {
          method: 'POST',
          body: JSON.stringify({ batchIndex }),
        });
        if (isCancelled()) return;

        totalBatches = res.totalBatches;
        universeSize = res.universeSize;
        updated += res.updated;
        skipped += res.skipped;
        setProgress((p) => ({ ...p, totalBatches, currentBatch: batchIndex + 1 }));

        batchIndex += 1;
        if (batchIndex < totalBatches) {
          setProgress((p) => ({ ...p, phase: 'waiting' }));
          await waitWithCountdown(
            WAIT_SECONDS,
            (remaining) => setProgress((p) => ({ ...p, waitRemaining: remaining })),
            isCancelled,
          );
        }
      }
      if (!isCancelled()) {
        setProgress((p) => ({ ...p, phase: 'done', waitRemaining: 0 }));
        setResult({ updated, skipped, universeSize });
      }
    } catch (err) {
      if (!isCancelled()) { setIsError(true); setError(err); }
    } finally {
      if (!isCancelled()) setIsPending(false);
    }
  }, []);

  return { run, isPending, isError, error, result, progress };
}

// --- Held-Symbol Universe Sync (2026-11-06) ---
// Admin Console "Master Data" - pulls tx_holdings symbols the scan universe doesn't know about
// yet into m_index_constituent under USER_HELD, after a live FMP validation per symbol (ETFs/
// crypto excluded from the universe, enriched into m_tickers either way). Single-shot
// GET-preview + POST-confirm, not the multi-batch client-pacing pattern above — CF_BATCH (125)
// is already proven single-request capacity, and today's gap is an order of magnitude smaller.

export interface HeldSymbolSyncCandidate {
  symbol: string;
  alreadyInUniverse: boolean;
}

interface HeldSymbolSyncPreviewResponse {
  candidates: HeldSymbolSyncCandidate[];
}

// enabled: only fetched once "Check for Gaps" has actually been clicked - no need to run this
// on every Master Data page load.
export function useHeldSymbolSyncPreview(enabled: boolean) {
  return useQuery<HeldSymbolSyncPreviewResponse>({
    queryKey: ['contrarianFinder', 'heldSymbolSyncPreview'],
    queryFn: () => apiFetch<HeldSymbolSyncPreviewResponse>('/contrarian-finder/held-symbol-sync-preview'),
    enabled,
  });
}

export interface SyncHeldSymbolsResult {
  added: string[];
  alreadyInUniverse: string[];
  excludedAsEtf: string[];
  excludedAsCrypto: string[];
  validationFailed: string[];
  capExceeded: string[];
}

export function useHeldSymbolSync() {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  const [isError, setIsError] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<SyncHeldSymbolsResult | null>(null);

  const run = useCallback(async () => {
    setIsPending(true);
    setIsError(false);
    setError(null);
    setResult(null);
    try {
      const res = await apiFetch<SyncHeldSymbolsResult>('/contrarian-finder/held-symbol-sync', { method: 'POST' });
      setResult(res);
      // The preview list (and the Stock Universe reference table, which now shows a USER_HELD
      // column) are both stale the instant a sync actually adds/enriches anything.
      queryClient.invalidateQueries({ queryKey: ['contrarianFinder', 'heldSymbolSyncPreview'] });
      queryClient.invalidateQueries({ queryKey: ['contrarianFinder', 'universe'] });
    } catch (err) {
      setIsError(true);
      setError(err);
    } finally {
      setIsPending(false);
    }
  }, [queryClient]);

  return { run, isPending, isError, error, result };
}
