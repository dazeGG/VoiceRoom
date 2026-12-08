import type { SiteAnalyticsIntake } from '@voiceroom/shared/contracts/metrics';

export function createSiteCollection({
  endpoint,
  origin,
  website
}: {
  endpoint: string;
  origin: string;
  website: string;
}) {
  if (!endpoint || !origin || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(website)) return null;
  const hostname = new URL(origin).hostname;
  return async (event: SiteAnalyticsIntake): Promise<boolean> => {
    try {
      const response = await fetch(new URL('/api/send', endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(1500),
        redirect: 'error',
        body: JSON.stringify({
          type: 'event',
          payload: {
            website,
            hostname,
            url: event.page,
            tag: event.source,
            name: event.event === 'pageview' ? undefined : event.event,
            salt: event.visit,
            ip: '127.0.0.1',
            userAgent: 'VoiceRoom Analytics',
            browser: '',
            os: '',
            device: ''
          }
        })
      });
      if (!response.ok) {
        await response.body?.cancel();
        return false;
      }
      const result: unknown = await response.json();
      return !!result && typeof result === 'object' && 'visitId' in result && typeof result.visitId === 'string';
    } catch {
      return false;
    }
  };
}
