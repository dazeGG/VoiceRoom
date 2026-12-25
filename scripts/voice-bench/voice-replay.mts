// Replays speech through exactly known packet patterns between two real peer
// connections and compares what was missing from the listener's playout with
// what the old voice verdict and the shadow policy said. No Docker, no root.
//
//   node scripts/voice-bench/voice-replay.mts --out <dir> [--speech speech.wav]
//     [--seeds 3] [--parallel 4] [--only clean,hole-1x300] [--analyze-only]
//
// Usage and limits: docs/testing/voice-bench.md.

import { spawnSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { chromium, type Browser } from '@playwright/test';
import { isRecord } from '@voiceroom/shared/guards';
import { alignSpeech, features, speechSlots, waveformMatch } from './replay/align.mts';
import { capture, type Capture } from './replay/browser.mts';
import { analyzeRun, markdown, summarizeScenario, timeline, type RunResult } from './replay/report.mts';
import { buildSchedule, SCENARIOS, type Schedule } from './replay/schedule.mts';
import { decodeWav, encodeWav, SAMPLE_RATE } from './replay/wav.mts';
import { shuffled } from './trials.mts';

const SPEECH_SECONDS = 55;
const CLIP_SECONDS = 14;

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: join(tmpdir(), 'voiceroom-replay-bench') },
    speech: { type: 'string' },
    seeds: { type: 'string', default: '3' },
    parallel: { type: 'string', default: '4' },
    only: { type: 'string' },
    'analyze-only': { type: 'boolean', default: false }
  }
});
const out = resolve(values.out);
const runsDir = join(out, 'runs');
const names = values.only ? values.only.split(',') : Object.keys(SCENARIOS);
const unknown = names.filter((name) => !(name in SCENARIOS));
if (unknown.length) throw new Error(`unknown scenarios: ${unknown.join(', ')}`);
const seeds = Array.from({ length: Number(values.seeds) }, (_, i) => i + 1);
mkdirSync(runsDir, { recursive: true });

const SENTENCES = {
  ru: [
    'Привет, меня хорошо слышно? Давай обсудим, что мы успели сделать за прошлую неделю.',
    'Сначала я посмотрел на отчёты о качестве связи и заметил несколько странных совпадений.',
    'Иногда индикатор горит красным, хотя собеседника слышно просто прекрасно.',
    'А бывает наоборот: слова уже пропадают, но значок всё ещё остаётся зелёным.',
    'Поэтому мы записываем одну и ту же речь и портим её строго известным образом.',
    'Двадцать семь, тридцать четыре, сорок восемь, пятьдесят шесть, шестьдесят девять.',
    'Потом сравниваем то, что действительно пропало, с тем, что показала программа.',
    'Если всё получится, предупреждение будет появляться вовремя и быстро исчезать.',
    'Широкая электрификация южных губерний даст мощный толчок подъёму сельского хозяйства.',
    'Съешь же ещё этих мягких французских булок да выпей чаю, пока он не остыл.'
  ],
  en: [
    'Hello, can you hear me well? Let us talk about what we managed to do last week.',
    'First I looked at the call quality reports and noticed a few strange coincidences.',
    'Sometimes the indicator turns red although the other person sounds perfectly fine.',
    'And sometimes words already disappear while the icon still stays green.',
    'So we record the same speech and damage it in exactly known ways.',
    'Twenty seven, thirty four, forty eight, fifty six, sixty nine.',
    'Then we compare what was really lost with what the program showed.',
    'If it works, the warning will appear in time and go away quickly.',
    'The quick brown fox jumps over the lazy dog near the bank of the river.',
    'She sells sea shells by the sea shore, and the shells are surely sea shells.'
  ]
};

/** Windows SAPI: a Russian voice when one is installed, else the default English one. */
function sapiSpeech(path: string): string {
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    "$ru = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq 'ru-RU' } | Select-Object -First 1",
    '$text = if ($ru) { $s.SelectVoice($ru.VoiceInfo.Name); [IO.File]::ReadAllText($env:BENCH_RU) } else { [IO.File]::ReadAllText($env:BENCH_EN) }',
    '$s.SetOutputToWaveFile($env:BENCH_WAV)',
    '$s.Speak($text)',
    'Write-Output $s.Voice.Name',
    '$s.Dispose()'
  ].join('; ');
  const ru = join(out, 'text-ru.txt');
  const en = join(out, 'text-en.txt');
  writeFileSync(ru, SENTENCES.ru.join(' '));
  writeFileSync(en, SENTENCES.en.join(' '));
  const result = spawnSync('powershell', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, BENCH_WAV: path, BENCH_RU: ru, BENCH_EN: en }
  });
  if (result.status !== 0) throw new Error(`speech synthesis failed (pass --speech): ${result.stderr}`);
  return `Windows SAPI ${result.stdout.trim()}`;
}

