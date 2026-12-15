import { openOwnerPlayoutSink, type SendOwnerPlayout } from './owner-browser-playout';
import { hasNativeOwner } from './native-voice-owner';
import { state } from '../core/room-runtime.store';
import { getNotificationVolumeMultiplier, getStoredMasterVolume } from '../core/settings';
import {
  createAudioOutputTransitionQueue,
  selectOutputOrSystem,
  transitionAudioOutput
} from './audio-output-transition';

import { createLogger, errorContext } from '../diagnostics';
import { nativeReceiveRoute } from '../core/native-receive-route';

const log = createLogger('room:audio-bus');

type AudioBusKind = 'voice' | 'media' | 'sfx' | 'outputCue';

interface AudioBusGraph {
  context: AudioContext;
  limiter: DynamicsCompressorNode;
  master: GainNode;
  media: GainNode;
  outputCue: GainNode;
  sfx: GainNode;
  voice: GainNode;
}

interface RoutedSource {
  bus: AudioBusKind;
  gain: GainNode;
  source: MediaStreamAudioSourceNode;
  stream: MediaStream;
}

interface VoicePlayback {
  muted: boolean;
  volume: number;
}

export type VoicePlaybackPath = 'direct' | 'mixed' | 'none';

const routedSources = new WeakMap<HTMLMediaElement, RoutedSource>();
// Every remote voice element and the level its listener asked for; the path it
// takes (direct element playback or the Web Audio mix) is re-decided whenever
// the master volume, mute or output device changes.
const voiceElements = new Map<HTMLMediaElement, VoicePlayback>();
let voiceHandoffMuted = false;
let ownerPlayoutFault: ((reason: string) => void) | null = null;
let ownerPlayoutPending = false;
let graph: AudioBusGraph | null = null;
let sinkDestination: MediaStreamAudioDestinationNode | null = null;
let sinkElement: HTMLAudioElement | null = null;
// The saved speaker is gone, so the sound plays on the system device. The saved
// choice stays in place and is selected again when that speaker comes back.
let onSystemFallback = false;
const queueAudioOutputTransition = createAudioOutputTransitionQueue();

function supportsContextSink(): boolean {
  return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
}

// AudioContext.setSinkId (Chrome 110+) is not in lib.dom yet.
function hasContextSink(
  context: AudioContext
): context is AudioContext & { setSinkId: (sinkId: string) => Promise<void> } {
  return 'setSinkId' in context && typeof context.setSinkId === 'function';
}

function supportsElementSink(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}

function createGraph(): AudioBusGraph {
  const context = (state.audioContext ||= new AudioContext());
  const voice = context.createGain();
  const media = context.createGain();
  const sfx = context.createGain();
  const outputCue = context.createGain();
  const master = context.createGain();
  const limiter = context.createDynamicsCompressor();

  limiter.threshold.value = -3;
  limiter.knee.value = 12;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.25;
  voice.connect(master);
  media.connect(master);
  sfx.connect(master);
  master.connect(limiter);
  // The confirmation for deafen may finish loading after the master bus mutes.
  outputCue.connect(limiter);

  graph = { context, limiter, master, media, outputCue, sfx, voice };
  syncAudioBusSettings();
  void restoreSavedOutput();
  return graph;
}

