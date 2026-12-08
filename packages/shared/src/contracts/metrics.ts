import { Type, type Static } from 'typebox';

export const EntrySource = Type.Union([
  Type.Literal('invite'),
  Type.Literal('public_site_cta'),
  Type.Literal('desktop'),
  Type.Literal('direct'),
  Type.Literal('campaign'),
  Type.Literal('unknown')
]);
export type EntrySource = Static<typeof EntrySource>;
export const ENTRY_SOURCES = EntrySource.anyOf.map(({ const: source }) => source);

export const SITE_CTA_QUERY = { key: 'entry', value: 'site' } as const;

const guestId = Type.Optional(Type.String({ pattern: '^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$' }));
const roomId = Type.String({ minLength: 1, maxLength: 64 });

export const MetricsIntake = Type.Union([
  Type.Object(
    { kind: Type.Literal('sighting'), guestId, source: Type.Optional(EntrySource), roomId: Type.Optional(roomId) },
    { additionalProperties: false }
  ),
  Type.Object({ kind: Type.Literal('link_open'), guestId, roomId }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('voice_attempt'), guestId, roomId }, { additionalProperties: false })
]);
export type MetricsIntake = Static<typeof MetricsIntake>;
