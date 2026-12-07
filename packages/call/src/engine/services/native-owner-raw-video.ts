import type { NativeOwnerCommands, NativeRawVideoCommand, NativeRawVideoProfile } from '../desktop-capabilities';

type Send = (input: NativeRawVideoCommand) => ReturnType<NonNullable<NativeOwnerCommands['ownerRawVideo']>>;
type Source = NativeRawVideoProfile['source'];
type Processor = new (input: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>;
};
type Attempt = {
  source: Source;
  reader: ReadableStreamDefaultReader<VideoFrame>;
  sid: string | undefined;
  granted: boolean;
  stopping: boolean;
  work: Promise<boolean> | undefined;
  inFlight: Promise<unknown> | undefined;
};
type FrameBuffers = { bytes: Uint8Array<ArrayBuffer>; vPlane?: Uint8Array<ArrayBuffer> };
// Checking less often while sending only delays the start of an idle pause.
const ACTIVE_DEMAND_CHECK_MS = 5000;
const IDLE_DEMAND_CHECK_MS = 100;

function trackProcessor(): Processor | undefined {
  const host: typeof globalThis & { MediaStreamTrackProcessor?: Processor } = globalThis;
  return typeof host.MediaStreamTrackProcessor === 'function' ? host.MediaStreamTrackProcessor : undefined;
}

export function supportsRawVideoCapture(): boolean {
  return !!trackProcessor() && typeof VideoFrame === 'function';
}

async function copyFrame(frame: VideoFrame, profile: NativeRawVideoProfile, buffers: FrameBuffers) {
  try {
    const rect = frame.visibleRect;
    if (
      !rect ||
      frame.displayWidth !== profile.width ||
      frame.displayHeight !== profile.height ||
      rect.x % 2 ||
      rect.y % 2 ||
      (frame.colorSpace.transfer && !['bt709', 'smpte170m', 'iec61966-2-1'].includes(frame.colorSpace.transfer))
    )
      throw new Error('Unsupported native video frame geometry or color space');
    const { width, height } = rect;
    const exactSize = width === profile.width && height === profile.height;
    // Chromium can negotiate 540p capture while representing it as 720p I420.
    // The Rust camera source scales this bounded 16:9 case to the 540p publication.
    if (!exactSize && !(profile.source === 'camera' && width === 1280 && height === 720))
      throw new Error('Unsupported native video frame size');
    const y = width * height;
    const uv = y / 4;
    const size = y + uv * 2;
    if (buffers.bytes.byteLength !== size) buffers.bytes = new Uint8Array(size);
    const bytes = buffers.bytes;
    if (frame.format === 'I420') {
      await frame.copyTo(bytes, {
        rect,
        layout: [
          { offset: 0, stride: width },
          { offset: y, stride: width / 2 },
          { offset: y + uv, stride: width / 2 }
        ]
      });
    } else if (frame.format === 'NV12') {
      if (buffers.vPlane?.byteLength !== uv) buffers.vPlane = new Uint8Array(uv);
      const vPlane = buffers.vPlane;
      await frame.copyTo(bytes, {
        rect,
        layout: [
          { offset: 0, stride: width },
          { offset: y, stride: width }
        ]
      });
      // Luma is already in its final position. Compact U forwards and keep V
      // separately until all interleaved pairs have been read.
      for (let index = 0; index < uv; index++) {
        const pair = y + index * 2;
        vPlane[index] = bytes[pair + 1] ?? 0;
        bytes[y + index] = bytes[pair] ?? 0;
      }
      bytes.set(vPlane, y + uv);
    } else {
      throw new Error('Unsupported native video pixel format');
    }
    return { timestampUs: frame.timestamp, width, height, bytes };
  } finally {
    frame.close();
  }
}

export class NativeOwnerRawVideo {
  private attempt: Attempt | undefined;

  constructor(
    private readonly send: Send,
    private readonly authorize: (source: Source | undefined) => Promise<boolean>,
    private readonly onFailure: () => void,
    private readonly supportsCameraDemand = false
  ) {}

  get source(): Source | undefined {
    return this.attempt?.source;
  }

  start(track: MediaStreamTrack, profile: NativeRawVideoProfile, isCurrent: () => boolean): Promise<boolean> {
    const Processor = trackProcessor();
    if (this.attempt || !Processor || !isCurrent()) return Promise.resolve(false);
    const settings = track.getSettings();
    if (settings.width !== profile.width || settings.height !== profile.height) return Promise.resolve(false);
    let reader: ReadableStreamDefaultReader<VideoFrame>;
    try {
      reader = new Processor({ track, maxBufferSize: 1 }).readable.getReader();
    } catch {
      return Promise.resolve(false);
    }
    const attempt: Attempt = {
      source: profile.source,
      reader,
      sid: undefined,
      granted: false,
      stopping: false,
      work: undefined,
      inFlight: undefined
    };
    this.attempt = attempt;
    attempt.work = this.startAttempt(attempt, track, profile, isCurrent);
    return attempt.work;
  }

