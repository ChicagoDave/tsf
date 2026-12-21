/**
 * @fileoverview Effective-tsconfig helpers that pin TypeScript defaults TSF depends on
 * @module tsf/utils/tsconfig
 *
 * TypeScript's default `rootDir` is the directory containing tsconfig.json.
 * TSF's output model (entry-point stripping, package.json sync, declaration
 * placement) assumes the longest common directory of the input files instead,
 * so every reader of a user tsconfig resolves `rootDir` through
 * `resolveRootDir()` rather than through the compiler's default (ADR-0003).
 *
 * Public interface:
 * - `resolveRootDir(tsconfigPath, api?)`: the effective rootDir, memoized per tsconfig path.
 * - `clearResolvedRootDirs()`: forgets every memoized answer; a build calls it when it starts.
 *
 * Owner context: build tooling / compiler orchestration (shared by compilers and transforms).
 *
 * Invariant: the tsconfig is read through TSF's own TypeScript and never written.
 */

import * as path from 'path';
import { API } from 'typescript/sync';

/**
 * Answers already computed, keyed by absolute tsconfig path. Reading a tsconfig
 * goes through the native compiler, and the transforms ask once per rewritten
 * import, so an answer is computed once per build.
 */
const resolvedRootDirs = new Map<string, string>();

/**
 * Resolves the effective `rootDir` for a tsconfig as an absolute path.
 *
 * Returns the user's `rootDir` when declared. Otherwise returns the longest
 * common directory of the config's non-declaration input files, which is what
 * TSF's output layout assumes. With no input files, or a tsconfig that cannot
 * be read, the tsconfig directory is returned.
 *
 * The answer is memoized per tsconfig path until `clearResolvedRootDirs()` is
 * called, so a file added to the config's inputs is not seen before then.
 *
 * @param tsconfigPath - Absolute path to the package's tsconfig.json
 * @param api - An open TypeScript API instance to read the tsconfig with. When
 *   omitted, one is opened for the call and closed before it returns.
 * @returns Absolute effective rootDir
 */
export function resolveRootDir(tsconfigPath: string, api?: API): string {
  const memoized = resolvedRootDirs.get(tsconfigPath);
  if (memoized !== undefined) return memoized;

  let rootDir: string;
  if (api) {
    rootDir = readRootDir(tsconfigPath, api);
  } else {
    const ownApi = new API({ cwd: path.dirname(tsconfigPath) });
    try {
      rootDir = readRootDir(tsconfigPath, ownApi);
    } finally {
      ownApi.close();
    }
  }

  resolvedRootDirs.set(tsconfigPath, rootDir);
  return rootDir;
}

/**
 * Forgets every memoized `resolveRootDir()` answer, so the next call for a
 * tsconfig reads it again. A build calls this when it starts, which is how a
 * watch rebuild sees files added since the last one.
 */
export function clearResolvedRootDirs(): void {
  resolvedRootDirs.clear();
}

/** Reads a tsconfig through an open API instance and applies the three-branch rule. */
function readRootDir(tsconfigPath: string, api: API): string {
  const configDir = path.dirname(tsconfigPath);
  const configFile = api.readConfigFile(tsconfigPath);
  if (configFile.error || !configFile.config) return configDir;

  const parsed = api.parseJsonConfigFileContent(configFile.config, { configDirectory: configDir });
  if (parsed.options.rootDir) return path.resolve(configDir, parsed.options.rootDir);

  const sourceDirs = parsed.fileNames
    .filter((f) => !/\.d\.[cm]?ts$/.test(f))
    .map((f) => path.dirname(path.resolve(f)));
  if (sourceDirs.length === 0) return configDir;

  return commonDirectory(sourceDirs);
}

/** Longest common ancestor directory of absolute directory paths. */
function commonDirectory(dirs: string[]): string {
  let common = dirs[0].split(path.sep);
  for (const dir of dirs.slice(1)) {
    const parts = dir.split(path.sep);
    let i = 0;
    while (i < common.length && i < parts.length && common[i] === parts[i]) i++;
    common = common.slice(0, i);
  }
  return common.join(path.sep) || path.sep;
}
