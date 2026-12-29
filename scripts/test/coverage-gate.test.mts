import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import pg from 'pg';
import policy from '../../config/coverage/release-250-thresholds.json' with { type: 'json' };

import {
  checkCoverage as enforceCoverage,
  collectV8Coverage,
  type CoverageSummary,
  type CoverageThresholds
} from '../coverage/check-release-250-coverage.mts';
import { CI_BUNDLES, laneInventory, mergeG08Bundles } from '../coverage/run-g08.mts';
import { createTestDatabase } from '../../apps/api/test/db-harness.ts';
import { runMigrations } from '../../apps/api/src/lib/migrate.ts';
import { createRoomStore } from '../../apps/api/src/app/room-store.ts';
import { createGateCredentialSigner } from '../../apps/api/src/domains/admission/gate-credential-signer.ts';
import {
  createLiveKitAuthGateService,
  extractCredential
} from '../../apps/api/src/domains/admission/livekit-auth-gate.service.ts';
import type { GateRoomStore } from '../../apps/api/src/domains/admission/credential-boundary.service.ts';
import { normalizeGatePrincipal } from '../../apps/api/src/domains/admission/gate-credential.repository.ts';
import { publicLobbyRoom, publicPeer } from '../../apps/api/src/domains/rooms/room-views.ts';
import { createRoomRealtimeRuntime, type RuntimeRoomStore } from '../../apps/api/src/realtime/room-runtime.ts';
import { createConnectionRegistry } from '../../apps/api/src/realtime/registry.ts';
import type { PresenceRoom } from '../../apps/api/src/realtime/runtime-types.ts';
import { UserFacingError } from '@voiceroom/call/engine/core/utils';
import { formatJoinError, LiveKitTransportError } from '@voiceroom/call/engine/room/join-error';
import { isRecord } from '@voiceroom/shared/guards';
import type {
  AccountSession,
  AppPromptSeen,
  FeedbackCardHidden,
  DeletionPreview,
  DeletionRoom,
  DeletionScheduled,
  LoginAlert,
  LoginAlertResolved,
  LoginAlerts,
  Me,
  Recovered,
  RecoveryCodesGenerated,
  RecoveryCodesStatus,
  ReminderSnoozed,
  Security,
  SelfUser,
  Sessions,
  SessionsRevoked,
  SignedIn,
  WhatsNewAnswer
} from '@voiceroom/shared/contracts/account';
import type { Done } from '@voiceroom/shared/contracts/http';
import type { LobbyRoom, RoomCard, RoomList, RoomUnbookmarked } from '@voiceroom/shared/contracts/rooms';

const require = createRequire(import.meta.url);
const SILENT_LOGGER = { log() {}, info() {}, warn() {}, error() {} };
const SECRET = 'g08-test-livekit-gate-secret-at-least-32-bytes';
const ADMISSION_INTERNAL_COVERAGE_SCRIPT = String.raw`
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const { pathToFileURL } = require("node:url");
  const { stripTypeScriptTypes } = require("node:module");
  function executeFunction(filePath, functionName, setup, proof) {
    const absolute = path.resolve(filePath);
    // Strip mode blanks the types in place, so offsets (and coverage) still map to the file.
    const fileSource = fs.readFileSync(absolute, "utf8");
    const originalSource = absolute.endsWith(".ts") ? stripTypeScriptTypes(fileSource, { mode: "strip" }) : fileSource;
    const start = originalSource.indexOf("function " + functionName + "(");
    const end = originalSource.indexOf("\n}\n", start) + 2;
    if (start < 0 || end < 2) throw new Error("Unable to extract " + functionName);
    const source = " ".repeat(start) + originalSource.slice(start, end) + "\n" + setup + "\n" + proof + "\n";
    vm.runInThisContext(source, { filename: pathToFileURL(absolute).href });
  }
  executeFunction("apps/api/src/domains/admission/gate-credential-signer.ts", "signPayload", "const crypto = require('node:crypto');", "signPayload('', '');");
  executeFunction("apps/api/src/domains/admission/gate-credential-signer.ts", "parseBase64urlJson", "", "try { parseBase64urlJson(''); } catch {}");
  executeFunction("apps/api/src/domains/admission/livekit-auth-gate.service.ts", "buildUpstreamUpgradeRequest", "const DEFAULT_GATE_PATH = '/api/livekit-gate';", "buildUpstreamUpgradeRequest({ request: { headers: {} }, strippedPath: '', upstream: new URL('ws://livekit.example') });");
`;
const SERVER_INTERNAL_COVERAGE_SCRIPT = String.raw`
  (async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const { pathToFileURL } = require("node:url");
  const absolute = path.resolve("apps/api/src/server.ts");
  const originalSource = fs.readFileSync(absolute, "utf8");
  function extract(functionName) {
    const asyncStart = originalSource.indexOf("async function " + functionName + "(");
    const start = asyncStart >= 0 ? asyncStart : originalSource.indexOf("function " + functionName + "(");
    const end = originalSource.indexOf("\n}", start) + 2;
    if (start < 0 || end < 2) throw new Error("Unable to extract " + functionName);
    return " ".repeat(start) + originalSource.slice(start, end);
  }
  async function run(functionName, sandbox, proof) {
    sandbox.globalThis = sandbox;
    vm.runInNewContext(extract(functionName) + "\n" + proof, sandbox, { filename: pathToFileURL(absolute).href });
    await sandbox.done;
  }
  // LiveKit admission moved to domains/admission (admission.service.ts); its
  // branches are covered by apps/api/test/admission/unit/admission-service.test.ts.
  // Room moderation (kick, server mute, ban) and peer eviction moved to
  // domains/rooms; apps/api/test/rooms/unit/rooms-domain.test.ts covers them.
  // attachPresence moved to realtime/room-presence.ts (apps/api/test/realtime/unit/room-presence.test.ts).
  // getLiveKitConnectSources moved to platform/http/security-headers.ts (apps/api/test/platform/unit/http-platform.test.ts).
  })().catch((error) => { console.error(error); process.exitCode = 1; });
`;

/** The refusal code of a signer verification or gate decision; 'ok' when it passed. */
function codeOf(result: { ok: true } | { ok: false; code: string }): string {
  return result.ok ? 'ok' : result.code;
}

function checkCoverage(options: Parameters<typeof enforceCoverage>[0]) {
  return enforceCoverage({
    ...options,
    ...(options.baseThresholds || options.baseThresholdsAbsent !== undefined ? {} : { baseThresholdsAbsent: true })
  });
}

function thresholdFixture(overrides: Partial<CoverageThresholds> = {}): CoverageThresholds {
  return {
    schemaVersion: 1,
    release: '2.5.0',
    branchMetric: 'node-v8-branch',
    baselinePolicy: {
      mode: 'protected-base-ratchet',
      initialAdoption: {
        baseConfigAbsent: true,
        reason: 'Initial G08 adoption on a base without coverage configuration.'
      }
    },
    baseline: {
      artifact: 'coverage/release-250-summary.json',
      measuredAt: '2026-07-20T00:00:00.000Z',
      total: { lines: 80, branches: 70 }
    },
    changedBusinessCode: { line: 90, branch: 85 },
    strictBranchMinimum: 95,
    strictBranchPaths: [],
    strictBranchGroups: [
      {
        name: 'auth-admission',
        enforcement: 'on-changed',
        paths: ['apps/api/src/domains/admission/gate-credential-signer.js'],
        pathPatterns: ['apps/api/src/domains/admission/']
      },
      {
        name: 'media',
        enforcement: 'on-changed',
        paths: [],
        pathPatterns: ['packages/call/src/engine/media/']
      }
    ],
    businessPathPatterns: ['apps/api/src/', 'apps/web/src/', 'packages/shared/src/', 'packages/call/src/'],
    ignoredPathPatterns: ['/test/', '/migrations/', '.d.ts'],
    ...overrides
  };
}

const thresholds = thresholdFixture();
const greenSummary: CoverageSummary = {
  schemaVersion: 1,
  release: '2.5.0',
  meta: { measured: true, engine: 'node-v8-coverage', branchMetric: 'node-v8-branch' },
  total: { lines: { pct: 82 }, branches: { pct: 72 } },
  files: {
    'apps/api/src/domains/admission/gate-credential-signer.js': { lines: { pct: 100 }, branches: { pct: 100 } },
    'apps/web/src/api/client.ts': { lines: { pct: 91 }, branches: { pct: 86 } }
  }
};

const v1 = thresholdFixture({
  // The protected base is independent of the candidate's classification.
  businessPathPatterns: [
    'apps/api/src/domains/admission/',
    'apps/api/src/domains/media/attachment.repository.ts',
    'apps/api/src/domains/media/media-job.repository.ts',
    'apps/web/src/api/auth.ts',
    'packages/call/src/engine/media/screen-receiver-demand.ts'
  ],
  ignoredPathPatterns: policy.ignoredPathPatterns,
  strictBranchGroups: policy.strictBranchGroups,
  baseline: { ...policy.baseline, total: { lines: 9.17, branches: 53.9 } }
});

