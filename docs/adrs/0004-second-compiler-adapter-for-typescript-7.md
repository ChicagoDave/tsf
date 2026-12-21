# ADR-0004: TSF is TypeScript 7 only

**Planning**: IMPLEMENTED
**Summary**: TSF compiles, type-checks and reads tsconfigs with its own TypeScript 7.1 only: one tsc adapter, no TypeScript-version branch, no peer dependency, Node 22.12 or later, released as 2.0.0.
**Status**: ACCEPTED
**Date**: 2026-12-18
**Kind**: technical
**Scope**: src/compilers/, src/utils/tsconfig.ts, src/transform/imports.ts, src/transform/declarations.ts, src/orchestrator/index.ts, src/cli/gh-action.ts, tests/compile-adapters.test.ts, tests/typescript-api.test.ts, tests/bundler.test.ts, package.json, pnpm-workspace.yaml, README.md

## Context

Sharpee is TSF's only consumer, so nothing in TSF has to keep an older TypeScript, an older Node or an older TSF working.

TypeScript 7 is the native compiler. Its package no longer exports the 6.0-style compiler API; from 7.1 the API lives under new entry points (`typescript/sync` and others) with a different shape. TSF's tsc adapter, its esbuild declaration pass, its rollup fallback and `resolveRootDir` all called the 6.0 API.

A spike (`docs/work/archive/typescript-7-adapter-spike/findings.md`, section 9) built Sharpee's 35 projects through a TypeScript 7.1.2 adapter. The JavaScript was byte-identical to the TypeScript 6.0.3 build, the declarations were type-equivalent, and the build was about 3.3 times faster.

## Decision

1. **One TypeScript.** TSF compiles, type-checks and reads tsconfigs with its own TypeScript 7.1. `typescript` is a dependency at `~7.1.2`; the peer dependency is removed. The TypeScript a workspace installs for itself plays no part in a TSF build.
2. **One tsc adapter.** `src/compilers/tsc.ts` is the TypeScript 7 adapter. There is no adapter selection, no new config value and no TypeScript-version branch anywhere in TSF.
3. **Every TypeScript 6.0 call site is ported**: the tsc adapter, `resolveRootDir`, the esbuild adapter's tsconfig read and declaration pass, and the rollup bundler's transpile fallback.
4. **The type-check step runs TSF's own `tsc`**, so the check and the compile always use the same compiler.
5. **Node 22.12 or later.** `engines.node` is `>=22.12.0`. TypeScript 7's API is an ES module, and TSF's CommonJS output loads it with `require()`, which Node allows from 22.12.
6. **Released as 2.0.0**, a breaking change from 1.1.0.

## Consequences

- A workspace's tsconfigs must be valid on TypeScript 7. Options TypeScript 7 removed (`baseUrl`, `moduleResolution: node10`) fail the build.
- TSF depends on an API whose stability Microsoft has not stated. The range is tilde, so a 7.2 arrives only by a deliberate change, and `tests/typescript-api.test.ts` pins the part of the API TSF calls.
- ADR-0002's rule that nothing else in TSF branches on the TypeScript version holds unamended. Its Decision 4 (the 5.x resolution downgrade and the `>=5.7 <7` range), the 5.x clause of its Decision 5 and ADR-0003 Decision 5's run on both 5.9 and 6.0 are superseded by this record.
- The compat suite that ADR-0002 and ADR-0003 name as `tests/ts6-compat.test.ts` is now `tests/compile-adapters.test.ts`.
- The helpers ADR-0003 Decision 4 places in `src/compilers/tsc.ts` are now in `src/compilers/output-layout.ts`; the rule that every reader goes through `resolveRootDir` is unchanged.
- Node 18, Node 20 and Node 22 before 22.12 are unsupported.
- The build cache key does not include the TypeScript version, so the first build after an upgrade needs `--clean`.

## Session

Drafted with options and open questions in session d52f33 (2026-12-18), which the owner did not want in that form. Rewritten as a decided record in session 0fcc93 (2026-12-21), Phase 1 of `docs/work/archive/typescript-7-support/plan.md`, on the owner's instruction: "we don't need backwards compatibility - sharpee is the only user of tsf".

How the draft's four questions were settled: Q-1, TSF adopts TypeScript 7 as its only compiler, now; Q-2, the peer dependency is removed; Q-3, `engines` rises for everyone; Q-4, `resolveRootDir` moves to the 7.1 API.

Accepted by the owner in session 0c3d66 (2026-12-21), after PR 19 merged and 2.0.0 was published.
