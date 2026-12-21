/**
 * @fileoverview GitHub Actions workflow generator
 * @module tsf/cli/gh-action
 *
 * Generates `.github/workflows/tsf.yml` with:
 * - Auto-detected package manager (pnpm, npm, yarn)
 * - Node.js version matrix
 * - Build and test steps
 * - Proper caching configuration
 *
 * @example
 * ```bash
 * tsf gh-action    # Generate workflow file
 * ```
 */

import * as fs from 'fs';
import * as path from 'path';
import { detectWorkspace } from '../resolver/workspace';
import * as logger from '../utils/logger';

/**
 * Node.js major versions the generated workflow builds on: every release line
 * at or above TSF's floor (`engines.node` in package.json, 22.12) that Node
 * still supports. No entry may be below the floor.
 */
export const NODE_VERSION_MATRIX: readonly number[] = [22, 24, 26];

/**
 * Generates a GitHub Actions workflow file for TSF builds.
 * Detects package manager and creates appropriate install/build commands,
 * with a Node.js matrix of `NODE_VERSION_MATRIX`. An existing workflow file
 * is left as it is, with a warning.
 *
 * @param rootDir - Directory to write `.github/workflows/tsf.yml` under; defaults to the current directory
 */
export function generateGitHubAction(rootDir?: string): void {
  const dir = rootDir || process.cwd();
  const outDir = path.join(dir, '.github', 'workflows');
  const outPath = path.join(outDir, 'tsf.yml');

  if (fs.existsSync(outPath)) {
    logger.warn('.github/workflows/tsf.yml already exists');
    return;
  }

  const workspace = detectWorkspace(dir);
  const pm = workspace?.type === 'pnpm' ? 'pnpm' : workspace?.type === 'yarn' ? 'yarn' : 'npm';

  const installCmd = pm === 'pnpm' ? 'pnpm install --frozen-lockfile' :
                     pm === 'yarn' ? 'yarn install --frozen-lockfile' :
                     'npm ci';

  const setupPnpm = pm === 'pnpm' ? `
      - name: Setup pnpm
        uses: pnpm/action-setup@v4
` : '';

  const yaml = `name: TSF Build

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

jobs:
  build:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node-version: [${NODE_VERSION_MATRIX.join(', ')}]

    steps:
      - name: Checkout
        uses: actions/checkout@v4
${setupPnpm}
      - name: Setup Node.js \${{ matrix.node-version }}
        uses: actions/setup-node@v4
        with:
          node-version: \${{ matrix.node-version }}
          cache: '${pm}'

      - name: Install dependencies
        run: ${installCmd}

      - name: Type check
        run: npx tsf check

      - name: Build
        run: npx tsf build --all

      - name: Validate outputs
        run: npx tsf validate
`;

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, yaml, 'utf-8');
  logger.success(`Created ${outPath}`);
}
