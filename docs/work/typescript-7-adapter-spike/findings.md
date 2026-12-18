# Findings: TypeScript 7.1 compiler adapter spike

**Plan**: `docs/work/typescript-7-adapter-spike/plan.md`
**Started**: 2026-12-18 (Phase 1)
**Environment for every observation below**: macOS arm64, Node v25.8.1, pnpm 10.28.2, typescript 6.0.3 at the root, typescript 7.1.2 in `tests/ts7-probe`.

Each row says how it is known. **Observed** means a test in `tests/ts7-api-probe.test.ts` asserts it against the real 7.1.2 package. **Read** means it was read from the installed package or a cited page and not run. **Not checked** means exactly that.

## 1. Coexistence: how 7.1 installs beside 6.0

**Decision**: TypeScript 7.1.2 is a dependency of a separate pnpm workspace member, `tests/ts7-probe` (`tsf-ts7-probe`, private). `pnpm-workspace.yaml` lists that one directory under `packages`. The root `package.json` is unchanged from main.

| Criterion from the plan | Result | How known |
|---|---|---|
| The bare `typescript` specifier still resolves to 6.0.3 for `src/`, `tests/` and the build | Holds | Observed |
| The `tsc` bin that `pnpm build` runs is still 6.0.3 | Holds: `node_modules/.bin/tsc --version` prints 6.0.3; the 7.1 bin lands only in `tests/ts7-probe/node_modules/.bin` | Observed |
| This platform's 7.1 native binary installs through its optional dependency | Holds: `@typescript/typescript-darwin-arm64@7.1.2` is installed and the API reaches it | Observed (darwin-arm64 only) |
| `pnpm install --frozen-lockfile` passes | Holds | Run once by hand after the install |
| `dependencies`, `peerDependencies` and `version` stay as on main | Holds: `git diff main -- package.json` is empty | Observed |

**Rejected: an npm-alias devDependency at the root** (`typescript-7` pointing at `npm:typescript@7.1.2`). It was installed and checked, then removed. Both packages ship a `tsc` bin, and pnpm linked the 7.1.2 one into the root `node_modules/.bin`: `npx tsc --version` printed 7.1.2, so `pnpm build` and every `npx tsc --noEmit` gate would have compiled TSF with 7.1. The bare `typescript` specifier did stay on 6.0.3 under the alias; only the bin was shadowed.

**Rejected: a standalone nested project with its own lockfile** (not a workspace member). The root `pnpm install --frozen-lockfile` would not install it, so a fresh clone and the publish workflow would each need a second install step before the probe test could pass.

