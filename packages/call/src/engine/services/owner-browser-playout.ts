import { isRecord } from '@voiceroom/shared/guards';
import { getCallPorts } from '../ports';

export type SendOwnerPlayout = (sequence: number, pcm: Int16Array) => Promise<boolean>;

/** Probe with silence before moving the audible room bus. Keep the hardware side silent on failure. */
export async function openOwnerPlayoutSink(
  context: AudioContext,
  send: SendOwnerPlayout,
  onFault: (reason: string) => void
) {
  if (context.sampleRate !== 48000 || !context.audioWorklet) throw new Error('Unsupported owner playout format');

  let node: AudioWorkletNode | undefined;
  let closed = false;
  let ready = false;
  let sequence = 0;
  let lastAck = performance.now();
  let resolveProbe!: () => void;
  let rejectProbe!: (error: Error) => void;
  const probe = new Promise<void>((resolve, reject) => {
    resolveProbe = resolve;
    rejectProbe = reject;
  });

  function close() {
    closed = true;
    clearInterval(watchdog);
    if (!node) return;
    node.disconnect();
    node.port.onmessage = null;
    node.port.close();
    node.onprocessorerror = null;
  }

  function fail(reason: string) {
    if (closed) return;
    close();
    if (ready) onFault(reason);
    else rejectProbe(new Error(reason));
  }

  const watchdog = setInterval(() => {
    if (performance.now() - lastAck > (ready ? 1000 : 2000)) fail('playout-heartbeat-timeout');
  }, 200);
  async function connect() {
    await Promise.all([
      context.resume(),
      context.audioWorklet.addModule(getCallPorts().assets.desktopAudioSourceWorklet)
    ]);
    if (closed) return;
    const worklet = new AudioWorkletNode(context, 'voice-room-owner-playout', {
      channelCount: 2,
      channelCountMode: 'explicit',
      outputChannelCount: [2]
    });
    node = worklet;
    worklet.onprocessorerror = () => fail('playout-processor-error');
    async function forward(data: unknown) {
      if (closed) return;
      if (isRecord(data) && data.fault === 'playout-backpressure') {
        fail('playout-backpressure');
        return;
      }
      if (
        !isRecord(data) ||
        !(data.pcm instanceof Int16Array) ||
        data.pcm.length !== 1920 ||
        typeof data.time !== 'number' ||
        !Number.isFinite(data.time)
      ) {
        fail('playout-invalid-frame');
        return;
      }
      if (sequence > 0 && context.currentTime - data.time > 0.12) {
        // Drop delayed MessagePort deliveries without spending a native sequence number.
        worklet.port.postMessage('accepted');
        return;
      }
      if (sequence === 0) lastAck = performance.now();
      if (!(await send(++sequence, data.pcm))) {
        fail('playout-rejected');
        return;
      }
      if (closed) return;
      lastAck = performance.now();
      worklet.port.postMessage('accepted');
      resolveProbe();
    }
    worklet.port.onmessage = (event: MessageEvent<unknown>) => {
      void forward(event.data).catch(() => fail('playout-send-failed'));
    };
    worklet.connect(context.destination);
  }
  void connect().catch(() => fail('playout-init-failed'));
  await probe;
  if (closed || !node) throw new Error('Owner playout unavailable');
  ready = true;
  return { node, close };
}
