/**
 * Cuts one frame off from the outside before the app mounts in it: storage in memory (frames share
 * an origin with the real app), an in-page stand-in for the API, silent API sockets, a phone's
 * identity where the frame is a phone, and the season clock of the person shown.
 */
import type { HatId, MyHats } from '@voiceroom/shared/contracts/hats';
import { seasonNow, setSeasonClock } from '@/shared/season/clock';
import { DEVICES, readScenario, colorOf, viewerOf, type Scenario } from './scenario';
import { frameTime, momentOf, type ClockState, type Zone } from './time';

declare global {
  interface Window {
    /** Set by the sandbox page; its frames read the shared clock from it. */
    newYearClock?: () => ClockState;
    /** Set by a frame; the sandbox page reads the line under it from it. */
    newYearFrame?: { describe(): string };
  }
}

export interface FrameEnv {
  scenario: Scenario;
  zone: Zone;
  clock(): ClockState;
  /** While a frame rebuilds its past, the clock stands at this moment instead. */
  replayAt: number | null;
  /** What the server would say about the viewer's hats. */
  hats: MyHats;
}

let current: FrameEnv | null = null;

export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
    removeItem: (key) => void items.delete(key),
    key: (index) => [...items.keys()][index] ?? null
  };
}

export const emptyHats = (): MyHats => ({
  season: true,
  worn: null,
  heart: null,
  earned: [],
  progress: { antlersMinutes: 0, antlersGoalMinutes: 600 }
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}

const CHAT_LINES = [
  ['Макс', 'Ну что, шампанское все налили?'],
  ['Вера', 'У нас ещё целый час, не торопите!'],
  ['Саша', 'А мы уже в 2027-м, тут отлично']
] as const;

function chatMessages() {
  return CHAT_LINES.map(([name, text], index) => ({
    authorUserId: null,
    avatarAccent: null,
    avatarColorKey: colorOf(name),
    avatarUrl: null,
    createdAt: seasonNow().getTime() - (CHAT_LINES.length - index) * 60_000,
    editedAt: null,
    id: `message-${index}`,
    name,
    peerId: `sandbox-${index}`,
    roomId: 'newyear-dev',
    text,
    attachments: []
  }));
}

function chatHistory() {
  return {
    contractVersion: 1,
    mode: 'latest',
    messages: chatMessages().map((message) => ({
      id: message.id,
      kind: 'room',
      createdAt: message.createdAt,
      content: { type: 'text', text: message.text },
      cursor: message.id,
      readCursor: message.id,
      author: {
        userId: null,
        peerId: message.peerId,
        name: message.name,
        avatarColorKey: colorOf(message.name),
        avatarUrl: null,
        avatarAccent: null
      }
    })),
    pageInfo: { hasMoreBefore: false, hasMoreAfter: false }
  };
}

/** The few answers a room in a call asks for; anything else simply never answers, so nothing fails. */
async function answer(env: FrameEnv, path: string, init: RequestInit | undefined): Promise<Response> {
  if (path === '/api/hats') return json({ ok: true, hats: env.hats });
  if (path === '/api/hats/worn') {
    const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
    const worn: HatId | null =
      typeof body === 'object' && body && 'hat' in body && body.hat === 'midnight' ? 'midnight' : null;
    env.hats = { ...env.hats, worn };
    return json({ ok: true, hats: env.hats });
  }
  if (path.endsWith('/chat/history')) return json(chatHistory());
  if (path.endsWith('/chat')) return json({ ok: true, roomId: 'newyear-dev', messages: chatMessages() });
  return new Promise<Response>(() => {});
}

function fakeNetwork(env: FrameEnv): void {
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    return url.pathname.startsWith('/api/') ? answer(env, url.pathname, init) : realFetch(input, init);
  };
  navigator.sendBeacon = () => true;
  // The dev server's own socket stays real.
  window.WebSocket = new Proxy(window.WebSocket, {
    construct(target, args: ConstructorParameters<typeof WebSocket>) {
      if (!String(args[0]).includes('/api/')) return new target(...args);
      return Object.assign(new EventTarget(), { readyState: 0, send: () => {}, close: () => {} });
    }
  });
}

export function installFrameEnv(search: string): FrameEnv {
  const query = new URLSearchParams(search);
  const scenario = readScenario(query);
  // Opened on its own, a frame runs from `?at=` (seconds from Moscow midnight).
  const own: ClockState = {
    at: Number(query.get('at') ?? '-20') * 1000,
    anchor: Date.now(),
    speed: 1,
    playing: true,
    seek: 0
  };
  const env: FrameEnv = {
    scenario,
    zone: viewerOf(scenario).zone ?? 'moscow',
    clock: () => (window.parent !== window ? window.parent.newYearClock?.() : undefined) ?? own,
    replayAt: null,
    hats: emptyHats()
  };
  for (const name of ['localStorage', 'sessionStorage'] as const) {
    Object.defineProperty(window, name, { configurable: true, value: memoryStorage() });
  }
  if (DEVICES[scenario.device].phone) {
    Object.defineProperty(navigator, 'userAgentData', { configurable: true, value: { mobile: true } });
  }
  fakeNetwork(env);
  setSeasonClock(() => frameTime(env.replayAt ?? momentOf(env.clock()), env.zone));
  current = env;
  return env;
}

export function frameEnv(): FrameEnv {
  if (!current) throw new Error('The frame environment is not installed');
  return current;
}
