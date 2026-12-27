<script setup lang="ts">
import { Button, Pressable, SettingsGroup, OverlayPresence } from '@voiceroom/ui-kit/components';
import { ChevronRight, Ticket } from '@lucide/vue';
import { ref, useId } from 'vue';
import { t } from '@/shared/i18n';
import { LEGAL_DOCUMENTS } from '@/shared/legal-documents';
import { usePromoReveal } from '../../model/use-promo-reveal';
import PromoCodeDialog from '../settings/PromoCodeDialog.vue';
import PhoneSubScreen from './PhoneSubScreen.vue';

const props = defineProps<{ userId: string }>();
const emit = defineEmits<{ back: [] }>();
const logoId = useId();
const { promoRevealed, revealPress } = usePromoReveal(props.userId, logoId);
const promoOpen = ref(false);
const logo = '/voiceroom-icon.svg';
const version = import.meta.env.VITE_APP_RELEASE;
</script>

<template>
  <PhoneSubScreen :title="t('О приложении')" @back="emit('back')">
    <div class="phone-sub__content">
      <div class="phone-me__hero">
        <Pressable :id="logoId" @click="revealPress">
          <img class="phone-me__logo" :src="logo" alt="VoiceRoom" />
        </Pressable>
        <p class="phone-me__name">VoiceRoom</p>
        <p v-if="version" class="phone-me__version">{{ t('Версия {p0}', { p0: version }) }}</p>
      </div>
      <SettingsGroup variant="card">
        <div class="phone-sub__actions">
          <Button
            v-for="document in LEGAL_DOCUMENTS"
            :key="document.id"
            :href="document.href"
            target="_blank"
            rel="noopener"
            variant="plain"
            size="lg"
            layout="spaced"
            wrap
          >
            {{ document.title }}
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </SettingsGroup>
      <Button v-if="promoRevealed" variant="outline" size="lg" @click="promoOpen = true">
        <template #icon><Ticket aria-hidden="true" /></template>
        {{ t('Промокод') }}
      </Button>
    </div>
    <OverlayPresence :show="promoOpen">
      <PromoCodeDialog v-if="promoOpen" @close="promoOpen = false" />
    </OverlayPresence>
  </PhoneSubScreen>
</template>