/** The lifecycle calls stop after the helper confirms capture cutoff. */
export async function beginOwnerBrowserPlayout(send: SendOwnerPlayout, onFault: (reason?: string) => void) {
  if (ownerPlayoutFault || ownerPlayoutPending) throw new Error('Owner playout already in progress');
  ownerPlayoutPending = true;
  try {
    const current = getAudioBusGraph();
    let failed = false;
    const sink = await openOwnerPlayoutSink(current.context, send, (reason) => {
      failed = true;
      ownerPlayoutFault?.(reason);
    });
    let outputDisconnected = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const activation = queueAudioOutputTransition(async () => {
        if (failed) throw new Error('Owner playout unavailable');
        current.limiter.disconnect();
        outputDisconnected = true;
        removeSinkElement();
        current.limiter.connect(sink.node);
        let reported = false;
        ownerPlayoutFault = (reason) => {
          if (reported) return;
          reported = true;
          sink.close();
          log.warn('owner browser playout unavailable', { reason });
          onFault(reason);
        };
        syncAudioBusSettings();
        return true;
      });
      // A pending browser sink selection can wait indefinitely for a missing device.
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Browser output transition timed out')), 2000);
      });
      await Promise.race([activation, timeout]);
    } catch (error) {
      failed = true;
      sink.close();
      ownerPlayoutFault = null;
      if (outputDisconnected) await restoreSavedOutput();
      throw error;
    } finally {
      clearTimeout(timer);
    }
    let teardown: Promise<void> | undefined;
    async function restore() {
      await queueAudioOutputTransition(async () => {
        current.limiter.disconnect();
        sink.close();
        ownerPlayoutFault = null;
        syncAudioBusSettings();
        return true;
      });
      await restoreSavedOutput();
    }
    return { stop: () => (teardown ??= restore()) };
  } finally {
    ownerPlayoutPending = false;
  }
}

export function getAudioBusGraph(): AudioBusGraph {
  return graph || createGraph();
}

export function getSharedAudioContext(): AudioContext {
  return getAudioBusGraph().context;
}

export function getAudioBusInput(kind: AudioBusKind): AudioNode {
  return getAudioBusGraph()[kind];
}

export function syncAudioBusSettings(options: { muteDelayMs?: number } = {}): void {
  nativeReceiveRoute.settingsChanged?.();
  syncVoiceElements(options.muteDelayMs || 0);
  if (!graph) return;
  const notificationGain = !ownerPlayoutFault && hasNativeOwner() ? 0 : getNotificationVolumeMultiplier();
  const masterGain = getStoredMasterVolume() / 100;
  graph.sfx.gain.value = notificationGain;
  graph.outputCue.gain.value = state.localAppAudioSuppressed ? 0 : notificationGain * masterGain;
  const now = graph.context.currentTime;
  const muted = state.outputMuted || state.localAppAudioSuppressed;
  const muteDelayMs = muted ? Math.max(0, options.muteDelayMs || 0) : 0;
  graph.master.gain.cancelScheduledValues(now);
  if (muteDelayMs > 0) {
    graph.master.gain.setValueAtTime(graph.master.gain.value, now);
    graph.master.gain.setValueAtTime(0, now + muteDelayMs / 1000);
    return;
  }
  graph.master.gain.setValueAtTime(muted ? 0 : masterGain, now);
}

function removeSinkElement(): void {
  sinkElement?.pause();
  if (sinkElement) sinkElement.srcObject = null;
  sinkElement?.remove();
  sinkElement = null;
  sinkDestination = null;
}

function connectDefaultOutput(current: AudioBusGraph): void {
  current.limiter.disconnect();
  current.limiter.connect(current.context.destination);
  removeSinkElement();
}

function speakerSelectionDenied(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'NotAllowedError' || error.name === 'SecurityError')
  );
}

