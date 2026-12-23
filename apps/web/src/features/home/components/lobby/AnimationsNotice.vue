<script setup lang="ts">
import { X } from '@lucide/vue';
import { Button, Card, IconButton } from '@voiceroom/ui-kit/components';
import { useAppearanceStore } from '@/shared/appearance/appearance.store';
import { t } from '@/shared/i18n';

// Tells people that the New Year animations may be why VoiceRoom is slow and turns them off in
// one press. SidebarPromo decides when it shows; the device remembers the answer.
const emit = defineEmits<{ close: [] }>();
const appearance = useAppearanceStore();

function hide(): void {
  appearance.dismissAnimationsNotice();
  emit('close');
}

function turnOff(): void {
  appearance.setDecorAnimations(false);
  hide();
}
</script>

<template>
  <Card as="section" class="sidebar__animations-notice" variant="dashed" :aria-label="t('VoiceRoom тормозит?')">
    <IconButton class="sidebar__support-hide" :label="t('Скрыть')" :size="24" @click="hide">
      <X aria-hidden="true" />
    </IconButton>
    <h3>{{ t('VoiceRoom тормозит?') }}</h3>
    <p>
      {{
        t(
          'Новогодние анимации сильно нагружали процессор. Мы это исправили, но на слабом компьютере их лучше выключить. Вернуть можно в настройках, раздел «Внешний вид».'
        )
      }}
    </p>
    <Button size="sm" @click="turnOff">{{ t('Выключить анимации') }}</Button>
  </Card>
</template>
