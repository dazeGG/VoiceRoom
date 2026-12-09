<script setup lang="ts">
import { X } from '@lucide/vue';
import { computed } from 'vue';
import { Button, HatPicker, IconButton, Popover } from '@voiceroom/ui-kit/components';
import { isHatId, type HatId } from '@voiceroom/shared/contracts/hats';
import { state as roomClientState } from '@voiceroom/call/engine/core/room-runtime.store';
import { guestHatHow } from '@/entities/hats/guest-hat-copy';
import { hatName } from '@/entities/hats/hat-hint';
import { useGuestTryOnStore } from '@/entities/hats/guest-try-on.store';
import { t } from '@/shared/i18n';

defineProps<{ name: string; colorKey?: string | undefined }>();

const tryOn = useGuestTryOnStore();
const HATS: readonly HatId[] = ['santa', 'knit', 'party', 'antlers', 'midnight'];
const options = computed(() => HATS.map((hat) => ({ value: hat, label: hatName(hat) })));
const people = computed(() => roomClientState.peers.size + 1);

function choose(value: string): void {
  if (isHatId(value)) tryOn.pick(value);
}
</script>

<template>
  <Popover
    :open="tryOn.open"
    role="dialog"
    placement="top-end"
    flip
    floating
    :aria-label="t('Примерить шапку')"
    root-class="guest-try-on"
    @update:open="tryOn.setOpen"
  >
    <template #trigger="{ open, toggle, panelId }">
      <Button
        class="guest-try-on__pill"
        variant="outline"
        size="xs"
        pill
        type="button"
        :aria-expanded="open"
        :aria-controls="panelId"
        @click="toggle"
        >{{ t('Примерить шапку') }}</Button
      >
    </template>
    <template #content="{ close }">
      <div class="guest-try-on__panel">
        <div class="guest-try-on__head">
          <span class="guest-try-on__title">{{ t('Примерьте шапку') }}</span>
          <IconButton :label="t('Закрыть')" :size="28" :tooltip="false" @click="close()">
            <X aria-hidden="true" />
          </IconButton>
        </div>
        <HatPicker
          compact
          :options="options"
          :model-value="tryOn.hat"
          :name="name"
          :color-key="colorKey"
          :aria-label="t('Шапка')"
          @update:model-value="choose"
        />
        <div class="guest-try-on__about">
          <span class="guest-try-on__name">{{ hatName(tryOn.hat) }}</span>
          <span class="guest-try-on__how">{{ guestHatHow(tryOn.hat, people) }}</span>
        </div>
        <Button variant="primary" size="sm" type="button" @click="tryOn.startRegistration()">{{
          t('Создать аккаунт и надеть')
        }}</Button>
      </div>
    </template>
  </Popover>
</template>
