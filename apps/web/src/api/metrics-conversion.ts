import { MetricsIntake } from '@voiceroom/shared/contracts/metrics';
import { Done } from '@voiceroom/shared/contracts/http';
import { guestBrowserId } from '../entities/room/guest-id';
import { api } from './client';

export function reportConversion(input: MetricsIntake): void {
  const guestId = guestBrowserId();
  void api
    .post(
      '/api/metrics/conversion',
      Done,
      { ...input, ...(guestId && { guestId }) },
      {
        bodySchema: MetricsIntake,
        referrerPolicy: 'no-referrer'
      }
    )
    .catch(() => {});
}
