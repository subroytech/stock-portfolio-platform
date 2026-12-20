import { useState } from 'react';
import { apiDownload, ApiError } from '../api/client';

interface DownloadCsvButtonProps {
  // Backend path of the CSV endpoint, e.g. /portfolios/12/export.csv.
  path: string;
  // Used for the saved file's name, e.g. "Fidelity-Legacy" -> Fidelity-Legacy_2026-12-20.csv.
  fileLabel: string;
}

// Same rule as the backend's exportFilename(): header-safe characters only, dated.
function fileName(label: string): string {
  const base = label.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'portfolio';
  return `${base}_${new Date().toISOString().slice(0, 10)}.csv`;
}

// "Download CSV" - saves the portfolio as a flat file (one row per holding) meant to be handed to an
// LLM for rebalancing analysis. Read-only on the server; costs no FMP calls.
export default function DownloadCsvButton({ path, fileLabel }: DownloadCsvButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setBusy(true);
    setError(null);
    try {
      const blob = await apiDownload(path);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName(fileLabel);
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Download failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        data-testid="download-csv"
        title="Download this portfolio as a CSV file (for analysis in ChatGPT, Claude, etc.)"
        className="rounded-btn border border-border px-3 py-1.5 text-sm text-text-primary transition-colors hover:bg-bg-primary disabled:opacity-60"
      >
        {busy ? 'Preparing…' : 'Download CSV'}
      </button>
      {error && <p className="text-xs text-danger" data-testid="download-csv-error">{error}</p>}
    </div>
  );
}
