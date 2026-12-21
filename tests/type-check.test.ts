/**
 * @fileoverview The type-check pre-step runs TSF's own TypeScript, never the workspace's
 * @module tsf/tests/type-check
 *
 * Real-path tests: each case writes a workspace under the OS temp directory,
 * where no TypeScript is installed and none can be resolved from a parent
 * directory, and runs the built CLI (dist/cli/index.js) in it. Nothing is
 * stubbed, so a passing check proves TSF found and ran its own tsc.
 *
 * Owner context: build tooling / the orchestrator's type-check pre-step (ADR-0004).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execSync, spawnSync } from 'child_process';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli', 'index.js');
const OWN_TYPESCRIPT_VERSION: string = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'node_modules', 'typescript', 'package.json'), 'utf-8'),
).version;

const CLEAN_SOURCE = 'export const answer: number = 42;\n';
const TYPE_ERROR_SOURCE = 'export const answer: number = "forty-two";\n';

const workspaces: string[] = [];

interface WorkspaceShape {
  /** Source of packages/core/src/index.ts */
  source: string;
  /** Extra compilerOptions for the root tsconfig */
  rootCompilerOptions?: Record<string, unknown>;
  /** Replaces the whole root tsconfig when given */
  rootTsconfig?: Record<string, unknown>;
  /** Extra compilerOptions for the package tsconfig */
  packageCompilerOptions?: Record<string, unknown>;
}

/**
 * Writes a one-package workspace with no node_modules anywhere on its path.
 * Invariant: no TypeScript is resolvable from the workspace, so only TSF's own
 * tsc can run there.
 */
function makeWorkspace(shape: WorkspaceShape): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tsf-type-check-'));
  workspaces.push(dir);

  for (let d = dir, prev = ''; d !== prev; prev = d, d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'node_modules', 'typescript'))) {
      throw new Error(`A TypeScript install is resolvable from ${dir} (found under ${d})`);
    }
  }

  const write = (rel: string, content: string) => {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };
  const baseOptions = {
    target: 'ES2022',
    module: 'esnext',
    moduleResolution: 'bundler',
    strict: true,
    skipLibCheck: true,
  };

  write('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
  write('ts-forge.config.json', JSON.stringify({
    projects: ['packages/*/tsconfig.json'],
    targets: { local: { module: 'commonjs', outDir: 'dist', imports: 'preserve', declarations: true } },
  }));
  write('tsconfig.json', JSON.stringify(shape.rootTsconfig ?? {
    compilerOptions: { ...baseOptions, ...shape.rootCompilerOptions },
    include: ['packages/*/src/**/*'],
  }));
  write('packages/core/package.json', JSON.stringify({ name: '@check/core', version: '1.0.0', main: 'dist/index.js' }));
  write('packages/core/tsconfig.json', JSON.stringify({
    compilerOptions: { ...baseOptions, outDir: 'dist', rootDir: 'src', declaration: true, ...shape.packageCompilerOptions },
    include: ['src/**/*'],
  }));
  write('packages/core/src/index.ts', shape.source);
  return dir;
}

/** Runs the built CLI in a workspace and returns its exit code and everything it printed. */
function runCli(workspace: string, args: string[]): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: workspace, encoding: 'utf-8' });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

function builtEntry(workspace: string): string {
  return path.join(workspace, 'packages', 'core', 'dist', 'index.js');
}

