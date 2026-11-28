<script setup lang="ts">
// Reporting a room or direct message to the service operator. The reason is
// required, the comment is optional; the operator sees the message itself.
import { useLocalizedText, currentErrorMessage } from '@/shared/i18n/localized-text';

import { t } from '@/shared/i18n';
import { computed, ref, useId } from 'vue';
import { REPORT_COMMENT_MAX_LENGTH } from '@voiceroom/shared/contracts/reports';
import { Field, Textarea, RadioGroup, Button, Dialog } from '@voiceroom/ui-kit/components';
import { fileReport, type ReportReason, type ReportTarget } from '@/api/reports';

const { target } = defineProps<{ target: ReportTarget }>();
// The same dialog reports a person from their profile; the words follow the target.
const aboutUser = computed(() => target.kind === 'user');

const emit = defineEmits<{
  close: [];
  reported: [message: string];
}>();

const REASONS: { value: ReportReason; label: string }[] = [
  {
    value: 'spam',
    get label() {
      return t('Спам или реклама');
    }
  },
  {
    value: 'abuse',
    get label() {
      return t('Оскорбления, травля или угрозы');
    }
  },
  {
    value: 'illegal',
    get label() {
      return t('Запрещённый законом контент');
    }
  },
  {
    value: 'other',
    get label() {
      return t('Другое');
    }
  }
];

const reasonLabelId = useId();
const formId = useId();
const selectedReason = ref<string | null>(null);
const reason = computed(() => REASONS.find(({ value }) => value === selectedReason.value)?.value);
const comment = ref('');
const sending = ref(false);
const error = useLocalizedText();

async function submit(): Promise<void> {
  if (!reason.value || sending.value) return;
  sending.value = true;
  error.value = '';
  try {
    const note = comment.value.trim();
    const status = await fileReport({ target, reason: reason.value, ...(note ? { comment: note } : {}) });
    emit(
      'reported',
      status === 'filed'
        ? t('Жалоба отправлена, спасибо')
        : aboutUser.value
          ? t('Вы уже пожаловались на этого пользователя')
          : t('Вы уже пожаловались на это сообщение')
    );
    emit('close');
  } catch (cause) {
    error.value = () =>
      cause instanceof Error && currentErrorMessage(cause)
        ? currentErrorMessage(cause)
        : t('Не удалось отправить жалобу');
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <Dialog
    open
    :title="aboutUser ? t('Пожаловаться на пользователя') : t('Пожаловаться на сообщение')"
    :on-close="() => emit('close')"
    initial-focus="[role=radio]"
  >
    <form :id="formId" class="report-dialog" @submit.prevent="submit">
      <fieldset class="report-dialog__reasons">
        <legend :id="reasonLabelId" class="report-dialog__label">
          {{ aboutUser ? t('Что не так?') : t('Что не так с сообщением?') }}
        </legend>
        <RadioGroup v-model="selectedReason" :options="REASONS" name="report-reason" :aria-labelledby="reasonLabelId" />
      </fieldset>

      <Field id="reportComment" :label="t('Комментарий')" optional>
        <Textarea
          v-model="comment"
          :maxlength="REPORT_COMMENT_MAX_LENGTH"
          :placeholder="t('Что ещё стоит знать модератору')"
        />
      </Field>

      <p class="report-dialog__note">
        {{
          aboutUser
            ? t('Жалобу рассмотрит администратор сервиса. Пользователь не узнает, кто пожаловался.')
            : t('Жалобу рассмотрит администратор сервиса. Автор сообщения не узнает, кто пожаловался.')
        }}
      </p>

      <p v-if="error" class="report-dialog__error" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <Button variant="ghost" type="button" @click="emit('close')">{{ t('Отмена') }}</Button>
      <Button variant="primary" type="submit" :form="formId" :disabled="!reason" :busy="sending">
        {{ sending ? t('Отправляем…') : t('Отправить жалобу') }}
      </Button>
    </template>
  </Dialog>
</template>
