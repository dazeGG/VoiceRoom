<script setup lang="ts">
import { X } from '@lucide/vue';
import { Avatar, Button, Card, IconButton } from '@voiceroom/ui-kit/components';
import type { AuthUser } from '@/api/auth';
import { useHatSectionStore } from '@/entities/hats/hat-section.store';
import { useMyHatsStore } from '@/entities/hats/my-hats.store';
import { t } from '@/shared/i18n';
import { displayNameOf } from '@/shared/utils/display-name';

// The sidebar card that tells an account about the New Year hats. It stays until a hat is
// chosen or the account dismisses it; the server remembers both, so it is gone on every device.
const { user } = defineProps<{ user: AuthUser }>();
const myHats = useMyHatsStore();
const section = useHatSectionStore();
const previews = ['santa', 'knit', 'party'] as const;
</script>

<template>
  <Card
    v-if="myHats.promoVisible"
    as="section"
    class="sidebar__hat-promo"
    variant="dashed"
    :aria-label="t('Новогодние шапки')"
  >
    <IconButton class="sidebar__support-hide" :label="t('Скрыть')" :size="24" @click="myHats.hidePromo">
      <X aria-hidden="true" />
    </IconButton>
    <h3>{{ t('Новогодние шапки') }}</h3>
    <p>{{ t('Наденьте шапку — её увидят друзья в звонках и чатах.') }}</p>
    <span class="sidebar__hat-promo-preview">
      <Avatar
        v-for="hat in previews"
        :key="hat"
        :name="displayNameOf(user)"
        :src="user.avatarUrl"
        :color-key="user.avatarColorKey"
        :background="user.avatarAccent || undefined"
        :hat="hat"
        :size="32"
      />
    </span>
    <Button variant="highlight" size="sm" @click="section.request">{{ t('Выбрать шапку') }}</Button>
  </Card>
</template>
