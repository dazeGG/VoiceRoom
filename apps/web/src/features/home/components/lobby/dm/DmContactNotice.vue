<script setup lang="ts">
import { Button, Callout } from '@voiceroom/ui-kit/components';
import { Lock } from '@lucide/vue';
import { isDeletedAccountLogin } from '@voiceroom/shared/account-security';
import type { DirectContact } from '@voiceroom/shared/contracts/messages';
import { t } from '@/shared/i18n';
import { displayNameOf } from '@/shared/utils/display-name';
import { contactReason } from '../../../model/contact-reason';
import type { Relationship } from '@/api/friends';

const {
  contact,
  composer,
  requestPending,
  relationship = 'none'
} = defineProps<{
  contact: DirectContact;
  composer?: boolean;
  requestPending?: boolean;
  /** Where a friend request between the two of you stands. */
  relationship?: Relationship;
}>();
const emit = defineEmits<{ add: []; accept: []; block: [] }>();
</script>

<template>
  <Callout
    v-if="composer"
    role="status"
    :text="
      isDeletedAccountLogin(contact.peer.login)
        ? t('Аккаунт удалён')
        : contactReason(contact.messageReason, contact.peer.login)
    "
  >
    <template #icon><Lock aria-hidden="true" /></template>
    <template v-if="!contact.isFriend && contact.messageReason !== 'blocked' && relationship === 'none'" #actions>
      <Button variant="soft" size="sm" :disabled="requestPending" @click="emit('add')">{{
        t('Добавить в друзья')
      }}</Button>
    </template>
  </Callout>
  <Callout
    v-else-if="relationship === 'outgoing'"
    :title="t('Заявка в друзья отправлена')"
    :text="t('Вы станете друзьями, когда {p0} её примет', { p0: displayNameOf(contact.peer) })"
  >
    <template #actions>
      <Button variant="danger-ghost" size="sm" @click="emit('block')">{{ t('Заблокировать') }}</Button>
    </template>
  </Callout>
  <Callout
    v-else-if="relationship === 'incoming'"
    :title="t('{p0} хочет добавить вас в друзья', { p0: displayNameOf(contact.peer) })"
  >
    <template #actions>
      <Button variant="soft" size="sm" :disabled="requestPending" @click="emit('accept')">{{
        t('Принять заявку')
      }}</Button>
      <Button variant="danger-ghost" size="sm" @click="emit('block')">{{ t('Заблокировать') }}</Button>
    </template>
  </Callout>
  <Callout v-else :title="t('{p0} не в ваших друзьях', { p0: displayNameOf(contact.peer) })">
    <template #actions>
      <Button variant="soft" size="sm" :disabled="requestPending" @click="emit('add')">{{
        t('Добавить в друзья')
      }}</Button>
      <Button variant="danger-ghost" size="sm" @click="emit('block')">{{ t('Заблокировать') }}</Button>
    </template>
  </Callout>
</template>
