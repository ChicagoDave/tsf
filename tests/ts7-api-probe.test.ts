/**
 * @fileoverview Real-path probe of the TypeScript 7.1 sync API
 * @module tsf/tests/ts7-api-probe
 *
 * Purpose: records, as executable assertions, how the TypeScript 7.1 API behaves
 * where TSF's 6.0 tsc adapter depends on TypeScript: config parsing, program
 * creation, diagnostics, emit, and the options TypeScript 7 removed. Nothing is
 * stubbed: every case talks to the native 7.1 compiler through `typescript/sync`
 * and asserts on what it returned and on the files it wrote.
 *
 * Public interface: none; this is a Vitest suite.
 *
 * Owner context: TypeScript 7.1 adapter spike, Phase 1
 * (docs/work/archive/typescript-7-adapter-spike/plan.md). Each `describe` answers one of
 * the plan's questions and is written up in findings.md beside it. TypeScript 7.1
 * is installed only in tests/ts7-probe (a separate workspace member), so the bare
 * `typescript` specifier and the root tsc bin stay on 6.0; the first block pins that.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import * as ts6 from 'typescript';

type Ts7Sync = typeof import('./ts7-probe/node_modules/typescript/dist/api/sync/api.js');
type Ts7Api = InstanceType<Ts7Sync['API']>;

const REPO_ROOT = path.resolve(__dirname, '..');
const PROBE_DIR = path.resolve(__dirname, 'ts7-probe');
const TMP = path.resolve(__dirname, '.ts7-probe-tmp');

/** Resolves modules the way a file inside tests/ts7-probe would: `typescript` is 7.1 there. */
const requireFromProbe = createRequire(path.join(PROBE_DIR, 'package.json'));
const ts7: Ts7Sync = requireFromProbe('typescript/sync');

/** A tsconfig with no option TypeScript 7 removed; the same shape ts6-compat uses. */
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
  fs.writeFileSync(path.join(TMP, 'package.json'), JSON.stringify({ name: 'probe', version: '1.0.0' }));
  fs.writeFileSync(path.join(TMP, 'src', 'index.ts'), source);
  const tsconfig = path.join(TMP, 'tsconfig.json');
  fs.writeFileSync(tsconfig, JSON.stringify({ compilerOptions, include: ['src/**/*'] }, null, 2));
  return tsconfig;
}

/** The diagnostic codes a program reports before emit, across every per-kind call. */
function preEmitCodes(program: ReturnType<Ts7Api['createProgram']>): number[] {
  return [
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getProgramDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics(),
  ].map((d) => d.code);
}

describe('ts7 probe: TypeScript 7.1 installed beside 6.0', () => {
  it('keeps the bare typescript specifier on 6.0 for src, tests and the build', () => {
    expect(ts6.version).toMatch(/^6\.0\./);
  });

  it('keeps the root tsc bin, which `pnpm build` runs, on 6.0', () => {
    const tscBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsc');
    const out = execFileSync(tscBin, ['--version'], { encoding: 'utf-8' });
    expect(out.trim()).toMatch(/^Version 6\.0\./);
  });

  it('resolves typescript 7.1.2 from tests/ts7-probe, whose root export is only a version', () => {
    const root = requireFromProbe('typescript');
    expect(root.version).toBe('7.1.2');
    expect(Object.keys(root).sort()).toEqual(['version', 'versionMajorMinor']);
  });

  it('keeps 7.1 out of the root manifest', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf-8'));
    expect(manifest.dependencies.typescript).toBe('~6.0.3');
    expect(manifest.peerDependencies.typescript).toBe('>=5.7 <7');
    expect(Object.keys(manifest.devDependencies).filter((name) => name.includes('typescript'))).toEqual([]);
  });
});

