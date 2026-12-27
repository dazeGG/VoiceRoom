<script setup lang="ts">
// Every theme as a card with a small room, and the tile that adds one.
import { Plus } from '@lucide/vue';
import { Button, RadioGroup, RadioGroupItem } from '@voiceroom/ui-kit/components';
import { useTemplateRef } from 'vue';
import { t } from '@/shared/i18n';
import { standardClass } from '@/shared/theme/theme-match';
import { useThemeStore } from '@/shared/theme/theme.store';
import ThemePreview from '@/shared/theme/ThemePreview.vue';

defineProps<{ phone?: boolean }>();
const emit = defineEmits<{ select: [id: string]; add: [] }>();

const theme = useThemeStore();
const root = useTemplateRef<HTMLElement>('root');
const addTile = useTemplateRef<{ button: HTMLElement | null }>('addTile');

function select(id: string | null): void {
  if (id) emit('select', id);
}

defineExpose({
  focusSelected: (): void => root.value?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus(),
  focusAdd: (): void => addTile.value?.button?.focus()
});
</script>

<template>
  <div ref="root" class="theme-list" :class="{ 'theme-list--phone': phone }">
    <RadioGroup
      :variant="phone ? 'tile' : 'card'"
      class="theme-list__radios"
      :aria-label="t('Цветовая тема')"
      :model-value="theme.active.id"
      @update:model-value="select"
    >
      <template #item>
        <RadioGroupItem
          v-for="item in theme.themes"
          :key="item.id"
          :option="{ value: item.id, label: item.name }"
          :variant="phone ? 'tile' : 'card'"
        >
          <template #preview>
            <ThemePreview size="card" :seed="item.seed" :theme-class="standardClass(item.seed)" />
          </template>
          <span
            v-if="phone"
            class="theme-list__swatch"
            :style="{ '--vr-theme-swatch': item.seed.accent }"
            aria-hidden="true"
          />
          <span class="theme-list__name">{{
            phone && item.standard ? item.name.replace(/^Graphite /, '') : item.name
          }}</span>
        </RadioGroupItem>
      </template>
    </RadioGroup>
    <Button
      ref="addTile"
      class="theme-list__add"
      variant="dashed"
      layout="tile"
      :size="phone ? 'lg' : undefined"
      @click="emit('add')"
    >
      <template #icon><Plus aria-hidden="true" /></template>
      {{ t('Добавить') }}
    </Button>
  </div>
</template>
