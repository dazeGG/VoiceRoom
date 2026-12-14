<script setup lang="ts">
import { computed } from 'vue';
import type { AdminCallFeedbackPage, CallFeedbackTag } from '@voiceroom/shared/contracts/feedback';
import { CALL_FEEDBACK_TAG_LABELS } from '@voiceroom/shared/feedback-labels';
import { PageSection, RankList, type RankItem } from '../../ui';

const props = defineProps<{
  title: string;
  tags: readonly CallFeedbackTag[];
  total: number;
  summary: AdminCallFeedbackPage['summary'];
}>();
const items = computed<RankItem[]>(() =>
  props.tags
    .map((tag) => {
      const count = props.summary.tags.find((item) => item.tag === tag)?.count ?? 0;
      return { label: CALL_FEEDBACK_TAG_LABELS[tag], count, share: props.total ? count / props.total : 0 };
    })
    .sort((a, b) => b.count - a.count)
);
</script>

<template>
  <PageSection :title="title">
    <RankList :items="items" :label="title" />
  </PageSection>
</template>
