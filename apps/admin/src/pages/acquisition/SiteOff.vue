<script setup lang="ts">
import { PageSection } from '../../ui';

/** Shown when the report is unavailable. The API does not say why, so the text names every way it can happen. */
const STEPS = [
  { title: 'Поднять Umami на сервере', text: 'Отдельная база и профиль site-analytics' },
  { title: 'Опубликовать сайт со счётчиком', text: 'Счётчик не ставит cookie и учитывает запрет отслеживания' },
  { title: 'Включить SITE_ANALYTICS_ENABLED', text: 'Для API и Caddy, затем проверить первый визит' }
] as const;
</script>

<template>
  <div class="admin-acq-off">
    <div class="admin-acq-off__lead">
      <h2 class="admin-acq-off__title">Статистики сайта за этот период нет</h2>
      <p class="admin-acq-off__text">
        Возможно, сбор выключен, либо за этот период не было ни одного визита. Визиты копятся со дня включения, за
        прошлые дни данных не появится.
      </p>
    </div>
    <PageSection title="Если сбор ещё не включён">
      <ol class="admin-acq-off__steps" aria-label="Что нужно сделать">
        <li v-for="(step, index) in STEPS" :key="step.title" class="admin-acq-off__step">
          <span class="admin-acq-off__number" aria-hidden="true">{{ index + 1 }}</span>
          <span class="admin-acq-off__body">
            <span class="admin-acq-off__step-title">{{ step.title }}</span>
            <span class="admin-acq-off__step-text">{{ step.text }}</span>
          </span>
        </li>
      </ol>
    </PageSection>
  </div>
</template>