test('G08 v1 -> v2 retires only the two stale floors; v2 remains protected on subsequent PRs', () => {
  const run = (current: CoverageThresholds, base: CoverageThresholds) =>
    enforceCoverage({
      coverageSummary: { ...greenSummary, schemaVersion: 2, total: { lines: 1, branches: 1 } },
      thresholds: current,
      baseThresholds: base
    });
  assert.throws(
    () => enforceCoverage({ thresholds: policy, baseThresholds: v1, coverageSummary: greenSummary }),
    /freshly collected v2/
  );
  for (const base of [v1, policy]) {
    assert.equal(run(policy, base).ratchetMode, 'protected-base-ratchet');
    for (const edit of [
      { changedBusinessCode: { ...policy.changedBusinessCode, line: 89 } },
      { changedBusinessCode: { ...policy.changedBusinessCode, branch: 84 } },
      { strictBranchMinimum: 94 },
      { businessPathPatterns: policy.businessPathPatterns.filter((p) => p !== 'apps/web/src/api/auth.ts') },
      // Still in the broad API pool, but no longer individually enforced.
      { businessPathPatterns: policy.businessPathPatterns.filter((p) => p !== 'apps/api/src/domains/admission/') },
      { pooledBusinessCode: { ...policy.pooledBusinessCode, line: 89 } },
      { pooledBusinessCode: { ...policy.pooledBusinessCode, branch: 84 } },
      {
        pooledBusinessCode: {
          ...policy.pooledBusinessCode,
          pathPatterns: policy.pooledBusinessCode.pathPatterns.filter((p) => p !== 'apps/api/src/')
        }
      },
      { ignoredPathPatterns: [...policy.ignoredPathPatterns, 'apps/api/src/lib/'] },
      { strictBranchGroups: policy.strictBranchGroups.slice(1) }
    ])
      assert.throws(() => run({ ...policy, ...edit }, base), /protected base|protected-base|must measure/i);
  }
  assert.throws(
    () => run(policy, { ...v1, baseline: { ...v1.baseline, total: { lines: 10, branches: 53.9 } } }),
    /unrecognized protected global floors/i
  );
  assert.throws(() => run(v1, policy), /version may not decrease/i);
});

test('G08 measures new API/shared sources, distinguishing uncovered, unloaded and N/A patches', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g08-v2-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name: string, source: string) => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  };
  const api = 'apps/api/src/rooms.mts';
  const unloaded = 'packages/shared/src/never-imported.js';
  const strict = 'apps/api/src/domains/media/media-job.repository.ts';
  const types = Array.from({ length: 9 }, (_, i) => `export type Alias${i} = string;\n`).join('');
  write(api, 'export const loaded = 1;\nexport function uncalled() { return 2; }\n' + types);
  write(unloaded, 'export const never = 3;\n');
  const ordinary = 'apps/api/src/ordinary.ts';
  const decision =
    'export const value = (flag: boolean) => {\n  if (flag) {\n    /* untested case */\n    return 1;\n  }\n  return 0;\n};\nvalue(false);\n';
  write(strict, decision);
  write(ordinary, decision);
  write('apps/api/src/lib/ambient.d.ts', 'declare const foo: string;\n');
  write('packages/shared/src/emoji.ts', 'export const emoji = [];\n');
  const unrelatedRaw = path.join(root, 'unrelated');
  const unrelated = spawnSync(process.execPath, ['-e', 'process.cwd()'], {
    env: { ...process.env, NODE_V8_COVERAGE: unrelatedRaw },
    encoding: 'utf8'
  });
  assert.equal(unrelated.status, 0, unrelated.stderr);
  assert.throws(
    () => collectV8Coverage({ root, v8Dir: unrelatedRaw, thresholds: policy }),
    /no in-scope V8 execution evidence/i
  );
  const raw = path.join(root, 'raw');
  const run = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `await import('./${api}'); await import('./${strict}'); await import('./${ordinary}');`
    ],
    { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_V8_COVERAGE: raw } }
  );
  assert.equal(run.status, 0, run.stderr);
  const summary = collectV8Coverage({ root, v8Dir: raw, thresholds: policy });
  assert.deepEqual(Object.keys(summary.files).sort(), [api, ordinary, strict, unloaded].sort());
  const check = (file: string, line: number) =>
    enforceCoverage({
      thresholds: policy,
      baseThresholds: v1,
      coverageSummary: summary,
      changedFiles: [file],
      changedLineMap: new Map([[file, new Set([line])]])
    });
  assert.throws(() => check(api, 2), /changed line coverage 0\.00% is below 90%/);
  assert.throws(
    () =>
      enforceCoverage({
        thresholds: policy,
        baseThresholds: v1,
        coverageSummary: summary,
        changedFiles: [api],
        changedLineMap: new Map([[api, new Set(Array.from({ length: 10 }, (_, i) => i + 2))]])
      }),
    /changed line coverage 0\.00%/
  );
  assert.equal(summary.files[unloaded]?.loaded, false);
  assert.deepEqual(summary.files[unloaded]?.lines, { covered: 0, total: 1, skipped: 0, pct: 0 });
  assert.throws(() => check(unloaded, 1), /changed line coverage 0\.00% is below 90%/);
  assert.equal(summary.files[api]?.loaded, true);
  assert.deepEqual(summary.files[api]?.branches, { total: 0, covered: 0, skipped: 0, pct: null });
  assert.partialDeepStrictEqual(check(api, 1).patch, [
    { path: api, scope: 'pooled', lines: { covered: 1, total: 1 }, branches: { covered: 0, total: 0, pct: null } }
  ]);
  // Even a fully covered patch does not excuse a regression in the rest of a strict file.
  assert.throws(() => check(strict, 8), /requires 95% node-v8-branch/);
  // A comment inside an unexecuted block is not a changed statement or decision.
  const commentOnly = check(ordinary, 3);
  const empty = { covered: 0, total: 0, pct: null };
  assert.partialDeepStrictEqual(commentOnly.patch, [{ path: ordinary, lines: empty, branches: empty }]);
  assert.partialDeepStrictEqual(commentOnly.pooled, { files: 0, verdict: 'N/A', lines: empty, branches: empty });
});

// Feed the evaluator patch details, not precalculated patch percentages. Keep an
// unchanged, uncovered line/block in every loaded file: neither belongs in the pool.
type PatchFixture = {
  path: string;
  lines: [covered: number, total: number];
  blocks: [covered: number, total: number];
  loaded?: false;
};

function reviewPatch(entries: PatchFixture[]) {
  const changedLineMap = new Map<string, Set<number>>();
  const files: CoverageSummary['files'] = {};
  for (const {
    path,
    lines: [lineHits, lineCount],
    blocks: [blockHits, blockCount],
    loaded = true
  } of entries) {
    const lines = Array.from({ length: lineCount }, (_, i) => ({ line: i + 1, covered: i < lineHits }));
    const branches = Array.from({ length: blockCount }, (_, i) => ({
      startLine: 1,
      endLine: 1,
      covered: i < blockHits
    }));
    changedLineMap.set(path, new Set(lines.map((entry) => entry.line)));
    if (loaded) {
      lines.push({ line: lineCount + 1, covered: false });
      branches.push({ startLine: lineCount + 1, endLine: lineCount + 1, covered: false });
    }
    files[path] = {
      loaded,
      lines: lines.length ? (100 * lineHits) / lines.length : { total: 0, covered: 0, pct: null },
      branches: branches.length ? (100 * blockHits) / branches.length : { total: 0, covered: 0, pct: null },
      details: { lines, branches }
    };
  }
  return enforceCoverage({
    coverageSummary: { ...greenSummary, schemaVersion: 2, files },
    thresholds: policy,
    baseThresholds: v1,
    changedFiles: [...changedLineMap.keys()],
    changedLineMap
  });
}

const sharedPatch = 'packages/shared/src/strong.ts';
const admissionMts = 'apps/api/src/domains/admission/v2-only.mts';

test('G08 pools raw changed counts across API and shared, and lists even passing patches worst first', () => {
  const emptyPath = 'packages/shared/src/types.ts';
  const protectedPath = 'apps/web/src/api/auth.ts';
  const report = reviewPatch([
    { path: emptyPath, lines: [0, 0], blocks: [0, 0], loaded: false },
    { path: protectedPath, lines: [3, 3], blocks: [3, 3] },
    { path: sharedPatch, lines: [18, 18], blocks: [16, 17] },
    // This extension was not measured by v1, despite the admission prefix.
    { path: admissionMts, lines: [0, 2], blocks: [1, 3] }
  ]);
  assert.partialDeepStrictEqual(report.pooled, {
    files: 2,
    verdict: 'pass',
    lines: { covered: 18, total: 20, pct: 90 },
    branches: { covered: 17, total: 20, pct: 85 }
  });
  assert.deepEqual(
    report.patch.map(({ path }) => path),
    [admissionMts, sharedPatch, protectedPath, emptyPath]
  );
  assert.partialDeepStrictEqual(report.patch, [
    { path: admissionMts, scope: 'pooled', lines: { covered: 0, total: 2 }, branches: { covered: 1, total: 3 } },
    { path: sharedPatch, scope: 'pooled', lines: { covered: 18, total: 18 }, branches: { covered: 16, total: 17 } },
    { path: protectedPath, scope: 'per-file', lines: { covered: 3, total: 3 }, branches: { covered: 3, total: 3 } },
    {
      path: emptyPath,
      scope: 'pooled',
      lines: { covered: 0, total: 0, pct: null },
      branches: { covered: 0, total: 0, pct: null }
    }
  ]);
});

test('G08 rejects a mostly uncovered pool regardless of abundant covered changes to protected files', () => {
  assert.throws(
    () =>
      reviewPatch([
        { path: sharedPatch, lines: [1, 4], blocks: [1, 4] },
        { path: 'apps/web/src/api/auth.ts', lines: [99, 99], blocks: [99, 99] }
      ]),
    /changed line coverage 25\.00% is below 90%/
  );
  assert.throws(
    () => reviewPatch([{ path: sharedPatch, lines: [4, 4], blocks: [1, 4] }]),
    /node-v8-branch coverage 25\.00% is below 85%/
  );
});

test('G08 a rounded pool percentage cannot pass a shortfall in measured counts', () => {
  // 18,000 / 20,001 displays as 90.00%, but is strictly below nine tenths.
  assert.throws(
    () => reviewPatch([{ path: sharedPatch, lines: [18_000, 20_001], blocks: [0, 0] }]),
    (error: unknown) => {
      assert.ok(error instanceof Error && 'report' in error);
      assert.partialDeepStrictEqual(error.report, {
        pooled: { verdict: 'fail', lines: { covered: 18_000, total: 20_001 } }
      });
      return true;
    }
  );
});