  private async startAttempt(
    attempt: Attempt,
    track: MediaStreamTrack,
    profile: NativeRawVideoProfile,
    isCurrent: () => boolean
  ) {
    const buffers: FrameBuffers = { bytes: new Uint8Array(0) };
    const current = () => !attempt.stopping && isCurrent() && track.readyState === 'live';
    const read = () => attempt.reader.read();
    // Let a muted or disconnected capture return to the browser without waiting indefinitely.
    const timer = setTimeout(() => {
      void attempt.reader.cancel().catch(() => {});
    }, 1250);
    try {
      const { value: first } = await read();
      clearTimeout(timer);
      if (!first) return false;
      let copied = await copyFrame(first, profile, buffers);
      if (!current()) return false;
      attempt.granted = await this.authorize(profile.source);
      if (!attempt.granted || !current()) return false;
      // The HTTP acknowledgement can precede LiveKit's participant permission update.
      const request = { command: 'owner-raw-video-add', payload: profile } as const;
      const publishDeadline = performance.now() + 750;
      let added = await this.send(request);
      while (!added.ok && added.code === 'video-source-denied' && current() && performance.now() < publishDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (!current()) return false;
        added = await this.send(request);
      }
      if (!added.ok || !added.sid) return false;
      const sid = added.sid;
      attempt.sid = sid;
      let sequence = 0;
      const sendFrame = async () => {
        const reply = await this.send({
          command: 'owner-raw-video-frame',
          payload: {
            sid,
            sequence: ++sequence,
            ...copied
          }
        });
        if (!reply.ok || !reply.accepted) throw new Error('Native video frame was refused');
      };
      if (!current()) return false;
      await sendFrame();
      if (!current()) return false;
      const pump = async () => {
        const checkDemand = this.supportsCameraDemand && profile.source === 'camera';
        let nextDemandCheck = 0;
        while (current()) {
          if (checkDemand && performance.now() >= nextDemandCheck) {
            const query = this.send({ command: 'owner-raw-video-demand', payload: { sid } }).catch(() => undefined);
            attempt.inFlight = query;
            const reply = await query;
            if (!current()) break;
            if (reply?.ok && reply.sid === sid && reply.needed === false) {
              // The processor retains the latest frame. Keep the track and SID
              // alive while skipping readback, conversion and frame IPC.
              await new Promise((resolve) => setTimeout(resolve, IDLE_DEMAND_CHECK_MS));
              continue;
            }
            nextDemandCheck = performance.now() + ACTIVE_DEMAND_CHECK_MS;
          }
          const { value: frame } = await read();
          if (!frame) break;
          if (
            !current() ||
            frame.timestamp <= copied.timestampUs ||
            frame.timestamp - copied.timestampUs < Math.floor(900_000 / profile.maxFramerate)
          ) {
            frame.close();
            continue;
          }
          copied = await copyFrame(frame, profile, buffers);
          if (!current()) break;
          attempt.inFlight = sendFrame();
          await attempt.inFlight;
        }
        if (!attempt.stopping && isCurrent()) this.onFailure();
      };
      void pump().catch(() => {
        if (!attempt.stopping && isCurrent()) this.onFailure();
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async stop(source: Source): Promise<void> {
    const attempt = this.attempt;
    if (!attempt || attempt.source !== source || attempt.stopping) return;
    attempt.stopping = true;
    void attempt.reader.cancel().catch(() => {});
    await attempt.work;
    await attempt.inFlight?.catch(() => {});
    if (this.attempt !== attempt) return;
    try {
      if (attempt.sid) {
        const result = await this.send({ command: 'owner-raw-video-remove', payload: { sid: attempt.sid } });
        if (!result.ok || !result.removed) throw new Error('Native video removal was refused');
      }
      if (attempt.granted && !(await this.authorize(undefined))) throw new Error('Native video cutoff was refused');
    } catch {
      this.onFailure();
    } finally {
      if (this.attempt === attempt) this.attempt = undefined;
    }
  }

  close(): void {
    const attempt = this.attempt;
    this.attempt = undefined;
    if (!attempt) return;
    attempt.stopping = true;
    void attempt.reader.cancel().catch(() => {});
  }
}
