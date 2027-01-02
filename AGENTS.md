# Just Dashboard contributor essentials

Just Dashboard is a root-equivalent, self-hosted control panel for one Linux server. It is a Go backend
and Next.js frontend deployed as one Docker Compose stack behind Caddy. Preserve the established
architecture and security model; detailed guidance is indexed in [`docs/internal/`](docs/internal/README.md).
To find where a feature's files are, start from
[`docs/internal/reference/finding-things.md`](docs/internal/reference/finding-things.md).

## Mandatory workflow

- Inspect the worktree before editing. Preserve unrelated user changes and never use destructive Git
  commands to discard work.
- Always assume other agents are working in this repository. Create a separate Git worktree and task
  branch from the active branch before editing. Run commands in that worktree and leave other agents'
  worktrees untouched.
- Read the relevant sections of [`docs/internal/README.md`](docs/internal/README.md) before changing
  architecture, security, backend features, frontend behavior, releases, or deployment code. For the
  deployment subsystem, follow [`docs/internal/deployments/`](docs/internal/deployments/README.md).
- A request to *redesign a page with the design system* means holding that page to
  [`docs/internal/frontend/standard.md`](docs/internal/frontend/standard.md) (the operator's
  decisions and D1 to D14, which win over every other frontend page) and running its register's
  ordered passes. **Decide the register first**: [`patterns/registers.md`](docs/internal/frontend/patterns/registers.md)
  (§16) has the table and the test, which is what the reader came to do rather than what the page
  contains. A page that *reports* takes the passes in
  [`recipes/reading-page.md`](docs/internal/frontend/recipes/reading-page.md) (§15) with a project's
  Overview (`/deploy/[id]`) as the reference; a page where the reader is *deciding* a sequence takes
  [`recipes/flow-page.md`](docs/internal/frontend/recipes/flow-page.md) (§17), with `/deploy/new` as
  the reference. Read the register and the passes before touching any UI for that request. Code cites
  the design system as `§n`; [`design-system.md`](docs/internal/frontend/design-system.md) is the
  index from each number to its page. A shared component follows
  [`contributing-a-component.md`](docs/internal/frontend/contributing-a-component.md).
- CI is the two workflows in `.github/workflows/`, and it changes only when the operator asks for that
  by name. `verify.yml` (Verify) runs on every pull request and every push to `main` or a `patch/*`
  branch and checks what the change reaches; `release.yml` (Release) tags and publishes a version once
  Verify passes on the push to `main` that carries it. The rest of `.github/` holds the pull request
  template, the issue forms (`ISSUE_TEMPLATE/`), `TEMPLATE_LICENSE` and the Sponsor button configuration
  (`FUNDING.yml`). Do not add or change workflows, other `.github/` automation or hosted checks of any
  kind unless the operator asks for them by name.
  Verify a change locally with the commands below before its pull request: Verify on GitHub checks it
  again rather than replacing them, and a red check that nobody asked for is confusion, not safety.
- Inspect a live dashboard's store only read-only, with
  `sqlite3 'file:/var/lib/just-dashboard/vpsd.db?mode=ro'`; never write to it from outside the backend.
- Use **Bun only** in `frontend/`. Keep `bun.lock`; never create `package-lock.json` or `yarn.lock`.
- Match project style: Go uses standard formatting; TS/TSX uses Prettier with no semicolons, double
  quotes, a 100-column print width, and trailing commas. Comments explain why, not what.
- Commit messages are imperative sentences describing intent, without conventional-commit prefixes.
  Do not change repository or global Git configuration or user identity.
- Binary evidence (screenshots, video, traces) goes on a `pr-assets/*` branch and is linked by commit
  SHA, never into `docs/audits/`.
- **Every change, however small, goes through its own branch and pull request.** Start a new branch
  from the branch that is currently checked out (the active branch — a release branch such as
  `patch/0.7.0`, not `main`, unless `main` is what is checked out), commit the change there, push it,
  and open a pull request back into that active branch. This needs no separate go-ahead. After filing
  the pull request, watch its checks and review, fix failures or conflicts on the task branch, and keep
  it ready for operator review. **Merging the pull request and deleting the branch do** require the
  operator's permission every time, unless they said to merge in the same request.
- **Before every push, documentation review is mandatory.** Compare the complete diff with
  `docs/internal/`, `AGENTS.md`, `README.md`, `FEATURES.md`, `SECURITY.md`, `docs/features/`, `docs/guides/`,
  and `CONTRIBUTING.md`. Update every document affected by
  changes to behavior, architecture, security, configuration, commands, tests, or workflow in the same
  change. If no update is needed, explicitly confirm that during the pre-push review. Documentation must
  never knowingly be left stale.

## Required checks

**Never run the whole browser suite or `go test ./...`.** They take minutes to report on pages and
packages the change never touched. Run what the change can reach:

```bash
scripts/test-changed.sh          # against the branch this one started from, or name a base
```

