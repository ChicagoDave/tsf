/**
 * @fileoverview TypeScript 7 compiler adapter (spike)
 * @module tsf/compilers/tsc7
 *
 * Purpose: compiles one package with the TypeScript 7 native compiler through
 * its `typescript/sync` API, producing the same output layout and the same
 * `CompileResult` as the TypeScript 6 adapter in `./tsc`.
 *
 * Public interface:
 * - `createTs7Compiler(typescriptFrom)`: returns a `CompileFn` that loads
 *   TypeScript 7 from the given directory.
 * - `compileWithTs7`: a `CompileFn` that loads TypeScript 7 from the workspace
 *   being built.
 *
 * Owner context: build tooling / compiler orchestration. This adapter is NOT
 * registered in `getCompiler`, the `transpiler` type or the config validator: no
 * TSF config can select it. It exists for the TypeScript 7.1 adapter spike
 * (docs/work/archive/typescript-7-adapter-spike) and is exercised by the 7.1 leg of
 * tests/ts6-compat.test.ts.
 *
 * Invariants it holds, the same ones `./tsc` holds:
 * - The user's tsconfig on disk is read and never written (ADR-0001).
 * - Injected `paths` entries are absolute; `baseUrl`, `moduleResolution: node10`
 *   and `ignoreDeprecations` are never injected, and a user's own removed option
 *   is reported through the diagnostics, never suppressed (ADR-0002).
 * - `rootDir` comes from `resolveRootDir()` when the user omits it and is
 *   honored when declared (ADR-0003).
 * - Every API instance and program it opens is closed before it returns:
 *   TypeScript 7 does not reclaim them by garbage collection.
 *
 * TypeScript 7 is not a dependency of TSF, so its types cannot be imported here.
 * The `Ts7*` interfaces below describe only the slice of the 7.1 API this file
 * calls; tests/ts7-api-probe.test.ts pins that slice against the real package.
 */

import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';
import type { PackageInfo, ResolvedTarget, CompileResult } from '../types';
import * as logger from '../utils/logger';
import { resolveRootDir } from '../utils/tsconfig';
import type { CompileFn } from './index';
import {
  fixBrokenRelativeImports,
  flattenWidenedOutput,
  getOutputEntryPoint,
  getTransitiveDeps,
} from './tsc';

/** A TypeScript 7 diagnostic, as the API returns it (positions are zero-based). */
interface Ts7Diagnostic {
  fileName?: string;
  startPosition?: { line: number; character: number };
  code: number;
  text: string;
}

/**
 * Compiler options in the shape the 7.1 API returns and accepts: enum options
 * are numbers and path options are absolute. tsconfig-style strings are not
 * accepted (the native compiler panics on them).
 */
interface Ts7CompilerOptions {
  outDir?: string;
  rootDir?: string;
  baseUrl?: string;
  module?: number;
  moduleResolution?: number;
  declaration?: boolean;
  declarationMap?: boolean;
  sourceMap?: boolean;
  noEmit?: boolean;
  composite?: boolean;
  paths?: Record<string, string[]>;
  [option: string]: unknown;
}

interface Ts7ParsedConfig {
  fileNames: string[];
  options: Ts7CompilerOptions;
}

interface Ts7Program {
  getConfigFileParsingDiagnostics(): readonly Ts7Diagnostic[];
  getProgramDiagnostics(): readonly Ts7Diagnostic[];
  getGlobalDiagnostics(): readonly Ts7Diagnostic[];
  getSyntacticDiagnostics(): readonly Ts7Diagnostic[];
  getSemanticDiagnostics(): readonly Ts7Diagnostic[];
  getDeclarationDiagnostics(): readonly Ts7Diagnostic[];
  emit(): { emitSkipped: boolean; diagnostics: readonly Ts7Diagnostic[] };
  dispose(): void;
}

interface Ts7Api {
  readConfigFile(file: string): { config: unknown; error?: Ts7Diagnostic };
  parseJsonConfigFileContent(json: unknown, options: { configDirectory: string }): Ts7ParsedConfig;
  createProgram(rootFiles: readonly string[], options: Ts7CompilerOptions): Ts7Program;
  close(): void;
}

/** The slice of `typescript/sync` (TypeScript 7.1) this adapter uses. */
interface Ts7Module {
  API: new (options?: { cwd?: string }) => Ts7Api;
  ModuleKind: Record<string, number | string>;
  flattenDiagnosticMessage(diagnostic: Ts7Diagnostic, newLine: string): string;
  sortAndDeduplicateDiagnostics(diagnostics: readonly Ts7Diagnostic[]): Ts7Diagnostic[];
}

