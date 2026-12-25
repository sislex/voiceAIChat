# voiceAIChat agent instructions

The product is **sislexa**. This repository is its Core service. Read this file
at the start of every session; load package instructions and `docs/kb/` only when
the task needs them. Keep this file small.

## Start every task

1. Run `git status --short --branch` and `git fetch origin`.
2. If a clean `main` only trails `origin/main`, fast-forward it. With local
   changes, diverged history, or another branch, preserve existing work and
   continue in an isolated branch or worktree when safe. Report the state; ask
   only when ownership or a safe continuation is unclear. Read-only inspection
   may use `origin/main` when the checkout is stale.
3. Before code research, run `npm run kb:context -- "<task>"` and open only the
   returned topics and relevant package `AGENTS.md` files.

After required checks pass, commit and push completed task changes without a
separate permission request. Use a reviewed PR for `main` unless the user asks
for a direct push. Keep unrelated changes out of the commit.

## Repository ownership

| Path | Package | Responsibility |
|---|---|---|
| `packages/shared` | `@voicechat/shared` | REST/WS contracts, types, pure logic ([instructions](packages/shared/AGENTS.md)) |
| `packages/component-runtime` | `@sislexa/component-runtime` | Component tokens, grants, compatibility and managed configuration ([instructions](packages/component-runtime/AGENTS.md)) |
| `apps/server` | `@voicechat/server` | Fastify Core, persistence and orchestration ([instructions](apps/server/AGENTS.md)) |

Product apps, Core UI, UI libraries, SDK, Identity, Billing, LLM Runner, Agent
and Desktop are versioned dependencies owned by separate repositories. Their
implementation and internal tests do not belong here. Core keeps public contract,
authorization, transport and browser integration checks. See
[repository ownership](docs/kb/architecture.md#tool-repository-ownership),
[Core UI distribution](docs/kb/clients.md#core-ui-distribution) and
[test ownership](docs/kb/testing-operations.md#core-ui-test-ownership).

## Commands

```bash
npm install                  # Core workspaces only; pinned owner archives install from the `vendor` release URL
npm run vendor:fetch         # put pinned archives into vendor/ for pin/provenance tools (never commit *.tgz)
npm run dev:web              # Core :8787 and published UI proxy :5273
npm run gate:task -- --base <sha> # development feedback; full validation remains at promotion
node scripts/dev-stand.mjs --help # attach a working copy to a managed stand without a release
npm run gate:quick -- --base <sha> # task typecheck/build and affected tests
npm run test:files -- <files> # rerun failed repository-relative test files
npm run gate:fast            # changed worktree since HEAD; use during a step
npm run gate                 # branch diff from origin/main; use before commit/PR
npm run gate:app -- core     # complete Core application gate
npm run gate:all             # complete Core checks and consumer integration
npm run gate:release         # Core + performance + owner system acceptance
npm run test:coverage        # shared/server coverage ratchet
npm run docker               # compose stack at http://localhost:8787
npm run kb:check             # report stale knowledge topics
```

The user owns the development server. Do not leave a process on port `8787`;
when execution is necessary, ask the user or use another port such as `8799`.

## Required gate

A task is complete after its **quick gate** passes: typecheck and build of the changed
applications plus the tests of the changed files and of the code they touch
(`npm run gate:quick -- --base <sha>`; `test:files -- <files>` reruns failed test files first).
The **full gate** (`npm run gate` / `gate:all`) runs in the background on fresh `main` and in the
release regression; a failure there becomes a priority fix task. Add tests in the same step as the
implementation. Unknown root/config/lock changes make the quick gate a full gate (a root
`package.json` edit limited to `scripts` does not). If the gate fails only in tests your diff does
not touch, rerun those files once with `test:files`; if they still fail, run them on `origin/dev`.
When they fail there too or are flaky, do not rerun the gate again: finish and report the files and
evidence as a pre-existing failure. Trust the
command exit code, not filtered output. Plan: [delivery-fast-gate](docs/plans/delivery-fast-gate.md);
details: [testing conventions](docs/kb/conventions.md) and
[testing operations](docs/kb/testing-operations.md#development-gate-npm-run-gatefast).

## Core invariants

- `packages/shared` is the source of truth for public contracts. Change the
  contract first, then server and consumers. Keep message-type registries in sync.
- The server runs TypeScript through `tsx`; relative imports in `apps/server`
  therefore use `.js` extensions even though the source files are `.ts`.
- Write new documentation and code comments in English. Keep tests beside source
  as `*.test.ts` or `*.dom.test.tsx`.
- Communicate with the user in Russian unless they explicitly request otherwise.
- Never edit the production data checkout. Development happens in this clone;
  release automation manages `VC_REPO_DIR`. See [deployment](docs/kb/deploy.md).

## Knowledge base

Run `npm run kb:index` if the ignored `docs/kb/README.md` is missing. Use it
to find a Core topic and the
[module ownership map](docs/kb/modules.md) to locate knowledge owned by another
repository (cross-module references use `<module>:<path>` ids). Frequent entry
points are [architecture](docs/kb/architecture.md),
[contracts](docs/kb/protocol.md), [server](docs/kb/server-internals.md),
[auth/data](docs/kb/data-auth.md), [testing](docs/kb/testing-operations.md),
[deployment](docs/kb/deploy.md), [conventions](docs/kb/conventions.md) and the
[glossary](docs/kb/glossary.md) of roles and terms.
Historical plans in `docs/plans/` are context, not current truth.

After reviewing affected source, contribute verified facts to the existing topic.

1. Run `npm run kb:fragment -- <topic>` and fill the printed file with Markdown
   starting with a descriptive heading. Leave shared topics unchanged in tasks.
2. Run `node scripts/kb.mjs touch <topic>` and `npm run kb:log -- <short-slug>`.
3. Fill the log, run `npm run kb:check` and commit the fragment, review and log
   with the implementation.

Install, `npm run kb:index` and `kb:check` generate the ignored README locally.
Only the integrator or a scheduled job runs `npm run kb:fold` after merging.
See [kb-workflow.md](docs/kb/kb-workflow.md).
