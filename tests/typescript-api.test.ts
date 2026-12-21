/**
 * @fileoverview Real-path pin on the part of the TypeScript API that TSF calls
 * @module tsf/tests/typescript-api
 *
 * Purpose: records, as executable assertions, how TypeScript's `typescript/sync`
 * API behaves where TSF depends on it: config parsing, program creation,
 * diagnostics, emit (full and declaration-only), single-module transpile, and
 * the options TypeScript 7 removed. Nothing is stubbed: every case talks to the
 * native compiler of TSF's own `typescript` dependency and asserts on what it
 * returned and on the files it wrote.
 *
 * Public interface: none; this is a Vitest suite.
 *
 * Owner context: build tooling / compiler orchestration. Microsoft has not
 * stated that this API is stable, so TSF's dependency range is tilde and this
 * suite is the gate for moving it (ADR-0004): a TypeScript upgrade that changes
 * a call TSF makes fails here first.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import * as typescript from 'typescript';
import * as ts from 'typescript/sync';

const REPO_ROOT = path.resolve(__dirname, '..');
const TMP = path.resolve(__dirname, '.typescript-api-tmp');

/** A tsconfig with no option TypeScript 7 removed; the same shape the compile-adapters suite uses. */
const CLEAN_OPTIONS: Record<string, unknown> = {
  target: 'ES2022',
  module: 'nodenext',
  moduleResolution: 'nodenext',
  rootDir: 'src',
  outDir: 'dist',
  declaration: true,
  strict: true,
  skipLibCheck: true,
  types: [],
};

const GOOD_SOURCE = 'export const greet = (name: string): string => `hi ${name}`;\n';
const BAD_SOURCE = GOOD_SOURCE + 'export const bad: number = "x";\n';

/**
 * Writes a one-package project under TMP and returns its tsconfig path.
 * @param compilerOptions - the tsconfig's compilerOptions, as a user would write them
 * @param source - contents of src/index.ts
 */
function writeProject(compilerOptions: Record<string, unknown>, source: string = GOOD_SOURCE): string {
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.mkdirSync(path.join(TMP, 'src'), { recursive: true });
  fs.writeFileSync(path.join(TMP, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }));
  fs.writeFileSync(path.join(TMP, 'src', 'index.ts'), source);
  const tsconfig = path.join(TMP, 'tsconfig.json');
  fs.writeFileSync(tsconfig, JSON.stringify({ compilerOptions, include: ['src/**/*'] }, null, 2));
  return tsconfig;
}

/** The diagnostic codes a program reports before emit, across every per-kind call. */
function preEmitCodes(program: ts.Program): number[] {
  return [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getProgramDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics(),
  ].map((d) => d.code);
}

describe('typescript api: the package TSF depends on', () => {
  it('is TypeScript 7.1, and its root export holds only version strings, no compiler API', () => {
    expect(typescript.version).toMatch(/^7\.1\./);
    // Read with require(), as TSF's CommonJS output reads it, so no ES module interop keys are added.
    const root: Record<string, unknown> = createRequire(__filename)('typescript');
    expect(Object.keys(root)).toHaveLength(2);
    expect(Object.values(root).every((value) => typeof value === 'string')).toBe(true);
  });

  it('is declared as a tilde dependency with no peer dependency', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf-8'));
    expect(manifest.dependencies.typescript).toMatch(/^~7\.1\.\d+$/);
    expect(manifest.peerDependencies).toBeUndefined();
  });
});

