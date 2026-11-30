import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveGuestAvatar } from '../../../src/domains/rooms/guest-avatar.policy.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const WEBP = 'data:image/webp;base64,UklGRgQAAABXRUJQ';

test('guest avatars accept PNG and WebP only when their magic number matches', () => {
  assert.equal(resolveGuestAvatar(PNG, null)?.contentType, 'image/png');
  assert.equal(resolveGuestAvatar(WEBP, null)?.contentType, 'image/webp');
  assert.equal(resolveGuestAvatar(WEBP.replace('/webp', '/png'), null), null);
  assert.equal(resolveGuestAvatar(PNG.replace('/png', '/webp'), null), null);
  assert.equal(resolveGuestAvatar('data:image/png;base64,iVBORw==', null), null);
  assert.equal(resolveGuestAvatar('data:image/webp;base64,UklGRg==', null), null);
  assert.equal(resolveGuestAvatar('data:image/webp;base64,UklGRgQAAABXQVZF', null), null);
});

test('an unchanged guest avatar reuses its bytes and a rejected image leaves it in place', () => {
  const avatar = resolveGuestAvatar(PNG, '#aa4477');
  assert.ok(avatar);
  assert.equal(resolveGuestAvatar(PNG, '#aa4477', avatar), avatar);
  const recolored = resolveGuestAvatar(PNG, '#225566', avatar);
  assert.equal(recolored?.bytes, avatar.bytes);
  assert.equal(recolored?.version, avatar.version);
  assert.equal(recolored?.accent, '#225566');
  assert.equal(resolveGuestAvatar('data:image/png;base64,AAAA', '#225566', avatar), avatar);
  assert.equal(resolveGuestAvatar(null, null, avatar), null);
});
