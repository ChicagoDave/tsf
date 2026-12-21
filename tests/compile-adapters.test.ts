/**
 * @fileoverview Real-path tests for the compile adapters
 * @module tsf/tests/compile-adapters
 *
 * Each case writes a small workspace whose tsconfigs carry no option
 * TypeScript 7 removed (nodenext resolution, no baseUrl, explicit types), drives
 * a compile adapter against it with no stubs, and asserts on the files the
 * compiler actually emitted and on the diagnostics it returned. Every case runs
 * on TSF's own TypeScript, the only one it uses (ADR-0004).
 *
 * Covered: `compile()` from src/compilers/tsc.ts, the esbuild adapter's
 * declaration pass, and `resolveRootDir()` with its memo.
 *
 * The suite is the acceptance gate for ADR-0002 (an adapter injects only
 * absolute `paths` entries, never `baseUrl`, and surfaces an option the user set
 * that TypeScript removed) and for ADR-0003 (rootDir is pinned to the common
 * source directory when the user omits it).
 */

import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { version as typescriptVersion } from 'typescript';
import { compile } from '../src/compilers/tsc';
import { compileWithEsbuild } from '../src/compilers/esbuild';
import { clearResolvedRootDirs, resolveRootDir } from '../src/utils/tsconfig';
import * as logger from '../src/utils/logger';
import type { PackageInfo, ResolvedTarget } from '../src/types';

const TMP = path.resolve(__dirname, '.compile-adapters-tmp');

/** A compiler option reported as deprecated or removed. */
const DEPRECATION = /deprecated|has been removed/i;

interface TsconfigJson {
  compilerOptions: Record<string, unknown>;
  include: string[];
}

/**
 * A tsconfig that emits CommonJS (no "type": "module" in package.json) and
 * carries no option TypeScript removed.
 */
const CLEAN_TSCONFIG: TsconfigJson = {
  compilerOptions: {
    target: 'ES2022',
    module: 'nodenext',
    moduleResolution: 'nodenext',
    rootDir: 'src',
    outDir: 'dist',
    declaration: true,
    strict: true,
    skipLibCheck: true,
    types: [],
  },
  include: ['src/**/*'],
};

/** A bundler-resolution tsconfig that emits ES modules. */
const BUNDLER_TSCONFIG: TsconfigJson = {
  compilerOptions: { ...CLEAN_TSCONFIG.compilerOptions, module: 'esnext', moduleResolution: 'bundler' },
  include: ['src/**/*'],
};

