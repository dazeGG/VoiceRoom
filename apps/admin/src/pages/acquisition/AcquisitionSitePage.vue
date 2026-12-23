<script setup lang="ts">
import { computed } from 'vue';
import type { SiteAnalyticsSource } from '@voiceroom/shared/contracts/metrics';
import MetricExplorer from '../../charts/MetricExplorer.vue';
import { withUnfinishedDay } from '../../charts/metric-explorer.ts';
import { formatCount, formatDay, plural } from '../../format.ts';
import { useRefreshStatus, usePeriod } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { FactList, FactRow, PageSection, RankList, Stat, Stats, type RankItem } from '../../ui';
import { endsToday } from '../day-series.ts';
import { formatSpan, periodWords } from './acquisition-days.ts';
import SiteOff from './SiteOff.vue';
import SiteWeeks from './SiteWeeks.vue';
import {
  clickShare,
  siteMetrics,
  SITE_CREATE_ROOM,
  SITE_DOWNLOAD,
  SITE_OPEN_BROWSER,
  type SiteReport
} from './site-metrics.ts';
import { REFRESH_MS, useAcquisition } from './use-acquisition.ts';

const SOURCE_LABELS: Record<SiteAnalyticsSource, string> = {
  direct: 'Прямой переход',
  internal: 'С VoiceRoom',
  search: 'Поиск',
  social: 'Соцсети',
  other: 'Другие сайты'
};

const range = usePeriod({ section: 'acquisition', presets: PRODUCT_PRESETS });
const { data, failure, busy, loadedAt, reload, before } = useAcquisition(range);
useRefreshStatus(() => ({ at: loadedAt.value, everyMs: REFRESH_MS, busy: busy.value, reload }));

const report = computed<SiteReport | null>(() => (data.value?.available ? data.value : null));
const metrics = computed(() => {
  const own = report.value && siteMetrics(report.value, before.value);
  return own ? withUnfinishedDay(own, endsToday(report.value?.days?.at(-1)?.date)) : null;
});
const labels = computed(() => report.value?.days?.map((day) => formatDay(day.date)) ?? []);
const words = computed(() => periodWords(report.value?.days?.length ?? 0));
const sources = computed<RankItem[]>(() =>
  [...(report.value?.sources ?? [])]
    .sort((left, right) => right.visits - left.visits)
    .map(({ source, visits }) => ({ label: SOURCE_LABELS[source], count: visits }))
);
const note = computed(() => {
  const current = report.value;
  if (!current) return '';
  const observed = current.coveredDays ?? current.days?.filter((day) => day.visits !== null).length;
  return [
    current.partial
      ? `Неполный учёт: сбор идёт с ${formatSpan(current.trackingSince, current.trackingSince)}${
          observed === undefined
            ? ''
            : `, данные есть за ${formatCount(observed)} ${plural(observed, ['день', 'дня', 'дней'])}`
        }. Показаны только наблюдаемые дни, остальные не равны нулю.`
      : '',
    current.provisional ? 'Сегодня предварительно.' : ''
  ]
    .filter(Boolean)
    .join(' ');
});
</script>

<template>
  <Notice v-if="failure && !data" :failure="failure" @retry="reload" />
  <p v-else-if="!data" aria-busy="true" class="admin-metric-note">Загружаем статистику сайта…</p>
  <SiteOff v-else-if="!report" />
  <template v-else>
    <MetricExplorer
      v-if="metrics"
      label="Показатели сайта"
      :metrics="metrics"
      :labels="labels"
      :period="words.period"
      :legend="words.legend"
    />
    <PageSection v-else title="За период" :note="`${report.from} — ${report.to} · МСК`">
      <Stats label="Показатели сайта">
        <Stat label="Визиты">{{ formatCount(report.visits) }}</Stat>
        <Stat label="Просмотры страниц">{{ formatCount(report.pageviews) }}</Stat>
        <Stat v-if="report.createRoom" :label="SITE_CREATE_ROOM">{{ formatCount(report.createRoom.clicks) }}</Stat>
        <Stat :label="SITE_OPEN_BROWSER">{{ formatCount(report.openInBrowser.clicks) }}</Stat>
        <Stat :label="SITE_DOWNLOAD">{{ formatCount(report.download.clicks) }}</Stat>
      </Stats>
    </PageSection>

    <div class="admin-acq-grid">
      <div class="admin-acq-column">
        <PageSection title="Откуда приходят">
          <RankList v-if="sources.length" label="Источники визитов" heading="Визиты" :items="sources" />
          <p v-else class="admin-metric-note">Нет данных</p>
        </PageSection>
        <PageSection title="Доля визитов с нажатием">
          <FactList label="Доля визитов с нажатием">
            <FactRow
              v-if="report.createRoom"
              :label="SITE_CREATE_ROOM"
              :value="clickShare(report.createRoom, report.visits)"
            />
            <FactRow :label="SITE_OPEN_BROWSER" :value="clickShare(report.openInBrowser, report.visits)" />
            <FactRow :label="SITE_DOWNLOAD" :value="clickShare(report.download, report.visits)" />
          </FactList>
        </PageSection>
      </div>
      <PageSection v-if="report.days" title="По неделям">
        <SiteWeeks :days="report.days" :show-create-room="Boolean(report.createRoom)" />
      </PageSection>
    </div>
    <p v-if="note" class="admin-metric-note">{{ note }}</p>
  </template>
</template>
