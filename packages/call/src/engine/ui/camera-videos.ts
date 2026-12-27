// Camera <video> elements outlive the tile that shows them. A layout change
// removes one tile and adds another, and a new element would start from black.
// So a released element waits in a hidden corner of the page, still playing,
// until the next tile of the same camera takes it in the same Vue flush.

import { keepVideoFitted, type VideoFit } from './video-fit';

interface CameraVideo {
  element: HTMLVideoElement;
  stream: MediaStream;
  /** The blurred copy behind a picture, not the picture itself. */
  backdrop: boolean;
  /** The camera track it started with: once that one is over the element is not handed on. */
  track: MediaStreamTrack | undefined;
  /** Only the picture itself is kept fitted. */
  fit: VideoFit | undefined;
  /** The timer that throws the element away if no tile takes it. */
  disposal?: number;
}

/** `moveBefore` keeps a moved element playing; Safari and lib.dom do not have it yet. */
type MovingParent = Node & { moveBefore?: (node: Node, child: Node | null) => void };

const shown = new WeakMap<HTMLVideoElement, CameraVideo>();
const parked = new Set<CameraVideo>();
let parking: HTMLElement | undefined;

function liveTrack(stream: MediaStream): MediaStreamTrack | undefined {
  return stream.getVideoTracks().find((track) => track.readyState === 'live');
}

function parkingPlace(): HTMLElement {
  if (parking?.isConnected) return parking;
  parking = document.createElement('div');
  parking.dataset.cameraParking = '';
  parking.setAttribute('aria-hidden', 'true');
  parking.setAttribute('inert', '');
  parking.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none';
  document.body.append(parking);
  return parking;
}

function play(element: HTMLVideoElement): void {
  void element.play().catch(() => {});
}

function move(element: HTMLVideoElement, parent: MovingParent, before: Node | null): void {
  // moveBefore throws unless both ends are in the same document.
  const sameDocument = element.isConnected && parent.isConnected && parent.ownerDocument === element.ownerDocument;
  if (parent.moveBefore && sameDocument) parent.moveBefore(element, before);
  else parent.insertBefore(element, before);
}

function create(stream: MediaStream, backdrop: boolean, parent: Node, before: Node | null): CameraVideo {
  const element = document.createElement('video');
  element.autoplay = true;
  element.muted = true;
  element.setAttribute('playsinline', '');
  parent.insertBefore(element, before);
  element.srcObject = stream;
  play(element);
  const fit = backdrop ? undefined : keepVideoFitted(element);
  return { element, stream, backdrop, track: liveTrack(stream), fit };
}

function dispose(video: CameraVideo): void {
  parked.delete(video);
  video.fit?.stop();
  video.element.srcObject = null;
  video.element.remove();
}

/**
 * Puts a video of the camera before `before`: the one a tile has just released,
 * or a new one. A tile whose camera was replaced (`own` is the element it had)
 * goes on with that element, so the picture is not hidden and fitted anew.
 */
export function takeCameraVideo(
  stream: MediaStream,
  backdrop: boolean,
  parent: Node,
  before: Node | null,
  own?: HTMLVideoElement | null
): HTMLVideoElement {
  const track = liveTrack(stream);
  let video = [...parked].find(
    (candidate) => candidate.stream === stream && candidate.backdrop === backdrop && track && candidate.track === track
  );
  if (!video && own) {
    video = [...parked].find((candidate) => candidate.element === own && candidate.backdrop === backdrop);
    if (video) {
      video.stream = stream;
      video.track = track;
      video.element.srcObject = stream;
    }
  }
  if (video) {
    parked.delete(video);
    window.clearTimeout(video.disposal);
    move(video.element, parent, before);
    // Without moveBefore the move takes it out of the page for an instant.
    if (video.element.paused) play(video.element);
    video.fit?.refit();
  } else {
    video = create(stream, backdrop, parent, before);
  }
  shown.set(video.element, video);
  return video.element;
}

/**
 * Takes the element out of its tile while the tile is still in the page. It is
 * thrown away unless another tile takes it before the next task. The camera
 * track is never stopped.
 */
export function releaseCameraVideo(element: HTMLVideoElement): void {
  const video = shown.get(element);
  if (!video) return;
  shown.delete(element);
  parked.add(video);
  move(element, parkingPlace(), null);
  video.disposal = window.setTimeout(() => dispose(video));
}
