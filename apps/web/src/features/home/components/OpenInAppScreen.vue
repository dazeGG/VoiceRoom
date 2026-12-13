<script setup lang="ts">
import { t } from '@/shared/i18n';
import { onMounted, ref } from 'vue';
import { createDesktopDownload } from '@/platform/desktop-download';
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import { Download, ExternalLink, Globe } from '@lucide/vue';

const emit = defineEmits<{ retry: []; continue: []; dismiss: [] }>();

let startDownload: (() => Promise<void>) | null = null;
const downloading = ref(false);

onMounted(() => {
  startDownload = createDesktopDownload();
});

async function download(): Promise<void> {
  if (downloading.value || !startDownload) return;
  downloading.value = true;
  try {
    await startDownload();
  } finally {
    downloading.value = false;
  }
}
</script>

<template>
  <Dialog layer="raised" open :title="t('Открываем в приложении')" :on-close="() => emit('dismiss')">
    <p class="open-in-app__text">
      {{
        t('Если VoiceRoom установлен, комната откроется в нём. Разрешите браузеру открыть приложение, если он спросит.')
      }}
    </p>
    <p class="open-in-app__text">
      {{ t('Приложения ещё нет? Скачайте его: в нём оверлей поверх игр, горячие клавиши и Push-to-talk.') }}
    </p>
    <template #footer>
      <div class="open-in-app__actions">
        <div class="open-in-app__choices">
          <Button variant="outline" fill wrap @click="emit('retry')">
            <template #icon><ExternalLink aria-hidden="true" /></template>
            {{ t('Открыть снова') }}
          </Button>
          <Button variant="ghost" fill wrap @click="emit('continue')">
            <template #icon><Globe aria-hidden="true" /></template>
            {{ t('Продолжить в браузере') }}
          </Button>
        </div>
        <Button variant="primary" fill wrap :busy="downloading" @click="download">
          <template #icon><Download aria-hidden="true" /></template>
          {{ t('Скачать приложение') }}
        </Button>
      </div>
    </template>
  </Dialog>
</template>
