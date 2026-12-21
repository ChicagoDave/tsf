/**
 * @fileoverview esbuild transpilation adapter
 * @module tsf/compilers/esbuild
 *
 * Fast TypeScript transpilation using esbuild, with trade-offs:
 * - No type checking (use `tsf check` or `typeCheck: true`)
 * - No declaration file emission by esbuild itself; when a target asks for
 *   declarations, a declaration-only pass through TSF's own TypeScript writes them
 * - Simpler output (no project references, no incremental)
 *
 * Public interface: `compileWithEsbuild`, a `CompileFn`.
 * Owner context: build tooling / compiler orchestration.
 *
 * Invariants: the user's tsconfig is read and never written (ADR-0001); the
 * declaration pass takes `rootDir` from `resolveRootDir()` when the user omits
 * it (ADR-0003); the TypeScript API instance opened for a compile is closed
 * before it returns.
 *
 * Best for:
 * - Development builds where speed matters
 * - Packages with existing type coverage
 * - CI pipelines with separate type-check step
 *
 * @example
 * ```typescript
 * const result = compileWithEsbuild(pkg, target, rootDir);
 * // result.outputFiles contains .js and .js.map files
 * ```
 */

import * as fs from 'fs';
import * as path from 'path';
import { API, flattenDiagnosticMessage } from 'typescript/sync';
import type { Diagnostic, ParsedCommandLine, RawCompilerOptions } from 'typescript/sync';
import type { PackageInfo, ResolvedTarget, CompileResult } from '../types';
import * as logger from '../utils/logger';
import { resolveRootDir } from '../utils/tsconfig';
import { loadEsbuild } from '../utils/esbuild-loader';
import { collectDiagnostics } from './diagnostics';

/**
 * Compiles a package using esbuild for fast transpilation.
 *
 * esbuild strips types but does not emit .d.ts files. If `declarations: true`
 * is set, a declaration-only pass through the TypeScript API runs after esbuild
 * and writes the declaration files into the same output directory.
 *
 * It never throws for a build problem: esbuild errors and the declaration
 * pass's diagnostics come back as `{ success: false, diagnostics }`.
 *
 * @param pkg - Package to compile
 * @param target - Build target configuration
 * @param rootDir - Workspace root directory
 * @param workspacePackages - Workspace packages (marked as external)
 * @returns Compilation result
 */
export function compileWithEsbuild(
  pkg: PackageInfo,
  target: ResolvedTarget,
  rootDir: string,
  workspacePackages?: Map<string, PackageInfo>,
): CompileResult {
  const esb = loadEsbuild();
  const context = `${pkg.name}:${target.name}`;
  const outDir = target.config.outDir
    ? path.resolve(pkg.path, target.config.outDir)
    : path.resolve(pkg.path, 'dist');

  // Resolve format from target config
  const format = resolveFormat(target.config.module, target.config.format);

  // One TypeScript API instance serves the tsconfig read and the declaration
  // pass; it is closed before this function returns.
  const api = new API({ cwd: rootDir });
  try {
    return compileWith(api, esb, pkg, target, outDir, format, context, workspacePackages);
  } finally {
    api.close();
  }
}

/** Transpiles with esbuild and, when asked, emits declarations through an open API instance. */
function compileWith(
  api: API,
  esb: ReturnType<typeof loadEsbuild>,
  pkg: PackageInfo,
  target: ResolvedTarget,
  outDir: string,
  format: 'cjs' | 'esm' | 'iife',
  context: string,
  workspacePackages?: Map<string, PackageInfo>,
): CompileResult {
  // Find source files. The tsconfig is parsed in memory and never written back.
  const configFile = api.readConfigFile(pkg.tsconfig);
  const parsedConfig = api.parseJsonConfigFileContent(configFile.config || {}, {
    configDirectory: path.dirname(pkg.tsconfig),
  });
  const entryPoints = parsedConfig.fileNames;

  // Workspace package names to mark as external
  const external: string[] = [...(target.config.external || [])];
  if (workspacePackages) {
    for (const depName of workspacePackages.keys()) {
      if (depName !== pkg.name) {
        external.push(depName);
      }
    }
  }

  logger.verbose(`esbuild: ${entryPoints.length} files, format=${format}`, context);

  try {
    const result = esb.buildSync({
      entryPoints,
      outdir: outDir,
      format,
      platform: 'node',
      sourcemap: target.config.sourceMap ?? false,
      external,
      logLevel: 'silent',
      // Transpile only — each file individually, no bundling
      bundle: false,
      // Preserve directory structure relative to source root
      outbase: path.dirname(path.resolve(pkg.path, pkg.entryPoint)),
    });

    const diagnostics: string[] = [];
    if (result.errors.length > 0) {
      for (const err of result.errors) {
        diagnostics.push(formatEsbuildMessage(err));
      }
      return { success: false, diagnostics, outputFiles: [] };
    }

    for (const warn of result.warnings) {
      logger.warn(formatEsbuildMessage(warn), context);
    }

    // Emit declarations separately if requested
    let declarationsOk = true;
    if (target.config.declarations) {
      logger.verbose('Running a declaration-only TypeScript pass for declarations', context);
      const declResult = emitDeclarationsOnly(api, pkg, target, outDir, parsedConfig);
      diagnostics.push(...declResult.diagnostics);
      declarationsOk = declResult.success;
    }

    // Collect output files once, after both passes, so each file is listed once.
    const outputFiles: string[] = [];
    collectFiles(outDir, outputFiles);

    return { success: declarationsOk, diagnostics, outputFiles };
  } catch (err: any) {
    return {
      success: false,
      diagnostics: [err.message || String(err)],
      outputFiles: [],
    };
  }
}

