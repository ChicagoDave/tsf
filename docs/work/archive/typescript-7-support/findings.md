# Findings: TSF on TypeScript 7 only

**Plan**: `docs/work/typescript-7-support/plan.md`
**Started**: 2026-12-21 (Phase 1)
**Environment for every observation below**: macOS arm64, Node v25.8.1, pnpm 10.28.2, typescript 7.1.2 as TSF's own dependency.

Each row says how it is known. **Observed** means it was run in this repository, and where a test is named, that test asserts it. **Read** means it was read from the installed package and not run. **Not checked** means exactly that.

## 1. Phase 1: one TypeScript, every call site ported

### Counts

| | Before (TypeScript 6.0.3, spike tip e6f8b2f) | After (TypeScript 7.1.2) | How known |
|---|---|---|---|
| Test files | 15 | 15 | Observed (`pnpm exec vitest run`) |
| Tests | 220 passed | 206 passed | Observed |
| Compat suite | 45 (15 cases on each of two legs, 4 run-once, 11 contract) | 27 (`tests/compile-adapters.test.ts`) | Observed |
| API suite | 22 | 22 (`tests/typescript-api.test.ts`) | Observed |
| Bundler suite | 10 | 13 (`tests/bundler.test.ts`) | Observed |
| Integration suite | 9 | 10 (`tests/integration.test.ts`) | Observed |
| TypeScript imports under `src/` | 6.0 API in 3 files, unused in 2, lazy in 1, 7.1 through `createRequire` in 1 | 7.1 only, static, in 6 files | Observed (grep) |

The drop from 220 to 206 is the second leg and the loader going away, not lost coverage: 15 cases ran twice, 2 weak shared cases and 4 loader cases were deleted, 5 side-by-side install cases were replaced by 2, and 10 cases were added.

### What each port needed

| Call site | What it took | How known |
|---|---|---|
| `src/compilers/tsc.ts` (`compile`) | The spike's adapter with a static import of `typescript/sync` in place of the loader. Its hand-written interface slice, `loadTs7` and the four refusals are gone. | Observed: 20 adapter cases in `tests/compile-adapters.test.ts` |
| Compiler options type | `createProgram` is typed to take `RawCompilerOptions`. The parsed config's `CompilerOptions` carries branded path types (`RootedDirectoryPath`), so a plain string `outDir` or `rootDir` does not type-check against it. The adapter spreads the parsed options into a `RawCompilerOptions` value, which accepts both. Enum options stay numbers in both types. | Observed (the type check failed on `CompilerOptions` and passes on `RawCompilerOptions`) |
| A user's `baseUrl` in the widening check | The 7.1 `CompilerOptions` type has no `baseUrl` member, and a user's `baseUrl` fails the build (TS5102). The branch that resolved relative `paths` entries against `baseUrl` was removed; relative entries resolve against the tsconfig directory. | Observed: "surfaces the user's own baseUrl as removed, exactly once" |
| `src/utils/tsconfig.ts` (`resolveRootDir`) | `api.readConfigFile` and `api.parseJsonConfigFileContent`, same three branches. It takes an optional open API instance and memoizes per tsconfig path; `clearResolvedRootDirs()` empties the memo and `build()` calls it on start. | Observed: four `resolveRootDir` cases, one of which shows the stale answer before the clear and the new one after |
| `src/compilers/esbuild.ts`, tsconfig read | One API instance per compile serves the read and the declaration pass, closed in `finally`. | Observed: three esbuild cases |
| `src/compilers/esbuild.ts` (`emitDeclarationsOnly`) | A program with `emitDeclarationOnly: true` writes `.d.ts` (and `.d.ts.map` when asked) and no `.js`. The first stop condition did not apply. Its diagnostic lines keep their old form (absolute path, no `error TSnnnn`). | Observed: "writes declarations and their maps, and no JavaScript of its own"; "fails the build on a type error" |
| `src/compilers/rollup-bundler.ts` fallback | Moved into `transpileWithTypeScript(api, code, fileName, sourceMap)`, which calls `api.transpileModule` with `ModuleKind.ESNext` and `ScriptTarget.ESNext`. The plugin opens at most one API instance per bundle and closes it in `finally`. | Observed: three cases in `tests/bundler.test.ts`; two in `tests/typescript-api.test.ts` |
| `src/transform/imports.ts`, `src/transform/declarations.ts` | The unused `typescript` imports were deleted. | Observed (type check) |
| TSF's own build | `pnpm build` and `npx tsc --noEmit` are clean on the 7.1.2 `tsc` with the repository tsconfig unchanged. The second stop condition did not apply. | Observed |
| The built CommonJS output | `tests/integration.test.ts` and `tests/integration-phase4.test.ts` run `pnpm build`, then `node dist/cli/index.js build` and `build --npm` on `tests/fixture`. They pass, so the CommonJS output loads the ES-module API with `require()` on this Node. | Observed (Node v25.8.1 only) |

