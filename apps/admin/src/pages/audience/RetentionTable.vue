<script setup lang="ts">
import { TableScroll } from '../../ui';
import type { HeatRow } from './retention-view.ts';

defineProps<{
  /** The name of the table. */
  label: string;
  /** The title of the first column: «Впервые пришли». */
  first: string;
  /** The title of the size column: «Людей». */
  size: string;
  columns: readonly string[];
  rows: readonly HeatRow[];
}>();

// A cell goes from a hint of the accent to 42% of it: the text stays far enough from the colour to read.
const heat = (percent: number) => `${String(8 + Math.min(1, Math.max(0, percent) / 60) * 34)}%`;
const percentText = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
</script>

<template>
  <TableScroll variant="plain" :label="label">
    <table class="admin-data-table admin-heat">
      <thead>
        <tr>
          <th scope="col">{{ first }}</th>
          <th scope="col" class="admin-data-table__num">{{ size }}</th>
          <th v-for="column in columns" :key="column" scope="col" class="admin-heat__col">{{ column }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="row.key">
          <th scope="row">
            {{ row.label }}
            <span v-if="row.sub" class="admin-audience__sub">{{ row.sub }}</span>
          </th>
          <td class="admin-data-table__num">{{ row.size }}</td>
          <td v-for="(cell, index) in row.cells" :key="index" class="admin-heat__col">
            <span v-if="cell.kind === 'empty'" class="admin-heat__cell admin-heat__cell--empty"
              ><span aria-hidden="true">—</span
              ><span class="admin-heat__hint">неделя ещё не закончилась или не учтена</span></span
            >
            <span v-else-if="cell.kind === 'rate'" class="admin-heat__cell" :style="{ '--heat': heat(cell.percent) }"
              >{{ percentText.format(cell.percent) }}%<span v-if="cell.mark" class="admin-heat__mark">{{
                cell.mark
              }}</span></span
            >
            <span v-else class="admin-heat__cell admin-heat__cell--count"
              >{{ cell.text }}<span v-if="cell.mark" class="admin-heat__mark">{{ cell.mark }}</span></span
            >
          </td>
        </tr>
      </tbody>
    </table>
  </TableScroll>
</template>