test('G08 an unloaded source contributes its uncovered changed lines, with unknown blocks', () => {
  const loaded: PatchFixture = { path: sharedPatch, lines: [9, 9], blocks: [1, 1] };
  const missing = 'apps/api/src/never-loaded.ts';
  assert.partialDeepStrictEqual(reviewPatch([loaded]).pooled, { lines: { covered: 9, total: 9 } });
  assert.throws(
    () => reviewPatch([loaded, { path: missing, lines: [0, 2], blocks: [0, 0], loaded: false }]),
    (error: unknown) => {
      assert.ok(error instanceof Error && 'report' in error);
      assert.match(error.message, /changed line coverage 81\.82% is below 90%/);
      assert.partialDeepStrictEqual(error.report, {
        pooled: { files: 2, verdict: 'fail', lines: { covered: 9, total: 11 }, branches: { covered: 1, total: 1 } },
        patch: [
          {
            path: missing,
            loaded: false,
            lines: { covered: 0, total: 2 },
            branches: { covered: 0, total: 0, pct: null }
          },
          { path: sharedPatch, loaded: true, lines: { covered: 9, total: 9 }, branches: { covered: 1, total: 1 } }
        ]
      });
      return true;
    }
  );
});

test('G08 neither a protected per-file miss nor a strict whole-file regression can hide in a passing pool', () => {
  const strong: PatchFixture = { path: sharedPatch, lines: [100, 100], blocks: [100, 100] };
  assert.throws(
    () => reviewPatch([strong, { path: 'apps/api/src/domains/admission/legacy.ts', lines: [1, 2], blocks: [1, 1] }]),
    /legacy\.ts changed line coverage 50\.00%/
  );
  // The patch covers every changed block, but the unchanged untested block
  // leaves the strict member at 18/19 (<95%) for the whole file.
  assert.throws(
    () =>
      reviewPatch([
        strong,
        { path: 'apps/api/src/domains/media/attachment.repository.ts', lines: [1, 1], blocks: [18, 18] }
      ]),
    /requires 95% node-v8-branch/
  );
});

test('G08-A01 accepts measured coverage and explicit initial adoption', () => {
  const result = checkCoverage({
    coverageSummary: greenSummary,
    thresholds,
    changedFiles: ['apps/api/src/domains/admission/gate-credential-signer.js'],
    baseThresholdsAbsent: true
  });
  assert.equal(result.ratchetMode, 'explicit-initial-adoption');
  assert.equal(result.checkedChangedFiles, 1);
  assert.equal(result.strictBranchPaths, 1);
  assert.match(result.coverageDigest, /^sha256:[a-f0-9]{64}$/);
});

test('G08-A02 protected-base ratchet rejects a lowered PR baseline', () => {
  const baseThresholds = thresholdFixture({
    baseline: { ...thresholds.baseline, total: { lines: 81, branches: 71 } }
  });
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: greenSummary,
        thresholds,
        baseThresholds
      }),
    /configured line baseline decreased from protected base/i
  );
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: greenSummary,
        thresholds: thresholdFixture({ baseline: { ...thresholds.baseline, total: { lines: 81, branches: 70 } } }),
        baseThresholds
      }),
    /node-v8-branch baseline decreased from protected base/i
  );

  const ratcheted = checkCoverage({
    coverageSummary: greenSummary,
    thresholds: thresholdFixture({ baseline: { ...thresholds.baseline, total: { lines: 81, branches: 71 } } }),
    baseThresholds
  });
  assert.equal(ratcheted.ratchetMode, 'protected-base-ratchet');
});

test('G08-A03 initial adoption fails closed without explicit metadata', () => {
  const invalid = thresholdFixture({
    baselinePolicy: { mode: 'protected-base-ratchet', initialAdoption: { baseConfigAbsent: false, reason: '' } }
  });
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: greenSummary,
        thresholds: invalid,
        baseThresholdsAbsent: true
      }),
    /initial coverage baseline adoption requires explicit/i
  );
});

test('G08-A03b enforcement rejects missing or ambiguous trust modes', () => {
  assert.throws(
    () => enforceCoverage({ coverageSummary: greenSummary, thresholds }),
    /requires exactly one trust mode/i
  );
  assert.throws(
    () =>
      enforceCoverage({
        coverageSummary: greenSummary,
        thresholds,
        baseThresholds: thresholds,
        baseThresholdsAbsent: true
      }),
    /requires exactly one trust mode/i
  );
});

test('G08-A03c protected-base policy ratchet rejects every gate weakening', () => {
  const base = thresholdFixture({
    strictBranchPaths: ['apps/api/src/platform/cursor-codec.js']
  });
  const reject = (current: CoverageThresholds, message: RegExp) =>
    assert.throws(
      () =>
        enforceCoverage({
          coverageSummary: greenSummary,
          thresholds: current,
          baseThresholds: base
        }),
      message
    );

  reject(thresholdFixture({ ...base, changedBusinessCode: { line: 89, branch: 85 } }), /changedBusinessCode\.line/i);
  reject(thresholdFixture({ ...base, changedBusinessCode: { line: 90, branch: 84 } }), /changedBusinessCode\.branch/i);
  reject(thresholdFixture({ ...base, strictBranchMinimum: 94 }), /strictBranchMinimum/i);
  reject(
    thresholdFixture({ ...base, businessPathPatterns: ['apps/api/src/', 'packages/shared/src/'] }),
    /businessPathPatterns/i
  );
  reject(
    thresholdFixture({ ...base, ignoredPathPatterns: [...base.ignoredPathPatterns, '/generated/'] }),
    /may not add protected-base exclusions/i
  );
  reject(thresholdFixture({ ...base, strictBranchPaths: [] }), /strictBranchPaths/i);
  reject(
    thresholdFixture({ ...base, strictBranchGroups: base.strictBranchGroups.slice(0, 1) }),
    /strict branch group removed/i
  );
  reject(
    thresholdFixture({
      ...base,
      strictBranchGroups: base.strictBranchGroups.map((group) =>
        group.name === 'media' ? { ...group, pathPatterns: [] } : group
      )
    }),
    /media\.pathPatterns/i
  );
});

test('G08-A03d a .js policy entry carries over to its .ts successor only once the .js file is gone', () => {
  const legacy = 'apps/api/src/domains/media/attachment.repository.js';
  const typed = 'apps/api/src/domains/media/attachment.repository.ts';
  const base = thresholdFixture({
    strictBranchPaths: [legacy],
    businessPathPatterns: [...thresholds.businessPathPatterns, legacy]
  });
  const renamed = thresholdFixture({
    strictBranchPaths: [typed],
    businessPathPatterns: [...thresholds.businessPathPatterns, typed]
  });
  const summary = {
    ...greenSummary,
    files: { ...greenSummary.files, [typed]: { lines: { pct: 100 }, branches: { pct: 100 } } }
  };
  const check = (fileExists: (file: string) => boolean) =>
    enforceCoverage({
      coverageSummary: summary,
      thresholds: renamed,
      baseThresholds: base,
      fileExists
    });

  assert.equal(check(() => false).ratchetMode, 'protected-base-ratchet');
  assert.throws(
    () => check(() => true),
    /may not remove or narrow protected-base policy entry: apps\/api\/src\/domains\/media\/attachment\.repository\.js/i
  );
  assert.throws(
    () =>
      enforceCoverage({
        coverageSummary: summary,
        thresholds: thresholdFixture({ strictBranchPaths: [], businessPathPatterns: renamed.businessPathPatterns }),
        baseThresholds: base,
        fileExists: () => false
      }),
    /strictBranchPaths may not remove/i
  );
});

test('G08-A03d2 a layer-named successor (-service.js to .service.ts) carries the entry once the .js file is gone', () => {
  const legacy = 'apps/api/src/domains/media/attachment-repository.js';
  const typed = 'apps/api/src/domains/media/attachment.repository.ts';
  const base = thresholdFixture({
    strictBranchPaths: [legacy],
    businessPathPatterns: [...thresholds.businessPathPatterns, legacy]
  });
  const renamed = thresholdFixture({
    strictBranchPaths: [typed],
    businessPathPatterns: [...thresholds.businessPathPatterns, typed]
  });
  const summary = {
    ...greenSummary,
    files: { ...greenSummary.files, [typed]: { lines: { pct: 100 }, branches: { pct: 100 } } }
  };
  const check = (thresholdsUnderTest: CoverageThresholds, fileExists: (file: string) => boolean) =>
    enforceCoverage({ coverageSummary: summary, thresholds: thresholdsUnderTest, baseThresholds: base, fileExists });

  assert.equal(check(renamed, () => false).ratchetMode, 'protected-base-ratchet');
  assert.throws(
    () => check(renamed, () => true),
    /may not remove or narrow protected-base policy entry: apps\/api\/src\/domains\/media\/attachment-repository\.js/i
  );
  // Only the layer suffix may move behind a dot; another name is a removal.
  const unrelated = 'apps/api/src/domains/media/attachment.policy.ts';
  assert.throws(
    () =>
      check(
        thresholdFixture({
          strictBranchPaths: [unrelated],
          businessPathPatterns: [...thresholds.businessPathPatterns, unrelated]
        }),
        () => false
      ),
    /may not remove or narrow protected-base policy entry/i
  );
});

test('G08-A03d3 a web module moved out of src/lib/ carries its entry once the old file is gone', () => {
  const legacy = 'apps/web/src/lib/features/room/client/media/screen-receiver-demand.ts';
  const moved = 'apps/web/src/features/room/client/media/screen-receiver-demand.ts';
  const base = thresholdFixture({
    strictBranchPaths: [legacy],
    businessPathPatterns: [...thresholds.businessPathPatterns, legacy]
  });
  const relocated = thresholdFixture({
    strictBranchPaths: [moved],
    businessPathPatterns: [...thresholds.businessPathPatterns, moved]
  });
  const summary = {
    ...greenSummary,
    files: { ...greenSummary.files, [moved]: { lines: { pct: 100 }, branches: { pct: 100 } } }
  };
  const check = (thresholdsUnderTest: CoverageThresholds, fileExists: (file: string) => boolean) =>
    enforceCoverage({ coverageSummary: summary, thresholds: thresholdsUnderTest, baseThresholds: base, fileExists });

  assert.equal(check(relocated, () => false).ratchetMode, 'protected-base-ratchet');
  assert.throws(
    () => check(relocated, () => true),
    /may not remove or narrow protected-base policy entry: apps\/web\/src\/lib\/features/i
  );
  // Only the lib/ segment may go; another place is a removal.
  const elsewhere = 'apps/web/src/features/room/screen-receiver-demand.ts';
  assert.throws(
    () =>
      check(
        thresholdFixture({
          strictBranchPaths: [elsewhere],
          businessPathPatterns: [...thresholds.businessPathPatterns, elsewhere]
        }),
        () => false
      ),
    /may not remove or narrow protected-base policy entry/i
  );
});

