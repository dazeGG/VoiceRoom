<script setup lang="ts">
// Every theme as a card with a small room, and the tile that adds one.
import { Plus } from '@lucide/vue';
import { Button, RadioGroup, RadioGroupItem } from '@voiceroom/ui-kit/components';
import { useTemplateRef } from 'vue';
import { t } from '@/shared/i18n';
import { useThemeStore, type Theme } from '@/shared/theme/theme.store';
import ThemePreview from '@/shared/theme/ThemePreview.vue';

const emit = defineEmits<{ select: [id: string]; add: [] }>();

const theme = useThemeStore();
const root = useTemplateRef<HTMLElement>('root');
const addTile = useTemplateRef<{ button: HTMLElement | null }>('addTile');

/** A standard theme nobody has edited is painted by its own class. */
function previewClass({ id, standard }: Theme): string | undefined {
  return standard && !theme.isChanged(id) ? `theme--${id}` : undefined;
}

function select(id: string | null): void {
  if (id) emit('select', id);
}

defineExpose({
  focusSelected: (): void => root.value?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus(),
  focusAdd: (): void => addTile.value?.button?.focus()
});
</script>

<template>
  <div ref="root" class="theme-list">
    <RadioGroup
      variant="card"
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
          variant="card"
        >
          <template #preview>
            <ThemePreview size="card" :seed="item.seed" :theme-class="previewClass(item)" />
          </template>
          <span class="theme-list__name">{{ item.name }}</span>
        </RadioGroupItem>
      </template>
    </RadioGroup>
    <Button ref="addTile" class="theme-list__add" variant="dashed" layout="tile" @click="emit('add')">
      <template #icon><Plus aria-hidden="true" /></template>
      {{ t('Добавить') }}
    </Button>
  </div>
</template>
