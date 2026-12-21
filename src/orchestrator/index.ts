/**
 * @fileoverview Build orchestration and coordination
 * @module tsf/orchestrator
 *
 * The orchestrator is the heart of TSF. It coordinates the entire build process:
 *
 * 1. **Context Loading**: Finds config, resolves packages, computes build order
 * 2. **Target Selection**: Filters targets based on --npm, --target, --condition
 * 3. **Dependency Ordering**: Builds packages level-by-level (parallel within levels)
 * 4. **Caching**: Skips unchanged packages using content-hash cache
 * 5. **Compilation**: Delegates to compiler adapters (tsc, esbuild, rollup)
 * 6. **Transformation**: Rewrites imports and declarations post-compilation
 * 7. **Staging**: For --npm builds, outputs to staging directory with clean manifests
 *
 * ## Build Modes
 *
 * **Local build** (`tsf build`):
 * - Outputs to `dist/` within each package
 * - Preserves workspace imports
 * - For development and local testing
 *
 * **NPM build** (`tsf build --npm`):
 * - Outputs to `~/.tsf-publish/<pkg>/`
 * - Rewrites imports to relative paths
 * - Generates clean package.json (no workspace:* deps)
 * - For npm publish preparation
 *
 * @example
 * ```typescript
 * import { build } from '@davidcornelson/tsf';
 *
 * await build({ target: ['local'] });           // Local dev build
 * await build({ npm: true });                    // NPM publish build
 * await build({ watch: true });                  // Watch mode
 * await build({ check: true, noEmit: true });    // Type check only
 * ```
 */

import * as fs from 'fs';
import * as path from 'path';
import { spawnSync } from 'child_process';
import type { TsForgeConfig, BuildOptions, BuildContext, ResolvedTarget, PackageInfo } from '../types';
import { findConfigFile, loadConfig, loadPackageOverride } from '../config/loader';
import { validateConfig } from '../config/validator';
import { resolveTargets, applyPackageOverride } from '../config/defaults';
import { detectWorkspace } from '../resolver/workspace';
import { resolvePackages } from '../resolver/packages';
import { getBuildOrder } from '../resolver/graph';
import { getCompiler, getBundler } from '../compilers';
import { fixBrokenRelativeImports } from '../compilers/output-layout';
import { transformImports, transformEsmExtensions } from '../transform/imports';
import { transformDeclarations } from '../transform/declarations';
import { computeCacheKey, isCached, recordBuild, cleanCache } from '../cache';
import { createWatcher } from '../watcher';
import { globSync } from 'glob';
import * as os from 'os';
import * as logger from '../utils/logger';
import { resolvePackageFilters } from '../utils/package-filter';
import { writePublishManifest } from '../sync/package-json';
import { clearResolvedRootDirs } from '../utils/tsconfig';

/**
 * Returns the staging directory for npm publish builds.
 * Defaults to `~/.tsf-publish/`, configurable via `TSF_PUBLISH_DIR` env var.
 *
 * @returns Absolute path to staging directory
 */
export function getPublishStagingDir(): string {
  return process.env.TSF_PUBLISH_DIR || path.join(os.homedir(), '.tsf-publish');
}

/**
 * Builds the selected targets for every applicable package, in dependency order.
 * With `options.check`, the workspace is type-checked first with TSF's own tsc,
 * and nothing is cleaned, compiled or written when that check fails.
 *
 * @param options - Target selection, npm staging, check, clean, filter and parallelism
 * @returns true when every package and target built (or nothing needed building);
 *   false when the config is missing or invalid, the type check fails, or a compile fails
 */
