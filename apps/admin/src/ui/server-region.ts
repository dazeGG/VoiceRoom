import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import type { Tone } from './types.ts';

export type RegionSelection = 'all' | RoomMediaRegion;

export const SERVER_REGIONS = {
  spb: { label: 'Петербург', tone: 'info' },
  moscow: { label: 'Москва', tone: 'warning' }
} as const satisfies Record<RoomMediaRegion, { label: string; tone: Tone }>;
