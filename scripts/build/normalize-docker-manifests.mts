import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

// This runs in the manifest-only Docker stage, before npm installs dependencies.
type Fields = Record<string, unknown>;
function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fields(value: unknown): Fields {
  if (!isFields(value)) throw new Error('Invalid npm metadata');
  return value;
}

function json(file: string) {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  return fields(value);
}

function write(file: string, value: Fields) {
  writeFileSync(file, JSON.stringify(value) + '\n');
}

const root = json('package.json');
const lock = json('package-lock.json');
const packages = fields(lock.packages ?? {});
const manifests = new Map([['', root]]);
for (const parent of ['apps', 'packages']) {
  for (const workspace of readdirSync(parent)) {
    const directory = parent + '/' + workspace;
    if (existsSync(directory + '/package.json')) manifests.set(directory, json(directory + '/package.json'));
  }
}

// Install hooks or a workspace dependency keyed to a version can make that
// version an installation input. In those cases preserve the input verbatim.
const names = new Set([...manifests.values()].map(({ name }) => name));
const dependencySections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
const installHooks = [...manifests.values()].some((manifest) =>
  ['preinstall', 'install', 'postinstall', 'prepare', 'preprepare', 'postprepare'].some(
    (hook) => fields(manifest.scripts ?? {})[hook]
  )
);
const versionDependent = [...manifests.values(), ...Object.values(packages).map(fields)].some((manifest) =>
  dependencySections.some((section) =>
    Object.entries(fields(manifest[section] ?? {})).some(
      ([name, range]) => names.has(name) && (typeof range !== 'string' || !range.startsWith('file:'))
    )
  )
);

if (lock.lockfileVersion === 3 && !root.overrides && !installHooks && !versionDependent) {
  for (const [directory, manifest] of manifests) {
    const entry = fields(packages[directory] ?? {});
    if (
      typeof manifest.version !== 'string' ||
      !manifest.version ||
      entry.version !== manifest.version ||
      (!directory && lock.version !== manifest.version)
    ) {
      continue;
    }
    manifest.version = '0.0.0';
    packages[directory] = { ...entry, version: manifest.version };
    if (!directory) lock.version = manifest.version;
    write(directory ? directory + '/package.json' : 'package.json', manifest);
  }
  write('package-lock.json', { ...lock, packages });
}
