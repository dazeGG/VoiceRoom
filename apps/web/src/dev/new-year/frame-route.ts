import type { Component } from 'vue';
import { installFrameEnv } from './frame-env';

/** The frame's route: the fakes are in place before the page's code asks for anything. */
export async function loadFrame(): Promise<Component> {
  installFrameEnv(window.location.search);
  return (await import('./FrameView.vue')).default;
}