### New files

- `src/compilers/output-layout.ts`: `flattenWidenedOutput`, `fixBrokenRelativeImports`, `getOutputEntryPoint` and `getTransitiveDeps`, moved from the old `tsc.ts` with no logic change. `getOutputEntryPoint` gained an optional API argument that it passes to `resolveRootDir`.
- `src/compilers/diagnostics.ts`: `collectDiagnostics` and `formatDiagnostic`, shared by the tsc adapter and the esbuild declaration pass. Not in the plan's file list by name; it is under `src/compilers/`, which is.

### Test changes

- The compat suite is `tests/compile-adapters.test.ts`: one describe for the tsc adapter, no legs. Its fixtures share one temp directory, so `makeWorkspace` clears the rootDir memo, as a build does when it starts.
- Issue 11: the two weak shared cases are deleted. The strong `preserve` case now also asserts that no warning is logged; the strong user-`paths` case is unchanged.
- The four loader cases went with the loader. The two nested-rootDir `it.fails` cases stay (issue 3).
- The API suite is `tests/typescript-api.test.ts`, typed from `typescript/sync`. New cases: declaration-only emit writes `.d.ts` and `.d.ts.map` and no `.js`; `transpileModule` output with and without a source map; the package is 7.1 and declared with a tilde and no peer.

### What the mutation check found

The mutation-verification agent reported two gaps; both are closed.

- **Nothing tested that `build()` clears the rootDir memo.** Every existing test started a fresh process per build, and a fresh process has an empty memo. `tests/integration.test.ts` now drives the built orchestrator twice in one Node process, adding a source directory between the builds, and asserts on the second build's layout. Run once with the clear removed, the case failed; with it, it passes. Observed. An in-process Vitest case was not possible: `getCompiler` loads `./tsc` with a lazy `require`, which Vitest cannot resolve against the TypeScript sources.
- **The esbuild adapter listed each JavaScript file twice in `outputFiles`** when a target asked for declarations: once after esbuild and again from the declaration pass, which collected the whole output directory. The list is what the build cache records. The defect predates this plan. The adapter now collects once, after both passes, and the declaration-pass case asserts the exact list. Observed.

### Recorded in passing

- **The API's spawn options include `runExternalCode`** ("Allow trusted projects to execute configured external content mapper processes"), and the package ships `schemas/contentmapper.schema.json`. TSF does not set it, so a workspace's content mappers would not run in a TSF build. Read, not run. Content mappers stay out of scope (plan Follow-ups).
- **The rootDir memo is cleared only by `build()`.** A caller that uses `resolveRootDir`, `compile` or the transforms outside `build()` and changes a tsconfig's inputs between calls gets the earlier answer. Nothing in TSF does that today.

## 2. Phase 2: the runtime contract

### What changed

