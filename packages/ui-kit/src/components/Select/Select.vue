<script setup lang="ts">
import OverlayExitContent from '../OverlayExitContent';
import { finishPresenceLeave } from '../overlay-motion';
import { Check, ChevronDown } from '@lucide/vue';
import {
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectViewport
} from 'reka-ui';
import { computed, useId, useTemplateRef } from 'vue';
import { useFieldControl } from '../Field/context';
import { parsePlacement } from '../Popover/popover-placement';
import { overlayPortalTarget } from '../overlay-portal-target';
import type { SelectOption, SelectProps } from './types';

defineOptions({ inheritAttrs: false });

const props = withDefaults(defineProps<SelectProps>(), {
  options: () => [],
  label: '',
  disabled: false,
  placement: 'bottom-start',
  flip: false,
  size: 'md',
  variant: 'default'
});

// Reka's SelectItem throws on an empty value, but a device list starts with one
// (the system default), so '' travels through Reka as this stand-in.
const EMPTY_VALUE = '__select-empty__';
const toItem = (value: string): string => (value === '' ? EMPTY_VALUE : value);
const fromItem = (value: string): string => (value === EMPTY_VALUE ? '' : value);

const emit = defineEmits<{ valueChange: [value: string] }>();
defineSlots<{
  'option-label'?(props: { text: string }): unknown;
  'trigger-icon'?(): unknown;
  'trigger-label'?(props: { text: string }): unknown;
  'option-trailing'?(props: { option: SelectOption }): unknown;
  footer?(): unknown;
}>();

const value = defineModel<string>({ default: '' });
const open = defineModel<boolean>('open', { default: false });
const controlAttrs = useFieldControl();
const panelLabelId = useId();
const footerId = useId();

const selectedLabel = computed(
  () => props.options.find((option) => option.value === value.value)?.label ?? props.options[0]?.label ?? '—'
);
const axis = computed(() => parsePlacement(props.placement));
const trigger = useTemplateRef<InstanceType<typeof SelectTrigger>>('trigger');
const target = computed(() => props.portalTarget ?? overlayPortalTarget(trigger.value?.$el));

function choose(next: string | undefined): void {
  if (props.disabled || next === undefined) return;
  const changed = next !== value.value;
  value.value = next;
  if (changed) emit('valueChange', next);
}

function onNativeChange(event: Event): void {
  if (event.currentTarget instanceof HTMLSelectElement) choose(event.currentTarget.value);
}
</script>

<template>
  <select
    v-if="native"
    v-bind="controlAttrs({ ...$attrs, 'aria-label': label || $attrs['aria-label'] })"
    class="ui-select"
    :class="[`ui-select--${size}`, { 'ui-select--ghost': variant === 'ghost', 'ui-select--icon-only': iconOnly }]"
    :value="value"
    :name="name"
    :disabled="disabled || options.length === 0"
    @change="onNativeChange"
  >
    <option
      v-for="option in options"
      :key="option.value"
      :value="option.value"
      :lang="option.lang"
      :disabled="option.disabled"
    >
      {{ option.label }}
    </option>
  </select>
  <SelectRoot
    v-else
    v-model:open="open"
    v-bind="name ? { name } : {}"
    :model-value="toItem(value)"
    :disabled="disabled || options.length === 0"
    @update:model-value="(next) => choose(typeof next === 'string' ? fromItem(next) : undefined)"
  >
    <SelectTrigger
      ref="trigger"
      v-bind="controlAttrs({ ...$attrs, 'aria-label': label || $attrs['aria-label'] })"
      class="ui-select"
      :class="[`ui-select--${size}`, { 'ui-select--ghost': variant === 'ghost' }]"
    >
      <span v-if="$slots['trigger-icon']" class="ui-select__icon" aria-hidden="true">
        <slot name="trigger-icon" />
      </span>
      <span class="ui-select__value" :title="$slots['trigger-label'] ? undefined : selectedLabel || undefined">
        <slot name="trigger-label" :text="selectedLabel">
          <slot name="option-label" :text="selectedLabel">{{ selectedLabel }}</slot>
        </slot>
      </span>
      <span class="ui-select__chevron" aria-hidden="true">
        <ChevronDown />
      </span>
    </SelectTrigger>

    <SelectPortal :to="target">
      <SelectContent
        :inert="!open"
        class="ui-menu ui-select__panel"
        data-vr-part="menu"
        :class="{ 'ui-select__panel--with-footer': $slots.footer, 'ui-select__panel--leaving': !open }"
        position="popper"
        loop
        :side="axis.vertical"
        :align="axis.horizontal"
        :side-offset="4"
        :avoid-collisions="flip"
        :collision-padding="8"
        :aria-label="panelLabel ? undefined : label || undefined"
        :aria-labelledby="panelLabel ? panelLabelId : undefined"
        :aria-describedby="$slots.footer ? footerId : undefined"
        @leave="finishPresenceLeave"
      >
        <OverlayExitContent :open="open">
          <div v-if="panelLabel" :id="panelLabelId" class="ui-menu__label" aria-hidden="true">{{ panelLabel }}</div>
          <SelectViewport class="ui-select__viewport">
            <SelectItem
              v-for="(option, index) in options"
              :key="option.value"
              class="ui-menu__item"
              data-vr-part="menu-item"
              :class="{ 'ui-select__item--rich': $slots['option-trailing'] }"
              :lang="option.lang"
              :value="toItem(option.value)"
              :disabled="Boolean(option.disabled)"
              :aria-describedby="option.description ? `${panelLabelId}-option-${index}` : undefined"
            >
              <span v-if="$slots['option-trailing']" class="ui-menu__indicator" aria-hidden="true">
                <SelectItemIndicator as-child><Check /></SelectItemIndicator>
              </span>
              <SelectItemText class="ui-menu__text">
                <span class="ellipsis" :title="option.label || undefined"
                  ><slot name="option-label" :text="option.label">{{ option.label }}</slot></span
                >
              </SelectItemText>
              <span v-if="option.description" :id="`${panelLabelId}-option-${index}`" hidden>
                {{ option.description }}
              </span>
              <span
                v-if="$slots['option-trailing']"
                class="ui-select__trailing"
                :aria-hidden="option.description ? true : undefined"
              >
                <slot name="option-trailing" :option="option" />
              </span>
              <SelectItemIndicator v-else class="ui-menu__indicator" aria-hidden="true"><Check /></SelectItemIndicator>
            </SelectItem>
          </SelectViewport>
          <div v-if="$slots.footer" :id="footerId" class="ui-select__footer" aria-hidden="true">
            <slot name="footer" />
          </div>
        </OverlayExitContent>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