function resolveFormat(module?: string, format?: string): 'cjs' | 'esm' | 'iife' {
  if (format === 'iife') return 'iife';
  if (format === 'esm' || format === 'esmodule') return 'esm';
  if (format === 'cjs' || format === 'commonjs') return 'cjs';

  if (module) {
    const lower = module.toLowerCase();
    if (lower === 'commonjs') return 'cjs';
    if (lower.startsWith('es') || lower === 'nodenext' || lower === 'node16') return 'esm';
  }

  return 'cjs';
}

function formatEsbuildMessage(msg: { text: string; location?: { file?: string; line?: number; column?: number } | null }): string {
  if (msg.location?.file) {
    return `${msg.location.file}(${msg.location.line},${msg.location.column}): ${msg.text}`;
  }
  return msg.text;
}

function collectFiles(dir: string, files: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, files);
    } else if (/\.(js|mjs|cjs|d\.ts|js\.map|d\.ts\.map)$/.test(entry.name)) {
      files.push(full);
    }
  }
}

/** Formats a declaration-pass diagnostic as `file(line,col): message`, or the bare message without a file. */
function formatDeclarationDiagnostic(diagnostic: Diagnostic): string {
  const message = flattenDiagnosticMessage(diagnostic, '\n');
  if (diagnostic.fileName && diagnostic.startPosition) {
    const { line, character } = diagnostic.startPosition;
    return `${diagnostic.fileName}(${line + 1},${character + 1}): ${message}`;
  }
  return message;
}

/**
 * Emits `.d.ts` files (and declaration maps when the target asks) for a package
 * into the directory esbuild wrote its JavaScript to, without emitting JavaScript.
 *
 * @param api - Open TypeScript API instance; the program it creates is disposed here
 * @param pkg - Package whose declarations are emitted
 * @param target - Build target (read for `declarationMap`)
 * @param outDir - Absolute output directory
 * @param parsedConfig - The package's parsed tsconfig
 * @returns Whether the pass succeeded, and its formatted diagnostics
 */
function emitDeclarationsOnly(
  api: API,
  pkg: PackageInfo,
  target: ResolvedTarget,
  outDir: string,
  parsedConfig: ParsedCommandLine,
): { success: boolean; diagnostics: string[] } {
  const options: RawCompilerOptions = {
    ...parsedConfig.options,
    // Same pin as the tsc adapter: the compiler's default rootDir (the tsconfig
    // directory) would place .d.ts files under outDir/src while esbuild emits from outbase.
    ...(parsedConfig.options.rootDir === undefined && { rootDir: resolveRootDir(pkg.tsconfig, api) }),
    outDir,
    declaration: true,
    declarationMap: target.config.declarationMap ?? false,
    emitDeclarationOnly: true,
    noEmit: false,
  };

  const program = api.createProgram(parsedConfig.fileNames, options);
  let emitSkipped: boolean;
  let diagnostics: string[];
  try {
    const emitResult = program.emit();
    emitSkipped = emitResult.emitSkipped;
    diagnostics = collectDiagnostics(program, true, emitResult.diagnostics).map(formatDeclarationDiagnostic);
  } finally {
    program.dispose();
  }

  return { success: !emitSkipped && diagnostics.length === 0, diagnostics };
}
