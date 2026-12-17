import type { RefreshFailure } from '../api/portfolios';
import FetchFailureBanner, { describeReasons } from './FetchFailureBanner';

interface RefreshFailureNoticeProps {
  failures: RefreshFailure[] | undefined;
  attempted: number | undefined;
  portfolioLabel: string;
}

// Refresh Prices partial-failure notice (Dashboard, Flex, All Portfolio). Renders nothing when
// every FMP call succeeded.
export default function RefreshFailureNotice({ failures, attempted, portfolioLabel }: RefreshFailureNoticeProps) {
  if (!failures || failures.length === 0) return null;
  const symbols = [...new Set(failures.map((f) => f.symbol))];
  const byReason: Record<string, number> = {};
  for (const sym of symbols) {
    const reason = failures.find((f) => f.symbol === sym)!.reason;
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }
  const reasons = describeReasons(byReason);
  const total = attempted ?? symbols.length;
  const message = `Prices could not be loaded for ${symbols.length} of ${total} symbols (${reasons}). Those prices are out of date — try Refresh Prices again, or report this to your admin.`;
  const body = [
    'Feature: Refresh Prices',
    `Portfolio: ${portfolioLabel}`,
    `Time: ${new Date().toISOString()}`,
    `Symbols that failed: ${symbols.length} of ${total}`,
    `Reasons: ${reasons}`,
    `Symbols: ${symbols.join(', ')}`,
  ].join('\n');
  return (
    <FetchFailureBanner
      testId="refresh-failure-banner"
      message={message}
      reportSubject={`Refresh Prices: ${symbols.length} of ${total} symbols failed to load`}
      reportBody={body}
      symbols={symbols}
    />
  );
}
