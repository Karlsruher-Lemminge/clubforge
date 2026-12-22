#!/usr/bin/env bash
# Sandbox-Versuch des Plugin-Systems (ADR 0004) in Chromium, Firefox und WebKit, ohne clubforge-Stack.
# Aufruf: e2e/plugin-sandbox/run.sh [Playwright-Argumente]. Das Image baut `docker compose build e2e` bzw. e2e/Dockerfile.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
exec docker run --rm --ipc=host -e CF_REPO=/repo -e NODE_NO_WARNINGS=1 -v "$ROOT:/repo:ro" -v "$ROOT/e2e/plugin-sandbox:/e2e/plugin-sandbox:ro" \
  "${CF_E2E_IMAGE:-clubforge-e2e:dev}" npx playwright test -c plugin-sandbox/playwright.config.ts "$@"
