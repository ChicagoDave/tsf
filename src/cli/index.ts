#!/usr/bin/env node
/**
 * @fileoverview TSF CLI entry point.
 * @module tsf/cli
 *
 * Checks the running Node.js version against the `engines.node` floor before
 * any other module loads. The command modules pull in TypeScript's synchronous
 * API, which needs `require(esm)` support (Node 20.19+ / 22.12+); on an older
 * Node.js the raw `ERR_REQUIRE_ESM` error names a TypeScript file and not the
 * Node.js version. The check runs first so the CLI can exit with a clear
 * message instead.
 */

import * as fs from 'fs';
import * as path from 'path';

const PACKAGE_JSON = path.join(__dirname, '..', '..', 'package.json');
const FALLBACK_FLOOR = '22.12.0';

/**
 * Read the Node.js floor from `engines.node` in package.json.
 * @returns the floor as `major.minor.patch`
 */
function readNodeFloor(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf-8'));
    const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(pkg.engines?.node ?? ''));
    if (match) return match[0];
  } catch {
    // fall back to the known floor when package.json cannot be read
  }
  return FALLBACK_FLOOR;
}

/**
 * Compare two `major.minor.patch` version strings.
 * @param a - first version
 * @param b - second version
 * @returns negative when `a < b`, 0 when equal, positive when `a > b`
 */
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

const floor = readNodeFloor();

if (compareVersions(process.versions.node, floor) < 0) {
  console.error(
    `tsf requires Node.js ${floor} or newer (found ${process.versions.node}). ` +
    `Please upgrade Node.js and run the command again.`,
  );
  process.exit(1);
}

// Load the CLI only after the floor check has passed.
// eslint-disable-next-line @typescript-eslint/no-require-imports
require('./main');
