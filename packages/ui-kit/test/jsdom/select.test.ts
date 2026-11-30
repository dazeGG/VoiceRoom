import { render, screen, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { Select, type SelectOption } from '@voiceroom/ui-kit/components';
import { expect, test, vi } from 'vitest';
import { h } from 'vue';
import { stubOverlayDom } from '../../../../apps/web/test/helpers/overlay-dom';

stubOverlayDom();

test('rich select details stay in the popup and a disabled option cannot be chosen', async () => {
  const onValueChange = vi.fn();
  const onOpenChange = vi.fn<(open: boolean) => void>();
  render(Select, {
    props: {
      label: 'Output: Speakers',
      panelLabel: 'Output',
      modelValue: 'speakers',
      options: [
        { label: 'Speakers', value: 'speakers', description: 'Connected' },
        { label: 'Headset', value: 'headset', description: 'Unavailable', disabled: true },
        { label: 'HDMI', value: 'hdmi', description: 'Connected' }
      ],
      onValueChange,
      'onUpdate:open': onOpenChange
    },
    slots: {
      'trigger-icon': () => h('span', 'Icon'),
      'trigger-label': () => 'Choose an output',
      'option-trailing': ({ option }: { option: SelectOption }) => h('samp', option.description),
      footer: () => 'Only connected devices can be used.'
    }
  });
  const trigger = screen.getByRole('combobox', { name: 'Output: Speakers' });
  expect(within(trigger).getByText('Icon')).toBeTruthy();
  expect(within(trigger).getByText('Choose an output')).toBeTruthy();
  expect(within(trigger).queryByText('Connected')).toBeNull();

  const user = userEvent.setup();
  await user.tab();
  await user.keyboard('{ArrowDown}');
  const listbox = screen.getByRole('listbox', { name: 'Output', description: 'Only connected devices can be used.' });
  expect(within(listbox).getByText('Output')).toBeTruthy();
  const speakers = within(listbox).getByRole('option', { name: 'Speakers', selected: true, description: 'Connected' });
  expect(document.activeElement).toBe(speakers);
  const headset = within(listbox).getByRole('option', { name: 'Headset', description: 'Unavailable' });
  expect(headset.getAttribute('aria-disabled')).toBe('true');
  await user.click(headset);
  expect(onValueChange).not.toHaveBeenCalled();

  speakers.focus();
  await user.keyboard('{ArrowDown}{Enter}');
  expect(onValueChange).toHaveBeenCalledExactlyOnceWith('hdmi');
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
});
