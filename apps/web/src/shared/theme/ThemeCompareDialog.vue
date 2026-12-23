<script setup lang="ts">
// The current theme and a theme from a chat, side by side, before anything changes.
import { Button, CompareSlider, Dialog } from '@voiceroom/ui-kit/components';
import type { ThemeSeed } from '@voiceroom/ui-kit/theme-colors';
import { computed } from 'vue';
import { t } from '@/shared/i18n';
import { applySharedTheme } from './apply-shared-theme';
import { colorChanges } from './theme-changes';
import { isChangedStandard } from './theme-data';
import { standardClass } from './theme-match';
import { useThemeStore } from './theme.store';
import ThemePreview from './ThemePreview.vue';

const props = defineProps<{ seed: ThemeSeed; name: string }>();
const emit = defineEmits<{ close: []; applied: [] }>();

const store = useThemeStore();
// Frozen on opening: applying must not redraw the «before» side while the dialog closes.
const before = store.active;
const beforeClass = before.standard && !isChangedStandard(before) ? `theme--${before.id}` : undefined;
const changes = computed(() => colorChanges(before.seed, props.seed));

function apply(): void {
  applySharedTheme(props.seed, props.name);
  emit('applied');
}
</script>

<template>
  <Dialog open :title="t('Применить тему?')" size="lg" @close="emit('close')">
    <div class="theme-compare">
      <div>
        <div class="theme-compare__names">
          <span
            ><span class="theme-compare__muted">{{ t('Было:') }}</span> {{ before.name }}</span
          >
          <span class="theme-compare__will"
            ><span class="theme-compare__muted">{{ t('Станет:') }}</span> {{ name }}</span
          >
        </div>
        <CompareSlider :label="t('Граница между старой и новой темой')">
          <template #before>
            <ThemePreview :seed="before.seed" size="large" :theme-class="beforeClass" />
          </template>
          <template #after>
            <ThemePreview :seed="seed" size="large" :theme-class="standardClass(seed)" />
          </template>
        </CompareSlider>
      </div>
      <section>
        <div class="theme-compare__head">
          <h3 class="theme-compare__heading">{{ t('Что изменится') }}</h3>
          <span class="theme-compare__muted">{{ t('Слева было, справа станет') }}</span>
        </div>
        <ul class="theme-compare__changes">
          <li v-for="change in changes" :key="change.key" class="theme-compare__change">
            <span>{{ change.label }}</span>
            <span
              class="theme-compare__swatch"
              role="img"
              :aria-label="t('Было {before}, станет {after}', { before: change.before, after: change.after })"
            >
              <span :style="{ '--theme-compare-color': change.before }"></span>
              <span :style="{ '--theme-compare-color': change.after }"></span>
            </span>
          </li>
          <li v-if="before.seed.radius !== seed.radius" class="theme-compare__change">
            <span>{{ t('Скругление') }}</span>
            <span class="theme-compare__radius">{{ before.seed.radius }} → {{ seed.radius }} px</span>
          </li>
        </ul>
        <p v-if="before.css.trim()" class="theme-compare__muted theme-compare__css">
          {{ t('Ваш CSS останется в теме «{name}». К новой он не применится.', { name: before.name }) }}
        </p>
      </section>
    </div>
    <template #footer>
      <Button variant="plain" size="lg" @click="emit('close')">{{ t('Отмена') }}</Button>
      <Button variant="primary" size="lg" @click="apply">{{ t('Применить') }}</Button>
    </template>
  </Dialog>
</template>
