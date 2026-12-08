import { defineStore } from 'pinia';
import { isReactive, markRaw, reactive, watch } from 'vue';
import { createInitialRoomState, readRoomPreferences } from '../model/room-state';
import type { AppState } from './types';
import { getInstalledCallPorts } from '../ports';

/**
 * Single source of truth for the room runtime, made reactive with `reactive`.
 *
 * Imperative client code keeps mutating it exactly as before: the reactive proxy is
 * transparent to plain reads and writes, while components read fields reactively.
 * `peers` and the peer id sets are reactive `Map`/`Set`s, so their changes reach
 * components on their own. A MediaStream is not reactive: tracks added to or
 * removed from a screen stream in place are announced with `screenUi.revision`.
 *
 * Vue proxies class instances (LiveKit's `Room`, publications), which breaks identity
 * checks, so a top-level field holding a value of that kind is marked raw when it is
 * assigned to `state` (rule 4). The contents of a Map, Set or array are not marked. A Map
 * or Set assigned here that is not already reactive (`localScreenPublications`, which holds
 * LiveKit publications) is marked raw as a whole, so its values stay unproxied. `peers` and
 * the peer id sets are made reactive explicitly by whoever creates them, and a participant
 * put into `state.peers` or `state.self` must be made reactive by whoever creates it.
 *
 * The client imports `state` directly, as it always did; `useRoomRuntimeStore().state` is
 * the same object for components. It lives for the page, like the Svelte `$state` did,
 * so a test resets it with `Object.assign(state, createInitialRoomState())`.
 */
const PLAIN_PROTOTYPES: ReadonlySet<object | null> = new Set([
  null,
  Reflect.getPrototypeOf({}),
  Reflect.getPrototypeOf([])
]);

function isForeignObject(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || value instanceof Map || value instanceof Set) return false;
  return !PLAIN_PROTOTYPES.has(Reflect.getPrototypeOf(value));
}

function isPlainCollection(value: unknown): value is object {
  return (value instanceof Map || value instanceof Set) && !isReactive(value);
}

// `reactive()` types a LiveKit class as its public shape, so `state` keeps the `AppState`
// type through a proxy whose traps hand every access to the reactive view.
let preferencesLoaded = Boolean(getInstalledCallPorts());
const initialState = createInitialRoomState();
const reactiveState = reactive(initialState);

export const state: AppState = new Proxy(initialState, {
  get: (_target, key) => {
    const value: unknown = Reflect.get(reactiveState, key);
    return value;
  },
  set: (_target, key, value: unknown) =>
    Reflect.set(reactiveState, key, isForeignObject(value) || isPlainCollection(value) ? markRaw(value) : value),
  has: (_target, key) => Reflect.has(reactiveState, key),
  deleteProperty: (_target, key) => Reflect.deleteProperty(reactiveState, key),
  ownKeys: () => Reflect.ownKeys(reactiveState)
});

export function hydrateRoomPreferences(): void {
  if (preferencesLoaded) return;
  Object.assign(state, readRoomPreferences());
  preferencesLoaded = true;
}

export const useRoomRuntimeStore = defineStore('room-runtime', () => ({ state }));

/** The name the room client was given for `roomId` when it is the room it holds, else ''. */
export function clientRoomName(roomId: string | null): string {
  return (state.roomId === roomId && state.roomName) || '';
}

export function onCallCaptureScopeChange(cleanup: () => void): () => void {
  return watch([() => state.roomId, () => state.callId, () => state.joined || state.connecting], cleanup, {
    flush: 'sync'
  });
}

export function isLocalSpeaking(): boolean {
  return Boolean(state.self?.speaking);
}
