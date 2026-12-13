<script setup lang="ts">
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { usePeriod } from '../../frame.ts';
import { Panel } from '../../ui';
import ProductDesktop from '../product/ProductDesktop.vue';

const range = usePeriod({ section: 'acquisition', presets: PRODUCT_PRESETS });
</script>

<template>
  <ProductDesktop :range="range" />
  <Panel title="Первые запуски приложения">
    <p class="admin-metric-note">Статистика установок пока недоступна.</p>
  </Panel>
</template>
