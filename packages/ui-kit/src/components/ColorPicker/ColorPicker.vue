<script setup lang="ts">
import { Check } from '@lucide/vue';
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { t } from '../../i18n';
import { FULL_RANGE, fitColor, fromOklch, maxChroma, toOklch } from '../../theme-colors';
import Popover from '../Popover/Popover.vue';
import Slider from '../Slider/Slider.vue';
import TextField from '../TextField/TextField.vue';
import { areaPicture, clamp, colorAt, spotOf, type Spot } from './color-space';
import type { ColorPickerProps, ColorPreset } from './types';

const props = withDefaults(defineProps<ColorPickerProps>(), { range: () => FULL_RANGE, presets: () => [] });
const value = defineModel<string>({ required: true });

const open = ref(false);
const area = useTemplateRef<HTMLElement>('area');

// The position is remembered apart from the colour: grey and white have no hue.
const spot = ref<Spot>(spotOf(value.value, props.range, 0));
let spotColor = value.value;

watch([value, () => props.range], ([hex, range], [, previousRange]) => {
  if (hex === spotColor && range === previousRange) return;
  spotColor = hex;
  spot.value = spotOf(hex, range, spot.value.hue);
});

function emitColor(next: Spot, hex: string): void {
  spot.value = next;
  spotColor = hex;
  value.value = hex;
}

function moveTo(next: Spot): void {
  emitColor(next, colorAt(next, props.range));
}

function take(hex: string): void {
  const fitted = fitColor(hex, props.range);
  emitColor(spotOf(fitted, props.range, spot.value.hue), fitted);
}

const swatches = computed(() =>
  props.presets.map(({ label, value: preset }: ColorPreset) => {
    const color = fitColor(preset, props.range);
    return {
      label,
      color,
      ink: toOklch(color).l > 0.6 ? fromOklch(0.2, 0, 0) : fromOklch(0.96, 0, 0),
      selected: color === value.value.toLowerCase()
    };
  })
);

const hue = computed(() => Math.round(spot.value.hue) % 360);
const picture = computed(() => `url(${areaPicture(hue.value, props.range)})`);
const hueStrip = `linear-gradient(to right, ${Array.from({ length: 25 }, (_, index) => {
  const degrees = index * 15;
  return fromOklch(0.76, Math.min(0.16, maxChroma(0.76, degrees)), degrees);
}).join(', ')})`;

const percent = computed(() => ({
  saturation: Math.round(spot.value.saturation * 100),
  lightness: Math.round(spot.value.lightness * 100)
}));
const areaText = computed(() => t('Насыщенность {saturation} %, светлота {lightness} %', percent.value));

let dragging = false;

function pick(event: PointerEvent): void {
  const box = area.value?.getBoundingClientRect();
  if (!box || box.width <= 0 || box.height <= 0) return;
  moveTo({
    hue: spot.value.hue,
    saturation: clamp((event.clientX - box.left) / box.width, 0, 1),
    lightness: clamp(1 - (event.clientY - box.top) / box.height, 0, 1)
  });
}

function grab(event: PointerEvent): void {
  if (event.button !== 0) return;
  // Keeps the drag from selecting text around the panel.
  event.preventDefault();
  area.value?.focus();
  area.value?.setPointerCapture?.(event.pointerId);
  dragging = true;
  pick(event);
}

function drag(event: PointerEvent): void {
  if (dragging) pick(event);
}

function release(): void {
  dragging = false;
}

function nudge(event: KeyboardEvent): void {
  const step = event.shiftKey ? 0.1 : 0.02;
  const { saturation, lightness } = spot.value;
  const moves: Record<string, Partial<Spot>> = {
    ArrowLeft: { saturation: saturation - step },
    ArrowRight: { saturation: saturation + step },
    ArrowDown: { lightness: lightness - step },
    ArrowUp: { lightness: lightness + step },
    PageDown: { lightness: lightness - 0.1 },
    PageUp: { lightness: lightness + 0.1 },
    Home: { saturation: 0 },
    End: { saturation: 1 }
  };
  const move = moves[event.key];
  if (!move) return;
  event.preventDefault();
  const next = { ...spot.value, ...move };
  moveTo({ ...next, saturation: clamp(next.saturation, 0, 1), lightness: clamp(next.lightness, 0, 1) });
}

// Holds what is being typed; `null` shows the current colour.
const draft = ref<string | null>(null);

function typeHex(text: string): void {
  draft.value = text;
  const digits = /^#?([\da-f]{6})$/i.exec(text.trim())?.[1];
  if (!digits) return;
  take(`#${digits.toLowerCase()}`);
  // A tick later, so the field is repainted even when the fitted colour did not change.
  void nextTick(() => (draft.value = null));
}
</script>

<template>
  <Popover
    :open="open && !disabled"
    role="dialog"
    :aria-label="label"
    root-class="ui-color-picker"
    panel-class="ui-color-picker__panel"
    flip
    @update:open="open = $event"
  >
    <template #trigger="{ open: expanded, toggle, panelId }">
      <button
        type="button"
        class="ui-color-picker__trigger"
        :aria-label="t('{label}: {value}', { label, value })"
        aria-haspopup="dialog"
        :aria-expanded="expanded"
        :aria-controls="panelId"
        :disabled="disabled"
        @click="toggle"
      >
        <span class="ui-color-picker__swatch" :style="{ '--color-picker-color': value }"></span>
      </button>
    </template>
    <template #content>
      <div v-if="swatches.length > 0" class="ui-color-picker__presets">
        <button
          v-for="swatch in swatches"
          :key="swatch.label"
          type="button"
          class="ui-color-picker__preset"
          :aria-label="swatch.label"
          :title="swatch.label"
          :aria-pressed="swatch.selected"
          @click="take(swatch.color)"
        >
          <span
            class="ui-color-picker__preset-swatch"
            :style="{ '--color-picker-color': swatch.color, color: swatch.ink }"
          >
            <Check v-if="swatch.selected" aria-hidden="true" />
          </span>
        </button>
      </div>
      <div
        ref="area"
        class="ui-color-picker__area"
        role="slider"
        tabindex="0"
        :aria-label="t('Насыщенность и светлота')"
        aria-valuemin="0"
        aria-valuemax="100"
        :aria-valuenow="percent.saturation"
        :aria-valuetext="areaText"
        :style="{ backgroundImage: picture }"
        @pointerdown="grab"
        @pointermove="drag"
        @pointerup="release"
        @pointercancel="release"
        @lostpointercapture="release"
        @keydown="nudge"
      >
        <span
          class="ui-color-picker__thumb"
          aria-hidden="true"
          :style="{
            left: `${spot.saturation * 100}%`,
            top: `${(1 - spot.lightness) * 100}%`,
            '--color-picker-color': value
          }"
        ></span>
      </div>
      <Slider
        :model-value="hue"
        :min="0"
        :max="359"
        :show-fill="false"
        :aria-label="t('Оттенок')"
        @value-change="moveTo({ ...spot, hue: $event })"
      >
        <template #background>
          <span class="ui-color-picker__hues" :style="{ backgroundImage: hueStrip }"></span>
        </template>
      </Slider>
      <TextField
        variant="mono"
        :model-value="draft ?? value"
        :aria-label="t('Код цвета')"
        autocomplete="off"
        spellcheck="false"
        @update:model-value="typeHex"
        @blur="draft = null"
      />
    </template>
  </Popover>
</template>
