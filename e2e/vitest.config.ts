import { defineConfig } from 'vitest/config'

// E2E Make в реальном Chromium (playwright из node_modules). Запуск: `npm run e2e:make`.
// Requires the built node_modules/@sislexa/core-ui/web; global setup installs Chromium if missing.
//
// Browser suites are switched off for now (owner decision, 2026-12-09): no gate, `test:files` run or
// `e2e:*` script starts a browser. This one switch covers every entry point because all of them use
// this config; `VC_BROWSER_TESTS=1` runs the suites as before.
export const browserTestsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.VC_BROWSER_TESTS === '1'
const enabled = browserTestsEnabled()

export default defineConfig({
  test: { exclude: ['**/node_modules/**', '**/.stand/**'],
    globalSetup: enabled ? ['./scripts/ensure-playwright-browser.mjs'] : [],
    include: enabled ? ['e2e/**/*.e2e.test.ts'] : [],
    passWithNoTests: !enabled,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // Несколько переходов UI → REST → Chromium не обязаны уложиться в 1 с
    // на занятой машине; poll остаётся ограниченным и завершается по условию.
    expect: { poll: { timeout: 10_000 } },
    fileParallelism: false,
    environment: 'node'
  }
})
