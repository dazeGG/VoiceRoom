import { render, screen } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { SettingRow, SettingsGroup } from '@voiceroom/ui-kit/components';
import { defineComponent } from 'vue';

test('an interactive row is one button named after its label and value, and it activates', async () => {
  const onActivate = vi.fn();
  render(SettingRow, {
    props: { interactive: true, label: 'Писать мне', value: 'Все', description: 'Кто начинает чат', onActivate }
  });
  const row = screen.getByRole('button', { name: 'Писать мне Все' });
  const described = row.getAttribute('aria-describedby') ?? '';
  expect(document.getElementById(described)?.textContent?.trim()).toBe('Кто начинает чат');
  await userEvent.click(row);
  row.focus();
  await userEvent.keyboard('{Enter}');
  expect(onActivate).toHaveBeenCalledTimes(2);
});

test('a disabled row does not activate and a plain row is not a button', async () => {
  const onActivate = vi.fn();
  render(SettingRow, { props: { interactive: true, disabled: true, label: 'Выйти', onActivate } });
  await userEvent.click(screen.getByRole('button', { name: 'Выйти' }));
  expect(onActivate).not.toHaveBeenCalled();
  render(SettingRow, { props: { label: 'Логин', value: '@ada' } });
  expect(screen.queryByRole('button', { name: /Логин/ })).toBeNull();
  expect(screen.getByText('@ada')).toBeTruthy();
});

test('a card group keeps its name and puts the description after the rows', () => {
  render(
    defineComponent({
      components: { SettingRow, SettingsGroup },
      template: `<SettingsGroup variant="card" heading="Люди" description="Выключенные молчат">
        <SettingRow label="Марина" />
      </SettingsGroup>`
    })
  );
  const group = screen.getByRole('region', { name: 'Люди' });
  const row = screen.getByText('Марина');
  const note = screen.getByText('Выключенные молчат');
  expect(group.contains(row)).toBe(true);
  expect(row.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
