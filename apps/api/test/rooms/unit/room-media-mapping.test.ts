import assert from 'node:assert/strict';
import test from 'node:test';
import { mapRoom, type RoomRow } from '../../../src/domains/rooms/room.repository.ts';

function row(mediaRegion: string, mediaRevision: number): RoomRow {
  return {
    id: 'room',
    media_region: mediaRegion,
    media_revision: mediaRevision,
    created_at: new Date(0),
    updated_at: new Date(0),
    empty_since: null,
    creator_ip: '',
    is_static: false,
    owner_id: null,
    name: '',
    avatar_key: null,
    deleted_at: null,
    emoji: '',
    kind: 'main',
    metadata: null,
    room_color_key: '',
    room_icon_key: '',
    widget_chat_enabled: false
  };
}

test('a moscow room at revision zero is still moscow', () => {
  const room = mapRoom(row('moscow', 0));
  assert.equal(room.mediaRegion, 'moscow');
  assert.equal(room.mediaRevision, 0);
});
