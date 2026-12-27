<script setup lang="ts">
// «Как мы считаем»: what is measured, how the forecast is made, what is sent.
import { Button, Dialog } from '@voiceroom/ui-kit/components';
import { Activity, Cpu, ShieldCheck, TrendingDown } from '@lucide/vue';
import { formatNumber, t } from '@/shared/i18n';
import { useRBetaStore } from './r-beta.store';

const store = useRBetaStore();
</script>

<template>
  <Dialog :open="true" :title="t('Как мы считаем')" :outside-close="false" :on-close="store.close">
    <section v-if="store.hardware" class="r-how">
      <span class="r-chip r-chip--small" aria-hidden="true"><Cpu /></span>
      <h3>{{ t('Ваш компьютер') }}</h3>
      <dl class="r-how__hardware">
        <dt>{{ t('Процессор') }}</dt>
        <dd>{{ store.hardware.cpu }}</dd>
        <dt>{{ t('Память') }}</dt>
        <dd>{{ t('{p0} ГБ', { p0: formatNumber(store.hardware.memoryGb) }) }}</dd>
      </dl>
    </section>
    <section class="r-how">
      <span class="r-chip r-chip--small" aria-hidden="true"><Activity /></span>
      <h3>{{ t('Ваши цифры') }}</h3>
      <p>
        {{
          t(
            'Приложение измеряет само себя во время звонков. Нужен хотя бы час голоса, а для показа экрана — 20 минут. Берём не больше 10 последних часов. Показываем медиану: половину времени нагрузка была ниже, половину — выше.'
          )
        }}
      </p>
    </section>
    <section class="r-how">
      <span class="r-chip r-chip--small" aria-hidden="true"><TrendingDown /></span>
      <h3>{{ t('Прогноз') }}</h3>
      <p>
        {{
          t(
            'Тестеры звонили в обоих приложениях. Нагрузку на процессор мы делим на разницу, которая обычно получалась у них. Память берём ту, что была у них в VoiceRoom R. Память везде считаем только собственную, без общей.'
          )
        }}
      </p>
    </section>
    <section class="r-how">
      <span class="r-chip r-chip--small" aria-hidden="true"><ShieldCheck /></span>
      <h3>{{ t('Что уходит на сервер') }}</h3>
      <p>
        {{
          t(
            'Это сравнение ничего не отправляет. Нагрузку во время звонков VoiceRoom передаёт и без него, чтобы разбираться с качеством связи.'
          )
        }}
      </p>
    </section>
    <div class="r-compare__actions">
      <Button size="lg" @click="store.view = 'compare'">{{ t('Вернуться к сравнению') }}</Button>
    </div>
  </Dialog>
</template>
