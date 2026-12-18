/**
 * @fileoverview Runs TSF's real `build` command on a workspace with a chosen compiler
 * @module tsf/tests/ts7-probe/build-workspace
 *
 * Purpose: answers "does TypeScript 7.1 make TSF work the same or better?" on a
 * real workspace. It runs the built TSF CLI (`dist/cli/index.js build ...`)
 * against a workspace directory. With `ts7` it first replaces what
 * `getCompiler('tsc')` returns with the TypeScript 7 adapter, so the whole build
 * pipeline (ordering, caching, transforms) is TSF's own and only the compile
 * function differs. Nothing under src/ is changed and no config can select this.
 *
 * Public interface (run `pnpm build` in the TSF repo first):
 *   node tests/ts7-probe/build-workspace.cjs <ts6|ts7> <workspaceDir> [tsf build args...]
 * - `ts6`: TSF's default tsc adapter on the TypeScript installed at the TSF repo root.
 * - `ts7`: the adapter in dist/compilers/tsc7.js on the TypeScript 7.1 in this directory.
 * The exit code is the build's. One line on stderr reports the wall-clock time.
 *
 * Owner context: TypeScript 7.1 adapter spike. The workspace is built in place:
 * point this at a throwaway clone, not at a working copy.
 */

'use strict';

const path = require('path');

const DIST = path.resolve(__dirname, '..', '..', 'dist');

/**
 * Makes `getCompiler` hand out the TypeScript 7 adapter wherever it would hand out tsc.
 * Other transpilers (esbuild) are left to the original function.
 */
function useTs7Compiler() {
  const compilers = require(path.join(DIST, 'compilers', 'index.js'));
  const { createTs7Compiler } = require(path.join(DIST, 'compilers', 'tsc7.js'));
  const compileWithTs7 = createTs7Compiler(__dirname);
  const original = compilers.getCompiler;
  compilers.getCompiler = (transpiler) =>
    transpiler === undefined || transpiler === 'tsc' ? compileWithTs7 : original(transpiler);
}

const [compiler, workspaceDir, ...buildArgs] = process.argv.slice(2);
if ((compiler !== 'ts6' && compiler !== 'ts7') || !workspaceDir) {
  process.stderr.write('usage: node build-workspace.cjs <ts6|ts7> <workspaceDir> [tsf build args...]\n');
  process.exit(2);
}

if (compiler === 'ts7') useTs7Compiler();

const started = process.hrtime.bigint();
process.on('exit', (code) => {
  const seconds = Number(process.hrtime.bigint() - started) / 1e9;
  process.stderr.write(`[build-workspace] compiler=${compiler} exit=${code} wall=${seconds.toFixed(2)}s\n`);
});

process.chdir(path.resolve(workspaceDir));
process.argv = [process.argv[0], path.join(DIST, 'cli', 'index.js'), 'build', ...buildArgs];
require(path.join(DIST, 'cli', 'index.js'));
