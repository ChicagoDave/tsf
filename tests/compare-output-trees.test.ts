/**
 * @fileoverview The output-tree comparison reports each kind of difference and fails on JavaScript
 * @module tsf/tests/compare-output-trees
 *
 * Each case writes two small trees under the OS temp directory and runs the
 * real script on them, through its exported function and through its command
 * line. The failing fixtures are the point: a JavaScript difference and a
 * file on one side only must both be reported and must both exit 1.
 *
 * Owner context: release verification for TSF 2.0.0 (ADR-0004); the script is
 * tests/packaged-install/compare-output-trees.cjs.
 */

import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

const SCRIPT = path.resolve(__dirname, 'packaged-install', 'compare-output-trees.cjs');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { compareTrees } = require(SCRIPT) as {
  compareTrees: (baselineDir: string, candidateDir: string) => {
    baselineFiles: number;
    candidateFiles: number;
    groups: Record<string, Record<string, number>>;
    onlyInBaseline: string[];
    onlyInCandidate: string[];
    other: string[];
    javascriptDiffering: string[];
    same: boolean;
  };
};

const scratch: string[] = [];

/** Writes a tree from a map of relative path to content and returns its directory. */
function makeTree(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tsf-compare-trees-'));
  scratch.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return dir;
}

/** Runs the script's command line on two directories. */
function runCli(...args: string[]) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf-8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

const map = (fields: Record<string, unknown>) => JSON.stringify({ version: 3, file: 'a.js', sources: ['../src/a.ts'], names: [], ...fields });

/** A baseline as TypeScript 5.9 writes it. */
const BASELINE = {
  'pkg/a.js': 'exports.a = 1;\n',
  'pkg/a.d.ts': 'export declare const a: "x" | "y";\nexport declare const b: string | undefined;\n',
  'pkg/a.js.map': map({ sourceRoot: '', mappings: 'AAAA' }),
  'pkg/a.d.ts.map': map({ sourceRoot: '', mappings: 'AAAA' }),
  'pkg/b.js': 'exports.b = 2;\n',
  'pkg/b.js.map': map({ sourceRoot: '', mappings: 'AAAA' }),
  'pkg/package.json': '{"name":"pkg"}\n',
};

afterAll(() => {
  for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
});

