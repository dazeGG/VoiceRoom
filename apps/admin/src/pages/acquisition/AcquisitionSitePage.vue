<script setup lang="ts">
import { PRODUCT_PRESETS } from '../../time-range.ts';
import { usePeriod } from '../../frame.ts';
import ProductAcquisition from '../product/ProductAcquisition.vue';

const range = usePeriod({ section: 'acquisition', presets: PRODUCT_PRESETS });
</script>

<template>
  <ProductAcquisition :range="range" />
</template>
