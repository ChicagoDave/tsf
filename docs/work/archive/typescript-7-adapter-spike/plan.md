# Session Plan: TypeScript 7.1 compiler adapter spike

**Created**: 2026-12-18
**Plan Status**: DONE
**Overall scope**: A bounded spike on branch `typescript-7-adapter-spike`. It adds a TypeScript 7.1 compile adapter that implements TSF's existing `CompileFn` signature, and proves it against the real-path suite in `tests/ts6-compat.test.ts`. TypeScript 6.0 stays the default compiler path. The published `dependencies`, `peerDependencies` (`>=5.7 <7`) and version stay unchanged. The spike ends in a go/no-go finding and a DRAFT ADR that poses the adoption question. It does not end in a release.
**Bounded contexts touched**: N/A — infrastructure/tooling (compiler adapters in `src/compilers/`, the TypeScript compat suite, dev-only package installation).
**Key domain language**: N/A — plain technical framing (compile adapter, `CompileFn`, sync API instance, per-kind diagnostics, workspace `paths` injection, pinned `rootDir`).
**Language phase**: None (ADR-0065). No phase writes user-facing material. The 7.1 adapter is not registered in `getCompiler` or in the config schema, so no TSF user can reach any message it emits. README and CLI text do not change. `findings.md` and the DRAFT ADR are records of the work. If a later plan makes the adapter selectable, that plan gets the language phase.

## References consulted
- `docs/adrs/INDEX.md` — the ADR index, rebuilt for this plan: 3 records, all 3 opened (all unclassified: no Planning or Summary lines yet); there are no ABANDONED or IGNORE records.
- `docs/adrs/0001-vscode-extension.md` — BUILD/EDITOR split. The user's tsconfig on disk is never modified, and options are injected only into the in-memory compile. The 7.1 adapter must hold the same line.
- `docs/adrs/0002-tsc-adapter-path-resolution-without-baseurl.md` — Injected `paths` entries are absolute, with no `baseUrl`, no `ignoreDeprecations` and no injected `node10`. A user's own deprecations are surfaced, never suppressed. Its Consequences name TypeScript 7 support "behind the compiler-adapter interface" as the later plan this is, and say "nothing else in TSF should branch on the TypeScript version". `tests/ts6-compat.test.ts` is its acceptance gate.
- `docs/adrs/0003-pin-rootdir-to-common-source-directory.md` — Any new code that emits through a TypeScript API must take `rootDir` from `resolveRootDir()` when the user omits it, and a declared `rootDir` is always honored. Emit layout must not depend on the compiler's default. Issue 3's flatten defect (findings B8) stays out of scope.
- `docs/context/project-profile.md` (generated 2026-12-18) — TypeScript `~6.0.3` is a runtime dependency with the peer range `>=5.7 <7`. Node `>=18` (`engines`). Output is CommonJS (`module: nodenext`, no `"type": "module"`). Tests live in `tests/` and run with `pnpm exec vitest run`. Compiler tests must assert on emitted files. JSDoc headers are required. `documentationStandard` is `always` in `.devarch/descriptor.json`.
- `docs/context/session-20261104-1806-main.md` (newest session; open items) — No active plan. Next work outside a plan: I-7, then I-3. I-2, I-4 and I-10 stay open. None of them is folded in here (see Phase 2 for why I-3 is touched only by reuse, never by consolidation).
- `docs/work/archive/typescript-6-compat/plan.md` — Prior decision record. It ruled 7.x out of scope and named "a 7.1 spike behind the compiler-adapter interface" as a separate, later plan. Its Phase 2 and Phase 3 demonstrations established the compat suite as the two-version gate: 19 cases, 2 of them `it.fails` on the nested-rootDir flatten defect.
- Open issues read through `issues.sh list-open` (not files): I-3 (Recurrence: Build / Toolchain, three `getOutputEntryPoint()` copies) and I-7 (`compileWithEsbuild` passes `external` without `bundle`).
- Product ADRs not consulted (no Scope intersection): none

