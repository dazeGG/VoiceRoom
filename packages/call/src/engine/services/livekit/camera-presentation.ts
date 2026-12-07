const OFFSCREEN_DELAY_MS = 300;
const presentations = new WeakMap<MediaStream, Set<{ offscreen: boolean }>>();

export function isCameraOffscreen(stream: MediaStream): boolean {
  const views = presentations.get(stream);
  return Boolean(views?.size && [...views].every((view) => view.offscreen));
}

/** A missing element represents a presentation that must keep receiving, such as mobile PiP. */
export function observeCameraPresentation(
  stream: MediaStream,
  changed: () => void,
  video?: HTMLVideoElement
): () => void {
  const views = presentations.get(stream) ?? new Set<{ offscreen: boolean }>();
  presentations.set(stream, views);
  const view = { offscreen: false };
  views.add(view);

  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let observer: IntersectionObserver | undefined;
  const observe = (): void => {
    observer?.disconnect();
    clearTimeout(timer);
    view.offscreen = false;
    changed();
    const current = ++generation;
    if (!video || typeof IntersectionObserver !== 'function' || inPictureInPicture()) return;

    observer = new IntersectionObserver((entries) => {
      if (current !== generation) return;
      const entry = entries.at(-1);
      if (!entry || !video.isConnected) return;
      const { boundingClientRect: rect, rootBounds: root } = entry;
      const outside =
        !entry.isIntersecting &&
        rect.width > 0 &&
        rect.height > 0 &&
        root &&
        root.width > 0 &&
        root.height > 0 &&
        !inPictureInPicture();
      clearTimeout(timer);
      if (outside) {
        timer = setTimeout(() => {
          if (!video.isConnected || inPictureInPicture()) return;
          view.offscreen = true;
          changed();
        }, OFFSCREEN_DELAY_MS);
      } else {
        view.offscreen = false;
        changed();
      }
    });
    observer.observe(video);
  };

  function inPictureInPicture(): boolean {
    return (
      !!video &&
      (video.ownerDocument.pictureInPictureElement === video ||
        ('webkitPresentationMode' in video && video.webkitPresentationMode === 'picture-in-picture'))
    );
  }

  video?.addEventListener('enterpictureinpicture', observe);
  video?.addEventListener('leavepictureinpicture', observe);
  video?.addEventListener('webkitpresentationmodechanged', observe);
  observe();
  return () => {
    ++generation;
    clearTimeout(timer);
    observer?.disconnect();
    video?.removeEventListener('enterpictureinpicture', observe);
    video?.removeEventListener('leavepictureinpicture', observe);
    video?.removeEventListener('webkitpresentationmodechanged', observe);
    views.delete(view);
    changed();
  };
}
