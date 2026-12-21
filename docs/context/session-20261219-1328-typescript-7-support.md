# Session Summary: 2026-12-19 - typescript-7-support (started 2026-12-19 13:28 CST on typescript-7-adapter-spike)

## Goals
- Lift the hold on the TypeScript 7 work and plan it (owner, 2026-12-21: "Sharpee is stable and no active plan - we can move forward").
- After the owner's revision ("wait - we don't need backwards compatibility - sharpee is the only user of tsf"), make TSF TypeScript 7 only and complete Phase 1 of `docs/work/typescript-7-support/plan.md`.

## Phase Context
- **Plan**: TSF 2.0.0 is TypeScript 7 only — one tsc adapter on TSF's own TypeScript 7.1 (`docs/work/typescript-7-support/plan.md`).
- **Phase executed**: Phase 1 — "Make TypeScript 7.1 the only TypeScript in TSF — one tsc adapter, every call site ported, the decision recorded" (Large); DONE, flipped by `plan-phase.sh` in the main session; its Demonstrated line is marked `[verified: ...]` by this write.
- **Tool calls used**: 289 / 250 at this write (the state file carries Phase 2's Medium budget; Phase 1's own budget was 400, and the event log shows 259/400 at the phase's last build row; everything after that is summary and finalize work, not Phase 2).
- **Phase outcome**: Completed under budget (Phase 1's 400).
- **Out-of-scope changes**:
  - out of scope: docs/work/archive/tsf-oidc-publish/plan.md — modified in the working tree before this session; not this session's work.
  - out of scope: tests/integration.test.ts — this session's work: it gained the two-builds-in-one-process case the mutation check asked for.

## Completed

### Session start and a read-only detour (2026-12-19 to 12-20)
- `/devarch:recap`, pre-session-audit relayed, project profile (1 day old) not regenerated, gate cleared.
- The owner shared an essay on TypeScript 7.1 "content mappers"; read through a fetch agent; conclusion: type-check only, does not touch TSF's core problem, out of scope (now a plan Follow-up). No files changed.

### Planning (2026-12-21)
- session-planner wrote a six-phase plan (adapter chosen by installed TypeScript, release 1.2.0); the owner approved it ("start phase 1 with automatic selection on a branch") and branch `typescript-7-support` was created from e6f8b2f.
- Before any code was written the owner revised the goal to "no backwards compatibility"; session-planner rewrote the plan in place as TypeScript 7 only (one adapter, `typescript ~7.1.2` with no peer, Node `>=22.12.0`, release 2.0.0). plan-review gave one STALE ADR finding (folded into Phase 1: one more ADR-0002 Decision 5 clause marked superseded) and six advisory tensions. The owner approved ("start phase 1 as planned, but just checking you do mean 7.1.2, right?"); 7.1.2 was confirmed as npm `latest` (7.2 exists only as dev builds).

### Phase 1: TypeScript 7.1 is the only TypeScript in TSF
- **ADRs**: ADR-0004 rewritten as "TSF is TypeScript 7 only" (Planning OPEN, Status DRAFT, no Open Questions); ADR-0002 and ADR-0003 got Planning IMPLEMENTED, Summary and updated Scope lines, and "(Superseded by ADR-0004.)" markers on the named sentences; `docs/adrs/INDEX.md` rebuilt (shows 0004 OPEN, 0002 and 0003 IMPLEMENTED).
- **Manifest/workspace**: `package.json` `typescript` `~7.1.2`, peerDependencies and peerDependenciesMeta removed (version still 1.1.0, engines still `>=18` — both Phase 2); `pnpm-workspace.yaml` back to main's content; `tests/ts7-probe/` deleted; lockfile updated.
- **Source**: `src/compilers/tsc.ts` is now the TypeScript 7 adapter (static import of `typescript/sync`); `src/compilers/tsc7.ts` deleted; `src/compilers/output-layout.ts` (new, TypeScript-free helpers moved unchanged); `src/compilers/diagnostics.ts` (new, `collectDiagnostics`, `formatDiagnostic`); `src/utils/tsconfig.ts` (`resolveRootDir` on the 7.1 API, memoized, plus `clearResolvedRootDirs`); `src/compilers/esbuild.ts` (tsconfig read and declaration-only pass ported, output files collected once); `src/compilers/rollup-bundler.ts` (fallback moved into exported `transpileWithTypeScript`); `src/compilers/index.ts` (headers); `src/orchestrator/index.ts` (imports output-layout; `build()` clears the memo); unused typescript imports removed from `src/transform/imports.ts` and `src/transform/declarations.ts`.
- **Tests**: `tests/ts6-compat.test.ts` → `tests/compile-adapters.test.ts` (one leg, 27 cases); `tests/ts7-api-probe.test.ts` → `tests/typescript-api.test.ts` (22 cases); `tests/bundler.test.ts` (+3 rollup fallback cases, 13 total); `tests/integration.test.ts` (+1 two-builds-in-one-process case, 10 total). Per-file counts from the writer's run of those four files, 2026-12-21 03:31 local: 72 passed.
- **mutation-verification** found two gaps, both closed: no test proved `build()` clears the rootDir memo (now the integration case, which was run with the clear removed and failed — event-log test rows 09:29:07Z and 09:29:26Z "Tests failed", 09:29:20Z "1 passed 10 passed"); and the esbuild adapter listed each `.js` twice in `outputFiles` when declarations were on (a pre-existing defect, fixed; the declaration-pass case asserts the exact list).
- **Findings**: `docs/work/typescript-7-support/findings.md` (new) records each port, the counts and the 220 → 206 accounting.
- **Issues** (done by the main session, not this writer): 13 closed completed, 12 closed not planned, 11 closed completed (all three confirmed CLOSED by `gh issue view`, 2026-12-21); 3 commented, still open; 14 filed.

## Key Decisions

### 1. TSF is TypeScript 7 only (ADR-0004)
By the owner's instruction, since Sharpee is TSF's only consumer: one tsc adapter, no TypeScript-version branch, every 6.0 call site ported, TSF's own TypeScript for compile, check and tsconfig reads. Recorded in `docs/adrs/0004-second-compiler-adapter-for-typescript-7.md`, DRAFT pending the owner's acceptance.

### 2. Node floor `>=22.12.0`, `typescript ~7.1.2` with no peer, version 2.0.0
Chosen by the planner, approved with the plan: tilde because the sync API's stability is unstated; Node 20 is past end of life. The dependency is in place; engines and version land in Phase 2.

### 3. The esbuild declaration pass keeps its old diagnostic line format
So users see the same error lines as before the port.

### 4. The rootDir memo is cleared only by `build()`
`resolveRootDir` answers are memoized per tsconfig path for speed (each fresh 7.1 API instance starts the native compiler); `build()` clears them so a watch rebuild sees added files.

## Next Phase
- **Phase 2**: "Set the runtime contract — the type check on TSF's own tsc, the Node 22.12 floor, version 2.0.0" — `runTypeCheck` runs TSF's own tsc with the running Node instead of npx; `tests/type-check.test.ts` (new, real-path); `engines.node` `>=22.12.0`; `tsf gh-action` matrix 22/24/26; version 2.0.0; container runs on Linux only with the owner's permission before any image is pulled.
- **Tier**: Medium (250 tool-call budget); CURRENT since 2026-12-21, not started; it opens in a new session (this one ended at `/devarch:finalize` after Phase 1 was reported, with no word from the owner on starting Phase 2 here).
- **Entry state**: Phase 1 DONE, TSF builds on 7.1.2 and the full suite is green (true as of the writer's run below); the owner's permission is needed before any Node container image is pulled.
- Phases 3 to 6 PENDING; Plan Status ACTIVE. No proposal items are cited by the plan.

## Open Items

### Short Term
- 14: The type-check step checks nothing when the root tsconfig is solution-style (references, no composite)
- 3: Recurrence: Build / Toolchain — 3 occurrences across 20260202-0012, 20260202-1900, 20260204-0217. Each fix patched the same rootDir-widening / `getOutputEntryPoint()` output-path logic in the tsc adapter as a new build mode (workspace-widened rootDir, then npm staging) exposed a case it didn't handle. (Commented this session: the spike's second copy is gone; three `getOutputEntryPoint()` copies and the nested-rootDir flatten defect remain.)
- 10: Run a dry-run dispatch of publish.yml and register the npm trusted publisher

### Long Term
- 2: Recurrence: Release — 6 occurrences across 20260215-1914, 20260202-0653, 20260202-0750, 20260202-1900, 20260725-1700, a70bb8. Each release has shipped a point fix to `tsf build --npm`/`tsf publish`'s manifest generation or command construction after the published artifact silently diverged from what npm actually installs or runs.
- 4: tsf changed reports packages tsf publish will never publish (changed and publish disagree on publishable)
- 7: compileWithEsbuild fails in any multi-package workspace: passes external without bundle

## Files Modified

**Decision records** (4 files):
- `docs/adrs/0004-second-compiler-adapter-for-typescript-7.md` - rewritten as "TSF is TypeScript 7 only"
- `docs/adrs/0002-tsc-adapter-path-resolution-without-baseurl.md`, `docs/adrs/0003-pin-rootdir-to-common-source-directory.md` - Planning/Summary/Scope lines, superseded markers
- `docs/adrs/INDEX.md` - rebuilt

**Plan** (2 files):
- `docs/work/typescript-7-support/plan.md` - new plan, revised in place; Phase 1 DONE
- `docs/work/typescript-7-support/findings.md` - new

**Manifest** (3 files):
- `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`

**Source** (11 files):
- `src/compilers/tsc.ts`, `src/compilers/output-layout.ts` (new), `src/compilers/diagnostics.ts` (new), `src/compilers/esbuild.ts`, `src/compilers/rollup-bundler.ts`, `src/compilers/index.ts`, `src/utils/tsconfig.ts`, `src/orchestrator/index.ts`, `src/transform/imports.ts`, `src/transform/declarations.ts`; `src/compilers/tsc7.ts` deleted

**Tests** (4 changed, 4 deleted):
- `tests/compile-adapters.test.ts` (renamed), `tests/typescript-api.test.ts` (renamed), `tests/bundler.test.ts`, `tests/integration.test.ts`; `tests/ts7-probe/` (4 files) deleted

## Notes

**Session duration**: spans 2026-12-19 to 2026-12-21; active work concentrated on 2026-12-21 (roughly 08:30 to 09:30 UTC).

**Approach**: plan, owner revision before code, plan-review, then Phase 1 in plan order (ADR first, manifest, adapter, ports, tests, mutation check, findings, issues).

Behavior Statements (compile, the esbuild declaration pass, `transpileWithTypeScript`, `resolveRootDir` with its memo) and an Integration Reality Statement (OWNED: TSF's `typescript ~7.1.2` and its native compiler process, and the built CommonJS dist; REAL-PATH TESTS: compile-adapters, typescript-api, and the two integration suites running `node dist/cli/index.js build` and `build --npm`; nothing stubbed; not yet proved: a packed-tarball install, Phase 3, and any Node but v25.8.1, Phase 2) were produced in conversation [reported by session, unverified — conversation artifacts].

Harness memory notes (machine-local, not in the repo) were updated: hold lifted; Sharpee is TSF's only consumer [reported by session, unverified].

The state file's `files` array also lists scratchpad files under `/private/tmp/.../ts7-import-check/` (the planner's import check) and the memory files; neither is repository work.

Owner steps still ahead: accept ADR-0004 (DRAFT → ACCEPTED), merge the PR (none exists yet), push tag v2.0.0, apply Phase 4's Sharpee adoption list.

Session end: after the checkpoint write the main session reported Phase 1 to the owner and recommended a commit; the owner invoked `/devarch:finalize`, which commits and pushes branch `typescript-7-support` after this write. No code, test, plan or issue changed between the checkpoint and this write (event log: no edit rows after 09:32:24Z other than this summary; the only files under `src/` and `tests/` newer than the 09:31:02Z run are git-ignored fixture build outputs that run wrote).

---

## Session Metadata

- **Session**: 0fcc93
- **Status**: COMPLETE (unverified: the 220-test "before" count on TypeScript 6.0.3; the in-conversation Behavior and Integration Reality Statements; the harness memory updates) — both session goals met (plan written and revised, Phase 1 DONE); the plan continues at Phase 2, nothing blocked.
- **Blocker**: N/A
- **Blocker Category**: N/A
- **Estimated Remaining**: N/A (plan remainder: Phases 2 to 6, one session each per the plan's tiers)
- **Rollback Safety**: safe to revert
- **Commits**: none landed before this write — this write is staged by the next commit (rule 18), which `/devarch:finalize` pushes; its hash is in `git log -- docs/context/session-20261219-1328-typescript-7-support.md`

## Dependency/Prerequisite Check

- **Prerequisites met**: the archived spike's findings and adapter (e6f8b2f); typescript 7.1.2 on npm `latest`; Node v25.8.1 locally.
- **Prerequisites discovered**: the owner's permission before pulling Node container images (Phase 2).

## Architectural Decisions

- ADR-0004: TSF is TypeScript 7 only — Sharpee is the only consumer, so no backwards compatibility (DRAFT, owner to accept).
- ADR-0002 Decision 4's 5.x branch and range, its Decision 5 two-version clause, and ADR-0003 Decision 5's two-leg run marked superseded by ADR-0004.
- Pattern applied: TypeScript-free output-layout helpers split from the compile adapter (rule 7); one API instance shared per compile and `resolveRootDir` memoized per build.

## Mutation Audit

- Files with state-changing logic modified: `src/compilers/tsc.ts`, `src/compilers/esbuild.ts`, `src/compilers/rollup-bundler.ts`, `src/utils/tsconfig.ts`, `src/orchestrator/index.ts`.
- Tests verify actual state mutations (not just events): YES (evidence: writer's run `pnpm exec vitest run`, 15 files / 206 tests passed, 2026-12-21T09:31:02Z, after the last source/test edit at 09:29:07Z; mutation-verification's two gaps closed, the memo-clear case shown to fail without the fix per event-log rows 09:29:07Z–09:29:26Z).

## Test Coverage Delta

- Tests added: 10 (per findings.md); 21 cases removed with the second leg (15 run twice), the 2 weak shared cases, the 4 loader cases, and 5 side-by-side cases replaced by 2.
- Tests passing before: 220 [reported by session, unverified — on TypeScript 6.0.3; no event-log row carries it] → after: 206 (evidence: writer's run `pnpm exec vitest run`, 15 files, 206 passed, 2026-12-21T09:31:02Z).
- Known untested areas: packed-tarball install (Phase 3); any Node but v25.8.1 (Phase 2); the type-check pre-step (Phase 2); the two nested-rootDir `it.fails` cases remain (issue 3).

---

**Progressive update**: checkpoint 2026-12-21 03:31 — first write: planning, the TypeScript-7-only revision, Phase 1 DONE with its Demonstrated line verified; Phase 2 CURRENT, not started.
**Progressive update**: session completed 2026-12-21 03:34 — session finalized via `/devarch:finalize`: promoted IN-FLIGHT to COMPLETE (unverified), re-checked plan state, open issues and the 09:31:02Z suite run (no collected file changed since); Phase 2 left for a new session.