| Item | What it is now | How known |
|---|---|---|
| The type-check pre-step (`src/orchestrator/index.ts`, `runTypeCheck`) | It reads the manifest of the `typescript` package resolved from TSF's own module, takes the version and the `bin.tsc` path from it, and runs that entry with the running Node (`process.execPath`), `--noEmit` or `-b --noEmit`, the workspace root as cwd. npx is not used. The entry is `bin/tsc`, an ES module with no file extension, and Node runs it as given. | Observed: 8 cases in `tests/type-check.test.ts`, each in a workspace under the OS temp directory with no TypeScript installed |
| The info line | `Running type check (TypeScript 7.1.2)...`, logged by `runTypeCheck` itself, so `tsf build --check` and `tsf check` print the same line. Wording is settled in Phase 6. | Observed: asserted in two cases |
| A type error | `tsf build --check` exits 1 with TS2322, never reaches "Compiling", and no `dist` directory exists afterwards. `tsf check` exits 1 with TS2322. | Observed |
| A root `baseUrl` | The check fails with TS5102, which only TypeScript 7 reports. | Observed |
| Build mode | A root tsconfig that sets `composite` is checked with `-b --noEmit`. The case uses a root with `files: []` and a reference to a package that has a type error: with `-b` removed from the source the case failed (exit 0), with it the case passes. | Observed, both ways |
| A check that cannot start | The check fails and logs `Type check could not start: <reason>` when TSF's TypeScript declares no tsc entry, when the root tsconfig is not plain JSON, or when the process does not start. Before this phase every such failure returned false with no message. | Observed for the first two (the first through `tsf build --check`, which then writes nothing); Read for the third, which no test drives |
| `engines.node` | `>=22.12.0` | Observed (`tests/gh-action.test.ts` reads it) |
| `tsf gh-action` | The matrix line is `node-version: [22, 24, 26]`, from the exported `NODE_VERSION_MATRIX`. The new case also asserts that no entry is below the major of the engines floor. | Observed |
| Version | 2.0.0. `node dist/cli/index.js --version` prints it. | Observed: `tests/cli-version.test.ts` |

### Found while doing it

- **The type check is not on by default.** The plan's fact says `build()` calls the pre-step "when the check is on (the default)". It is not the default: `build()` runs it only when `options.check` is set, and the CLI sets that only for `--check`. The config's `typeCheck` setting (default `true` in `src/config/defaults.ts`) is read nowhere. So `tsf build` without `--check` never runs the pre-step, and a type error is caught by the compile step instead. Observed: "does not run the check without --check". Not changed here. Phases 3 and 4 must pass `--check` wherever they say "with the type check on". Sharpee's `publish:beta` script runs `tsf build --npm` without it, and its `typecheck` script goes through turbo, not TSF. Read from Sharpee's `package.json`, not run.
- **A root tsconfig with comments cannot be type-checked.** Build-mode detection reads the root tsconfig with `JSON.parse`, which rejects comments and trailing commas, both of which tsc accepts. Before this phase the check then failed with no output at all; it now says the file is not plain JSON. Detection itself is unchanged, as the plan directs. Sharpee's root tsconfig is plain JSON (Read). The fix belongs with issue 14, which already has to rewrite this detection.

### Counts

| | Before Phase 2 | After | How known |
|---|---|---|---|
| Test files | 15 | 16 | Observed (`pnpm exec vitest run`) |
| Tests | 206 passed | 217 passed | Observed |
| `tests/type-check.test.ts` | none | 9 | Observed |
| `tests/gh-action.test.ts` | 5 | 7 | Observed |

### What the mutation check found

The mutation-verification agent reported four gaps. Three are closed and one is left open on purpose.

- **No test reached the "TypeScript cannot be located" path.** Closed: a case builds a damaged install in the OS temp directory (the built TSF beside a copy of its real TypeScript whose manifest has lost `bin`), runs `build --check` through it, and asserts exit 1, the reason with the manifest's path, no "Compiling" line and no `dist`. A missing `typescript` package cannot reach this path at all: TSF's modules import it when they load, so the CLI fails before any check starts.
- **"Could not start" was tested only through `tsf check`, and only by its prefix.** Closed by the case above, which goes through `tsf build --check`; both cases now assert the reason as well as the prefix.
- **One matrix assertion could not fail**, because the same case pinned both the matrix and the floor. Closed: one case pins the matrix line; another reads the floor from `package.json` and fails if any generated entry is below its major.
- **The "process cannot start" path has no test.** Left open: it needs the running Node's own executable to fail to start, and nothing short of replacing `spawnSync` makes that happen. The branch is three lines that log the error and return false. Read, not driven.

### Containers

Run on 2026-12-21 with the owner's permission, through `bash tests/platform/check-in-container.sh <image>`, each as linux/amd64 under emulation on this arm64 machine. The native compiler ran under emulation, so no arm64 rerun was needed. Every row is Observed.

