import { randomUUID } from 'node:crypto';
import { RStatisticsReport } from '@voiceroom/shared/contracts/r-beta';
import { checked } from '../../helpers/checked.ts';

export const dayFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

type Changes = { [Key in keyof RStatisticsReport]?: RStatisticsReport[Key] | undefined };

/** A report of yesterday; a field changed to undefined is left out. */
export function report(changes: Changes = {}): RStatisticsReport {
  const whole = {
    v: 1,
    id: randomUUID(),
    day: dayFromNow(-1),
    app: '1.0.0',
    windows: '10.0.26100',
    cpu: { name: 'Common CPU', threads: 16 },
    memoryGb: 32,
    gpus: ['Common GPU'],
    launches: 2,
    uncleanEnds: 1,
    freezes: 0,
    voice: { minutes: 60, cpuMedian: 2, cpuP95: 5, memoryMedianMb: 100 },
    encoderFallbacks: 0,
    ...changes
  };
  // As on the wire, where JSON drops what is undefined.
  return checked(RStatisticsReport, JSON.parse(JSON.stringify(whole)), 'the report');
}
