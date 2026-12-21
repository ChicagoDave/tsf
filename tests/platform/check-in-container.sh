#!/usr/bin/env bash
#
# check-in-container.sh: run TSF's release steps inside an official Node image.
#
# Purpose: show on a given Node version and Linux platform what
#   .github/workflows/publish.yml will see: pnpm 10, a frozen install, the
#   build and the full vitest run, with the built CLI's version command run
#   between the build and the tests. It is how the Node floor (engines.node
#   >=22.12.0) is checked on a Node other than the developer's own. The CLI
#   runs before the tests because below the floor the test runner fails to
#   start for its own reasons, which would hide what TSF itself does there.
#
# Usage:
#   bash tests/platform/check-in-container.sh <image> [platform]
#     image     an official Node image tag, e.g. node:22.12.0, node:22.11.0, node:24
#     platform  a Docker platform; default linux/amd64 (what ubuntu-latest runs)
#
# What it pulls: the named image from Docker Hub when it is not already local;
#   inside the container, pnpm 10 and TSF's dependencies from the npm registry
#   (including TypeScript 7's native binary for the container's platform).
#
# What it writes: nothing in the repository. The working tree (files git
#   tracks, plus untracked files git does not ignore, without node_modules and
#   dist) is streamed into /work in a container that is removed on exit.
#
# Output: one "STEP <name>: exit <code>" line per step, then one line
#   "RESULT <image> <platform>: PASS" or "RESULT <image> <platform>: FAIL at <step>".
#   The run stops at the first failing step.
#
# Exit status: 0 on PASS, 1 on FAIL, 2 when the arguments or Docker are unusable.
#
# Owner context: release verification. Run by hand with the owner's permission
#   to pull images; not collected by vitest.

set -euo pipefail

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: bash tests/platform/check-in-container.sh <image> [platform]" >&2
  exit 2
fi

IMAGE="$1"
PLATFORM="${2:-linux/amd64}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running or not installed" >&2
  exit 2
fi

FILE_LIST="$(mktemp)"
trap 'rm -f "$FILE_LIST"' EXIT

cd "$REPO_ROOT"

# Tracked files plus untracked files git does not ignore, minus anything that
# no longer exists in the working tree and anything under node_modules or dist.
while IFS= read -r -d '' file; do
  case "/$file" in
    */node_modules/*|*/dist/*) continue ;;
  esac
  if [ -f "$file" ]; then
    printf '%s\0' "$file" >> "$FILE_LIST"
  fi
done < <(git ls-files -z --cached --others --exclude-standard)

if [ ! -s "$FILE_LIST" ]; then
  echo "No files to copy from $REPO_ROOT" >&2
  exit 2
fi

# The steps run inside the container. Each prints its exit code; the first
# failure prints the RESULT line and ends the run.
read -r -d '' CONTAINER_STEPS <<'STEPS' || true
set -u
run_step() {
  local name="$1"
  shift
  echo "--- $name: $*"
  "$@"
  local code=$?
  echo "STEP $name: exit $code"
  if [ "$code" -ne 0 ]; then
    echo "RESULT $CHECK_LABEL: FAIL at $name"
    exit 1
  fi
}
mkdir -p /work
cd /work || exit 2
run_step unpack tar -xf - --warning=no-unknown-keyword
run_step node-version node --version
run_step machine uname -m
run_step pnpm npm install --global --no-fund --no-audit pnpm@10
run_step install pnpm install --frozen-lockfile
run_step native-compiler sh -c 'ls node_modules/.pnpm | grep "^@typescript+typescript-"'
run_step build pnpm build
run_step cli-version node dist/cli/index.js --version
run_step test pnpm exec vitest run
echo "RESULT $CHECK_LABEL: PASS"
STEPS

# COPYFILE_DISABLE keeps macOS tar from adding AppleDouble (._name) entries.
COPYFILE_DISABLE=1 tar --null -T "$FILE_LIST" -cf - \
  | docker run --rm -i --platform "$PLATFORM" \
      -e "CHECK_LABEL=$IMAGE $PLATFORM" -e CI=true \
      "$IMAGE" bash -c "$CONTAINER_STEPS"