It reads the diff (committed, staged, unstaged and untracked) and runs Prettier and ESLint on the
changed frontend files, `tsc --noEmit`, `bun test src`, `go build ./...` and `go vet` on the changed
packages, the Go tests beside each changed file, the deployment API clients' own checks for a change
under `sdk/`, and the browser specs that open a page the change renders, with `design-system.spec.ts`
for any UI change. A change that is not source has its checks too: the whole package for a file
under `backend/` that is not Go or that a package's tests read from outside it, the packages a
changed line of `go.mod` reaches, the whole lint and the two specs that open every page for the
frontend's dependencies and build configuration, `bun test src` for a JSON file under `frontend/src`
that a unit test reads, and `bash -n` with the `scripts/test_*.py` that name
the file for `install.sh`, `scripts/`, `docker-compose.yml`, `deploy/`, `.env.example` and the
Dockerfiles. The header of the script says how each is
picked, and `JD_TEST_CHANGED_PLAN=1` prints what it picked without running it. Use it while working
and again before a pull request. Nothing local runs more than this. On GitHub, Verify checks the pull
request again with its own picking and follows the merge further, as [`CONTRIBUTING.md`](CONTRIBUTING.md)
says.
The type-check of a new worktree starts from what the last passing check in any worktree of this
clone learnt (`tsconfig.tsbuildinfo`, kept in the shared git directory under `jd-cache/`), so it
re-checks what differs rather than the whole program.
Set `JD_BROWSER_WORKERS=1` when concurrent worktrees leave little memory for browser workers;
without this override, the existing Playwright configuration controls concurrency.

`bun test src` is the fast layer over the pure logic in `src/lib` and `src/components`, usually in well
under a second. Anything expressible there belongs there rather than in a browser spec.
`bun test scripts` (and so `bun run test`, which CI and `scripts/test-changed.sh` run as
`bun test src scripts`) holds every function in `frontend/src` to 500 lines and the longer ones recorded in
`frontend/scripts/function-sizes.json` to their length: split a long component rather than raise the
record, and lower it with `bun scripts/function-sizes.ts --write` when one shrinks
([CONTRIBUTING.md](CONTRIBUTING.md#before-you-open-a-pull-request)).

**Browser specs run against a server you already have up**, built from the tree under test:

```bash
cd frontend && bun run build && bun run start --hostname 127.0.0.1 --port 43117   # once per build
```

`bun run start` is the standalone server the image runs, with the same files copied beside it, not
`next start`. Rebuild and restart it after a source change, or the specs test the old build. `JD_BROWSER_BASE_URL`
points them at a server on another port when worktrees run side by side. To iterate on one spec, run
it directly: `bunx playwright test tests/browser/docker-ui.spec.ts` (~30s).

Install the browser once with `bun run test:browser:install`. Deployment changes have additional live,
race, and browser requirements in [`CONTRIBUTING.md`](CONTRIBUTING.md). `go.mod` requires Go 1.26.11.

## Security requirements

This software controls the Docker socket, host services, firewall, accounts, files, and a real shell.
These invariants must not regress:

1. The network allowlist runs before authentication, and in the shipped stack nothing but Caddy binds a
   routable address. The backend itself binds one only when the operator sets `JD_ALLOWED_CIDRS` (one
   that admits every address is refused); agent mode, which its hub must reach, is the named exception,
   served over TLS with every feature route behind the enrolled hub's certificate.
2. Two-factor is enforced per account, not per install: an enrolled account is always asked for a code,
   and a session owing a second factor reaches only the 2FA routes. `JD_REQUIRE_2FA` (default false)
   decides only whether an *unenrolled* account may sign in at all. The one documented exception is hub
   sign-in (`JD_HUB_SIGNIN`, default false), with the limits in the invariants file.
3. Capability checks are enforced by backend routes. Every mutation is audited, and every destructive
   action uses `s.destructive`; only the documented rare, unrecoverable subset requires a server-side
   typed phrase.
4. Every client path goes through `files.Resolve` (or `ResolveEntry` for entry operations). Host commands
   run with an explicit argv, never a request-built shell string, through `hostexec` when the binary
   lives on the host.
5. Database schema changes are additive and migrate existing installs through `store.addedColumns` with
   defaults; shipped migration entries are never removed.

Read [the complete invariant definitions](docs/internal/security/invariants.md)
before touching any of these boundaries. If a change intentionally weakens one, stop and call it out
explicitly rather than silently changing the contract.

## Release and licensing rules

- Never edit `CHANGELOG.md` directly. Add release notes to
  `backend/internal/selfupdate/changelog.json`, then run `scripts/release.sh <version>`.
- Do not create Git tags or GitHub releases by hand. Once Verify passes on a push to `main` whose version
  has no release yet, `.github/workflows/release.yml` publishes prebuilt amd64 and arm64 images to GHCR,
  signs the tag `v<version>` with both index digests and publishes the release. Only the public keys
  belong in `backend/internal/selfupdate/allowed_signers`. Keep signing keys out of Git and logs.
  That tag is the release: installs are offered a version, and install it, only once it exists.
  Release tags only the version `main`'s changelog names as latest, so a version whose run on `main`
  failed or was cancelled is never published once a later one reaches `main`. `scripts/release.sh`
  therefore refuses to cut a release while a version on `main` has no tag, unless
  `scripts/release-tags.sh` lists it as known untagged with the reason; adding one there is the
  operator's call. Until `main`'s run of a merge has finished, push that commit to no other branch: a
  push run of the same commit, on a new `patch/*` branch too, cancels it.
- Read the licence sections of [`CONTRIBUTING.md`](CONTRIBUTING.md) before adding dependencies. The
  project is AGPL-3.0 with an additional contributor grant to the owner, and its source files carry no
  licence headers.
