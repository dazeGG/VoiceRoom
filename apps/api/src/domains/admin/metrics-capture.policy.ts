// Optional captures share three slots in the API process. Take a slot before
// resolving sessions or starting a transaction on the ten-connection pool.
let active = 0;

export function tryMetricsCapture(): (() => void) | null {
  if (active >= 3) return null;
  active++;
  return () => {
    active--;
  };
}
