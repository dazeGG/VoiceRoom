import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { Card, SettingRow, SettingsGroup } from '@voiceroom/ui-kit/components';
import { defineComponent } from 'vue';
import cardCss from '../../src/styles/components/_card.scss?inline';
import groupCss from '../../src/styles/components/_settings-group.scss?inline';

const groupStyle = document.createElement('style');
groupStyle.textContent = cardCss + groupCss;
afterEach(() => groupStyle.remove());

test('a card renders its content as the requested semantic element', () => {
  render(Card, { props: { as: 'article' }, slots: { default: 'Сводка по комнате' } });
  expect(within(screen.getByRole('article')).getByText('Сводка по комнате')).toBeTruthy();
});

test('a named settings group renders a row and keeps its control keyboard-operable', async () => {
  document.head.append(groupStyle);
  const save = vi.fn();
  const user = userEvent.setup();
  render(
    defineComponent({
      components: { SettingRow, SettingsGroup },
      setup: () => ({ save }),
      template: `
        <SettingsGroup heading="Звук" description="Настройки устройств">
          <SettingRow label="Микрофон" description="Устройство ввода">
            <template #control><button type="button" @click="save">Проверить микрофон</button></template>
          </SettingRow>
          <SettingRow label="Динамик" />
        </SettingsGroup>
      `
    })
  );

  const region = screen.getByRole('region', { name: 'Звук' });
  expect(region.classList.contains('ui-card')).toBe(false);
  expect(getComputedStyle(region).borderTopWidth).toBe('0px');
  const group = within(region);
  expect(group.getByText('Настройки устройств')).toBeTruthy();
  const control = group.getByRole('button', { name: 'Проверить микрофон' });
  expect(group.getByText('Устройство ввода')).toBeTruthy();
  const rows = region.querySelectorAll('.ui-setting');
  const [first, last] = rows;
  expect(rows).toHaveLength(2);
  if (!first || !last) throw new Error('Both setting rows must render');
  expect(getComputedStyle(first).paddingBlock).toBe('var(--space-12)');
  expect(getComputedStyle(first).borderTopWidth).toBe('0px');
  expect(getComputedStyle(last).borderTopWidth).toBe('1px');
  expect(getComputedStyle(last).borderBottomWidth).toBe('0px');
  await user.tab();
  expect(document.activeElement).toBe(control);
  await user.keyboard('{Enter}');
  expect(save).toHaveBeenCalledTimes(1);
});