interface Workspace {
  root: string;
  packages: Map<string, PackageInfo>;
  core: PackageInfo;
  app: PackageInfo;
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

/**
 * Writes a two-package workspace (core, app → core) under TMP.
 * Per-package tsconfig overrides let a case model a legacy user or a bundler setup.
 * TMP is reused by every case, so the effective rootDirs memoized for the last
 * case's tsconfigs are forgotten here, as a build forgets them when it starts.
 */
function makeWorkspace(
  appTsconfig: TsconfigJson = CLEAN_TSCONFIG,
  coreTsconfig: TsconfigJson = CLEAN_TSCONFIG,
): Workspace {
  fs.rmSync(TMP, { recursive: true, force: true });
  clearResolvedRootDirs();
  const root = TMP;
  const corePath = path.join(root, 'packages', 'core');
  const appPath = path.join(root, 'packages', 'app');

  writeJson(path.join(corePath, 'package.json'), { name: '@test/core', version: '1.0.0', main: 'dist/index.js' });
  writeJson(path.join(corePath, 'tsconfig.json'), coreTsconfig);
  fs.mkdirSync(path.join(corePath, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(corePath, 'src', 'index.ts'),
    'export const greet = (name: string): string => `hi ${name}`;\n',
  );

  writeJson(path.join(appPath, 'package.json'), {
    name: '@test/app',
    version: '1.0.0',
    main: 'dist/index.js',
    dependencies: { '@test/core': '1.0.0' },
  });
  writeJson(path.join(appPath, 'tsconfig.json'), appTsconfig);
  fs.mkdirSync(path.join(appPath, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(appPath, 'src', 'index.ts'),
    "import { greet } from '@test/core';\nexport const run = (): string => greet('tsf');\n",
  );

  const core: PackageInfo = {
    name: '@test/core',
    path: corePath,
    tsconfig: path.join(corePath, 'tsconfig.json'),
    dependencies: [],
    entryPoint: 'src/index.ts',
  };
  const app: PackageInfo = {
    name: '@test/app',
    path: appPath,
    tsconfig: path.join(appPath, 'tsconfig.json'),
    dependencies: ['@test/core'],
    entryPoint: 'src/index.ts',
  };
  const packages = new Map<string, PackageInfo>([
    [core.name, core],
    [app.name, app],
  ]);
  return { root, packages, core, app };
}

function localTarget(extra: Partial<ResolvedTarget['config']> = {}): ResolvedTarget {
  return { name: 'local', config: { imports: 'preserve', outDir: 'dist', declarations: true, ...extra } };
}

/** The shape the orchestrator hands compile() for `tsf build --npm`. */
function npmTarget(stagingDir: string, pkg: PackageInfo): ResolvedTarget {
  return {
    name: 'npm',
    config: {
      imports: 'preserve',
      publishImports: 'relative',
      outDir: path.join(stagingDir, pkg.name.replace(/^@/, '')),
      declarations: true,
    },
  };
}

function deprecations(diagnostics: string[]): string[] {
  return diagnostics.filter((d) => DEPRECATION.test(d));
}

describe('compile-adapters: tsc adapter under TypeScript ' + typescriptVersion, () => {
  let ws: Workspace;

  beforeEach(() => {
    ws = makeWorkspace();
  });

  afterAll(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  it('compiles a package with no workspace deps and no injected options cleanly', () => {
    const result = compile(ws.core, localTarget(), ws.root, ws.packages);

    expect(result.diagnostics).toEqual([]);
    expect(result.success).toBe(true);
    const out = path.join(ws.core.path, 'dist', 'index.js');
    expect(fs.existsSync(out)).toBe(true);
    expect(fs.readFileSync(out, 'utf-8')).toContain('exports.greet');
    expect(fs.existsSync(path.join(ws.core.path, 'dist', 'index.d.ts'))).toBe(true);
  });

  // Local (preserve) build with injected workspace paths, no baseUrl.
  it('local build of a dependent package injects no deprecated option', () => {
    compile(ws.core, localTarget(), ws.root, ws.packages);
    const result = compile(ws.app, localTarget(), ws.root, ws.packages);

    expect(deprecations(result.diagnostics)).toEqual([]);
    expect(result.success).toBe(true);
    const out = path.join(ws.app.path, 'dist', 'index.js');
    expect(fs.existsSync(out)).toBe(true);
    expect(fs.readFileSync(out, 'utf-8')).toContain('@test/core');
  });

  // npm build as the orchestrator drives it, no baseUrl.
  it('npm staging build (orchestrator shape) injects no deprecated option', () => {
    const staging = path.join(ws.root, 'staging');
    compile(ws.core, npmTarget(staging, ws.core), ws.root, ws.packages, staging);
    const result = compile(ws.app, npmTarget(staging, ws.app), ws.root, ws.packages, staging);

    expect(deprecations(result.diagnostics)).toEqual([]);
    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(staging, 'test', 'app', 'index.js'))).toBe(true);
    expect(fs.existsSync(path.join(staging, 'test', 'app', 'index.d.ts'))).toBe(true);
  });

  // The adapter's own `imports: relative` staging branch, no baseUrl.
  it('relative-imports staging build injects no deprecated option', () => {
    const staging = path.join(ws.root, 'staging');
    compile(ws.core, npmTarget(staging, ws.core), ws.root, ws.packages, staging);
    const relativeTarget: ResolvedTarget = {
      name: 'npm',
      config: { imports: 'relative', outDir: path.join(staging, 'test', 'app'), declarations: true },
    };
    const result = compile(ws.app, relativeTarget, ws.root, ws.packages, staging);

    expect(deprecations(result.diagnostics)).toEqual([]);
    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(staging, 'test', 'app', 'index.js'))).toBe(true);
    const dts = path.join(staging, 'test', 'app', 'index.d.ts');
    expect(fs.existsSync(dts)).toBe(true);
    expect(fs.readFileSync(dts, 'utf-8')).toContain('run');
  });

  // Bundler resolution with a commonjs target override is accepted as it stands.
  it('commonjs target over a bundler-resolution tsconfig injects no resolution change', () => {
    ws = makeWorkspace(BUNDLER_TSCONFIG, BUNDLER_TSCONFIG);
    const result = compile(ws.core, localTarget({ module: 'commonjs' }), ws.root, ws.packages);

    expect(deprecations(result.diagnostics)).toEqual([]);
    expect(result.success).toBe(true);
    const out = path.join(ws.core.path, 'dist', 'index.js');
    expect(fs.existsSync(out)).toBe(true);
    expect(fs.readFileSync(out, 'utf-8')).toContain('exports.greet');
  });

  // rootDir shapes the widened-rootDir check must keep handling
  // with absolute entries: `./src`-prefixed and nested, local and npm-staging.
  describe('rootDir shapes', () => {
    function withRootDir(rootDir: string, entry: string): Workspace {
      const tsconfig: TsconfigJson = {
        compilerOptions: { ...CLEAN_TSCONFIG.compilerOptions, rootDir },
        include: [`${entry.split('/')[0]}/**/*`],
      };
      const w = makeWorkspace(tsconfig, tsconfig);
      for (const pkg of [w.core, w.app]) {
        const from = path.join(pkg.path, 'src', 'index.ts');
        const to = path.join(pkg.path, entry);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        if (from !== to) fs.renameSync(from, to);
        pkg.entryPoint = entry;
      }
      return w;
    }

    /** Every file under `dir`, relative to it. */
    function filesUnder(dir: string): string[] {
      if (!fs.existsSync(dir)) return [];
      return fs
        .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
        .filter((f) => fs.statSync(path.join(dir, f)).isFile())
        .sort();
    }

    // The widened-rootDir flatten (`flattenWidenedOutput`) assumes the package
    // source dir is `src`; with a nested rootDir such as `src/lib` the dependent
    // package's output lands at `dist/lib/index.js` instead of `dist/index.js`.
    // Independent of ADR-0002 (the widening decision is unchanged) and tracked by
    // open issue 3. The expectation below is the correct layout; `it.fails`
    // until issue 3 lands.
    for (const [label, rootDir, entry, dependentIt] of [
      ['./src-prefixed rootDir', './src', 'src/index.ts', it],
      ['nested rootDir', 'src/lib', 'src/lib/index.ts', it.fails],
    ] as const) {
      dependentIt(`${label}: local build flattens the dependent package to outDir root`, () => {
        ws = withRootDir(rootDir, entry);
        const coreResult = compile(ws.core, localTarget(), ws.root, ws.packages);
        const result = compile(ws.app, localTarget(), ws.root, ws.packages);

        expect(coreResult.diagnostics).toEqual([]);
        expect(filesUnder(path.join(ws.core.path, 'dist'))).toEqual(['index.d.ts', 'index.js']);
        expect(deprecations(result.diagnostics)).toEqual([]);
        expect(result.success).toBe(true);
        expect(filesUnder(path.join(ws.app.path, 'dist'))).toEqual(['index.d.ts', 'index.js']);
        expect(fs.readFileSync(path.join(ws.app.path, 'dist', 'index.js'), 'utf-8')).toContain('@test/core');
      });

      dependentIt(`${label}: npm staging build flattens the dependent package to its staging root`, () => {
        ws = withRootDir(rootDir, entry);
        const staging = path.join(ws.root, 'staging');
        compile(ws.core, npmTarget(staging, ws.core), ws.root, ws.packages, staging);
        const result = compile(ws.app, npmTarget(staging, ws.app), ws.root, ws.packages, staging);

        expect(deprecations(result.diagnostics)).toEqual([]);
        expect(result.success).toBe(true);
        expect(filesUnder(path.join(staging, 'test', 'core'))).toEqual(['index.d.ts', 'index.js']);
        expect(filesUnder(path.join(staging, 'test', 'app'))).toEqual(['index.d.ts', 'index.js']);
        expect(fs.readFileSync(path.join(staging, 'test', 'app', 'index.d.ts'), 'utf-8')).toContain('run');
      });
    }
  });

  // The compiler defaults rootDir to the tsconfig directory; TSF pins the common
  // source directory so `src/index.ts` keeps landing at `dist/index.js` (ADR-0003).
  describe('rootDir omitted by the user', () => {
    function withoutRootDir(): Workspace {
      const { rootDir: _omitted, ...rest } = CLEAN_TSCONFIG.compilerOptions;
      const tsconfig: TsconfigJson = { compilerOptions: rest, include: ['src/**/*'] };
      return makeWorkspace(tsconfig, tsconfig);
    }

    it('local build emits the entry point at outDir root', () => {
      ws = withoutRootDir();
      const coreResult = compile(ws.core, localTarget(), ws.root, ws.packages);
      const result = compile(ws.app, localTarget(), ws.root, ws.packages);

      expect(coreResult.diagnostics).toEqual([]);
      expect(fs.readdirSync(path.join(ws.core.path, 'dist')).sort()).toEqual(['index.d.ts', 'index.js']);
      expect(result.diagnostics).toEqual([]);
      expect(fs.existsSync(path.join(ws.app.path, 'dist', 'index.js'))).toBe(true);
      expect(fs.existsSync(path.join(ws.app.path, 'dist', 'src'))).toBe(false);
    });

    it('npm staging build places and resolves the dependency entry point at the staging root', () => {
      ws = withoutRootDir();
      const staging = path.join(ws.root, 'staging');
      compile(ws.core, npmTarget(staging, ws.core), ws.root, ws.packages, staging);
      const result = compile(ws.app, npmTarget(staging, ws.app), ws.root, ws.packages, staging);

      expect(result.diagnostics).toEqual([]);
      expect(fs.existsSync(path.join(staging, 'test', 'core', 'index.d.ts'))).toBe(true);
      expect(fs.existsSync(path.join(staging, 'test', 'app', 'index.d.ts'))).toBe(true);
      expect(fs.existsSync(path.join(staging, 'test', 'app', 'src'))).toBe(false);
    });
  });

  // TSF does not pin `module` but warns; the emitted format follows the compiler's
  // default, ES modules for this fixture.
  it('warns when neither the target nor the tsconfig sets module, and emits the compiler default', () => {
    const { module: _m, moduleResolution: _r, ...rest } = CLEAN_TSCONFIG.compilerOptions;
    const tsconfig: TsconfigJson = { compilerOptions: rest, include: ['src/**/*'] };
    ws = makeWorkspace(tsconfig, tsconfig);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const result = compile(ws.core, localTarget(), ws.root, ws.packages);

      expect(result.diagnostics).toEqual([]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"module"'), '@test/core:local');
      const out = fs.readFileSync(path.join(ws.core.path, 'dist', 'index.js'), 'utf-8');
      expect(out).toContain('export const greet');
    } finally {
      warn.mockRestore();
    }
  });

  // ADR-0002 Decision 2 — an option the user set that TypeScript removed is surfaced, never swallowed.
  it("surfaces the user's own baseUrl as removed, exactly once, and fails the build", () => {
    ws = makeWorkspace({
      compilerOptions: {
        ...CLEAN_TSCONFIG.compilerOptions,
        baseUrl: '.',
        paths: { '@test/core': ['../core/src/index.ts'] },
      },
      include: ['src/**/*'],
    });
    compile(ws.core, localTarget(), ws.root, ws.packages);
    const result = compile(ws.app, localTarget(), ws.root, ws.packages);

    expect(result.success).toBe(false);
    expect(result.diagnostics.filter((d) => /baseUrl/.test(d) && /has been removed/.test(d))).toHaveLength(1);
  });

  it('returns the emitted files, maps included, as outputFiles and leaves the tsconfig on disk untouched', () => {
    const tsconfigBefore = fs.readFileSync(ws.core.tsconfig, 'utf-8');

    const result = compile(ws.core, localTarget({ sourceMap: true, declarationMap: true }), ws.root, ws.packages);

    const dist = path.join(ws.core.path, 'dist');
    expect(result.success).toBe(true);
    expect([...result.outputFiles].sort()).toEqual(
      ['index.d.ts', 'index.d.ts.map', 'index.js', 'index.js.map'].map((f) => path.join(dist, f)),
    );
    expect(fs.existsSync(path.join(dist, 'index.d.ts.map'))).toBe(true);
    expect(fs.readFileSync(ws.core.tsconfig, 'utf-8')).toBe(tsconfigBefore);
  });

  it('reports a type error as file(line,col): error TSnnnn relative to the workspace root, and fails the build', () => {
    fs.appendFileSync(path.join(ws.core.path, 'src', 'index.ts'), 'export const bad: number = "x";\n');

    const result = compile(ws.core, localTarget(), ws.root, ws.packages);

    expect(result.success).toBe(false);
    expect(result.diagnostics).toEqual([
      `${path.join('packages', 'core', 'src', 'index.ts')}(2,14): error TS2322: Type 'string' is not assignable to type 'number'.`,
    ]);
  });

  it('refuses, writing nothing, when the tsconfig cannot be read', () => {
    const missing: PackageInfo = { ...ws.core, tsconfig: path.join(ws.core.path, 'tsconfig.missing.json') };

    const result = compile(missing, localTarget(), ws.root, ws.packages);

    expect(result.success).toBe(false);
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toContain('tsconfig.missing.json');
    expect(result.outputFiles).toEqual([]);
    expect(fs.existsSync(path.join(ws.core.path, 'dist'))).toBe(false);
  });

  it("leaves a dependent package's tsconfig untouched after a build that injects paths and widens rootDir", () => {
    const staging = path.join(ws.root, 'staging');
    compile(ws.core, npmTarget(staging, ws.core), ws.root, ws.packages, staging);
    const tsconfigBefore = fs.readFileSync(ws.app.tsconfig, 'utf-8');

    const result = compile(ws.app, npmTarget(staging, ws.app), ws.root, ws.packages, staging);

    expect(result.success).toBe(true);
    expect(fs.readFileSync(ws.app.tsconfig, 'utf-8')).toBe(tsconfigBefore);
  });

  it('maps a preserve target over a commonjs tsconfig without warning: the output keeps ES module syntax', () => {
    // The tsconfig alone would emit `exports.greet`.
    const commonjs: TsconfigJson = {
      compilerOptions: { ...CLEAN_TSCONFIG.compilerOptions, module: 'commonjs', moduleResolution: 'bundler' },
      include: ['src/**/*'],
    };
    ws = makeWorkspace(commonjs, commonjs);
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const result = compile(ws.core, localTarget({ module: 'preserve' }), ws.root, ws.packages);

      expect(result.diagnostics).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      const out = fs.readFileSync(path.join(ws.core.path, 'dist', 'index.js'), 'utf-8');
      expect(out).toContain('export const greet');
      expect(out).not.toContain('exports.greet');
    } finally {
      warn.mockRestore();
    }
  });

