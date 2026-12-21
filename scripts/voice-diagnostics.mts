import { Value } from 'typebox/value';
import {
  VoiceDiagnosticsQuery,
  VoiceDiagnosticsPreview,
  VoiceDiagnosticsReport
} from '@voiceroom/shared/contracts/voice-diagnostics';

export async function fetchDiagnostics(args: string[], token: string | undefined, send = fetch) {
  const [environment, scope, id, action] = args;
  const query = scope === 'call' ? { callId: id } : scope === 'feedback' ? { feedbackId: id } : {};
  if (
    args.length !== 4 ||
    (environment !== 'dev' && environment !== 'prod') ||
    !Value.Check(VoiceDiagnosticsQuery, query) ||
    (action !== 'preview' && action !== 'download')
  )
    throw new Error('Expected <dev|prod> <call|feedback> <uuid> <preview|download>');
  if (!token || /[\s;,]/.test(token)) throw new Error('Expected the staff session value in VR_STAFF_SESSION');
  const origin = environment === 'dev' ? 'https://admin.dev.voiceroom.ru' : 'https://admin.voiceroom.ru';
  const url = new URL('/api/admin/voice-diagnostics', origin);
  url.searchParams.set(scope === 'call' ? 'callId' : 'feedbackId', String(id));
  if (action === 'preview') url.searchParams.set('preview', 'true');
  const response = await send(url, {
    headers: { Cookie: '__Host-vr_staff=' + token, Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`Report unavailable (HTTP ${String(response.status)})`);
  const result: unknown = await response.json();
  if (!Value.Check(action === 'preview' ? VoiceDiagnosticsPreview : VoiceDiagnosticsReport, result))
    throw new Error('Unexpected report format');
  return result;
}

if (import.meta.main) {
  try {
    const report = await fetchDiagnostics(process.argv.slice(2), process.env.VR_STAFF_SESSION);
    process.stdout.write(JSON.stringify(report) + '\n');
  } catch (error) {
    console.error(error instanceof Error && error.constructor === Error ? error.message : 'Could not retrieve report');
    process.exitCode = 1;
  }
}
