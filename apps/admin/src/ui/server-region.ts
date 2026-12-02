import type { RoomMediaRegion } from '@voiceroom/shared/contracts/rooms';
import type { BadgeCategory } from '@voiceroom/ui-kit/components';

export type RegionSelection = 'all' | RoomMediaRegion;

export const SERVER_REGIONS = {
  spb: { label: 'Петербург', tone: 'slate' },
  moscow: { label: 'Москва', tone: 'indigo' }
} as const satisfies Record<RoomMediaRegion, { label: string; tone: BadgeCategory }>;