async function applyAudioBusOutput(sinkId: string): Promise<boolean> {
  const current = getAudioBusGraph();

  if (ownerPlayoutFault) return true;
  const contextWithSink = current.context;
  if (supportsContextSink() && hasContextSink(contextWithSink)) {
    removeSinkElement();
    const selected = await transitionAudioOutput({
      disconnect: () => current.limiter.disconnect(),
      select: async () => {
        try {
          await contextWithSink.setSinkId(sinkId);
        } catch (error) {
          // speaker-selection defaults to the parent origin, so a cross-origin
          // widget cannot retarget the context. The default device still plays
          // once the limiter is connected; leaving it disconnected drops every
          // interface sound while voices on their own elements stay audible.
          if (sinkId === '' && speakerSelectionDenied(error)) return;
          throw error;
        }
      },
      connect: () => current.limiter.connect(current.context.destination)
    });
    if (!selected) log.warn('audio context output device unavailable');
    return selected;
  }

  if (supportsElementSink()) {
    if (!sinkId) {
      connectDefaultOutput(current);
      return true;
    }
    const destination = (sinkDestination ||= current.context.createMediaStreamDestination());
    const element = (sinkElement ||= document.createElement('audio'));
    element.autoplay = true;
    // Not on HTMLAudioElement in lib.dom; iOS reads it from any media element.
    Object.assign(element, { playsInline: true });
    const selected = await transitionAudioOutput({
      disconnect: () => current.limiter.disconnect(),
      select: () => element.setSinkId(sinkId),
      connect: () => {
        element.srcObject = destination.stream;
        if (!element.isConnected) document.body.append(element);
        current.limiter.connect(destination);
      }
    });
    if (!selected) {
      log.warn('audio element output device unavailable');
      removeSinkElement();
      return false;
    }

    try {
      await sinkElement.play();
    } catch (error) {
      log.warn('audio element playback requires a user gesture', errorContext(error));
      state.audioUnlockPending = true;
    }
    return true;
  }

  if (sinkId) {
    current.limiter.disconnect();
    removeSinkElement();
    return false;
  }
  connectDefaultOutput(current);
  return true;
}

export function syncAudioBusOutput(requestedId = state.outputDeviceId || ''): Promise<boolean> {
  nativeReceiveRoute.settingsChanged?.();
  const applyRequestedOutput = async () => {
    const selected = await applyAudioBusOutput(requestedId);
    if (selected) onSystemFallback = false;
    for (const element of voiceElements.keys()) {
      if (!routedSources.has(element)) applyElementSink(element, requestedId);
    }
    return selected;
  };
  return queueAudioOutputTransition(applyRequestedOutput);
}

/** Chooses the room's output device from outside the room; resolves whether the device took it. */
export function setOutputDevice(deviceId: string): Promise<boolean> {
  state.outputDeviceId = deviceId;
  return syncAudioBusOutput(deviceId);
}

/** Selects the saved speaker, or the system one while that speaker is gone. */
export function restoreSavedOutput(): Promise<boolean> {
  return selectOutputOrSystem(syncAudioBusOutput, state.outputDeviceId || '', () => {
    onSystemFallback = true;
  });
}

/** Goes back to a saved choice after a failed pick, from outside the room. */
export function restoreOutputDevice(deviceId: string): Promise<boolean> {
  state.outputDeviceId = deviceId;
  return restoreSavedOutput();
}

/**
 * Leaves a saved speaker that has just disappeared. It is not asked first: a sink
 * selecting itself succeeds without touching the device, gone or not.
 */
export async function moveOutputToSystem(): Promise<boolean> {
  if (onSystemFallback) return true;
  const selected = await syncAudioBusOutput('');
  if (selected) onSystemFallback = true;
  return selected;
}

export function isOutputOnSystemFallback(): boolean {
  return onSystemFallback;
}

function outputGain(): number {
  if (state.outputMuted || state.localAppAudioSuppressed) return 0;
  return getStoredMasterVolume() / 100;
}

function applyElementSink(element: HTMLMediaElement, sinkId: string): void {
  if (!supportsElementSink()) return;
  if ((element.sinkId || '') === sinkId) return;
  element
    .setSinkId(sinkId)
    .catch((error: unknown) => log.warn('voice element output device unavailable', errorContext(error)));
}

/**
 * Plays one remote voice. Chrome's echo canceller only takes audio that WebRTC
 * itself renders as its reference, so a voice mixed through Web Audio is
 * never subtracted from the listener's microphone and leaks back as echo for
 * anyone on speakers. Voices therefore play on their own element whenever the
 * requested level fits in [0, 1]; only a boost above 100% (per-user or master)
 * needs the Web Audio mix and its limiter.
 */
