// A one-shot STUN round trip to a region's public media address. Host
// candidates are ignored: they never leave the machine.

export function measureStunRtt(stunUrl: string, signal: AbortSignal): Promise<number | null> {
  if (signal.aborted || typeof RTCPeerConnection === 'undefined') return Promise.resolve(null);
  // A probe must report its timeout before the next two-second sample cancels it.
  const deadline = AbortSignal.timeout(1800);
  const stop = AbortSignal.any([signal, deadline]);
  return new Promise((resolve) => {
    const started = performance.now();
    let settled = false;
    let connection: RTCPeerConnection;
    try {
      connection = new RTCPeerConnection({ iceServers: [{ urls: stunUrl }] });
    } catch {
      resolve(null);
      return;
    }
    const finish = (value: number | null) => {
      if (settled) return;
      settled = true;
      connection.onicecandidate = null;
      connection.close();
      resolve(value);
    };
    stop.addEventListener('abort', () => finish(null), { once: true });
    connection.onicecandidate = (event) => {
      const candidate = event.candidate?.candidate ?? '';
      if (candidate.includes(' typ srflx') || candidate.includes(' typ relay')) {
        finish(Math.max(1, Math.round(performance.now() - started)));
      }
    };
    try {
      connection.createDataChannel('probe');
    } catch {
      finish(null);
      return;
    }
    connection
      .createOffer()
      .then((offer) => connection.setLocalDescription(offer))
      .catch(() => finish(null));
  });
}
