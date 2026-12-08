// The port is scoped to one admitted native process and one call generation by the shell.
// The caller supplies the peer from the authenticated call roster, and stops this session on roster removal.
import { parseCallKeyAgreementState } from '@voiceroom/shared/contracts/rings';
import { startKeyAgreement, type AgreedKey, type KeyAgreement, type KeyAgreementFailure } from './key-agreement';

export interface NativeCallPeer {
  peer: string;
  state: string | null;
}

export interface NativeCallAgreementPort {
  snapshot(): Promise<NativeCallPeer>;
  onPeer(listener: (snapshot: NativeCallPeer) => void): () => void;
  publish(state: string): Promise<void>;
  install(input: { state: string; key: Uint8Array; index: number }): Promise<void>;
  close(): Promise<void> | void;
}

export function startNativeCallAgreement(options: {
  port: NativeCallAgreementPort;
  callId: string;
  peer: string;
  role: 'initiator' | 'responder';
  current(): boolean;
  onAgreeing?(): void;
  onSecured(code: AgreedKey['code']): void;
  onFailure(reason: KeyAgreementFailure): void;
}) {
  const { port, peer, callId, role } = options;
  let active = true;
  let secured = false;
  let transcriptRevision = 0;
  let closing: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout>;

  let revision = 0;
  let remote: string | undefined;
  const running: { agreement?: KeyAgreement; off?: () => void } = {};
  const listeners = new Set<() => void>();
  const stop = () => {
    if (!active) return closing ?? Promise.resolve();
    active = false;
    clearTimeout(timer);
    running.off?.();
    running.agreement?.stop();
    delete running.off;
    delete running.agreement;
    listeners.clear();
    closing = Promise.resolve(port.close());
    return closing;
  };
  const fail = (reason: KeyAgreementFailure) => {
    if (!active) return;
    const report = options.current();
    void stop().catch(() => {});
    if (report) options.onFailure(reason);
  };
  const current = () => {
    if (active && !options.current()) void stop().catch(() => {});
    return active;
  };
  const armTimeout = () => {
    clearTimeout(timer);
    timer = setTimeout(() => fail('timeout'), 26000);
  };
  const receive = (next: NativeCallPeer) => {
    if (!current()) return;
    if (next.peer !== peer) {
      fail('tampered');
      return;
    }
    revision++;
    if (remote === (next.state ?? undefined)) return;
    transcriptRevision++;
    if (secured) {
      secured = false;
      options.onAgreeing?.();
      armTimeout();
      const parsed = parseCallKeyAgreementState(next.state ?? undefined);
      if (!parsed || parsed === 'unsupported') {
        fail(parsed === 'unsupported' ? 'unsupported' : 'tampered');
        return;
      }
    }
    remote = next.state ?? undefined;
    listeners.forEach((notify) => notify());
  };
  if (!/^c-[0-9a-f]{32}$/.test(peer) || !current()) {
    fail('unsupported');
    return { stop };
  }
  armTimeout();
  running.off = port.onPeer(receive);
  // A newer event may arrive before the first snapshot response.
  const baseline = revision;
  void port.snapshot().then(
    (next) => {
      if (revision === baseline) receive(next);
    },
    () => fail('tampered')
  );
  running.agreement = startKeyAgreement({
    role,
    callId,
    red: false,
    channel: {
      publish(state) {
        if (!current()) return Promise.reject(new Error('call-ended'));
        return port.publish(state);
      },
      read: () => remote,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    },
    onKey({ key, code, index }, state) {
      const bytes = new Uint8Array(key);
      // The port copies synchronously into call-scoped IPC. Wipe our exported key even on failure.
      try {
        const installedRevision = transcriptRevision;
        if (current() && remote === state) {
          void port.install({ state, key: bytes, index }).then(
            () => {
              if (current() && remote === state && installedRevision === transcriptRevision) {
                clearTimeout(timer);
                secured = true;
                options.onSecured(code);
              }
            },
            () => fail('tampered')
          );
        }
      } catch {
        fail('tampered');
      } finally {
        bytes.fill(0);
      }
    },
    onFailure: fail
  });
  return { stop };
}