/**
 * The speech every run plays: 48 kHz mono, starting on the first sound, exactly
 * SPEECH_SECONDS long, repeating with a 0.8 s pause if the file is shorter.
 */
async function prepareSpeech(browser: Browser, file: string): Promise<Int16Array> {
  const page = await browser.newPage();
  const base64 = await page.evaluate(
    async ([input, seconds]) => {
      const bytes = Uint8Array.from(atob(input), (c) => c.charCodeAt(0));
      const context = new OfflineAudioContext(1, 1, 48_000);
      const decoded = await context.decodeAudioData(bytes.buffer);
      const data = decoded.getChannelData(0);
      const start = Math.max(
        0,
        data.findIndex((v) => Math.abs(v) > 0.02)
      );
      const voice = data.subarray(start);
      const pcm = new Int16Array(seconds * 48_000);
      // A short loud tone first: the relay finds the start of the speech by its
      // first voiced packet, and a soft first sound would come a few late.
      for (let i = 0; i < 4800; i++) pcm[i] = Math.round(Math.sin((2 * Math.PI * 700 * i) / 48_000) * 12_000);
      for (let at = 14_400; at < pcm.length; at += voice.length + 38_400)
        for (let i = 0; i < voice.length && at + i < pcm.length; i++)
          pcm[at + i] = Math.max(-32768, Math.min(32767, Math.round((voice[i] ?? 0) * 32768)));
      const output = new Uint8Array(pcm.buffer);
      let binary = '';
      for (let i = 0; i < output.length; i += 32_768) binary += String.fromCharCode(...output.subarray(i, i + 32_768));
      return btoa(binary);
    },
    [readFileSync(file).toString('base64'), SPEECH_SECONDS] as const
  );
  await page.close();
  const raw = Buffer.from(base64, 'base64');
  return new Int16Array(raw.buffer, raw.byteOffset, raw.length / 2).slice();
}

/** The first non-loopback IPv4 address Chrome offers as a candidate; the relay stays on this machine. */
async function candidateAddress(browser: Browser): Promise<string> {
  const page = await browser.newPage();
  const address = await page.evaluate(async () => {
    const connection = new RTCPeerConnection();
    connection.createDataChannel('probe');
    await connection.setLocalDescription();
    await new Promise<void>((done) => {
      const check = () => connection.iceGatheringState === 'complete' && done();
      connection.addEventListener('icegatheringstatechange', check);
      check();
    });
    return /a=candidate:\S+ 1 udp \d+ (\d+\.\d+\.\d+\.\d+) /i.exec(connection.localDescription?.sdp ?? '')?.[1];
  });
  await page.close();
  if (!address) throw new Error('Chrome offered no IPv4 candidate');
  return address;
}

type Stored = Omit<Capture, 'recording'> & { schedule: Schedule };
const isStored = (value: unknown): value is Stored =>
  isRecord(value) && Array.isArray(value.samples) && Array.isArray(value.packets) && isRecord(value.schedule);
const runName = (scenario: string, seed: number) => `${scenario}-s${seed}`;

async function record(): Promise<void> {
  const browser = await chromium.launch({
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding'
    ]
  });
  try {
    const source = join(out, 'source.wav');
    let voice = 'file given with --speech';
    let input = values.speech;
    if (!input) {
      input = join(out, 'speech-input.wav');
      voice = sapiSpeech(input);
    }
    const speech = await prepareSpeech(browser, input);
    writeFileSync(source, encodeWav(speech));
    const slots = speechSlots(features(speech));
    const address = await candidateAddress(browser);
    writeFileSync(join(out, 'speech.json'), JSON.stringify({ voice, input, address, chromium: browser.version() }));
    const queue = seeds.flatMap((seed) => names.map((name) => ({ name, seed })));
    let done = 0;
    const total = queue.length;
    const worker = async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        const scenario = SCENARIOS[job.name];
        if (!scenario) continue;
        const schedule = buildSchedule(scenario, slots, job.seed);
        const context = await browser.newContext();
        try {
          const { recording, ...rest } = await capture(context, encodeWav(speech), schedule, address);
          const base = join(runsDir, runName(job.name, job.seed));
          writeFileSync(`${base}.wav`, encodeWav(recording));
          writeFileSync(`${base}.json.gz`, gzipSync(JSON.stringify({ ...rest, schedule } satisfies Stored)));
        } finally {
          await context.close();
        }
        console.log(`${++done}/${total} ${job.name} seed ${job.seed}`);
      }
    };
    await Promise.all(Array.from({ length: Number(values.parallel) }, worker));
  } finally {
    await browser.close();
  }
}

/** Above the worst of nearly every frame of a clean run, within sane bounds. */
function calibrate(distances: number[]): number {
  const sorted = [...distances].sort((a, b) => a - b);
  const p999 = sorted[Math.floor(sorted.length * 0.999)] ?? 0;
  return Math.round(Math.min(14, Math.max(7, p999 + 1)) * 10) / 10;
}

