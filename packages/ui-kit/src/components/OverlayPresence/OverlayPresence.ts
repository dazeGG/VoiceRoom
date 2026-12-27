import { computed, defineComponent, h, inject, onScopeDispose, provide, ref, watch } from 'vue';
import OverlayExitContent from '../OverlayExitContent';
import { overlayPresenceKey } from '../overlay-motion';

/**
 * Replaces `v-if` around a window: it stays for its exit animation, showing what it last
 * showed, while the kit overlays inside close. With nothing to animate it goes at once.
 */
export default defineComponent({
  name: 'OverlayPresence',
  props: { show: { type: Boolean, required: true } },
  setup(props, { slots }) {
    const parent = inject(overlayPresenceKey, null);
    const exits = new Set<() => number>();
    const exitTime = () => Math.max(0, ...Array.from(exits, (exit) => exit()));
    const leaving = ref(false);
    let timer: ReturnType<typeof setTimeout>;
    let opening = 0;

    provide(overlayPresenceKey, {
      closing: computed(() => leaving.value || Boolean(parent?.closing.value)),
      register(exit) {
        exits.add(exit);
        return () => exits.delete(exit);
      }
    });
    if (parent) onScopeDispose(parent.register(exitTime));

    // Runs before the render that follows `show`, while the overlays still look open.
    watch(
      () => props.show,
      (show) => {
        clearTimeout(timer);
        // Every opening is a new instance, as with `v-if`, also during an exit.
        if (show) opening += 1;
        const delay = show ? 0 : exitTime();
        leaving.value = delay > 0;
        // A timer, not animationend: a hidden document may never deliver the event.
        if (delay) timer = setTimeout(() => (leaving.value = false), delay + 50);
      }
    );
    onScopeDispose(() => clearTimeout(timer));

    return () =>
      props.show || leaving.value
        ? h(
            OverlayExitContent,
            { key: opening, open: props.show && !parent?.closing.value },
            { default: () => slots.default?.() }
          )
        : null;
  }
});
