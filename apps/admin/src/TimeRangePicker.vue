<script setup lang="ts">
import { computed, ref } from 'vue';
import { Calendar, ChevronDown } from '@lucide/vue';
import { Field } from '@voiceroom/ui-kit/components';
import { fromInputValue, rangeLabel, toInputValue, type RangePreset, type TimeRange } from './time-range.ts';
import { Button, Popover, TextField } from './ui';

const props = defineProps<{
  value: TimeRange;
  presets: readonly RangePreset[];
  withTime: boolean;
  resolved?: { from: number; to: number } | null | undefined;
}>();
const emit = defineEmits<{ change: [range: TimeRange] }>();
const fromText = ref('');
const toText = ref('');
const invalid = ref(false);
const custom = computed(() => props.value.kind === 'custom');
const inputType = computed(() => (props.withTime ? 'datetime-local' : 'date'));
// The button says the span in few words; the list inside says it in full.
const label = computed(() => {
  const { value, presets, withTime } = props;
  return value.kind === 'preset'
    ? (presets.find((preset) => preset.id === value.id)?.short ?? value.id)
    : rangeLabel(value, presets, withTime);
});
const covered = computed(() =>
  props.resolved ? rangeLabel({ kind: 'custom', ...props.resolved }, props.presets, props.withTime) : ''
);

function prefill(): void {
  const now = Date.now();
  const span = props.value.kind === 'custom' ? props.value : (props.resolved ?? { from: now - 86_400_000, to: now });
  fromText.value = toInputValue(span.from, props.withTime);
  toText.value = toInputValue(span.to, props.withTime);
  invalid.value = false;
}

function choose(id: string, close: () => void): void {
  emit('change', { kind: 'preset', id });
  close();
}

function apply(close: () => void): void {
  const from = fromInputValue(fromText.value, props.withTime);
  const to = fromInputValue(toText.value, props.withTime);
  if (from === null || to === null || from > to) {
    invalid.value = true;
    return;
  }
  emit('change', { kind: 'custom', from, to });
  close();
}
</script>

<template>
  <Popover role="dialog" aria-label="Период" placement="bottom-end" flip>
    <template #trigger="{ open, toggle, panelId }">
      <Button
        variant="outline"
        aria-haspopup="dialog"
        :aria-expanded="open"
        :aria-controls="panelId"
        :aria-label="custom ? `Период: ${label}` : label"
        @click="
          () => {
            if (!open) prefill();
            toggle();
          }
        "
      >
        <template #icon><Calendar aria-hidden="true" /></template>
        {{ label }}
        <ChevronDown aria-hidden="true" />
      </Button>
    </template>
    <template #content="{ close }">
      <div class="admin-range">
        <div class="admin-range__presets" role="group" aria-label="Готовые периоды">
          <Button
            v-for="preset in presets"
            :key="preset.id"
            size="sm"
            :variant="value.kind === 'preset' && value.id === preset.id ? 'soft' : 'plain'"
            :aria-pressed="value.kind === 'preset' && value.id === preset.id"
            :title="preset.label"
            @click="choose(preset.id, close)"
          >
            {{ preset.short }}
          </Button>
        </div>
        <p v-if="covered && !custom" class="admin-range__covered">{{ covered }}</p>
        <form class="admin-range__form" aria-label="Свой период" @submit.prevent="apply(close)">
          <Field label="С">
            <TextField
              v-model="fromText"
              :type="inputType"
              size="sm"
              :aria-invalid="invalid"
              @update:model-value="invalid = false"
            />
          </Field>
          <Field label="По">
            <TextField
              v-model="toText"
              :type="inputType"
              size="sm"
              :aria-invalid="invalid"
              @update:model-value="invalid = false"
            />
          </Field>
          <p v-if="invalid" class="admin-range__error" role="alert">Начало должно быть раньше конца.</p>
          <Button type="submit" variant="primary" size="sm">Показать</Button>
        </form>
      </div>
    </template>
  </Popover>
</template>
