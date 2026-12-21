#!/usr/bin/env node
/**
 * @fileoverview Installs a packed TSF into scratch workspaces and builds with it
 *
 * Purpose: prove the shipped artifact end to end. It packs TSF as `pnpm pack`
 * would for a release, installs that tarball into fresh workspaces, and runs a
 * real `tsf build` of three target kinds through the installed bin, with the
 * type check on. Nothing is stubbed.
 *
 * Usage (run by hand; vitest does not collect this file):
 *   node tests/packaged-install/check-packaged-install.cjs [--keep]
 *     --keep   leave the scratch directory in place and print its path
 *
 * Cells (one scratch workspace each):
 *   - pnpm, no TypeScript in the workspace
 *   - pnpm, TypeScript 5.9.3 in the workspace (a workspace that has not upgraded)
 *   - npm, no TypeScript in the workspace
 * Two extra runs: a type error in the first cell, and a root `baseUrl` in the
 * second.
 *
 * What it needs: pnpm and npm on PATH, and the npm registry (or a warm store)
 * for TSF's dependencies and TypeScript 5.9.3. POSIX only: it runs the
 * installed bin shim directly.
 *
 * What it writes: `dist/` in this repository (through `pnpm build`), and one
 * directory under the OS temp directory holding the tarball, the workspaces
 * and each cell's publish staging directory (`TSF_PUBLISH_DIR` is set for
 * every build, so `~/.tsf-publish` is never touched). The scratch directory is
 * removed at the end unless `--keep` is given.
 *
 * Output: one table with a row per cell and per extra run, the install
 * warnings and first error lines verbatim, then the expectations that were
 * not met. Exit status 0 when every expectation is met, 1 otherwise, 2 when
 * TSF cannot be built or packed.
 *
 * Owner context: release verification for TSF 2.0.0 (ADR-0004).
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createRequire } = require('module');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const KEEP = process.argv.includes('--keep');

/** The TypeScript TSF declares for itself; every cell is expected to run exactly this. */
const EXPECTED_TYPESCRIPT = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'node_modules', 'typescript', 'package.json'), 'utf-8'),
).version;

const CELLS = [
  { name: 'pnpm, no TypeScript', slug: 'pnpm-none', manager: 'pnpm', workspaceTypeScript: null, extraRun: 'type-error' },
  { name: 'pnpm, TypeScript 5.9.3', slug: 'pnpm-ts59', manager: 'pnpm', workspaceTypeScript: '5.9.3', extraRun: 'base-url' },
  { name: 'npm, no TypeScript', slug: 'npm-none', manager: 'npm', workspaceTypeScript: null, extraRun: null },
];

/** The three target shapes Sharpee's ts-forge config declares. */
const TARGETS = {
  local: { module: 'commonjs', outDir: 'dist', imports: 'preserve', declarations: true },
  esm: { module: 'es2022', outDir: 'dist-esm', imports: 'preserve', esmExtensions: true, declarations: true, condition: 'esm' },
  npm: { module: 'commonjs', outDir: 'dist', imports: 'preserve', declarations: true, condition: 'publish' },
};

/** How each target is selected on the command line. */
const TARGET_ARGS = { local: ['--target', 'local'], esm: ['--target', 'esm'], npm: ['--npm'] };

const PACKAGE_TSCONFIG_OPTIONS = {
  target: 'ES2022',
  module: 'esnext',
  moduleResolution: 'bundler',
  outDir: 'dist',
  rootDir: 'src',
  declaration: true,
  strict: true,
  skipLibCheck: true,
};

const APP_SOURCE = [
  "import { greet } from '@pi/core';",
  "import { banner } from './banner';",
  '',
  'export function main(): string {',
  "  return banner(greet({ name: 'tsf' }));",
  '}',
  '',
].join('\n');

const APP_SOURCE_WITH_TYPE_ERROR = `${APP_SOURCE}export const broken: number = 'not a number';\n`;

/**
 * Runs a command and returns its exit status and combined output.
 *
 * @param {string} command - Executable name or path
 * @param {string[]} args - Arguments
 * @param {string} cwd - Working directory
 * @param {Record<string, string>} [extraEnv] - Variables added to the environment
 * @returns {{ status: number | null, output: string }}
 */
function run(command, args, cwd, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, ...extraEnv },
    maxBuffer: 64 * 1024 * 1024,
  });
  const failure = result.error ? `\n${result.error.message}` : '';
  return { status: result.status, output: `${result.stdout || ''}\n${result.stderr || ''}${failure}` };
}

/** Writes a file, creating its directory. */
function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
}

