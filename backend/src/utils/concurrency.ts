// Returns a function that runs async tasks with at most `limit` in flight at once; extra tasks
// queue (FIFO) and start as slots free up. Share ONE limiter across callers to cap a whole
// process's concurrency (e.g. all FMP quote/history calls), not just one call site's.
export function createLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: Array<() => void> = [];

  const release = (): void => {
    active -= 1;
    const next = queue.shift();
    if (next) next();
  };

  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const run = (): void => {
        active += 1;
        task().then(resolve, reject).finally(release);
      };
      if (active < limit) run();
      else queue.push(run);
    });
}

// Rolling-window rate budget: `take()` resolves immediately while fewer than `max` calls were
// admitted in the last `windowMs`, otherwise waits until the oldest admitted call ages out.
// Used to stay under FMP's per-key calls-per-minute plan limit (300/min on this plan).
export function createRateWindow(max: number, windowMs: number): () => Promise<void> {
  const stamps: number[] = [];
  return async function take(): Promise<void> {
    for (;;) {
      const now = Date.now();
      while (stamps.length > 0 && now - stamps[0] >= windowMs) stamps.shift();
      if (stamps.length < max) {
        stamps.push(now);
        return;
      }
      await new Promise((r) => setTimeout(r, stamps[0] + windowMs - now + 5));
    }
  };
}
