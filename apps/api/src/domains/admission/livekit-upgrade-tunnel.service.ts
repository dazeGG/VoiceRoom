import type net from 'node:net';
import type { Duplex } from 'node:stream';

// LiveKit joins the participant before it answers, and retries that for several
// seconds; livekit-client gives up on the WebSocket after 15 seconds.
export const UPGRADE_TIMEOUT_MS = 15_000;
const MAX_HEAD_BYTES = 16 * 1024;
const MAX_EARLY_BYTES = 16 * 1024;
const MAX_REFUSAL_BODY_BYTES = 64 * 1024;
const CLOSE_GRACE_MS = 1_000;

export type GateSocket = Duplex & { writable?: boolean; writableEnded?: boolean };

export function isSocketWritable(socket: GateSocket | null | undefined): boolean {
  return !!socket && !socket.destroyed && socket.writable !== false && !socket.writableEnded;
}

export function destroySocket(socket: Duplex | null | undefined): void {
  if (socket && !socket.destroyed) socket.destroy();
}

// Says the last words and closes. What the client still sends is read and
// dropped: a socket with unread bytes never closes by itself, and closing over
// them would be a reset that can discard the answer.
export function endSocket(socket: GateSocket, lastWords?: string): void {
  socket.end(lastWords);
  socket.resume();
  setTimeout(() => destroySocket(socket), CLOSE_GRACE_MS).unref();
}

type UpstreamAnswer =
  | { kind: 'switched' }
  // `bodyBytes` is null when only the upstream closing marks the end of the body.
  | { kind: 'refused'; head: string; bodyBytes: number | null };

const HOP_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection', 'upgrade']);

// `head` ends before the blank line. Returns null for anything the gate cannot
// read without guessing.
function parseAnswer(head: string): UpstreamAnswer | null {
  const [statusLine = '', ...lines] = head.split('\r\n');
  const status = Number(/^HTTP\/1\.[01] (\d{3})(?: [^\r\n]*)?$/.exec(statusLine)?.[1]);
  if (!status) return null;
  const headers = new Map<string, string[]>();
  const kept: string[] = [];
  for (const line of lines) {
    const [, rawName = '', value = ''] = /^([!#$%&'*+.^_`|~\w-]+):([^\r\n]*)$/.exec(line) ?? [];
    if (!rawName) return null;
    const name = rawName.toLowerCase();
    headers.set(name, [...(headers.get(name) ?? []), value.trim()]);
    if (!HOP_HEADERS.has(name)) kept.push(line);
  }
  if (status === 101) {
    return headers.get('upgrade')?.join().toLowerCase() === 'websocket' ? { kind: 'switched' } : null;
  }
  if (status < 200) return null;
  let bodyBytes: number | null = null;
  const lengths = headers.get('content-length');
  if (status === 204 || status === 304) bodyBytes = 0;
  else if (lengths && !headers.has('transfer-encoding')) {
    const [length = ''] = lengths;
    if (lengths.length !== 1 || !/^\d{1,15}$/.test(length)) return null;
    bodyBytes = Number(length);
  }
  return {
    kind: 'refused',
    head: `${[statusLine, ...kept, 'Connection: close'].join('\r\n')}\r\n\r\n`,
    bodyBytes
  };
}

// Sends one checked upgrade request and joins the sockets only once the upstream
// has switched protocols. Until then the upstream still speaks HTTP, and any
// client byte it received would be a request the gate never checked. So early
// client bytes are held, and any other answer is passed on and ends both sides.
export function forwardUpgrade({
  client,
  upstream,
  request,
  early,
  timeoutMs,
  onFailure
}: {
  client: GateSocket;
  upstream: net.Socket;
  request: string;
  early: Buffer;
  timeoutMs: number;
  onFailure: (error: Error) => void;
}): void {
  let phase: 'waiting' | 'refusing' | 'open' | 'done' = 'waiting';
  let answer: Buffer = Buffer.alloc(0);
  let bodyLeft: number | null = null;
  let relayed = 0;
  const held: Buffer[] = [];
  let heldBytes = 0;

  const timer = setTimeout(() => {
    if (phase === 'waiting') fail(new Error('LiveKit did not answer an upgrade in time'), '504 Gateway Timeout');
    else finish();
  }, timeoutMs);
  timer.unref();

  function finish(lastWords?: string): void {
    phase = 'done';
    clearTimeout(timer);
    destroySocket(upstream);
    if (!isSocketWritable(client)) {
      destroySocket(client);
      return;
    }
    endSocket(client, lastWords);
  }

  function refuse(status: string): void {
    finish(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  }

  function fail(error: Error, status = '502 Bad Gateway'): void {
    if (!client.destroyed) onFailure(error);
    refuse(status);
  }

  function relayBody(chunk: Buffer): void {
    const limit = Math.min(bodyLeft ?? Infinity, MAX_REFUSAL_BODY_BYTES - relayed);
    const part = chunk.subarray(0, limit);
    if (part.length) client.write(part);
    relayed += part.length;
    if (bodyLeft !== null) bodyLeft -= part.length;
    if (bodyLeft === 0 || relayed >= MAX_REFUSAL_BODY_BYTES) finish();
  }

  function open(): void {
    phase = 'open';
    clearTimeout(timer);
    client.off('data', onClientData);
    upstream.off('data', onUpstreamData);
    client.write(answer);
    if (heldBytes) upstream.write(Buffer.concat(held));
    client.pipe(upstream);
    upstream.pipe(client);
  }

  function onClientData(chunk: Buffer): void {
    if (phase !== 'waiting') return;
    heldBytes += chunk.length;
    if (heldBytes > MAX_EARLY_BYTES) refuse('400 Bad Request');
    else held.push(chunk);
  }

  function onUpstreamData(chunk: Buffer): void {
    if (phase === 'refusing') relayBody(chunk);
    if (phase !== 'waiting') return;
    answer = Buffer.concat([answer, chunk]);
    const end = answer.indexOf('\r\n\r\n');
    if (end > MAX_HEAD_BYTES || (end < 0 && answer.length > MAX_HEAD_BYTES)) {
      fail(new Error('LiveKit answered an upgrade with an oversized head'));
      return;
    }
    if (end < 0) return;
    const parsed = parseAnswer(answer.toString('latin1', 0, end));
    if (!parsed) {
      fail(new Error('LiveKit answered an upgrade with an invalid head'));
      return;
    }
    if (!isSocketWritable(client)) {
      finish();
      return;
    }
    if (parsed.kind === 'switched') {
      open();
      return;
    }
    phase = 'refusing';
    bodyLeft = parsed.bodyBytes;
    client.write(Buffer.from(parsed.head, 'latin1'));
    relayBody(answer.subarray(end + 4));
  }

  function onUpstreamGone(error: Error): void {
    if (phase === 'waiting') fail(error);
    else if (phase === 'refusing') finish();
    else if (phase === 'open') destroySocket(client);
  }

  upstream.on('data', onUpstreamData);
  upstream.on('error', onUpstreamGone);
  upstream.once('close', () => onUpstreamGone(new Error('LiveKit closed the connection without an answer')));
  client.once('close', () => {
    phase = 'done';
    clearTimeout(timer);
    destroySocket(upstream);
  });
  client.once('end', () => {
    if (phase !== 'waiting') return;
    phase = 'done';
    clearTimeout(timer);
    destroySocket(upstream);
    destroySocket(client);
  });
  upstream.write(request);
  if (early.length) onClientData(early);
  client.on('data', onClientData);
}