describe('type-check pre-step', () => {
  beforeAll(() => {
    execSync('pnpm build', { cwd: ROOT, stdio: 'pipe' });
  }, 120000);

  afterAll(() => {
    for (const dir of workspaces) fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('tsf build --check', () => {
    it('passes clean source with TSF\'s own TypeScript and then writes the build output', () => {
      const ws = makeWorkspace({ source: CLEAN_SOURCE });

      const { status, output } = runCli(ws, ['build', '--check']);

      expect(output).toContain(`Running type check (TypeScript ${OWN_TYPESCRIPT_VERSION})`);
      expect(OWN_TYPESCRIPT_VERSION).toMatch(/^7\.1\./);
      expect(output).toContain('Type check passed');
      expect(status).toBe(0);
      expect(fs.readFileSync(builtEntry(ws), 'utf-8')).toContain('answer = 42');
      expect(fs.existsSync(path.join(ws, 'packages', 'core', 'dist', 'index.d.ts'))).toBe(true);
    });

    it('fails on a type error at the check, reports it, and writes no output file', () => {
      const ws = makeWorkspace({ source: TYPE_ERROR_SOURCE });

      const { status, output } = runCli(ws, ['build', '--check']);

      expect(status).toBe(1);
      expect(output).toContain('TS2322');
      expect(output).toContain('packages/core/src/index.ts');
      expect(output).not.toContain('Type check passed');
      expect(output).not.toContain('Compiling');
      expect(fs.existsSync(path.join(ws, 'packages', 'core', 'dist'))).toBe(false);
    });

    it('fails a root tsconfig that sets baseUrl with TS5102, as only TypeScript 7 does', () => {
      const ws = makeWorkspace({ source: CLEAN_SOURCE, rootCompilerOptions: { baseUrl: '.' } });

      const { status, output } = runCli(ws, ['build', '--check']);

      expect(status).toBe(1);
      expect(output).toContain('TS5102');
      expect(output).toContain('baseUrl');
      expect(fs.existsSync(path.join(ws, 'packages', 'core', 'dist'))).toBe(false);
    });

    it('refuses to build, and says why, when its own TypeScript declares no tsc entry', () => {
      // A damaged install: the built TSF beside a copy of its real TypeScript
      // whose manifest has lost its `bin`. Everything else is the real thing.
      const install = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tsf-damaged-install-'));
      workspaces.push(install);
      fs.cpSync(path.join(ROOT, 'dist'), path.join(install, 'dist'), { recursive: true });
      fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(install, 'package.json'));
      fs.mkdirSync(path.join(install, 'node_modules'));
      fs.symlinkSync(
        fs.realpathSync(path.join(ROOT, 'node_modules', 'glob')),
        path.join(install, 'node_modules', 'glob'),
        'dir',
      );
      const damagedTypeScript = path.join(install, 'node_modules', 'typescript');
      fs.cpSync(fs.realpathSync(path.join(ROOT, 'node_modules', 'typescript')), damagedTypeScript, { recursive: true });
      const manifestPath = path.join(damagedTypeScript, 'package.json');
      const { bin: _bin, ...manifestWithoutBin } = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
      fs.writeFileSync(manifestPath, JSON.stringify(manifestWithoutBin));
      const ws = makeWorkspace({ source: CLEAN_SOURCE });

      const result = spawnSync(
        process.execPath,
        [path.join(install, 'dist', 'cli', 'index.js'), 'build', '--check'],
        { cwd: ws, encoding: 'utf-8' },
      );
      const output = `${result.stdout}\n${result.stderr}`;

      expect(result.status).toBe(1);
      expect(output).toContain('Type check could not start');
      expect(output).toContain(`${manifestPath} declares no version or no tsc entry`);
      expect(output).not.toContain('Compiling');
      expect(fs.existsSync(path.join(ws, 'packages', 'core', 'dist'))).toBe(false);
    });

    it('does not run the check without --check, so the same type error reaches the compile step', () => {
      const ws = makeWorkspace({ source: TYPE_ERROR_SOURCE });

      const { status, output } = runCli(ws, ['build']);

      expect(output).not.toContain('Running type check');
      expect(output).toContain('Compiling');
      expect(status).toBe(1);
    });
  });

  describe('tsf check', () => {
    it('passes clean source and writes nothing', () => {
      const ws = makeWorkspace({ source: CLEAN_SOURCE });

      const { status, output } = runCli(ws, ['check']);

      expect(output).toContain(`Running type check (TypeScript ${OWN_TYPESCRIPT_VERSION})`);
      expect(output).toContain('Type check passed');
      expect(status).toBe(0);
      expect(fs.existsSync(path.join(ws, 'packages', 'core', 'dist'))).toBe(false);
    });

    it('exits 1 and reports the error on a type error', () => {
      const ws = makeWorkspace({ source: TYPE_ERROR_SOURCE });

      const { status, output } = runCli(ws, ['check']);

      expect(status).toBe(1);
      expect(output).toContain('TS2322');
      expect(output).not.toContain('Type check passed');
    });

    it('checks in build mode when the root tsconfig is composite, reaching a referenced project', () => {
      // Plain `tsc --noEmit` on a root with `files: []` checks nothing and exits 0;
      // only build mode follows the reference and finds the error.
      const ws = makeWorkspace({
        source: TYPE_ERROR_SOURCE,
        rootTsconfig: { compilerOptions: { composite: true }, files: [], references: [{ path: 'packages/core' }] },
        packageCompilerOptions: { composite: true },
      });

      const { status, output } = runCli(ws, ['check']);

      expect(status).toBe(1);
      expect(output).toContain('TS2322');
    });

    it('says why it could not start when the root tsconfig is not plain JSON', () => {
      const ws = makeWorkspace({ source: CLEAN_SOURCE });
      const rootTsconfig = path.join(ws, 'tsconfig.json');
      fs.writeFileSync(rootTsconfig, `// a comment\n${fs.readFileSync(rootTsconfig, 'utf-8')}`);

      const { status, output } = runCli(ws, ['check']);

      expect(status).toBe(1);
      expect(output).toContain('Type check could not start');
      expect(output).toContain(`${rootTsconfig} is not plain JSON`);
      expect(output).not.toContain('Type check passed');
    });
  });
});
