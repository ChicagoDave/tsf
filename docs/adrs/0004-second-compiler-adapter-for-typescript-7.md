# ADR-0004: A second compiler adapter for TypeScript 7

**Planning**: OPEN
**Summary**: Whether TSF supports TypeScript 7 through a second compile adapter (src/compilers/tsc7.ts, built by a spike and not selectable) beside the 6.0 tsc adapter; undecided, three options and four open questions.
**Status**: DRAFT
**Date**: 2026-12-18
**Kind**: technical
**Scope**: src/compilers/, src/utils/tsconfig.ts, src/types.ts, src/config/validator.ts, tests/ts6-compat.test.ts, tests/ts7-probe/, package.json, pnpm-workspace.yaml, README.md, .github/workflows/publish.yml

## Context

TypeScript 7 is the native compiler. Its `typescript` package no longer exports the JavaScript compiler API: the root export is a version string, and from 7.1 the API lives under new entry points (`typescript/sync`, `typescript/async`, `typescript/ast`, `typescript/fs`) with a different shape. TSF's tsc adapter, its esbuild declaration pass, its rollup fallback and `resolveRootDir` all call the 6.0 API directly, so TypeScript 7 cannot be supported by widening the dependency range. TSF's peer range is `>=5.7 <7` (ADR-0002 Decision 4).

ADR-0002's Consequences named the way forward as "a later plan" for TypeScript 7 support "behind the compiler-adapter interface", and also said that nothing else in TSF should branch on the TypeScript version. TypeScript 7.1 became stable on 2026-12-17.

A bounded spike (`docs/work/archive/typescript-7-adapter-spike/`, branch `typescript-7-adapter-spike`) built `src/compilers/tsc7.ts`: a compile adapter with the existing `CompileFn` signature, backed by `typescript/sync`. It is not registered in `getCompiler`, the `transpiler` type or the config validator, so no TSF config can select it. The spike's findings (`docs/work/archive/typescript-7-adapter-spike/findings.md`) are the evidence for this record. In short:

- **It fits the interface.** `CompileFn` is unchanged and stays synchronous. On the compat suite, the acceptance gate of ADR-0002 and ADR-0003, the 7.1 adapter gives the same result as the 6.0 adapter on all 15 adapter cases, the two known nested-rootDir failures included. One expectation differs: a user's own `baseUrl` is reported as removed where 6.x reports a deprecation; the build fails either way.
- **It needs a newer Node than TSF allows.** The 7.1 package is ESM-only. TSF's CommonJS output can load it only where Node can `require()` an ES module: 20.19 or later on the 20 line, 22.12 or later on the 22 line, never Node 18. TSF declares `engines.node >=18`. The floor is read from Node's release notes; the spike ran only on Node v25.8.1.
- **It still needs TypeScript 6.0.** The adapter reuses `resolveRootDir` and helpers from `tsc.ts`, which load the 6.0 package.
- **7.1 is installed apart from 6.0.** Both packages ship a `tsc` bin, so 7.1 lives in a separate pnpm workspace member (`tests/ts7-probe`) to keep the root build on 6.0. In a consumer's project the adapter resolves TypeScript 7 from the workspace being built.
- **The API's stability is unstated.** Microsoft calls the 7.1 compiler release stable and says nothing either way about the API; its fuller documentation was still out for review at release.
- **Only part of TSF is ported.** The esbuild declaration pass, the rollup `transpileModule` fallback and `resolveRootDir` still use 6.0.
- **Evidence is narrow.** One platform (macOS arm64), one Node, two-package fixtures, and TypeScript 5.9 not re-run on the restructured suite.

## Decision

Not made. The options, as alternatives:

**Option A: an opt-in transpiler beside 6.0.** Register the adapter as a new `transpiler` value. 6.0 stays the default and TSF's own dependency. A target that selects the new value compiles with the TypeScript 7 found in the user's workspace.

