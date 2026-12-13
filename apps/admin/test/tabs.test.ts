// The sections, their pages and their addresses: what an address opens, the address a page has,
// the old addresses that still open, and which pages a role may open.

import { expect, test } from 'vitest';
import { ROLE_PERMISSIONS } from '@voiceroom/shared/contracts/staff';
import { allowedTabs, firstView, isLegacyPath, locationFromPath, pathOf, viewsOf } from '../src/tabs.ts';

test('a page of a section has an address of its own and the first page keeps the section address', () => {
  expect(locationFromPath('/acquisition')).toEqual({ tab: 'acquisition', accountId: null });
  expect(locationFromPath('/acquisition/desktop')).toEqual({ tab: 'acquisition', view: 'desktop', accountId: null });
  expect(locationFromPath('/audience/retention/')).toEqual({ tab: 'audience', view: 'retention', accountId: null });
  expect(locationFromPath('/quality/feedback')).toEqual({ tab: 'quality', view: 'feedback', accountId: null });
  expect(pathOf({ tab: 'acquisition', view: 'funnel', accountId: null })).toBe('/acquisition/funnel');
  expect(pathOf({ tab: 'acquisition', view: 'site', accountId: null })).toBe('/acquisition');
  expect(pathOf({ tab: 'audience', accountId: null })).toBe('/audience');
  // A page the section does not have is no page.
  expect(locationFromPath('/acquisition/nothing').tab).toBe('overview');
  expect(locationFromPath('/staff/people').tab).toBe('overview');
});

test('the old addresses open the new pages and are named as old', () => {
  expect(locationFromPath('/product')).toEqual({ tab: 'audience', accountId: null });
  expect(locationFromPath('/people')).toEqual({ tab: 'audience', view: 'people', accountId: null });
  expect(locationFromPath('/feedback/')).toEqual({ tab: 'quality', view: 'feedback', accountId: null });
  for (const old of ['/product', '/people', '/feedback']) expect(isLegacyPath(old)).toBe(true);
  for (const current of ['/', '/audience', '/audience/people', '/accounts']) expect(isLegacyPath(current)).toBe(false);
});

test('a role opens the pages its permissions allow, and a section with no page it may open is not its section', () => {
  const moderator = ROLE_PERMISSIONS.moderator;
  const admin = ROLE_PERMISSIONS.admin;
  expect(allowedTabs(moderator)).toEqual(['accounts', 'calls', 'rooms', 'widgets', 'reports']);
  expect(viewsOf('audience', admin).map(({ id }) => id)).toEqual(['activity', 'retention', 'people']);
  expect(viewsOf('audience', moderator)).toEqual([]);
  expect(firstView('quality', admin)).toBe('connection');
  expect(firstView('accounts', admin)).toBeNull();
  // Only the people permission: the audience opens on «Люди».
  expect(allowedTabs(['people.view'])).toEqual(['audience']);
  expect(firstView('audience', ['people.view'])).toBe('people');
});