export async function build(options: BuildOptions): Promise<boolean> {
  // Effective rootDirs are memoized for the length of one build; forget the last
  // build's answers so a watch rebuild sees files added since.
  clearResolvedRootDirs();

  const ctx = loadBuildContext(options);
  if (!ctx) return false;

  // In --npm mode, select publish targets and override outDirs to staging
  const isNpmBuild = !!options.npm;
  const npmStagingDir = isNpmBuild ? getPublishStagingDir() : undefined;
  let activeTargets: ResolvedTarget[];

  if (isNpmBuild) {
    const publishTargets = ctx.targets.filter(
      (t) => t.config.condition === 'publish' || t.config.imports === 'relative',
    );
    if (publishTargets.length === 0) {
      logger.warn('No publish targets found. Add targets with condition: "publish" or imports: "relative".');
      return true;
    }
    activeTargets = publishTargets;
    logger.info(`npm build → staging to ${npmStagingDir}`);
  } else {
    activeTargets = filterTargets(ctx.targets, options);
    if (activeTargets.length === 0) {
      logger.warn('No targets to build. Use --all, --target, or --condition to select targets.');
      return true;
    }
  }

  // Resolve short package names (e.g., "stdlib" → "@sharpee/stdlib")
  if (options.filter && options.filter.length > 0) {
    options.filter = resolvePackageFilters(options.filter, ctx.packages);
  }

  // Compute applicable packages (respects shouldSkipTarget and --filter)
  const filterNames = options.filter && options.filter.length > 0 ? options.filter : null;
  const applicablePackages = Array.from(ctx.packages.values()).filter(
    (pkg) =>
      (!filterNames || filterNames.includes(pkg.name)) &&
      activeTargets.some((t) => !shouldSkipTarget(pkg, t)),
  );
  const applicableNames = new Set(applicablePackages.map((p) => p.name));
  logger.info(`Building ${activeTargets.map((t) => t.name).join(', ')} across ${applicablePackages.length} package(s)`);

  // Type check if requested
  if (options.check) {
    if (!runTypeCheck(ctx.rootDir)) return false;
    logger.success('Type check passed');
  }

  // Clean if requested
  if (options.clean) {
    for (const target of activeTargets) {
      for (const pkg of ctx.packages.values()) {
        if (target.config.outDir) {
          const outDir = path.resolve(pkg.path, target.config.outDir);
          if (fs.existsSync(outDir)) {
            fs.rmSync(outDir, { recursive: true });
            logger.verbose(`Cleaned ${outDir}`, `${pkg.name}:${target.name}`);
          }
        }
      }
    }
  }

  // Cache setup
  const cacheDir = path.join(ctx.rootDir, '.tsf-cache');
  const useCache = !options.clean;
  // Track cache keys per package (across all targets, keyed as "pkg:target")
  const cacheKeys = new Map<string, string>();

  // Parallelism setup
  const maxParallel = options.parallel ?? os.cpus().length;

  // Build in dependency order
  let hasErrors = false;
  for (const level of ctx.buildOrder) {
    // Collect all work items for this level
    const workItems: Array<{ pkg: PackageInfo; target: ResolvedTarget }> = [];

    for (const pkgName of level) {
      if (!applicableNames.has(pkgName)) continue;
      const pkg = ctx.packages.get(pkgName)!;
      for (const target of activeTargets) {
        if (shouldSkipTarget(pkg, target)) {
          logger.verbose(`Skipping (not applicable)`, `${pkg.name}:${target.name}`);
          continue;
        }
        const override = loadPackageOverride(pkg.path);
        let targetConfig = target.config;
        if (override) {
          const merged = applyPackageOverride(targetConfig, override, target.name);
          if ('skip' in merged && merged.skip) {
            logger.verbose(`Skipping (per-package override)`, `${pkg.name}:${target.name}`);
            continue;
          }
          targetConfig = { ...target.config, ...merged };
        }

        let finalConfig = { ...targetConfig, imports: targetConfig.imports ?? 'preserve' };

        // In npm mode, compile with `preserve` so tsc keeps package specifiers
        // and skips rootDir widening; carry the configured publish-import style
        // (default 'relative' for back-compat) in `publishImports` for the
        // post-compile transform to honor.
        if (isNpmBuild && npmStagingDir) {
          const pkgStagingDir = path.join(npmStagingDir, pkg.name.replace(/^@/, ''));
          finalConfig = {
            ...finalConfig,
            outDir: pkgStagingDir,
            publishImports: targetConfig.imports ?? 'relative',
            imports: 'preserve',
          };
        }

        const resolvedTarget: ResolvedTarget = {
          name: target.name,
          config: finalConfig,
        };

        workItems.push({ pkg, target: resolvedTarget });
      }
    }

    // Execute work items with concurrency limit
    const results = await runWithConcurrency(maxParallel, workItems, (item) => {
      return buildPackageTarget(item.pkg, item.target, ctx, cacheDir, useCache, cacheKeys, npmStagingDir);
    });

    for (const result of results) {
      if (!result.success) hasErrors = true;
      if (result.cacheKey) {
        cacheKeys.set(result.id, result.cacheKey);
      }
    }
  }

  // In npm mode, generate clean package.json + copy assets to staging
  if (isNpmBuild && npmStagingDir && !hasErrors) {
    for (const pkg of applicablePackages) {
      const pkgStagingDir = path.join(npmStagingDir, pkg.name.replace(/^@/, ''));
      if (!fs.existsSync(pkgStagingDir)) continue; // wasn't built (cache hit or error)

      // Generate clean package.json (with workspace deps resolved to real versions)
      writePublishManifest(pkg, ctx.packages, pkgStagingDir);
      logger.verbose('Generated publish manifest', pkg.name);

      // Copy README, LICENSE if present
      for (const file of ['README.md', 'README', 'LICENSE', 'LICENSE.md']) {
        const src = path.join(pkg.path, file);
        if (fs.existsSync(src)) {
          fs.copyFileSync(src, path.join(pkgStagingDir, file));
        }
      }

      // Copy assets defined in package ts-forge.json
      const pkgOverride = loadPackageOverride(pkg.path);
      if (pkgOverride?.assets?.length) {
        for (const pattern of pkgOverride.assets) {
          const matches = globSync(pattern, { cwd: pkg.path, nodir: true });
          for (const match of matches) {
            const src = path.join(pkg.path, match);
            const dest = path.join(pkgStagingDir, match);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(src, dest);
          }
        }
        logger.verbose(`Copied assets (${pkgOverride.assets.join(', ')})`, pkg.name);
      }

      // Final pass: fix any relative imports that are broken in the staging layout
      // (e.g. ../../package.json that should be ../package.json after rootDir stripping)
      fixBrokenRelativeImports(pkgStagingDir, pkg.name);
    }
  }

  if (hasErrors) {
    logger.error('Build completed with errors');
  } else {
    logger.success(isNpmBuild ? `npm build complete → ${npmStagingDir}` : 'Build complete');
  }

  return !hasErrors;
}

