/**
 * @fileoverview `tsf` below the Node.js floor exits with a clear message
 * @module tsf/tests/cli-node-floor
 *
 * Runs the built CLI (dist/cli/index.js) with a preload that reports an older
 * `process.versions.node` (22.11.0, below the package.json engines floor of
 * 22.12.0) and asserts it exits non-zero naming the floor before it loads the
 * command modules. Also checks that a supported Node.js still prints --version.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync, execSync, spawnSync } from 'child_process';

const ROOT = path.resolve(__dirname, '..');
const CLI = path.join(ROOT, 'dist', 'cli', 'index.js');

const FAKE_22_11 = "Object.defineProperty(process.versions,'node',{value:'22.11.0',configurable:true});";

describe('tsf CLI Node.js floor', () => {
  beforeAll(() => {
    execSync('pnpm build', { cwd: ROOT, stdio: 'pipe' });
  }, 120000);

  it('prints the version on a supported Node.js', () => {
    const expected = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')).version;
    const printed = execFileSync(process.execPath, [CLI, '--version'], { cwd: ROOT, encoding: 'utf-8' }).trim();

    expect(printed).toBe(expected);
  });

  it('names the Node.js floor and exits before loading the CLI below it', () => {
    const preload = `data:text/javascript,${encodeURIComponent(FAKE_22_11)}`;
    const result = spawnSync(process.execPath, ['--import', preload, CLI, '--version'], {
      cwd: ROOT,
      encoding: 'utf-8',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('22.12.0');
    expect(result.stderr).toContain('22.11.0');
    expect(result.stderr).not.toContain('ERR_REQUIRE_ESM');
  });
});
