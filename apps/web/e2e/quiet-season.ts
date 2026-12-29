import { NEW_YEAR_2027_MIDNIGHT } from '@voiceroom/shared/new-year-2027';

/**
 * What a browser remembers once it has seen every seasonal window, so none of them covers the page
 * a spec is about, on any date. The config puts it into each context, the helpers into the page they open.
 */
export const QUIET_SEASON: Readonly<Record<string, string>> = {
  'voiceroom.eventSeen.new-year-2027': '1',
  'voiceroom.animationsNoticeHidden': 'true',
  // Midnight met in a call here: no greeting over the lobby on 1 January, whatever the account.
  'voiceroom.newYearMet': String(new Date(...NEW_YEAR_2027_MIDNIGHT).getTime()),
  // The scene a guest gets in a room on 1 January.
  'voiceroom.newYearDayCard': '1'
};
