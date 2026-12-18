# Project Profile

**Generated**: 2026-12-18
**Repository**: tsf (@davidcornelson/tsf)

## Domains

- CLI / Tooling — `src/cli/` with `bin.tsf` entry (`dist/cli/index.js`), subcommands: changed, detect, gh-action, init, list, publish, version
- Library / Package — published to npm as `@davidcornelson/tsf` (v1.1.0, `publishConfig.access: public`), `main`/`types` exports in `package.json`, `src/index.ts` barrel
- Build Tooling / Compiler Orchestration — `src/compilers/` (tsc, esbuild, rollup adapters), `src/orchestrator/` (dependency ordering, parallel scheduling), `src/transform/` (import and `.d.ts` rewriting), `src/validate/` (package/export validation), `src/watcher/` — this is the project's core domain, not one of the standard template categories
- Data Storage (lightweight, file-based) — `src/cache/` reads/writes JSON build-cache entries to disk (`.tsf-cache/`); no database or ORM

## Tech Stack

- **Language**: TypeScript (target ES2022; built with TypeScript `~6.0.3`)
- **Runtime**: Node.js >=18 (`engines`); the publish workflow runs on Node 24
- **Framework**: None (CLI/library — no web framework)
- **Data layer**: None (filesystem-based JSON cache in `src/cache/index.ts`, no DB/ORM)
- **Messaging**: None
- **Test framework**: Vitest (`^3.0.0`; `vitest.config.ts`, `fileParallelism: false`, 30s test timeout, 120s hook timeout; excludes `docs/ref/**`, `node_modules/**`, `extensions/**`)
- **Test command**: `pnpm exec vitest run`
- **Build tool**: tsc (`pnpm build`; project's own `ts-forge.config.json` also self-hosts the CLI target via esbuild); esbuild and rollup used as pluggable compiler/bundler backends
- **Package manager**: pnpm (`pnpm-workspace.yaml`, `pnpm-lock.yaml`; pnpm 10 in CI)
- **CI/CD**: GitHub Actions — `.github/workflows/publish.yml` publishes to npm via trusted publishing (OIDC, `id-token: write`, no `NPM_TOKEN`); triggered by a `vX.Y.Z` tag (verified against `package.json` version) or manual dispatch (dry run by default); steps: `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm exec vitest run`, `npm publish`
- **Monorepo**: No (single-package repo); the tool itself is designed to build *other* monorepos, and `tests/fixture/` contains a synthetic pnpm workspace fixture used for integration tests. `extensions/vscode/` is a separate, self-contained npm package (own `package.json`/lockfile) excluded from the root Vitest run — not a workspace member.

## Conventions

- **Test location**: Separate top-level `tests/` directory (not co-located with `src/`)
- **Test naming**: `*.test.ts` (e.g., `resolver.test.ts`, `integration.test.ts`, `ts6-compat.test.ts`)
- **Source structure**: Layer/feature-based by pipeline stage — `cli/`, `config/`, `resolver/`, `orchestrator/`, `compilers/`, `transform/`, `cache/`, `sync/`, `validate/`, `watcher/`, `utils/`
- **TypeScript strict mode**: Yes — `strict: true` in `tsconfig.json` (also `esModuleInterop`, `forceConsistentCasingInFileNames`, `skipLibCheck`, `resolveJsonModule`, explicit `types: ["node"]`, `rootDir: ./src`)
- **Import style**: `module`/`moduleResolution: nodenext` with no `"type": "module"` in `package.json`, so output is CommonJS; source uses ES `import`/`export` syntax with extensionless relative specifiers; no path aliases
- **Documentation style**: JSDoc `@fileoverview`/`@module` header comments on source and test files, consistent with CLAUDE.md's documentation standard

## Mutation Signatures

### Build Tooling / Compiler Orchestration
- **Mutation calls**: `fs.writeFileSync`, `fs.mkdirSync(..., { recursive: true })`, `fs.rmSync(..., { recursive: true })` — found in `src/compilers/tsc.ts`, `src/compilers/esbuild-bundler.ts`, `src/compilers/rollup-bundler.ts`, `src/orchestrator/index.ts`, `src/transform/imports.ts`, `src/transform/declarations.ts`; tsc emit via the TypeScript compiler API in `src/compilers/tsc.ts` (injects absolute `paths`, never `baseUrl`, per ADR-0002; pins `rootDir` per ADR-0003)
- **Reporting without mutation**: A compiler/transform/orchestrator function that logs "built", "transformed", or "wrote N files" without a corresponding `fs.writeFileSync`/`fs.mkdirSync`/`fs.rmSync` call (or real tsc emit) on the actual output path
- **Test assertions — verify**: Test reads the emitted file from disk (or the `tests/fixture/` output tree, or a temp workspace as in `tests/ts6-compat.test.ts`) after the call and asserts on its actual contents — e.g., rewritten import paths in `.js` output, correct `.d.ts` declaration content and location under the pinned `rootDir`, returned diagnostics, cache JSON shape in `.tsf-cache/`
- **Test assertions — insufficient**: Asserting only that the compiler function returned a success object/exit code without reading back the written file; asserting a mock/stub compiler was "called" without checking real file output

### CLI / Tooling
- **Mutation calls**: `fs.writeFileSync` on `ts-forge.config.json` (`src/cli/init.ts`), `package.json` (`src/cli/version.ts`, `src/sync/package-json.ts`, which also writes the staged publish manifest), generated workflow YAML (`src/cli/gh-action.ts`), and npm registry side effects (`src/cli/publish.ts` spawning `npm pack --json` then `npm publish`, with the OIDC-compatible trusted-publishing gate)
- **Reporting without mutation**: CLI command prints a success message ("Initialized config", "Bumped version", "Published") without the target file actually changing on disk or the package actually being packed/published
- **Test assertions — verify**: Test invokes the CLI command (or its underlying function) against a temp/fixture directory and re-reads the resulting file to assert on its new content (e.g., `tests/init.test.ts`, `tests/gh-action.test.ts`, `tests/sync.test.ts`, `tests/publish.test.ts`, `tests/cli-version.test.ts`)
- **Test assertions — insufficient**: Asserting only on captured stdout/console output or a returned string, without confirming the file on disk was actually created/modified, or without exercising the real `npm pack --json` output-parsing path for publish-related behavior

### Data Storage (file-based cache)
- **Mutation calls**: `src/cache/index.ts` — `fs.mkdirSync` + `fs.writeFileSync` to persist cache entries, `fs.rmSync` to clear the cache dir
- **Reporting without mutation**: Cache "hit"/"miss" logic that never writes an updated entry back after a build, or a `clean`/`invalidate` path that claims to clear the cache without `fs.rmSync` on `.tsf-cache/`
- **Test assertions — verify**: Test reads back `.tsf-cache/<mode>/<pkg>/cache.json` after a cache-write operation and asserts on its structure/content (see `tests/cache.test.ts`)
- **Test assertions — insufficient**: Asserting only the in-memory cache object without confirming the on-disk JSON file was written or removed

## Notes

- tsf is a build-tool-for-build-tools: it does not fit neatly into the standard web/service domain template. Its core value proposition (per `CLAUDE.md`) is rewriting `@scope/package` workspace imports to relative paths for npm publish while preserving them for local dev — the central mutation to watch across `src/transform/imports.ts` and `src/sync/package-json.ts`.
- Since the 2026-11-02 profile: version 1.1.0 (tag `v1.1.0`) shipped TypeScript 6.0 compatibility — `typescript` dependency `~6.0.3`, peer range `>=5.7 <7` (optional), tsc adapter resolves workspace paths without `baseUrl`/`node10` on TS 6 (ADR-0002), `rootDir` pinned to the common source directory (ADR-0003), TSF's own tsconfig moved to `nodenext`, and `tsf --version` now reads `package.json`. New suite `tests/ts6-compat.test.ts` is the real-path acceptance gate for ADR-0002 and must pass on TS 5.9 and 6.0. The completed plan is archived at `docs/work/archive/typescript-6-compat/`.
- Releases now go through `.github/workflows/publish.yml` (trusted publishing registered on npmjs.com against that exact filename — renaming it breaks the registration). This is the repo's only CI workflow; there is no PR/push test workflow.
- TypeScript 7 is out of range (peer `<7`): TS 7 dropped the compiler API that `src/compilers/tsc.ts` depends on.
- The repo self-hosts: `ts-forge.config.json` builds the CLI target (`targets.cli` bundles with esbuild and a `#!/usr/bin/env node` banner).
- `tests/fixture/` contains a synthetic pnpm workspace (packages `app` and `core`) used as a stable integration-test target — treat changes to fixture output shape as a signal to check `tests/integration.test.ts` and `tests/integration-phase4.test.ts`.
- 14 test files under `tests/`. `package.json`'s `test` script is bare `vitest` (watch mode on a TTY), so the test command uses `vitest run` — the same command the publish workflow runs.
- No lint/format config (ESLint/Prettier/Biome) — style is unenforced by tooling.
- `extensions/vscode/` (VS Code extension, ADR-0001) has its own `package.json`/lockfile and esbuild config and is excluded from the root Vitest run; not deep-scanned here.
- `docs/adrs/` holds ADR-0001 (VS Code extension), ADR-0002 (tsc adapter path resolution without baseUrl), ADR-0003 (pin rootDir to common source directory); planning docs live in `docs/work/`.