| Image | Node | Install (pnpm 10, frozen) | Native compiler installed | Build | CLI `--version` | `vitest run` | Result line |
|---|---|---|---|---|---|---|---|
| `node:22.12.0` | v22.12.0 | exit 0 | `@typescript/typescript-linux-x64` 7.1.2 | exit 0 | 2.0.0 | 16 files, 217 tests passed | `RESULT node:22.12.0 linux/amd64: PASS` |
| `node:24` | v24.24.0 | exit 0 | `@typescript/typescript-linux-x64` 7.1.2 | exit 0 | 2.0.0 | 16 files, 217 tests passed | `RESULT node:24 linux/amd64: PASS` |
| `node:22.11.0` | v22.11.0 | exit 0, with a warning | `@typescript/typescript-linux-x64` 7.1.2 | exit 0, with the same warning | exit 1, `ERR_REQUIRE_ESM` | not reached | `RESULT node:22.11.0 linux/amd64: FAIL at cli-version` |

What the run below the floor showed:

- **The install does not refuse.** pnpm 10 prints `WARN Unsupported engine: wanted: {"node":">=22.12.0"} (current: {"node":"v22.11.0","pnpm":"10.34.10"})` and installs anyway. This is TSF as the root project; what a consumer's install does with TSF as a dependency is Phase 3's to see.
- **The build passes.** `pnpm build` runs the native tsc, which needs no `require()` of an ES module.
- **The CLI fails when it loads**, before it reads its arguments, so even `--version` fails: `Error [ERR_REQUIRE_ESM]: require() of ES Module /work/node_modules/.pnpm/typescript@7.1.2/node_modules/typescript/dist/api/sync/api.js from /work/dist/utils/tsconfig.js not supported. Instead change the require of api.js in /work/dist/utils/tsconfig.js to a dynamic import() which is available in all CommonJS modules.`
- **Node's error does not say what to do.** It names a file inside TSF and suggests a code change; it never mentions the Node version. This is the condition the plan's follow-up names: a startup check that states the Node floor is warranted. Not built here.
- **The script's step order changed because of this run.** Its first form ran the tests before the CLI, and on 22.11.0 the test runner failed first for its own reason (vitest's `require()` of vite, also `ERR_REQUIRE_ESM`), which hid what TSF does. The CLI step now runs between the build and the tests. All three rows above are from the final order.

The floor is therefore run, not only read: 22.12.0 passes everything and 22.11.0 cannot load the CLI. Not checked: Node 26, Windows, and macOS on any Node but v25.8.1.

## 3. Phase 3: a packed TSF 2.0.0 installed in scratch workspaces

Run on 2026-12-21 with `node tests/packaged-install/check-packaged-install.cjs`: Node v25.8.1, pnpm 10.28.2, npm 11.11.0, macOS arm64. The tarball was `davidcornelson-tsf-2.0.0.tgz` from `pnpm pack`. Each workspace has `@pi/core` and `@pi/app` (which imports core), a root tsconfig that includes both packages' sources and maps core to its source through an absolute `paths` entry, and Sharpee's three target shapes. Each build ran through the installed bin with `--check --clean --verbose`: `--target local`, `--target esm`, and `--npm` with `TSF_PUBLISH_DIR` inside the cell. All three cells were kept; the npm cell cost only the manifest difference. Every row is Observed.

| Row | Install | TypeScript inside TSF | Workspace's own tsc | Pre-step | Compile | Build exit (local, esm, npm) | local | esm | npm | Note |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pnpm, no TypeScript | ok, 1 warning line | 7.1.2 | none | 7.1.2 passed | 7.1.2 | 0, 0, 0 | built | built | built |  |
| pnpm, no TypeScript: type error in app |  |  |  | 7.1.2 failed, TS2322 | not reached | 1 | nothing emitted |  |  |  |
| pnpm, TypeScript 5.9.3 | ok, 1 warning line | 7.1.2 | 5.9.3 | 7.1.2 passed | 7.1.2 | 0, 0, 0 | built | built | built |  |
| pnpm, TypeScript 5.9.3: root baseUrl |  |  |  | 7.1.2 failed, TS5102 | not reached | 1 | nothing emitted |  |  | the workspace's own tsc 5.9.3 `--noEmit` on the same tsconfig: exit 0 |
| npm, no TypeScript | ok, 1 warning line | 7.1.2 | 7.1.2 | 7.1.2 passed | 7.1.2 | 0, 0, 0 | built | built | built |  |

