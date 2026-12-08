<script setup lang="ts">
import { computed, ref } from 'vue';
import { ENTRY_SOURCES, type MetricsConversion } from '@voiceroom/shared/contracts/metrics';
import { formatDay } from '../../format.ts';
import { EmptyState, Panel, Select, Stat, Stats } from '../../ui';
import { coverageText, hasCoverage, moscowMoment, SOURCE_LABELS } from '../metric-report.ts';

const props = defineProps<{ weeks: MetricsConversion[] }>();
const selected = ref('');
const week = computed(() => props.weeks.find(({ date }) => date === selected.value) ?? props.weeks.at(-1));
const options = computed(() =>
  props.weeks.map(({ date }) => ({ value: date, label: `Неделя с ${formatDay(date)}` })).reverse()
);
const creatorLabels = [
  ['roomsCreated', 'Создано комнат'],
  ['guestArrivals', 'Гости по ссылке'],
  ['guestJoins', 'Вошли в войс'],
  ['linkedRegistrations', 'Связанные регистрации']
] as const;
const creatorGroups = computed(() =>
  week.value
    ? [
        { title: 'Известные создатели', totals: week.value.virality.knownCreators },
        { title: 'Неизвестные создатели', totals: week.value.virality.unknownCreators },
        ...(week.value.virality.creators?.map((totals, index) => ({ title: `Создатель ${index + 1}`, totals })) ?? [])
      ]
    : []
);
</script>

<template>
  <Panel title="Воронки входа и регистрации">
    <template v-if="options.length" #aside>
      <Select
        :model-value="week?.date ?? ''"
        :options="options"
        label="Неделя входа"
        size="sm"
        @update:model-value="selected = $event ?? ''"
      />
    </template>
    <EmptyState v-if="!week || !hasCoverage(week.coverage)" title="Нет данных о входах за эту неделю" compact />
    <template v-else>
      <p class="admin-metric-note">
        {{ coverageText(week.coverage) }}
        <template v-if="week.coverage.provisional">
          · Последнее окно закроется {{ moscowMoment(week.matureAt) }} МСК</template
        >
      </p>
      <p class="admin-metric-note">
        Старые клиенты могут не передавать события. Опознаны {{ week.coverage.identifiedLinkOpens }} из
        {{ week.coverage.linkOpens }} открытий и {{ week.coverage.identifiedAttempts }} из
        {{ week.coverage.attempts }} попыток.
      </p>
      <Stats label="Вход в войс">
        <Stat label="Открыли ссылку">{{ week.funnel.entries }}</Stat>
        <Stat label="Попытались войти">{{ week.funnel.attempts }} из {{ week.funnel.entries }}</Stat>
        <Stat label="Подключились">{{ week.funnel.admissions }} из {{ week.funnel.entries }}</Stat>
        <Stat label="Провели 5 минут вместе">{{ week.funnel.activations }} из {{ week.funnel.entries }}</Stat>
      </Stats>
      <Stats label="Регистрация">
        <Stat label="После совместного войса" note="По неделе входа">
          {{ week.registration.afterActivation }} из {{ week.funnel.activations }}
        </Stat>
        <Stat label="Без совместного войса" note="По неделе регистрации">{{
          week.registration.withoutActivation
        }}</Stat>
      </Stats>
    </template>
  </Panel>
  <template v-if="week && hasCoverage(week.coverage)">
    <Panel title="Источники регистраций">
      <Stats label="Источники регистраций">
        <Stat v-for="source in ENTRY_SOURCES" :key="source" :label="SOURCE_LABELS[source]">{{
          week.sources[source]
        }}</Stat>
      </Stats>
    </Panel>
    <Panel title="Приглашения и рост по создателям" flush>
      <div class="admin-product__scroll" role="region" aria-label="Приглашения по создателям" tabindex="0">
        <table class="admin-product__table">
          <thead>
            <tr>
              <th scope="col">Создатели</th>
              <th v-for="[key, label] in creatorLabels" :key="key" scope="col">{{ label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="creator in creatorGroups" :key="creator.title">
              <th scope="row">{{ creator.title }}</th>
              <td v-for="[key] in creatorLabels" :key="key">{{ creator.totals[key] }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="!week.virality.creators" class="admin-product__foot admin-metric-note">
        Разбивка по создателям недоступна за эту неделю.
      </p>
    </Panel>
  </template>
</template>