/**
 * Type-checks the workspace found from the current directory, without emitting
 * (`tsf check`). The check runs TSF's own tsc, never the workspace's.
 *
 * @returns true when the type check passes; false when it reports errors,
 *   cannot be started, or no ts-forge.config.json is found
 */
export function check(): boolean {
  const configPath = findConfigFile(process.cwd());
  if (!configPath) {
    logger.error('No ts-forge.config.json found');
    return false;
  }

  const rootDir = path.dirname(configPath);
  const success = runTypeCheck(rootDir);
  if (success) {
    logger.success('Type check passed');
  }
  return success;
}

export function info(): void {
  const ctx = loadBuildContext({});
  if (!ctx) return;

  console.log('ts-forge Build Plan');
  console.log('===================\n');
  console.log(`Root: ${ctx.rootDir}`);
  console.log(`Packages: ${ctx.packages.size}`);
  console.log(`Targets: ${ctx.targets.map((t) => t.name).join(', ')}\n`);

  console.log('Build Order:');
  for (let i = 0; i < ctx.buildOrder.length; i++) {
    console.log(`  Level ${i}: ${ctx.buildOrder[i].join(', ')}`);
  }

  console.log('\nTargets:');
  for (const target of ctx.targets) {
    const cond = target.config.condition ? ` [condition: ${target.config.condition}]` : '';
    const module = target.config.module || target.config.format || 'default';
    const out = target.config.outDir || target.config.outFile || 'default';
    const applicableCount = Array.from(ctx.packages.values())
      .filter((pkg) => !shouldSkipTarget(pkg, target)).length;
    const countNote = applicableCount < ctx.packages.size ? ` (${applicableCount} packages)` : '';
    console.log(`  ${target.name}: ${module} → ${out}, imports=${target.config.imports}${cond}${countNote}`);
  }
}

export function loadBuildContextPublic(): BuildContext | null {
  return loadBuildContext({});
}

/**
 * Check if a target should be skipped for a given package.
 * Conditioned targets (e.g. condition="publish") only apply to packages
 * that match the condition semantics.
 */
export function shouldSkipTarget(pkg: PackageInfo, target: ResolvedTarget): boolean {
  if (!target.config.condition) return false;

  if (target.config.condition === 'publish') {
    const pkgJsonPath = path.join(pkg.path, 'package.json');
    try {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
      // Publish target requires publishConfig to indicate the package is published
      if (!pkgJson.publishConfig) return true;
    } catch {
      return true;
    }
  }

  return false;
}

function loadBuildContext(options: BuildOptions): BuildContext | null {
  const configPath = findConfigFile(process.cwd());
  if (!configPath) {
    logger.error('No ts-forge.config.json found. Run "ts-forge init" to create one.');
    return null;
  }

  const rootDir = path.dirname(configPath);
  const config = loadConfig(configPath);

  // Validate
  const errors = validateConfig(config);
  if (errors.length > 0) {
    for (const err of errors) logger.error(err);
    return null;
  }

  // Resolve targets
  const targets = resolveTargets(config);

  // Detect workspace and resolve packages
  const workspace = detectWorkspace(rootDir);
  const workspaceNames = workspace ? undefined : undefined; // Let resolvePackages figure it out
  const packages = resolvePackages(config, rootDir, workspaceNames);

  if (packages.size === 0) {
    logger.error('No packages found matching project globs');
    return null;
  }

  // Build dependency graph
  const buildOrder = getBuildOrder(packages);

  return { rootDir, config, packages, buildOrder, targets };
}

