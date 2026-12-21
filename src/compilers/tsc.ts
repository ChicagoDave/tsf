/**
 * @fileoverview TypeScript compiler (tsc) adapter
 * @module tsf/compilers/tsc
 *
 * Purpose: compiles one package for one target with TSF's own TypeScript 7,
 * through its `typescript/sync` API. This is the default transpiler for TSF:
 * full type checking, declaration files and source maps.
 *
 * Public interface: `compile`, a `CompileFn`.
 *
 * Owner context: build tooling / compiler orchestration.
 *
 * Invariants:
 * - The user's tsconfig on disk is read and never written (ADR-0001).
 * - Injected `paths` entries are absolute; `baseUrl`, `moduleResolution: node10`
 *   and `ignoreDeprecations` are never injected, and an option the user set that
 *   TypeScript has removed is reported through the diagnostics, never
 *   suppressed (ADR-0002).
 * - `rootDir` comes from `resolveRootDir()` when the user omits it and is
 *   honored when declared (ADR-0003).
 * - The API instance and the program it opens are closed before `compile`
 *   returns: TypeScript does not reclaim them by garbage collection.
 *
 * @example
 * ```typescript
 * const result = compile(pkg, target, rootDir, packages);
 * if (!result.success) {
 *   result.diagnostics.forEach(d => console.error(d));
 * }
 * ```
 */

import * as fs from 'fs';
import * as path from 'path';
import { version as typescriptVersion } from 'typescript';
import { API, ModuleKind, flattenDiagnosticMessage } from 'typescript/sync';
import type { Diagnostic, RawCompilerOptions } from 'typescript/sync';
import type { PackageInfo, ResolvedTarget, CompileResult } from '../types';
import * as logger from '../utils/logger';
import { resolveRootDir } from '../utils/tsconfig';
import { collectDiagnostics, formatDiagnostic } from './diagnostics';
import {
  fixBrokenRelativeImports,
  flattenWidenedOutput,
  getOutputEntryPoint,
  getTransitiveDeps,
} from './output-layout';

/** Target `module` names TSF accepts, mapped to the `ModuleKind` each selects. */
const MODULE_KINDS: Record<string, ModuleKind> = {
  commonjs: ModuleKind.CommonJS,
  esnext: ModuleKind.ESNext,
  es2015: ModuleKind.ES2015,
  es2020: ModuleKind.ES2020,
  es2022: ModuleKind.ES2022,
  node16: ModuleKind.Node16,
  nodenext: ModuleKind.NodeNext,
  preserve: ModuleKind.Preserve,
};

const OUTPUT_EXTENSIONS = ['.js', '.d.ts', '.js.map', '.d.ts.map'];

/**
 * Compiles a package with the TypeScript compiler and writes the emitted `.js`,
 * `.d.ts` and map files under the target's output directory.
 *
 * It never throws for a build problem: an unreadable tsconfig and every
 * compiler diagnostic come back as `{ success: false, diagnostics }`.
 *
 * @param pkg - Package to compile
 * @param target - Build target configuration
 * @param rootDir - Workspace root directory
 * @param workspacePackages - All workspace packages (for path injection)
 * @param npmStagingDir - Staging directory holding already-built dependencies, for npm builds
 * @returns Compilation result with success status, diagnostics, and output files
 */