  // ADR-0002 Decision 2 — user-authored paths (no baseUrl) are honored, not overridden.
  it("keeps a user's own paths entry instead of injecting the package entry point over it", () => {
    // The user's entry names a different file than the one the adapter would inject, and
    // only that file's two-argument greet makes the call below type-check.
    ws = makeWorkspace({
      compilerOptions: {
        ...CLEAN_TSCONFIG.compilerOptions,
        paths: { '@test/core': ['../core/src/alt.ts'] },
      },
      include: ['src/**/*'],
    });
    fs.writeFileSync(
      path.join(ws.core.path, 'src', 'alt.ts'),
      'export const greet = (name: string, mark: string): string => `hi ${name}${mark}`;\n',
    );
    fs.writeFileSync(
      path.join(ws.app.path, 'src', 'index.ts'),
      "import { greet } from '@test/core';\nexport const run = (): string => greet('tsf', '!');\n",
    );

    const result = compile(ws.app, localTarget(), ws.root, ws.packages);

    expect(result.diagnostics).toEqual([]);
    expect(result.success).toBe(true);
    expect(fs.readFileSync(path.join(ws.app.path, 'dist', 'index.js'), 'utf-8')).toContain("greet)('tsf', '!')");
  });

  it('relative build repoints an emitted relative specifier whose target is missing from the output', () => {
    const staging = path.join(ws.root, 'staging');
    compile(ws.core, npmTarget(staging, ws.core), ws.root, ws.packages, staging);
    // A file already in the output directory that still names the stripped `src/` segment.
    const appOut = path.join(staging, 'test', 'app');
    fs.mkdirSync(appOut, { recursive: true });
    fs.writeFileSync(path.join(appOut, 'reexport.d.ts'), 'export * from "./src/index";\n');
    const relativeTarget: ResolvedTarget = {
      name: 'npm',
      config: { imports: 'relative', outDir: appOut, declarations: true },
    };

    const result = compile(ws.app, relativeTarget, ws.root, ws.packages, staging);

    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(appOut, 'index.d.ts'))).toBe(true);
    expect(fs.readFileSync(path.join(appOut, 'reexport.d.ts'), 'utf-8')).toBe('export * from "./index";\n');
  });
});

