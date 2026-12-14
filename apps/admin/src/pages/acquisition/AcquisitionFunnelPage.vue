<script setup lang="ts">
import { computed, ref } from 'vue';
import { ENTRY_SOURCES } from '@voiceroom/shared/contracts/metrics';
import { formatCount } from '../../format.ts';
import { usePeriod } from '../../frame.ts';
import Notice from '../../Notice.vue';
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { EmptyState, FactList, FactRow, PageSection, RankList, Select, TableScroll, type RankItem } from '../../ui';
import { coverageText, hasCoverage, moscowMoment, SOURCE_LABELS } from '../metric-report.ts';
import { useMetricsReport } from '../use-metrics-report.ts';
import { formatSpan } from './acquisition-days.ts';
import StepColumns from './StepColumns.vue';

const CREATOR_COLUMNS = [
  ['roomsCreated', 'Комнаты'],
  ['guestArrivals', 'Гости'],
  ['guestJoins', 'В войсе'],
  ['linkedRegistrations', 'Регистрации']
] as const;

const range = usePeriod({ section: 'acquisition', presets: PRODUCT_PRESETS });
const { data: report, failure, reload } = useMetricsReport(range);

const selected = ref('');
const weeks = computed(() => report.value?.conversion ?? []);
const week = computed(() => weeks.value.find(({ date }) => date === selected.value) ?? weeks.value.at(-1));
const options = computed(() =>
  weeks.value.map(({ date }) => ({ value: date, label: `Неделя с ${formatSpan(date, date)}` })).reverse()
);
const observed = computed(() => {
  const current = week.value;
  return current && hasCoverage(current.coverage) ? current : null;
});

const steps = computed(() => {
  const funnel = observed.value?.funnel;
  return funnel
    ? [
        { label: 'Открыли ссылку', count: funnel.entries },
        { label: 'Попытались войти', count: funnel.attempts },
        { label: 'Подключились', count: funnel.admissions },
        { label: 'Провели 5 минут вместе', count: funnel.activations }
      ]
    : [];
});
const sources = computed<RankItem[]>(() => {
  const counts = observed.value?.sources;
  return counts
    ? ENTRY_SOURCES.map((source) => ({ label: SOURCE_LABELS[source], count: counts[source] }))
        .filter((item) => item.count > 0)
        .sort((left, right) => right.count - left.count)
    : [];
});
const registrations = computed(() =>
  ENTRY_SOURCES.reduce((total, source) => total + (observed.value?.sources[source] ?? 0), 0)
);
const creators = computed(() => {
  const virality = observed.value?.virality;
  return virality
    ? [
        { title: 'Известные создатели', totals: virality.knownCreators },
        { title: 'Неизвестные создатели', totals: virality.unknownCreators },
        ...(virality.creators?.map((totals, index) => ({ title: `Создатель ${String(index + 1)}`, totals })) ?? [])
      ]
    : [];
});
const note = computed(() => {
  const current = observed.value;
  if (!current) return '';
  const { coverage } = current;
  return [
    coverageText(coverage) ? `${coverageText(coverage)}.` : '',
    coverage.provisional ? `Последнее окно закроется ${moscowMoment(current.matureAt)} МСК.` : '',
    `Опознаны ${formatCount(coverage.identifiedLinkOpens)} из ${formatCount(coverage.linkOpens)} открытий и ${formatCount(coverage.identifiedAttempts)} из ${formatCount(coverage.attempts)} попыток. Старые версии приложения могут не передавать события.`
  ]
    .filter(Boolean)
    .join(' ');
});
</script>

<template>
  <Notice v-if="failure && !report" :failure="failure" @retry="reload" />
  <p v-else-if="!report" aria-busy="true" class="admin-metric-note">Загружаем метрики…</p>
  <EmptyState v-else-if="!weeks.length" compact title="Нет данных о входах за выбранный период" />
  <template v-else>
    <PageSection title="От ссылки до разговора">
      <template #note>
        <Select
          :model-value="week?.date ?? ''"
          :options="options"
          label="Неделя входа"
          size="sm"
          @update:model-value="selected = $event ?? ''"
        />
      </template>
      <EmptyState v-if="!observed" compact title="Нет данных о входах за эту неделю" />
      <template v-else>
        <StepColumns label="От ссылки до разговора" :steps="steps" />
        <p class="admin-metric-note">Доля считается от открывших ссылку.</p>
        <FactList label="Регистрация">
          <FactRow
            label="Зарегистрировались после совместного войса"
            :value="`${formatCount(observed.registration.afterActivation)} из ${formatCount(observed.funnel.activations)}`"
            note="По неделе входа"
          />
          <FactRow
            label="Зарегистрировались без совместного войса"
            :value="formatCount(observed.registration.withoutActivation)"
            note="По неделе регистрации"
          />
        </FactList>
      </template>
    </PageSection>

    <template v-if="observed">
      <div class="admin-acq-grid">
        <PageSection title="Откуда регистрации" :note="`Всего ${formatCount(registrations)}`">
          <RankList v-if="sources.length" label="Источники регистраций" :items="sources" />
          <p v-else class="admin-metric-note">Регистраций за эту неделю нет.</p>
        </PageSection>
        <PageSection title="Кто приводит людей">
          <TableScroll variant="plain" label="Приглашения и рост по создателям">
            <table class="admin-data-table admin-acq-table">
              <thead>
                <tr>
                  <th scope="col">Создатели</th>
                  <th v-for="[key, label] in CREATOR_COLUMNS" :key="key" scope="col" class="admin-data-table__num">
                    {{ label }}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="creator in creators" :key="creator.title">
                  <th scope="row">{{ creator.title }}</th>
                  <td v-for="[key] in CREATOR_COLUMNS" :key="key" class="admin-data-table__num">
                    {{ formatCount(creator.totals[key]) }}
                  </td>
                </tr>
              </tbody>
            </table>
          </TableScroll>
          <p class="admin-metric-note">
            Комнаты созданы за неделю. Гости пришли по ссылкам на них, в войсе из них те, кто вошёл в разговор,
            регистрации связаны с этими ссылками.
          </p>
          <p v-if="!observed.virality.creators" class="admin-metric-note">
            Разбивка по создателям недоступна за эту неделю.
          </p>
        </PageSection>
      </div>
      <p class="admin-metric-note">{{ note }}</p>
    </template>
  </template>
</template>