export function compile(
  pkg: PackageInfo,
  target: ResolvedTarget,
  rootDir: string,
  workspacePackages?: Map<string, PackageInfo>,
  npmStagingDir?: string,
): CompileResult {
  const context = `${pkg.name}:${target.name}`;

  const api = new API({ cwd: rootDir });
  try {
    // Read the package's tsconfig. It is parsed in memory and never written back.
    const configFile = api.readConfigFile(pkg.tsconfig);
    if (configFile.error) {
      return {
        success: false,
        diagnostics: [flattenDiagnosticMessage(configFile.error, '\n')],
        outputFiles: [],
      };
    }
    const tsconfigDir = path.dirname(pkg.tsconfig);
    const parsedConfig = api.parseJsonConfigFileContent(configFile.config, { configDirectory: tsconfigDir });

    const outDir = target.config.outDir
      ? path.resolve(pkg.path, target.config.outDir)
      : parsedConfig.options.outDir;

    const moduleKind = resolveModuleKind(target.config.module);

    // TSF does not pin `module` (the target is the place to say so), but a build
    // whose format is decided by the compiler's default deserves a warning.
    if (moduleKind === undefined && parsedConfig.options.module === undefined) {
      logger.warn(
        `Neither the target nor tsconfig sets "module"; output format follows TypeScript ${typescriptVersion}'s default. Set "module" on the target.`,
        context,
      );
    }

    // Pin rootDir to what TSF's output layout assumes (the common source
    // directory) when the user leaves it to the compiler default (ADR-0003).
    const pinnedRootDir = parsedConfig.options.rootDir
      ? path.resolve(tsconfigDir, parsedConfig.options.rootDir)
      : resolveRootDir(pkg.tsconfig, api);

    const overrides: RawCompilerOptions = {
      ...(outDir !== undefined && { outDir }),
      ...(moduleKind !== undefined && { module: moduleKind }),
      ...(parsedConfig.options.rootDir === undefined && { rootDir: pinnedRootDir }),
      declaration: target.config.declarations ?? parsedConfig.options.declaration ?? false,
      declarationMap: target.config.declarationMap ?? parsedConfig.options.declarationMap ?? false,
      sourceMap: target.config.sourceMap ?? parsedConfig.options.sourceMap ?? false,
      noEmit: false,
      composite: false,
    };

    // Make workspace packages resolvable by injecting ABSOLUTE `paths` entries,
    // never a `baseUrl` (ADR-0002 Decisions 1-2). The user's own `paths`, if any,
    // are left exactly as written.
    const isRelativeBuild = target.config.imports === 'relative';
    const currentPaths: Record<string, string[]> = { ...(parsedConfig.options.paths || {}) };

    if (workspacePackages && isRelativeBuild && npmStagingDir) {
      // npm/relative build: point at the staging directory, where upstream
      // dependencies have already been compiled, overriding any source-pointing
      // entry. The compiler still emits bare specifiers, which the post-compile
      // import transformer rewrites to relative paths.
      const transitiveDeps = getTransitiveDeps(pkg.name, workspacePackages);
      for (const [depName, depPkg] of workspacePackages) {
        if (depName === pkg.name) continue;
        if (!transitiveDeps.has(depName)) continue;

        const depStagingDir = path.join(npmStagingDir, depName.replace(/^@/, ''));
        const dtsEntry = getOutputEntryPoint(depPkg, api).replace(/\.js$/, '.d.ts');
        const absEntry = path.resolve(depStagingDir, dtsEntry);

        currentPaths[depName] = [absEntry];
        currentPaths[depName + '/*'] = [path.resolve(depStagingDir, '*')];
        logger.verbose(`Added staging path: ${depName} → ${absEntry}`, context);
      }
      overrides.paths = currentPaths;
    } else if (workspacePackages && !isRelativeBuild) {
      // Local build: point at dependency sources, transitively (the compiler
      // follows source paths and has to resolve imports inside them too), unless
      // the user already declared an entry for the package.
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
    // package's rootDir; the compiler fails otherwise. Relative entries (only the
    // user's own can be relative) resolve against the tsconfig directory.
    if (Object.keys(currentPaths).length > 0) {
      let needsWiderRoot = false;
      for (const entries of Object.values(currentPaths)) {
        for (const entry of entries) {
          if (entry.includes('*')) continue;
          const resolved = path.resolve(tsconfigDir, entry);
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

    const compilerOptions: RawCompilerOptions = { ...parsedConfig.options, ...overrides };
    logger.verbose(
      `Compiling with TypeScript ${typescriptVersion}, module=${moduleName(compilerOptions.module)}, outDir=${outDir}`,
      context,
    );

    const program = api.createProgram(parsedConfig.fileNames, compilerOptions);
    let emitSkipped: boolean;
    let diagnostics: Diagnostic[];
    try {
      const emitResult = program.emit();
      emitSkipped = emitResult.emitSkipped;
      diagnostics = collectDiagnostics(program, compilerOptions.declaration === true, emitResult.diagnostics);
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

    const diagnosticMessages = diagnostics.map((d) => formatDiagnostic(d, rootDir));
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

/** Maps a target's `module` name to a `ModuleKind`; undefined when unset or unknown. */
function resolveModuleKind(module?: string): ModuleKind | undefined {
  if (!module) return undefined;
  return MODULE_KINDS[module.toLowerCase()];
}

/** The `ModuleKind` member name for a log line; `default` when `module` is unset. */
function moduleName(kind: ModuleKind | undefined): string {
  return kind === undefined ? 'default' : ModuleKind[kind];
}

/** Appends every emitted file under `dir` (JavaScript, declarations and their maps). */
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