/**
 * Creates the scratch directory. Invariant: no TypeScript is resolvable from
 * it through a parent directory, so a cell sees only what it installs.
 *
 * @returns {string} Absolute, symlink-free path of the new directory
 */
function makeScratchRoot() {
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tsf-packaged-install-'));
  for (let dir = scratch, prev = ''; dir !== prev; prev = dir, dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'node_modules', 'typescript'))) {
      throw new Error(`A TypeScript install is resolvable from ${scratch} (found under ${dir})`);
    }
  }
  return scratch;
}

/**
 * Builds TSF and packs it.
 *
 * @param {string} scratch - Scratch directory; the tarball goes in `<scratch>/tarball`
 * @returns {string} Absolute path of the tarball
 * @throws If the build or the pack fails, or no tarball is produced
 */
function packTsf(scratch) {
  const built = run('pnpm', ['build'], REPO_ROOT);
  if (built.status !== 0) throw new Error(`pnpm build failed:\n${built.output}`);

  const destination = path.join(scratch, 'tarball');
  fs.mkdirSync(destination);
  const packed = run('pnpm', ['pack', '--pack-destination', destination], REPO_ROOT);
  if (packed.status !== 0) throw new Error(`pnpm pack failed:\n${packed.output}`);

  const tarballs = fs.readdirSync(destination).filter((name) => name.endsWith('.tgz'));
  if (tarballs.length !== 1) throw new Error(`Expected one tarball in ${destination}, found ${tarballs.length}`);
  return path.join(destination, tarballs[0]);
}

/**
 * Writes one cell's workspace: a root, `@pi/core`, and `@pi/app` depending on it.
 * The root tsconfig includes both packages' sources and maps `@pi/core` to its
 * source through an absolute `paths` entry, so the type check has something to
 * check before anything is built.
 *
 * @param {string} scratch - Scratch directory
 * @param {typeof CELLS[number]} cell - The cell
 * @param {string} tarball - Absolute path of the packed TSF
 * @returns {string} The workspace directory
 */