export function playVoiceElement(element: HTMLMediaElement, playback: VoicePlayback): VoicePlaybackPath {
  voiceElements.set(element, playback);
  return applyVoicePlayback(element, playback);
}

export function setBrowserVoiceHandoffMuted(muted: boolean): void {
  if (voiceHandoffMuted === muted) return;
  voiceHandoffMuted = muted;
  syncVoiceElements(0);
}

function applyVoicePlayback(element: HTMLMediaElement, playback: VoicePlayback): VoicePlaybackPath {
  const requested = Number.isFinite(playback.volume) ? Math.min(2, Math.max(0, playback.volume)) : 1;
  const level = ownerPlayoutFault || voiceHandoffMuted || playback.muted ? 0 : requested * outputGain();
  if (level > 1) {
    return routeMediaStreamElement(element, 'voice', { muted: playback.muted, volume: requested }) ? 'mixed' : 'none';
  }

  releaseRoutedSource(element);
  const stream = element.srcObject instanceof MediaStream ? element.srcObject : null;
  if (!stream?.getAudioTracks().some((track) => track.readyState !== 'ended')) {
    element.muted = true;
    return 'none';
  }
  element.volume = level;
  element.muted = level <= 0;
  applyElementSink(element, onSystemFallback ? '' : state.outputDeviceId || '');
  return 'direct';
}

function syncVoiceElements(muteDelayMs: number): void {
  const apply = () => {
    for (const [element, playback] of voiceElements) applyVoicePlayback(element, playback);
  };
  if (muteDelayMs > 0 && outputGain() === 0) window.setTimeout(apply, muteDelayMs);
  else apply();
}

function busNode(current: AudioBusGraph, kind: AudioBusKind): GainNode {
  return current[kind];
}

export function routeMediaStreamElement(
  mediaElement: HTMLMediaElement,
  kind: AudioBusKind,
  options: { muted: boolean; volume: number }
): boolean {
  const stream = mediaElement.srcObject instanceof MediaStream ? mediaElement.srcObject : null;
  const hasLiveAudio = Boolean(stream?.getAudioTracks().some((track) => track.readyState !== 'ended'));
  if (!stream || !hasLiveAudio) {
    releaseRoutedSource(mediaElement);
    mediaElement.muted = true;
    return false;
  }

  const current = getAudioBusGraph();
  let routed = routedSources.get(mediaElement);
  if (!routed || routed.stream !== stream || routed.bus !== kind) {
    releaseRoutedSource(mediaElement);
    let source: MediaStreamAudioSourceNode;
    try {
      source = current.context.createMediaStreamSource(stream);
    } catch (error) {
      mediaElement.muted = true;
      ownerPlayoutFault?.('playout-media-source-failed');
      throw error;
    }
    const gain = current.context.createGain();
    source.connect(gain);
    gain.connect(busNode(current, kind));
    routed = { bus: kind, gain, source, stream };
    routedSources.set(mediaElement, routed);
  }

  const volume = Number.isFinite(options.volume) ? Math.min(2, Math.max(0, options.volume)) : 1;
  routed.gain.gain.value = options.muted ? 0 : volume;
  mediaElement.volume = 1;
  mediaElement.muted = true;
  return true;
}

export function releaseMediaStreamElement(mediaElement: HTMLMediaElement): void {
  voiceElements.delete(mediaElement);
  releaseRoutedSource(mediaElement);
}

function releaseRoutedSource(mediaElement: HTMLMediaElement): void {
  const routed = routedSources.get(mediaElement);
  if (!routed) return;
  routed.source.disconnect();
  routed.gain.disconnect();
  routedSources.delete(mediaElement);
}

export async function unlockAudioBus(): Promise<void> {
  const current = getAudioBusGraph();
  await current.context.resume();
  if (sinkElement) await sinkElement.play();
}