test('the call engine inherits a protected media entry after the original module is removed', () => {
  const legacy = 'apps/web/src/features/room/client/media/screen-receiver-demand.ts';
  const moved = 'packages/call/src/engine/media/screen-receiver-demand.ts';
  const baseline = thresholdFixture({ strictBranchPaths: [legacy] });
  const relocated = thresholdFixture({ strictBranchPaths: [moved] });
  const summary = {
    ...greenSummary,
    files: { ...greenSummary.files, [moved]: { lines: { pct: 100 }, branches: { pct: 100 } } }
  };
  const check = (thresholdsUnderTest: CoverageThresholds, fileExists: (file: string) => boolean) =>
    enforceCoverage({
      coverageSummary: summary,
      thresholds: thresholdsUnderTest,
      baseThresholds: baseline,
      fileExists
    });

  assert.equal(check(relocated, () => false).ratchetMode, 'protected-base-ratchet');
  assert.throws(
    () => check(relocated, (file) => file === legacy),
    /may not remove or narrow protected-base policy entry/i
  );
  assert.throws(
    () =>
      check(
        thresholdFixture({ strictBranchPaths: ['packages/call/src/views/screen-receiver-demand.ts'] }),
        () => false
      ),
    /may not remove or narrow protected-base policy entry/i
  );
});

test('G08-A03e a .ts exclusion may only replace the .js/.mjs exclusions of a module that is gone', () => {
  const base = thresholdFixture({
    ignoredPathPatterns: [
      ...thresholds.ignoredPathPatterns,
      'packages/shared/src/emoji.js',
      'packages/shared/src/emoji.mjs'
    ]
  });
  const current = thresholdFixture({
    ignoredPathPatterns: [...thresholds.ignoredPathPatterns, 'packages/shared/src/emoji.ts']
  });
  const check = (thresholdsUnderTest: CoverageThresholds, fileExists: (file: string) => boolean) =>
    enforceCoverage({
      coverageSummary: greenSummary,
      thresholds: thresholdsUnderTest,
      baseThresholds: base,
      fileExists
    });

  assert.equal(check(current, () => false).ratchetMode, 'protected-base-ratchet');
  assert.throws(() => check(current, (file) => file.endsWith('.mjs')), /may not add protected-base exclusions/i);
  assert.throws(
    () =>
      check(
        thresholdFixture({
          ignoredPathPatterns: [
            ...thresholds.ignoredPathPatterns,
            'packages/shared/src/emoji.ts',
            'packages/shared/src/other.ts'
          ]
        }),
        () => false
      ),
    /packages\/shared\/src\/other\.ts/
  );
});

test('G08-A04 rejects unmeasured/regressed coverage and changed business gaps', () => {
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: { ...greenSummary, meta: { ...greenSummary.meta, measured: false } },
        thresholds
      }),
    /must be produced from measured coverage/i
  );
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: { ...greenSummary, total: { lines: { pct: 79 }, branches: { pct: 72 } } },
        thresholds
      }),
    /line coverage regressed/i
  );
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: greenSummary,
        thresholds,
        changedFiles: ['apps/api/src/lib/missing-coverage.js']
      }),
    /missing from coverage summary/i
  );
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: greenSummary,
        thresholds,
        coveragePath: 'coverage/other-summary.json'
      }),
    /does not match baseline artifact/i
  );
});

test('G08-A04b a covered changed line must also cover its intersecting V8 block', () => {
  const file = 'apps/web/src/api/client.ts';
  const options = { thresholds, changedFiles: [file], changedLineMap: new Map([[file, new Set([3])]]) };
  assert.throws(() => checkCoverage({ ...options, coverageSummary: greenSummary }), /changed-line coverage details/i);
  assert.throws(
    () =>
      checkCoverage({
        ...options,
        coverageSummary: {
          ...greenSummary,
          files: {
            [file]: {
              lines: 99,
              branches: 99,
              details: {
                lines: [{ line: 3, covered: true }],
                branches: [{ startLine: 2, endLine: 4, covered: false }]
              }
            }
          }
        }
      }),
    /changed node-v8-branch coverage 0\.00% is below 85%/
  );
});

test('G08-A05 changed auth and web media strict files fail closed when missing or below the strict minimum', () => {
  const media = 'packages/call/src/engine/media/screen-receiver-demand.ts';
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: greenSummary,
        thresholds,
        changedFiles: [media]
      }),
    /changed business file is missing|changed strict file is missing/i
  );
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: {
          ...greenSummary,
          files: { ...greenSummary.files, [media]: { lines: { pct: 100 }, branches: { pct: 94.99 } } }
        },
        thresholds,
        changedFiles: [media]
      }),
    /requires 95% node-v8-branch/i
  );
  assert.throws(
    () =>
      checkCoverage({
        coverageSummary: {
          ...greenSummary,
          files: {
            ...greenSummary.files,
            'apps/api/src/domains/admission/gate-credential-signer.js': { lines: { pct: 100 }, branches: { pct: 94 } }
          }
        },
        thresholds,
        changedFiles: ['apps/api/src/domains/admission/gate-credential-signer.js']
      }),
    /requires 95% node-v8-branch/i
  );
});

function writeBundle(root: string, fixture: string, files: string[], url: string, functions: unknown[]) {
  const checkout = fixture === 'unit' ? 'file:///work/no%20PG/' : 'file:///D:/checks/with%20PG/';
  const dir = path.join(root, 'coverage', `g08-${fixture}`);
  const raw = 'coverage-1.json';
  fs.mkdirSync(path.join(dir, 'raw'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'raw', raw), JSON.stringify({ result: [{ url, functions }] }));
  const manifest = { fixture, tree: 'tested-tree', checkout, files, raw: [raw] };
  const save = () => fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  save();
  return { manifest, save, dir };
}

test('G08 integration shards cover the full local fixture exactly once, including the gate itself', () => {
  const root = process.cwd();
  const first = laneInventory('integration-1', root);
  const second = laneInventory('integration-2', root);
  assert.ok(first.length && second.length && Math.abs(first.length - second.length) <= 1);
  assert.deepEqual([...first, ...second].sort(), laneInventory('integration', root).sort());
  assert.ok(first.includes('scripts/test/coverage-gate.test.mts'));
});

test('G08 starts the two largest API suites on separate integration runners', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g08-order-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = 'apps/api/test/example/integration';
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  for (const [name, size] of Object.entries({ a: 10, b: 200, c: 10, d: 300 })) {
    fs.writeFileSync(path.join(root, dir, name + '.test.ts'), ' '.repeat(size));
  }
  assert.deepEqual(laneInventory('integration-1', root).slice(1), [dir + '/b.test.ts', dir + '/c.test.ts']);
  assert.deepEqual(laneInventory('integration-2', root), [dir + '/d.test.ts', dir + '/a.test.ts']);
});

test('G08 CI requires both integration shards and keeps all three colliding profiles', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g08-shards-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const merge = () => mergeG08Bundles(root, 'tested-tree', ['u', 'i', 'j'], CI_BUNDLES);
  writeBundle(root, 'unit', ['u'], 'node:internal', []);
  writeBundle(root, 'integration-1', ['i'], 'node:internal', []);
  assert.throws(merge, /ENOENT/);
  const second = writeBundle(root, 'integration-2', ['i'], 'node:internal', []);
  assert.throws(merge, /assignment/);
  second.manifest.files = ['j'];
  second.save();
  assert.equal(fs.readdirSync(merge()).length, 3);
});

test('G08 collector unions colliding raw filenames and complementary ranges from different checkout roots', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g08-v8-union-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'apps/api/src/decision.js');
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  const source = "export function decision(value) { return value ? 'yes' : 'no'; }\n";
  fs.writeFileSync(sourcePath, source);
  const functions = (left: number, right: number) => [
    {
      functionName: 'decision',
      ranges: [
        { startOffset: 0, endOffset: source.length, count: 1 },
        { startOffset: 34, endOffset: 48, count: left },
        { startOffset: 51, endOffset: 57, count: right }
      ]
    }
  ];
  writeBundle(root, 'unit', ['u'], 'file:///work/no%20PG/apps/api/src/decision.js', functions(1, 0));
  writeBundle(root, 'integration', ['i'], 'D:/checks/with PG/apps/api/src/decision.js', functions(0, 1));
  const v8Dir = mergeG08Bundles(root, 'tested-tree', ['i', 'u']);
  const summary = collectV8Coverage({
    v8Dir,
    root,
    thresholds: thresholdFixture({
      baseline: { ...thresholds.baseline, total: { lines: 0, branches: 0 } },
      businessPathPatterns: ['apps/api/src/']
    })
  });
  assert.deepEqual(summary.files['apps/api/src/decision.js']?.branches, { total: 2, covered: 2, skipped: 0, pct: 100 });
  assert.equal(summary.meta.branchMetric, 'node-v8-branch');
  assert.match(summary.meta.semantics, /not Istanbul AST branch coverage/);
});

test('G08 rejects missing, duplicate and unexpected assignments, a different tree, or missing raw evidence', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g08-v8-invalid-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writeBundle(root, 'unit', ['u'], 'node:internal', []);
  const { manifest, save, dir } = writeBundle(root, 'integration', ['i'], 'node:internal', []);
  const merge = () => mergeG08Bundles(root, 'tested-tree', ['u', 'i', 'j']);
  assert.throws(merge, /assignment/);
  for (const bad of [
    ['i', 'u'],
    ['i', 'j', 'j'],
    ['i', 'j', 'extra']
  ]) {
    manifest.files = bad;
    save();
    assert.throws(merge, /assignment/);
  }
  manifest.files = ['i', 'j'];
  manifest.tree = 'other';
  save();
  assert.throws(merge, /tree mismatch/);
  manifest.tree = 'tested-tree';
  manifest.raw.push('lost.json');
  save();
  assert.throws(merge, /Incomplete integration raw V8 bundle/);
  fs.unlinkSync(path.join(dir, 'raw', 'coverage-1.json'));
  assert.throws(merge, /Missing raw V8 coverage/);
  fs.rmSync(dir, { recursive: true });
  assert.throws(merge, /ENOENT/);
});