/** A loaded TypeScript 7, or the reason it could not be loaded. */
type Ts7Load = { ok: true; ts7: Ts7Module; version: string } | { ok: false; reason: string };

/** Target `module` names TSF accepts, mapped to the `ModuleKind` member each selects. */
const MODULE_KIND_MEMBER: Record<string, string> = {
  commonjs: 'CommonJS',
  esnext: 'ESNext',
  es2015: 'ES2015',
  es2020: 'ES2020',
  es2022: 'ES2022',
  node16: 'Node16',
  nodenext: 'NodeNext',
  preserve: 'Preserve',
};

const OUTPUT_EXTENSIONS = ['.js', '.d.ts', '.js.map', '.d.ts.map'];

/**
 * Creates a compile function backed by the TypeScript 7 installed in a given place.
 *
 * The returned function compiles one package for one target and writes the
 * emitted `.js`, `.d.ts` and map files under the target's output directory. It
 * never throws for a build problem: a TypeScript 7 that cannot be loaded, an
 * unreadable tsconfig and every compiler diagnostic come back as
 * `{ success: false, diagnostics }`.
 *
 * @param typescriptFrom - Directory whose module resolution finds TypeScript 7
 *   (a directory with `typescript@7` in its `node_modules`, or below one)
 * @returns A `CompileFn` with the same contract as `compile` in `./tsc`
 */
export function createTs7Compiler(typescriptFrom: string): CompileFn {
  return (pkg, target, rootDir, workspacePackages, npmStagingDir) =>
    compileWith(typescriptFrom, pkg, target, rootDir, workspacePackages, npmStagingDir);
}

/**
 * Compiles a package with the TypeScript 7 installed in the workspace being built.
 *
 * @param pkg - Package to compile
 * @param target - Build target configuration
 * @param rootDir - Workspace root directory; TypeScript 7 is resolved from here
 * @param workspacePackages - All workspace packages (for path injection)
 * @param npmStagingDir - Staging directory holding already-built dependencies, for npm builds
 * @returns Compilation result with success status, diagnostics, and output files
 */
export const compileWithTs7: CompileFn = (pkg, target, rootDir, workspacePackages, npmStagingDir) =>
  compileWith(rootDir, pkg, target, rootDir, workspacePackages, npmStagingDir);

/**
 * Loads `typescript/sync` and the package version from a directory.
 * Fails, with a reason a user can act on, when this Node cannot `require()` an
 * ES module, when no TypeScript is found, or when the one found is older than 7.
 */
function loadTs7(typescriptFrom: string): Ts7Load {
  const requireModuleSupported = (process.features as { require_module?: boolean }).require_module === true;
  if (!requireModuleSupported) {
    return {
      ok: false,
      reason: `The TypeScript 7 adapter needs a Node.js that can require() an ES module (20.19 or later, or 22.12 or later); this is ${process.version}.`,
    };
  }

  const requireFrom = createRequire(path.join(typescriptFrom, 'package.json'));
  let version: string;
  try {
    version = (requireFrom('typescript') as { version: string }).version;
  } catch {
    return { ok: false, reason: `Cannot find "typescript" from ${typescriptFrom}.` };
  }
  if (Number(version.split('.')[0]) < 7) {
    return {
      ok: false,
      reason: `The TypeScript 7 adapter needs TypeScript 7 or later; ${typescriptFrom} resolves TypeScript ${version}.`,
    };
  }

  try {
    return { ok: true, ts7: requireFrom('typescript/sync') as Ts7Module, version };
  } catch (err) {
    return {
      ok: false,
      reason: `Cannot load "typescript/sync" from TypeScript ${version} in ${typescriptFrom}: ${(err as Error).message}`,
    };
  }
}

