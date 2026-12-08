<script setup lang="ts">
import { MAX_METRICS_DAYS } from '@voiceroom/shared/contracts/metrics';
import { fetchDesktopAdoption } from '../../api/metrics.ts';
import { PRODUCT_PRESETS, type TimeRange } from '../../time-range.ts';
import { EmptyState, Panel, Stat, Stats } from '../../ui';
import { useAdminResource } from '../../use-admin-resource.ts';
import { metricsQuery } from '../metric-report.ts';

const props = defineProps<{ range: TimeRange }>();
const { data, busy, failure } = useAdminResource(
  () => fetchDesktopAdoption(metricsQuery(props.range, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS)),
  [() => props.range],
  { failureText: 'Статистика Desktop недоступна' }
);
</script>

<template>
  <Panel title="Desktop">
    <p v-if="busy" class="admin-metric-note" aria-busy="true">Загружаем статистику Desktop…</p>
    <EmptyState v-else-if="failure || !data" title="Статистика Desktop недоступна" compact />
    <template v-else>
      <p class="admin-metric-note">{{ data.from }} — {{ data.to }} · МСК</p>
      <Stats label="Скачивания и запуски Desktop">
        <Stat label="Нажатия «Скачать» на сайте">{{ data.siteDownloadClicks ?? 'Нет данных' }}</Stat>
        <Stat
          label="Скачивания файлов релиза"
          :note="data.assetDownloads ? `Версия ${data.assetDownloads.version} · за всё время` : undefined"
          >{{ data.assetDownloads?.count ?? 'Нет данных' }}</Stat
        >
        <Stat label="Наблюдаемые первые запуски">{{ data.lifecycle?.firstLaunches ?? 'Нет данных' }}</Stat>
        <Stat label="Запуски основного процесса">{{ data.lifecycle?.launches ?? 'Нет данных' }}</Stat>
        <Stat label="Подтверждённые обновления">{{ data.lifecycle?.versionUpdates ?? 'Нет данных' }}</Stat>
      </Stats>
      <template v-if="data.lifecycle">
        <p class="admin-metric-note">
          Данные о запусках, обновлениях и использовании сообщает приложение Desktop. Учёт запусков с
          {{ data.lifecycle.trackingSince }}.
          <template v-if="data.lifecycle.partial"> Данные неполные.</template>
          <template v-if="data.lifecycle.lateRecords"> Запоздавших событий: {{ data.lifecycle.lateRecords }}.</template>
        </p>
        <Stats label="Первые 30 дней использования Desktop">
          <Stat label="Установки с полными 30 днями наблюдения">{{ data.lifecycle.matureInstallations }}</Stat>
          <Stat label="Первый вход за 30 дней">{{ data.lifecycle.activatedWithin30Days }}</Stat>
          <Stat label="Использование за 30 дней">{{ data.lifecycle.usedWithin30Days }}</Stat>
        </Stats>
        <p v-if="data.lifecycle.provisional" class="admin-metric-note">Для части периода 30 дней ещё не прошли.</p>
      </template>
      <EmptyState v-else title="Данные об использовании Desktop за этот период недоступны" compact />
    </template>
  </Panel>
</template>
