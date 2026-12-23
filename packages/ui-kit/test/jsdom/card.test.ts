import { render, screen } from '@testing-library/vue';
import { expect, test } from 'vitest';
import { h } from 'vue';
import { Card } from '@voiceroom/ui-kit/components';

test('a card renders its element and only the dashed variant gets the dashed outline', () => {
  render(Card, { props: { as: 'section' }, attrs: { 'aria-label': 'Обычная' }, slots: { default: () => h('p', 'A') } });
  render(Card, {
    props: { variant: 'dashed', as: 'section' },
    attrs: { 'aria-label': 'Пунктир' },
    slots: { default: () => h('p', 'B') }
  });
  const plain = screen.getByRole('region', { name: 'Обычная' });
  const dashed = screen.getByRole('region', { name: 'Пунктир' });
  expect(plain.classList.contains('ui-card--dashed')).toBe(false);
  expect(dashed.classList.contains('ui-card--dashed')).toBe(true);
  expect(dashed.textContent).toBe('B');
});

test('a raised flush card keeps its attributes and takes only those two marks', () => {
  render(Card, {
    props: { as: 'article', variant: 'raised', flush: true },
    attrs: { 'aria-label': 'Тема' }
  });
  const card = screen.getByRole('article', { name: 'Тема' });
  expect([...card.classList]).toEqual(['ui-card', 'ui-card--raised', 'ui-card--flush']);
});
