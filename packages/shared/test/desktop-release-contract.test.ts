import assert from 'node:assert/strict';
import test from 'node:test';
import { Type } from 'typebox';
import { Value } from 'typebox/value';
import { Ok } from '../src/contracts/http.ts';
import { DesktopAsset, DesktopRelease } from '../src/contracts/ops.ts';

test('old and new clients can read desktop releases across the Linux rollout', () => {
  const legacyAssets = { 'mac-arm64': DesktopAsset, 'mac-x64': DesktopAsset, 'win-x64': DesktopAsset };
  const legacy = Ok({ version: Type.String(), htmlUrl: Type.String(), assets: Type.Object(legacyAssets) });
  const answer = { ok: true, version: '1.2.3', htmlUrl: '' };
  const assets = { 'mac-arm64': null, 'mac-x64': null, 'win-x64': null };
  assert.equal(Value.Check(DesktopRelease, { ...answer, assets }), true);
  for (const linux of [null, { version: '1.2.4', url: 'https://dl.voiceroom.ru/linux/VoiceRoom.AppImage', size: 1 }]) {
    const updated = { ...answer, assets: { ...assets, 'linux-x64': linux } };
    assert.equal(Value.Check(DesktopRelease, updated), true);
    assert.equal(Value.Check(legacy, updated), true);
  }
  assert.equal(Value.Check(DesktopRelease, { ...answer, assets: { ...assets, 'linux-x64': 'invalid' } }), false);
});
