import {
  DEFAULT_WIDGET_HEIGHT,
  DEFAULT_WIDGET_WIDTH,
  decodeWidgetEmbedConfig,
  encodeWidgetConfig,
  parseWidgetEntry,
  parseWidgetConfig,
  parseWidgetMessage,
  widgetOrigin,
  type WidgetEntry
} from '@voiceroom/shared/contracts/widget';
import { createWidgetLauncher } from '@voiceroom/ui-kit/components/widget-launcher';
import { createWidgetFrameExpansion } from '@voiceroom/ui/widget-frame-expansion';

function readEntry({ roomKey, guestName, autoJoin }: DOMStringMap): WidgetEntry | null {
  if (roomKey === undefined) return null;
  const name = guestName?.trim();
  return parseWidgetEntry({
    roomKey,
    ...(name ? { name } : {}),
    ...(autoJoin === undefined ? {} : { autoJoin: true })
  });
}

export function mountWidget(container: HTMLElement, serviceOrigin: string): () => void {
  const base = decodeWidgetEmbedConfig(container.dataset.config ?? '');
  // Older loaders reject extra config fields but safely ignore new data attributes.
  const { mediaRegion } = container.dataset;
  const config = mediaRegion === undefined ? base : parseWidgetConfig({ ...base, mediaRegion });
  const entry = readEntry(container.dataset);
  const origin = widgetOrigin(serviceOrigin);
  const parentOrigin = widgetOrigin(window.location.origin);
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(24)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  const frame = document.createElement('iframe');
  frame.title = 'VoiceRoom';
  frame.allow =
    config.camera === false
      ? "microphone; camera 'none'; autoplay; clipboard-write"
      : 'microphone; camera; display-capture; fullscreen; autoplay; clipboard-write';
  frame.referrerPolicy = 'no-referrer';
  const fragment = new URLSearchParams({ config: encodeWidgetConfig(config), parentOrigin, nonce });
  if (entry) fragment.set('entry', JSON.stringify(entry));
  frame.src = `${origin}/embed/v1#${fragment}`;
  const width = config.width ? `${config.width}px` : `var(--voiceroom-width,${DEFAULT_WIDGET_WIDTH}px)`;
  const height = config.height ? `${config.height}px` : `var(--voiceroom-height,${DEFAULT_WIDGET_HEIGHT}px)`;
  const floating = config.mode === 'floating';
  const fillHeight =
    !floating && config.height === undefined && globalThis.CSS?.supports('contain-intrinsic-height', '520px');
  const floatingWidth = `min(${width},calc(100vw - ${2 * config.offset}px))`;
  const frameWidth = !floating && config.width ? `min(${width},100%)` : '100%';
  const frameHeight = floating
    ? `min(${height},max(0px,calc(100dvh - ${2 * config.offset + 60}px)))`
    : fillHeight
      ? '100%'
      : `min(${height},100dvh)`;
  frame.style.cssText = `--vr-bg:${config.background};display:block;flex:none;box-sizing:border-box;border:0;width:${frameWidth};height:${frameHeight};border-radius:${config.radius}px;background:var(--vr-bg);pointer-events:auto;`;
  const previousContain = container.style.getPropertyValue('contain');
  const previousIntrinsicHeight = container.style.getPropertyValue('contain-intrinsic-height');
  if (fillHeight) {
    // The host can give the slot an explicit height. Otherwise reserve a normal in-flow fallback.
    container.style.setProperty('contain', 'size layout');
    container.style.setProperty('contain-intrinsic-height', `min(${height},100dvh)`);
    frame.style.position = 'absolute';
    frame.style.inset = '0';
  }
  const launcher = createWidgetLauncher({
    floating,
    background: config.background,
    text: config.text,
    accent: config.accent
  });
  const sendExpandState = (active: boolean) =>
    frame.contentWindow?.postMessage({ version: 1, type: 'expandState', nonce, active }, origin);
  const expansion = createWidgetFrameExpansion(frame, container, sendExpandState);
  let collapsed = false;
  const collapse = (next: boolean) => {
    if (next) expansion.closeImmediately();
    collapsed = next;
    frame.inert = next;
    frame.style.visibility = next ? 'hidden' : 'visible';
    frame.style.position = next ? 'absolute' : 'relative';
    frame.style.pointerEvents = next ? 'none' : 'auto';
    if (floating) container.style.width = next ? 'max-content' : floatingWidth;
    launcher.setExpanded(!next);
    if (next) launcher.element.focus();
    else frame.focus();
  };
  launcher.element.addEventListener('click', () => collapse(!collapsed));
  if (floating) {
    const [vertical, horizontal] = config.corner.split('-');
    container.style.cssText += `;position:fixed;${vertical}:${config.offset}px;${horizontal}:${config.offset}px;display:flex;flex-direction:column;align-items:${horizontal === 'right' ? 'flex-end' : 'flex-start'};gap:12px;width:${floatingWidth};max-width:calc(100vw - ${2 * config.offset}px);box-sizing:border-box;pointer-events:none;z-index:2147483000;`;
  }
  const receive = (event: MessageEvent<unknown>) => {
    if (event.source !== frame.contentWindow || event.origin !== origin) return;
    const message = parseWidgetMessage(event.data);
    if (!message || message.nonce !== nonce) return;
    if (message.type === 'ready') {
      frame.contentWindow?.postMessage({ version: 1, type: 'initialize', nonce }, origin);
      sendExpandState(expansion.active);
    }
    if (message.type === 'requestCollapse' && config.mode === 'floating') collapse(true);
    if (message.type === 'requestExpand' && !collapsed) {
      expansion.set(message.active ?? !expansion.active);
    }
    if (message.type === 'callState') {
      if (message.active === false) expansion.closeImmediately();
      launcher.setInCall(message.active === true);
    }
  };
  window.addEventListener('message', receive);
  container.append(frame, launcher.element);
  let disposed = false;
  const observer = new MutationObserver(() => {
    if (!container.isConnected) dispose();
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    window.removeEventListener('message', receive);
    expansion.dispose();
    frame.remove();
    launcher.element.remove();
    if (fillHeight) {
      container.style.setProperty('contain', previousContain);
      container.style.setProperty('contain-intrinsic-height', previousIntrinsicHeight);
    }
  };
  observer.observe(document.documentElement, { childList: true, subtree: true });
  return dispose;
}
