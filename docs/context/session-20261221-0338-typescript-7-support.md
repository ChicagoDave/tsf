# Session Summary: 2026-12-21 - typescript-7-support (started 2026-12-21 03:38 CST)

## Goals
- Phase 2 of `docs/work/typescript-7-support/plan.md` (owner: "start phase 2"): the type-check pre-step on TSF's own tsc, the Node 22.12 floor, version 2.0.0, with container runs on the owner's permission (answer "a": pull node:22.12.0, node:22.11.0 and node:24 for linux/amd64).
- Phase 3 (owner: "phase 3"): install a packed TSF 2.0.0 in scratch pnpm and npm workspaces and build every target kind through the installed bin.

## Phase Context
- **Plan**: TSF 2.0.0 is TypeScript 7 only — one tsc adapter on TSF's own TypeScript 7.1 (`docs/work/typescript-7-support/plan.md`).
- **Phase executed**: Phase 2 — "Set the runtime contract — the type check on TSF's own tsc, the Node 22.12 floor, version 2.0.0" (Medium, 250) and Phase 3 — "Packaged-install integration — a packed TSF 2.0.0 in scratch pnpm and npm workspaces" (Medium, 250); both DONE, flipped and advanced by `plan-phase.sh` in the main session; both Demonstrated lines marked `[verified: ...]` by this write.
- **Tool calls used**: 119 at this write, across both phases (500 budgeted for the two; the state file now carries Phase 4's Large/400).
- **Phase outcome**: Completed under budget (both phases).
- **Out-of-scope changes**:
  - out of scope: docs/work/archive/tsf-oidc-publish/plan.md — printed by both flips; modified in the working tree before this session, not this session's work.

## Completed

### Session start
- `/devarch:recap`, pre-session-audit relayed, project profile (3 days old) not regenerated, gate cleared. Baseline before Phase 2: 15 files, 206 tests passed (event-log test row 2026-12-21T09:41:21Z).

### Phase 2: the runtime contract
- `src/orchestrator/index.ts`: `runTypeCheck` rewritten with private helpers `locateOwnTypeScript` and `rootIsComposite`; it runs the tsc entry named in the manifest of the `typescript` resolved from TSF's own module, with `process.execPath` via `spawnSync`, `--noEmit` or `-b --noEmit` when the root tsconfig sets `composite`; npx is gone; it logs `Running type check (TypeScript 7.1.2)...` itself and `Type check could not start: <reason>` when it cannot start. Method headers added to `build` and `check`.
- `src/cli/gh-action.ts`: exported `NODE_VERSION_MATRIX` `[22, 24, 26]` feeds the generated matrix line. `package.json`: `engines.node` `>=22.12.0`, version 2.0.0.
- Tests: `tests/type-check.test.ts` (new, 9 real-path cases in temp workspaces with no TypeScript, driving the built CLI); `tests/gh-action.test.ts` 5 → 7 cases. The build-mode case was shown to fail with `-b` removed from the source, then restored [reported by session, unverified; the event log shows a failing test row at 09:45:05Z between src edits at 09:45:04Z and 09:45:09Z].
- `tests/platform/check-in-container.sh` (new): node:22.12.0 PASS and node:24 (v24.24.0) PASS (frozen install, `@typescript+typescript-linux-x64@7.1.2`, build, CLI 2.0.0, 16 files / 217 tests); node:22.11.0 FAIL at cli-version — pnpm only warns on engines, the build passes, and the CLI fails at load with `ERR_REQUIRE_ESM`, an error naming no Node version. The CLI step was moved ahead of the tests because vitest failed to start on 22.11.0 for its own reason and hid the CLI. Evidence: the writer read the `RESULT` lines and test counts from `/private/tmp/claude-501/s/524960596874/scratchpad/container-*.log`, written 04:05 to 04:07 local, after the script's last edit (10:05:00Z); the logs are not in the repository.
- mutation-verification ran once (event-log agent row 09:46:04Z) and reported four gaps: three closed (a damaged-install case reaching the "no tsc entry" refusal through `build --check`; reasons asserted, not only the prefix; the matrix floor assertion able to fail), one left open on purpose (the branch for the Node process itself failing to start has no test).
- Findings section 2 of `docs/work/typescript-7-support/findings.md` written; it records two things the plan did not know (type check not on by default; commented root tsconfig cannot be type-checked).

### Phase 3: packaged-install integration
- `tests/packaged-install/check-packaged-install.cjs` (new, run by hand, not collected by vitest): packs TSF, installs the tarball in three scratch workspaces (pnpm with no TypeScript; pnpm with TypeScript 5.9.3; npm with no TypeScript) and builds local, esm and npm through the installed bin with `--check --clean --verbose`, `TSF_PUBLISH_DIR` inside each cell.
- Result (writer's own run, 2026-12-21T10:18:07Z, exit 0, "Expectations not met: none"): every cell resolves TypeScript 7.1.2 inside TSF, passes the pre-step and compiles on 7.1.2, and builds all three targets; the type-error run fails at the check (TS2322, nothing emitted); the 5.9.3 cell's root-`baseUrl` run fails with TS5102 while that workspace's own tsc 5.9.3 exits 0 on the same tsconfig. In the npm cell the workspace's tsc is TSF's hoisted 7.1.2. `/Users/david/.tsf-publish` is unchanged (last modified 2 July).
- The driver was run once with the esm target's `esmExtensions` off and exited 1 naming it in every cell [reported by session, unverified; not a committed fixture].
- Findings section 3 written. No source under `src/` changed in Phase 3, so no mutation check ran for it.

### Issues (this writer)
- Filed 15 (Node-floor startup check), 16 (type check not on by default, `typeCheck` unread), 17 (glob 13.0.7 deprecation warning), 18 (`--npm --clean` deletes local `dist`); commented on 14 (a root tsconfig with comments cannot be type-checked; fix belongs with 14's detection rewrite).

## Key Decisions

### 1. The pre-step runs TSF's own tsc with the running Node
Implements the plan's choice for shape item 8 (ADR-0004, DRAFT): the check and the compile always use the same TypeScript 7.1.2, and the workspace's TypeScript serves only the editor; the packaged-install run shows a workspace's 5.9.3 plays no part.

### 2. Findings recorded, not fixed, inside the phases
The unwired `typeCheck` default, the commented-tsconfig limit, the Node-floor message, the glob deprecation and the `--npm --clean` behaviour were recorded in findings and filed as issues rather than changed, keeping each phase to its deliverable; Phases 3 and 4 pass `--check` explicitly because of the first.

## Next Phase
- **Phase 4**: "Sharpee integration — a fresh clone builds every target on TSF 2.0.0, and the adoption list" — CURRENT since 2026-12-21, not started: fresh clone of Sharpee into the scratchpad, baseline on TSF 1.1.0 / TypeScript 5.9.3, candidate on the packed 2.0.0 with `--check`, `tests/packaged-install/compare-output-trees.cjs` (new), and the adoption list in findings.
- **Tier**: Large (400 tool-call budget)
- **Entry state**: Phases 2 and 3 DONE; record `git -C /Users/david/repos/sharpee status --short` before anything else; set `TSF_PUBLISH_DIR` to the scratchpad for every build; pass `--check` wherever the plan says "with the type check on" (issue 16).

## Open Items

### Short Term
- 15: Below the Node 22.12 floor the CLI fails at load with ERR_REQUIRE_ESM and never names the floor
- 16: The type check is not on by default: build() runs it only with --check, and the config's typeCheck is read nowhere
- 14: The type-check step checks nothing when the root tsconfig is solution-style (references, no composite)
- 10: Run a dry-run dispatch of publish.yml and register the npm trusted publisher

### Long Term
- 17: Every install of TSF warns that glob 13.0.7 is deprecated
- 18: tsf build --npm --clean deletes each package's local dist when the npm target shares outDir with local
- 3: Recurrence: Build / Toolchain — 3 occurrences across 20260202-0012, 20260202-1900, 20260204-0217. Each fix patched the same rootDir-widening / `getOutputEntryPoint()` output-path logic in the tsc adapter as a new build mode (workspace-widened rootDir, then npm staging) exposed a case it didn't handle.
- 2: Recurrence: Release — 6 occurrences across 20260215-1914, 20260202-0653, 20260202-0750, 20260202-1900, 20260725-1700, a70bb8. Each release has shipped a point fix to `tsf build --npm`/`tsf publish`'s manifest generation or command construction after the published artifact silently diverged from what npm actually installs or runs.
- 4: tsf changed reports packages tsf publish will never publish (changed and publish disagree on publishable)
- 7: compileWithEsbuild fails in any multi-package workspace: passes external without bundle

## Files Modified

**Source** (3 files):
- `src/orchestrator/index.ts` - `runTypeCheck` on TSF's own tsc; `locateOwnTypeScript`, `rootIsComposite`; headers on `build` and `check`
- `src/cli/gh-action.ts` - exported `NODE_VERSION_MATRIX` [22, 24, 26]
- `package.json` - version 2.0.0, `engines.node` `>=22.12.0`

**Tests and drivers** (4 files):
- `tests/type-check.test.ts` - new, 9 real-path cases
- `tests/gh-action.test.ts` - matrix line and floor cases (7 total)
- `tests/platform/check-in-container.sh` - new, container run of publish.yml's steps
- `tests/packaged-install/check-packaged-install.cjs` - new, packed-install driver

**Docs** (2 files):
- `docs/work/typescript-7-support/findings.md` - sections 2 and 3
- `docs/work/typescript-7-support/plan.md` - Phase 2 and 3 Demonstrated lines and flips (session); `[verified: ...]` marks (this writer)

## Notes

**Session duration**: ~40 minutes (03:38 to 04:18 local).

**Approach**: plan-driven, two phases back to back; real-path tests only (temp workspaces with no TypeScript, containers, packed tarball), nothing stubbed.

Read-only reads of the owner's Sharpee working copy (`/Users/david/repos/sharpee` `package.json`, `tsconfig.json`, `ts-forge.config.json`); nothing was written there. ADR-0004 is still DRAFT awaiting the owner's acceptance. Behavior Statements for `runTypeCheck` and `generateGitHubAction`, and Integration Reality Statements for the type-check pre-step and the packaged install, were produced in conversation [reported by session, unverified]. The event log has a `work-summary-writer` completion row at 10:17:28Z with no summary file present before this write.

---

## Session Metadata

- **Session**: 0c8a80
- **Status**: COMPLETE (unverified: the in-conversation Behavior and Integration Reality Statements; the `-b`-removed failing check; the driver's `esmExtensions`-off failing run)
- **Blocker**: N/A
- **Blocker Category**: N/A
- **Estimated Remaining**: N/A (plan: Phases 4 to 6 remain, ~3 sessions)
- **Rollback Safety**: safe to revert
- **Commits**: none before this write — this write is staged by the next commit (rule 18); its hash is in `git log -- docs/context/session-20261221-0338-typescript-7-support.md`

## Dependency/Prerequisite Check

- **Prerequisites met**: Phase 1 DONE (TSF on 7.1.2, suite green); Docker with linux/amd64 emulation; the owner's permission to pull the three Node images; npm registry access for the packed installs.
- **Prerequisites discovered**: `--check` must be passed for the type check to run (issue 16).

## Architectural Decisions

- ADR-0004 (DRAFT, Planning OPEN): applied — the pre-step runs TSF's own TypeScript 7.1, Node `>=22.12.0`, version 2.0.0.
- ADR-0001 kept: scratch workspaces and containers only; no user tsconfig modified.
- Container runs showed the native compiler works under linux/amd64 emulation, so no arm64 rerun was needed.

## Mutation Audit

- Files with state-changing logic modified: `src/orchestrator/index.ts` (`runTypeCheck`), `src/cli/gh-action.ts` (generated workflow).
- Tests verify actual state mutations (not just events): YES (evidence: `tests/type-check.test.ts` asserts on exit codes, logged reasons, and the presence or absence of `dist` on disk; writer's run 2026-12-21T10:17:54Z `pnpm exec vitest run` 16 files, 217 tests passed, after the last src edit at 09:46:14Z).
- If NO: N/A; one branch (the Node process failing to start) is untested by design, recorded in findings section 2.

## Test Coverage Delta

- Tests added: 11 (9 in `tests/type-check.test.ts`, 2 in `tests/gh-action.test.ts`), plus two hand-run drivers.
- Tests passing before: 206 → after: 217 (evidence: event-log test rows 09:41:21Z "15 passed 206 passed" and 09:47:54Z "16 passed 217 passed"; writer's re-run 2026-12-21T10:17:54Z 16 files, 217 passed; `pnpm build`, `npx tsc --noEmit` exit 0, `node dist/cli/index.js --version` 2.0.0).
- Known untested areas: the "process cannot start" branch of `runTypeCheck`; Node 26, Windows, yarn; the packed install on Linux or below the floor.

---

**Progressive update**: session completed 2026-12-21 04:18 — terminal write covering Phases 2 and 3; issues 15 to 18 filed, 14 commented; Phase 2 and 3 Demonstrated lines marked verified.
