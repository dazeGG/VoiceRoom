<script setup lang="ts">
import { computed } from 'vue';
import { ThumbsDown, ThumbsUp } from '@lucide/vue';
import type { AdminCallFeedbackEntry } from '@voiceroom/shared/contracts/feedback';
import { CALL_FEEDBACK_TAG_LABELS } from '@voiceroom/shared/feedback-labels';
import { formatClock, formatCount, plural } from '../../format.ts';
import { PageSection, Pill } from '../../ui';

const props = defineProps<{ entries: readonly AdminCallFeedbackEntry[] }>();
const bad = computed(() => props.entries.filter((entry) => entry.rating === 'bad').length);
const ordered = computed(() =>
  [...props.entries].sort((a, b) => Number(a.rating === 'good') - Number(b.rating === 'good'))
);
</script>

<template>
  <PageSection id="feedback" class="admin-call__section" title="Отзывы после звонка">
    <template v-if="bad" #note>
      <Pill tone="danger" compact>{{ formatCount(bad) }} {{ plural(bad, ['плохой', 'плохих', 'плохих']) }}</Pill>
    </template>
    <p v-if="!entries.length" class="admin-rooms-empty">Отзывов нет</p>
    <article v-for="entry in ordered" :key="entry.id" class="admin-call-answer">
      <div class="admin-call-answer__head">
        <span
          class="admin-call-answer__rating"
          :class="entry.rating === 'good' ? 'admin-tone--success' : 'admin-tone--danger'"
        >
          <ThumbsUp v-if="entry.rating === 'good'" aria-label="Хорошо" />
          <ThumbsDown v-else aria-label="Плохо" />
        </span>
        <span>{{ entry.author ? entry.author.displayName || entry.author.login : 'Гость' }}</span>
        <span class="admin-call-answer__at admin-rooms-mono">{{ formatClock(entry.createdAt) }}</span>
      </div>
      <div v-if="entry.tags.length" class="admin-call-answer__tags">
        <Pill v-for="tag in entry.tags" :key="tag" compact>{{ CALL_FEEDBACK_TAG_LABELS[tag] }}</Pill>
      </div>
      <p v-if="entry.comment" class="admin-call-answer__comment">«{{ entry.comment }}»</p>
    </article>
  </PageSection>
</template>
