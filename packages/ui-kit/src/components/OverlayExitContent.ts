import { defineComponent, Fragment, h, isVNode, withMemo, type ComponentInternalInstance, type VNode } from 'vue';
import { overlayInstances } from './overlay-motion';

const held = new WeakSet<ComponentInternalInstance>();

// The memo stops updates from above, but each component inside still re-renders when
// something it reads changes, such as a subject cleared on close. Hold those renders too:
// stopping the effect would be final, so swap what it runs and put it back on reopen.
// ReactiveEffect.pause() is not enough: a job already queued in the same tick still runs.
function hold(node: unknown, releases: Array<() => void>): void {
  if (!isVNode(node)) return;
  const instance = node.component;
  if (!instance) {
    if (Array.isArray(node.children)) for (const child of node.children) hold(child, releases);
    return;
  }
  if (overlayInstances.has(instance)) return;
  if (!held.has(instance)) {
    const { effect }: { effect: { fn: () => unknown } } = instance;
    const render = effect.fn;
    let missed = false;
    held.add(instance);
    effect.fn = () => {
      missed = true;
    };
    releases.push(() => {
      held.delete(instance);
      effect.fn = render;
      if (missed) instance.proxy?.$forceUpdate();
    });
  }
  hold(instance.subTree, releases);
}

export default defineComponent({
  props: { open: Boolean },
  setup(props, { slots }) {
    const cache: VNode[] = [];
    const releases: Array<() => void> = [];
    let revision = 0;
    let hasOpened = false;
    return () => {
      if (props.open) hasOpened = true;
      // Preserve the last frame when the caller clears the slot's subject on close.
      // Some panels mount their content hidden before the first open.
      if (props.open || !hasOpened) {
        revision += 1;
        for (const release of releases.splice(0)) release();
      } else hold(cache[0], releases);
      return withMemo([revision], () => h(Fragment, null, slots.default?.()), cache, 0);
    };
  }
});
