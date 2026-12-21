/**
 * @fileoverview Output-layout repair shared by the compile adapters and the orchestrator
 * @module tsf/compilers/output-layout
 *
 * Purpose: puts a package's emitted files where TSF's output model expects them
 * and answers where a package's entry point lands in its output directory.
 *
 * Public interface:
 * - `flattenWidenedOutput(outDir, workspaceRoot, pkg, context)`: moves a package's
 *   own files to the outDir root after a compile whose rootDir was widened.
 * - `fixBrokenRelativeImports(outDir, context)`: repoints emitted relative
 *   specifiers whose target does not exist.
 * - `getOutputEntryPoint(pkg, api?)`: the entry point relative to the output directory.
 * - `getTransitiveDeps(pkgName, workspacePackages)`: every workspace package
 *   reachable from a package.
 *
 * Owner context: build tooling / compiler orchestration. Nothing here calls a
 * compiler; `getOutputEntryPoint` reads the effective rootDir through
 * `resolveRootDir()` (ADR-0003).
 */

import * as fs from 'fs';
import * as path from 'path';
import type { API } from 'typescript/sync';
import type { PackageInfo } from '../types';
import * as logger from '../utils/logger';
import { resolveRootDir } from '../utils/tsconfig';

/**
 * When rootDir is widened to workspace root, tsc outputs files in a nested
 * structure: outDir/packages/app/src/index.js instead of outDir/index.js.
 * This function moves the package's own files to outDir root and removes
 * the nested directories (including duplicated dependency source output).
 *
 * @param outDir - Absolute output directory the compiler emitted into
 * @param workspaceRoot - Workspace root the rootDir was widened to
 * @param pkg - The package whose own output is kept
 * @param context - Log context (`package:target`)
 */
export function flattenWidenedOutput(
  outDir: string,
  workspaceRoot: string,
  pkg: PackageInfo,
  context: string,
): void {
  // The package's source dir relative to workspace root determines the nesting
  // e.g. if workspace root is /repo and package src is /repo/packages/app/src,
  // then tsc outputs to outDir/packages/app/src/
  const pkgSrcDir = path.resolve(pkg.path, 'src'); // conventional source dir
  const relFromRoot = path.relative(workspaceRoot, pkgSrcDir);
  const nestedDir = path.join(outDir, relFromRoot);

  if (!fs.existsSync(nestedDir)) {
    // Try with just the package path (if rootDir was the package dir, not src)
    const relPkg = path.relative(workspaceRoot, pkg.path);
    const nestedPkgDir = path.join(outDir, relPkg);
    if (!fs.existsSync(nestedPkgDir)) return;
    // Package-level nesting without src subdir — nothing to flatten
    return;
  }

  // Move all files from nested location to outDir root
  copyDirRecursive(nestedDir, outDir);

  // Fix relative imports that reference the pre-flattened structure.
  // After flattening, paths like "../src/index.js" should become "../index.js"
  // because the "src/" nesting no longer exists in the output.
  fixBrokenRelativeImports(outDir, context);

  // Remove the top-level nested directory (e.g., outDir/packages/)
  const topNested = path.join(outDir, relFromRoot.split(path.sep)[0]);
  if (fs.existsSync(topNested) && topNested !== outDir) {
    fs.rmSync(topNested, { recursive: true });
    logger.verbose(`Flattened output from ${relFromRoot}/ to outDir root`, context);
  }
}

/**
 * After compilation, tsc may emit relative paths in .d.ts/.js files that
 * reference directories (like "src/") that don't exist in the output because
 * rootDir stripping removed them. For each relative import, resolve the target
 * path — if it doesn't exist, try removing each intermediate directory segment
 * until a valid target is found.
 *
 * e.g. from "../src/index" where ../src/index.d.ts doesn't exist
 *      but  ../index.d.ts does → rewrite to "../index"
 *
 * @param outDir - Absolute output directory whose `.js` and `.d.ts` files are repaired in place
 * @param context - Log context (`package:target`)
 */
export function fixBrokenRelativeImports(outDir: string, context: string): void {
  const files: string[] = [];
  collectFilesRecursive(outDir, files, ['.js', '.d.ts']);

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf-8');
    const lines = content.split('\n');
    let changed = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Extract specifiers from: from "...", require("..."), import("...")
      // Walk the string character by character to find quoted specifiers after keywords
      for (const keyword of ['from ', 'require(', 'import(']) {
        let pos = line.indexOf(keyword);
        while (pos !== -1) {
          const afterKeyword = pos + keyword.length;
          const quote = line[afterKeyword];
          if (quote === '"' || quote === "'") {
            const end = line.indexOf(quote, afterKeyword + 1);
            if (end !== -1) {
              const specifier = line.substring(afterKeyword + 1, end);
              if (specifier.startsWith('./') || specifier.startsWith('../')) {
                const fixed = fixSpecifierIfBroken(file, specifier);
                if (fixed && fixed !== specifier) {
                  lines[i] = lines[i].substring(0, afterKeyword + 1) + fixed + lines[i].substring(end);
                  changed = true;
                  logger.verbose(`Fixed broken import: "${specifier}" → "${fixed}"`, context);
                }
              }
            }
          }
          pos = line.indexOf(keyword, pos + 1);
        }
      }
    }

    if (changed) {
      fs.writeFileSync(file, lines.join('\n'), 'utf-8');
    }
  }
}

