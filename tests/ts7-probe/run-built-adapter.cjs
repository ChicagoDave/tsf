/**
 * @fileoverview Drives the built TypeScript 7 adapter from CommonJS
 * @module tsf/tests/ts7-probe/run-built-adapter
 *
 * Purpose: shows the production module format doing the work. It `require()`s
 * the compiled adapter from `dist/compilers/tsc7.js` (plain CommonJS, the form
 * TSF ships, with no Vitest loader involved) and compiles a temporary
 * two-package workspace with the TypeScript 7.1 installed in this directory.
 *
 * Public interface: run `pnpm build` first, then `node tests/ts7-probe/run-built-adapter.cjs`.
 * It prints one JSON document and exits 0 when both packages compile and their
 * entry points exist on disk, 1 otherwise:
 *   { ok, node, typescript, packages: [{ name, success, diagnostics, emitted: [...] }] }
 *
 * Owner context: TypeScript 7.1 adapter spike, Phase 2
 * (docs/work/archive/typescript-7-adapter-spike). The workspace is written under the OS
 * temp directory and removed before exit.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ADAPTER = path.resolve(__dirname, '..', '..', 'dist', 'compilers', 'tsc7.js');

const TSCONFIG = {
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

/**
 * Writes one package of the temporary workspace and returns its PackageInfo.
 * @param {string} root - workspace root
 * @param {string} dirName - directory name under packages/
 * @param {string} name - package name
 * @param {string[]} dependencies - workspace packages it depends on
 * @param {string} source - contents of src/index.ts
 * @returns {{name: string, path: string, tsconfig: string, dependencies: string[], entryPoint: string}}
 */
function writePackage(root, dirName, name, dependencies, source) {
  const pkgPath = path.join(root, 'packages', dirName);
  fs.mkdirSync(path.join(pkgPath, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(pkgPath, 'package.json'),
    JSON.stringify({ name, version: '1.0.0', main: 'dist/index.js' }),
  );
  fs.writeFileSync(path.join(pkgPath, 'tsconfig.json'), JSON.stringify(TSCONFIG, null, 2));
  fs.writeFileSync(path.join(pkgPath, 'src', 'index.ts'), source);
  return {
    name,
    path: pkgPath,
    tsconfig: path.join(pkgPath, 'tsconfig.json'),
    dependencies,
    entryPoint: 'src/index.ts',
  };
}

/**
 * Compiles the two-package workspace with the built adapter.
 * @returns {{ok: boolean, node: string, typescript: string, packages: object[]}}
 * @throws when the built adapter is missing or fails to load
 */
function runBuiltAdapter() {
  if (!fs.existsSync(ADAPTER)) {
    throw new Error(`Built adapter not found at ${ADAPTER}. Run "pnpm build" first.`);
  }
  const { createTs7Compiler } = require(ADAPTER);
  const compile = createTs7Compiler(__dirname);

  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'tsf-built-ts7-'));
  try {
    const core = writePackage(
      root,
      'core',
      '@test/core',
      [],
      'export const greet = (name: string): string => `hi ${name}`;\n',
    );
    const app = writePackage(
      root,
      'app',
      '@test/app',
      ['@test/core'],
      "import { greet } from '@test/core';\nexport const run = (): string => greet('tsf');\n",
    );
    const packages = new Map([
      [core.name, core],
      [app.name, app],
    ]);
    const target = { name: 'local', config: { imports: 'preserve', outDir: 'dist', declarations: true } };

    const results = [core, app].map((pkg) => {
      const result = compile(pkg, target, root, packages);
      const emitted = ['index.js', 'index.d.ts'].filter((f) => fs.existsSync(path.join(pkg.path, 'dist', f)));
      return {
        name: pkg.name,
        success: result.success,
        diagnostics: result.diagnostics,
        emitted: emitted.map((f) => path.join('packages', path.basename(pkg.path), 'dist', f)),
      };
    });

    return {
      ok: results.every((r) => r.success && r.emitted.length === 2),
      node: process.version,
      typescript: require('typescript').version,
      packages: results,
    };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

try {
  const report = runBuiltAdapter();
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!report.ok) process.exitCode = 1;
} catch (err) {
  process.stdout.write(JSON.stringify({ ok: false, node: process.version, message: String(err.message || err) }, null, 2) + '\n');
  process.exitCode = 1;
}
