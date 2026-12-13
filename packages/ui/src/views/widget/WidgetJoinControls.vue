<script setup lang="ts">
import { KeyRound, Phone, Plus } from '@lucide/vue';
import { DEFAULT_WIDGET_TITLE } from '@voiceroom/shared/contracts/widget';
import { Button, Field, TextField } from '@voiceroom/ui-kit/components';

withDefaults(
  defineProps<{
    preview?: boolean;
    title?: string | undefined;
    /** The site has chosen the room: there is no code to type and no room to create. */
    knownRoom?: boolean;
    knownName?: boolean;
    busy?: boolean;
  }>(),
  {
    preview: false,
    title: DEFAULT_WIDGET_TITLE
  }
);
const name = defineModel<string>('name', { default: '' });
const code = defineModel<string>('code', { default: '' });
defineEmits<{ create: []; join: [] }>();
</script>

<template>
  <div class="widget-entry">
    <h1 class="widget-entry__title">{{ title }}</h1>
    <Field v-if="!knownName" class="widget-entry__field" label="Ваше имя">
      <TextField
        v-model="name"
        size="lg"
        name="name"
        :disabled="preview"
        maxlength="80"
        placeholder="Как вас зовут?"
        autocomplete="nickname"
      />
    </Field>
    <form v-if="knownRoom" class="widget-entry__form" @submit.prevent="$emit('join')">
      <Button variant="primary" size="lg" type="submit" :disabled="preview || busy">
        <template #icon><Phone aria-hidden="true" /></template>
        Войти в звонок
      </Button>
    </form>
    <form v-else class="widget-entry__form" @submit.prevent="$emit('join')">
      <Button variant="primary" size="lg" :disabled="preview" @click="$emit('create')">
        <template #icon><Plus aria-hidden="true" /></template>
        Создать комнату
      </Button>
      <span class="widget-entry__divider">или войти по коду</span>
      <div class="widget-entry__join">
        <TextField
          v-model="code"
          size="lg"
          name="code"
          :disabled="preview"
          required
          maxlength="48"
          aria-label="Код комнаты"
          placeholder="Код комнаты"
          autocapitalize="none"
          spellcheck="false"
          autocomplete="off"
        >
          <template #leading><KeyRound /></template>
        </TextField>
        <Button size="lg" variant="outline" type="submit" :disabled="preview">Войти</Button>
      </div>
    </form>
  </div>
</template>