/** Compiles one package for one target with the TypeScript 7 found from `typescriptFrom`. */
function compileWith(
  typescriptFrom: string,
  pkg: PackageInfo,
  target: ResolvedTarget,
  rootDir: string,
  workspacePackages?: Map<string, PackageInfo>,
  npmStagingDir?: string,
): CompileResult {
  const context = `${pkg.name}:${target.name}`;

  const loaded = loadTs7(typescriptFrom);
  if (!loaded.ok) {
    return { success: false, diagnostics: [loaded.reason], outputFiles: [] };
  }
  const { ts7, version } = loaded;

  const api = new ts7.API({ cwd: rootDir });
  try {
    // Read the package's tsconfig. It is parsed in memory and never written back.
    const configFile = api.readConfigFile(pkg.tsconfig);
    if (configFile.error) {
      return {
        success: false,
        diagnostics: [ts7.flattenDiagnosticMessage(configFile.error, '\n')],
        outputFiles: [],
      };
    }
    const tsconfigDir = path.dirname(pkg.tsconfig);
    const parsedConfig = api.parseJsonConfigFileContent(configFile.config, { configDirectory: tsconfigDir });

    const outDir = target.config.outDir
      ? path.resolve(pkg.path, target.config.outDir)
      : parsedConfig.options.outDir;

    const moduleKind = resolveModuleKind(ts7, target.config.module);

    // The compiler's default `module` differs between TypeScript majors. TSF does
    // not pin it (the target is the place to say so), but a build whose format is
    // decided by the compiler version deserves a warning.
    if (moduleKind === undefined && parsedConfig.options.module === undefined) {
      logger.warn(
        `Neither the target nor tsconfig sets "module"; output format follows TypeScript ${version}'s default. Set "module" on the target.`,
        context,
      );
    }

    // Pin rootDir to what TSF's output layout assumes (the common source
    // directory) when the user leaves it to the compiler default (ADR-0003).
    const pinnedRootDir = parsedConfig.options.rootDir
      ? path.resolve(tsconfigDir, parsedConfig.options.rootDir)
      : resolveRootDir(pkg.tsconfig);

    const overrides: Ts7CompilerOptions = {
      outDir,
      ...(moduleKind !== undefined && { module: moduleKind }),
      ...(parsedConfig.options.rootDir === undefined && { rootDir: pinnedRootDir }),
      declaration: target.config.declarations ?? parsedConfig.options.declaration ?? false,
      declarationMap: target.config.declarationMap ?? parsedConfig.options.declarationMap ?? false,
      sourceMap: target.config.sourceMap ?? parsedConfig.options.sourceMap ?? false,
      noEmit: false,
      composite: false,
    };

    // TypeScript 7 accepts `moduleResolution: bundler` with `module: commonjs`
    // and has no node10, so there is no resolution downgrade here (ADR-0002).

    // Make workspace packages resolvable by injecting ABSOLUTE `paths` entries,
    // never a `baseUrl` (ADR-0002 Decisions 1-2). The user's own `paths`, if any,
    // are left exactly as written.
    const isRelativeBuild = target.config.imports === 'relative';
    const currentPaths: Record<string, string[]> = { ...(parsedConfig.options.paths || {}) };

    if (workspacePackages && isRelativeBuild && npmStagingDir) {
      // npm/relative build: point at the staging directory, where upstream
      // dependencies have already been compiled, overriding any source-pointing entry.
      const transitiveDeps = getTransitiveDeps(pkg.name, workspacePackages);
      for (const [depName, depPkg] of workspacePackages) {
        if (depName === pkg.name) continue;
        if (!transitiveDeps.has(depName)) continue;

        const depStagingDir = path.join(npmStagingDir, depName.replace(/^@/, ''));
        const dtsEntry = getOutputEntryPoint(depPkg).replace(/\.js$/, '.d.ts');
        const absEntry = path.resolve(depStagingDir, dtsEntry);

        currentPaths[depName] = [absEntry];
        currentPaths[depName + '/*'] = [path.resolve(depStagingDir, '*')];
        logger.verbose(`Added staging path: ${depName} → ${absEntry}`, context);
      }
      overrides.paths = currentPaths;
    } else if (workspacePackages && !isRelativeBuild) {
      // Local build: point at dependency sources, transitively, unless the user
      // already declared an entry for the package.
      const transitiveDeps = getTransitiveDeps(pkg.name, workspacePackages);
      for (const [depName, depPkg] of workspacePackages) {
        if (depName === pkg.name) continue;
        if (!transitiveDeps.has(depName)) continue;

        if (!currentPaths[depName]) {
          const absEntry = path.resolve(depPkg.path, depPkg.entryPoint);
          currentPaths[depName] = [absEntry];
          currentPaths[depName + '/*'] = [path.resolve(depPkg.path, path.dirname(depPkg.entryPoint), '*')];
          logger.verbose(`Added workspace path: ${depName} → ${absEntry}`, context);
        }
      }
      overrides.paths = currentPaths;
    }

    // Widen rootDir to the workspace root if any path entry resolves outside the
    // package's rootDir. This is the same check `compile` in ./tsc makes; the two
    // copies are the duplication open issue 3 tracks.
    if (Object.keys(currentPaths).length > 0) {
      const pathsBase = parsedConfig.options.baseUrl
        ? path.resolve(tsconfigDir, parsedConfig.options.baseUrl)
        : tsconfigDir;

      let needsWiderRoot = false;
      for (const entries of Object.values(currentPaths)) {
        for (const entry of entries) {
          if (entry.includes('*')) continue;
          const resolved = path.resolve(pathsBase, entry);
          if (!resolved.startsWith(pinnedRootDir + path.sep) && resolved !== pinnedRootDir) {
            needsWiderRoot = true;
            break;
          }
        }
        if (needsWiderRoot) break;
      }

      if (needsWiderRoot) {
        overrides.rootDir = rootDir;
        logger.verbose(`Widened rootDir to workspace root for cross-package resolution`, context);
      }
    }

    const compilerOptions: Ts7CompilerOptions = { ...parsedConfig.options, ...overrides };
    logger.verbose(
      `Compiling with TypeScript ${version}, module=${String(ts7.ModuleKind[compilerOptions.module as number])}, outDir=${outDir}`,
      context,
    );

    const program = api.createProgram(parsedConfig.fileNames, compilerOptions);
    let emitSkipped: boolean;
    let diagnostics: Ts7Diagnostic[];
    try {
      const emitResult = program.emit();
      emitSkipped = emitResult.emitSkipped;
      diagnostics = collectDiagnostics(ts7, program, compilerOptions.declaration === true, emitResult.diagnostics);
    } finally {
      program.dispose();
    }

    // A widened rootDir makes the compiler mirror the workspace tree under outDir;
    // keep this package's own files and move them to the outDir root.
    if (overrides.rootDir === rootDir && outDir) {
      flattenWidenedOutput(outDir, rootDir, pkg, context);
    }

    // npm/relative builds can leave relative specifiers that still name the
    // stripped rootDir segment; repoint the ones whose target does not exist.
    if (isRelativeBuild && outDir) {
      fixBrokenRelativeImports(outDir, context);
    }

    const diagnosticMessages = diagnostics.map((d) => formatDiagnostic(ts7, d, rootDir));
    const outputFiles: string[] = [];
    if (outDir) {
      collectOutputFiles(outDir, outputFiles);
    }

    const success = !emitSkipped && diagnosticMessages.length === 0;
    return { success, diagnostics: diagnosticMessages, outputFiles };
  } finally {
    api.close();
  }
}

