<script setup lang="ts">
import { MAX_METRICS_DAYS, type SiteAnalyticsSource } from '@voiceroom/shared/contracts/metrics';
import { fetchAcquisition } from '../../api/metrics.ts';
import { PRODUCT_PRESETS, type TimeRange } from '../../time-range.ts';
import { EmptyState, Panel, Stat, Stats } from '../../ui';
import { useAdminResource } from '../../use-admin-resource.ts';
import { metricsQuery } from '../metric-report.ts';

const props = defineProps<{ range: TimeRange }>();
const { data, busy, failure } = useAdminResource(
  () => fetchAcquisition(metricsQuery(props.range, PRODUCT_PRESETS, Date.now(), MAX_METRICS_DAYS)),
  [() => props.range],
  { failureText: 'Статистика сайта недоступна' }
);
const sourceLabels: Record<SiteAnalyticsSource, string> = {
  direct: 'Прямой переход',
  internal: 'С VoiceRoom',
  search: 'Поиск',
  social: 'Соцсети',
  other: 'Другие сайты'
};
const percent = new Intl.NumberFormat('ru', { style: 'percent', maximumFractionDigits: 1 });
</script>

<template>
  <Panel title="Посещения сайта">
    <p v-if="busy" class="admin-metric-note" aria-busy="true">Загружаем статистику сайта…</p>
    <EmptyState v-else-if="failure || !data?.available" title="Статистика сайта недоступна" compact />
    <template v-else>
      <p class="admin-metric-note">
        {{ data.from > data.trackingSince ? data.from : data.trackingSince }} — {{ data.to }} · МСК
        <template v-if="data.partial"> · Неполные данные (дней со статистикой: {{ data.coveredDays }})</template>
        <template v-if="data.provisional"> · Сегодня предварительно</template>
      </p>
      <Stats label="Посещения">
        <Stat label="Просмотры">{{ data.pageviews }}</Stat>
        <Stat label="Визиты">{{ data.visits }}</Stat>
      </Stats>
      <Stats label="Источники визитов">
        <Stat v-for="{ source, visits } in data.sources" :key="source" :label="sourceLabels[source]">{{ visits }}</Stat>
      </Stats>
      <Stats label="Нажатия на сайте">
        <Stat
          v-for="{ label, click } in [
            { label: 'Скачать', click: data.download },
            { label: 'Открыть в браузере', click: data.openInBrowser }
          ]"
          :key="label"
          :label="label"
          :note="`${click.visits} из ${data.visits} визитов · ${click.rate === null ? '—' : percent.format(click.rate)}`"
          >{{ click.clicks }}</Stat
        >
      </Stats>
    </template>
  </Panel>
</template>
