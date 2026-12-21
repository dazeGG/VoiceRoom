import { isDeepStrictEqual } from 'node:util';
import { isRecord } from '../../packages/shared/src/guards.ts';

const RELEASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

export function manifestVersionOnly(before: string, after: string): boolean {
  try {
    const previous: unknown = JSON.parse(before);
    const current: unknown = JSON.parse(after);
    return (
      isRecord(previous) &&
      isRecord(current) &&
      typeof previous.version === 'string' &&
      typeof current.version === 'string' &&
      previous.version.trim() === previous.version &&
      current.version.trim() === current.version &&
      RELEASE_VERSION.test(previous.version) &&
      RELEASE_VERSION.test(current.version) &&
      previous.version !== current.version &&
      isDeepStrictEqual(previous, { ...current, version: previous.version })
    );
  } catch {
    return false;
  }
}

export function pairedVersionMetadata(
  dirs: readonly string[],
  [before, after]: [unknown, unknown],
  readManifests: (dir: string) => [string, string]
) {
  if (!isRecord(before) || !isRecord(after) || before.lockfileVersion !== 3 || after.lockfileVersion !== 3)
    return false;
  if (!isRecord(before.packages) || !isRecord(after.packages) || new Set(dirs).size !== dirs.length) return false;
  const packages = { ...after.packages };
  for (const dir of dirs) {
    const [beforeText, afterText] = readManifests(dir);
    if (!manifestVersionOnly(beforeText, afterText)) return false;
    const previous: unknown = JSON.parse(beforeText);
    const next: unknown = JSON.parse(afterText);
    const oldEntry = before.packages[dir];
    const newEntry = after.packages[dir];
    if (
      !isRecord(previous) ||
      !isRecord(next) ||
      !isRecord(oldEntry) ||
      !isRecord(newEntry) ||
      oldEntry.version !== previous.version ||
      newEntry.version !== next.version
    )
      return false;
    packages[dir] = { ...newEntry, version: oldEntry.version };
  }
  return isDeepStrictEqual(before, { ...after, packages });
}

// Docs uses a standalone npm project. Both the top-level version and the
// empty package key must track its manifest, with no other lock changes.
export function pairedDocsVersion(manifests: [string, string], locks: [unknown, unknown]) {
  const [before, after] = locks;
  if (!isRecord(before) || !isRecord(after) || !manifestVersionOnly(...manifests)) return false;
  const previous: unknown = JSON.parse(manifests[0]);
  const next: unknown = JSON.parse(manifests[1]);
  return (
    isRecord(previous) &&
    isRecord(next) &&
    previous.name === '@voiceroom/docs' &&
    previous.version === before.version &&
    next.version === after.version &&
    pairedVersionMetadata([''], [before, { ...after, version: before.version }], () => manifests)
  );
}
