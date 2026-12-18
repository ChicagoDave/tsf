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