test('G08-A06b collector merges a script reported by its filesystem path', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'g08-v8-path-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourcePath = path.join(root, 'apps/api/src/decision.ts');
  const v8Dir = path.join(root, 'v8');
  fs.mkdirSync(path.dirname(sourcePath), { recursive: true });
  fs.mkdirSync(v8Dir);
  const source = "export function decision(value) { return value ? 'yes' : 'no'; }\n";
  fs.writeFileSync(sourcePath, source);
  const functions = (left: number, right: number) => [
    {
      functionName: 'decision',
      ranges: [
        { startOffset: 0, endOffset: source.length, count: 1 },
        { startOffset: 34, endOffset: 48, count: left },
        { startOffset: 51, endOffset: 57, count: right }
      ]
    }
  ];
  // A .ts module loaded through require() is reported by path, not file:// URL.
  fs.writeFileSync(
    path.join(v8Dir, 'one.json'),
    JSON.stringify({ result: [{ url: new URL(`file://${sourcePath}`).href, functions: functions(1, 0) }] })
  );
  fs.writeFileSync(
    path.join(v8Dir, 'two.json'),
    JSON.stringify({ result: [{ url: sourcePath, functions: functions(0, 1) }] })
  );
  fs.writeFileSync(
    path.join(v8Dir, 'three.json'),
    JSON.stringify({ result: [{ url: 'node:internal/relative', functions: functions(0, 0) }] })
  );
  // The type-stripped script ends in a sourceURL trailer whose length differs by
  // loader; a module-level block one process skipped and another ran is covered.
  const trailer = (url: string, blockCount: number) => [
    {
      functionName: '',
      ranges: [
        { startOffset: 0, endOffset: source.length + 20 + url.length, count: 1 },
        ...(blockCount === 0 ? [{ startOffset: 0, endOffset: 7, count: 0 }] : [])
      ]
    }
  ];
  fs.writeFileSync(
    path.join(v8Dir, 'four.json'),
    JSON.stringify({ result: [{ url: sourcePath, functions: trailer(sourcePath, 0) }] })
  );
  fs.writeFileSync(
    path.join(v8Dir, 'five.json'),
    JSON.stringify({
      result: [{ url: new URL(`file://${sourcePath}`).href, functions: trailer(`file://${sourcePath}`, 1) }]
    })
  );
  const summary = collectV8Coverage({
    v8Dir,
    root,
    thresholds: thresholdFixture({
      baseline: { ...thresholds.baseline, total: { lines: 0, branches: 0 } },
      businessPathPatterns: ['apps/api/src/']
    })
  });
  assert.deepEqual(summary.files['apps/api/src/decision.ts']?.branches, { total: 3, covered: 3, skipped: 0, pct: 100 });
});