**Option B: replace the 6.0 adapter once the 6.0 floor is raised.** Do not expose a second transpiler. When TSF drops TypeScript 5.x and 6.x, port every call site to the 7.x API and make it the only path.

**Option C: no adoption now.** Keep the spike on its branch as evidence, do not merge the adapter, and revisit when the 7.x API's stability is stated or a consumer needs 7.x.

## Consequences

Each option's consequences, including how it squares with ADR-0002's rule that nothing else should branch on the TypeScript version.

**If Option A**
- The compiler choice itself becomes version-specific: one adapter per TypeScript major. That does not coexist with ADR-0002's Consequences as written; accepting this option amends them to say the version boundary is the adapter, and that shared code still must not branch on the version.
- Two adapters carry the same `paths` planning and rootDir-widening logic until open issue 3 consolidates them; every fix to that logic lands twice.
- The `transpiler` union, `VALID_TRANSPILERS`, `getCompiler`, the peer range and the README change. The adapter's messages become user-facing.
- TSF must state a Node floor for the new transpiler that is higher than its `engines` floor, or raise `engines`.
- The publish workflow installs the 7.1 native binary and runs the 7.1 leg before every release.
- TSF takes a dependency on an API whose stability is unstated.

**If Option B**
- ADR-0002's rule holds unamended: there is one adapter and no version boundary inside TSF.
- TypeScript 7 users wait until TSF drops 5.x and 6.x, and that release is a breaking change for everyone still on those.
- The port is larger than the spike: `resolveRootDir`, the esbuild declaration pass and the rollup fallback move too, and TSF's own build moves to 7.x.
- The spike's adapter and its compat leg are the starting point, not the finished work.

**If Option C**
- Nothing changes for users; the peer range keeps excluding 7.x.
- ADR-0002 holds unamended.
- The branch ages. The 7.x API may move while its documentation is still in review, so the spike's probe test is the cheap way to learn what changed, and only if it keeps running somewhere.
- The decision returns with the same questions.

## Open Questions

### Q-1: Does TSF adopt TypeScript 7 support now as an opt-in transpiler (A), defer it to a replacement when the 6.0 floor is raised (B), or not adopt it now (C)?
- **Why it matters**: It decides whether `src/compilers/tsc7.ts` merges, whether ADR-0002's Consequences are amended, and whether TSF takes on an API whose stability is unstated.
- **Blocks**: Merging the `typescript-7-adapter-spike` branch, and Q-2 to Q-4, which only arise under A or B.

### Q-2: What happens to the peer range `>=5.7 <7`?
- **Why it matters**: The range excludes TypeScript 7 today. Under A a consumer needs `typescript@7` in their workspace while TSF keeps 6.0 as its own dependency, and the range has to say whether that is allowed. Under B the range moves to 7.x and drops 5.x and 6.x.
- **Blocks**: Any release that claims TypeScript 7 support, and the README's TypeScript versions note.

### Q-3: What Node floor does TypeScript 7 support carry, against `engines.node >=18`?
- **Why it matters**: The 7.x API loads from TSF's CommonJS output only on Node 20.19 or later, or 22.12 or later. Either `engines` rises for everyone, or the new path has its own higher floor and refuses with a diagnostic below it, which is what the spike's adapter does.
- **Blocks**: Making the adapter selectable; the floor also needs running on Node 20 and 22, which the spike did not do.

### Q-4: Does `resolveRootDir` move off the 6.0 API?
- **Why it matters**: While it stays on 6.0, the TypeScript 7 adapter cannot run without TypeScript 6.0 installed beside it. That is harmless under A while TSF depends on 6.0, and impossible under B. Moving it touches ADR-0003, whose Decision 1 places the function.
- **Blocks**: Option B outright; under Option A, dropping TSF's own 6.0 dependency later.

## Session

Drafted in session d52f33 (2026-12-18), Phase 3 of `docs/work/archive/typescript-7-adapter-spike/plan.md`, from the spike's findings. The plan's goal asked for a draft ADR question; no option was chosen in that session.
