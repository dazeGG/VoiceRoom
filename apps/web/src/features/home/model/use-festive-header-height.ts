import { useTemplateRef, watchEffect } from 'vue';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';

export function useFestiveHeaderHeight(report: (height: number) => void): void {
  const header = useTemplateRef<HTMLElement>('festiveHeader');
  const appearance = useAppearanceStore();

  watchEffect(
    (onCleanup) => {
      const element = header.value;
      if (!appearance.festiveDecor || !element) return;
      const measure = () => report(element.getBoundingClientRect().height);
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(element, { box: 'border-box' });
      onCleanup(() => observer.disconnect());
    },
    { flush: 'post' }
  );
}