describe('ts7 probe: loading 7.1 from CommonJS', () => {
  it('a CommonJS file requires typescript/sync synchronously and reaches the native compiler', () => {
    const run = spawnSync(process.execPath, [path.join(PROBE_DIR, 'load-sync-api.cjs')], { encoding: 'utf-8' });
    const report = JSON.parse(run.stdout.trim());

    expect(report).toMatchObject({ ok: true, node: process.version, typescript: '7.1.2' });
    expect(run.status).toBe(0);
  });
});

describe('ts7 probe: sync API under TypeScript 7.1.2', () => {
  let api: Ts7Api;

  beforeAll(() => {
    api = new ts7.API({ cwd: REPO_ROOT });
  });

  beforeEach(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  afterAll(() => {
    api.close();
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  // Question (d): what one API instance costs. The measured figures are in findings.md;
  // the bound here only fails if the cost stops being negligible beside a compile.
  it('opens, answers one request and closes a fresh instance in well under a second', () => {
    const started = process.hrtime.bigint();
    const fresh = new ts7.API({ cwd: REPO_ROOT });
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

  // Question (a): tsconfig discovery.
  describe('tsconfig discovery', () => {
    it('createProgram does not find a tsconfig: no root files and no options unless given', () => {
      writeProject(CLEAN_OPTIONS);
      const here = new ts7.API({ cwd: TMP });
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

    it('readConfigFile + parseJsonConfigFileContent, the pair tsc.ts uses, differ from it only in configFilePath', () => {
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

  // Question (b): option and diagnostic shapes.
  describe('option and diagnostic shapes', () => {
    it('parsed options carry enum numbers and absolute paths; raw keeps the user strings', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);

      const parsed = api.parseConfigFile(tsconfig);

      expect(parsed.options.module).toBe(ts7.ModuleKind.NodeNext);
      expect(parsed.options.moduleResolution).toBe(ts7.ModuleResolutionKind.NodeNext);
      expect(parsed.options.target).toBe(ts7.ScriptTarget.ES2022);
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
        category: ts7.DiagnosticCategory.Error,
        startPosition: { line: 1, character: 13 },
        text: "Type 'string' is not assignable to type 'number'.",
      });
      expect(program.getSyntacticDiagnostics()).toEqual([]);
      expect(program.getProgramDiagnostics()).toEqual([]);
      expect(program.getGlobalDiagnostics()).toEqual([]);
      expect(program.getConfigFileParsingDiagnostics()).toEqual([]);
      program.dispose();
    });

    it('flattenDiagnosticMessage and formatDiagnostics replace the 6.0 message helpers', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS, BAD_SOURCE);
      const parsed = api.parseConfigFile(tsconfig);
      const program = api.createProgram(parsed.fileNames, parsed.options);
      const [diagnostic] = program.getSemanticDiagnostics();

      expect(ts7.flattenDiagnosticMessage(diagnostic, '\n')).toBe("Type 'string' is not assignable to type 'number'.");
      // Line and column are one-based in the formatted text; the path is relative to the API's cwd.
      expect(ts7.formatDiagnostics([diagnostic], program).trim()).toBe(
        `${path.relative(REPO_ROOT, path.join(TMP, 'src', 'index.ts'))}(2,14): error TS2322: Type 'string' is not assignable to type 'number'.`,
      );
      program.dispose();
    });
  });

  // Question (c): emit.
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

    it('honors an overridden outDir and module passed as enum numbers, the way the adapter will', () => {
      const tsconfig = writeProject(CLEAN_OPTIONS);
      const parsed = api.parseConfigFile(tsconfig);
      const outDir = path.join(TMP, 'out-esm');
      const program = api.createProgram(parsed.fileNames, {
        ...parsed.options,
        outDir,
        module: ts7.ModuleKind.ESNext,
        moduleResolution: ts7.ModuleResolutionKind.Bundler,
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

  // Question (e): the options TypeScript 7 removed, and bundler + commonjs.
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
      expect(ts7.sortAndDeduplicateDiagnostics(union).map((d) => d.code)).toEqual([5102]);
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