"Built" means that, for both packages, the entry `index.js` and `index.d.ts` exist where the target puts them (`dist`, `dist-esm`, or the staging directory, which also holds a `package.json`); that core's relative import reads `./format.js` in `esm` and is a `require` in the two CommonJS targets; and that app's `@pi/core` import is preserved.

### Reading the rows

- **No install printed a peer warning.** The one warning line in every cell is about glob (below).
- **The bare `typescript` specifier inside the installed TSF resolves to 7.1.2 in every cell**, including the one whose workspace has 5.9.3.
- **The workspace's TypeScript plays no part.** In the 5.9.3 cell the pre-step and the compile both name 7.1.2. With a root `baseUrl`, TSF's check fails with `tsconfig.json(14,5): error TS5102: Option 'baseUrl' has been removed. Please remove it from your configuration.`, while the workspace's own tsc 5.9.3 accepts the same tsconfig (exit 0).
- **A type error stops the build at the check.** `packages/app/src/index.ts(7,14): error TS2322: Type 'string' is not assignable to type 'number'.`, exit 1, no "Compiling" line, and no output directory.
- **In the npm cell the workspace does have a tsc, and it is TSF's.** npm hoists TSF's `typescript` dependency to the workspace root, so `node_modules/.bin/tsc` exists there and reports 7.1.2. pnpm does not hoist it, so the pnpm cell with no TypeScript has none.

### Found while doing it

- **Every install warns that glob 13 is deprecated.** TSF depends on `glob ^13.0.0`, which a fresh install resolves to 13.0.7. pnpm prints `WARN 1 deprecated subdependencies found: glob@13.0.7`; npm prints `npm warn deprecated glob@13.0.7: Old versions of glob are not supported, and contain widely publicized security vulnerabilities, which have been fixed in the current version. Please update.` The registry's `latest` is 15.0.9, with 13.0.7 tagged `v13-legacy` (Read, `npm view glob`). Sharpee will see this warning on installing 2.0.0. Not changed here: moving two majors of glob is its own change.
- **`tsf build --npm --clean` deletes each package's local `dist`.** The clean step removes every selected target's `outDir` under each package, and Sharpee's `npm` target shares `outDir: dist` with `local`, although an `--npm` build writes to the staging directory. The driver therefore checks each target's files straight after that target's build. This is how 1.1.0 behaves too (Read from `build()`); not changed here.
- **The driver can fail.** Run once with the `esm` target's `esmExtensions` turned off, it exited 1 and listed `esm: core/index.js: relative import lacks .js` for all three cells. That run is not committed as a fixture.

### Not checked in Phase 3