## Verified facts vs reported
- [verified, read by the planner 2026-12-18] **The compiler-adapter interface** is `CompileFn` in `src/compilers/index.ts`. It is synchronous and returns `CompileResult`, not a Promise. `BundleFn` may return a Promise, and only bundles are awaited (`src/orchestrator/index.ts`, `buildPackageTarget`). `getCompiler(transpiler)` selects by the target's `transpiler` field: `'tsc' | 'esbuild' | 'swc'` in `src/types.ts`, enforced by `VALID_TRANSPILERS` in `src/config/validator.ts`. There is no abstraction over the TypeScript API itself, so a 7.1 adapter is a new `CompileFn` beside `compile` in `src/compilers/tsc.ts`.
- [verified] **Corrections to the goal's call-site list.** `transpileModule` is in `src/compilers/rollup-bundler.ts:121`, as an esbuild-failure fallback, and not in `esbuild.ts`. `createProgram` and `getPreEmitDiagnostics` are in `src/compilers/tsc.ts` (lines 216 and 239) and in `src/compilers/esbuild.ts#emitDeclarationsOnly` (lines 186 and 192), and not in `rollup-bundler.ts`. `readConfigFile` and `parseJsonConfigFileContent` with `ts.sys` appear in `src/utils/tsconfig.ts`, `src/compilers/tsc.ts` and `src/compilers/esbuild.ts`. The grep also missed these 6.0 API uses in `tsc.ts`: `flattenDiagnosticMessageText`, `getLineAndCharacterOfPosition`, the `ModuleKind` and `ModuleResolutionKind` enums, `version` and `versionMajorMinor`, and `ts.sys.directoryExists` and `ts.sys.readDirectory` (in `collectOutputFiles`).
- [verified] **Transforms use no TypeScript API.** `src/transform/imports.ts` and `src/transform/declarations.ts` both `import * as ts from 'typescript'` and never reference it; their rewriting is regex and text work. They still depend on TypeScript 6.0 indirectly, through `resolveRootDir` in `src/utils/tsconfig.ts`, which parses the tsconfig with the 6.0 API.
- [read from `package.json` and `dist/api/sync/api.d.ts` of the scratch typescript@7.1.2 install; nothing executed] The package is `"type": "module"`. The root export is `./lib/version.cjs`, and the sync entry (`./sync`) is ESM. Its `api.js` contains no `await` token, so `require()` of it from CommonJS is plausible only where Node supports require of ESM, which is not the case on Node 18. The installed Node is v25.8.1. The sync API is an `API` class instance, not free functions. Its constructor takes spawn or socket options, and it has `close()` and `Symbol.dispose`, which implies a spawned native compiler process from a platform `optionalDependencies` package. Its methods include `readConfigFile(file)`, `parseConfigFile(file)`, `parseJsonConfigFileContent(json, { configDirectory })`, `transpileModule`, and `createProgram(rootFiles, RawCompilerOptions)`. `flattenDiagnosticMessage` and `formatDiagnostics` are free exports. A grep of the declarations and README for unstable, experimental, alpha and beta found nothing, so stability is still undetermined. The scratch install may be gone; no phase depends on it.

## Phases

