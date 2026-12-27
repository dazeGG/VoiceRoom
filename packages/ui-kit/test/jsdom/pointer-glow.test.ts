import { fireEvent, render, screen } from '@testing-library/vue';
import { expect, test } from 'vitest';
import { Card } from '@voiceroom/ui-kit/components';

test('the VoiceRoom R surface follows a mouse, and ignores a finger', async () => {
  render(Card, { props: { variant: 'beta' }, slots: { default: 'Приглашение' } });
  const card = screen.getByText('Приглашение');
  await fireEvent(card, new PointerEvent('pointermove', { pointerType: 'touch', clientX: 40, clientY: 12 }));
  expect(card.style.getPropertyValue('--ui-glow-x')).toBe('');
  await fireEvent(card, new PointerEvent('pointermove', { pointerType: 'mouse', clientX: 40, clientY: 12 }));
  expect(card.style.getPropertyValue('--ui-glow-x')).toBe('40px');
  expect(card.style.getPropertyValue('--ui-glow-y')).toBe('12px');
});