describe('compile-adapters: esbuild declarations and resolveRootDir under TypeScript ' + typescriptVersion, () => {
  let ws: Workspace;

  beforeEach(() => {
    ws = makeWorkspace();
  });

  afterAll(() => {
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  // The esbuild adapter's declaration-only pass pins rootDir the same way (ADR-0003).
  it('esbuild declaration emit places .d.ts at outDir root when rootDir is omitted', () => {
    const { rootDir: _omitted, ...rest } = BUNDLER_TSCONFIG.compilerOptions;
    const tsconfig: TsconfigJson = { compilerOptions: rest, include: ['src/**/*'] };
    ws = makeWorkspace(tsconfig, tsconfig);
    const target: ResolvedTarget = {
      name: 'fast',
      config: { imports: 'preserve', outDir: 'dist', declarations: true, module: 'esnext', transpiler: 'esbuild' },
    };
    // Single-package map: with another workspace package present the adapter passes
    // `external` without `bundle`, which esbuild rejects (pre-existing, issue 7).
    const onlyCore = new Map([[ws.core.name, ws.core]]);
    const result = compileWithEsbuild(ws.core, target, ws.root, onlyCore);

    expect(result.diagnostics).toEqual([]);
    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(ws.core.path, 'dist', 'index.js'))).toBe(true);
    expect(fs.existsSync(path.join(ws.core.path, 'dist', 'index.d.ts'))).toBe(true);
    expect(fs.existsSync(path.join(ws.core.path, 'dist', 'src'))).toBe(false);
  });

  /** An esbuild target that asks for declarations, and the single-package map issue 7 requires. */
  function esbuildTarget(extra: Partial<ResolvedTarget['config']> = {}): ResolvedTarget {
    return {
      name: 'fast',
      config: { imports: 'preserve', outDir: 'dist', declarations: true, module: 'esnext', transpiler: 'esbuild', ...extra },
    };
  }

  it('esbuild declaration pass writes declarations and their maps, and no JavaScript of its own', () => {
    ws = makeWorkspace(BUNDLER_TSCONFIG, BUNDLER_TSCONFIG);
    const onlyCore = new Map([[ws.core.name, ws.core]]);

    const result = compileWithEsbuild(ws.core, esbuildTarget({ declarationMap: true }), ws.root, onlyCore);

    const dist = path.join(ws.core.path, 'dist');
    expect(result.diagnostics).toEqual([]);
    expect(result.success).toBe(true);
    expect(fs.readdirSync(dist).sort()).toEqual(['index.d.ts', 'index.d.ts.map', 'index.js']);
    // Each emitted file is reported once: the list is what the build cache records.
    expect([...result.outputFiles].sort()).toEqual(
      ['index.d.ts', 'index.d.ts.map', 'index.js'].map((f) => path.join(dist, f)),
    );
    expect(fs.readFileSync(path.join(dist, 'index.d.ts'), 'utf-8')).toContain(
      'export declare const greet: (name: string) => string;',
    );
    expect(JSON.parse(fs.readFileSync(path.join(dist, 'index.d.ts.map'), 'utf-8')).sources).toEqual(['../src/index.ts']);
    // esbuild writes its exports as a trailing `export { greet }`; the TypeScript
    // compiler would have written `export const greet`. The JavaScript is still esbuild's.
    const js = fs.readFileSync(path.join(dist, 'index.js'), 'utf-8');
    expect(js).toContain('export {');
    expect(js).not.toContain('export const greet');
  });

  it('esbuild declaration pass fails the build on a type error and names the file and position', () => {
    ws = makeWorkspace(BUNDLER_TSCONFIG, BUNDLER_TSCONFIG);
    const source = path.join(ws.core.path, 'src', 'index.ts');
    fs.appendFileSync(source, 'export const bad: number = "x";\n');
    const onlyCore = new Map([[ws.core.name, ws.core]]);

    const result = compileWithEsbuild(ws.core, esbuildTarget(), ws.root, onlyCore);

    expect(result.success).toBe(false);
    expect(result.diagnostics).toEqual([`${source}(2,14): Type 'string' is not assignable to type 'number'.`]);
  });

  describe('resolveRootDir', () => {
    it('returns the declared rootDir resolved against the tsconfig directory', () => {
      expect(resolveRootDir(ws.core.tsconfig)).toBe(path.join(ws.core.path, 'src'));
    });

    it('infers the common source directory when rootDir is omitted', () => {
      const { rootDir: _omitted, ...rest } = CLEAN_TSCONFIG.compilerOptions;
      writeJson(ws.core.tsconfig, { compilerOptions: rest, include: ['src/**/*', 'lib/**/*'] });
      expect(resolveRootDir(ws.core.tsconfig)).toBe(path.join(ws.core.path, 'src'));
    });

    it('keeps its answer for a tsconfig until the memo is cleared, then sees an added file', () => {
      const { rootDir: _omitted, ...rest } = CLEAN_TSCONFIG.compilerOptions;
      writeJson(ws.core.tsconfig, { compilerOptions: rest, include: ['src/**/*', 'lib/**/*'] });
      expect(resolveRootDir(ws.core.tsconfig)).toBe(path.join(ws.core.path, 'src'));

      // A second source directory moves the common directory up to the package root.
      fs.mkdirSync(path.join(ws.core.path, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(ws.core.path, 'lib', 'extra.ts'), 'export const x = 1;\n');
      expect(resolveRootDir(ws.core.tsconfig)).toBe(path.join(ws.core.path, 'src'));

      clearResolvedRootDirs();
      expect(resolveRootDir(ws.core.tsconfig)).toBe(ws.core.path);
    });

    it('falls back to the tsconfig directory when there are no input files', () => {
      const { rootDir: _omitted, ...rest } = CLEAN_TSCONFIG.compilerOptions;
      writeJson(ws.core.tsconfig, { compilerOptions: rest, include: ['nothing/**/*'] });
      expect(resolveRootDir(ws.core.tsconfig)).toBe(ws.core.path);
    });
  });
});
