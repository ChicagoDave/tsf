#!/usr/bin/env node
/**
 * @fileoverview Compares two build output trees file by file
 *
 * Purpose: show whether a build made by one TSF (the candidate) wrote the same
 * files as a build made by another (the baseline). Every file is sorted into
 * one kind: identical, differing only in a known way, or differing otherwise.
 * The files that differ otherwise are listed one by one, so each can be read.
 *
 * Usage (run by hand; vitest does not collect this file):
 *   node tests/packaged-install/compare-output-trees.cjs <baseline-dir> <candidate-dir>
 *
 * Known ways a file may differ (counted, not listed):
 *   - declaration quote style: a declaration file (`.d.ts`, `.d.mts`, `.d.cts`)
 *     whose two versions are equal once every `'` is read as `"`
 *   - empty sourceRoot dropped: a source map whose two versions are equal
 *     except that the baseline has `"sourceRoot": ""` and the candidate has no
 *     `sourceRoot`
 *   - mappings: a source map whose two versions are equal except for
 *     `mappings` (an empty `sourceRoot` dropped by the candidate is ignored)
 *
 * Output: the two file counts, a table with one row per kind of file, then
 * the files present on one side only and the files that differ otherwise.
 * Exit status 0 when both trees hold the same files and every JavaScript
 * file (`.js`, `.mjs`, `.cjs`) is identical; 1 when a JavaScript file differs
 * or a file is present on one side only; 2 when an argument is missing or is
 * not a directory. A declaration or source map that differs otherwise is
 * listed and does not change the exit status: it is for a person to read.
 *
 * What it writes: nothing. It only reads the two trees.
 *
 * Public interface: `compareTrees(baselineDir, candidateDir)` and
 * `formatReport(report)`, used by `tests/compare-output-trees.test.ts`.
 *
 * Owner context: release verification for TSF 2.0.0 (ADR-0004).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { isDeepStrictEqual } = require('util');

/** The kinds a file present in both trees is sorted into, in column order. */
const KINDS = ['identical', 'quoteStyle', 'emptySourceRoot', 'mappings', 'other'];

const KIND_HEADINGS = {
  identical: 'Identical',
  quoteStyle: 'Quote style only',
  emptySourceRoot: 'Empty sourceRoot dropped only',
  mappings: 'Mappings differ',
  other: 'Differ otherwise',
};

/** File groups, first match wins, so `.d.ts.map` is tested before `.map`. */
const FILE_GROUPS = [
  { name: 'declaration maps', test: (file) => /\.d\.[cm]?ts\.map$/.test(file) },
  { name: 'JavaScript maps', test: (file) => /\.[cm]?js\.map$/.test(file) },
  { name: 'declarations', test: (file) => /\.d\.[cm]?ts$/.test(file) },
  { name: 'JavaScript', test: (file) => /\.[cm]?js$/.test(file) },
  { name: 'other files', test: () => true },
];

/**
 * Lists every file under a directory as a path relative to it.
 *
 * @param {string} root - the directory to walk
 * @returns {string[]} relative paths with `/` separators, sorted
 */
function listFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else files.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return files.sort();
}

/** The name of the file group a relative path belongs to. */
function groupOf(file) {
  return FILE_GROUPS.find((group) => group.test(file)).name;
}

/**
 * Sorts two differing source maps into a known kind, or `other`.
 *
 * @param {Buffer} baseline - the baseline map's bytes
 * @param {Buffer} candidate - the candidate map's bytes
 * @returns {'emptySourceRoot'|'mappings'|'other'}
 */
function classifySourceMaps(baseline, candidate) {
  let before;
  let after;
  try {
    before = JSON.parse(baseline.toString('utf-8'));
    after = JSON.parse(candidate.toString('utf-8'));
  } catch {
    return 'other';
  }
  const droppedEmptyRoot = before.sourceRoot === '' && !('sourceRoot' in after);
  if (droppedEmptyRoot) delete before.sourceRoot;
  if (isDeepStrictEqual(before, after)) return droppedEmptyRoot ? 'emptySourceRoot' : 'other';

  const { mappings: mappingsBefore, ...restBefore } = before;
  const { mappings: mappingsAfter, ...restAfter } = after;
  const onlyMappingsDiffer = mappingsBefore !== mappingsAfter && isDeepStrictEqual(restBefore, restAfter);
  return onlyMappingsDiffer ? 'mappings' : 'other';
}

/**
 * Sorts one file present in both trees into a kind.
 *
 * @param {string} file - the relative path, used only for its extension
 * @param {Buffer} baseline - the baseline file's bytes
 * @param {Buffer} candidate - the candidate file's bytes
 * @returns {string} one of KINDS
 */
