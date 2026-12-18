/**
 * @fileoverview CommonJS loader check for the TypeScript 7.1 sync API
 * @module tsf/tests/ts7-probe/load-sync-api
 *
 * Purpose: shows whether a CommonJS module, which is what TSF compiles to, can
 * load the ESM-only `typescript/sync` entry of TypeScript 7.1 with a plain
 * synchronous `require()` and make one round trip to the native compiler.
 *
 * Public interface: run as `node load-sync-api.cjs`. It prints one JSON line to
 * stdout and exits 0 when the load and round trip succeed, 1 when they do not:
 *   { ok: true,  node, typescript, requireMs, roundTripMs }
 *   { ok: false, node, code, message }
 *
 * Owner context: TypeScript 7.1 adapter spike (docs/work/archive/typescript-7-adapter-spike).
 * `typescript` resolves from this directory's own package.json, which pins 7.1.2;
 * the repository root stays on TypeScript 6.0. Run it under other Node versions
 * to find the Node floor that loading 7.1 from CommonJS requires.
 */

'use strict';

/**
 * Milliseconds elapsed since a `process.hrtime.bigint()` reading.
 * @param {bigint} since - an earlier hrtime reading
 * @returns {number} elapsed milliseconds
 */
function msSince(since) {
  return Number(process.hrtime.bigint() - since) / 1e6;
}

/**
 * Requires the 7.1 sync API, opens one API instance, makes one request and closes it.
 * @returns {{ok: true, node: string, typescript: string, requireMs: number, roundTripMs: number}}
 * @throws whatever `require()` or the API throws; the caller reports it
 */
function loadAndRoundTrip() {
  const beforeRequire = process.hrtime.bigint();
  const ts7 = require('typescript/sync');
  const requireMs = msSince(beforeRequire);

  const beforeRoundTrip = process.hrtime.bigint();
  const api = new ts7.API();
  let parsed;
  try {
    parsed = api.parseConfigFileTextToJson('tsconfig.json', '{"compilerOptions":{"strict":true}}');
  } finally {
    api.close();
  }
  const roundTripMs = msSince(beforeRoundTrip);

  if (!parsed || !parsed.config || parsed.config.compilerOptions.strict !== true) {
    throw new Error(`unexpected round-trip result: ${JSON.stringify(parsed)}`);
  }

  return {
    ok: true,
    node: process.version,
    typescript: require('typescript').version,
    requireMs,
    roundTripMs,
  };
}

try {
  process.stdout.write(JSON.stringify(loadAndRoundTrip()) + '\n');
} catch (err) {
  process.stdout.write(
    JSON.stringify({
      ok: false,
      node: process.version,
      code: err && err.code ? err.code : null,
      message: String(err && err.message ? err.message : err).split('\n')[0],
    }) + '\n',
  );
  process.exitCode = 1;
}