describe('typescript api: sync API under TypeScript ' + typescript.version, () => {
  let api: ts.API;

  beforeAll(() => {
    api = new ts.API({ cwd: REPO_ROOT });
  });

  beforeEach(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  afterAll(() => {
    api.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  // What one API instance costs: the bound only fails if the cost stops being
  // negligible beside a compile.
  it('opens, answers one request and closes a fresh instance in well under a second', () => {
    const started = process.hrtime.bigint();
    const fresh = new ts.API({ cwd: REPO_ROOT });
    let strict: unknown;
    try {
      const parsed = fresh.parseConfigFileTextToJson('tsconfig.json', '{"compilerOptions":{"strict":true}}');
      strict = (parsed.config as { compilerOptions: { strict: boolean } }).compilerOptions.strict;
    } finally {
      fresh.close();
    }
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

    expect(strict).toBe(true);
    expect(elapsedMs).toBeLessThan(1000);
  });

  describe('tsconfig discovery', () => {
    it('createProgram does not find a tsconfig: no root files and no options unless given', () => {
      writeProject(CLEAN_OPTIONS);
      const here = new ts.API({ cwd: TMP });
      try {
        const program = here.createProgram([], {});
        expect(program.getRootFileNames()).toEqual([]);
        expect(program.getCompilerOptions()).toEqual({});
        program.dispose();
      } finally {
        here.close();
      }
    });

    it('parseConfigFile reads and parses in one call and supplies the root files', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);

      const parsed = api.parseConfigFile(tsconfig);

      expect(parsed.errors).toEqual([]);
      expect(parsed.fileNames).toEqual([path.join(TMP, 'src', 'index.ts')]);
    });

    it('readConfigFile + parseJsonConfigFileContent, the pair TSF uses, differ from it only in configFilePath', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);
      const oneCall = api.parseConfigFile(tsconfig);

      const read = api.readConfigFile(tsconfig);
      const byDirectory = api.parseJsonConfigFileContent(read.config, { configDirectory: TMP });
      const byFileName = api.parseJsonConfigFileContent(read.config, { configFileName: tsconfig });

      expect(read.error).toBeUndefined();
      expect(byDirectory.fileNames).toEqual(oneCall.fileNames);
      // Given only a directory, the parse has no config file to name; given the file, it matches the one-call form.
      expect(oneCall.options.configFilePath).toBe(tsconfig);
      expect(byDirectory.options).toEqual({ ...oneCall.options, configFilePath: undefined });
      expect(byDirectory.options).not.toHaveProperty('configFilePath');
      expect(byFileName.options).toEqual(oneCall.options);
    });
  });

  describe('option and diagnostic shapes', () => {
    it('parsed options carry enum numbers and absolute paths; raw keeps the user strings', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);

      const parsed = api.parseConfigFile(tsconfig);

      expect(parsed.options.module).toBe(ts.ModuleKind.NodeNext);
      expect(parsed.options.moduleResolution).toBe(ts.ModuleResolutionKind.NodeNext);
      expect(parsed.options.target).toBe(ts.ScriptTarget.ES2022);
      expect(parsed.options.rootDir).toBe(path.join(TMP, 'src'));
      expect(parsed.options.outDir).toBe(path.join(TMP, 'dist'));
      expect((parsed.raw as { compilerOptions: Record<string, unknown> }).compilerOptions.module).toBe('nodenext');
    });

    it('createProgram rejects tsconfig-style string enums by throwing, and the instance stays usable', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);
      const entry = path.join(TMP, 'src', 'index.ts');

      expect(() => api.createProgram([entry], { target: 'ES2022' } as never)).toThrow(/is string, not float64/);

      expect(api.parseConfigFile(tsconfig).fileNames).toEqual([entry]);
    });

    it('a type error arrives as a semantic diagnostic with file, zero-based position, code and text', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS, BAD_SOURCE);
      const parsed = api.parseConfigFile(tsconfig);

      const program = api.createProgram(parsed.fileNames, parsed.options);
      const semantic = program.getSemanticDiagnostics();

      expect(semantic).toHaveLength(1);
      expect(semantic[0]).toMatchObject({
        fileName: path.join(TMP, 'src', 'index.ts'),
        code: 2322,
        category: ts.DiagnosticCategory.Error,
        startPosition: { line: 1, character: 13 },
        text: "Type 'string' is not assignable to type 'number'.",
      });
      expect(program.getSyntacticDiagnostics()).toEqual([]);
      expect(program.getProgramDiagnostics()).toEqual([]);
      expect(program.getGlobalDiagnostics()).toEqual([]);
      expect(program.getConfigFileParsingDiagnostics()).toEqual([]);
      program.dispose();
    });

    it('flattenDiagnosticMessage returns the text, and formatDiagnostics a one-based position relative to cwd', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS, BAD_SOURCE);
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);
      const [diagnostic] = program.getSemanticDiagnostics();

      expect(ts.flattenDiagnosticMessage(diagnostic, '\n')).toBe("Type 'string' is not assignable to type 'number'.");
      // Line and column are one-based in the formatted text; the path is relative to the API's cwd.
      expect(ts.formatDiagnostics([diagnostic], program).trim()).toBe(
        `${path.relative(REPO_ROOT, path.join(TMP, 'src', 'index.ts'))}(2,14): error TS2322: Type 'string' is not assignable to type 'number'.`,
      );
      program.dispose();
    });
  });

  describe('emit', () => {
    it('writes .js and .d.ts to disk itself and returns their paths, not their contents', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);

      const result = program.emit();
      program.dispose();

      const js = path.join(TMP, 'dist', 'index.js');
      const dts = path.join(TMP, 'dist', 'index.d.ts');
      expect(result.emitSkipped).toBe(false);
      expect(result.diagnostics).toEqual([]);
      expect([...result.emittedFiles].sort()).toEqual([dts, js].sort());
      expect(result.fileSystem).toBeUndefined();
      expect(fs.readFileSync(js, 'utf-8')).toContain('exports.greet');
      expect(fs.readFileSync(dts, 'utf-8')).toContain('export declare const greet: (name: string) => string;');
    });

    it('honors an overridden outDir and module passed as enum numbers, the way the adapter passes them', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);
      const parsed = api.parseConfigFile(tsconfig);
      const outDir = path.join(TMP, 'out-esm');
      const program = api.createProgram(parsed.fileNames, {
        ...parsed.options,
        outDir,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      });

      const result = program.emit();
      program.dispose();

      expect(result.emitSkipped).toBe(false);
      expect(fs.readFileSync(path.join(outDir, 'index.js'), 'utf-8')).toContain('export const greet');
      expect(fs.existsSync(path.join(TMP, 'dist'))).toBe(false);
    });

    it('still emits when the program has a type error, as tsc does without noEmitOnError', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS, BAD_SOURCE);
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);

      const result = program.emit();
      program.dispose();

      expect(result.emitSkipped).toBe(false);
      expect(fs.existsSync(path.join(TMP, 'dist', 'index.js'))).toBe(true);
    });
  });

  // The esbuild adapter's declaration pass.
  describe('declaration-only emit', () => {
    it('writes .d.ts files and their maps and no .js when the program sets emitDeclarationOnly', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, {
        ...parsed.options,
        declaration: true,
        declarationMap: true,
        emitDeclarationOnly: true,
        noEmit: false,
      });

      const result = program.emit();
      program.dispose();

      expect(result.emitSkipped).toBe(false);
      expect(result.diagnostics).toEqual([]);
      expect(fs.readdirSync(path.join(TMP, 'dist')).sort()).toEqual(['index.d.ts', 'index.d.ts.map']);
      expect(fs.readFileSync(path.join(TMP, 'dist', 'index.d.ts'), 'utf-8')).toContain(
        'export declare const greet: (name: string) => string;',
      );
    });
  });

  // The rollup bundler's type-stripping fallback.
  describe('transpileModule', () => {
    it('strips types and keeps ES module syntax when given ModuleKind.ESNext as an enum number', () => {
      const result = api.transpileModule(GOOD_SOURCE, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
        fileName: 'index.ts',
      });

      expect(result.outputText).toBe('export const greet = (name) => `hi ${name}`;\n');
      expect(result.sourceMapText).toBeUndefined();
    });

    it('returns a source map as JSON text when sourceMap is set', () => {
      const result = api.transpileModule(GOOD_SOURCE, {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, sourceMap: true },
        fileName: 'index.ts',
      });

      expect(JSON.parse(result.sourceMapText as string)).toMatchObject({ version: 3, sources: ['index.ts'] });
    });
  });

  // The options TypeScript 7 removed, and bundler resolution with commonjs output.
  describe("a user's removed options", () => {
    it('baseUrl parses without error and is reported by the program as TS5102', () => {
      const tsconfig = writeProject({ ...CLEAN_OPTIONS, baseUrl: '.' });
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);

      expect(parsed.errors).toEqual([]);
      const reported = program.getProgramDiagnostics();
      expect(reported.map((d) => d.code)).toEqual([5102]);
      expect(reported[0].text).toContain("Option 'baseUrl' has been removed");
      program.dispose();
    });

    it('ignoreDeprecations does not silence the baseUrl error', () => {
      const tsconfig = writeProject({ ...CLEAN_OPTIONS, baseUrl: '.', ignoreDeprecations: '6.0' });
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);

      expect(program.getProgramDiagnostics().map((d) => d.code)).toEqual([5102]);
      program.dispose();
    });

    it('moduleResolution node10 (and its alias node) is reported as TS5108', () => {
      for (const moduleResolution of ['node10', 'node']) {
        const tsconfig = writeProject({ ...CLEAN_OPTIONS, module: 'commonjs', moduleResolution });
        const parsed = api.parseConfigFile(tsconfig);
        const program = api.createProgram(parsed.fileNames, parsed.options);

        const reported = program.getProgramDiagnostics();
        expect(reported.map((d) => d.code)).toEqual([5108]);
        expect(reported[0].text).toContain("Option 'moduleResolution=node10' has been removed");
        program.dispose();
      }
    });

    it('the same options error is repeated by getGlobalDiagnostics, so a pre-emit union must dedupe', () => {
      const tsconfig = writeProject({ ...CLEAN_OPTIONS, baseUrl: '.' });
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);

      expect(preEmitCodes(program)).toEqual([5102, 5102]);
      const union = [...program.getProgramDiagnostics(), ...program.getGlobalDiagnostics()];
      expect(ts.sortAndDeduplicateDiagnostics(union).map((d) => d.code)).toEqual([5102]);
      program.dispose();
    });

    it('a removed option does not stop emit: the files are written despite the error', () => {
      const tsconfig = writeProject({ ...CLEAN_OPTIONS, baseUrl: '.' });
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);

      const result = program.emit();
      program.dispose();

      expect(result.emitSkipped).toBe(false);
      expect(fs.existsSync(path.join(TMP, 'dist', 'index.js'))).toBe(true);
    });

    it('bundler resolution with commonjs output is accepted with no diagnostic and emits CommonJS', () => {
      const tsconfig = writeProject({ ...CLEAN_OPTIONS, module: 'commonjs', moduleResolution: 'bundler' });
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);

      expect(preEmitCodes(program)).toEqual([]);
      const result = program.emit();
      program.dispose();

      expect(result.emitSkipped).toBe(false);
      expect(fs.readFileSync(path.join(TMP, 'dist', 'index.js'), 'utf-8')).toContain('exports.greet');
    });
  });
});