- Windows: the driver runs the installed bin shim directly, which is POSIX only.
- Linux and any Node but v25.8.1 for the packed install (Phase 2's containers ran the working tree, not the tarball).
- A consumer install on a Node below the floor, with TSF as a dependency.
- yarn.

### Not checked in Phase 1

- Any platform other than macOS arm64, and any Node other than v25.8.1 (Phase 2).
- TSF installed from a packed tarball (Phase 3).
- A real workspace (Phase 4).
- A bundle written through the rollup fallback: it runs only when esbuild cannot be loaded, and esbuild is installed here.
- How much the memo and the shared API instance save on a real build. The spike's 13.8 s Sharpee figure predates this port.

## 4. Phase 4: Sharpee on the packed TSF 2.0.0

Run on 2026-12-21 in a fresh shallow clone of https://github.com/ChicagoDave/sharpee at its main tip, commit 521a6d4, in the session scratchpad: macOS arm64, Node v25.8.1, pnpm 10.13.1 (the clone's `packageManager`). The owner's working copy was not written: `git -C /Users/david/repos/sharpee status --short` printed nothing before the phase and nothing after it. Every build set `TSF_PUBLISH_DIR` to a scratchpad directory, and `~/.tsf-publish` still shows 2 July as its last change. Every row is Observed unless it says otherwise. Each build ran once.

### The two runs

Both runs used the same clone, so TSF and TypeScript are the only differences. The three tsconfig edits of the next subsection were applied before the baseline.

- **Baseline**: the clone's own install from its lockfile, TSF 1.1.0 and TypeScript 5.9.3, `tsf build ... --clean --verbose --no-check`.
- **Candidate**: the root `typescript` moved to `~7.1.2` and `@davidcornelson/tsf` to the tarball from `pnpm pack` (`davidcornelson-tsf-2.0.0.tgz`), installed with `pnpm install --no-frozen-lockfile`, then `tsf build ... --clean --verbose --check`. The install printed no warning that names TSF or TypeScript. Sharpee's lockfile holds glob 13.0.6, so the glob 13.0.7 warning of section 3 did not appear here.

| Target | Packages built | Files written | TSF 1.1.0, TypeScript 5.9.3 | TSF 2.0.0, TypeScript 7.1.2, check on | Ratio |
| --- | --- | --- | --- | --- | --- |
| `local` (`--target local`) | 35 | 6487 | 43.1 s | 13.0 s | 3.3 |
| `esm` (`--target esm`) | 28 | 5188 | 37.1 s | 11.3 s | 3.3 |
| `npm` (`--npm`) | 34 | 5361 | 43.1 s | 13.2 s | 3.3 |

All six builds exited 0. Seven packages skip the `esm` target through their own override, in both runs. A second candidate `local` build took 13.2 s.

### Output compared with the baseline

Compared per target with `node tests/packaged-install/compare-output-trees.cjs <baseline> <candidate>`. All three runs exited 0: both trees hold the same files and every JavaScript file is byte-identical.

| Target | JavaScript | Declarations | JavaScript maps | Declaration maps | Other files |
| --- | --- | --- | --- | --- | --- |
| `local` | 1723, all identical | 1723: 1516 identical, 202 quote style only, 5 differ otherwise | 1723: 854 empty `sourceRoot` dropped only, 869 mappings differ | 1318: 940 empty `sourceRoot` dropped only, 378 mappings differ | none |
| `esm` | 1297, all identical | 1297: 1209 identical, 84 quote style only, 4 differ otherwise | 1297: 1063 and 234 | 1297: 927 and 370 | none |
| `npm` | 1318, all identical | 1318: 1229 identical, 85 quote style only, 4 differ otherwise | 1318: 631 and 687 | 1318: 940 and 378 | 89, all identical (34 staged `package.json` files, 30 `README.md` files, and templates, style sheets and fonts) |

The files that differ otherwise are the same five the spike found, each read by hand. None is a new kind.

- `packages/lang-en-us/sound-messages.d.ts`: quote style again. Twelve string literal types keep the source's single quotes, and two of them contain a double quote that 5.9.3 wrote escaped, so reading `'` as `"` does not make the two files equal.
- `packages/stdlib/death/deadly-room-transformer.d.ts` and `packages/stdlib/death/probabilistic-death.d.ts`: one union each, `"yes" | "no"` written as `"no" | "yes"`.
- `packages/world-index/story.d.ts`: `unknown | undefined` written as `unknown`, twice.
- `stories/dungeo/combat/melee-points.d.ts` (`local` only, since dungeo is not in the other two targets): two tuples in single quotes and two unions in another member order.

Beside the spike (Sharpee 44b943d, `local` only, the spike's adapter): 6483 files then and 6487 now; 1722 JavaScript files identical then and 1723 now; 202 declarations differing in quote style and 5 otherwise, both times; 13.8 s against 45.8 s then, 13.0 s against 43.1 s now. The spike recorded no `esm` or `npm` baseline.

### What the type-check pre-step did

Each candidate build logged `Running type check (TypeScript 7.1.2)...` and `✓ Type check passed`. Sharpee's root tsconfig is solution-style (`files: []`, three references, no `composite`), so the pre-step ran plain `tsc --noEmit` there and checked nothing (issue 14). With `export const tsfDeliberateTypeError: number = 'not a number';` added to `packages/core/src/index.ts`, a `local` build with `--check` still logged `✓ Type check passed`. The compile step then reported `packages/core/src/index.ts(159,14): error TS2322: Type 'string' is not assignable to type 'number'.` 32 times, ended with `✗ Build completed with errors` and exited 1. Output files were still written for every package. The line was removed afterwards. Not checked: what TSF 1.1.0 does with the same error.

Sharpee's `ts-forge.config.json` sets `defaults.typeCheck: true`, which TSF does not read (issue 16), so the pre-step runs there only with `--check`.

### Sharpee's adoption list

For the owner to apply in Sharpee after 2.0.0 is published. Items 1 to 3 are what TSF's own builds need and are what the candidate run above used. Items 4 and 5 are what Sharpee's own tsc scripts need.

1. **Root `package.json`**: `@davidcornelson/tsf` from `^1.1.0` to `^2.0.0`, and `typescript` from `^5.2.2` to `~7.1.2`.
2. **Node 22.12 or later.** Both workflows that set a Node version use `'22'`, which resolves to a later 22.x. Nothing to change.
3. **Three tsconfig edits** (the spike's, still needed at 521a6d4):
   - `tsconfig.base.json`: `moduleResolution` from `node` to `bundler`; add `"types": ["node"]`.
   - `stories/dungeo/tsconfig.json`: `moduleResolution` from `node` to `bundler`; remove `baseUrl` (its `paths` entries already start with `./`).
   - `packages/platform-browser/tsconfig.json`: add `"types": ["node"]`.
4. **Every workspace package that declares its own `typescript`** (nearly all do, at `^5.x`; `git grep -n '"typescript":' -- '*package.json'` lists them): move it to `~7.1.2` in the same change as item 3. The packages' own scripts (`build`, `typecheck`, `typecheck:tests`, `build:npm`, `dev`) run the package's tsc, and after the `tsconfig.base.json` edit TypeScript 5.9.3 rejects every tsconfig that extends it: `error TS5095: Option 'bundler' can only be used when 'module' is set to 'preserve' or to 'es2015' or later.` (run in `packages/core`). TypeScript 7 accepts it. With `packages/core` moved to `~7.1.2`, its `typecheck` and `build` scripts passed through pnpm.
5. **Five more tsconfig edits**, for packages that TSF does not build but whose own tsc scripts fail on TypeScript 7 without them:
   - `stories/channel-service-test/tsconfig.json`: `moduleResolution` from `node` to `bundler` (its `tsconfig.test.json` extends it).
   - `stories/concealment-test/tsconfig.json`: `moduleResolution` from `node` to `bundler`; remove `baseUrl`.
   - `stories/dungeo/tsconfig.esm.json`: remove `baseUrl`.
   - `stories/family-zoo-tutorial/tsconfig.json`: `moduleResolution` from `node` to `bundler`.
   - `tools/vscode-ext/tsconfig.json`: add `"types": ["node"]`.
6. **Build once with `--clean`** after the upgrade, since the build cache does not know the compiler changed.

How items 4 and 5 are known: TypeScript 7.1.2 was run with `--noEmit` on every `tsconfig.json`, `tsconfig.esm.json` and `tsconfig.test.json` of every package that has a script running tsc (107 tsconfigs), and TypeScript 5.9.3 on the same files with the tsconfigs as committed. On 5.9.3, 17 fail (16 `tsconfig.test.json` files with type errors in tests, and `packages/map-editor`, which is outside the workspace). On 7.1.2 with items 3 and 5 applied, the same 17 fail with the same number of errors each, a few under another error code, and nothing else fails. Those 17 are Sharpee's own and no part of this upgrade. `stories/dungeo/tsconfig.dev.json`, `stories/dungeo/tsconfig.browser-check.json` and `stories/family-zoo-tutorial/tsconfig.dev.json`, which package scripts also name, pass on 7.1.2. The `tsc --noEmit` step in `.github/workflows/build-platforms.yml` and `packages/if-domain/build.sh` use tsconfigs that pass.

Three tsconfigs that no script or other tsconfig names still carry options TypeScript 7 removed: the root `tsconfig.dev.json` (`baseUrl`), the root `tsconfig.package.json` and `packages/core/tsconfig.standalone.json` (`moduleResolution: node`). `packages/map-editor`, outside the workspace, carries both.

### Not checked in Phase 4

- Sharpee's own tests on the 7.1.2 output (a Follow-up in the plan).
- Every package's scripts run through pnpm with its `typescript` moved to `~7.1.2`. Only `packages/core` was run that way; the others were checked by running the root's TypeScript 7.1.2 on their tsconfigs.
- Sharpee's `lint` scripts on TypeScript 7. `packages/core`'s already fails on 5.9.3 as committed (`ESLint couldn't determine the plugin "@typescript-eslint" uniquely`), and eight packages use `@typescript-eslint`, which loads TypeScript as a library.
- A second run of each timing, and any platform but macOS arm64.
- The clone's baseline and candidate trees are in the scratchpad and are not kept in the repository.