### Phase 1: Install 7.1 beside 6.0 and probe the 7.1 API at runtime
- **Tier**: Medium
- **Budget**: 250
- **Domain focus**: Coexistence of two TypeScript packages, and the runtime behavior of the 7.1 sync API (discovery before the adapter)
- **Entry state**: On branch `typescript-7-adapter-spike`, at main 7432be1. TypeScript 6.0.3 is the runtime dependency. `pnpm exec vitest run` is green (14 files, 172 tests). No 7.1 package is in the repo; the scratch install is not relied on.
- **Deliverable**:
  1. **Coexistence.** Settle how typescript 7.1.2 installs beside 6.0.3 by installing it and checking, not by assumption. The candidates include an npm-alias devDependency (for example a package named typescript-7 pointing at typescript 7.1.2) and a separately installed package directory under `tests/`. Choose the mechanism that meets all of these:
     - the bare typescript specifier still resolves to 6.0.3 for `src/`, `tests/` and the build;
     - the tsc bin used by `pnpm build` is still 6.0.3 (both packages ship a tsc bin, so an alias can shadow the build compiler);
     - this platform's 7.1 native binary installs through its optional dependency;
     - `pnpm install --frozen-lockfile` passes;
     - `dependencies`, `peerDependencies` and `version` in `package.json` stay as they are on main.

     Record the choice and the rejected alternatives.
  2. **Probe test.** Write `tests/ts7-api-probe.test.ts` (new), a real-path test against the installed 7.1.2 with no stubs. It constructs the sync API, reads and parses a temp tsconfig, creates a program, collects the per-kind diagnostics, emits, asserts the emitted `.js` and `.d.ts` on disk, and closes the API. The findings must answer these questions:
     - (a) Does the API find the tsconfig itself, or must root files come from the parsed config?
     - (b) What shape are the parsed options (raw strings or enum numbers) and a Diagnostic (file, position, code, message)? Which calls replace getPreEmitDiagnostics and flattenDiagnosticMessageText?
     - (c) Does a program's emit write files, or return them for TSF to write?
     - (d) What does constructing and closing one API instance cost in wall-clock time?
     - (e) What does 7.1 do with a user's baseUrl, with moduleResolution node10, and with bundler resolution plus commonjs?
  3. **CommonJS loading.** Write `tests/ts7-probe/load-sync-api.cjs` (new), run by the probe in a child node process. It requires the 7.1 sync entry from a CommonJS file. This shows whether TSF's CommonJS output can load the ESM-only package synchronously. Record the Node floor that this implies against `engines` `>=18`.
  4. **Stability status.** Settle whether the 7.1 API is marked unstable or experimental, from the package README, the release notes or the declaration comments, and cite the source.
  5. **Findings file.** Write `docs/work/typescript-7-adapter-spike/findings.md` (new). It holds the coexistence decision, the probe answers (a)–(e), the loading and stability results, and the corrected call-site inventory from Verified facts above.
- **Files**: `package.json`, `pnpm-lock.yaml`, `tests/ts7-api-probe.test.ts` (new), `tests/ts7-probe/load-sync-api.cjs` (new), `docs/work/typescript-7-adapter-spike/findings.md` (new)
- **Exit state**: typescript 7.1.2 is installed beside 6.0.3 by the settled mechanism. The probe test is green against the real 7.1 package. The findings answer (a)–(e), the CommonJS loading question and the stability question. No file under `src/` has changed. `package.json` differs from main only in devDependencies.
- **Demonstration**:
  - Run `npx tsc --version` and see Version 6.0.3.
  - Run `pnpm exec vitest run` and see every file green, including the probe test.
  - Run `git diff main -- package.json` and see a devDependencies change and nothing else.
- **Demonstrated**: 2026-12-18. `npx tsc --version` printed Version 6.0.3. `pnpm exec vitest run` reported 15 files and 194 tests passed, 22 of them in `tests/ts7-api-probe.test.ts`. `git diff main -- package.json` printed nothing: the settled mechanism is a separate workspace member (`tests/ts7-probe`), so the root manifest did not change at all, and the change is in `pnpm-workspace.yaml`, `pnpm-lock.yaml` and `tests/ts7-probe/package.json` instead of the devDependencies change this line expected. The root npm alias was tried first and rejected because it put the 7.1.2 `tsc` in the root bin. Not demonstrated: the loader under Node 18, 20, 22 or 24 (fetching those Node builds was not permitted), so the Node floor in the findings is read from Node's release notes. [verified: test event "Tests passed — 15 passed 194 passed" 2026-12-18T08:11:19Z, after the last probe-test edit at 08:09:32Z; build event "npx tsc --version && npx tsc --noEmit && … git diff main" passed 2026-12-18T08:11:27Z]
- **Status**: DONE

