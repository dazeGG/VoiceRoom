<script setup lang="ts">
import { Heart, Lock } from '@lucide/vue';
import { onBeforeUnmount, ref } from 'vue';
import { isHatId, type HatId } from '@voiceroom/shared/contracts/hats';

import Avatar from '../Avatar/Avatar.vue';
import IconButton from '../IconButton/IconButton.vue';
import Progress from '../Progress/Progress.vue';
import RadioGroup from '../RadioGroup/RadioGroup.vue';
import RadioGroupItem from '../RadioGroup/RadioGroupItem.vue';
import type { HatPickerOption, HatPickerProps } from './types';

const props = withDefaults(defineProps<HatPickerProps>(), { colorKey: '', src: null, disabled: false, compact: false });

// How long the chosen card's hat plays its put-on before the card settles back.
const PUT_ON_MS = 1300;

// The chosen card: a hat id, or `none` when no hat is worn.
const model = defineModel<string>({ default: 'none' });
// The hat marked with the heart.
const heart = defineModel<HatId | null>('heart', { default: null });

// The card just chosen drops its hat once.
const droppingValue = ref<string | null>(null);
let droppingTimer: ReturnType<typeof setTimeout> | undefined;

function choose(next: string | null): void {
  if (next === null || next === model.value) return;
  model.value = next;
  if (props.compact) return;
  droppingValue.value = next;
  clearTimeout(droppingTimer);
  droppingTimer = setTimeout(() => (droppingValue.value = null), PUT_ON_MS);
}

onBeforeUnmount(() => clearTimeout(droppingTimer));

function motionOf(option: HatPickerOption): 'still' | 'putOn' | 'loop' {
  if (props.compact) return 'still';
  if (droppingValue.value === option.value) return 'putOn';
  return option.loops && !option.locked ? 'loop' : 'still';
}

function hatOf(option: HatPickerOption): HatId | null {
  return isHatId(option.value) ? option.value : null;
}

function toggleHeart(option: HatPickerOption): void {
  const hat = hatOf(option);
  if (hat) heart.value = heart.value === hat ? null : hat;
}
</script>

<template>
  <RadioGroup
    :model-value="model"
    variant="tile"
    :class="['ui-hat-picker', { 'ui-hat-picker--compact': compact }]"
    :disabled="disabled"
    @update:model-value="choose"
  >
    <template #item>
      <div v-for="option in options" :key="option.value" class="ui-hat-choice">
        <RadioGroupItem
          :option="{ value: option.value, label: option.label, description: option.hint, disabled: option.locked }"
          variant="tile"
          class="ui-hat-choice__radio"
        >
          <span class="ui-hat-choice__preview" :class="{ 'ui-hat-choice__preview--locked': option.locked }">
            <Avatar
              :name="name"
              :color-key="colorKey"
              :src="src"
              :size="compact ? 32 : 44"
              :hat="hatOf(option)"
              :hat-motion="motionOf(option)"
            />
          </span>
          <span v-if="!compact" class="ui-hat-choice__label">
            <Lock v-if="option.locked" class="ui-hat-choice__lock" aria-hidden="true" />{{ option.label }}
          </span>
          <span v-if="option.hint && !compact" class="ui-hat-choice__hint">{{ option.hint }}</span>
          <Progress
            v-if="!compact && option.locked && option.progress != null"
            class="ui-hat-choice__progress"
            :label="option.hint ?? option.label"
            hide-label
            hide-percent
            :value="option.progress"
          />
        </RadioGroupItem>
        <IconButton
          v-if="!compact && hatOf(option) && !option.locked"
          class="ui-hat-choice__heart"
          :label="heartLabel ?? ''"
          :size="24"
          :tooltip="false"
          :disabled="disabled"
          :aria-pressed="heart === option.value"
          @click="toggleHeart(option)"
        >
          <Heart aria-hidden="true" />
        </IconButton>
      </div>
    </template>
  </RadioGroup>
</template>
