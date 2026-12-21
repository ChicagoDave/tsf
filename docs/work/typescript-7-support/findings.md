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

### Not checked in Phase 1

- Any platform other than macOS arm64, and any Node other than v25.8.1 (Phase 2).
- TSF installed from a packed tarball (Phase 3).
- A real workspace (Phase 4).
- A bundle written through the rollup fallback: it runs only when esbuild cannot be loaded, and esbuild is installed here.
- How much the memo and the shared API instance save on a real build. The spike's 13.8 s Sharpee figure predates this port.
