<script setup lang="ts">
import OverlayExitContent from '../OverlayExitContent';
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle
} from 'reka-ui';
import { t } from '../../i18n';
import { computed, useTemplateRef } from 'vue';
import { motionTime, useDialogExit, useExitSnapshot, useOverlayOpen } from '../overlay-motion';
import Button from '../Button/Button.vue';
import { registerDialogOverlayTarget } from '../Dialog/dialog-overlay-target';
import { useDialogLock } from '../Dialog/dialog-lock';
import type { AlertDialogProps } from './types';

const props = withDefaults(defineProps<AlertDialogProps>(), { tone: 'default' });
const overlay = useTemplateRef<HTMLElement>('overlay');
const isOpen = useOverlayOpen(
  () => props.open,
  () => motionTime(overlay.value, 'transition')
);
const appearance = useExitSnapshot(
  () => isOpen.value,
  () => ({ ...props })
);
const lock = useDialogLock(() => appearance.value.locked);

const emit = defineEmits<{ confirm: []; cancel: [] }>();
const noticeTarget = useTemplateRef<HTMLElement>('noticeTarget');
registerDialogOverlayTarget(computed(() => (isOpen.value ? noticeTarget.value : null)));
const { leaving, onCloseAutoFocus } = useDialogExit(
  () => isOpen.value,
  () => overlay.value
);

function onOpenChange(next: boolean): void {
  if (!next && isOpen.value) emit('cancel');
}
</script>

<template>
  <AlertDialogRoot :open="isOpen" @update:open="onOpenChange">
    <AlertDialogPortal>
      <div
        v-if="isOpen || leaving"
        ref="overlay"
        class="ui-overlay ui-overlay--alert"
        :inert="!isOpen"
        :class="{ 'ui-overlay--leaving': !isOpen }"
        data-vr-part="dialog-overlay"
        :data-vr-locked="lock"
      >
        <AlertDialogContent
          force-mount
          class="ui-dialog ui-dialog--sm ui-dialog--alert"
          data-vr-part="dialog"
          aria-modal="true"
          @close-auto-focus="onCloseAutoFocus"
        >
          <OverlayExitContent :open="isOpen">
            <header class="ui-dialog__head">
              <div class="ui-dialog__titles">
                <AlertDialogTitle as="h2" class="ui-dialog__title">{{ title }}</AlertDialogTitle>
                <AlertDialogDescription class="ui-dialog__desc">{{ description }}</AlertDialogDescription>
              </div>
            </header>
            <div v-if="$slots.default" class="ui-dialog__body">
              <slot />
            </div>
            <footer class="ui-dialog__foot">
              <AlertDialogCancel as-child>
                <Button variant="ghost">{{ cancelLabel ?? t('Отмена') }}</Button>
              </AlertDialogCancel>
              <Button :variant="tone === 'danger' ? 'danger' : 'primary'" :busy="busy" @click="emit('confirm')">
                {{ confirmLabel }}
              </Button>
            </footer>
          </OverlayExitContent>
          <div ref="noticeTarget"></div>
        </AlertDialogContent>
      </div>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
