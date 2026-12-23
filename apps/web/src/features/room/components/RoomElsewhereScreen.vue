<script setup lang="ts">
import { Button } from '@voiceroom/ui-kit/components';
import { t } from '@/shared/i18n';
import { moveCallHere } from '@voiceroom/call/engine/room/room';
import { APP_HOME } from '@/shared/app-home';
import { useCallPageStore } from '@voiceroom/call/engine/core/call-page.store';

const page = useCallPageStore();
</script>

<template>
  <main class="not-found" :hidden="page.screen !== 'elsewhere'" aria-labelledby="elsewhereTitle">
    <div class="not-found__content">
      <h1 id="elsewhereTitle" class="not-found__title">{{ t('Звонок открыт в другом месте') }}</h1>
      <p class="not-found__copy">{{ t('Вы зашли с другой вкладки или устройства, и звонок перешёл туда.') }}</p>
      <div class="not-found__actions">
        <Button variant="primary" @click="moveCallHere">{{ t('Продолжить здесь') }}</Button>
        <Button variant="ghost" :href="APP_HOME">{{ t('На главный экран') }}</Button>
      </div>
    </div>
  </main>
</template>