### Phase 2: Build the TypeScript 7.1 compile adapter and run the compat suite through it
- **Tier**: Large
- **Budget**: 400
- **Domain focus**: Compiler adapters: a CompileFn backed by 7.1, beside the 6.0 tsc adapter
- **Entry state**: Phase 1 is DONE, and its findings settle coexistence, CommonJS loading, and the option, diagnostic and emit shapes. If Phase 1 found that the 7.1 sync API cannot be loaded synchronously from CommonJS, this phase does not make CompileFn async. That would change the interface, and changing the interface is the ADR's question to answer. Instead the phase stops, the user is asked to mark it ABANDONED with that reason, and Phase 3 reports no-go on that ground.
- **Deliverable**:
  1. **The adapter.** Write `src/compilers/tsc7.ts` (new), exporting compileWithTs7. It matches `src/compilers/index.ts#CompileFn`, which stays unchanged. It compiles one package with 7.1 the way `src/compilers/tsc.ts#compile` does with 6.0:
     - it reads and parses the user tsconfig through the 7.1 API and never writes it (ADR-0001);
     - it resolves `typescript/sync` from a directory it is given, not by a bare specifier, because 7.1 is not installed at the repository root (findings section 1); the tests give it `tests/ts7-probe`;
     - it overrides outDir, module (as a `ModuleKind` enum number: Phase 1 found that tsconfig-style strings make the native compiler panic), declaration, declarationMap and sourceMap per target;
     - it pins rootDir from `src/utils/tsconfig.ts#resolveRootDir` when the user omits it, and honors a declared one (ADR-0003);
     - it injects absolute paths entries for local and npm-staging builds, and never baseUrl, node10 or ignoreDeprecations (ADR-0002 Decisions 1–2);
     - it widens rootDir and flattens output exactly as tsc.ts does;
     - it collects syntactic, semantic, options, global, config-parse and (when declarations are on) declaration diagnostics as the getPreEmitDiagnostics replacement, formatted in tsc.ts's file(line,col): error TSnnnn: message shape;
     - it warns when module is unset, as tsc.ts does;
     - it collects output files with fs, not the 6.0 sys host;
     - it opens one API instance per call and closes it in a finally block.

     The file gets a header comment, and each public function a method header (documentationStandard always).
  2. **Shared helpers.** In `src/compilers/tsc.ts`, export the helpers the new adapter reuses, without changing them: `src/compilers/tsc.ts#getOutputEntryPoint`, `src/compilers/tsc.ts#getTransitiveDeps` and `src/compilers/tsc.ts#flattenWidenedOutput`. `src/compilers/tsc.ts#fixBrokenRelativeImports` is already exported. Each gets a method header. This means no fourth copy of those three helpers. It does not remove all duplication: the rootDir-widening decision (the needsWiderRoot loop inside compile()) is not one of them, so tsc7.ts carries a second copy of that check, which is the site issue 3 names. Phase 3 records it, and a later I-3 consolidation must update tsc7.ts too. The three existing copies are not consolidated, so I-3 is not folded in. I-7 is not touched: the compat suite's esbuild case keeps its single-package map.
  3. **No selection path.** The adapter is not registered in `src/compilers/index.ts#getCompiler`. It is not added to the transpiler union in `src/types.ts` or to `src/config/validator.ts`. No TSF config can select it during the spike, and the default stays tsc on 6.0.
  4. **Two-leg suite.** In `tests/ts6-compat.test.ts`, run the 15 adapter-driven cases once per adapter, 6.0 compile and 7.1 compileWithTs7, with describe.each. Each leg takes its version gate from the compiler it runs. The esbuild declaration case and the three resolveRootDir cases run once, as they do today. On the 7.1 leg, a case whose 6.0 expectation does not hold gets one of three treatments:
     - fixed in the adapter;
     - given a 7.x expectation, with a findings row saying why 7.x legitimately differs (for example, a user's baseUrl). A 7.x expectation for a user's own deprecated option still asserts that the build fails with a diagnostic naming that option (for baseUrl, a diagnostic naming baseUrl), because ADR-0002 Decision 2 requires the user's error to be surfaced, never suppressed;
     - marked it.fails, with a findings row naming the defect.

     The two nested-rootDir it.fails cases (issue 3's flatten defect) are expected to stay it.fails on both legs.
  5. **Built-adapter driver.** Write `tests/ts7-probe/run-built-adapter.cjs` (new). It requires the compiled adapter from the build output in CommonJS and compiles a temp two-package workspace with it. This shows the production module format loading 7.1, not only Vitest's loader.
  6. **Statements.** Produce a Behavior Statement for compileWithTs7 before writing tests (rule 12). Produce an Integration Reality Statement (rule 13a):
     - OWNED is the typescript 7.1.2 package and the native compiler process its API spawns;
     - REAL-PATH TEST is the 7.1 leg of the compat suite plus the built-adapter driver;
     - nothing stubs the 7.1 package.
  7. **Findings.** Update `docs/work/typescript-7-adapter-spike/findings.md` with per-case results for both legs, the wall-clock time of each leg, and every behavior difference between them.
- **Files**: `src/compilers/tsc7.ts` (new), `src/compilers/tsc.ts`, `tests/ts6-compat.test.ts`, `tests/ts7-probe/run-built-adapter.cjs` (new), `docs/work/typescript-7-adapter-spike/findings.md`
- **Exit state**:
  - The 6.0 leg runs all 19 cases exactly as on main: 17 pass and the 2 nested-rootDir cases are it.fails.
  - On the 7.1 leg, each of the 15 adapter cases either passes, or carries a 7.x expectation or an it.fails with its findings row.
  - `pnpm build` is clean on 6.0.3.
  - The default transpiler is still tsc on 6.0.
  - `package.json` is still identical to main (Phase 1 installed 7.1 in the `tests/ts7-probe` workspace member, not in the root manifest).
- **Demonstration**:
  - Run `pnpm exec vitest run tests/ts6-compat.test.ts` and see both legs reported with those counts.
  - Run `pnpm build`, then `node tests/ts7-probe/run-built-adapter.cjs`, and see it list the index.js and index.d.ts that the 7.1 compile emitted.
  - Run `pnpm exec vitest run` and see every file green.
- **Demonstrated**: 2026-12-18. `pnpm exec vitest run tests/ts6-compat.test.ts` reported 45 tests passed: the tsc adapter under TypeScript 6.0.3 with 15 cases, the TypeScript 7 adapter under 7.1.2 with the same 15, the 4 cases that run once, and 11 cases for the 7.1 adapter's own contract. On each leg 13 cases pass and the 2 nested-rootDir cases are `it.fails`; run unmarked once, both legs failed them on the same assertion with the same layout. With the 4 run-once cases the 6.0 leg is 19 cases, 17 passing and 2 `it.fails`, as on main. One 7.1 case carries a 7.x expectation (a user's baseUrl: the build fails with one diagnostic naming baseUrl as removed); none needed an adapter fix or a 7.1-specific `it.fails`. `pnpm build` was clean on 6.0.3, and `node tests/ts7-probe/run-built-adapter.cjs` then reported ok with `index.js` and `index.d.ts` emitted for both packages by TypeScript 7.1.2. `pnpm exec vitest run` reported 15 files and 220 tests passed. `git diff main -- package.json` printed nothing, and `getCompiler`, the transpiler type and the validator are unchanged. Beyond the plan: 11 contract cases were added to `tests/ts6-compat.test.ts`, 4 of them after the mutation check found the relative-import repair and declaration maps untested. Not demonstrated: any platform other than macOS arm64, any Node other than v25.8.1, and TypeScript 5.9.3 on the restructured suite. [verified: test event "Tests passed — 1 passed 45 passed" 2026-12-18T08:23:21Z, after the last edit to tests/ts6-compat.test.ts at 08:23:18Z; build event "pnpm build … && node tests/ts7-probe/run-built-adapter.cjs" passed 2026-12-18T08:23:41Z, after the last src edit at 08:19:26Z; `pnpm exec vitest run` re-run by work-summary-writer, 15 files 220 passed, 2026-12-18T08:50:49Z]
- **Status**: DONE

### Phase 3: Report the go/no-go finding and draft the second-adapter ADR
- **Tier**: Small
- **Budget**: 100
- **Domain focus**: The decision record on adopting TypeScript 7.x support as a second compiler adapter
- **Entry state**: Phase 2 is DONE, or it stopped on the CommonJS loading question. In that case this phase reports that question as the no-go ground.
- **Deliverable**:
  1. **Go/no-go section.** Add a go/no-go section to `docs/work/typescript-7-adapter-spike/findings.md`, judged against criteria fixed here, before any result is known. GO requires all four of these:
     - (1) Every 7.1-leg case passes, or differs only where 7.x legitimately differs. No it.fails is unexplained, apart from the issue 3 pair.
     - (2) The adapter matches CompileFn, and CompileFn is unchanged.
     - (3) 7.1 loads synchronously from TSF's CommonJS output, and the Node floor this requires is stated against engines >=18.
     - (4) No TypeScript-version branch has been added to shared code (ADR-0002 Consequences), and rootDir comes from resolveRootDir (ADR-0003 Consequences).

     Record these alongside the criteria, but not as gates:
     - the API's stability status;
     - each leg's time and the per-call spawn cost;
     - the remaining 6.0-only call sites and their 7.1 equivalents: resolveRootDir, the esbuild declaration pass, the rollup transpileModule fallback, and the unused typescript imports in the two transforms;
     - the fact that the 7.1 adapter still needs 6.0 installed while resolveRootDir is backed by 6.0;
     - the option-planning code duplicated in tsc7.ts, including the second copy of the rootDir-widening check that issue 3 names;
     - the fact that the restructured compat suite was re-proved on 6.0.3 only. ADR-0003 Decision 5 ran it on both the 5.9 and 6.0 legs and the peer range still claims 5.x, so a 5.9.3 rerun of the 6.0 leg is a precondition for merging this branch;
     - what making the adapter selectable would take: the transpiler union, the validator, getCompiler, the peer range, the README, and `.github/workflows/publish.yml`, which would install the linux 7.1 native binary and run the 7.1 leg before every release once this branch merges.
  2. **Draft ADR.** Write `docs/adrs/0004-second-compiler-adapter-for-typescript-7.md` (new). The goal's request for a draft ADR question is the rule 11 confirmation. Its header has:
     - Planning OPEN;
     - Status DRAFT;
     - a Summary line;
     - a Kind chosen by what its Consequences constrain;
     - a Scope naming the compiler and test paths, plus every other path its decision reaches if Kind is product.

     Its Context comes from the findings. It sets out the options as alternatives, with Consequences for each: an opt-in transpiler beside 6.0; a replacement once the 6.0 floor is raised; no adoption now. It also says how each option squares with ADR-0002's rule against branching on the TypeScript version: an adopting option makes the compiler choice itself version-specific, so it amends ADR-0002's Consequences and the ADR says so, instead of presenting the two as coexisting. Its Open Questions section holds the adoption question and the questions that depend on it: the peer range, the Node floor, how a consumer installs 7.1, and whether resolveRootDir moves off 6.0. No option is chosen, so the ADR stays DRAFT (rule 11a). After writing it, rebuild the index, and the main session asks whether to start the open questions interview.
  3. **Nothing released.** No version bump, no tag, no peer-range change, no publish.
- **Files**: `docs/work/typescript-7-adapter-spike/findings.md`, `docs/adrs/0004-second-compiler-adapter-for-typescript-7.md` (new), `docs/adrs/INDEX.md`
- **Exit state**:
  - `findings.md` gives one verdict, GO or NO-GO, with each criterion's result and its evidence.
  - ADR-0004 exists as DRAFT with a non-empty Open Questions section, and the index lists it as OPEN.
  - `package.json` version and peer range are as on main.
  - Nothing is tagged.
- **Demonstration**:
  - Run `bash ~/.claude/scripts/adr-index.sh` and see ADR-0004 listed as OPEN in the index whose path it prints.
  - Read the go/no-go section of the findings and see one verdict, with every criterion marked.
  - Run `git diff main -- package.json` and see no output.
- **Demonstrated**: 2026-12-18. `bash ~/.claude/scripts/adr-index.sh` printed `docs/adrs/INDEX.md`, and that index lists ADR-0004 as OPEN, technical. Section 8 of `findings.md` gives one verdict, GO, with each of the four criteria marked Met and its evidence; criterion 3 is marked as met with the Node floor read from release notes and not run. `git diff main -- package.json` printed nothing, and no tag points at HEAD. ADR-0004 is DRAFT with four open questions and no option chosen. Not demonstrated: the open questions interview, which waits on the owner (rule 11a). [verified: git event "grep -n \"0004\" docs/adrs/INDEX.md … && git diff main -- package.json" 2026-12-18T08:54:19Z, after the INDEX.md rebuild at 08:54:06Z; re-checked by work-summary-writer 2026-12-18 02:54 CST: INDEX.md lists ADR-0004 OPEN technical, findings.md section 8 reads "Verdict: GO" with four criteria Met, `git diff main -- package.json` empty, no tag at HEAD. The `adr-index.sh` run itself has no event row: reported by session, unverified]
- **Status**: DONE
