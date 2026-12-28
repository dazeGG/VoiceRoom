// One answer from the download server, cached: callers share a request in
// flight and get the last good answer while the server is unreachable.

export type Cached<Value> = { status: 'ok'; value: Value; stale: boolean } | { status: 'unavailable'; error: unknown };

export function createReleaseCache<Value>(options: {
  load(): Promise<Value>;
  cacheMs: number;
  /** How long a failure with nothing cached is answered without asking again; 0 asks every time. */
  retryAfterMs?: number;
  now?: () => number;
}): () => Promise<Cached<Value>> {
  const now = options.now ?? Date.now;
  let cache: { at: number; value: Value } | null = null;
  let failure: { at: number; error: unknown } | null = null;
  let inFlight: Promise<Value> | null = null;

  return async () => {
    const at = now();
    if (cache && at - cache.at < options.cacheMs) return { status: 'ok', value: cache.value, stale: false };
    if (!cache && failure && at - failure.at < (options.retryAfterMs ?? 0))
      return { status: 'unavailable', error: failure.error };
    try {
      inFlight ??= options.load().finally(() => {
        inFlight = null;
      });
      const value = await inFlight;
      cache = { at, value };
      return { status: 'ok', value, stale: false };
    } catch (error) {
      // The binaries behind stale metadata are still valid.
      if (cache) return { status: 'ok', value: cache.value, stale: true };
      failure = { at, error };
      return { status: 'unavailable', error };
    }
  };
}
