// The profile card takes the colour the server derived for the avatar (its
// accent) rather than recomputing one, falls back to the palette colour, and
// offers actions that fit the relationship.

import { screen } from '@testing-library/vue';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ProfileCard } from '@/shared/components/profile-card';
import type { ProfileCardPerson } from '@/shared/components/profile-card/types';
import { getAvatarColor } from '@voiceroom/ui-kit/avatar-colors';
import { renderWithApp } from '../helpers/render.ts';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function person(extra: Partial<ProfileCardPerson> = {}): ProfileCardPerson {
  return {
    userId: 'bob',
    name: 'Боб',
    login: 'bob',
    avatarUrl: '/api/avatars/bob.webp',
    avatarColorKey: 'green',
    avatarAccent: '#4a7d5c',
    presence: 'online',
    ...extra
  };
}

const accent = (container: Element) =>
  container.querySelector<HTMLElement>('[data-profile-card]')?.style.getPropertyValue('--profile-accent');

test('the card is tinted with the server accent of the avatar', async () => {
  const { container } = await renderWithApp(ProfileCard, { props: { person: person(), relationship: 'friend' } });
  expect(accent(container)).toBe('#4a7d5c');
});

test('without an accent the palette colour of the avatar is used', async () => {
  const { container } = await renderWithApp(ProfileCard, {
    props: { person: person({ avatarAccent: null }), relationship: 'none' }
  });
  expect(accent(container)).toBe(getAvatarColor('green').background);
});

test('your own card and a guest card offer no friend actions', async () => {
  const own = await renderWithApp(ProfileCard, { props: { person: person(), relationship: 'self' } });
  expect(screen.queryAllByRole('button')).toEqual([]);
  own.unmount();
  await renderWithApp(ProfileCard, { props: { person: person({ userId: null }), relationship: 'unavailable' } });
  expect(screen.queryAllByRole('button')).toEqual([]);
});

test('in the season the card shows the worn hat, after it only the hat with the heart', async () => {
  vi.stubEnv('VITE_NEW_YEAR_FORCE', '1');
  const inSeason = await renderWithApp(ProfileCard, {
    props: { person: person({ hat: 'knit', heartHat: 'party' }), relationship: 'friend' }
  });
  expect(inSeason.container.querySelector('.ui-avatar-hat')?.getAttribute('data-hat')).toBe('knit');
  inSeason.unmount();

  vi.stubEnv('VITE_NEW_YEAR_FORCE', '');
  vi.setSystemTime(new Date(2026, 6, 1));
  const after = await renderWithApp(ProfileCard, {
    props: { person: person({ hat: 'knit', heartHat: 'party' }), relationship: 'friend' }
  });
  expect(after.container.querySelector('.ui-avatar-hat')?.getAttribute('data-hat')).toBe('party');
  after.unmount();

  const none = await renderWithApp(ProfileCard, { props: { person: person({ hat: 'knit' }), relationship: 'friend' } });
  expect(none.container.querySelector('.ui-avatar-hat')).toBeNull();
});
