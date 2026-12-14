import type { SystemNode, SystemNodeSample } from '@voiceroom/shared/contracts/admin';

export function percent(used: number | null, total: number | null): number | null {
  return used !== null && total ? (used / total) * 100 : null;
}

/** Fewer packets than this in a point give no loss figure: a few seconds of one voice. */
export const MEDIA_MIN_PACKETS = 500;

/** Lost packets over all of them, in percent; null where there were too few to tell. */
function lossShare(lost: number | null, packets: number | null): number | null {
  if (lost === null || packets === null || packets < MEDIA_MIN_PACKETS) return null;
  return (Math.min(lost, packets) / packets) * 100;
}

/** On the way in LiveKit counts what arrived; the lost packets come on top. */
export const lossIn = (sample: SystemNodeSample) =>
  lossShare(sample.sfuLostIn, sample.sfuPacketsIn === null ? null : sample.sfuPacketsIn + (sample.sfuLostIn ?? 0));
/** On the way out the listeners' receivers report what never reached them of all that was sent. */
export const lossOut = (sample: SystemNodeSample) => lossShare(sample.sfuLostOut, sample.sfuPacketsOut);

export function primaryNode(latest: SystemNodeSample | null): SystemNode {
  return { region: 'spb', role: 'primary', resourceScope: 'host', latest };
}

export function worstLoss(sample: SystemNodeSample): number | null {
  const incoming = lossIn(sample);
  const outgoing = lossOut(sample);
  return incoming === null ? outgoing : outgoing === null ? incoming : Math.max(incoming, outgoing);
}

/** The status of a share of a resource: amber from 70%, red from 90%, none while it is not measured. */
export function meterLevel(value: number | null): { warning: boolean; error: boolean } {
  return { warning: value !== null && value >= 70 && value < 90, error: value !== null && value >= 90 };
}
