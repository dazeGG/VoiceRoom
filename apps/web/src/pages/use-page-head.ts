import { onBeforeUnmount, onMounted, watchEffect } from 'vue';

export function usePageHead(title: string | (() => string)): void {
  let previousTitle = document.title;
  let stop = (): void => {};

  onMounted(() => {
    previousTitle = document.title;
    stop = watchEffect(() => {
      document.title = typeof title === 'function' ? title() : title;
    });
  });

  onBeforeUnmount(() => {
    stop();
    document.title = previousTitle;
  });
}