**What the decision costs**
- The repository is now a pnpm workspace with two projects. `pnpm add` at the root needs `-w`.
- The plan's Phase 1 demonstration expected a `devDependencies` change in the root `package.json`. There is none; the change is in `pnpm-workspace.yaml`, `pnpm-lock.yaml` and the new `tests/ts7-probe/package.json`. Two of those files are outside the phase's Files line.
- `src/` cannot resolve 7.1 by a bare specifier. The Phase 2 adapter has to be told where to resolve `typescript/sync` from. That matches how a real consumer would supply 7.1 (from the project being built, not from TSF's own dependency), so it is recorded here as a Phase 2 design input and not as a defect.

## 2. Probe answers

### (a) Does the API find the tsconfig itself?

No. `createProgram([], {})` in a directory that holds a `tsconfig.json` returns a program with no root files and empty options (Observed). Root files and options must come from a parse:

- `api.parseConfigFile(path)` reads and parses in one call and returns `fileNames`, `options`, `raw`, `errors` and `compileOnSave` (Observed).
- `api.readConfigFile(path)` followed by `api.parseJsonConfigFileContent(json, { configDirectory })` is the pair `tsc.ts` uses today. It gives the same `fileNames` and the same `options`, except that it leaves out `options.configFilePath`. Passing `{ configFileName }` instead of `{ configDirectory }` makes it identical to the one-call form (Observed).

### (b) Option and diagnostic shapes

- **Parsed options are enum numbers and absolute paths.** `module: "nodenext"` becomes `199`, `moduleResolution: "nodenext"` becomes `99`, `target: "ES2022"` becomes `9`; `rootDir` and `outDir` come back absolute. `parsed.raw` keeps the user's strings (Observed).
- **`createProgram` takes those enum numbers, not tsconfig strings.** The type is named `RawCompilerOptions`, which reads as if it took the JSON shape; it does not. Passing `{ target: 'ES2022' }` makes the native compiler panic (`interface conversion: interface {} is string, not float64`), which reaches JavaScript as a thrown `Error` carrying a Go stack trace. The API instance survives and answers the next request (Observed). **This corrects Phase 2 item 1 of the plan**, which says the adapter overrides `module` "as the raw option string": it must override with `ModuleKind` numbers.
- **A diagnostic** is a plain object: `fileName` (absolute), `pos`, `end`, `startPosition` and `endPosition` (`{ line, character }`, zero-based), `code`, `category` (`DiagnosticCategory.Error` is `1`), `text`, and `sourceLines` (Observed).
- **Replacing `getPreEmitDiagnostics`**: there is no single call. The union of `getConfigFileParsingDiagnostics`, `getProgramDiagnostics`, `getGlobalDiagnostics`, `getSyntacticDiagnostics` and `getSemanticDiagnostics` (plus `getDeclarationDiagnostics` when declarations are on) covers it. An options error appears in both `getProgramDiagnostics` and `getGlobalDiagnostics`, so the union must be passed through `sortAndDeduplicateDiagnostics`, which the package exports (Observed).
- **Replacing `flattenDiagnosticMessageText` and `getLineAndCharacterOfPosition`**: `flattenDiagnosticMessage(diagnostic, newLine)` returns the text, and the position is already on the diagnostic. `formatDiagnostics(diagnostics, program)` prints `src/index.ts(2,14): error TS2322: ...`, with a one-based line and column and a path relative to the API's `cwd`, which is the shape `tsc.ts` builds by hand today (Observed).

### (c) Does emit write files?

Yes. `program.emit()` writes `.js` and `.d.ts` to disk itself and returns `{ emitSkipped, diagnostics, emittedFiles }`, where `emittedFiles` holds absolute paths and no contents; `fileSystem` is undefined when no virtual filesystem was configured. Emit honors an overridden `outDir`, `module` and `moduleResolution` given as enum numbers. Emit is not skipped when the program has a type error or a removed-option error (Observed). `emitToString()` exists for contents without writing (Read).

### (d) What one API instance costs

Measured by hand on this machine, single runs, not a benchmark:

| Step | Time |
|---|---|
| `require('typescript/sync')`, first load | about 20 to 30 ms |
| `new API()` | about 4 ms |
| First request (spawns the native process) | about 5 ms |
| `close()` | under 1 ms |

The probe asserts only that open, one request and close together stay under one second. One instance per `compile()` call, closed in `finally`, is affordable.

### (e) A user's removed options, and bundler with commonjs

| A user's tsconfig has | 7.1.2 does | How known |
|---|---|---|
| `baseUrl` | Parses with no error. The program reports `TS5102: Option 'baseUrl' has been removed. Please remove it from your configuration.` Emit still writes files. | Observed |
| `baseUrl` with `ignoreDeprecations: "6.0"` | The same TS5102. `ignoreDeprecations` silences nothing. | Observed |
| `moduleResolution: "node10"` or `"node"` | The program reports `TS5108: Option 'moduleResolution=node10' has been removed.` Emit still writes files. | Observed |
| `module: "commonjs"` with `moduleResolution: "bundler"` | Accepted with no diagnostic; emits CommonJS. | Observed |

Consequence for Phase 2: a 7.1-leg case for a user's `baseUrl` asserts a failed build whose diagnostics name `baseUrl` (TS5102), and the bundler-to-node10 downgrade that the 6.0 adapter applies on 5.x has no 7.x counterpart to write.

## 3. Loading 7.1 from CommonJS

- **It loads.** `tests/ts7-probe/load-sync-api.cjs`, a CommonJS file, `require()`s the ESM-only `typescript/sync`, opens an API, makes one round trip and closes it, under Node v25.8.1 (Observed; the probe runs it in a child process). The sync entry has no top-level await, which is what `require()` of an ES module needs.
- **`CompileFn` can stay synchronous.** `typescript/sync` blocks on each request, so nothing in the adapter needs a Promise. Phase 2's stop condition (the sync API cannot be loaded synchronously from CommonJS) is not met on this Node.
- **Node floor: 20.19.0 on the 20 line, 22.12.0 on the 22 line, and no Node 18 at all.** This is Read, not run: Node's release notes say `require()` of an ES module stopped needing a flag in 22.12.0 and 20.19.0; Node 18 never had it. TSF declares `engines.node >=18`, so the 7.1 adapter cannot be loaded on every Node TSF allows. `process.features.require_module` is the runtime check Node documents for this.
- **Not checked**: running the loader under Node 18, 20, 22 or 24. Fetching those Node builds was not permitted in this session. The 7.1.2 package declares `engines.node >=16.20.0`, which says nothing about `require()` from CommonJS.

## 4. Stability of the 7.1 API

**Not marked unstable or experimental, and not promised stable either.**

- The 7.1.2 package's `README.md` and its declaration files contain no statement about API stability (Read; searched for unstable, experimental, preview, subject to change).
- The release announcement lists `typescript/sync`, `typescript/async`, `typescript/ast` and `typescript/fs` with their purposes and no stability label. The only entry labelled "(Experimental)" is `typescript/wasm`. It says the API's fuller documentation "is currently out for review" (Read, through a fetch of the post; the later part of the page was summarized, not read verbatim).
- The announcement calls the 7.1 compiler release stable. It does not extend that word to the API.

The same post states a contract the adapter must follow: `API` and `Program` instances are disposable and are not reclaimed by the garbage collector, so each must be closed or disposed explicitly, or the native side leaks.

Sources: [Announcing TypeScript 7.1](https://devblogs.microsoft.com/typescript/announcing-typescript-7-1/), [Node v20.19.0 release notes](https://nodejs.org/en/blog/release/v20.19.0), [Node v22.12.0 release notes](https://nodejs.org/en/blog/release/v22.12.0).

## 5. TypeScript 6.0 API call sites in TSF

Corrected inventory, read by the planner on 2026-12-18 and carried over from the plan's Verified facts.

| 6.0 call | Where | 7.1 counterpart |
|---|---|---|
| `readConfigFile`, `parseJsonConfigFileContent` with `ts.sys` | `src/utils/tsconfig.ts`, `src/compilers/tsc.ts`, `src/compilers/esbuild.ts` | `api.readConfigFile` and `api.parseJsonConfigFileContent`, or `api.parseConfigFile` (Observed) |
| `createProgram`, `getPreEmitDiagnostics` | `src/compilers/tsc.ts` (lines 216, 239), `src/compilers/esbuild.ts#emitDeclarationsOnly` (lines 186, 192) | `api.createProgram`; a deduplicated union of the per-kind calls (Observed) |
| `flattenDiagnosticMessageText`, `getLineAndCharacterOfPosition` | `src/compilers/tsc.ts` | `flattenDiagnosticMessage`; positions on the diagnostic; or `formatDiagnostics` (Observed) |
| `ModuleKind`, `ModuleResolutionKind` enums | `src/compilers/tsc.ts` | Exported from `typescript/sync` with the same member names (Observed for the members used here) |
| `version`, `versionMajorMinor` | `src/compilers/tsc.ts` | The root `typescript` export, which holds only those two (Observed) |
| `ts.sys.directoryExists`, `ts.sys.readDirectory` | `src/compilers/tsc.ts#collectOutputFiles` | Node `fs`; `emit()` also returns `emittedFiles` (Observed) |
| `transpileModule` | `src/compilers/rollup-bundler.ts:121` (esbuild-failure fallback) | `api.transpileModule`, with options as enum numbers (run once by hand, not in the probe) |
| `import * as ts from 'typescript'`, unused | `src/transform/imports.ts`, `src/transform/declarations.ts` | None needed; both work by regex and text |

## 6. Open after Phase 1

- The Node floor is read from release notes and not run (section 3).
- Only darwin-arm64 was exercised. The publish workflow runs on Linux, where a frozen install will now also fetch the linux 7.1 binary and run the probe test.
- How the adapter locates 7.1 at run time is a Phase 2 design input (section 1).
- Workspace `paths` injection without `baseUrl` on 7.1 was not probed here; it is the first thing the Phase 2 compat leg exercises.

## 7. Phase 2: the adapter and the two-leg compat suite

**Added**: `src/compilers/tsc7.ts` exports `createTs7Compiler(typescriptFrom)` and `compileWithTs7`, both matching `CompileFn`, which is unchanged. The adapter is not registered in `getCompiler`, the `transpiler` type or the config validator. `src/compilers/tsc.ts` changed only by exporting three existing helpers. `tests/ts6-compat.test.ts` runs its 15 adapter-driven cases once per leg.

All results below are Observed on macOS arm64, Node v25.8.1, on 2026-12-18.

### Per-case results

| Case | 6.0.3 leg (`compile`) | 7.1.2 leg (`createTs7Compiler`) |
|---|---|---|
| Package with no workspace deps compiles cleanly | pass | pass |
| Local build of a dependent package injects no deprecated option | pass | pass |
| npm staging build (orchestrator shape) | pass | pass |
| Relative-imports staging build | pass | pass |
| CommonJS target over a bundler-resolution tsconfig | pass | pass |
| `./src`-prefixed rootDir, local build | pass | pass |
| `./src`-prefixed rootDir, npm staging build | pass | pass |
| Nested rootDir, local build | `it.fails` (issue 3 flatten defect) | `it.fails`, same wrong layout (`dist/lib/index.js`) |
| Nested rootDir, npm staging build | `it.fails` (issue 3 flatten defect) | `it.fails`, same wrong layout |
| User-declared `paths` without `baseUrl` are honored | pass | pass |
| rootDir omitted, local build | pass | pass |
| rootDir omitted, npm staging build | pass | pass |
| Warns when `module` is unset and emits the compiler default | pass (ESM) | pass (ESM) |
| No warning when the target sets `module`; maps `preserve` | pass | pass |
| A user's own `baseUrl` is surfaced | pass: build fails with the 6.x deprecation | pass with a 7.x expectation: build fails with one diagnostic naming `baseUrl` as removed |

The 6.0 leg is 15 adapter cases plus the esbuild declaration case and three `resolveRootDir` cases, which still run once: 19 cases, 17 passing and 2 `it.fails`, as on main. The two `it.fails` cases were run unmarked once on both legs to confirm they fail on the same assertion with the same layout, then marked again.

**The one 7.x expectation** is the user-`baseUrl` case. TypeScript 7 removed the option (TS5102) where 6.x deprecates it, so the wording differs; the outcome ADR-0002 Decision 2 requires is the same on both: the build fails and the user's error is surfaced, on 7.x exactly once.

**No adapter fix was needed** to make a 7.1 case pass, and no case needed `it.fails` for a 7.1 defect.

### The adapter's own contract (7.1 only)

Eleven more cases cover what the shared cases do not:

- `outputFiles`, source and declaration maps included, and an untouched tsconfig on disk;
- a dependent package's tsconfig untouched after a build that injects `paths` and widens rootDir;
- a type error formatted as `packages/core/src/index.ts(2,14): error TS2322: ...`;
- `compileWithTs7` loading TypeScript 7 from the workspace being built;
- a `preserve` target over a commonjs tsconfig keeping ES module syntax;
- a user's own `paths` entry kept instead of the injected one, shown with an entry that names a different file;
- a relative build repointing an emitted relative specifier whose target is missing from the output;
- four refusals that write nothing: a TypeScript older than 7, no TypeScript found, an unreadable tsconfig, and a Node that cannot `require()` an ES module. The last one overrides `process.features.require_module`; it is the only override in the suite and it is of the Node runtime, not of TypeScript.

Four of these were added after the mutation check, which found the relative-import repair and declaration maps untested on the 7.1 adapter.

**Two shared cases are weak on both legs, and were left as they are on main.** The mutation check graded them as assertions that cannot fail:

- "does not warn when the target sets module, and maps preserve": the fixture's tsconfig already sets `module: esnext`, so the output is the same whether or not `preserve` is mapped.
- "honors user-declared paths without baseUrl and injects nothing for them": the user's entry names the same file the adapter would inject.

The 7.1-only cases above cover both behaviors with fixtures that can fail. The 6.0 leg still has only the weak versions; the stronger `preserve` fixture (bundler with commonjs) is not valid on TypeScript 5.x, so it cannot simply replace the shared case.

**Untested**: the refusal when `typescript/sync` itself fails to load from a TypeScript 7 that resolves (TypeScript 7.0, which shipped without an API, is the real instance). Testing it needs a 7.0 install.

### Built adapter

After `pnpm build` (TypeScript 6.0.3), `node tests/ts7-probe/run-built-adapter.cjs` loaded `dist/compilers/tsc7.js` from plain CommonJS, compiled a two-package workspace with 7.1.2 and reported `index.js` and `index.d.ts` emitted for both packages. This driver is run by hand; it is not part of `vitest run`.

### Wall-clock time

Single verbose run, per-case times summed: the 15 cases took about 1.6 s on the 6.0 leg and about 0.6 s on the 7.1 leg. Each 7.1 case opens and closes its own API instance (two or three per case). These are fixtures of two tiny packages, so the ratio says nothing reliable about a real workspace.

### Behavior differences between the legs

1. **Removed options.** 6.x reports a user's `baseUrl` as a deprecation; 7.x reports it as removed. Both fail the build.
2. **No resolution downgrade.** The 6.0 adapter downgrades bundler resolution to node10 on TypeScript 5.x only. The 7.1 adapter has no such branch: 7.x accepts bundler with commonjs and has no node10.
3. **Diagnostics need deduplicating on 7.x.** An options error is returned by two of the per-kind calls; the adapter passes the union through `sortAndDeduplicateDiagnostics`. This also sorts them, so their order can differ from the 6.0 leg's.
4. **Options are enum numbers.** The adapter looks `module` up by member name in the loaded 7.x `ModuleKind`; it never passes a tsconfig string.
5. **Where TypeScript comes from.** The 6.0 adapter imports `typescript`. The 7.1 adapter resolves it from a directory: the one given to `createTs7Compiler`, or the workspace root for `compileWithTs7`.

### Kept the same on purpose

- Config-parse errors (`parsed.errors`) are not added to the result, because the 6.0 adapter does not add them either. Whether both should is a separate question.
- The widened-rootDir check and the `paths` planning are copied from `compile` in `tsc.ts`, about sixty lines. This is a second copy of the site open issue 3 names; a later consolidation has to update both files.

### What the adapter still needs from TypeScript 6.0

`tsc7.ts` imports `resolveRootDir` and the `tsc.ts` helpers, and both of those modules import the 6.0 `typescript` at load. The 7.1 adapter therefore cannot run without TypeScript 6.0 installed beside it. In a consumer's project that holds as long as TSF keeps `typescript ~6.0.3` as its own dependency.

### Not checked in Phase 2

- Any platform other than macOS arm64, and any Node other than v25.8.1.
- TypeScript 5.9.3 on the restructured suite. The 6.0 leg was re-proved on 6.0.3 only.
- A real multi-package workspace such as Sharpee; every fixture here is two tiny packages.
- Declaration maps, incremental builds, project references and `tsf watch`, none of which the compat cases exercise.