function filterTargets(targets: ResolvedTarget[], options: BuildOptions): ResolvedTarget[] {
  if (options.all) return targets;

  if (options.target && options.target.length > 0) {
    return targets.filter((t) => options.target!.includes(t.name));
  }

  if (options.condition && options.condition.length > 0) {
    return targets.filter(
      (t) => t.config.condition && options.condition!.includes(t.config.condition),
    );
  }

  // Default: only unconditional targets
  return targets.filter((t) => !t.config.condition);
}

interface BuildItemResult {
  id: string;
  success: boolean;
  cacheKey?: string;
}

async function buildPackageTarget(
  pkg: PackageInfo,
  resolvedTarget: ResolvedTarget,
  ctx: BuildContext,
  cacheDir: string,
  useCache: boolean,
  cacheKeys: Map<string, string>,
  npmStagingDir?: string,
): Promise<BuildItemResult> {
  const context = `${pkg.name}:${resolvedTarget.name}`;
  const id = `${pkg.name}:${resolvedTarget.name}`;

  // Collect dependency cache keys
  const depCacheKeys = new Map<string, string>();
  for (const dep of pkg.dependencies) {
    const depKey = cacheKeys.get(`${dep}:${resolvedTarget.name}`);
    if (depKey) depCacheKeys.set(dep, depKey);
  }

  // Check cache
  if (useCache) {
    const cachedKey = isCached(cacheDir, pkg, resolvedTarget, ctx.rootDir, depCacheKeys);
    if (cachedKey) {
      logger.info(`Cached, skipping`, context);
      return { id, success: true, cacheKey: cachedKey };
    }
  }

  const isBundle = resolvedTarget.config.imports === 'bundle';

  let result;
  if (isBundle) {
    // Bundle mode: bundler resolves and inlines workspace imports
    const bundle = getBundler(resolvedTarget.config.bundler);
    logger.info(`Bundling...`, context);
    result = await Promise.resolve(bundle(pkg, resolvedTarget, ctx.rootDir, ctx.packages));
  } else {
    // Transpile mode: compile then transform imports
    const compile = getCompiler(resolvedTarget.config.transpiler);
    logger.info(`Compiling...`, context);
    result = compile(pkg, resolvedTarget, ctx.rootDir, ctx.packages, npmStagingDir);
  }

  if (!result.success) {
    for (const diag of result.diagnostics) {
      logger.error(diag);
    }
    return { id, success: false };
  }

  // Transform imports (skip for bundle targets — bundler handles resolution)
  if (!isBundle) {
    // In npm mode, imports was masked to 'preserve' for tsc; the post-compile
    // transform now applies the configured publish-import style. `relative`
    // rewriting assumes the consumer hoists every `@scope/*` dependency flat
    // (so `../dep/index.js` resolves between siblings) — fragile for packages
    // with nested output files and/or deps that npm/pnpm nests under their own
    // node_modules. `preserve` keeps bare specifiers that Node resolves via the
    // normal node_modules walk-up regardless of layout. Precedence: per-package
    // `ts-forge.json` override, then the target's configured `imports`
    // (threaded as `publishImports`), defaulting to `relative` for back-compat.
    if (npmStagingDir) {
      const pkgOverride = loadPackageOverride(pkg.path)?.targets?.[resolvedTarget.name]?.imports;
      const publishImports = pkgOverride ?? resolvedTarget.config.publishImports ?? 'relative';
      if (publishImports !== 'preserve') {
        resolvedTarget = { ...resolvedTarget, config: { ...resolvedTarget.config, imports: 'relative' } };
      }
    }
    transformImports(pkg, resolvedTarget, ctx.packages);
    transformEsmExtensions(pkg, resolvedTarget);
    transformDeclarations(pkg, resolvedTarget, ctx.packages);
  }

  // Record in cache
  const newKey = computeCacheKey(pkg, resolvedTarget, ctx.rootDir, depCacheKeys);
  recordBuild(cacheDir, pkg, resolvedTarget, newKey, result.outputFiles);

  logger.success(`Done`, context);
  return { id, success: true, cacheKey: newKey };
}