function analyze(): void {
  const sourceSamples = decodeWav(readFileSync(join(out, 'source.wav')));
  const source = features(sourceSamples);
  const slots = speechSlots(source);
  const recordingOf = (name: string) => decodeWav(readFileSync(join(runsDir, `${name}.wav`)));
  const stored = (name: string): Stored => {
    const value: unknown = JSON.parse(gunzipSync(readFileSync(join(runsDir, `${name}.json.gz`))).toString());
    if (!isStored(value)) throw new Error(`${name} is not a stored run; record it again`);
    return value;
  };
  const have = (name: string, seed: number) => existsSync(join(runsDir, `${runName(name, seed)}.json.gz`));

  // Clean runs say how close to the source this codec and jitter buffer get.
  const calibration: number[] = [];
  let clean: Float32Array | undefined;
  for (const seed of seeds.filter((seed) => have('clean', seed))) {
    const recording = recordingOf(runName('clean', seed));
    const aligned = alignSpeech(source, features(recording));
    calibration.push(...aligned.distances);
    const match = waveformMatch(sourceSamples, recording, aligned.path);
    clean = clean ? clean.map((value, i) => Math.min(value, match[i] ?? -1)) : match;
  }
  if (!clean) throw new Error('the clean scenario is needed to calibrate the hole detector');
  const thresholdDb = calibrate(calibration);

  const results: RunResult[] = [];
  let negotiated: Capture['negotiated'] | undefined;
  const sent: Record<string, number> = {};
  for (const name of names)
    for (const seed of seeds) {
      if (!have(name, seed)) continue;
      const run = stored(runName(name, seed));
      negotiated ??= run.negotiated;
      if (name === 'clean')
        for (const packet of run.packets) {
          const key = `PT ${packet.payloadType}${packet.bytes <= 40 ? ' (comfort)' : ''}`;
          sent[key] = (sent[key] ?? 0) + 1;
        }
      const recording = recordingOf(runName(name, seed));
      results.push(
        analyzeRun({ scenario: name, seed, ...run }, source, features(recording), slots, thresholdDb, {
          source: sourceSamples,
          recording,
          clean
        })
      );
      console.log(`analyzed ${runName(name, seed)}`);
    }
  const scenarios = names
    .filter((name) => results.some((r) => r.scenario === name))
    .map((name) => summarizeScenario(results.filter((r) => r.scenario === name)));
  const info: unknown = JSON.parse(readFileSync(join(out, 'speech.json'), 'utf8'));
  const said = (key: string) => {
    const value: unknown = isRecord(info) ? info[key] : undefined;
    return typeof value === 'string' ? value : '';
  };
  const meta = {
    voice: said('voice'),
    chromium: said('chromium'),
    'negotiated codec': negotiated?.codec ?? '',
    'opus fmtp': negotiated?.opusFmtp ?? '',
    'red fmtp': negotiated?.redFmtp ?? '',
    'audio NACK': String(negotiated?.nack),
    'RTP packets sent after speech start, clean runs': JSON.stringify(sent),
    'hole detector threshold, dB': thresholdDb,
    seeds: seeds.length,
    'poll phases': 6
  };
  writeFileSync(join(out, 'results.json'), JSON.stringify({ meta, scenarios, runs: results }, null, 1));
  writeFileSync(join(out, 'summary.md'), markdown(scenarios, meta));
  writeFileSync(
    join(out, 'timelines.md'),
    results
      .filter((r) => r.seed === seeds[0])
      .map((r) => timeline(r, SPEECH_SECONDS + 2))
      .join('\n')
  );
  clips(results.filter((r) => r.seed === seeds[0]));
  console.log(`Results: ${out}`);
}

/** One excerpt per scenario under a shuffled neutral name; the key is written apart. */
function clips(results: RunResult[]): void {
  const clipDir = join(out, 'clips');
  const keyDir = join(out, 'key');
  mkdirSync(clipDir, { recursive: true });
  mkdirSync(keyDir, { recursive: true });
  const key = shuffled(results, () => randomInt(1 << 30) / (1 << 30)).map((run, i) => {
    const samples = decodeWav(readFileSync(join(runsDir, `${runName(run.scenario, run.seed)}.wav`)));
    const firstMs = run.damage[0]?.fromMs ?? 19_000;
    const fromMs = Math.max(0, Math.min(firstMs - 4000, SPEECH_SECONDS * 1000 - CLIP_SECONDS * 1000));
    const from = (fromMs * SAMPLE_RATE) / 1000;
    const clip = `clip-${String(i + 1).padStart(2, '0')}.wav`;
    writeFileSync(join(clipDir, clip), encodeWav(samples.slice(from, from + CLIP_SECONDS * SAMPLE_RATE)));
    return { clip, scenario: run.scenario, seed: run.seed, fromMs };
  });
  writeFileSync(join(keyDir, 'clips-key.json'), JSON.stringify(key, null, 2));
}

if (!values['analyze-only']) await record();
analyze();
