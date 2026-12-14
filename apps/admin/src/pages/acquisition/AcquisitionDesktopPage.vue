<script setup lang="ts">
import { computed } from 'vue';
import MetricExplorer from '../../charts/MetricExplorer.vue';
import { withUnfinishedDay, type ExplorerMetric } from '../../charts/metric-explorer.ts';
import { formatCount, formatDay, plural } from '../../format.ts';
import { usePeriod, useRefreshStatus } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { BigNumber, EmptyState, PageSection, Stat, Stats } from '../../ui';
import { endsToday } from '../day-series.ts';
import { formatSpan, periodWords } from './acquisition-days.ts';
import { desktopMetrics } from './desktop-metrics.ts';
import { siteSeries } from './site-metrics.ts';
import StepColumns from './StepColumns.vue';
import { REFRESH_MS, useAcquisition, useDesktopAdoption } from './use-acquisition.ts';

const SITE_CLICKS = 'Нажали «Скачать» на сайте';

const range = usePeriod({ section: 'acquisition', presets: PRODUCT_PRESETS });
const { data, failure, busy, loadedAt, reload, before } = useDesktopAdoption(range);
const site = useAcquisition(range);
useRefreshStatus(() => ({
  at: loadedAt.value,
  everyMs: REFRESH_MS,
  busy: busy.value,
  reload: () => {
    reload();
    site.reload();
  }
}));

const lifecycle = computed(() => data.value?.lifecycle ?? null);
const siteReport = computed(() => (site.data.value?.available ? site.data.value : null));

const lifecycleMetrics = computed(() => (lifecycle.value ? desktopMetrics(lifecycle.value, before.value) : null));
const labels = computed(() => {
  const days = lifecycle.value?.days ?? siteReport.value?.days;
  return days?.map((day) => formatDay(day.date)) ?? [];
});
const siteMetric = computed<ExplorerMetric | null>(() => {
  const report = siteReport.value;
  const series = report && siteSeries(report, site.before.value, 'downloadClicks');
  if (!series || series.current.length !== labels.value.length) return null;
  return {
    id: 'site-downloads',
    label: SITE_CLICKS,
    ...series,
    mode: 'sum',
    format: formatCount,
    what: 'Нажатия кнопки скачивания на странице загрузки сайта: это не загрузка установщика и не первый запуск.'
  };
});
const lastDay = computed(() => (lifecycle.value?.days ?? siteReport.value?.days)?.at(-1)?.date);
const metrics = computed(() =>
  withUnfinishedDay(
    [...(lifecycleMetrics.value ?? []), ...(siteMetric.value ? [siteMetric.value] : [])],
    endsToday(lastDay.value)
  )
);
const words = computed(() => periodWords(labels.value.length));

/** What the explorer has no series for, kept as plain figures. */
const figures = computed(() => {
  const own = lifecycle.value;
  return [
    ...(own && !own.days
      ? [
          { label: 'Первые запуски', value: formatCount(own.firstLaunches) },
          { label: 'Запуски', value: formatCount(own.launches) },
          { label: 'Обновления', value: formatCount(own.versionUpdates) }
        ]
      : []),
    ...(siteMetric.value
      ? []
      : [{ label: SITE_CLICKS, value: data.value?.siteDownloadClicks?.toString() ?? 'Нет данных' }])
  ];
});

const steps = computed(() => {
  const own = lifecycle.value;
  return own
    ? [
        { label: 'Установили', count: own.matureInstallations },
        { label: 'Вошли в аккаунт', count: own.activatedWithin30Days },
        { label: 'Пользовались', count: own.usedWithin30Days }
      ]
    : [];
});

const release = computed(() => data.value?.assetDownloads ?? null);
const note = computed(() => {
  const own = lifecycle.value;
  if (!own) return '';
  return [
    `Запуски и обновления сообщает само приложение. Учёт идёт с ${formatSpan(own.trackingSince, own.trackingSince)}.`,
    own.partial ? 'Данные неполные.' : '',
    own.provisional ? 'Для части периода 30 дней ещё не прошли.' : '',
    own.lateRecords ? `Запоздавших событий: ${formatCount(own.lateRecords)}.` : ''
  ]
    .filter(Boolean)
    .join(' ');
});
</script>

<template>
  <Notice v-if="failure && !data" :failure="failure" @retry="reload" />
  <p v-else-if="!data" aria-busy="true" class="admin-metric-note">Загружаем статистику Desktop…</p>
  <template v-else>
    <MetricExplorer
      v-if="metrics.length"
      label="Показатели Desktop"
      :metrics="metrics"
      :labels="labels"
      :period="words.period"
      :legend="words.legend"
    />
    <PageSection v-if="figures.length" title="За период" :note="formatSpan(data.from, data.to)">
      <Stats label="Показатели за период">
        <Stat v-for="figure in figures" :key="figure.label" :label="figure.label">{{ figure.value }}</Stat>
      </Stats>
    </PageSection>
    <EmptyState
      v-if="!lifecycle"
      compact
      title="Приложение ещё не прислало данных за этот период"
      text="Запуски приходят от версий Desktop, в которых включена анонимная статистика."
    />

    <div class="admin-acq-grid admin-acq-grid--desktop">
      <PageSection v-if="lifecycle" title="Первые 30 дней после установки">
        <StepColumns label="Первые 30 дней после установки" :steps="steps" />
        <p class="admin-metric-note">
          Только установки, у которых 30 дней уже прошли. Доли считаются от первого шага и независимы друг от друга, это
          не воронка.
        </p>
      </PageSection>
      <PageSection title="Последний релиз">
        <template v-if="release">
          <BigNumber :value="release.version" />
          <p class="admin-acq-release">
            {{ formatCount(release.count) }} {{ plural(release.count, ['скачивание', 'скачивания', 'скачиваний']) }}
          </p>
        </template>
        <p v-else class="admin-metric-note">Нет данных</p>
        <p class="admin-metric-note">Счётчик GitHub. Выбранный период на него не влияет.</p>
      </PageSection>
    </div>
    <p v-if="note" class="admin-metric-note">{{ note }}</p>
  </template>
</template>