/** Maps a target's `module` name to TypeScript 7's `ModuleKind` number; undefined when unset or unknown. */
function resolveModuleKind(ts7: Ts7Module, module?: string): number | undefined {
  if (!module) return undefined;
  const member = MODULE_KIND_MEMBER[module.toLowerCase()];
  if (member === undefined) return undefined;
  const kind = ts7.ModuleKind[member];
  return typeof kind === 'number' ? kind : undefined;
}

/**
 * Gathers what TypeScript 6's `getPreEmitDiagnostics` returned in one call, plus
 * the emit diagnostics. TypeScript 7 reports an options error from both the
 * program and the global call, so the union is deduplicated.
 */
function collectDiagnostics(
  ts7: Ts7Module,
  program: Ts7Program,
  declarations: boolean,
  emitDiagnostics: readonly Ts7Diagnostic[],
): Ts7Diagnostic[] {
  return ts7.sortAndDeduplicateDiagnostics([
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getProgramDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics(),
    ...(declarations ? program.getDeclarationDiagnostics() : []),
    ...emitDiagnostics,
  ]);
}

/** Formats a diagnostic the way ./tsc does: `file(line,col): error TSnnnn: message`, or the bare message without a file. */
function formatDiagnostic(ts7: Ts7Module, diagnostic: Ts7Diagnostic, rootDir: string): string {
  const message = ts7.flattenDiagnosticMessage(diagnostic, '\n');
  if (diagnostic.fileName && diagnostic.startPosition) {
    const { line, character } = diagnostic.startPosition;
    const fileName = path.relative(rootDir, diagnostic.fileName);
    return `${fileName}(${line + 1},${character + 1}): error ${diagnostic.code ? 'TS' + diagnostic.code : ''}: ${message}`;
  }
  return message;
}

/** Appends every emitted file under `dir` (JavaScript, declarations and their maps), found with `fs`. */
function collectOutputFiles(dir: string, files: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectOutputFiles(fullPath, files);
    } else if (OUTPUT_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) {
      files.push(fullPath);
    }
  }
}
