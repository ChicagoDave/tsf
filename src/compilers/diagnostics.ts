/**
 * @fileoverview Diagnostic collection and formatting for programs built through the TypeScript API
 * @module tsf/compilers/diagnostics
 *
 * Purpose: gathers every diagnostic a TypeScript program reports and turns one
 * into the line TSF prints. The API has no single "all diagnostics" call, and it
 * reports an options error from two of its per-kind calls, so the adapters share
 * one deduplicated union instead of each building its own.
 *
 * Public interface:
 * - `collectDiagnostics(program, declarations, emitDiagnostics)`
 * - `formatDiagnostic(diagnostic, relativeTo)`
 *
 * Owner context: build tooling / compiler orchestration (tsc adapter and the
 * esbuild adapter's declaration pass).
 */

import * as path from 'path';
import { flattenDiagnosticMessage, sortAndDeduplicateDiagnostics } from 'typescript/sync';
import type { Diagnostic, Program } from 'typescript/sync';

/**
 * Gathers a program's config, option, global, syntactic and semantic
 * diagnostics, its declaration diagnostics when declarations are emitted, and
 * the diagnostics an emit returned, sorted and without duplicates.
 *
 * @param program - The program that was (or is about to be) emitted
 * @param declarations - Whether declaration files are being emitted
 * @param emitDiagnostics - Diagnostics returned by `program.emit()`
 * @returns Every distinct diagnostic, in the compiler's sort order
 */
export function collectDiagnostics(
  program: Program,
  declarations: boolean,
  emitDiagnostics: readonly Diagnostic[],
): Diagnostic[] {
  return sortAndDeduplicateDiagnostics([
    ...program.getConfigFileParsingDiagnostics(),
    ...program.getProgramDiagnostics(),
    ...program.getGlobalDiagnostics(),
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics(),
    ...(declarations ? program.getDeclarationDiagnostics() : []),
    ...emitDiagnostics,
  ]);
}

/**
 * Formats a diagnostic as `file(line,col): error TSnnnn: message`, with a
 * one-based position and the file path relative to a directory. A diagnostic
 * without a file is returned as its bare message.
 *
 * @param diagnostic - Diagnostic to format
 * @param relativeTo - Directory the file path is shown relative to
 * @returns The formatted line
 */
export function formatDiagnostic(diagnostic: Diagnostic, relativeTo: string): string {
  const message = flattenDiagnosticMessage(diagnostic, '\n');
  if (diagnostic.fileName && diagnostic.startPosition) {
    const { line, character } = diagnostic.startPosition;
    const fileName = path.relative(relativeTo, diagnostic.fileName);
    return `${fileName}(${line + 1},${character + 1}): error ${diagnostic.code ? 'TS' + diagnostic.code : ''}: ${message}`;
  }
  return message;
}
