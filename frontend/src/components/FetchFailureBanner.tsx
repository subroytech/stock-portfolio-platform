import { useState } from 'react';
import { useCreateTicket } from '../api/supportTickets';

export const REASON_LABELS: Record<string, string> = {
  rate_limit: 'FMP rate limit',
  timeout: 'timeout',
  network: 'network error',
  invalid_key: 'invalid or expired FMP key',
  http_error: 'FMP error',
};

export function describeReasons(byReason: Record<string, number>): string {
  return Object.entries(byReason).map(([r, n]) => `${n} ${REASON_LABELS[r] ?? r}`).join(', ');
}

interface FetchFailureBannerProps {
  // Headline, e.g. "Prices updated for 25 of 85 symbols - 60 could not be loaded (timeout)."
  message: string;
  // Prefilled support ticket (feature, time, counts, reasons, symbols, ids) - sent as-is plus the
  // user's optional note.
  reportSubject: string;
  reportBody: string;
  symbols: string[];
  testId: string;
}

// Shown whenever FMP calls for a Refresh Prices / Contrarian scan FAILED to load (instead of the
// old silent "filtered out" / stale price). "Report to admin" files a Support ticket through the
// existing helpdesk (POST /support/tickets) so an admin sees it in Admin -> Support Tickets.
export default function FetchFailureBanner({ message, reportSubject, reportBody, symbols, testId }: FetchFailureBannerProps) {
  const createTicket = useCreateTicket();
  const [showSymbols, setShowSymbols] = useState(false);
  const [note, setNote] = useState('');
  const [sent, setSent] = useState(false);

  const send = () => {
    const body = note.trim() ? `${reportBody}\n\nUser note: ${note.trim()}` : reportBody;
    createTicket.mutate({ subject: reportSubject, body }, { onSuccess: () => setSent(true) });
  };

  return (
    <div role="alert" data-testid={testId} className="rounded-card border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
      <p className="font-medium">{message}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        {symbols.length > 0 && (
          <button type="button" onClick={() => setShowSymbols((v) => !v)} className="underline" data-testid={`${testId}-toggle`}>
            {showSymbols ? 'Hide' : 'Show'} symbols ({symbols.length})
          </button>
        )}
        {sent ? (
          <span className="font-semibold" data-testid={`${testId}-sent`}>Reported to admin ✓</span>
        ) : (
          <>
            <input
              type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Add a note (optional)"
              aria-label="Note for admin" maxLength={300}
              className="min-w-[10rem] flex-1 rounded-btn border border-border bg-bg-card px-2 py-1 text-text-primary"
            />
            <button
              type="button" onClick={send} disabled={createTicket.isPending} data-testid={`${testId}-report`}
              className="rounded-btn bg-danger px-3 py-1 font-semibold text-white disabled:opacity-60"
            >
              {createTicket.isPending ? 'Sending…' : 'Report to admin'}
            </button>
          </>
        )}
        {createTicket.isError && <span className="font-medium">Could not send the report. Please try again.</span>}
      </div>
      {showSymbols && <p className="mt-2 break-words text-xs text-text-secondary">{symbols.join(', ')}</p>}
    </div>
  );
}