/**
 * Given a specifier (e.g. "../src/index") relative to a file, check if the
 * target exists. If not, try removing each intermediate path segment one at
 * a time until a valid file is found.
 */
function fixSpecifierIfBroken(fromFile: string, specifier: string): string | null {
  const dir = path.dirname(fromFile);
  const extensions = ['.d.ts', '.js', '.ts', ''];

  // Check if the specifier already resolves
  const resolved = path.resolve(dir, specifier);
  for (const ext of extensions) {
    if (fs.existsSync(resolved + ext)) return null; // already valid
  }

  // Try removing each intermediate segment between the leading ../ parts and the filename
  const parts = specifier.split('/');

  // Find where the relative prefix ends (../ or ./)
  let prefixEnd = 0;
  while (prefixEnd < parts.length && (parts[prefixEnd] === '..' || parts[prefixEnd] === '.')) {
    prefixEnd++;
  }

  const prefix = parts.slice(0, prefixEnd);
  const rest = parts.slice(prefixEnd); // e.g. ["src", "index"]

  // Try removing each segment from rest
  for (let skip = 0; skip < rest.length - 1; skip++) {
    const candidate = [...prefix, ...rest.slice(0, skip), ...rest.slice(skip + 1)].join('/');
    const candidateResolved = path.resolve(dir, candidate);
    for (const ext of extensions) {
      if (fs.existsSync(candidateResolved + ext)) return candidate;
    }
  }

  // Try reducing ../ depth (rootDir stripping removes a directory level,
  // so ../../foo.json should become ../foo.json)
  const dotdotCount = prefix.filter((p) => p === '..').length;
  if (dotdotCount > 0) {
    for (let reduce = 1; reduce <= dotdotCount; reduce++) {
      const reducedPrefix = prefix.slice(reduce);
      if (reducedPrefix.length === 0) reducedPrefix.push('.'); // all ../ removed → current dir
      const candidate = [...reducedPrefix, ...rest].join('/');
      const candidateResolved = path.resolve(dir, candidate);
      for (const ext of extensions) {
        if (fs.existsSync(candidateResolved + ext)) return candidate;
      }
    }
  }

  return null;
}

function collectFilesRecursive(dir: string, files: string[], extensions: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(fullPath, files, extensions);
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      files.push(fullPath);
    }
  }
}

/**
 * Get the output-relative entry point for a package.
 * tsc strips rootDir, so src/index.ts with rootDir=src becomes index.js.
 *
 * @param pkg - Package whose entry point is mapped
 * @param api - An open TypeScript API instance to read the tsconfig with; one is
 *   opened and closed for the call when omitted and the answer is not memoized
 * @returns The entry point relative to the output directory, with a `.js` extension
 */
export function getOutputEntryPoint(pkg: PackageInfo, api?: API): string {
  // Package-relative effective rootDir ('' when it is the package root itself).
  const rootDir = path.relative(pkg.path, resolveRootDir(pkg.tsconfig, api)).split(path.sep).join('/');

  let entry = pkg.entryPoint;
  const rootDirPrefix = rootDir.replace(/\/$/, '') + '/';
  if (entry.startsWith(rootDirPrefix)) {
    entry = entry.slice(rootDirPrefix.length);
  } else if (entry === rootDir) {
    entry = '';
  }

  return entry.replace(/\.tsx?$/, '.js');
}

/**
 * Collects every workspace package reachable from a package through its
 * dependencies, direct and indirect.
 *
 * @param pkgName - Name of the package to start from (not included in the result)
 * @param workspacePackages - All workspace packages, keyed by name
 * @returns Names of the reachable dependencies; names absent from the map are kept
 */
export function getTransitiveDeps(
  pkgName: string,
  workspacePackages: Map<string, PackageInfo>,
): Set<string> {
  const result = new Set<string>();
  const queue = [...(workspacePackages.get(pkgName)?.dependencies ?? [])];
  while (queue.length > 0) {
    const dep = queue.pop()!;
    if (result.has(dep)) continue;
    result.add(dep);
    const depPkg = workspacePackages.get(dep);
    if (depPkg) {
      queue.push(...depPkg.dependencies);
    }
  }
  return result;
}

function copyDirRecursive(src: string, dest: string): void {
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      copyDirRecursive(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}