function classify(file, baseline, candidate) {
  if (baseline.equals(candidate)) return 'identical';
  const group = groupOf(file);
  if (group === 'declarations') {
    const sameButQuotes =
      baseline.toString('utf-8').replaceAll("'", '"') === candidate.toString('utf-8').replaceAll("'", '"');
    return sameButQuotes ? 'quoteStyle' : 'other';
  }
  if (group === 'declaration maps' || group === 'JavaScript maps') {
    return classifySourceMaps(baseline, candidate);
  }
  return 'other';
}

/**
 * Compares two output trees file by file.
 *
 * @param {string} baselineDir - the tree the candidate is measured against
 * @param {string} candidateDir - the tree under test
 * @returns {{
 *   baselineDir: string, candidateDir: string,
 *   baselineFiles: number, candidateFiles: number,
 *   groups: Record<string, Record<string, number>>,
 *   onlyInBaseline: string[], onlyInCandidate: string[],
 *   other: string[], javascriptDiffering: string[], same: boolean
 * }} the counts per file group and kind, the files on one side only, the
 *   files that differ otherwise, the JavaScript files that differ, and `same`:
 *   true when both trees hold the same files and no JavaScript file differs
 * @throws {Error} when either argument is not an existing directory
 */
function compareTrees(baselineDir, candidateDir) {
  for (const dir of [baselineDir, candidateDir]) {
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`Not a directory: ${dir}`);
    }
  }

  const baselineFiles = listFiles(baselineDir);
  const candidateFiles = listFiles(candidateDir);
  const inCandidate = new Set(candidateFiles);
  const inBaseline = new Set(baselineFiles);

  const groups = {};
  for (const group of FILE_GROUPS) {
    groups[group.name] = Object.fromEntries(KINDS.map((kind) => [kind, 0]));
  }
  const other = [];
  const javascriptDiffering = [];

  for (const file of baselineFiles) {
    if (!inCandidate.has(file)) continue;
    const kind = classify(
      file,
      fs.readFileSync(path.join(baselineDir, file)),
      fs.readFileSync(path.join(candidateDir, file)),
    );
    const group = groupOf(file);
    groups[group][kind] += 1;
    if (kind === 'other') other.push(file);
    if (group === 'JavaScript' && kind !== 'identical') javascriptDiffering.push(file);
  }

  const onlyInBaseline = baselineFiles.filter((file) => !inCandidate.has(file));
  const onlyInCandidate = candidateFiles.filter((file) => !inBaseline.has(file));

  return {
    baselineDir,
    candidateDir,
    baselineFiles: baselineFiles.length,
    candidateFiles: candidateFiles.length,
    groups,
    onlyInBaseline,
    onlyInCandidate,
    other,
    javascriptDiffering,
    same: javascriptDiffering.length === 0 && onlyInBaseline.length === 0 && onlyInCandidate.length === 0,
  };
}

/**
 * Renders a report from `compareTrees` as text.
 *
 * @param {ReturnType<typeof compareTrees>} report - the report to render
 * @returns {string} the counts, the table, and each list that is not empty
 */
function formatReport(report) {
  const lines = [
    `Baseline:  ${report.baselineDir} (${report.baselineFiles} files)`,
    `Candidate: ${report.candidateDir} (${report.candidateFiles} files)`,
    '',
    `| Kind of file | Files | ${KINDS.map((kind) => KIND_HEADINGS[kind]).join(' | ')} |`,
    `| --- | --- | ${KINDS.map(() => '---').join(' | ')} |`,
  ];
  for (const [name, counts] of Object.entries(report.groups)) {
    const total = KINDS.reduce((sum, kind) => sum + counts[kind], 0);
    if (total === 0) continue;
    lines.push(`| ${name} | ${total} | ${KINDS.map((kind) => counts[kind]).join(' | ')} |`);
  }
  const list = (title, files) => {
    lines.push('', `${title}: ${files.length}`);
    for (const file of files) lines.push(`  ${file}`);
  };
  list('Only in baseline', report.onlyInBaseline);
  list('Only in candidate', report.onlyInCandidate);
  list('Differ otherwise', report.other);
  lines.push('', `JavaScript files that differ: ${report.javascriptDiffering.length}`);
  lines.push(report.same ? 'Result: same files, JavaScript identical' : 'Result: the trees do not match');
  return lines.join('\n');
}

module.exports = { compareTrees, formatReport };

if (require.main === module) {
  const [baselineDir, candidateDir] = process.argv.slice(2);
  let report;
  try {
    report = compareTrees(baselineDir, candidateDir);
  } catch (error) {
    console.error(error.message);
    console.error('Usage: node tests/packaged-install/compare-output-trees.cjs <baseline-dir> <candidate-dir>');
    process.exit(2);
  }
  console.log(formatReport(report));
  process.exit(report.same ? 0 : 1);
}
