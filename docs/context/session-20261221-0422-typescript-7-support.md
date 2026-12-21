# Session Summary: 2026-12-21 - typescript-7-support (CST)

## Goals
- Phase 4 of the TypeScript 7 support plan: build every Sharpee target on a packed TSF 2.0.0 in a fresh clone, compare the output with TSF 1.1.0, and write Sharpee's adoption list.
- Phase 5: document TSF 2.0.0 in the README (requirements, breaking changes, known output differences) and set ADR-0004's Planning to IMPLEMENTED.
- Phase 6: the language phase on `README.md`, `src/compilers/tsc.ts` and `src/orchestrator/index.ts`.

## Phase Context
- **Plan**: TSF 2.0.0 is TypeScript 7 only — one tsc adapter on TSF's own TypeScript 7.1 (`docs/work/archive/typescript-7-support/plan.md`, findings in `docs/work/archive/typescript-7-support/findings.md`); `**Plan Status**: DONE`, archived, `.current-plan` released. No phase cites a proposal item (`P-n`).
- **Phase executed**: Phase 4 — "Sharpee integration — a fresh clone builds every target on TSF 2.0.0, and the adoption list" (Large), Phase 5 — "Document TSF 2.0.0 — requirements, breaking changes, known output differences" (Small) and Phase 6 — "Language phase for the README and the compiler and type-check messages" (Small); all three flipped DONE and advanced by `plan-phase.sh` in the main session, the last advance printing "every phase is terminal — Plan Status DONE".
- **Tool calls used**: 155 for the whole session (the counter runs across phases: about 82 at Phase 4's end against its 400, about 89 at Phase 5's end against its 100; Phase 6 ran from about 93 to about 153, inside its 100, the count including this writer's own calls).
- **Phase outcome**: Completed under budget (all three phases).
- **Out-of-scope changes**:
  - `out of scope: docs/work/archive/tsf-oidc-publish/plan.md` — modified in the working tree before this session; not this session's work.
  - `out of scope: tests/compare-output-trees.test.ts` — this session's work: the vitest file for the new comparison script, outside Phase 4's Files line.
  - The Phase 6 flip printed the same two lines again; no new path.

## Completed

### Phase 4: Sharpee on the packed TSF 2.0.0
- Fresh shallow clone of Sharpee at 521a6d4 in the session scratchpad; the spike's three tsconfig edits applied in the clone before the baseline; the owner's working copy never written (`git -C /Users/david/repos/sharpee status --short` empty at start and end, re-read empty by this writer) and `~/.tsf-publish` untouched (`ls -ld` shows Jul 2 22:31, read by this writer).
- Wall times, all six builds exit 0: `local` 43.1 s on TSF 1.1.0 / TypeScript 5.9.3 against 13.0 s on TSF 2.0.0 / TypeScript 7.1.2 with `--check`; `esm` 37.1 s against 11.3 s; `npm` 43.1 s against 13.2 s (about 3.3 times faster); the `exit=0 seconds=…` lines in the scratchpad's `logs/baseline-*.log` and `logs/candidate-*.log` match, read by this writer.
- New `tests/packaged-install/compare-output-trees.cjs` (run by hand; reads two trees, writes nothing) and `tests/compare-output-trees.test.ts` (11 cases, including a differing `.js` file and a one-side-only file, both exit 1).
- Comparison, re-run by this writer at 04:57 CST on the scratchpad trees: every JavaScript file identical (1723 / 1297 / 1318), "JavaScript files that differ: 0" for all three targets, exit 0; declarations differ in quote style only (202 / 84 / 85) or otherwise (5 / 4 / 4: the same files the spike found); source maps differ only by a dropped empty `sourceRoot` or in `mappings`.
- Type-check pre-step on Sharpee ran TypeScript 7.1.2 and checked nothing (solution-style root, issue 14); a deliberate TS2322 in `packages/core` was caught by the compile step (exit 1), then removed.
- Adoption list in findings section 4 is longer than planned: after the `tsconfig.base.json` edit each package's own TypeScript 5.9.3 rejects its tsconfig with TS5095, so every package's `typescript` moves to `~7.1.2`, and five more tsconfigs need edits (checked by running tsc 7.1.2 and 5.9.3 over 107 package tsconfigs; 17 fail on both, Sharpee's own).
- Integration Reality Statement produced in conversation; REAL-PATH TEST is the Sharpee clone's three builds on the packed tarball, nothing stubbed (the output trees exist and were compared again by this writer).

### Phase 5: README and ADR-0004
- `README.md`: Node 22.12 requirement under Install (line 71, labelled as run in containers); "TypeScript versions" rewritten for TypeScript 7 only; new "Upgrading from 1.1.0" section with breaking changes, the `--clean` note and the Phase 4 output differences; `grep -n "5.7 <7" README.md` prints nothing (re-checked by this writer).
- `docs/adrs/0004-second-compiler-adapter-for-typescript-7.md`: Planning OPEN to IMPLEMENTED, Status stays DRAFT; `docs/adrs/INDEX.md` rebuilt with `adr-index.sh` and shows 0004 IMPLEMENTED (re-checked by this writer).

### Phase 6: language phase
- `language-verification` read the three files twice, given only the list; first reading 3 findings, all in `README.md` (line 39 aphorism closer, line 61 fragment triplets, line 99 one-line mic-drop paragraph), none in the source files [reported by session, unverified: agent reports the hooks cannot see; the event log shows two language-verification completions at 2026-12-21T10:58:23Z and 10:58:55Z with the only README edit between them at 10:58:53Z].
- One rewrite: Phase 5's "The same builds ran about 3.3 times faster." is now part of the sentence that introduces the output differences (README line 93, re-read by this writer at 05:01 CST).
- Second reading: 2 findings, lines 39 and 61, outside the plan's own lines (`git blame` gives both to a7baa4ba, re-run by this writer), so no ruling was needed; they are listed for the owner and left unchanged: "One source, two outputs." and "Declarations are rewritten too. No manual work. No build script."
- No source file changed (`git status --short src/` shows only an untracked `.DS_Store`, re-run by this writer), so Deliverable 7's build and suite run did not apply; Phase 6's Demonstrated line already carries its `[reported by session, unverified …]` mark from the previous write.

### After the plan: PR 19, merge, and the 2.0.0 release
- commit-remote landed Phases 4 to 6 as 999d335 and pushed it (`git ls-remote` shows `refs/heads/typescript-7-support` at 999d335); its archiving step also moved `docs/context/session-20261103-2027-main.md` to `docs/context/archive/` (a 100% rename in 999d335's stat), and that file's earlier working-tree edit, from before this session, is still unstaged at the new path (`git status --short`, read by this writer).
- The scan filer printed nothing: no issue filed, closed or reopened.
- PR 19, "TSF 2.0.0: TypeScript 7 only" (https://github.com/ChicagoDave/tsf/pull/19), typescript-7-support into main, opened by the main session as the plan's "After the last phase" section directs; the owner merged it: `gh pr view 19` gives MERGED at 2026-12-21T19:15:09Z, merge commit 4149029 with parents 7432be1 and 999d335, and `git show 4149029:package.json` gives version 2.0.0 (read by this writer).
- On the owner's "push the tag", the main session pushed annotated tag v2.0.0 on 4149029 (`git ls-remote` shows tag object c6c0130 peeling to 4149029).
- Publish run 50878985105 ("Publish to npm", event push, head v2.0.0 at 4149029): conclusion success, 2026-12-21T19:19:04Z to 19:19:47Z; its log shows "Test Files 17 passed (17)", "Tests 228 passed (228)" at 19:19:36Z, the sigstore provenance at logIndex 4530365953 and "+ @davidcornelson/tsf@2.0.0" at 19:19:41Z (all read by this writer with `gh run view --log`).
- Registry (`npm view @davidcornelson/tsf@2.0.0`, read by this writer): dist-tag latest 2.0.0, `engines.node` ">=22.12.0", dependencies `typescript` "~7.1.2" and `glob` "^13.0.0", no peerDependencies, SLSA v1 provenance attestation.
- One run annotation: `pnpm/action-setup@v4` targets Node 20, which GitHub is deprecating on runners; it was forced to run on Node 24 (`gh run view` ANNOTATIONS, read by this writer).
- No repository file changed after 999d335 apart from this summary; the local checkout stays on typescript-7-support and local main was not moved.

## Key Decisions

### 1. The comparison script counts a third known difference
`compare-output-trees.cjs` counts source-map `mappings` differences as a known kind, beside quote style and the dropped empty `sourceRoot`, because the spike already recorded it; Deliverable 5 had named only two.

### 2. The adoption list covers Sharpee's own tsc scripts, not only TSF's builds
Items 4 and 5 (every package's `typescript` to `~7.1.2`, five more tsconfigs) were added because the base tsconfig edit breaks each package's own TypeScript 5.9.3 with TS5095.

### 3. ADR-0004 Summary left as written
Its "released as 2.0.0" states the decision; the release and the DRAFT to ACCEPTED flip stay the owner's.

### 4. Phase 6 left the two pre-existing README findings alone
Lines 39 and 61 predate the plan (a7baa4ba), and Deliverable 3 forbids changing text the plan did not write; they are listed for the owner instead.

## Next Phase
Plan complete — all phases done. All six phases read DONE and `**Plan Status**: DONE` in `docs/work/archive/typescript-7-support/plan.md`; the main session ran `plan-archive.sh typescript-7-support`, which moved the directory there from `docs/work/typescript-7-support/` (now absent) and released `.current-plan` (now absent), both re-checked by this writer. PR 19 is merged and 2.0.0 is published, so what remains is the owner's: accept ADR-0004 (Status still DRAFT, Planning IMPLEMENTED), apply the Sharpee adoption list (`docs/work/archive/typescript-7-support/findings.md` section 4), and answer issue 10's open question (whether releases through CI trusted publishing are ADR-worthy). Local main has not been moved to 4149029.

## Open Items

### Short Term
- 14: The type-check step checks nothing when the root tsconfig is solution-style (references, no composite) — commented this session with the Sharpee evidence.
- 16: The type check is not on by default: build() runs it only with --check, and the config's typeCheck is read nowhere — commented this session with the Sharpee evidence.
- 15: Below the Node 22.12 floor the CLI fails at load with ERR_REQUIRE_ESM and never names the floor
- 18: tsf build --npm --clean deletes each package's local dist when the npm target shares outDir with local
- 10: Run a dry-run dispatch of publish.yml and register the npm trusted publisher — commented this session: 2.0.0 was the second release through publish.yml (run 50878985105, green); the ADR question is still unanswered.

### Long Term
- 17: Every install of TSF warns that glob 13.0.7 is deprecated
- 7: compileWithEsbuild fails in any multi-package workspace: passes external without bundle
- 4: tsf changed reports packages tsf publish will never publish (changed and publish disagree on publishable)
- 3: Recurrence: Build / Toolchain — rootDir-widening / `getOutputEntryPoint()` output-path logic patched three times
- 2: Recurrence: Release — six point fixes to `tsf build --npm` / `tsf publish` manifest generation or command construction

## Files Modified

**Tests and tooling** (2 files):
- `tests/packaged-install/compare-output-trees.cjs` - new; compares two output trees by kind of difference
- `tests/compare-output-trees.test.ts` - new; 11 vitest cases with fixtures the script must fail on

**Documentation** (3 files):
- `README.md` - Node 22.12 floor, TypeScript 7-only section, "Upgrading from 1.1.0"; one Phase 6 rewrite (the former line 99 sentence on the 3.3 times speed-up)
- `docs/adrs/0004-second-compiler-adapter-for-typescript-7.md` - Planning IMPLEMENTED; after the archive, its Session section repointed to `docs/work/archive/typescript-7-support/plan.md` (body only; header and index unchanged)
- `docs/adrs/INDEX.md` - rebuilt by `adr-index.sh`

**Session records** (1 file, moved by the commit script):
- `docs/context/archive/session-20261103-2027-main.md` - renamed from `docs/context/` in 999d335 with no content change; its working-tree edit from before this session remains unstaged

**Plan** (2 files, moved by `plan-archive.sh` from `docs/work/typescript-7-support/`):
- `docs/work/archive/typescript-7-support/findings.md` - section 4: runs, comparison, pre-step, adoption list
- `docs/work/archive/typescript-7-support/plan.md` - Phase 4 and 5 Demonstrated lines (marked verified by this writer), Phase 6 Demonstrated line (marked reported by this writer), flips, advances and Plan Status DONE by the script

## Notes

**Session duration**: ~45 minutes of plan work (04:22 to 05:05 CST), then the PR, the owner's merge (13:15 CST) and the release (13:19 CST); this write at 14:00 CST.

**Approach**: Session start (recap, pre-session-audit, profile three days old so not regenerated, gate cleared), then Phase 4 on the owner's "phase 4", Phase 5 on "phase 5" and Phase 6 on "phase 6"; the clone, logs, output trees and the packed tarball stay in the scratchpad and are not in the repository.

A few main-session Bash commands used `$?` or a shell loop variable, against the no-shell-expansion rule; no effect on results. The event log records a `work-summary-writer` completion at 10:57:24Z, but no summary file existed for this session when the first write began, so that write created this file. ADR-0004 remains DRAFT awaiting the owner's acceptance.

The archive script listed other files still naming `docs/work/typescript-7-support/`; only ADR-0004's Session section was repointed, and older session summaries, the state file and the event log were left as history, so their links to the old path no longer resolve.

Integration reality (rule 13a, Phase 4 is named for an integration): the REAL-PATH TEST is the Sharpee clone's three builds on the packed 2.0.0 tarball with nothing stubbed; run evidence is the scratchpad's `logs/candidate-*.log` `exit=0` lines and the comparison this writer re-ran at 04:57 CST on the output trees; no `src/` file changed this session, so the evidence is not stale.

---

## Session Metadata

- **Session**: c6eeff
- **Status**: COMPLETE (unverified: Phase 6's two language-verification readings are agent reports the hooks cannot see; their result, README line 93 rewritten and lines 39 and 61 unchanged, was re-read by this writer)
- **Blocker**: N/A
- **Blocker Category**: N/A
- **Estimated Remaining**: N/A
- **Rollback Safety**: merged to main
- **Commits**: 999d335 landed (pushed to origin/typescript-7-support, merged to main by PR 19 as merge commit 4149029) — this write is staged by the next commit (rule 18); its hash is in `git log -- docs/context/session-20261221-0422-typescript-7-support.md`

## Dependency/Prerequisite Check

- **Prerequisites met**: Phases 1 to 3 DONE at 5b18151; Sharpee reachable on GitHub; packed `davidcornelson-tsf-2.0.0.tgz`; Phase 2's container runs for the README's Node 22.12 statement.
- **Prerequisites discovered**: Sharpee's packages each need their own `typescript` moved to `~7.1.2` once the base tsconfig changes (adoption list item 4).

## Architectural Decisions

- ADR-0004 (second compiler adapter for TypeScript 7): Planning now IMPLEMENTED, Status DRAFT — the owner's flip is pending, now that 2.0.0 is released.
- No new ADR this session.

## Mutation Audit

- Files with state-changing logic modified: none (`compare-output-trees.cjs` only reads two trees; no `src/` file changed, so mutation-verification did not run).
- Tests verify actual state mutations (not just events): N/A — the script's tests assert on its exit status and reported counts for fixture trees.

## Test Coverage Delta

- Tests added: 11 (one new file).
- Tests passing before: 217 in 16 files → after: 228 in 17 files (evidence: event-log test rows 2026-12-21T10:26:18Z "16 passed 217 passed" and 10:39:32Z / 10:56:44Z "17 passed 228 passed", the last after the final edits at 10:56:35Z; re-run by this writer at 04:57 CST, 17 files / 228 tests passed; `npx tsc --noEmit` re-run by this writer, exit 0). Phase 6 changed only `README.md` (10:58:53Z) and `plan.md`, no source or test file, so that run still stands. The release run on 4149029 repeated it in CI: "Test Files 17 passed (17)", "Tests 228 passed (228)" at 2026-12-21T19:19:36Z (run 50878985105 log).
- Known untested areas: Sharpee's own tests on the 7.1.2 output; each Sharpee package's scripts on `~7.1.2` beyond `packages/core`; timings on any platform but macOS arm64.

---

**Progressive update**: checkpoint 2026-12-21 04:58 — first write: Phases 4 and 5 done and corroborated, Phase 6 CURRENT with its two readings done and its Demonstrated line written, not yet flipped.

**Progressive update**: checkpoint 2026-12-21 05:01 — Phase 6 flipped DONE, Plan Status DONE, plan complete; the Phase 6 readings and rewrite recorded, the owner's remaining steps listed.

**Progressive update**: session completed 2026-12-21 05:05 — terminal write: plan archived to `docs/work/archive/typescript-7-support/` and pointers updated, ADR-0004 Session repoint recorded, Status COMPLETE (unverified: Phase 6 readings).

**Progressive update**: session completed 2026-12-21 14:00 — second terminal write: 999d335 pushed, PR 19 merged as 4149029, tag v2.0.0 published to npm by run 50878985105 (verified with git, gh and the registry), commit-script archive rename recorded, issue 10 commented, Rollback Safety merged to main.