test('G08 web TypeScript producer measures actual auth and media decision files', async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const auth = await import('../../apps/web/src/api/auth.ts');
  const media = await import('@voiceroom/call/engine/media/screen-receiver-demand');
  const user = {
    avatarAccent: null,
    avatarColorKey: 'blurple',
    avatarUrl: null,
    createdAt: 1,
    displayName: 'User',
    doNotDisturb: false,
    id: 'u1',
    login: 'user',
    presenceStatus: 'online',
    hasUsedDesktopApp: false,
    appPromptSeen: true
  } satisfies SelfUser;
  const recoveryCodes = { remaining: 3, generatedAt: 10 } satisfies RecoveryCodesStatus;
  // Every success body is the route's contract body: the client refuses anything else.
  const response = ({ ok = true, payload = {} }: { ok?: boolean; payload?: object } = {}) =>
    new Response(JSON.stringify(ok ? { ok: true, ...payload } : { ok: false, ...payload }), {
      status: ok ? 200 : 400
    });
  const notJson = () => new Response('not json', { status: 500 });
  const answer = (payload: object) => {
    globalThis.fetch = async () => response({ payload });
  };
  const refuse = (payload: object = {}) => {
    globalThis.fetch = async () => response({ ok: false, payload });
  };

  const signedIn = { ok: true, user } satisfies SignedIn;
  const announcement = { ok: true, whatsNew: { lastSeen: 'web/1.5.0' } } satisfies WhatsNewAnswer;
  globalThis.fetch = async (url) => response({ payload: url === '/api/auth/whats-new/seen' ? announcement : signedIn });
  assert.equal((await auth.register({ login: 'user', password: 'password' })).id, 'u1');
  assert.equal((await auth.login({ login: 'user', password: 'password' })).id, 'u1');
  // A browser with a guest id offers it on sign-up and sign-in, and forgets it once claimed.
  const guestId = crypto.randomUUID();
  const storage = new Map([['voice-room:guest-id', guestId]]);
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      removeItem: (key: string) => storage.delete(key)
    }
  });
  t.after(() => {
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const sent: unknown[] = [];
  const answerWith = (payload: object) => {
    globalThis.fetch = async (url, init) => {
      if (url !== '/api/auth/whats-new/seen') sent.push(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
      return response({ payload: url === '/api/auth/whats-new/seen' ? announcement : payload });
    };
  };
  answerWith({ ...signedIn, guestIdClaimed: false });
  await auth.register({ login: 'user', password: 'password' });
  assert.equal(storage.get('voice-room:guest-id'), guestId);
  await auth.login({ login: 'user', password: 'password' });
  answerWith({ ...signedIn, guestIdClaimed: true });
  await auth.register({ login: 'user', password: 'password' });
  assert.equal(storage.has('voice-room:guest-id'), false);
  assert.deepEqual(
    sent.map((body) => (typeof body === 'object' && body && 'guestId' in body ? body.guestId : undefined)),
    [guestId, guestId, guestId]
  );
  globalThis.fetch = async (url) => response({ payload: url === '/api/auth/whats-new/seen' ? announcement : signedIn });
  assert.equal((await auth.updateDisplayName('User')).id, 'u1');
  assert.equal((await auth.restoreAccount({ login: 'user', password: 'password' })).id, 'u1');
  assert.equal((await auth.uploadUserAvatar(new Blob(['avatar']))).id, 'u1');
  assert.equal((await auth.deleteUserAvatar()).id, 'u1');
  assert.equal((await auth.fetchMe())?.id, 'u1');
  answer({ ok: true } satisfies Done);
  await auth.changePassword('old-password', 'new-password');
  await auth.logout();
  answer({ ok: true, user: null } satisfies Me);
  assert.equal(await auth.fetchMe(), null);

  const room = {
    avatarUrl: null,
    createdAt: 1,
    isStatic: false,
    name: 'Комната',
    peers: 0,
    relationship: 'bookmarked',
    roomId: 'room'
  } satisfies LobbyRoom;
  answer({ ok: true, room } satisfies RoomCard);
  assert.equal((await auth.addRoomByCode('room')).roomId, 'room');
  // A body outside the contract is refused as a whole, never half-read.
  answer({ ok: true, room: { roomId: 'room' } });
  await assert.rejects(() => auth.addRoomByCode('room'), { name: 'ApiError', code: 'invalid_response' });
  answer({ ok: true, removed: true } satisfies RoomUnbookmarked);
  assert.equal(await auth.removeRoomFromList('room'), true);
  answer({ ok: true, removed: false } satisfies RoomUnbookmarked);
  assert.equal(await auth.removeRoomFromList('room'), false);
  refuse({ error: 'нет доступа' });
  await assert.rejects(() => auth.removeRoomFromList('room'), /нет доступа/);
  globalThis.fetch = async () => notJson();
  await assert.rejects(() => auth.removeRoomFromList('room'), /удалить комнату из списка/i);
  answer({ ok: true, rooms: [] } satisfies RoomList);
  assert.deepEqual(await auth.fetchOwnedRooms(), []);

  refuse({ error: 'denied', code: 'account_deletion_pending' });
  await assert.rejects(() => auth.login({ login: 'user', password: 'bad' }), /Аккаунт ожидает удаления/);
  refuse();
  await assert.rejects(() => auth.fetchMe(), /проверить сессию/i);
  await assert.rejects(() => auth.fetchOwnedRooms(), /загрузить комнаты/i);
  globalThis.fetch = async () => notJson();
  await assert.rejects(() => auth.login({ login: 'user', password: 'bad' }), /сервер недоступен/i);

  // Account security: every call reads its contract.
  answer({ ok: true, recoveryCodes, recoveryCodesReminder: { snoozedUntil: 20 } } satisfies Security);
  assert.deepEqual(await auth.fetchAccountSecurity(), { recoveryCodes, recoveryCodesReminder: { snoozedUntil: 20 } });
  answer({ ok: true, recoveryCodesReminder: { snoozedUntil: 42 } } satisfies ReminderSnoozed);
  assert.deepEqual(await auth.snoozeRecoveryCodesReminder(), { snoozedUntil: 42 });
  answer({ ok: true, whatsNew: { lastSeen: 'not-a-version' } } satisfies WhatsNewAnswer);
  assert.deepEqual(await auth.fetchWhatsNew(), { lastSeen: null });
  await auth.markWhatsNewSeen();
  answer({ ok: true, appPromptSeen: true } satisfies AppPromptSeen);
  await auth.markAppPromptSeen();
  answer({ ok: true, feedbackCardHidden: true } satisfies FeedbackCardHidden);
  await auth.hideFeedbackCard();
  // An alert or device the contract lets through but without a valid id is
  // dropped, not shown half-empty.
  const alert = {
    id: '11111111-1111-4111-8111-111111111111',
    kind: 'login',
    client: 'Firefox',
    os: 'Linux',
    location: '',
    createdAt: 5
  } satisfies LoginAlert;
  answer({ ok: true, alerts: [alert, { ...alert, id: 'nonsense' }] } satisfies LoginAlerts);
  assert.deepEqual(await auth.fetchLoginAlerts(), [alert]);
  const session = {
    id: alert.id,
    current: true,
    client: '',
    os: '',
    location: '',
    lastSeenAt: 5
  } satisfies AccountSession;
  answer({ ok: true, sessions: [session, { ...session, id: 'nonsense' }] } satisfies Sessions);
  assert.deepEqual(await auth.fetchAccountSessions(), [session]);
  const deletionRooms = [{ roomId: 'room', name: 'Комната', heir: null }] satisfies DeletionRoom[];
  answer({ ok: true, graceDays: 3, rooms: deletionRooms } satisfies DeletionPreview);
  assert.deepEqual(await auth.fetchAccountDeletionPreview(), { graceDays: 3, rooms: deletionRooms });
  answer({ ok: true, deletionScheduledFor: 5 } satisfies DeletionScheduled);
  assert.deepEqual(await auth.requestAccountDeletion('password'), { deletionScheduledFor: 5 });
  answer({ ok: true, resolution: 'confirmed' } satisfies LoginAlertResolved);
  await auth.confirmLoginAlert('alert id');
  await assert.rejects(() => auth.denyLoginAlert('alert id'));
  answer({ ok: true, resolution: 'denied', sessionEnded: true, recoveryCodes } satisfies LoginAlertResolved);
  assert.deepEqual(await auth.denyLoginAlert('alert id'), { sessionEnded: true, recoveryCodes });
  answer({ ok: true } satisfies Done);
  await auth.revokeAccountSession('session id');
  answer({ ok: true, revoked: 2 } satisfies SessionsRevoked);
  assert.equal(await auth.revokeOtherAccountSessions(), 2);
  answer({ ok: true, codes: ['AAAA-BBBB'], recoveryCodes } satisfies RecoveryCodesGenerated);
  assert.deepEqual(await auth.generateRecoveryCodes('password'), { codes: ['AAAA-BBBB'], recoveryCodes });
  answer({ ok: true, user, recoveryCodes: { remaining: 9 } } satisfies Recovered);
  assert.deepEqual(await auth.recoverAccount({ login: 'user', code: 'code', newPassword: 'password' }), {
    user,
    remaining: 9
  });

  refuse({ error: 'нет доступа' });
  await assert.rejects(() => auth.fetchAccountSecurity(), /нет доступа/);
  await assert.rejects(() => auth.generateRecoveryCodes('password'), /нет доступа/);
  refuse();
  await assert.rejects(() => auth.fetchAccountSecurity(), /настройки безопасности/i);
  await assert.rejects(() => auth.fetchWhatsNew(), /новости/i);
  await assert.rejects(() => auth.fetchLoginAlerts(), /входы в аккаунт/i);
  await assert.rejects(() => auth.fetchAccountSessions(), /устройства/i);
  await assert.rejects(() => auth.fetchAccountDeletionPreview(), /удаление аккаунта/i);
  await assert.rejects(() => auth.revokeAccountSession('session id'), /завершить сеанс/i);
  await assert.rejects(() => auth.uploadUserAvatar(new Blob(['avatar'])), /обновить аватар/i);
  await assert.rejects(() => auth.deleteUserAvatar(), /обновить аватар/i);

  assert.equal(media.getScreenReceiverDemand('', '', new Set()), 'hidden');
  assert.equal(media.getScreenReceiverDemand('peer', 'peer', new Set()), 'stage');
  assert.equal(media.getScreenReceiverDemand('peer', '', new Set(['peer'])), 'preview');
  assert.equal(media.getScreenReceiverDemand('peer', '', new Set()), 'hidden');
});

test('G08 call join shows the localized LiveKit, transport, user-facing and default failures', () => {
  const transportFailure = { code: '', status: 400, message: 'server refused' } as const;
  assert.match(formatJoinError(new LiveKitTransportError(), transportFailure), /^LiveKit недоступен/);
  assert.equal(formatJoinError(new Error('raw error'), transportFailure), 'server refused');
  assert.equal(formatJoinError(new UserFacingError('cannot use this device'), null), 'cannot use this device');
  assert.equal(formatJoinError(new Error('plain failure'), null), 'Не удалось подключиться');
});

test('G08 coverage producers execute invariant-protected admission fallbacks', () => {
  const coverageEnv = process.env.COVERAGE_V8_DIR
    ? { NODE_V8_COVERAGE: path.resolve(process.env.COVERAGE_V8_DIR) }
    : {};
  const admission = spawnSync(process.execPath, ['--eval', ADMISSION_INTERNAL_COVERAGE_SCRIPT], {
    cwd: path.resolve('.'),
    encoding: 'utf8',
    env: { ...process.env, ...coverageEnv }
  });
  assert.equal(admission.status, 0, admission.stderr);
  const server = spawnSync(process.execPath, ['--eval', SERVER_INTERNAL_COVERAGE_SCRIPT], {
    cwd: path.resolve('.'),
    encoding: 'utf8',
    env: { ...process.env, ...coverageEnv }
  });
  assert.equal(server.status, 0, server.stderr);
});

test(
  'G08 changed LiveKit gate persistence decisions are exercised through the public store',
  { skip: !process.env.TEST_DATABASE_URL },
  async (t) => {
    const { cleanup, databaseUrl, pool } = await createTestDatabase(t);
    t.after(cleanup);
    await runMigrations({ databaseUrl, logger: SILENT_LOGGER });
    await pool.query(
      `INSERT INTO users (id, login, display_name, password_hash) VALUES ('user-1', 'user-1', 'User', 'x');
       INSERT INTO rooms (id, is_static) VALUES ('room-1', true);`
    );
    const store = createRoomStore({ pool });
    const account = { principalType: 'account' as const, principalId: 'user-1' };
    const guest = { principalType: 'guest' as const, principalId: 'room-1:guest-1' };

    assert.deepEqual(store.normalizeGatePrincipal({ accountUserId: 7, roomId: 'room-1' }), {
      principalType: 'account',
      principalId: '7'
    });
    assert.deepEqual(store.normalizeGatePrincipal({ guestPrincipalId: ' guest-1 ', roomId: 'room-1' }), guest);
    assert.equal(store.normalizeGatePrincipal({ guestPrincipalId: ' ', roomId: 'room-1' }), null);
    assert.equal((await store.createLiveKitGateCredential()).status, 'invalid');

    // A revocation moves the principal to epoch 1; a credential for epoch 0 is refused.
    assert.deepEqual(await store.revokeLiveKitGatePrincipal({ principal: account, roomId: 'room-1', now: 900 }), {
      status: 'revoked',
      epoch: 1
    });
    assert.equal(
      (
        await store.createLiveKitGateCredential({
          credentialHash: 'hash',
          expiresAt: 2000,
          peerId: 'peer-1',
          principal: account,
          principalEpoch: 0,
          roomId: 'room-1',
          now: 1000
        })
      ).status,
      'epoch_mismatch'
    );
    const created = await store.createLiveKitGateCredential({
      credentialHash: 'hash',
      credentialId: 'credential-1',
      expiresAt: 2000,
      peerId: 'peer-1',
      principal: account,
      roomId: 'room-1',
      now: 1000
    });
    assert.deepEqual(created, {
      credential: { id: 'credential-1', principalEpoch: 1, principalId: 'user-1', principalType: 'account' },
      status: 'created'
    });
    assert.equal((await store.getLiveKitGatePrincipalEpoch()).status, 'invalid');
    assert.deepEqual(await store.getLiveKitGatePrincipalEpoch({ principal: account, roomId: 'room-1', now: 1000 }), {
      status: 'ready',
      epoch: 1
    });
    assert.equal((await store.verifyLiveKitGateCredential()).status, 'invalid');
    const verification = {
      credentialHash: 'hash',
      peerId: 'peer-1',
      principalEpoch: 1,
      principalId: 'user-1',
      principalType: 'account',
      roomId: 'room-1',
      now: 1000
    };
    assert.equal((await store.verifyLiveKitGateCredential(verification)).status, 'allowed');
    assert.equal((await store.verifyLiveKitGateCredential({ ...verification, now: 3000 })).status, 'denied', 'expired');
    assert.equal(
      (await store.revokeLiveKitGateCredential({ credentialId: 'credential-1', principal: account, roomId: 'room-1' }))
        .status,
      'revoked'
    );
    assert.equal((await store.verifyLiveKitGateCredential(verification)).status, 'denied');
    assert.equal(
      (await store.revokeLiveKitGateCredential({ credentialId: 'nope', principal: account, roomId: 'room-1' })).status,
      'not_found'
    );
    assert.deepEqual(
      await store.revokeLiveKitGateCredentialsForPeer({ peerId: 'peer-1', principal: account, roomId: 'room-1' }),
      { status: 'revoked', revoked: 0 }
    );
    assert.equal((await store.revokeLiveKitGatePrincipal()).status, 'invalid');
    assert.equal((await store.revokeLiveKitGatePeer({ roomId: 'room-1' })).status, 'invalid');
    assert.equal(
      (await store.revokeLiveKitGatePeer({ accountUserId: 'user-1', peerId: 'peer-1', roomId: 'room-1', now: 1000 }))
        .status,
      'revoked'
    );
    assert.equal(
      (
        await store.revokeLiveKitGatePeer({
          guestPrincipalId: 'guest-1',
          peerId: 'peer-2',
          roomId: 'room-1',
          now: 1000
        })
      ).status,
      'revoked'
    );
    assert.equal((await store.createRoomBanWithLiveKitGateRevocations()).status, 'invalid');
    assert.equal(
      (await store.createRoomBanWithLiveKitGateRevocations({ ip: '127.0.0.1', principals: [], roomId: 'room-1' }))
        .status,
      'invalid'
    );
    assert.equal(
      (
        await store.createRoomBanWithLiveKitGateRevocations({
          ip: '127.0.0.1',
          principals: [{ principalType: 'guest', principalId: ' ' }],
          roomId: 'room-1'
        })
      ).status,
      'invalid'
    );
    assert.equal(
      (await store.createRoomBanWithLiveKitGateRevocations({ ip: '127.0.0.1', principals: [guest], roomId: 'missing' }))
        .status,
      'not_found'
    );
    assert.equal(
      (
        await store.createRoomBanWithLiveKitGateRevocations({
          ip: '127.0.0.9',
          maxBans: 1,
          principals: [guest],
          roomId: 'room-1'
        })
      ).status,
      'created'
    );
    assert.equal(
      (
        await store.createRoomBanWithLiveKitGateRevocations({
          ip: '127.0.0.1',
          maxBans: 1,
          principals: [guest],
          roomId: 'room-1'
        })
      ).status,
      'cap_exceeded'
    );
    const banned = await store.createRoomBanWithLiveKitGateRevocations({
      metadata: null,
      principals: [account, account, guest],
      roomId: 'room-1',
      userId: 'user-1',
      now: 1000
    });
    assert.equal(banned.status, 'created');
    assert.equal(banned.ban?.ip, '');
    assert.equal(banned.revocations.length, 2, 'each principal is revoked once');
    assert.equal(await store.assertLiveKitGateReady(), true);
  }
);

test('G08 realtime join retains and revokes the exact gate principal', async () => {
  const room: PresenceRoom = { id: 'room123456', peers: new Map(), updatedAt: 0 };
  const storedRoom = {
    kind: 'main' as const,
    widgetChatEnabled: false,
    avatarKey: null,
    createdAt: 0,
    creatorIp: '',
    emptySince: null,
    id: room.id,
    isStatic: true,
    lastMessageAt: undefined,
    name: 'Room',
    ownerId: null,
    unreadCount: undefined,
    updatedAt: 0
  };
  const revoked: Array<{ accountUserId?: string | null; guestPrincipalId?: string }> = [];
  const identityIds = ['identity-1', ''];
  const store: RuntimeRoomStore = {
    async getOrCreatePeerIdentity({ roomId, peerId }) {
      const identity = {
        avatarColorKey: 'blue',
        createdAt: 0,
        displayName: '',
        id: identityIds.shift() ?? '',
        lastSeenAt: 0,
        peerId,
        roomId,
        sessionTokenHash: ''
      };
      return { status: 'created', identity };
    },
    async getRoom() {
      return storedRoom;
    },
    async isRoomServerMuted() {
      return false;
    },
    async listMessages() {
      return [];
    },
    async listSummaryRecipientUserIds() {
      return [];
    },
    async listNotificationRecipientUserIds() {
      return [];
    },
    async getRoomUnreadCount() {
      return 0;
    },
    async listVisibleRoomsForUser() {
      return [];
    },
    async markRoomActive() {
      return storedRoom;
    },
    normalizeGatePrincipal,
    async revokeLiveKitGatePeer(value) {
      revoked.push(value ?? {});
      return { status: 'revoked', epoch: 1 };
    }
  };
  // The real registry and view mappers; only the store and the sockets are doubles.
  const wsRegistry = createConnectionRegistry({
    maxConnectionsPerUser: 10,
    keepaliveMs: 30_000,
    getFriendIds: async () => [],
    logger: SILENT_LOGGER
  });
  const runtime = createRoomRealtimeRuntime({
    presenceRooms: new Map([[room.id, room]]),
    wsRegistry,
    getRoomStore: () => store,
    getRoom: async () => room,
    publicPeer,
    publicLobbyRoom: (value) => publicLobbyRoom(value, 0),
    publishRoomEvent() {},
    closePeer() {},
    avatarColorForPeerId: () => 'blue',
    MAX_ROOM_PEERS: 10,
    tokensMatch: (left, right) => left === right,
    sessionAvatarColorKey: () => 'blue',
    findRoomBan: async () => null,
    credentialBoundary: null
  });
  const makeConnection = () => wsRegistry.addGuestConnection({ readyState: 1, send() {}, close() {} }, '127.0.0.1');
  const token = 't'.repeat(32);
  const first = makeConnection();
  assert.equal(
    (
      await runtime.joinVoiceRoom(
        first,
        { roomId: room.id, peerId: 'peer0001', sessionToken: token, name: 'Guest' },
        null,
        '127.0.0.1'
      )
    ).ok,
    true
  );
  assert.equal(room.peers.get('peer0001')?.gateGuestPrincipalId, 'identity-1');
  await runtime.leaveVoiceRoom(first);
  const second = makeConnection();
  assert.equal(
    (
      await runtime.joinVoiceRoom(
        second,
        { roomId: room.id, peerId: 'peer0002', sessionToken: token, name: 'Account' },
        { id: 'user-1', displayName: 'Account' },
        '127.0.0.1'
      )
    ).ok,
    true
  );
  assert.equal(room.peers.get('peer0002')?.gateGuestPrincipalId, '');
  await runtime.leaveVoiceRoom(second);
  await runtime.leaveVoiceRoom(makeConnection(), { roomId: room.id, peerId: 'missing1' });
  assert.equal(revoked.length, 2);
  assert.equal(revoked[0]?.guestPrincipalId, 'identity-1');
  assert.equal(revoked[1]?.accountUserId, 'user-1');
});

test('G08 admission signer exported decisions are fully exercised', () => {
  assert.throws(() => createGateCredentialSigner(), /at least 32/);
  assert.throws(() => createGateCredentialSigner({ secret: ' short ' }), /at least 32/);
  const signer = createGateCredentialSigner({ secret: SECRET });
  assert.throws(() => signer.sign(), /invalid gate credential payload/i);
  const valid = {
    credentialId: 'cred-g08',
    expiresAt: 2000,
    issuedAt: 1000,
    peerId: 'peer-g08',
    principalEpoch: 0,
    principalId: 'principal-g08',
    principalType: 'guest',
    roomId: 'room-g08'
  };
  for (const patch of [
    { credentialId: '' },
    { roomId: '' },
    { peerId: '' },
    { principalId: '' },
    { principalType: 'other' },
    { principalEpoch: Number.NaN },
    { principalEpoch: -1 },
    { issuedAt: Number.NaN },
    { expiresAt: Number.NaN },
    { expiresAt: 1000 }
  ])
    assert.throws(() => signer.sign({ ...valid, ...patch }), /invalid gate credential/i);
  const credential = signer.sign({ ...valid, expiresAt: Date.now() + 10000 });
  assert.equal(signer.hash(credential).length, 64);
  assert.equal(signer.hash(''), crypto.createHash('sha256').update('').digest('hex'));
  assert.equal(signer.verify(credential).ok, true);
  assert.equal(codeOf(signer.verify('')), 'malformed');
  assert.equal(codeOf(signer.verify(`wrong.${credential.split('.').slice(1).join('.')}`)), 'malformed');
  assert.equal(codeOf(signer.verify(`${credential}x`)), 'bad_signature');
  const [prefix = '', payloadPart = '', signaturePart = ''] = credential.split('.');
  assert.equal(codeOf(signer.verify(`${prefix}.${payloadPart}.${'x'.repeat(signaturePart.length)}`)), 'bad_signature');

  const signedClaims = (claimsText: string) => {
    const payload = Buffer.from(claimsText).toString('base64url');
    const signature = crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
    return `vrg1.${payload}.${signature}`;
  };
  assert.equal(codeOf(signer.verify(signedClaims('{'))), 'malformed_payload');
  assert.equal(codeOf(signer.verify(signedClaims(''))), 'malformed_payload');
  const signedPayload: unknown = JSON.parse(Buffer.from(payloadPart, 'base64url').toString());
  assert.ok(isRecord(signedPayload));
  for (const claims of [
    { ...signedPayload, iat: null },
    { ...signedPayload, exp: null },
    { ...signedPayload, pEpoch: 1.5 },
    { ...signedPayload, pEpoch: -1 },
    { ...signedPayload, exp: 1000 }
  ])
    assert.equal(codeOf(signer.verify(signedClaims(JSON.stringify(claims)))), 'invalid_claims');
  const expiredCredential = createGateCredentialSigner({ secret: SECRET, now: () => 1000 }).sign(valid);
  const expiredSigner = createGateCredentialSigner({ secret: SECRET, now: () => 2000 });
  assert.equal(codeOf(expiredSigner.verify(expiredCredential)), 'expired');
  // A credential stamped past the allowed clock skew is refused; an unusable
  // skew setting counts as none.
  const futureCredential = createGateCredentialSigner({ secret: SECRET, now: () => 100_000 }).sign({
    ...valid,
    issuedAt: 100_000,
    expiresAt: 200_000
  });
  assert.equal(
    codeOf(createGateCredentialSigner({ secret: SECRET, now: () => 1000 }).verify(futureCredential)),
    'issued_in_future'
  );
  assert.equal(
    codeOf(
      createGateCredentialSigner({ secret: SECRET, now: () => 90_000, maxFutureSkewMs: Number.NaN }).verify(
        futureCredential
      )
    ),
    'issued_in_future'
  );
  assert.equal(createGateCredentialSigner({ secret: SECRET, now: () => 90_000 }).verify(futureCredential).ok, true);
  const defaulted = createGateCredentialSigner({ secret: SECRET }).sign({
    ...valid,
    credentialId: undefined,
    issuedAt: undefined,
    expiresAt: Date.now() + 10000
  });
  assert.equal(createGateCredentialSigner({ secret: SECRET }).verify(defaulted).ok, true);
});

function portOf(server: net.Server) {
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return address.port;
}

class FakeSocket extends EventEmitter {
  writes: Array<string | Buffer> = [];
  destroyed = false;
  pipes: unknown[] = [];
  write(value: string | Buffer) {
    this.writes.push(value);
    return true;
  }
  destroy() {
    this.destroyed = true;
  }
  pipe<T>(target: T) {
    this.pipes.push(target);
    return target;
  }
}

test('G08 admission gate service exported decisions and server paths are exercised', async (t) => {
  assert.deepEqual(extractCredential(), { credential: '', strippedPath: '/' });
  assert.throws(() => createLiveKitAuthGateService({ secret: SECRET, upstreamUrl: 'http://livekit' }), /must be ws/);
  const oldInternal = process.env.LIVEKIT_INTERNAL_URL;
  const oldPublic = process.env.LIVEKIT_URL;
  t.after(() => {
    if (oldInternal === undefined) delete process.env.LIVEKIT_INTERNAL_URL;
    else process.env.LIVEKIT_INTERNAL_URL = oldInternal;
    if (oldPublic === undefined) delete process.env.LIVEKIT_URL;
    else process.env.LIVEKIT_URL = oldPublic;
  });
  const signer = createGateCredentialSigner({ secret: SECRET, now: () => 1000 });
  const credential = signer.sign({
    credentialId: 'cred',
    expiresAt: Date.now() + 10000,
    issuedAt: 1000,
    peerId: 'peer',
    principalEpoch: 0,
    principalId: 'principal',
    principalType: 'account',
    roomId: 'room'
  });
  let ready = true;
  let decision: 'allowed' | 'denied' | 'throw' = 'allowed';
  const store: GateRoomStore = {
    assertLiveKitGateReady: async () => {
      if (!ready) throw new Error('not ready');
      return true;
    },
    getLiveKitGatePrincipalEpoch: async () => ({ status: 'ready', epoch: 0 }),
    createLiveKitGateCredential: async () => ({
      status: 'created',
      credential: { id: 'cred', principalEpoch: 0, principalId: 'principal', principalType: 'account' }
    }),
    verifyLiveKitGateCredential: async () => {
      if (decision === 'throw') throw new Error('db down');
      return { status: decision };
    },
    // The gate never revokes; these only complete the store.
    normalizeGatePrincipal,
    revokeLiveKitGateCredential: async () => ({ status: 'invalid' }),
    revokeLiveKitGatePeer: async () => ({ status: 'invalid', epoch: null }),
    revokeLiveKitGatePrincipal: async () => ({ status: 'invalid', epoch: null })
  };
  const errors: unknown[][] = [];
  const gate = createLiveKitAuthGateService({
    roomStore: store,
    secret: SECRET,
    gatePath: 'rtc',
    upstreamUrl: 'ws://livekit.example',
    logger: { error: (...args: unknown[]) => errors.push(args), warn: () => {} }
  });
  assert.equal(gate.path, '/rtc');
  assert.equal(
    createLiveKitAuthGateService({ roomStore: store, secret: SECRET, gatePath: '', upstreamUrl: '' }).path,
    '/rtc'
  );
  process.env.LIVEKIT_INTERNAL_URL = 'ws://internal.example';
  assert.equal(
    createLiveKitAuthGateService({ roomStore: store, secret: SECRET }).upstream.hostname,
    'internal.example'
  );
  delete process.env.LIVEKIT_INTERNAL_URL;
  process.env.LIVEKIT_URL = 'ws://public.example';
  assert.equal(createLiveKitAuthGateService({ roomStore: store, secret: SECRET }).upstream.hostname, 'public.example');
  delete process.env.LIVEKIT_URL;
  assert.equal(createLiveKitAuthGateService({ roomStore: store, secret: SECRET }).upstream.hostname, '127.0.0.1');
  assert.ok(
    createLiveKitAuthGateService({
      // An idle pool: the gate only builds its repository on it, nothing connects.
      pool: new pg.Pool({ connectionString: 'postgres://unused@127.0.0.1:1/unused' }),
      secret: SECRET,
      upstreamUrl: 'ws://livekit'
    })
  );
  assert.throws(
    () => createLiveKitAuthGateService({ secret: SECRET, upstreamUrl: 'ws://livekit' }),
    /needs a room store or a pool/
  );
  assert.equal((await gate.authorize(`/rtc?vr_gate_credential=${credential}`)).ok, true);
  decision = 'denied';
  assert.equal(codeOf(await gate.authorize(`/rtc?vr_gate_credential=${credential}`)), 'denied');
  assert.equal(codeOf(await gate.authorize('/rtc')), 'malformed');
  const server = gate.createServer();
  t.after(() => server.close());

  const response = () => ({
    status: 0,
    body: '',
    writeHead(status: number) {
      this.status = status;
    },
    end(body = '') {
      this.body += body;
    }
  });
  let res = response();
  server.emit('request', { url: '/readyz' }, res);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(res.status, 200);
  ready = false;
  res = response();
  server.emit('request', { url: '/readyz' }, res);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(res.status, 503);
  res = response();
  server.emit('request', { url: '/missing' }, res);
  assert.equal(res.status, 404);

  const missingPathSocket = new FakeSocket();
  server.emit('upgrade', { url: '/other', headers: {} }, missingPathSocket, Buffer.alloc(0));
  assert.match(String(missingPathSocket.writes[0]), /404 Not Found/);
  const missingUrlSocket = new FakeSocket();
  server.emit('upgrade', { headers: {} }, missingUrlSocket, Buffer.alloc(0));
  assert.match(String(missingUrlSocket.writes[0]), /404 Not Found/);
  const deniedSocket = new FakeSocket();
  server.emit('upgrade', { url: '/rtc', headers: {} }, deniedSocket, Buffer.alloc(0));
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(String(deniedSocket.writes[0]), /403 Forbidden/);

  decision = 'allowed';
  // The gate also binds the LiveKit JWT to the credential (peer, room, nbf); the
  // signature is LiveKit's to check, so an unsigned token with the claims does.
  const encodeJwtPart = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const accessToken = `${encodeJwtPart({ alg: 'HS256' })}.${encodeJwtPart({ sub: 'peer', nbf: Math.floor(Date.now() / 1000), video: { room: 'voice-room-room' } })}.signature`;
  const upstream = new FakeSocket();
  const connect = t.mock.method(net, 'connect', () => upstream);
  const client = new FakeSocket();
  server.emit(
    'upgrade',
    {
      url: `/rtc?access_token=${accessToken}&vr_gate_credential=${credential}`,
      headers: { host: 'gate', 'x-vr-gate-credential': 'remove', array: ['a', 'b'], skip: undefined }
    },
    client,
    Buffer.from('head')
  );
  await new Promise((resolve) => setImmediate(resolve));
  upstream.emit('connect');
  assert.deepEqual(upstream.writes, []);
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(String(upstream.writes[0]), /^GET \/rtc\?access_token=[^ ]+ HTTP\/1\.1/);
  assert.equal(upstream.writes.length, 1);
  upstream.emit('data', Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n'));
  assert.equal(String(upstream.writes[1]), 'head');

  assert.throws(
    () =>
      createLiveKitAuthGateService({ roomStore: store, secret: SECRET, upstreamUrl: 'wss://secure-livekit.example' }),
    /raw TCP upstream/
  );

  const upstreamError = new FakeSocket();
  connect.mock.mockImplementation(() => upstreamError);
  const errorClient = new FakeSocket();
  server.emit(
    'upgrade',
    { url: `/rtc?access_token=${accessToken}&vr_gate_credential=${credential}`, headers: {} },
    errorClient,
    Buffer.alloc(0)
  );
  await new Promise((resolve) => setImmediate(resolve));
  upstreamError.emit('error', new Error('connect failed'));
  assert.match(String(errorClient.writes[0]), /503 Service Unavailable/);

  decision = 'throw';
  const authErrorClient = new FakeSocket();
  server.emit(
    'upgrade',
    { url: `/rtc?vr_gate_credential=${credential}`, headers: {} },
    authErrorClient,
    Buffer.alloc(0)
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(String(authErrorClient.writes[0]), /503 Service Unavailable/);
  assert.equal(errors.length, 2);

  // The validate probe relays LiveKit's answer; one that names no content
  // type still reaches the browser as plain text.
  connect.mock.restore();
  decision = 'allowed';
  const validateUpstream = http.createServer((request, reply) => {
    reply.writeHead(401);
    reply.end('no');
  });
  await new Promise<void>((resolve) => validateUpstream.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => validateUpstream.close());
  const validateGate = createLiveKitAuthGateService({
    roomStore: store,
    secret: SECRET,
    upstreamUrl: `ws://127.0.0.1:${portOf(validateUpstream)}`
  });
  const validateServer = validateGate.createServer();
  await new Promise<void>((resolve) => validateServer.listen(0, '127.0.0.1', () => resolve()));
  t.after(() => validateServer.close());
  const probe = await fetch(
    `http://127.0.0.1:${portOf(validateServer)}/rtc/validate?access_token=${accessToken}&vr_gate_credential=${credential}`
  );
  assert.equal(probe.status, 401);
  assert.equal(probe.headers.get('content-type'), 'text/plain; charset=utf-8');
  assert.equal(probe.headers.get('access-control-allow-origin'), '*');
  assert.equal(await probe.text(), 'no');

  const mainEnv = (extra: Record<string, string>) => ({
    ...process.env,
    LIVEKIT_GATE_SECRET: SECRET,
    ...extra,
    ...(process.env.COVERAGE_V8_DIR ? { NODE_V8_COVERAGE: path.resolve(process.env.COVERAGE_V8_DIR) } : {})
  });
  const invalidSecretMain = spawnSync(
    process.execPath,
    [require.resolve('../../apps/api/src/domains/admission/livekit-auth-gate.service.ts')],
    {
      encoding: 'utf8',
      env: mainEnv({ LIVEKIT_GATE_SECRET: 'short' })
    }
  );
  assert.equal(invalidSecretMain.status, 1);
  assert.match(invalidSecretMain.stderr, /failed to start/i);
  const defaultHostMain = spawnSync(
    process.execPath,
    [require.resolve('../../apps/api/src/domains/admission/livekit-auth-gate.service.ts')],
    {
      encoding: 'utf8',
      env: mainEnv({ LIVEKIT_GATE_PORT: '-1', LIVEKIT_GATE_HOST: '' })
    }
  );
  assert.equal(defaultHostMain.status, 1);
  const defaultPortMain = spawnSync(
    process.execPath,
    [require.resolve('../../apps/api/src/domains/admission/livekit-auth-gate.service.ts')],
    {
      encoding: 'utf8',
      env: mainEnv({ LIVEKIT_GATE_PORT: '', LIVEKIT_GATE_HOST: '256.256.256.256' })
    }
  );
  assert.equal(defaultPortMain.status, 1);
});
