<script setup lang="ts">
// A theme code from a chat message as a card: a picture of a room in those
// colours, the code, and the way to the compare dialog. Only that dialog applies.
import { Check, Copy } from '@lucide/vue';
import { Button, Card, IconButton, OverlayPresence } from '@voiceroom/ui-kit/components';
import { computed, inject, nextTick, ref, useId, useTemplateRef } from 'vue';
import { t } from '@/shared/i18n';
import { copyText } from '@/shared/utils/clipboard';
import { encodeTheme, type ThemeCodeMatch } from './theme-code';
import { hasCode, standardClass } from './theme-match';
import { THEME_UPDATE_KEY } from './theme-update';
import { useThemeStore } from './theme.store';
import ThemeCompareDialog from './ThemeCompareDialog.vue';
import ThemePreview from './ThemePreview.vue';

const props = defineProps<{
  match: ThemeCodeMatch;
  /** Who wrote the message. */
  authorName: string;
  own?: boolean;
}>();

const store = useThemeStore();
const update = inject(THEME_UPDATE_KEY, null);
const titleId = useId();

const seed = computed(() => (props.match.result.ok ? props.match.result.seed : null));
// The canonical form of a readable code; a newer one stays as written.
const code = computed(() => (seed.value ? encodeTheme(seed.value) : props.match.code));
const title = computed(() => (props.own ? t('Ваша тема') : t('Тема: {name}', { name: props.authorName })));
const ownColors = computed(() => Object.keys(seed.value?.overrides ?? {}).length);
// In safe mode the selected theme is not the one on screen, so it can be asked for again.
const active = computed(() => !store.safeMode && seed.value !== null && hasCode(store.active, seed.value));

const copyState = ref<'idle' | 'copied' | 'manual'>('idle');
const codeElement = useTemplateRef<HTMLElement>('codeElement');

async function copy(): Promise<void> {
  try {
    await copyText(code.value);
    copyState.value = 'copied';
  } catch {
    copyState.value = 'manual';
    // Leave the code selected, ready for the keys.
    if (codeElement.value) window.getSelection()?.selectAllChildren(codeElement.value);
  }
}

const comparing = ref(false);
const actions = useTemplateRef<HTMLElement>('actions');

async function applied(): Promise<void> {
  comparing.value = false;
  // «Примерить» is gone now: keep the keyboard on the card.
  await nextTick();
  actions.value?.focus({ preventScroll: true });
}
</script>

<template>
  <Card
    as="article"
    variant="raised"
    flush
    class="theme-card"
    data-vr-part="theme-card"
    :aria-labelledby="titleId"
    @contextmenu.stop
  >
    <ThemePreview v-if="seed" :seed="seed" size="card" :theme-class="standardClass(seed)" />
    <div class="theme-card__body">
      <div>
        <div :id="titleId" class="theme-card__title">{{ title }}</div>
        <div v-if="!seed" class="theme-card__note">{{ t('Создана в более новой версии') }}</div>
        <div v-else-if="ownColors" class="theme-card__note">{{ t('Своих цветов: {count}', { count: ownColors }) }}</div>
      </div>
      <div class="theme-card__code-row">
        <code ref="codeElement" class="theme-card__code">{{ code }}</code>
        <span v-if="copyState === 'manual'" class="theme-card__note" role="status">{{ t('Нажмите Ctrl+C') }}</span>
        <IconButton
          :label="copyState === 'copied' ? t('Код скопирован') : t('Скопировать код')"
          :size="44"
          @click="copy"
        >
          <Check v-if="copyState === 'copied'" aria-hidden="true" />
          <Copy v-else aria-hidden="true" />
        </IconButton>
      </div>
      <div ref="actions" class="theme-card__actions" tabindex="-1">
        <span v-if="active" class="theme-card__active" role="status">
          <Check aria-hidden="true" />{{ t('Включена') }}
        </span>
        <Button v-else-if="seed" variant="primary" size="lg" fill @click="comparing = true">{{
          t('Примерить')
        }}</Button>
        <Button v-else-if="update?.available()" variant="primary" size="lg" fill @click="update.apply()">
          {{ t('Обновить VoiceRoom') }}
        </Button>
      </div>
    </div>
    <OverlayPresence :show="Boolean(comparing && seed)">
      <ThemeCompareDialog
        v-if="comparing && seed"
        :seed="seed"
        :name="title"
        @close="comparing = false"
        @applied="applied"
      />
    </OverlayPresence>
  </Card>
</template>