/**
 * Run tasks with a concurrency limit.
 * Executes up to `limit` tasks in parallel using microtask scheduling.
 */
async function runWithConcurrency<T, R>(
  limit: number,
  items: T[],
  fn: (item: T) => R | Promise<R>,
): Promise<Awaited<R>[]> {
  if (items.length === 0) return [];

  const results: Awaited<R>[] = [];
  for (let i = 0; i < items.length; i += limit) {
    const chunk = items.slice(i, i + limit);
    const chunkResults = await Promise.all(
      chunk.map((item) => Promise.resolve(fn(item))),
    );
    results.push(...chunkResults);
  }
  return results;
}

/**
 * Build with watch mode — initial build then watch for changes and rebuild.
 */
export async function buildWatch(options: BuildOptions): Promise<void> {
  const ctx = loadBuildContext(options);
  if (!ctx) return;

  // Initial build
  logger.info('Running initial build...');
  await build(options);

  // Start watcher
  logger.info('Watching for changes...');

  const watcher = createWatcher(ctx.packages, ctx.buildOrder);

  watcher.on('rebuild', async (affectedPackages: string[]) => {
    logger.info(`Changes detected in: ${affectedPackages.join(', ')}`);

    // Rebuild affected packages using the same options (minus clean)
    const rebuildOptions = { ...options, clean: false };
    await build(rebuildOptions);
  });

  watcher.start();

  // Keep process alive
  process.on('SIGINT', () => {
    watcher.stop();
    logger.info('Watch mode stopped');
    process.exit(0);
  });
}

/** The TypeScript TSF depends on: its version and the tsc entry its manifest declares. */
interface OwnTypeScript {
  version: string;
  tscEntry: string;
}

/**
 * Finds TSF's own TypeScript through its package manifest, resolved from this
 * module, so the answer never depends on what the workspace being built has
 * installed (ADR-0004).
 *
 * @returns The package version and the absolute path of its tsc entry
 * @throws If the package cannot be resolved or declares no tsc entry
 */
function locateOwnTypeScript(): OwnTypeScript {
  const manifestPath = require.resolve('typescript/package.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  const tscBin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.tsc;
  if (typeof manifest.version !== 'string' || typeof tscBin !== 'string') {
    throw new Error(`${manifestPath} declares no version or no tsc entry`);
  }
  return { version: manifest.version, tscEntry: path.resolve(path.dirname(manifestPath), tscBin) };
}

/**
 * Says whether the workspace root's tsconfig.json sets `composite` in its own
 * compilerOptions, which is what selects build mode for the type check.
 *
 * @param rootDir - Workspace root
 * @returns true when the root tsconfig exists and sets `composite`
 * @throws If the root tsconfig exists and is not plain JSON
 */
function rootIsComposite(rootDir: string): boolean {
  const tsconfigPath = path.join(rootDir, 'tsconfig.json');
  if (!fs.existsSync(tsconfigPath)) return false;
  let rootTsconfig: { compilerOptions?: { composite?: unknown } };
  try {
    rootTsconfig = JSON.parse(fs.readFileSync(tsconfigPath, 'utf-8'));
  } catch (err) {
    throw new Error(`${tsconfigPath} is not plain JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  return !!rootTsconfig?.compilerOptions?.composite;
}

/**
 * Type-checks the workspace with TSF's own tsc, run by the Node that is running
 * TSF, with the workspace root as its working directory. It runs `tsc -b --noEmit`
 * when the root tsconfig is composite and `tsc --noEmit` otherwise, and writes
 * tsc's own output straight to the terminal.
 *
 * @param rootDir - Workspace root (the directory of ts-forge.config.json)
 * @returns true when tsc exits 0; false when it reports errors or cannot be
 *   started, in which case the reason is logged
 */
function runTypeCheck(rootDir: string): boolean {
  let ownTypeScript: OwnTypeScript;
  let buildMode: boolean;
  try {
    ownTypeScript = locateOwnTypeScript();
    buildMode = rootIsComposite(rootDir);
  } catch (err) {
    logger.error(`Type check could not start: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }

  logger.info(`Running type check (TypeScript ${ownTypeScript.version})...`);
  const args = [ownTypeScript.tscEntry, ...(buildMode ? ['-b'] : []), '--noEmit'];
  const result = spawnSync(process.execPath, args, { cwd: rootDir, stdio: 'inherit' });
  if (result.error) {
    logger.error(`Type check could not start: ${result.error.message}`);
    return false;
  }
  return result.status === 0;
}
