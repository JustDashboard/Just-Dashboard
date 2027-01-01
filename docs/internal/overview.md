# Project overview, commands, and tests

Detailed architecture, implementation, testing, and design guidance for contributors and coding agents.
The short canonical operating rules live in [`../../AGENTS.md`](../../AGENTS.md).

## What this is

Just Dashboard is a self-hosted control panel for **one** Linux server: metrics, Docker, processes,
logs, a real PTY, files, git, databases, reverse proxy, firewall, backups and deploys behind a single
authenticated UI. Go backend + Next.js frontend behind Caddy, one `docker compose` stack.

The software is **root-equivalent** — it drives the Docker socket, systemd, the firewall, host
accounts and a shell. Its security boundary is *the network perimeter plus authentication*, not the
container — a tailnet or an ssh tunnel in front, and two-factor enforced for every account that has
enrolled one (`JD_REQUIRE_2FA` decides whether enrolling is compulsory; it is not by default), the one
documented exception being hub sign-in, off unless the operator turns it on
([invariants](security/invariants.md#the-exception-hub-sign-in)). Every architectural oddity here traces back to that.

## Commands

```bash
# repository root
scripts/test-changed.sh              # the checks, specs and Go tests the diff reaches

# backend/
go test ./internal/gitx -run TestBranchesReportMergedGoneAndRemoteHalves -v
go run ./cmd/server                  # needs JD_MASTER_KEY and a writable JD_DATA_DIR

# frontend/
bun install && bun dev               # :3000, proxies /api to 127.0.0.1:8080
bun run lint && bun run build
bun run test:browser:install         # once per machine/cache: release Chromium
bunx playwright test tests/browser/docker-ui.spec.ts   # one spec

# whole stack
sudo ./install.sh                    # interactive first install; re-runnable, keeps .env
                                     # asks one question that matters: Tailscale (default) or SSH tunnel
docker compose up -d --build
docker compose logs backend | grep "bootstrap admin"   # generated password, printed once
./scripts/manage.sh --help           # local account recovery and stack operations
python3 scripts/test_manage.py       # isolated terminal-tool and installer fixtures
scripts/release.sh 0.6               # see backend/platform.md#cutting-a-release
```

CONTRIBUTING requires `scripts/test-changed.sh` to pass before a PR. It runs only what the diff can
reach; the whole browser suite and `go test ./...` are not run locally. What it reaches includes the
files that are not source: the installer, the scripts, the compose file, `deploy/`, `.env.example` and
the Dockerfiles run the `scripts/test_*.py` that name them, a non-Go file under `backend/` runs its
package, and `go.mod` runs the packages its changed modules reach, which is every package when the
toolchain line moves. The Go picking for files that are not Go is `scripts/ci-plan.py`'s own, imported,
so the local gate and the workflow's plan cannot drift apart again. For browser selection the local
script indexes TypeScript imports in one pass over the frontend, then walks that index separately
from each changed source. A shared module and a page changed together keep their own selections.

In CI the same script deals the browser specs a change reaches into jobs. A spec weighs the tests it
really runs, read from its source: a test written once in a loop counts for every item of the loop's
list, and a screenshot test that an unset variable switches off counts for nothing. A spec whose loop
the source cannot count, or whose tests cost several ordinary ones, says so in a comment on a line of
its own (`// ci-plan: 190 tests, each weighs 2.5`, either half alone). The heaviest spec is dealt
first and a section is spread over the jobs: about a hundred tests a job in a pull request, two
hundred in a merge's run, and twelve jobs of about four hundred in a full run, which is twelve
minutes of tests on the slowest runner seen, of the twenty a job has. A change to the UI docs alone
(`docs/internal/frontend/`) starts the `frontend` job, whose unit tests include the one that holds
those docs to the code; any other documentation-only change starts nothing.

The browser gate serves the latest `bun run build` output on `127.0.0.1:43117`; it does not reuse a
development server or an unrelated dashboard on port 3000. `bun run start` is
`frontend/scripts/serve-standalone.mjs`, not `next start`: it copies `.next/static` and `public` beside
`.next/standalone/server.js` and runs that server, which is what `frontend/Dockerfile` does, so a file
the standalone trace leaves out fails a spec instead of an install. It takes `next start`'s `--hostname`
and `--port` and listens on loopback when no host is named. Rebuild after frontend edits before running
browser tests alone. `JD_BROWSER_BASE_URL` selects an explicitly managed test frontend instead.
Generated Playwright reports and traces are excluded from source linting.

**Backend testing.** 68 of 69 internal packages carry unit and integration tests. Unit fixtures are isolated;
live database and Docker tests can contact reachable services, so configure disposable test targets.
Integration families skip rather than fail when their dependencies are absent:

- **Live database tests** (`dbx/*live*_test.go`, `api/handlers_db*_live_test.go`) read each engine's DSN
  from an environment variable. The oldest fixtures fall back to a local instance on the engine's
  standard port; everything written since runs only where its variable is set, because a standard port is
  as likely to be somebody's real data as a fixture
  ([CONTRIBUTING](../../CONTRIBUTING.md#running-the-database-tests-against-real-engines) lists every
  variable). Re-run with `-count=1` or the cache serves yesterday's skips. These are the tests that
  matter for dbx: a catalogue query naming a column the server does not have is string-matched
  identically by a unit test, and only a real engine rejects it.
- **Docker tests** use a reachable daemon for supported live checks. Deployment artifact/activation
  suites and daemon-wide prune tests require the separate opt-ins documented in `CONTRIBUTING.md`.
- **`term` and the terminal half of `api`** drive real PTYs. Direct-session tests isolate clipboard
  storage and never touch an operator shell; the remaining legacy tmux tests inside `term` take a private
  server in that package's `TestMain` (`TMUX_TMPDIR`). By default, held-session tests re-execute the
  test binary as an isolated holder (`JD_TEST_HOLDER` in `term`, `JD_TEST_API_HOLDER` in `api`), and
  `ptyhold` runs its holder in-process. Process-exit tests also run a separate manager so shutdown and
  crashes can be checked with no dashboard or browser attached. Optional root/systemd verification
  (`JD_TERMINAL_SYSTEMD_LIVE=1`) starts temporary host units and replaces the installed holder binary;
  see [terminal lifetime verification](../audits/2026-10-02-terminal-persistence/README.md).

Extend these when you touch the matching surface: security — `httpx/confirm_test.go`,
`api/routes_test.go` and `api/routes_gates_test.go` (walks of the normal and the agent router: the
allowlist, no answer without a credential, and every mutating route audited, gated and, if
irreversible, behind `s.destructive`; the last reads middleware off the chain and never calls a
handler), `api/docker_spec_test.go`, `files/files_test.go`, `safepath/safepath_test.go`,
`dbx/classify_test.go`, `api/handlers_security_test.go` (signs a real admin in and drives whole routes,
because a rule tested in its own package says nothing about which group the route was mounted in),
`api/handlers_logs_test.go` (`TestAuthLogsNeedAnAdministrator`: every `/logs` route that reads a
source refuses login and sudo records to a non-administrator);
product *claims* — `dockerx/exposure_test.go`, `netsec/exposure_test.go`, `proxysvc/tlsscan_test.go`;
nginx rendering **including the parse back** — `proxysvc/sites_test.go`, since anything the renderer
emits and the parser cannot read is a field silently dropped on the next save.

**The log lenses are held to the browser from the Go side.** A lens change rewrites
`backend/internal/logsx/testdata/lenses.golden.json` with
`go test ./internal/logsx -run TestLensGolden -update` (the test fails on a stale file), and
`frontend/src/lib/log/lenses.test.js` reads it to hold the registry to what the parsers emit both
ways — every event labelled, every key a view, reading, group or column names one the lens's lines
carry. `logsx/testdata/predicates.json` is one set of field-predicate
vectors that `logsx` and `lib/log/filter.test.js` both run, so the server and a live tail cannot
disagree about a chip. A lens's own table tests use real lines from the formats it reads, and
`readThrough` fails a lens that emits an event or attr it does not declare. In the browser,
`tests/browser/logs-lens.spec.ts` drives the engine on `/logs` against `logs-lens-fixture.ts`, whose
lines carry the events, attrs and records the Go lenses produce; `logs-views.spec.ts` checks that
`/logs` offers each source its service page's views and the Requests group; and each service page's own
spec covers its log (`host-logs-fixture.ts` for Security and Packages, `processes-logs-fixture.ts` for
Processes).

Deployment foundation checks can be isolated while iterating:

```bash
go test ./internal/store -run TestOpenMigratesPopulated066DeploymentsIdempotently -count=1
go test ./internal/deploy -run 'Test(RunTransitionTable|StepTransitionTable|C0AdapterTranscripts)' -count=1
go test ./internal/hostexec ./internal/config -count=1
```

The C4 builder matrix is hermetic by default. On a release host with Docker,
Buildx and network access, run its opt-in OCI/layer boundary as well:

```bash
JD_DEPLOY_LIVE=1 go test ./internal/deploy -run TestLiveC4ArtifactAdapters -count=1 -v
```

**Frontend notes.** bun only (`bun.lock`); never add `package-lock.json` or `yarn.lock`. Next's dev
rewrite proxies HTTP but **not** WebSocket upgrades, so socket-backed pages in dev need
`NEXT_PUBLIC_WS_BASE=http://localhost:8080` plus `JD_ALLOWED_ORIGINS=http://localhost:3000` on the
backend. The default WebSocket origin check matches scheme, hostname, and effective port (`https` in
production, `http` under `JD_DEV`); each cross-origin exception must be a complete origin in that
allowlist. `bun dev`/`bun run build` run `scripts/sync-monaco.mjs` first; invoking `next` directly skips
it and leaves every editor spinning. `go.mod` declares `go 1.26.11` — check `go version` before blaming
the code on a network-restricted machine.

**Browser testing.** Playwright tests live in `frontend/tests/browser`; `playwright.config.ts` starts a
local frontend unless `JD_BROWSER_BASE_URL` points at an already-running disposable stack. Chromium is
the required gate. Every spec runs in UTC with an `en-US` locale (`use.timezoneId`, `use.locale`), the
zone CI runs in, so a local time typed into a page names the same instant on any developer's machine; a
spec about another zone sets `test.use({ timezoneId })` itself (`logs-handoff.spec.ts`), and a spec that
types a local time computes the instant it expects in the page rather than writing a `Z` string. A spec
that enlarges the type on an open page does so once what it looks at is there: Chromium does not ask a
container query in rem again for what comes into that container afterwards. Set `JD_BROWSER_PROJECTS=all` for the opt-in Firefox/WebKit evidence run. Deployment
journeys use the real API, SQLite queue, and a uniquely labelled Docker fixture namespace; provider and
DNS boundaries may be stubbed, but the orchestration path may not. Traces/screenshots are retained only
on failure under ignored `test-results`/`playwright-report` directories.
