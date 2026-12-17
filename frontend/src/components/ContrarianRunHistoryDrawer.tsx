import { useState } from 'react';
import { useRunHistoryList, useDeleteRun, getRunCompleteness, type RunHistoryListItem } from '../api/contrarianFinder';
import { useSession } from '../api/auth';

interface ContrarianRunHistoryDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectRun: (run: RunHistoryListItem) => void;
}

// Deliberately more compact than lib/format.ts's formatAsOf() (which includes the year) - the
// drawer's fixed max-w-sm width has no room for a full date and the run description on one
// line otherwise. Year is safe to drop here: the list only ever shows runs from the current
// retention window (weeks, not years), so "Aug 31, 8:18 PM" is never ambiguous in practice.
function formatCompactTimestamp(iso: string): string {
  return new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// Contrarian Finder — Run History (2026-08-31). A right-side slide-over, not
// a centered modal like TabShell.tsx's API Keys dialog - browsing a list of
// past runs while still being able to see (and use) the live page behind it
// is the whole point ("without disturbing the current default view," the
// user's own explicit requirement). Same backdrop-click-to-close mechanics
// as every other overlay in this app, just positioned right-0/h-full/
// translate-x instead of centered.
//
// Only ever rendered for a session with contrarian_finder:view_history -
// ContrarianFinderPage.tsx hides the entry point entirely without it, and
// the backend 403s the underlying GETs regardless, so this component itself
// doesn't need its own permission check.
export default function ContrarianRunHistoryDrawer({ isOpen, onClose, onSelectRun }: ContrarianRunHistoryDrawerProps) {
  // enabled: only fetched while actually open - reopening after the first
  // time reuses TanStack's own cache rather than re-fetching every time.
  const history = useRunHistoryList(isOpen);
  const { data: session } = useSession();
  // Admin-master only (contrarian_finder:delete_run) - the icon is a convenience, the backend
  // route enforces the same permission.
  const canDelete = session?.permissions?.includes('contrarian_finder:delete_run') ?? false;
  const deleteRun = useDeleteRun();
  const [incompleteOnly, setIncompleteOnly] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/40" onClick={onClose} data-testid="run-history-backdrop">
      <div
        className="absolute right-0 top-0 flex h-full w-full max-w-sm flex-col bg-bg-card shadow-card-lg"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Run History"
        data-testid="run-history-drawer"
      >
        <div className="flex items-center justify-between border-b border-border p-4">
          <h2 className="text-base font-semibold text-text-primary">Run History</h2>
          <button
            type="button"
            onClick={onClose}
            data-testid="run-history-close"
            className="rounded-btn border border-border px-3 py-1.5 text-sm text-text-secondary hover:bg-bg-primary"
          >
            Close
          </button>
        </div>

        <label className="flex items-center gap-2 border-b border-border px-4 py-2 text-xs text-text-secondary">
          <input type="checkbox" checked={incompleteOnly} onChange={(e) => setIncompleteOnly(e.target.checked)} data-testid="run-history-incomplete-only" />
          Incomplete runs only
        </label>
        {deleteRun.isError && <p className="px-4 py-2 text-xs text-danger" data-testid="run-history-delete-error">Could not delete that run.</p>}

        <div className="flex-1 overflow-y-auto">
          {history.isLoading && <p className="p-4 text-sm text-text-secondary">Loading…</p>}
          {history.isError && <p className="p-4 text-sm text-danger">Could not load run history.</p>}
          {history.data && history.data.runs.length === 0 && (
            <p className="p-4 text-sm text-text-secondary" data-testid="run-history-empty">
              No older runs yet — once more scans are run, they&apos;ll show up here.
            </p>
          )}
          {history.data?.runs.filter((run) => !incompleteOnly || run.status === 'Incomplete').map((run, index) => {
            const { isComplete } = getRunCompleteness(run.params, run.scanned, run.universeSize);
            return (
              <div key={run.id} className={`flex items-center border-b border-border hover:bg-border/40 ${index % 2 === 1 ? 'bg-bg-primary' : ''}`}>
                <button
                  type="button"
                  onClick={() => onSelectRun(run)}
                  data-testid={`run-history-row-${run.id}`}
                  className="block min-w-0 flex-1 px-4 py-3 text-left"
                >
                  <p className="truncate text-xs text-text-primary">
                    <span className="font-semibold">{formatCompactTimestamp(run.completedAt)}</span>
                    <span className="text-text-secondary"> · {run.params.threshold}% Threshold - {run.params.scanDays} Day Window</span>
                    {!isComplete && <span className="font-medium text-warning"> · Partial</span>}
                    {run.status === 'Incomplete' && (
                      <span className="font-medium text-danger" data-testid={`run-history-incomplete-${run.id}`}> · Incomplete ({run.failedCount ?? 0} failed)</span>
                    )}
                  </p>
                </button>
                {canDelete && (
                  confirmId === run.id ? (
                    <span className="flex flex-none items-center gap-1 pr-3 text-xs">
                      <button
                        type="button" data-testid={`run-history-confirm-delete-${run.id}`} disabled={deleteRun.isPending}
                        onClick={() => deleteRun.mutate(run.id, { onSettled: () => setConfirmId(null) })}
                        className="rounded-btn bg-danger px-2 py-1 font-semibold text-white"
                      >
                        Delete
                      </button>
                      <button type="button" onClick={() => setConfirmId(null)} className="rounded-btn border border-border px-2 py-1 text-text-secondary">Cancel</button>
                    </span>
                  ) : (
                    <button
                      type="button" aria-label="Delete run" title="Delete this run" data-testid={`run-history-delete-${run.id}`}
                      onClick={() => setConfirmId(run.id)}
                      className="flex-none px-3 text-text-muted hover:text-danger"
                    >
                      🗑
                    </button>
                  )
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