describe('compareTrees', () => {
  it('counts every file as identical when the trees are equal', () => {
    const report = compareTrees(makeTree(BASELINE), makeTree(BASELINE));

    expect(report.baselineFiles).toBe(7);
    expect(report.candidateFiles).toBe(7);
    expect(report.groups['JavaScript'].identical).toBe(2);
    expect(report.groups['declarations'].identical).toBe(1);
    expect(report.groups['JavaScript maps'].identical).toBe(2);
    expect(report.groups['declaration maps'].identical).toBe(1);
    expect(report.groups['other files'].identical).toBe(1);
    expect(report.other).toEqual([]);
    expect(report.same).toBe(true);
  });

  it('counts the known kinds without listing them and still reports the trees as the same', () => {
    const report = compareTrees(
      makeTree(BASELINE),
      makeTree({
        ...BASELINE,
        // quote style only
        'pkg/a.d.ts': "export declare const a: 'x' | 'y';\nexport declare const b: string | undefined;\n",
        // the empty sourceRoot dropped, nothing else
        'pkg/a.js.map': map({ mappings: 'AAAA' }),
        // sourceRoot dropped and different mappings
        'pkg/a.d.ts.map': map({ mappings: 'AACA' }),
        // different mappings, sourceRoot kept
        'pkg/b.js.map': map({ sourceRoot: '', mappings: 'AACA' }),
      }),
    );

    expect(report.groups['declarations'].quoteStyle).toBe(1);
    expect(report.groups['JavaScript maps'].emptySourceRoot).toBe(1);
    expect(report.groups['JavaScript maps'].mappings).toBe(1);
    expect(report.groups['declaration maps'].mappings).toBe(1);
    expect(report.groups['JavaScript'].identical).toBe(2);
    expect(report.other).toEqual([]);
    expect(report.javascriptDiffering).toEqual([]);
    expect(report.same).toBe(true);
  });

  it('lists a declaration or source map that differs in any other way', () => {
    const report = compareTrees(
      makeTree(BASELINE),
      makeTree({
        ...BASELINE,
        // union members in another order: not quote style
        'pkg/a.d.ts': 'export declare const a: "y" | "x";\nexport declare const b: string | undefined;\n',
        // a different source list: not a known source-map kind
        'pkg/a.js.map': map({ sourceRoot: '', mappings: 'AAAA', sources: ['../src/other.ts'] }),
        // the empty sourceRoot dropped, and a field added: more than the known kind
        'pkg/b.js.map': map({ mappings: 'AAAA' }).replace('"version":3', '"version":3,"x":1'),
        'pkg/package.json': '{"name":"pkg","version":"2"}\n',
      }),
    );

    expect(report.other).toEqual(['pkg/a.d.ts', 'pkg/a.js.map', 'pkg/b.js.map', 'pkg/package.json']);
    expect(report.groups['declarations'].other).toBe(1);
    expect(report.groups['JavaScript maps'].other).toBe(2);
    expect(report.groups['other files'].other).toBe(1);
    // No JavaScript differs and no file is missing, so this is for a person to read.
    expect(report.same).toBe(true);
  });

  it('reports a JavaScript file that differs and the trees as not the same', () => {
    const report = compareTrees(makeTree(BASELINE), makeTree({ ...BASELINE, 'pkg/b.js': 'exports.b = 3;\n' }));

    expect(report.javascriptDiffering).toEqual(['pkg/b.js']);
    expect(report.other).toEqual(['pkg/b.js']);
    expect(report.groups['JavaScript'].other).toBe(1);
    expect(report.groups['JavaScript'].identical).toBe(1);
    expect(report.same).toBe(false);
  });

  it('reports a JavaScript file that differs only in quote style as differing', () => {
    const report = compareTrees(
      makeTree({ 'a.js': 'exports.a = "x";\n' }),
      makeTree({ 'a.js': "exports.a = 'x';\n" }),
    );

    expect(report.javascriptDiffering).toEqual(['a.js']);
    expect(report.same).toBe(false);
  });

  it('reports files present on one side only and the trees as not the same', () => {
    const { 'pkg/b.js': dropped, ...withoutB } = BASELINE;
    void dropped;
    const report = compareTrees(makeTree(BASELINE), makeTree({ ...withoutB, 'pkg/c.js': 'exports.c = 1;\n' }));

    expect(report.onlyInBaseline).toEqual(['pkg/b.js']);
    expect(report.onlyInCandidate).toEqual(['pkg/c.js']);
    expect(report.javascriptDiffering).toEqual([]);
    expect(report.same).toBe(false);
  });

  it('refuses an argument that is not a directory', () => {
    const tree = makeTree(BASELINE);

    expect(() => compareTrees(tree, path.join(tree, 'missing'))).toThrow(`Not a directory: ${path.join(tree, 'missing')}`);
    expect(() => compareTrees(path.join(tree, 'pkg', 'a.js'), tree)).toThrow('Not a directory');
  });
});

describe('compare-output-trees.cjs command line', () => {
  it('exits 0 and prints the table when the JavaScript is identical', () => {
    const result = runCli(makeTree(BASELINE), makeTree({ ...BASELINE, 'pkg/a.js.map': map({ mappings: 'AAAA' }) }));

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('| JavaScript | 2 | 2 | 0 | 0 | 0 | 0 |');
    expect(result.stdout).toContain('| JavaScript maps | 2 | 1 | 0 | 1 | 0 | 0 |');
    expect(result.stdout).toContain('JavaScript files that differ: 0');
    expect(result.stdout).toContain('Result: same files, JavaScript identical');
  });

  it('exits 1 and names the file when a JavaScript file differs', () => {
    const result = runCli(makeTree(BASELINE), makeTree({ ...BASELINE, 'pkg/b.js': 'exports.b = 3;\n' }));

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Differ otherwise: 1\n  pkg/b.js');
    expect(result.stdout).toContain('JavaScript files that differ: 1');
    expect(result.stdout).toContain('Result: the trees do not match');
  });

  it('exits 1 and names the file when a file is missing from the candidate', () => {
    const { 'pkg/a.d.ts': dropped, ...withoutDeclaration } = BASELINE;
    void dropped;
    const result = runCli(makeTree(BASELINE), makeTree(withoutDeclaration));

    expect(result.status).toBe(1);
    expect(result.stdout).toContain('Only in baseline: 1\n  pkg/a.d.ts');
    expect(result.stdout).toContain('Result: the trees do not match');
  });

  it('exits 2 with the usage line when an argument is missing', () => {
    const result = runCli(makeTree(BASELINE));

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Not a directory: undefined');
    expect(result.stderr).toContain('Usage: node tests/packaged-install/compare-output-trees.cjs');
    expect(result.stdout).toBe('');
  });
});