function writeWorkspace(scratch, cell, tarball) {
  const ws = path.join(scratch, cell.slug);
  const coreSource = path.join(ws, 'packages', 'core', 'src', 'index.ts');

  const devDependencies = { '@davidcornelson/tsf': `file:${tarball}` };
  if (cell.workspaceTypeScript) devDependencies.typescript = cell.workspaceTypeScript;
  const rootManifest = { name: `packaged-install-${cell.slug}`, version: '0.0.0', private: true, devDependencies };
  if (cell.manager === 'npm') rootManifest.workspaces = ['packages/*'];
  write(path.join(ws, 'package.json'), rootManifest);
  if (cell.manager === 'pnpm') write(path.join(ws, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n');

  write(path.join(ws, 'ts-forge.config.json'), { projects: ['packages/*/tsconfig.json'], targets: TARGETS });
  write(path.join(ws, 'tsconfig.json'), {
    compilerOptions: {
      target: 'ES2022',
      module: 'esnext',
      moduleResolution: 'bundler',
      strict: true,
      skipLibCheck: true,
      noEmit: true,
      paths: { '@pi/core': [coreSource] },
    },
    include: ['packages/*/src/**/*'],
  });

  const packageManifest = (name, dependencies) => ({
    name,
    version: '1.0.0',
    main: 'dist/index.js',
    types: 'dist/index.d.ts',
    ...(dependencies && { dependencies }),
    publishConfig: { access: 'public' },
  });
  const packageTsconfig = { compilerOptions: PACKAGE_TSCONFIG_OPTIONS, include: ['src/**/*'] };

  write(path.join(ws, 'packages', 'core', 'package.json'), packageManifest('@pi/core'));
  write(path.join(ws, 'packages', 'core', 'tsconfig.json'), packageTsconfig);
  write(coreSource, [
    "import { shout } from './format';",
    '',
    'export interface Config {',
    '  name: string;',
    '}',
    '',
    'export function greet(config: Config): string {',
    '  return shout(`hello ${config.name}`);',
    '}',
    '',
  ].join('\n'));
  write(path.join(ws, 'packages', 'core', 'src', 'format.ts'), 'export function shout(text: string): string {\n  return text.toUpperCase();\n}\n');

  const coreRange = cell.manager === 'pnpm' ? 'workspace:*' : '1.0.0';
  write(path.join(ws, 'packages', 'app', 'package.json'), packageManifest('@pi/app', { '@pi/core': coreRange }));
  write(path.join(ws, 'packages', 'app', 'tsconfig.json'), packageTsconfig);
  write(path.join(ws, 'packages', 'app', 'src', 'index.ts'), APP_SOURCE);
  write(path.join(ws, 'packages', 'app', 'src', 'banner.ts'), 'export function banner(text: string): string {\n  return `[${text}]`;\n}\n');

  return ws;
}

/**
 * Installs the cell's dependencies with its package manager.
 *
 * @returns {{ ok: boolean, warnings: string[], output: string }} Whether the
 *   install exited 0, and every output line that reads as a warning
 */
function install(ws, cell) {
  const result = cell.manager === 'pnpm'
    ? run('pnpm', ['install', '--no-frozen-lockfile'], ws)
    : run('npm', ['install', '--no-fund', '--no-audit'], ws);
  const warnings = result.output.split('\n').map((line) => line.trim()).filter((line) => /\bwarn(ing)?\b|peer/i.test(line));
  return { ok: result.status === 0, warnings, output: result.output };
}

/** The version the bare `typescript` specifier resolves to from the installed TSF's real path. */
function typescriptInsideTsf(ws) {
  const tsfDir = fs.realpathSync(path.join(ws, 'node_modules', '@davidcornelson', 'tsf'));
  const manifest = createRequire(path.join(tsfDir, 'package.json')).resolve('typescript/package.json');
  return JSON.parse(fs.readFileSync(manifest, 'utf-8')).version;
}

/** What the workspace's own tsc reports at its root, or "none" when it has no tsc. */
function workspaceTsc(ws) {
  const tsc = path.join(ws, 'node_modules', '.bin', 'tsc');
  if (!fs.existsSync(tsc)) return 'none';
  const result = run(tsc, ['--version'], ws);
  return result.output.trim().replace(/^Version /, '') || `exit ${result.status}`;
}

/**
 * Runs `tsf build` through the installed bin with the type check on, `--clean`
 * and verbose output, and reads what the output says.
 *
 * @param {string} ws - Workspace directory
 * @param {string[]} selection - Target selection arguments
 * @returns {{ status: number | null, checkVersion: string | null, checkPassed: boolean,
 *   compileVersions: string[], compiled: boolean, firstError: string | null, output: string }}
 */
function tsfBuild(ws, selection) {
  const bin = path.join(ws, 'node_modules', '.bin', 'tsf');
  const result = run(bin, ['build', ...selection, '--check', '--clean', '--verbose'], ws, {
    TSF_PUBLISH_DIR: path.join(ws, '.staging'),
  });
  const checkLine = /Running type check \(TypeScript ([^)]+)\)/.exec(result.output);
  const compileVersions = [...result.output.matchAll(/Compiling with TypeScript ([^,\s]+),/g)].map((m) => m[1]);
  const errorLine = result.output.split('\n').map((line) => line.trim()).find((line) => /error TS\d+|✗/.test(line));
  return {
    status: result.status,
    checkVersion: checkLine ? checkLine[1] : null,
    checkPassed: result.output.includes('Type check passed'),
    compileVersions: [...new Set(compileVersions)],
    compiled: result.output.includes('Compiling'),
    firstError: errorLine || null,
    output: result.output,
  };
}

/** Where a target's entry files are expected for a package (`core` or `app`). */
function entryDir(ws, target, pkg) {
  if (target === 'npm') return path.join(ws, '.staging', 'pi', pkg);
  return path.join(ws, 'packages', pkg, TARGETS[target].outDir);
}

/**
 * Says what is wrong with a target's output, or returns an empty list.
 * Checked straight after that target's build, because the `npm` target's
 * `--clean` removes each package's `dist`, which is also the `local` outDir.
 */
function entryProblems(ws, target) {
  const problems = [];
  for (const pkg of ['core', 'app']) {
    for (const file of ['index.js', 'index.d.ts']) {
      if (!fs.existsSync(path.join(entryDir(ws, target, pkg), file))) problems.push(`${pkg}/${file} missing`);
    }
  }
  const coreEntry = path.join(entryDir(ws, target, 'core'), 'index.js');
  if (fs.existsSync(coreEntry)) {
    const code = fs.readFileSync(coreEntry, 'utf-8');
    if (target === 'esm') {
      if (!/from ['"]\.\/format\.js['"]/.test(code)) problems.push('core/index.js: relative import lacks .js');
    } else if (!/require\(['"]\.\/format['"]\)/.test(code)) {
      problems.push('core/index.js: not CommonJS');
    }
  }
  const appEntry = path.join(entryDir(ws, target, 'app'), 'index.js');
  if (fs.existsSync(appEntry) && !fs.readFileSync(appEntry, 'utf-8').includes('@pi/core')) {
    problems.push('app/index.js: workspace import not preserved');
  }
  if (target === 'npm' && !fs.existsSync(path.join(entryDir(ws, 'npm', 'core'), 'package.json'))) {
    problems.push('core/package.json missing from staging');
  }
  return problems;
}

/** Removes every build output of a workspace, so an extra run starts with nothing emitted. */
function removeOutputs(ws) {
  for (const pkg of ['core', 'app']) {
    for (const dir of ['dist', 'dist-esm']) fs.rmSync(path.join(ws, 'packages', pkg, dir), { recursive: true, force: true });
  }
  fs.rmSync(path.join(ws, '.staging'), { recursive: true, force: true });
}

/** Lists the output directories that exist in a workspace. */
function existingOutputs(ws) {
  const found = [];
  for (const pkg of ['core', 'app']) {
    for (const dir of ['dist', 'dist-esm']) {
      if (fs.existsSync(path.join(ws, 'packages', pkg, dir))) found.push(`packages/${pkg}/${dir}`);
    }
  }
  if (fs.existsSync(path.join(ws, '.staging'))) found.push('.staging');
  return found;
}

/**
 * Runs one cell: install, the three builds, and its extra run if it has one.
 *
 * @returns {{ rows: string[][], notes: string[], unmet: string[] }} Table rows,
 *   verbatim lines to print under the table, and the expectations not met
 */
function runCell(scratch, cell, tarball) {
  const rows = [];
  const notes = [];
  const unmet = [];
  const expect = (condition, message) => { if (!condition) unmet.push(`${cell.name}: ${message}`); };

  const ws = writeWorkspace(scratch, cell, tarball);
  const installed = install(ws, cell);
  expect(installed.ok, 'install failed');
  for (const warning of installed.warnings) notes.push(`${cell.name}, install: ${warning}`);
  expect(!installed.warnings.some((w) => /peer/i.test(w)), 'install printed a peer warning');
  if (!installed.ok) {
    notes.push(`${cell.name}, install output:\n${installed.output.trim()}`);
    rows.push([cell.name, 'FAILED', '-', '-', '-', '-', '-', '-', '-', '-']);
    return { rows, notes, unmet };
  }

  const inside = typescriptInsideTsf(ws);
  expect(inside === EXPECTED_TYPESCRIPT, `TypeScript inside TSF is ${inside}, expected ${EXPECTED_TYPESCRIPT}`);
  const ownTsc = workspaceTsc(ws);

  const checkVersions = new Set();
  const compileVersions = new Set();
  const exits = [];
  const targetCells = [];
  for (const target of Object.keys(TARGETS)) {
    const built = tsfBuild(ws, TARGET_ARGS[target]);
    if (built.checkVersion) checkVersions.add(built.checkPassed ? `${built.checkVersion} passed` : `${built.checkVersion} FAILED`);
    for (const v of built.compileVersions) compileVersions.add(v);
    exits.push(built.status);
    const problems = built.status === 0 ? entryProblems(ws, target) : [`build exit ${built.status}`];
    targetCells.push(problems.length === 0 ? 'built' : problems.join('; '));

    expect(built.status === 0, `${target}: build exit ${built.status}`);
    expect(built.checkVersion === EXPECTED_TYPESCRIPT && built.checkPassed, `${target}: the pre-step did not pass on TypeScript ${EXPECTED_TYPESCRIPT}`);
    expect(built.compileVersions.length === 1 && built.compileVersions[0] === EXPECTED_TYPESCRIPT, `${target}: the compile named ${built.compileVersions.join(', ') || 'no TypeScript version'}`);
    expect(problems.length === 0, `${target}: ${problems.join('; ')}`);
    if (built.firstError) notes.push(`${cell.name}, ${target}, first error line: ${built.firstError}`);
  }

  rows.push([
    cell.name,
    installed.warnings.length === 0 ? 'ok' : `ok, ${installed.warnings.length} warning line(s)`,
    inside,
    ownTsc,
    [...checkVersions].join(', ') || 'not run',
    [...compileVersions].join(', ') || 'none',
    exits.join(', '),
    ...targetCells,
    '',
  ]);

  if (cell.extraRun === 'type-error') {
    write(path.join(ws, 'packages', 'app', 'src', 'index.ts'), APP_SOURCE_WITH_TYPE_ERROR);
    removeOutputs(ws);
    const built = tsfBuild(ws, TARGET_ARGS.local);
    const left = existingOutputs(ws);
    const reported = /error TS2322/.test(built.output);
    expect(built.status === 1, `type-error run: exit ${built.status}, expected 1`);
    expect(reported, 'type-error run: TS2322 not reported');
    expect(!built.compiled, 'type-error run: the build went on to compile');
    expect(left.length === 0, `type-error run: output exists (${left.join(', ')})`);
    if (built.firstError) notes.push(`${cell.name}, type-error run, first error line: ${built.firstError}`);
    rows.push([
      `${cell.name}: type error in app`, '', '', '',
      built.checkVersion ? `${built.checkVersion} ${reported ? 'failed, TS2322' : 'no TS2322'}` : 'not run',
      built.compiled ? built.compileVersions.join(', ') : 'not reached',
      String(built.status),
      left.length === 0 ? 'nothing emitted' : `exists: ${left.join(', ')}`, '', '',
      '',
    ]);
    write(path.join(ws, 'packages', 'app', 'src', 'index.ts'), APP_SOURCE);
  }

  if (cell.extraRun === 'base-url') {
    const rootTsconfigPath = path.join(ws, 'tsconfig.json');
    const original = fs.readFileSync(rootTsconfigPath, 'utf-8');
    const withBaseUrl = JSON.parse(original);
    withBaseUrl.compilerOptions.baseUrl = '.';
    write(rootTsconfigPath, withBaseUrl);
    removeOutputs(ws);
    const built = tsfBuild(ws, TARGET_ARGS.local);
    const left = existingOutputs(ws);
    const reported = /error TS5102/.test(built.output);
    const workspaceOwn = run(path.join(ws, 'node_modules', '.bin', 'tsc'), ['--noEmit'], ws);
    expect(built.status === 1, `baseUrl run: exit ${built.status}, expected 1`);
    expect(reported, 'baseUrl run: TS5102 not reported');
    expect(left.length === 0, `baseUrl run: output exists (${left.join(', ')})`);
    if (built.firstError) notes.push(`${cell.name}, baseUrl run, first error line: ${built.firstError}`);
    rows.push([
      `${cell.name}: root baseUrl`, '', '', '',
      built.checkVersion ? `${built.checkVersion} ${reported ? 'failed, TS5102' : 'no TS5102'}` : 'not run',
      built.compiled ? built.compileVersions.join(', ') : 'not reached',
      String(built.status),
      left.length === 0 ? 'nothing emitted' : `exists: ${left.join(', ')}`, '', '',
      `the workspace's own tsc ${ownTsc} --noEmit on the same tsconfig: exit ${workspaceOwn.status}`,
    ]);
    fs.writeFileSync(rootTsconfigPath, original);
  }

  return { rows, notes, unmet };
}

/** Prints rows as a Markdown table. */
function printTable(header, rows) {
  const line = (cells) => `| ${cells.join(' | ')} |`;
  console.log(line(header));
  console.log(line(header.map(() => '---')));
  for (const row of rows) console.log(line(row));
}

function main() {
  let scratch;
  let tarball;
  try {
    scratch = makeScratchRoot();
    tarball = packTsf(scratch);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    if (scratch && !KEEP) fs.rmSync(scratch, { recursive: true, force: true });
    process.exit(2);
  }

  const rows = [];
  const notes = [];
  const unmet = [];
  try {
    for (const cell of CELLS) {
      const result = runCell(scratch, cell, tarball);
      rows.push(...result.rows);
      notes.push(...result.notes);
      unmet.push(...result.unmet);
    }
  } finally {
    if (KEEP) console.log(`Scratch directory kept: ${scratch}`);
    else fs.rmSync(scratch, { recursive: true, force: true });
  }

  const versionOf = (command) => run(command, ['--version'], REPO_ROOT).output.trim();
  console.log(`Tarball: ${path.basename(tarball)}; expected TypeScript ${EXPECTED_TYPESCRIPT}`);
  console.log(`Node ${process.version}, pnpm ${versionOf('pnpm')}, npm ${versionOf('npm')}, ${process.platform} ${process.arch}\n`);
  printTable(
    ['Row', 'Install', 'TypeScript inside TSF', "Workspace's own tsc", 'Pre-step', 'Compile', 'Build exit (local, esm, npm)', 'local', 'esm', 'npm', 'Note'],
    rows,
  );
  console.log('\nVerbatim lines:');
  console.log(notes.length === 0 ? '  (none)' : notes.map((note) => `  ${note}`).join('\n'));
  console.log('\nExpectations not met:');
  console.log(unmet.length === 0 ? '  none' : unmet.map((item) => `  ${item}`).join('\n'));
  process.exit(unmet.length === 0 ? 0 : 1);
}

main();
