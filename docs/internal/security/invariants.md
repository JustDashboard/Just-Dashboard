# Invariants that must not regress

A change that weakens any of these has to say so explicitly.

1. The network allowlist runs **before** authentication.
2. Two-factor is *enforced where it applies*, and this is the one invariant that is now a policy rather
   than a constant — see [Invariant 2](#invariant-2-what-two-factor-still-guarantees) below. An account
   with an authenticator is **always** asked for a code, and a session that owes one reaches nothing but
   the 2FA routes. What `JD_REQUIRE_2FA` decides is whether an account that has *not* enrolled may sign
   in at all. It defaults to false. **One documented exception:** with `JD_HUB_SIGNIN=true` (off by
   default), an account that opted in may be opened by a sign-in ticket from the Just Hub this server is
   linked to, without this server's own code. Its limits are in
   [the exception to invariant 2](#the-exception-hub-sign-in).
3. Every destructive action is behind `s.destructive` — capability, `destrLim`, audit entry. Actions
   with a meaningful accidental-click risk pause the operator with a confirmation dialog. A **subset**
   also requires the typed `X-Confirm` phrase,
   enforced server-side inside the handler. See below. A route that also serves routine, non-destructive
   operations — the deployment run route's `stop`/`restart` alongside `deploy`/`redeploy` — cannot be
   wrapped in `s.destructive` wholesale, so it enforces the same capability and `destrLim` budget by hand.
   `TestEveryMutatingRouteIsAuditedAndGated` (`api/routes_gates_test.go`) walks the normal and the agent
   router and fails on a route that asks for the destructive capability outside `s.destructive`, or that
   carries its mark without the capability.
4. Capability checks live on the route, never in the UI alone. Where the answer depends on what is *in* the
   request, the handler checks by hand and fails closed, and each such check has one owner:
   - `api.authoriseSQL` for SQL, on the verdict `dbx` reads off each statement by the rules of the
     connection's own engine (`dbx.ParseScript`): the query, script and analysed-plan routes. Where a
     statement ends is the engine's reading as well, a stored program's body included, and a statement
     that holds statements of its own is never below `high`, so a protected connection refuses it;
   - the handler of `POST …/changes` for a change set, by the operations it holds: one that deletes
     rows needs the destructive capability;
   - `api.runDDL` for a schema form that changes a column's type or whose own SQL (a CHECK condition,
     an index predicate, a USING conversion, a function default) calls anything `dbx` does not vouch
     for — either needs the destructive capability on a route that otherwise asks for
     `service.control`, for a preview as much as for a run. The same owner holds the routes that store
     code in the database (`POST …/ddl/routine` and `…/ddl/trigger`): the query runner classifies every
     `CREATE FUNCTION`, `PROCEDURE` and `TRIGGER` as high risk, so the form asks for what the console
     asks, on every request; and `PATCH …/ddl/row-security`, where turning row-level security off or
     no longer forcing it on the owner (`dbx.RowSecurityChange.TurnsOff`) is what makes it destructive;
   - `dbx.MaintenanceAction.NeedsDestructive` for a maintenance action that locks a table against the
     application or can lose rows, and the body of the power route, where `stop` and `restart` are
     what make the request destructive;
   - `api.planDBLimits` for a change of a database container's limits, where lifting one replaces the
     container;
   - `dbx.RedisClassify` for a Redis console command, and the body of the Redis bulk, rename and copy
     routes, where `action: delete|expire` and `overwrite` are what make the request destructive;
   - `dbx.MongoClassifyPipeline` and `dbx.MongoClassifyCommand` for a MongoDB pipeline and console
     command, and `mongoNeedsDestructive` for the one option an update, rename, index or `collMod`
     route has that removes data;
   - the options of an import, where replacing a table's contents is destructive, and the target of
     a restore, where a database to be created needs `system.admin`;
   - `api.authoriseSpec` for a container spec that is privileged or mounts a host path, and for a
     replacement that keeps what its container had of the host (`KeptSettings.WidensHostAccess`, GPUs),
     which no request can name and the server copies from that container exactly;
   - `api.authoriseNetworkSpec` for manual Docker network creation: custom drivers and driver options
     require `system.admin`, reserved ownership labels are refused, and explicit pools may not contain
     the observed dashboard client address;
   - the Docker network connect, disconnect, removal and prune handlers, by the conflicts
     `dockerx.PreviewConnect`, `PreviewDisconnect`, `PreviewRemove` and `PruneCandidates` read from the
     network's dependents: the dashboard's own containers, the shared ingress and database-link members
     are never detached, nothing joins the dashboard's own network, a live deployment's network is not
     removed by hand, and an unreadable dependency reading refuses the change;
   - `api.handleJobCancel` for stopping a job: it takes the capability the job's route took
     (`jobs.Spec.Capability`, kept on a detached job's record across a restart), and `system.admin` for a
     job naming none;
   - the generic job handlers for `network.diagnostic.*` jobs: lists filter them and get/stream/cancel
     require `system.admin`, matching the saved-artifact routes;
   - `api.boundaryGate` for a fail2ban ban, a CrowdSec decision and an SSH settings change: one that
     cuts this session's own way in is refused, and one that touches the dashboard's access boundary
     for anybody else (an allowlisted network, the tailnet's previews, the SSH tunnel) needs an
     explicit `acknowledgeBoundary` (`netsec.BoundaryImpacts`,
     [observability-security](../backend/observability-security.md#the-access-boundary));
   - `api.spendDestructive` for a body under `/system-users` that is destructive though its route is not:
     disabling with `endSessions`, a sudo level of `none`, and bulk `end-sessions`;
   - `api.guardSystemAccount` for every write under `/system-users/{name}`: an account a package made
     (below uid 1000, and `nobody`, but not root) is refused with `403 system_account` unless the request
     says `allowSystem=true`, and `handleTerminalCreate`, where `asUser` asks for `system.admin` on a route
     that otherwise asks only for `terminal` and refuses an API key, because root is one of the accounts it
     can name;
   - `api.logTargetFor` for a log source that is login and sudo records (auth data needs
     `system.admin` on every `/logs` route that reads a source — except the whole journal
     (`journal:`), which stays `read` as it was before the gate; those lines are in it unfiltered, a
     known gap rather than the boundary
     ([observability-security](../backend/observability-security.md)));
   - `githubrepos.Store` and `api.resolveGitHubRepoAccess` for the GitHub page: every route reads a
     connection through the signed-in account (`WHERE id = ? AND owner_user_id = ?`), so another
     account's connection, an administrator's included, answers exactly as a missing one (the one
     read of them all is forgetting the App, which only revokes and deletes them), and
     `githubrepos.ComputeAbilities` refuses an operation the person's role on the repository or the
     App's grant on the installation does not cover before GitHub is asked
     ([github-page](../backend/github-page.md)).

   An API key can be narrowed to one capability, and that fails closed too. A key with a `scope`
   (today only `metrics.read`, made by `CreateScopedAPIToken`, always on the read-only role) is
   refused by `Authenticate` on every group with `403 key_scope` before any capability is asked;
   the one group that admits it, `AuthenticateScoped` in `mountDatabaseMetricsExport`, also
   requires a key rather than a session (`httpx.RequireToken`), and `Principal.Can` answers only
   the scoped capability, so a route added to that group later cannot widen the key.

   An MCP key (`scope = 'mcp'`, made by `CreateMCPToken`) is refused the same way by `Authenticate`
   and `AuthenticateScoped` alike, and opens only `/api/v1/mcp` through `AuthenticateMCP`, which
   takes no session cookie and no other key. There it keeps its role — its owner's or one made
   narrower, never more than the owner holds now — so a statement is judged by `authoriseSQL`
   exactly as the SQL editor judges it for that role — a destructive one
   still needs `destructive` and spends the same budget — and the key's grants narrow it further:
   only the connections `api_token_connections` names, each `read` or `write`, re-read on every call,
   and never a protected connection, which is refused for every tool, reads included. The
   deployments are a separate grant, `api_tokens.deploy_access` (`''`, `read` or `deploy`, none for
   every key made before it): a deploy or a rollback goes through the same enqueue functions the
   deployment routes call and asks the key's role, narrowed to its owner's now, for the capability
   the route asks — `service.control` to deploy, `destructive` and the destructive budget to roll
   back. The grant reaches every deployment or, like a deploy key, only those chosen for it
   (`api_token_deployments`, read with the key on every request). **With the generated tools on, it
   deliberately reaches more than those two verbs:** every deployment route a deploy key may call (`keyOpen`, `keyEvery` in
   `deployKeyRoutes`) is also a tool generated from the API's description, so `read` reads what a
   deploy key reads and `deploy` changes what a deploy key changes — configuration, source, Git
   policy, triggers, variables, drafts — held to the key's owner's role (not the administrator role a
   deploy key carries), with the routes behind `s.destructive` only for a role holding `destructive`.
   **The generated tools are each key's to turn on** (`api_tokens.mcp_operations`, additive, `0` for
   every key made before them): a key without them is offered exactly the hand-written tools under its
   grant and is refused a generated one by name, so no key gains a tool with an upgrade; a new key made
   from the dialog has them on unless its maker unticks them, and the flag is audited with the grant.
   A generated tool's call
   never leaves the process: the MCP handler makes it through the dashboard's router as a request whose
   context carries the MCP key's principal (`httpx.WithMCPDelegate`); `AuthenticateFeatures` admits it
   only through the deploy key gate — the table's line, the key's chosen deployments, the
   environment's — and marks it `Principal.ViaMCP`, which `DeployKey` reads as a deploy key, so every
   handler's deploy key rule (write-only variables, `keyReferenceGuard`, `keySourceGuard`,
   `hostAuthority`) holds; every other group refuses a delegated request, and no request from the
   network can carry a context value. A walk of
   every route with an MCP key (`TestAnMCPKeyOpensNoOtherRoute`) holds the first half; the grants
   are re-checked by the handler rather than trusted from the key, and
   `TestEveryDeployKeyRouteIsAnMCPTool` holds that no session-only or deploy-key-refused route is a tool.

   A deploy key (`scope = 'deploy'`, made by `CreateDeployToken` on `POST /tokens/deploy`, which an
   administrator reaches only in a session) **deliberately changes the session-only rule** for part of
   the deployment surface. Until it, every deployment write that handles a secret — drafts,
   configuration, source, Git policy, triggers, variables and shared variables — answered any API key
   with `403 session_required`. A deploy key reaches those writes; nothing else changed for any other
   key. The operating verbs beside a deploy that an ordinary key already had — promoting staging
   (`POST …/promote`, which also takes a pull request preview's approved image into staging for an
   administrator, the role the key carries; approving the commit stays a session's), the warm
   release's instant rollback and keep (`POST …/rollback-watch/rollback`,
   `…/keep`), a canary's promote and abort (`POST …/canary/promote`, `…/canary/abort`) and the
   maintenance switch (`PUT …/maintenance`) — are the deploy key's as well, with their reads
   (`GET /deploy/{id}/environments`, `…/promotion`, `…/rollback-watch`, `…/canary`, `…/maintenance`,
   `…/pages/{page}`, which is what every visitor is shown, `…/rehearsal`, the terms alone, and
   `…/data-copies`, what each copy is of and until when, never its sign-in). It
   holds the administrator role (narrowed to its owner's now, like every key), and where it
   goes is decided once, before any other middleware of the route runs: `Authenticate`,
   `AuthenticateScoped` and `AuthenticateMCP` refuse it, and the feature group's
   `httpx.AuthenticateFeatures` admits it only when `api.deployKeyRoutes` (`deploy_keys.go`) has a
   line for the exact route the router's own `Find` resolves (a mount's root, which the router serves
   with and without its trailing slash, being one route; no two routes differ by the slash alone). A route without a line answers
   `key_scope`, so a route added later is refused until someone writes its line; a line marked
   session-only answers `session_required` with the reason. Admission is what lets the key past
   `httpx.RequireSession` (`Principal.DeployRoute`), on that route and no other. The API's own
   description, `GET /deploy/openapi.json` and `.yaml`, is a static document any signed-in account
   and any key read, a deploy key included; it derives each operation's security from this table and
   from `RequireSession` in the route's chain, and a test walks both keys to check it
   ([`../backend/deploy-api.md`](../backend/deploy-api.md)). What stays a
   session's whatever the key: every reveal (`…/variables/{name}/reveal`, a smart stack's one login and its change, shared variables, the legacy
   `…/env/reveal`), the saved registry and Git credentials (list, create, update, test and delete), the secret-store
   connections that hold credentials of their own (create, update, test and delete),
   the pull-request merge and comment that speak as the dashboard's GitHub account, preview approval,
   the removals that take a typed phrase (`DELETE /deploy/{id}/permanent`, `remove-managed` and its
   plan), the terms of the warm-release window (`PUT …/rollback-policy`) and of migration rehearsal
   (`PUT …/rehearsal`, which chooses a database whose backup is restored), a copy of a release's data
   (asking for one, revealing its address, keeping it longer, removing it and comparing it: a second
   copy of production's data whose address carries a password), what a linked database gives
   previews and a preview's database branch restored again (`PUT …/database-links/{connection}/previews`,
   `POST …/pull-requests/{number}/preview/branches/{connection}/refresh`: a second copy of production's
   data next to a pull request's code), a route's maintenance
   and error pages (`PUT …/pages/{page}`, files on the server beside the proxy's route), and a domain's
   DNS record (`GET` and `POST …/domains/{domain}/dns-record`: read and written in a zone outside this
   server with the DNS credentials saved under Certificates, which the key never sees). The
   secret-store list (`GET /deploy/secret-stores`), which an ordinary key reads, answers a deploy key
   `key_scope`: it carries each connection's address and sign-in fields and every deployment's
   variables that read it, and the key cannot point a variable at a store. Variables are write-only to
   the key: lists carry names and digests, and
   `withholdGeneratedValue` drops the value a generate or rotate would return. A key narrowed to some
   deployments (`api_token_deployments`; none is every deployment) reaches only routes about those —
   the gate checks the route's `{id}` and that its `{env}` belongs to it — lists only those, and none
   that reach what every deployment shares (server shared variables, fleet-wide reads). Drafts are
   every deploy key's own: a draft records the key that made it (`deploy_drafts.key_id`, 0 for a
   session), and a key lists, reads, saves, detects, preflights, commits and discards those alone
   (`deploy.AuthorizeDraftForKey`, through `deploymentDraftForPrincipal` on every draft route), never a
   session's or another key's, while an administrator's session still sees every draft of its
   account. A narrowed key's commit adds the deployment it creates to `api_token_deployments` in the
   commit's own transaction (`DraftCommitRequest.GrantToKey`, set by the handler and never read from a
   body), so the key reaches what it made from the next request and nothing that failed to be made; a
   key reaching every deployment is given no row, since the first would narrow it. Duplicating takes a
   deployment the key reaches and leaves a draft that is the key's. Because a host-level setting or a
   saved credential sent somewhere new would hand the key what the session-only routes keep from it,
   the handlers hold what the key writes (`hostAuthority`, `keySourceGuard`, `keyReferenceGuard`): no
   privileged container, host network, capability, device, GPU, host path, host-shell release task,
   folder on the server or Compose file, in a plan it commits or an environment it changes — and an
   environment that already has one, or whose variables a person pointed at a saved credential, is
   changed (configuration and source) by a person only, though the key may still deploy it and set its
   variables; no saved credential chosen, or a Git credential sent to a different repository; no
   variable pointed at a saved credential, a database or a secret store — checked on a draft at commit, where its
   variables reach the form they are stored in (a supplied `${{database.N}}` for a database the plan links
   is stored as the reference, so the check reads it as one) — nor, for a narrowed key, at a server shared variable.
   The startup repair of database links stored as text (`repairLinkedDatabaseVariables`) promotes only
   what a person provably wrote — a session's committed draft, or a session's audited write — so a key
   cannot plant the text and a dependency for a restart to turn into a reference.
   A key that can change a deployment's source and deploy it can still run code that reads that
   deployment's own variables at run time, a database reference a person gave it included:
   write-only is a property of the API, not a sandbox. The walk `TestADeployKeyGetsTheDecidedAnswerOnEveryRoute` holds the table on every
   route of the API and an ordinary key's answers as they were,
   `TestEverySessionOnlyDeploymentRouteHasADeployKeyDecision` fails when a session-only deployment
   route has no line, `TestADeployKeysDraftsAreItsOwnAndANarrowedKeyReachesWhatItMade` holds the
   drafts and the grant, and `TestADeployKeyOperatesTheDeploymentsItReaches` the operating verbs,
   their reads and a narrowed key's refusals, each write audited under the key.

   A database connection marked read-only adds one rule in front of all of these, and it fails closed
   the other way round: `protectReadOnlyConnections` refuses every request under `/databases/{id}` that
   is not a `GET` unless its route is on an allowlist, so a mutating route added later is refused until
   somebody decides it belongs there. The routes on the list that are a read or a write by what they
   carry are judged by the same classifiers as above. It guards the dashboard's own controls; it is
   not a sandbox around the server. Each check and the rule are stated in
   [request lifecycle](../architecture/request-lifecycle.md#checks-that-depend-on-what-a-request-carries).

   Every mutating route asks for a capability a read-only account lacks, or is on `ungatedMutations` in
   `api/routes_gates_test.go` under the reason it was reviewed for: the account's own things
   (self-service), proving who the caller is (sign-in), a webhook or machine with a secret the handler
   checks (own secret), a request that changes nothing (a read sent as POST), or a capability the handler
   asks for itself (checked by hand, above). `TestEveryMutatingRouteIsAuditedAndGated` reads each
   `RequireCapability` in a route's chain by wrapping it around a stub, never the handler, and fails on a
   route that is neither, so a new route needs that decision before it merges.
5. Every state-changing request lands in the audit log. A request made with an API key carries the
   key's id and name (`audit_log.key_id`, `key_name`) as well as its account, and a deploy key refused
   by the gate is written as `auth.deploy_key.refused`, reads included, since it is answered before the
   group's audit middleware runs. Every request a hub session makes is audited as actor `hub-session`
   (the assistant acting in one, `assistant`) with its hub user and session id (`audit_log.hub_user`,
   `session_id`), so it reads apart from the same account's own session
   ([below](#the-exception-hub-sign-in)). `httpx.AuditMutations` is in front of every mutating route of
   both routers; the one exception is certbot's hook (`POST /app-domain/hook/challenge`), which has no
   principal for the middleware to name and records each challenge itself. `selfAuditedRoutes` in
   `api/routes_gates_test.go` lists it, and `TestEveryMutatingRouteIsAuditedAndGated` fails on any other
   mutating route outside an `AuditMutations` group.
6. Client-supplied paths go through `files.Resolve` — including the ones that do not look like file
   operations (bind-mount source, build context, a new stack's directory). Host commands run with an
   explicit argv, never a request-built shell string, and through `hostexec` when the binary lives
   on the host. A few process starts outside it (in `selfupdate`, `dockerx`, `gitx` and others,
   counted as SEC-07 in the 26 Nov 2026 audit) start their programs directly, each with an explicit
   argv too. Request-defined shell source is confined to two kinds, deliberately. The first is
   command text an administrator stored for their own project: pipelines they wrote, read back from
   the store when the project deploys, never anything a request supplies to be run then. These are
   all of them, each `/bin/sh -c` over the stored text:

   - **A legacy project's `preCommand` and `postCommand`** (`deploy.Deployer.shell`). Written by
     `POST /deploy` and `PUT /deploy/{id}` under `system.admin`, in a session or with an ordinary key; a
     deploy key is refused both (`whyLegacy`). Runs in the dashboard's own container, over the project's
     checkout, with `deploy.mergeEnv`'s environment.
   - **A release task with no `runner`**, the historical one (`deploy.runStoredReleaseTask`). Written in
     the plan by `PUT /deploy/{id}/environments/{env}/configuration` and `POST /deploy/drafts/{draft}/commit`
     under `system.admin` in a session, and carried on the same terms by what copies a plan (duplicating,
     adding staging, a template). A deploy key reaches both routes, but `hostAuthority` refuses it
     this task, and an environment that has one is changed by a person only. Runs in the dashboard's own
     container (`hostexec.CommandInDir` finds `/bin/sh` there), over the run's checkout, with only the
     task's own variables; a preview plans none, and a release whose code came from a pull request refuses
     one (`refuseShellTasksForPullRequestCode`).
   - **In the release's image rather than the dashboard's**: a release task with `runner: "image"`
     (`releaseTaskContainerSpec`, a one-shot container of the release's image, its working directory a
     positional argument of the script and never text in it), the plan's start command (the image's `CMD`,
     `shellCMD`), and its build command and the migration or seed a build runs first (steps of the build).
     Written in the plan as above, a deploy key's included; they run with the application's privileges, not
     the dashboard's.

   The assistant reaches these only through the same routes, as the person. The second kind is, since
   0.8.5, the assistant's `run_command` (`term.Manager.RunCommand`), which is the terminal's own way of running
   a line handed a line to run: the terminal's account and login shell, under the terminal capability checked on
   every call, with a built environment (never the dashboard's own, which holds its secrets), nothing on standard
   input, a deadline that stops its process group, its output masked, each line in the press's audit entry, and,
   unless the person chose full access, an Allow for every line that is not a plain read
   ([the assistant's modes](../deployments/operator.md#the-modes)). It is a shell on purpose, as the terminal is;
   the argv rule is about the dashboard's own features never building a shell string out of what a request
   carries. The assistant's terminal (`terminal_run`, `terminal_send`) is not a third kind: it types into a real window
   of the terminal's own, as the person would at the Terminal page, under the same capability, with each line in
   the audit entry. A `run_command` line that changes packages, restarts Docker or runs a `sudo` that may ask is
   typed into that window instead (`commandForTerminal`), so that an upgrade restarting Docker does not stop it
   halfway; its kind, and the Allow that kind needs, are still the line's own. A password a command asks for is never the model's to type: the person types it into the
   window from the chat (`POST /assistant/chats/{chat}/terminal`), and it reaches no provider, saved line or audit
   entry. Hub's `script.run` accepts only a local ID and a digest. The host reads a root-installed file
   under a fixed directory with ownership and link checks on each component, then sends its approved
   bytes to a fixed `/bin/sh -s` by stdin in a restricted transient service. The approval store contains
   only pins. Neither route nor command accepts shell source, an interpreter, a path, arguments or an
   environment. See [protocol 7.13](../backend/hub-link-protocol.md#713-approved-scripts).
   Do not add a third kind of request-defined shell or a stored shell this list does not name, and do not
   "fix" one of them into an argv. A git clone's parent and an
   `init` target go through `gitx.ResolveDir` against `JD_GIT_ROOTS` — the Git page's own boundary — and a
   clone can only create a directory that does not exist. Terminal startup also uses
   a bundled constant bootstrap to load the native prompt; paths remain separate positional arguments. An
   apt command that must first finish an interrupted dpkg run is wrapped in the constant
   `updates.finishDpkgScript`, with the command and its validated arguments as positional arguments. `dockerx` invokes the `docker` binary in three places
   (compose, the streaming runner, `Build`) because the Engine API has no equivalent; all three build argv
   explicitly. A stack's compose argv names its project, files and env files from its containers'
   labels (`dockerx.ComposeProject`), each checked first — a valid project name, an absolute folder,
   every file a regular file under 8 MiB — and refused rather than run when one does not check out; a
   service a verb names must be a name compose accepts (`dockerx.ValidComposeService`), so a value that
   starts with `-` never reaches the argv as a flag. A database dump that is a SQL script is replayed by `dbx` over the dashboard's own
   connection (`dump_script.go`) and never piped to `psql` or `mysql`: each of those runs a shell for a
   line of what it is fed (`\!`, `system`), which would make an uploaded dump that second shell. A
   major-version upgrade runs the servers' own clients inside their own containers through
   `dockerx.ExecPipe`, each an argv with any password in its environment: `pg_dump` read by `pg_restore`
   (an archive, never a script), and `psql` only with statements `dbx` wrote, each one `-c`. The roles'
   script `pg_dumpall` writes is replayed by `dbx` over a connection, as a restored script is. A copy of a
   managed database — a migration rehearsal's, a release's data copy, a preview's branch (`prepareCopy`) —
   is restored the same way: a SQL dump by `dbx` over a connection to the copy's address on its own network,
   a `pg_dump` archive by the copy's own `pg_restore`, and no password on a command line in it (`psql -c`
   reads one from a session setting in `PGOPTIONS`, MySQL's account statements go over the connection, its
   ping reads `MYSQL_PWD`). `TestCopyCodeFeedsNoClientAScriptAndNamesNoPasswordFlag` holds the copy's code
   to that, and `TestNoCommandACopyRunsCarriesAPassword` the commands it runs. The one
   statement that is fed to `psql` or `mysql` on standard input is the host account route's
   (`POST /databases/host/grant`, `handlers_db_host.go`), because it carries a password an argument would
   show every account on the machine: the dashboard writes it, on one line, with the password only inside a
   quoted literal (a dollar quote for `psql`), where neither client reads a command, and a password with a
   control character is refused.
7. Nothing but Caddy binds a routable address in the shipped stack: `docker-compose.yml` pins the
   backend's `JD_ADDR` to `127.0.0.1:${JD_BACKEND_PORT}`, publishes the frontend on `127.0.0.1` alone,
   and puts nothing on the host's network but the backend and Caddy (`scripts/test_compose_binds.py`).
   The program holds a looser rule, and holds it itself: `config.Load` refuses to start on a `JD_ADDR`
   that is not a literal loopback address (a name, `localhost` included, counts as routable) unless
   `JD_ALLOWED_CIDRS` is set, and refuses an allowlist that admits every IPv4 or every IPv6 address on
   such a bind, however it is split. A routable `JD_ADDR` with an allowlist is the operator's
   documented choice for the binary run by hand ([SECURITY.md](../../../SECURITY.md)): the allowlist
   still runs before authentication, and the Security overview reports the socket as a broken
   `ingress` boundary (below). **Agent mode** (`JD_AGENT_MODE`) is the named exception among the
   dashboard's own listeners: its hub is on another machine and must reach it, so an agent is run by
   hand on a routable `JD_ADDR` (the stack's loopback pin leaves it unreachable), under the same
   allowlist rule. It serves that address over TLS that asks every caller for a certificate, and
   without the enrolled hub's pinned certificate it answers `/healthz`, the signed webhooks,
   `/agent/info` and `/agent/enrol` (a one-time token, on the login budget) and nothing else: every
   feature route goes through `httpx.HubOnly`. `TestARoutableAddressWithoutAnAllowlistRefusesToStart`,
   `TestAnAllowlistOfEveryAddressIsRefusedOnARoutableAddress`,
   `TestAgentModeServesTLSThatAsksEveryCallerForACertificate` and
   `TestHubOnlyAdmitsTheEnrolledHubsCertificateAlone` hold the program's half.

   The exceptions below are not the dashboard's own listener. The first:
   a pull request preview is reachable at `https://<node>.<tailnet>.ts.net:<port>` because **tailscaled**
   listens on the host's tailnet address for ports **21000–21999** on the dashboard's behalf
   (`selfcfg.TailnetServe`, `tailscale serve`), forwarding each to a loopback port the dashboard
   published. The preview's container publishes on loopback exactly as production does; the dashboard
   refuses a port in that range that is served with any other target or funnelled to the public internet,
   withdraws a mapping that came back funnelled or whose record could not be written, and at start
   withdraws only a plain loopback mapping in the range that the address table does not vouch for — a
   port no preview owns, or an owned port serving an upstream other than the recorded one. A directory,
   a funnel or any other target of the operator's is never touched, at start, on a failed activation or
   on removal, since restore and withdrawal act only on a mapping whose upstream the row recorded. See
   [preview isolation](../deployments/preview-isolation.md#tailnet-only-addresses). An environment whose
   plan is tailnet-only is published the same way, from the same range and table. Every such mapping,
   a preview's included, goes to the address's front instead of the container — its tailnet gate, when
   the plan names who may open it — a route bound to `127.0.0.1` alone, on host nginx, or on the
   dashboard's own Caddy on the host's network, which publishes nothing and binds every site to
   loopback, so this exception gains no listener on a routable address
   ([tailnet-only deployments](../deployments/tailnet-apps.md)). The front is also what keeps the
   dashboard's session cookie from the application: the address is a port of the name the dashboard is
   reached by, and a browser sends a cookie to every port of its name, so the front, and a deployment
   route serving the dashboard's own name, take the dashboard's cookies out of the request
   ([the dashboard's session cookie](../deployments/tailnet-apps.md#the-dashboards-session-cookie)).
   A container port shared on the tailnet from the Docker pages is the same arrangement on a range
   of its own, **22000–22999** (`selfcfg.TailnetSharePortMin`/`Max`, `internal/tailnetshare`): an
   administrator's choice per port, audited as `docker.tailnet.share`, offered only for a TCP
   publication on `127.0.0.1` of a running container outside the dashboard's own stack, and never
   for a deployment whose live release keeps visitors out at its front (a password on a domain, or a
   tailnet address for named people only), which the share would go round; never
   funnelled, and mapped to a front on loopback (`just-dashboard-share-<id>.conf`) that drops the
   dashboard's cookies before the container sees the request. A share follows its container across
   restarts and releases and is withdrawn while no container it follows publishes the port, so the
   address never reaches a container that took the port after it, or while the container it follows
   is one it may not share any more; the Security page's **previews** boundary check holds the
   share range to the same as the previews'; its start-up sweep withdraws only
   a plain loopback mapping in its own range that no share vouches for
   ([tailnet shares](../backend/tailnet-shares.md)).
   The second exception is Remote Desktop's stream bridge: on a server on a tailnet it publishes a
   block of 20 UDP ports from 40000 on the **tailnet address only**, for WebRTC
   ([Stream mode](../backend/remote-desktop.md#stream-mode)). Nothing is sent on them without a
   stream negotiated over the bridge's WebSocket, which is behind the dashboard's session, and no
   block is published on a server off a tailnet.
   A game server's port is published on loopback like every other deployment publication; publishing
   it on every interface, so players can join, is the operator's explicit choice of bind address under
   the deployment's Runtime settings, warned about in preflight (`game_loopback_only`, `public_bind`)
   and held to the firewall review, and admitting it through the firewall is the Firewall page's own
   audited rule route ([game servers](../deployments/game-servers.md#ports-and-binds)).
   A database's port published from its Network page — on one of the host's own addresses, on every
   interface kept to a list, or to anywhere — is not the dashboard's socket either: it is the operator's
   explicit choice, in the destructive group and audited as `database.access.change`. A list is kept by
   the network module's gateway table, whose prerouting drop runs before Docker's translation, never by
   a host firewall rule that a published port's traffic does not meet
   ([databases](../backend/databases.md)).
   Scale to zero's wake ([sleep when idle](../deployments/scale-to-zero.md#the-wake-socket)) binds no
   network address. Only a sleep-enabled live release or an open sleep stretch needs the socket.
   Host nginx reaches it under `JD_WAKE_SOCKET_DIR` (default `/run/just-dashboard`) and Docker Caddy
   in its own `/config` volume. Until nginx has loaded a path change, the previous socket also serves
   wakes. The socket is owner-only for Caddy and group-writable for a known nginx worker group.
   When the group is unknown other accounts can connect. The dashboard checks kernel credentials
   (`SO_PEERCRED`) and the peer executable via `/proc/<pid>/exe` before answering. What it does — start an application
   asleep by design — is what any visitor's request to the domain does.
   A Cloudflare Tunnel's connector binds nothing at all: cloudflared runs as the managed container
   `just-dashboard-cloudflared` (never a process on the host) with no published port, dials out to
   Cloudflare's edge, and reaches the proxy over a Docker network only it and the ingress share; its
   metrics answer on that network alone. Its token is sealed with `auth.Sealer` as it arrives, never
   returned or logged, and handed to the container through the `docker` client's environment, never its
   argv ([Cloudflare Tunnel](../deployments/cloudflare-tunnel.md)).
   `GET /security/boundary` reports both halves as observed — a dashboard socket other than Caddy's
   on a routable address, no Caddy on the configured port, or a preview port that is funnelled or
   serves anything but a loopback upstream is a broken boundary on the Security overview — but the
   report is evidence, not the enforcement.
8. Store schema changes are additive and tolerate an existing database. `CREATE TABLE IF NOT EXISTS` is a
   no-op against a table that exists, so a **column** added later also goes in `store.addedColumns`, which
   `applyAddedColumns` ALTERs in at open. Every entry needs a `DEFAULT` (SQLite refuses a NOT NULL column
   on a populated table without one) and **no entry is ever removed** — the list is the path from every
   shipped schema to the current one, not a description of the current one.
   `TestNoShippedAddedColumnIsRemoved` holds `addedColumns` to `store/testdata/added_columns.txt`, one
   `table column` line per entry it has held: an entry gone from the code fails, and a new entry fails
   until its line is added. `TestAddedColumnsAllDeclareADefault` checks the `DEFAULT`.

9. A blueprint is data, never a script. `internal/blueprint` parses with unknown fields rejected and
   validates at package initialization, so a built-in that breaks the supply-chain policy cannot reach a
   running dashboard. Install/release/startup/stop steps come from a closed operation vocabulary; there is
   no "run this string" kind, and adding one would be adding a second request-defined shell by another
   name. No blueprint may ship a default credential, publish a database port, declare a stateful workload
   without persistence, download without https plus a size limit and a checksum or declared version
   source, name an uncontained path, or take privilege without a written reason. An install-time file
   is written only inside a volume the definition declares, with generated secrets as references the
   helper fills, and a download is deployable only when a checksum pins it: both are written by a
   short-lived helper container that mounts that one volume (the release's own image for a file, a
   digest-pinned fetch image for a download), never by a host shell or into a host path, and fetched
   bytes are hashed by the dashboard and refused on a mismatch before anything starts. A multi-service
   (Compose) template publishes exactly one port — its public service's, on loopback — keeps every other
   service on private networks the ingress never joins (`internal: true`, with no route out unless the
   service declares egress), takes no privilege, device, host
   network or Docker socket, and carries values only as typed references (`{{secret.…}}`,
   `{{variable.…}}`) that render as interpolations of the deployment's sealed variables, so its document
   holds no value; commands and healthchecks are argv that are never templated, so neither an
   operator's input nor a secret reaches a process list or a shell. The stored document is the server's
   own render of a shipped version or of a template added on this dashboard, never one a client sent
   under a template's name. A template added on this dashboard is held to every one of these rules when
   it is saved, and to more: its id is in the `user-` namespace no built-in may use, so it can never
   stand in for a reviewed definition; it may take no privilege, host network, capability, device or
   Docker socket, since only a reviewed built-in may reach the host; and a source that names it is
   saved with the server's stored copy frozen in, never a definition the client sent. A template made
   from a deployment never opens a secret's value: each becomes an input the next deployment answers.
10. The game console is not a shell. `gameserver.ValidateCommand` refuses anything carrying a shell
    metacharacter, newline or NUL, the command reaches Docker exec as separate argv elements, and player
    actions come from a closed set with the account name validated before interpolation. The same
    validator gates the console route and the scheduler, so a schedule cannot send what the console
    refuses.
11. Requested diagnostics claim only what an owner returned. Unavailable measurements carry a
    reason — never as a healthy result, and never as a problem. A finding that cannot name an action or a
    deep link says which external action is required instead.
12. Linking to a just-dashboard.com account adds no inbound path and no second authority. A command from the
    site runs only if its signature verifies against the site key pinned at link time, it has not expired or
    been seen before, and its kind is within the scope chosen on this server, and each is written to the audit
    log whatever its outcome; the kinds are a closed set that call the services the pages call, and the
    account link is given none of the hub link's kinds of protocol 2: one the site signs, however correctly, is
    refused as a kind this dashboard does not run (hub-link protocol 7.6). Linking,
    changing the scope and unlinking are session-only in the browser (an API key is refused) and root-only at
    the terminal, the heartbeat is a fixed field set that names nothing on the machine below `operate`, and
    the installer never handles a link credential. See [account link](../backend/account-link.md). Claiming and
    releasing a just-dashboard.com address, which publish or withdraw the server's IP address in public DNS,
    are held to the same rule: a browser session of an administrator, never an API key or the assistant, and
    releasing is in the destructive budget. The one other way a claim starts is the person who approves the
    link on just-dashboard.com, or the server's owner there, choosing the address (an offer): the server then
    claims that handle itself with the same signed request from its own address, and never one nobody chose. The certbot hook that proves the address's wildcard reaches the
    backend only on loopback, with a credential the backend writes 0600 into its data directory, and can only
    publish or withdraw a challenge value for this server's own handle ([app domains](../backend/app-domains.md)).
13. The dashboard's assistant is a person's, at the dashboard, and acts as them: no more than their role, and,
    since 0.8.5, no less. Its routes are a session's (a deployment's, a new deployment's, a database connection's,
    `POST /databases/{id}/assistant`, and the server's, `POST /assistant/chat`). Every call it makes is a request through the dashboard's own router under the
    person's own session principal (`s.assistantDispatch`, `httpx.WithAssistant`), so the route's capability
    check, handler rules, rate limit and audit entry apply exactly as to them; the entry records the person with
    actor `assistant`, so what it did reads apart from what they did. The session is read again before every
    step and every call (`Authenticator.Recheck`). **It is no longer narrowed to deploy-key rules**: there is no
    synthetic key, no `assistantRoutes` list and no handler guard that refuses it (`assistantDraftGuard`,
    `refuseAssistantSchedule` are gone). It reaches every route of `/api/v1` the person could call — databases,
    backups, Docker, files, the firewall, users and the rest, including what runs commands on the host
    (scheduled tasks, services, a container's command) — through `api_request`, `find_routes`, a deployment's
    `call_operation` and its shaped reads, and runs a shell line on the host as the terminal would
    (`run_command`, invariant 6), which takes the terminal capability. It works on a deployment's code as a
    developer would (`open_workspace`, `read_file`, `edit_file`, `write_file`, `push_changes`): the files through
    the Files routes as the person, the checkout made and pushed by Local Git's service under `JD_GIT_ROOTS` as the
    folder's owner (the terminal's account, whose home holds `jd-workspaces/`; a dashboard running as root
    refuses a workspace when that account is root or missing, so no workspace #635 makes is root's). **What holds
    is the assistant's own git and the GitHub page's clone, not every git on the folder:** the workspace tools'
    git (`gitx.ForAccounts`, and the relay's checkout side, `accountRunner`) runs as the checkout's account and
    runs as root only in a folder of root's no other account can point elsewhere (`rootsAllTheWay`), so the
    account swapping a workspace for a link cannot make it run what a `.git/config` names as root. The Local Git
    page's own operations on the same folder (its fetch, pull, push, commit and the rest) keep the per-command
    owner fallback they always had (`gitCommand`, `hostexec.AsOwner`): a folder that resolves to one of root's,
    a link the account swapped in among them, is worked on as root there. That is pre-existing, for every
    account-writable Git root, and an open question for the operator. A credential of the dashboard's goes
    only in git's environment for one fetch or push, never its arguments or a file, and **never in a git
    process of the checkout's account or one that reads the checkout's or that account's configuration** —
    this for the assistant's clone, fetch and push and the GitHub page's private clone, the git and git-lfs
    that carry it: they run as the dashboard in a bare repository of its own (`gitx.Relay`, in the data
    folder), with only the dashboard's own Git settings and no hook (git-lfs there also reads the fetched
    commit's `.lfsconfig`, but its endpoints are pinned to the remote's, so nothing in it moves where an object
    or the credential goes or runs a program), and the checkout's account takes or gives
    objects, LFS objects and ref names through a pipe, with no credential, each side as itself in its own
    repository. The Local Git page's own fetch, pull and push carry no credential of the dashboard's: they
    use the account's own. The
    credential is the deployment's own saved token, or for a
    push to GitHub a token of the GitHub page's App narrowed to that one repository and `contents: write`, minted
    only when the person's own connection may push there and revoked after the push; without either the
    account's own Git credentials fetch and push, as the account. A write that would put a
    masked value (`[REDACTED]`) over the real one is refused. What stays out of its reach is a closed list in
    `api/handlers_assistant_routes.go` (`agentExclusion`), each line something no role changes: its own routes
    and those that ask the model; sign-in, password, second factor, passkeys, sessions, letting Just Hub sign the
    account in and minting an API key;
    the [VM](../backend/vms.md) API's cloud connections and choices, provider installation and guest
    changes (review tokens stay out of model input). Local inventory and details are readable. Scoped
    credentials and private jobs require the owning local session. The credential masker includes
    every saved VM connection and refuses an incomplete inventory. VM consoles are also streams.
    The remaining exclusions include
    uninstalling the dashboard, its account link, its hub link and its usage count (invariants 12, 16 and 17 want
    the person's own press); WebSockets and streams; webhooks, the MCP endpoint and other machines' routes. A database connection
    the operator protected is out of every chat's reach as well (`agentProtected`): its own chat is refused by the
    guard, and a call into its routes is answered with why, so nothing in it is sent to a model. What used to be
    refused is asked instead: how much runs without asking is the mode, which the server holds on every press —
    "ask" holds every read and change, "changes" (the default) holds every change and every read that is sent to
    a machine the call names (a lookup, a scan, a probe: `agentReachingReads`, and the shell's `ping`, `dig` and
    kin), since that is how what it has read would leave the server, and **full access runs
    everything the person's role allows, unseen**, which for an administrator includes what a hub session is
    refused because it outlives whoever made it (an account, a key, a sudo rule, a VPN peer, the dashboard's
    settings): holding those routes alone would not keep one from being made, since the shell and file writes
    run unseen there too, so the mode says so where the install's default is chosen (`MODE_DETAIL` on the
    assistant's settings page, "even what outlasts the chat: an account, a key, a sudo rule", which
    `assistant.spec.ts` reads; the chat's own mode menu is one line a mode, at the operator's request on
    27 November 2026, and full access is amber on it while it is on) and
    `TestWhatOutlivesTheChatWaitsForThePersonOutsideFullAccess` holds that in the other two modes each of them
    that makes or changes something waits; a draft's own saves never wait, but committing it, discarding
    it, or a save that changes its source, points a variable at a saved secret or reaches the host waits unless
    the mode is full. Text the model reads can try to talk it into a change, which is why "changes" stays the
    default and who answers takes a session. **Every tool response must be masked before it reaches the
    provider**, in every mode and scope, including shell output. `api/handlers_assistant_mask.go` masks the
    master key, saved server credentials, every deployment's secret values, credential patterns, fields
    named for a secret and key material. An answer that cannot be masked whole is never sent. Other
    sensitive text that these checks cannot recognise may reach the provider. What the person sends
    is theirs and goes as it is: a question's words, what they attach from the SQL editor, and the images pasted
    with it, which masking cannot read (the box says so while one waits). A malformed call never refuses the answer: it is answered
    with what was wrong (`assistant.CheckCalls`). Its saved chats, and the images pasted into them, are their
    owner's alone and sealed with the master key. See [the deployment assistant](../deployments/operator.md).

    A guest console requires a session, `terminal`, an enabled terminal and a same-site upgrade.
    Check the live account, connection revision and selected guest before attaching. Recheck
    authorization after attachment and during the session. An SSH login key is supplied only over
    the socket, requires the expected host fingerprint and is never saved or passed on a command
    line. The Libvirt display asks for an authenticated local graphics socket. Its client never
    selects a VNC address. See [VM access](../backend/vms.md#live-access).

14. A vulnerability scanner reads an image; it never reaches the host. `imagescan.ScanSpec` runs Trivy
    with **no network** (`NetworkMode: none`), no capabilities, a read-only root, no new privileges and
    as nobody (65534), and mounts only the image's `docker save` archive and the database volume
    read-only plus its own report and scratch folders — never the Docker socket, a host path of the
    operator's or a credential. What needs a network is done by the dashboard itself, not the scanner:
    the database is fetched over https from its registry, checked against the digest its manifest
    names, repacked so that only `db/trivy.db` and `db/metadata.json` reach the volume, and copied in
    through a container that is created and never started; a base image is pulled by the daemon, by
    digest, as a build pulls it. The scanner image is pinned by tag and index digest. To tell which Node
    packages an application runs, the dashboard reads the same archive itself, as data
    (`imagescan.ReadNodeGraph`): only `package.json` files and `node_modules` links, each bounded,
    nothing extracted to disk and nothing in the image run. Scanning changes
    nothing a release runs: a rebuild is offered as the runs route's own `force_build`, gated and
    audited as any build is. See [image vulnerabilities](../deployments/image-vulnerabilities.md).

15. Railpack's planner reads a checkout; it never reaches the host. `deploy.railpackPrepareSpec` runs
    the pinned Railpack image (tag and index digest) with the build root mounted **read-only**, a fresh
    output folder of its own, no capabilities, no new privileges, a read-only root, bounded memory, CPU
    and processes, and never the Docker socket, a host path of the operator's or a credential. It has
    Docker's bridge network, as a build has, because Railpack downloads its pinned mise release and
    resolves language releases; it runs as root inside the container only because the checkout is a
    root-only 0700 tree, and with every capability dropped. Build variables reach it by name only,
    except plain `RAILPACK_*` ones, which configure the plan; their values reach the build as BuildKit
    secret mounts, as a recipe's do. A Railpack plan runs only in BuildKit, like a Dockerfile's steps.
    See [Railpack](../deployments/recipes.md#railpack).
16. The usage count reports nothing without an administrator's yes, given in a session and audited, and an API
    key cannot give it. The report is the three fields of `usageping.Report` with no identifier, at most once per
    UTC day, and a redirect is never followed. `JD_USAGE_PING=false` or `JD_ACCOUNT_LINK=false` stops it, and an
    agent has none. See [the usage count](../backend/usage-ping.md).
17. Connecting to a Just Hub adds no inbound path and no second authority, as invariant 12's link does not,
    except hub sign-in: with `JD_HUB_SIGNIN=true` (off by default) the hub signs single-use tickets that this
    server redeems at `POST /api/v1/auth/hub/enter` for accounts that opted in, within the limits of
    [the exception to invariant 2](#the-exception-hub-sign-in). Otherwise it is
    outbound only. Every link exchange is a request from this server to one machine on its own tailnet, dialled only
    inside `100.64.0.0/10`, over TLS verified for the hub's MagicDNS name, never following a redirect; the hub's
    one call the other way is the discovery probe `GET /api/v1/hub/hello`, behind the allowlist, which names
    nothing but whether this server can be connected. A command from the hub runs only if its signature verifies
    against the hub key pinned at approval, which no heartbeat reply can add to, end or replace
    (`IgnoreAnnouncedKeys`: a new hub key needs a new link), it has not expired or been seen before, and its kind
    is one of the closed set of protocol 7.1, or one of the hub link's own kinds of protocol 2 (7.6), within the
    scope chosen and enforced on this server. Each is audited as `hub:<hub name>` whatever its outcome.
    Destructive kinds draw on the hub's own budget. **Protocol 2 is a deliberate widening, approved by the owner** (the
    hub's Decision D10 of 4 December 2026): it lets a hub ask for what protocol 1 promised it never touches,
    each behind one of the named capabilities, `packages`, `reboot`, `ssh.keys` (which amounts to a shell on the
    server, and its switch says so), `backups.partner`, `backups.verify`, `site.check`, `logs.drain`, `apps.transfer`, `apps.deploy` and `script.run`
    (protocol 7.5). Each is off on every server until an administrator turns it on in a browser session of
    this dashboard (never an API key, a hub sign-in session or the assistant), audited `hub.capability.on` and
    `hub.capability.off`; a kind of protocol 2 whose capability is off is refused before its arguments are
    read; turning one off never undoes what was done, and unlinking turns every one off.
    `script.run` also requires the enabled bootstrap administrator (user 1) for approval, a local session
    for its switch and every review, `maintain` for every run, and a separate save and approval on the
    same link. The destructive budget, one running job, a 25-minute deadline and the unprivileged systemd
    policy bound execution. A file or policy change invalidates the pin. Disable or unlink deletes it.
    No script body, command output or raw error is sent to the hub. `ssh.keys` reaches only
    `root` and accounts with a login shell and a UID of 1000 or more, never the dashboard's own (`jdpeer-*`, the
    account it runs as), writes a public key line held to exact rules with no options, and refuses to remove a
    key that would leave an account no other way in over SSH (protocol 7.9.2).
    A public site check (`site.check`, protocol 7.11) is a separate, credential-free GET at `operate` or above.
    Before connecting, including after every redirect, reject the entire hop if **any** address is non-public.
    Check literals too, reject zones, unmap IPv4-mapped IPv6 and dial only checked numeric addresses.
    Neither the hub connection nor an environment proxy may carry the GET. Never return page contents,
    headers or raw network errors.
    Command results and heartbeats leave out credentials, including the hub's own ingest token.
    At `operate`, [`logs.drain`](../backend/hub-link-protocol.md#712-deployment-log-drain) lets the hub
    set or remove one HTTP drain for all projects. This sends application output and request
    records, which may themselves contain secrets. The token is sealed like any drain header, omitted
    from audit even on a refusal, and sent only to the linked hub's exact HTTPS ingest path through
    its pinned transport. No ordinary edit can retarget it. Keep the destination and credential in a
    sealed format the manual reader cannot use, with no ordinary streams or endpoint, so rolling
    back to 0.9.22 cannot send logs outside the link. Turning off the switch leaves the drain
    running. Unlinking deletes it in the link transaction. A managed drain takes only records after
    its most recent activation. Check that activation, the enabled state and the sealed credential
    before each automatic batch, even if the manager has not reloaded. An app definition omits secret values
    (protocol 7.10). An archive
    key never passes through the hub, not even sealed: `backup.key.seal` (protocol 7.10.6) takes only a keeper's
    id, which must be a peer this server's own partner jobs already write to, reads the recipient from that keeper
    over the partner job's own SFTP link (its own key, the pinned host key, a tailnet address), refuses this
    server's own recipients, spends the destructive budget and writes the sealed file back over that link; its
    answer is the recipient alone. The keeper's recipient file is root's at the top of the sender's chroot, so the
    sender's account cannot change it, and the sealed file it receives in `/transfer` is read once without
    following a link, only as a regular file of at most 8 KiB. The receiving `project.restore` opens it in memory,
    imports it only after making its own key so it can never become this server's own, restores only an
    encrypted archive of the job the hub names. A supervised restore holds the run to the source stop cutoff.
    The optional exact form requires the authenticated partner receipt, matching ciphertext, manifest
    and captured production definition digests, and an isolated, content-checked spare with outbound networking disabled and verified cleanup.
    An uncertain Docker create retains cleanup responsibility. Its drill cannot publish a project, even
    on downgrade. A signed source observation requires the same healthy, running release. Promotion
    may write only fresh volumes reserved for the verified revision. An interruption after promotion
    starts requires reconciliation. Both forms take only the
    roots whose volume the template names (or, for an older template, whose name has its shape), each held to the
    moved project's own slug, reads the kept folder's files only as regular files with one name, from a copy
    proven against its manifest, and writes only into volumes it made with its `io.just-dashboard.hub-restore.*`
    labels for the very project or draft its record names, each from an archive root that is a directory, within
    the filesystem's room less 256 MiB and its free inodes less a twentieth, emptying one again only while its
    project has never had a deployment run, and never adopting a project of the name its record did not name
    (7.10.7). The slug is the template's word and the template is the hub's, as is the image a copied or restored
    app runs: with `apps.transfer` on at both servers the hub decides which backed-up volume a restore takes
    and what runs on it, and the switch says so (7.5). A run adopted from a kept folder is never restored in place from the Backups page. Of those kinds,
    `packages.upgrade` runs the Packages page's own upgrade command and `host.reboot` asks the host's systemd
    through `hostexec` with the fixed argv `systemctl reboot` (`hostpower`, the dashboard's only reboot); each takes
    one boolean, so nothing from the hub reaches a command line, and each spends the destructive budget. A secret
    app input is refused in a deployment command's arguments. A project that needs one is left as a draft
    for a person on this server. A deployment the hub opens is preflighted without host authority, as a deploy key's is, and takes
    neither this dashboard's own name nor a domain another project's plan names without a person (protocol
    7.10.2). **Backup partners** (`backups.partner`, protocol 7.9.3) are the one way the hub makes an account on a server: `jdpeer-…`,
    a system account with no password, no shell and one key with `restrict,command="internal-sftp"`, held by its own `Match User` block (in
    a drop-in of its own, tested with `sshd -t` and `sshd -T` for loopback and tailnet connections and put back on failure) to `internal-sftp` inside a
    root-owned chroot, with every forward, tunnel and TTY off; the System users page refuses every write to it. A
    partner job writes only to a tailnet address, checked when it is made and again each time it connects, with the
    keeper's host key pinned from the pairing, and is always encrypted with this server's archive key, which an edit
    cannot turn off: the keeper holds ciphertext. Partners' writes pause under the keeper's disk floor (the larger of 2 GiB and 5%), checked every 15 seconds, so they stop short of filling the disk the store is on; what a sender writes between two checks is the limit. The sender's private key is sealed with the master key and never
    leaves the server. **The hub's
    machine is pinned as well**: the `StableNodeID` WhoIs gives for its address at connect, checked before
    anything is sent (at each connector start, whenever the dialled address changes, at least every five
    minutes, and before every poll of a pending request); another machine at that name is sent nothing and
    the link goes idle, as does a stored address the tailnet rule refuses at start, and an idle link stays idle
    in the store until a person disconnects. Only that check, against the pinned node, lets a request through:
    the URL check before Connect compares the name alone and changes nothing, before anything is pinned the
    machine WhoIs names must bear the hub's name, and a check that cannot run for want of an address sends
    nothing. Connecting, cancelling, changing the scope and disconnecting are session-only in the browser (an
    API key is refused) and root-only at the terminal, where the hub's one-time
    token is read only from standard input. Everything the hub sends for display (notices, fleet names, its
    name, its error messages) is shown as plain text attributed to the hub, never as this dashboard's own
    prompt or where the dashboard speaks for itself (the tab's title and the rail's wordmark name the server by
    its own host name, not the hub's name for it), and an address it hands over (another server's endpoint, a
    notice's link) is opened only by a link with `noopener noreferrer`, so no opener and no referrer go with
    it: the switcher's links open in this tab (a new one on a modified click), the palette and a notice's link
    in a new tab. While the
    link is idle nothing links to the stored hub address at all, since it may answer on the machine that was
    refused. See [hub link](../backend/hub-link.md) and its [protocol](../backend/hub-link-protocol.md).
18. A build reaches no more than its release will. A build whose values name a linked database runs on
    the environment's own builder, named after its database network (`jd-build-e<environment>-db-<key>`),
    joined only to the networks `NetworksForRuntime` gives that environment's release, under the same
    isolation refusals; its steps
    share the builder container's network namespace, never the server's, and `--network=host` is used by
    no build. The BuildKit image is pinned by digest and two environments never share a builder. Between
    builds the builder waits at most 15 minutes running no build and listening on no port of the network;
    the next build matches its networks to what that build's release may reach before starting on it, and
    removing the environment's networks removes it first. A migration or seed run
    before the build is the plan's own command (the start command's migration, an image release task's,
    detection's seed), with the values that step would get anyway as BuildKit secrets; a seed runs only on
    databases holding no row, and a plan's backup gate is checked first. See
    [database networks](../deployments/database-networks.md#builds-that-read-their-database).

## Invariant 2: what two-factor still guarantees

Two-factor used to be unconditional, and the reasoning was sound for the install the product was first
written for. It was wrong for the one it is actually installed into: this dashboard is reachable only
over a tailnet or an ssh tunnel, both of which authenticate the network before a packet reaches the login
page, and making an authenticator app compulsory turned the first ninety seconds of a single-operator
install into a chore that could not be skipped.

What did **not** change, and must not:

- An account with `totp_enabled` is asked for a code at every sign-in on this server, whatever
  `JD_REQUIRE_2FA` says, the one documented exception being a hub sign-in ticket
  ([below](#the-exception-hub-sign-in)). `Service.Login` decides on the account, not on the policy.
- A session that owes a second factor is never elevated. `httpx.Authenticator.resolve` refuses it
  everywhere but the 2FA routes, exactly as before.
- Where `JD_REQUIRE_2FA` is true, an account with no authenticator gets a password-only session that
  reaches nothing but enrolment — the old behaviour, unchanged.
- Turning an authenticator off is the account holder's own action, requires their password, and is
  refused outright by `Service.DisableTOTP` where the policy demands one. Regenerating recovery codes
  takes the same password, since a recovery code passes for the authenticator.
- Setup, enrollment confirmation and code verification share one account-scoped attempt budget, and so
  does every form that asks a session for its password again. Five wrong codes for an account lock its
  second factor for fifteen minutes (`totp_failed_count`, `totp_locked_until`), whichever route they
  came through and whichever kind of code they were; while it is locked a right code is refused too. Only
  an accepted code ends the count: a password or passkey sign-in does not. An administrator's reset,
  turning the authenticator off and a password reset at the host clear it.
  Enrollment cannot be used again after TOTP is enabled. An accepted TOTP counter or recovery code is
  consumed atomically with session elevation; another session cannot reuse it.
- A passkey replaces the password and nothing else. A passkey sign-in starts its session through the
  same `auth.startSession` a password sign-in does, so an enrolled account still owes its code (the
  session reaches only the 2FA routes until it is given) and `JD_REQUIRE_2FA` still decides only
  whether an unenrolled account may sign in. A passkey is never counted as the second factor; making
  it one would be a change to this invariant, and is not made. See
  [passkeys](../architecture/runtime-boundaries.md#passkeys).
- A temporary password does not grant feature access. After required factors, only authentication
  status/logout and the session-only password change are available until `must_change_pw` is
  cleared. API tokens cannot bypass this restriction. The factors come first: under `JD_REQUIRE_2FA`
  an account made with a temporary password enrols from its partial session and then changes the
  password, and from then on the 2FA routes refuse its session with `403 password_change_required`
  (`httpx.RefuseOwedPasswordChange`, before a guess is spent) as every feature route does
  (`resolveWithPasswordChange`). `api/password_change_order_test.go` holds both orders.

Two deliberate loosenings. The first: with the policy off, an account that has never enrolled signs in
on a password alone. `auth.Service.Login` elevates that session at creation, and `ResolveSession`
completes a session that was left half-authenticated when the policy changed under it — without that,
turning the setting off would strand everyone who was mid-flow with a session that can never be
elevated. The second is hub sign-in, [below](#the-exception-hub-sign-in), within its own limits.

### The exception: hub sign-in

Hub sign-in ([hub-link-protocol.md section 9](../backend/hub-link-protocol.md#9-hub-sign-in-version-1-off-by-default),
implemented as [hub-link.md "Hub sign-in"](../backend/hub-link.md#hub-sign-in)) lets a person open this
server from the Just Hub it is linked to and land on it signed in. A ticket the hub signs starts a
**complete** session (`twofa_passed = 1`, `auth_method = 'hub'`) for an account with an authenticator
without asking it for this server's code. That is a weakening of this invariant, made on purpose, and it
is allowed only while all six of these hold:

1. **The operator turned it on.** `JD_HUB_SIGNIN=true`, set by root in `.env`. It defaults to `false`,
   counts as off while `JD_HUB_LINK=false`, and with `JD_HUB_LINK_TEST_ORIGIN` set the backend refuses to
   start unless it was built with `-tags hublinktest`, which release builds never are (`config.go`).
2. **The account holder opted in**, from a complete session on this server that a ticket did not make,
   with the password and, where the account has an authenticator, a current code
   (`PUT /api/v1/account/hub-signin`, checked by `auth.Service.VerifyReauthentication` on the account's
   shared guess budget, the code's step used up). Each account decides for itself.
3. **One hub user.** The grant (`hub_signin_grants`) names one hub user, and only that hub user's tickets
   open the account. A hub user name names one person for the hub's whole life.
4. **The hub's own second factor is fresh.** The ticket's `mfaAt`, under the pinned hub key, is the hub
   user's last TOTP code in the hub session that asked, at most 600 seconds before the ticket was made. A
   recovery code on the hub does not count.
5. **Nothing on this server says no.** The account is not disabled, not locked (`locked_until`,
   `totp_locked_until`), does not owe a password change, and is not unenrolled while
   `JD_REQUIRE_2FA=true` (`auth.Service.StartHubSessionTx`).
6. **The device that asked uses it.** The ticket names the hub session's tailnet login and the
   `StableNodeID` of the device that asked; WhoIs of the browser's address must name both, unless the
   browser is on loopback (an SSH tunnel) or tailscaled cannot be asked (`tailnetgate.ErrUnavailable`: no
   answer, or an error status), which the audit entry records. A tailscaled that answered but named no
   node or no login (`ErrNoIdentity`) was asked, and the device is refused.

The ticket itself is checked in the order of protocol 9.7 (`hublink.checkTicket`, `checkDevice`,
`Service.redeem`): the shape, a pinned hub key not past its end, the Ed25519 signature over the exact
payload segment before any JSON is read, the payload's JSON rules (scanned token by token, so a key in
another case, a repeated key or a `null` is refused), this hub and this `serverId`, its time with 30
seconds of grace (accepted for at most 120 seconds), the hub's second factor, the device, and then its
nonce, spent in a statement that commits on its own (`hub_signin_tickets`), so it opens one session at
most. The grant, the account and the new session are one write transaction.

**What a hub session cannot do.** It lasts at most two hours (one hour idle), and
`httpx.RefuseHubSession` refuses it with `403 hub_session_not_allowed` on every route that creates,
changes, rotates, imports or exports a credential, creates or changes a link, or changes the
dashboard's own settings, because what it made would outlive the session and the grant. Exporting includes a read: a `GET` that shows a stored secret
is refused as an export is. `TestEveryCredentialAndLinkRouteRefusesAHubSession`
(`api/hub_session_routes_test.go`) walks the router and fails unless exactly these carry it, and
`TestTheDocumentedRouteTablesAreHubSessionRefused` reads this table and the protocol's and fails when
either names a route the router does not refuse, or leaves one out:

| What | Routes, under `/api/v1` |
| --- | --- |
| API, MCP and deploy keys | `POST /tokens/`, `POST /tokens/mcp`, `POST /tokens/deploy`, `PUT /tokens/{id}/connections` |
| Dashboard accounts | `POST /dashboard-users/`, `PATCH /dashboard-users/{id}`, `POST /dashboard-users/{id}/reset-totp`, `DELETE /dashboard-users/{id}` |
| The caller's own credentials | `POST /account/password`, `POST /account/recovery-codes`, `POST /account/2fa/disable`, `POST /auth/2fa/setup`, `POST /auth/2fa/enable`, `POST /auth/2fa/verify`, `POST /account/passkeys/register/begin`, `POST /account/passkeys/register/finish`, `PATCH /account/passkeys/{id}`, `DELETE /account/passkeys/{id}` |
| Linux accounts and their keys | `POST /system-users/`, `PATCH /system-users/{name}/`, `PUT /system-users/{name}/sudo`, `POST /system-users/{name}/password`, `POST /system-users/{name}/keys/generate`, `POST /system-users/{name}/keys`, `PATCH /system-users/{name}/keys`, `POST /system-users/{name}/keys/import`, `POST /system-users/{name}/keys/copy`, `POST /system-accounts/bulk`, `PATCH /system-accounts/groups/{group}` |
| Database users and roles | `POST /databases/{id}/server/roles`, `PUT /databases/{id}/server/roles/{name}`, `POST /databases/{id}/server/roles/{name}/grant`, `POST /databases/{id}/server/roles/{name}/privileges`, `POST /databases/{id}/mongo/users`, `PUT /databases/{id}/mongo/users`, `POST /databases/{id}/mongo/users/grant`, `PUT /databases/{id}/redis/acl/{name}`, `PUT /databases/{id}/redis/config`, `POST /databases/host/grant` |
| Database passwords and data copies | `GET /databases/{id}/url`, `POST /deploy/{id}/environments/{env}/releases/{release}/data-copies`, `GET /deploy/{id}/environments/{env}/data-copies/{copy}/url` |
| Proxy basic-auth users | `POST /proxy/auth-files/`, `POST /proxy/import/npm`, `POST /proxy/import/npm/apply` |
| External host heartbeat | `PUT /system/alerts/heartbeat`, `POST /system/alerts/heartbeat/test`, `DELETE /system/alerts/heartbeat` |
| Deployment secrets and saved credentials | `POST /deploy/`, `POST /deploy/{id}/environments/{env}/triggers`, `PUT /deploy/{id}/environments/{env}/triggers/{trigger}`, `POST /deploy/{id}/environments/{env}/triggers/{trigger}/rotate-secret`, `POST /deploy/{id}/rotate-secret`, `POST /deploy/credentials`, `PUT /deploy/credentials/{id}`, `POST /deploy/secret-stores`, `PUT /deploy/secret-stores/{store}`, `POST /deploy/notifications`, `PUT /deploy/notifications/{channel}`, `POST /deploy/log-drains`, `PUT /deploy/log-drains/{drain}` |
| Deployment secret variables | `GET /deploy/{id}/env/reveal`, `GET /deploy/{id}/environments/{env}/variables/{name}/reveal`, `POST /deploy/{id}/environments/{env}/variables/{name}/generate`, `POST /deploy/{id}/environments/{env}/variables/{name}/rotate`, `GET /deploy/shared-variables/{name}/reveal`, `GET /deploy/{id}/shared-variables/{name}/reveal` |
| A smart stack's one login, read and changed | `GET /deploy/{id}/stack/credentials/{name}/reveal`, `PUT /deploy/{id}/stack/login` |
| Git and GitHub | `POST /git/github/auth/device`, `POST /git/github/auth/device/{id}`, `POST /git/github/auth/token`, `POST /git/github/auth/configure`, `POST /deploy/github-app/manifest`, `POST /deploy/github-app/callback`, `POST /git/forge/account`, `POST /github/app/manifest`, `POST /github/callback`, `POST /github/connections/authorize`, `POST /github/connections/device`, `GET /github/connections/device/{flow}`, `DELETE /github/connections/{connection}/repos/{owner}/{repo}/` |
| DNS credentials, tunnels and TLS keys | `POST /certificates/dns-credentials`, `POST /certificates/import`, `POST /certificates/export`, `POST /network/dns/services/`, `PUT /network/dns/services/{id}`, `PUT /proxy/tunnel/`, `POST /proxy/tunnel/create` |
| Network peers and check machines | `POST /network/vpn/wireguard/{iface}/peers`, `PATCH /network/vpn/wireguard/{iface}/peers/{id}`, `GET /network/vpn/wireguard/{iface}/peers/{id}/config`, `POST /network/vpn/archive/{file}/restore`, `POST /network/external/enrollments` |
| Personal cloud VM credentials | `PUT /vms/{provider}/connection`, `DELETE /vms/{provider}/connection` |
| Remote Desktop | `POST /remote-desktop/computers`, `PUT /remote-desktop/computers/{id}`, `POST /remote-desktop/computers/{id}/stream/pair` |
| Backups | `POST /backups/key/import`, `POST /backups/key/export`, `POST /backups/`, `PUT /backups/{id}`, `POST /backups/import` |
| Assistant settings and provider keys | `PUT /assistant/providers/{preset}`, `DELETE /assistant/providers/{preset}`, `POST /assistant/providers/{preset}/activate`, `PUT /assistant/preferences`, `PUT /databases/assistant`, `DELETE /databases/assistant` |
| The account link | `POST /dashboard/link/`, `DELETE /dashboard/link/request`, `PUT /dashboard/link/scope` |
| The just-dashboard.com address (JD 0.9.1) | `PUT /dashboard/link/domain/`, `DELETE /dashboard/link/domain/`, `PUT /dashboard/link/domain/settings`, `POST /dashboard/link/domain/certificate` |
| The hub link | `POST /dashboard/hub`, `DELETE /dashboard/hub/request`, `PUT /dashboard/hub/scope`, `PUT /dashboard/hub/capabilities/{name}`, `GET /dashboard/hub/scripts`, `PUT /dashboard/hub/scripts/{id}`, `DELETE /dashboard/hub/scripts/{id}` |
| Hub sign-in | `PUT /account/hub-signin` |
| The dashboard's own settings | `PUT /dashboard/config`, `PUT /dashboard/features` |

This is the protocol's table (section 9.9), which its first version did not hold whole: the walk of every
write route found seventeen more that its rule covers, and the protocol lists them since (errata HL-3,
route walk): `POST /git/forge/account` (a saved Git host token), `POST /databases/host/grant` and
`POST /databases/{id}/server/roles/{name}/privileges` (a database login and its rights),
`POST /system-accounts/bulk` and `PATCH /system-accounts/groups/{group}` (Linux accounts, and group
membership such as `sudo` or `docker`), the two WireGuard peer routes and the restore of an archived tunnel
(a peer's key lets a device onto this server's network), `POST /network/external/enrollments` (the token a
machine that runs external checks enrols with, after which it keeps calling this server's probe-agent
routes), `PUT /proxy/tunnel/` and `POST /proxy/tunnel/create` (Cloudflare tunnel tokens), the two DNS
service routes (a DNS server's saved API credential), the backup job routes (a destination holds
credentials of its own) and `PUT /assistant/providers/{preset}` (a provider's API key). The two `DELETE`
rows the table lists are refused as well, although the rule leaves deletions open, because the table names
them. A second walk, of every route that shows a stored secret and of every write route again (errata
HL-3, second walk), found seventeen more: `GET /network/vpn/wireguard/{iface}/peers/{id}/config` (a peer's
private key: the key that adding the peer is refused for), `GET /databases/{id}/url` (the connection
string, with its password), `PUT /databases/{id}/redis/config` (`CONFIG SET` reaches `requirepass`,
`masterauth` and the ACL file, which the refused ACL route exists to keep), the production data copy's
two routes (making one makes a database login with a new password; its address is that password), the
six routes that reveal, generate or rotate a deployment's secret variable, `POST /deploy/` (a new
project's webhook secret, which starts its commands from anywhere), NPM's import and its preview (an NPM
database's access-list users and passwords, written as basic-auth password files), and Remote Desktop's
computer routes and stream pairing (a remote machine's saved sign-in, and a client certificate that
machine trusts). `TestEveryRefusedRouteAnswersAHubSessionWith403` sends a hub session to each of them.
The test budgets one API request per route and one to confirm the session still works. This keeps the
general rate limit from hiding a missing refusal when the list exceeds one burst.
A route added later that the rule covers joins the list, the test, the protocol's table and this table in
the same change. Every second-factor route is refused, `POST /auth/2fa/verify` with the rest, which the
end-to-end run of hub sign-in found still open: a hub session is made complete and never owes a code, and a
code given from one would turn it into an ordinary session that none of these limits reach. The
middleware refuses it before the handler spends a guess from the account's budget, so a right code from a
hub session is neither counted nor audited as a wrong one
(`TestAHubSessionIsRefusedTheCodeRouteBeforeAGuessIsSpent`); `auth.elevateTx` still leaves a hub session
as it is, should another caller ever reach it. The final review found the dashboard's own settings open
too: `PUT /dashboard/config` writes `JD_ALLOWED_CIDRS`, the address it binds, `JD_REQUIRE_2FA`, the
session lifetimes and `JD_TERMINAL_ENABLED`, all of which outlive the session, and turning
`JD_REQUIRE_2FA` off would loosen condition 5 above, under which the session was opened. It is refused
since, and takes a session (`RequireSession`), so an API key cannot change them either
(`TestOnlyASessionChangesTheDashboardsOwnSettings`). Restarting on the configuration already on disk
stays open.

What stays open to a hub session, because it only takes power away: disconnecting either link,
`POST /dashboard/hub/sync`, removing a sign-in grant, revoking sessions, deleting a key, user, credential
or channel, and signing GitHub out.

**What it leaves in the audit log.** Every request a hub session makes is audited as actor
`hub-session` (the assistant acting in one stays `assistant`) with its hub user and the session's id
(`audit_log.hub_user`, `session_id`), and that id is the `sessionId` of the `hub.signin` entry that
opened it. The same account in a session of this server's own is `session`, with neither. One builder
writes who acted on every entry for a principal (`httpx.principalEntry`; `httpx.AuditEntry` for a
handler that writes its own: a socket at open, a read before it runs, an outcome after the response),
so the mutation middleware, `AuditRead`, `recordAudit` (a terminal, a container's shell, a Remote
Desktop session) and the rest cannot leave the hub out
(`TestAHubSessionIsAuditedApartFromTheSameAccountsOwnSession`,
`TestWhatAHubSessionDoesIsAuditedApartFromALocalSession`). The device check makes a hub session's
address the device the person uses here, so without this the trail could not tell what a taken-over
hub did from what the person did.

**When it ends.** A hub session lives only while what made it still holds. Every one of these is a write
transaction that also revokes the hub sessions it ends, so a redeem either commits first and is revoked,
or finds nothing to stand on:

- the account's grant ends: the account or an administrator removes it, the account replaces it, its
  password changes or is reset, its authenticator is enrolled, replaced, reset or turned off, it is
  disabled or deleted, or all its sessions are revoked (`auth.endHubGrantTx`, inside each of those
  changes' own transaction);
- the hub's heartbeat reply no longer offers its hub user, or offers no sign-in at all (`hublink.onReply`,
  in the transaction that keeps the reply, and only for the link the reply came from);
- the link ends (disconnect, removal in the hub, a new link): every grant, every ticket record and every
  hub session go with it (`hublink.onClear`, in the engine's clearing transaction);
- the link goes idle, because its address fails the URL rule at start or another machine answers at the
  hub's name: every hub session is revoked in the write transaction that stores the idle flag, and the
  grants stay unusable (`hublink.goIdle`, `revokeHubSessionsTx`). The flag is kept in the stored link,
  so every later start finds the link idle without deciding again, and refuses hub sessions, redeems and
  new grants until a person disconnects, even once the address passes the rule again;
- `JD_HUB_SIGNIN` or `JD_HUB_LINK` is found off at start: every grant, ticket record and hub session is
  deleted before the API serves its first request, and if that cannot be written the backend does not
  start (`hublink.PrepareSignIn` from `api.Server.Start`).

And every time a hub session is resolved, `auth.Service.ResolveSession` asks `hublink.checkHubSession`
again: both switches on, the link stored and not idle, and a grant for this account and this link whose
hub user is the session's and that is not newer than the session. A revocation that was missed cannot
keep one working; without the check installed, no hub session resolves at all.

A socket is authenticated once, at the upgrade, and nothing in the request path looks at it again, so
the sockets a hub session opens are tied to it: every socket `wsx.Upgrader` opens goes through the API's
`wsx.Guard` (`api/hub_session_sockets.go`), as do the Remote Desktop stream bridge's proxied sockets
(`guardHubStream`). One a hub session opened (a terminal, a container's shell, a log or event tail, a
Remote Desktop session or stream) closes at the session's expiry, at once when a revocation of hub
sessions commits (hublink's `SessionsEnded`, after each event above), and otherwise at its next check,
every 15 seconds, through `auth.Service.CheckSession`, which runs every check `ResolveSession` does
without counting as use. `TestAHubSessionsSocketsEndWithIt` holds every event above to it.

**What it costs, plainly.** With hub sign-in on, whoever takes over the hub can open a session as every
account that opted in, from a device on the tailnet, and do what that account can. The route list above
stops the dashboard's own forms from minting, changing or revealing lasting credentials; it does not
contain the general tools. The Files page reads every file under `JD_FILE_ROOTS` (`/` by default) as
root, for every role, so any hub session can read every credential on disk (`/etc/shadow`, SSH private
keys, WireGuard configurations, a project's `.env`, this dashboard's own `.env` with `JD_MASTER_KEY` and
its database). With `file.write` (the `admin` and `limited` roles) it writes any file as root
(`files.WriteChecked` has no deny-list), so it can plant an SSH key in `authorized_keys` or a sudoers
rule; and an administrator's session has the terminal. For those roles a hub session is as good as root,
and for every role it reads what root reads. Ending hub sign-in ends the hub's sessions; it does not undo
what was done in them; the audit log says what was. Without it, a taken-over hub is limited to its
scope's commands. That is why it is off by default and needs the operator, the hub's owner and each
account holder, and why the opt-in screen says so.

**The review.** Condition 1 of protocol 9.1 asks for a written security review before a release turns
this on. The review of JD 0.8.5, item by item against protocol 9.12 with the code and test for each and
the residual risks above, is
[docs/audits/2026-11-05-hub-signin/security-review.md](../../audits/2026-11-05-hub-signin/security-review.md);
the owner signs it there before `JD_HUB_SIGNIN=true` is set on any server.

## Invariant 3: which routes take a typed phrase

Typed confirmation is reserved for eight deletion operations:

- Permanently deleting an archived deployment project (`DELETE /deploy/{id}/permanent`) requires the
  project's name. Archiving a project is reversible and uses ordinary confirmation.
- Dropping an entire database (`DELETE /databases/{id}/database`) requires the database name.
- Taking down a Docker Compose stack requires the stack name, through both the HTTP and WebSocket
  actions. The other Compose actions use ordinary confirmation. The dashboard's own stack is refused
  every Compose action and a save of its file before any confirmation is asked for (`409 own_stack`,
  audited as a failed attempt), whatever the caller, the runner as an error frame on its socket; its
  updater and Restart the dashboard run Compose themselves, not through these routes. The runner holds
  the action its query names to the ones Compose is run for before it names an audit entry, so an
  unknown one is refused (`400`) and audited as `docker.stack.run`, never under the request's name.
  Every step pins the project name that passed these checks and holds the job lock. Without a
  container label, a name that depends on interpolation or changes on disk refuses the action.
  The stack page starts once by POST. The compatibility socket starts only after the origin check and
  upgrade. Every `docker.compose.` job requires `system.admin` for listing, reading, streaming and
  cancellation, even if a record names a weaker capability. Its transcript can carry interpolated
  secrets, so the store seals the record and the outcome audit omits output and error text.
- Removing a managed Compose stack from an archived deployment's removal plan requires that stack's
  name. The same plan presents volumes, paths, containers, and other managed resources with ordinary
  confirmation. The remover acts only on a deployment's own project name (`jd-e<id>`) and refuses one
  under which any container lacks that deployment's labels, so a stack started by hand under the same
  name is never taken down with it. Where compose cannot read the project, it is taken down by its
  labels, and only the networks compose made for it (`com.docker.compose.network`) go, never one
  made by hand under its name; volumes stay.
- Deleting a Git checkout from the server (`POST /git/repository/delete`) requires the checkout's
  directory name, because the uncommitted files, stashes and unpushed branches it holds exist nowhere
  else. Its preview (`GET /git/removal`) counts them first, and a root, the dashboard's own install,
  a repository with worktrees or other checkouts inside it, and a locked worktree are refused before
  the phrase is asked for. Removing a clean linked worktree through `/git/worktree/remove`, deleting a
  branch, and every other Git deletion keep ordinary confirmation.
- Uninstalling the dashboard with a wipe (`POST /dashboard/uninstall` with `mode: "wipe"`) requires
  the server's host name, because it removes every deployment with its managed volumes and paths and
  deletes the dashboard's database and the key it is sealed with. Uninstalling and keeping everything
  takes ordinary confirmation: running `install.sh` again restores the dashboard as it was.
- Deleting a repository on GitHub from the GitHub page
  (`DELETE /github/connections/{connection}/repos/{owner}/{repo}`) requires its full name,
  `<owner>/<name>`, because GitHub removes the code, issues, pull requests and settings with it and
  the dashboard holds no copy. It also needs the repository's `delete` ability (the person's admin
  role there and the App's Administration grant), checked before GitHub is asked. Deleting a branch,
  removing a collaborator and changing visibility keep ordinary confirmation.
- Deleting a host account along with its home directory and no archive (`DELETE /system-users/{name}`
  with `home=delete`) requires the account's name, because what a person keeps in a home exists nowhere
  else. Its preview (`GET /system-users/{name}/removal`) counts it first. Keeping the home, or archiving
  it to a root-only tarball first, takes ordinary confirmation, and bulk deletion only ever keeps homes.

These are the only places the UI asks the operator to type a phrase. Other destructive operations,
including table and collection deletion, data restores, Docker volume removal and pruning, account and
board deletion, Git discard/reset and discard-and-pull, firewall and SSH changes, package changes, certificate export and
revocation, exporting the backup key (`POST /backups/key/export`), self-update, and an uninstall that keeps the data, use an ordinary confirmation in the UI. Read-only actions and routine
mutations may need no dialog. The absence of a typed phrase does not relax capability checks, the
`destrLim` rate budget, audit entries, path containment, or host command rules.

Dropping a Redis logical database is the same drop route, where it is a `FLUSHDB`. The Redis bulk route
(`POST /databases/{id}/keys/bulk`) will not stand in for it: `delete` or `expire` with a pattern that is
every key (`*` and no `type`) is refused with `400 whole_database` and a pointer to the drop route, so a
pattern box left at its default is not a database emptied on an ordinary confirmation. A narrower pattern
that happens to match everything is not caught; the dry run that precedes a bulk action reports `matched`
beside `total`, which is what its confirmation has to show. The Redis console's `FLUSHDB` and `FLUSHALL`,
like `DROP DATABASE` through the SQL query route, take the destructive capability and no phrase: a console
is where an operator types the statement itself.

The server enforces the eight phrases inside their handlers. The browser sends an
`encodeURIComponent`-encoded value in `X-Confirm` with `X-Confirm-Encoding: uri`; the backend decodes
it once, requires valid UTF-8, and compares the exact phrase. Legacy unencoded headers remain
supported. Only the Compose WebSocket action accepts a phrase in a query parameter because browsers
cannot set custom WebSocket headers; `wsx` still checks the origin. An ordinary handler must use the
header guard instead.

## What a role is, and what it is not

The three roles (`auth.rolePermissions`) decide which routes an account reaches. They are not a line
between people trusted with the server and people who are not, and no document or screen may present
them as one:

- `admin` holds `terminal`: a root shell.
- `limited` holds `file.write`. The Files routes behind it (write, upload, mkdir, touch, move, copy,
  symlink, extract) resolve a path against `JD_FILE_ROOTS` (`/` by default) and act as root in the
  host's mount namespace; `files.WriteChecked` has no deny-list. A `limited` account can write
  `/root/.ssh/authorized_keys`, `/etc/sudoers.d/*`, `/etc/cron.d/*`, a systemd unit or the dashboard's
  own `.env`. It is root-equivalent.
- `readonly` holds `read`, and the Files routes that read (list, read, download, raw, preview, archive,
  search, find, checksum) resolve the same way. It reads `/etc/shadow`, SSH private keys, every
  project's `.env`, the dashboard's own `.env` with `JD_MASTER_KEY`, and the store in `JD_DATA_DIR`.
  With the last two it opens every value `auth.Sealer` sealed (connection DSNs, provider and Git
  credentials, deployment secrets, every account's TOTP seed) and holds every account's Argon2id hash.

The redactions below `system.admin` (a container's environment in `handleContainerInspect`, the
dashboard's own environment on the process page) raise the cost of reading a secret off a page. They do
not keep it from a role, and must not be described as if they did. A variable is hidden by its name or,
since 0.9.22, by its value whatever the name, read as a command line holding a credential
(`dockerx.IsSecretEnv`: a URL's password in `REDIS_URL` or a broker's address, `REDIS_ARGS=--requirepass
x`, `JAVA_OPTS=-D…password=x`, a JSON value's password field); the container's raw inspect and its replacement specification hide the same ones. The
same handler's `imageEnv` (which variables the image set to the same value) is computed from the real
values before redaction, and below `system.admin` never names a variable it hid (`KeysNotRedacted`), so it
says nothing about a hidden value.

Since 0.9.22 the same readers get command lines and labels the same way, with the same placeholder
(`dockerx.RedactedEnvValue`), from one file of rules (`dockerx/redact_command.go`):

- **Command lines.** A command line is a container's command, entrypoint, arguments and health check,
  an image's command and entrypoint (its history and build triggers are read as below), a process's command line and argv, a service's `Exec*`
  properties and unit-file lines (and a mount's `What`/`Options`), a crontab's jobs and comments, a
  scheduled item on the server map, a process's name, or a port owner's command line. In one, these
  are withheld:
  - the value of a flag named for a credential (`--requirepass x`, `--password=x`,
    `-Dspring.datasource.password=x`);
  - a `KEY=value` whose key is one (`PGPASSWORD=x`, `-e TOKEN=x`);
  - a named client's password flag (`redis-cli -a`, `mysql -px`, `sshpass -p`, the part of
    `curl -u` after the colon), with the client named anywhere in the same argv, even in the other
    half Docker keeps apart (entrypoint and command, path and arguments);
  - a header that carries a credential (`-H "Authorization: Bearer x"` keeps the scheme, `Cookie:`,
    `X-Api-Key:`) and a JSON or YAML field named for one (`{"password":"x"}`, `password: x`).
- **An image's history and build triggers.** A history line is read as the instruction it
  records (`withholdHistory`, `dockerx/redact_history.go`), oldest first: an ENV or ARG value is
  withheld whole by `IsSecretEnv`, a LABEL's as a label is, and a RUN's build arguments
  (`|2 A=… B=…`) whole up to the shell that runs its command (the one an earlier SHELL step set, or
  the default); in exec form the last argument is one word, since Docker's record cannot tell its
  spaces from the command's. Any other line is a command line. An ONBUILD trigger (`Config.OnBuild`
  and `ContainerConfig.OnBuild` on the raw inspect) is read by the Dockerfile's rules
  (`dockerx.MaskBuildTrigger`): an ENV, ARG or LABEL value runs to the first space outside quotes
  and not escaped, and the old `ENV NAME value` form's value is everything after the name; any
  other trigger is a command line. Read as command lines, both kept a credential's words after the
  first (`ENV SECRET_PHRASE=correct horse battery`).
- **Labels.** A label, an annotation or a log option named for a credential (by any dotted part:
  `…basicauth.users`, `splunk-token`) is withheld whole; any other is read as a command line. A
  volume's and a network's labels and options (a CIFS `password=`; in a network's raw inspect its
  IPAM options too), an inline mount's driver options,
  the events' `owner` labels and the daemon's own labels (`/docker/info`) are read as labels.
- **Everywhere.** A URL's password is withheld wherever it sits, with or without a scheme
  (`user:pw@host`, a Go DSN's `app:pw@tcp(db)/app`, a CIFS share's UNC
  `device=//user:pw@server/share`), from the colon after the user to the word's last `@`. A
  crontab's variables are withheld as a container's environment is.
- **Left as they are.** A `$VAR` or `${VAR}` reference is never withheld. Neither is a flag that names
  where a credential is kept (`--password-file`), an image digest (`nginx@sha256:…`), an address
  (`mailto:`, `sip:`), a Windows drive's path (`C:\app\node_modules\@types`) or an empty password.

`sh -c '…'` is read as one more line, word by word at whitespace and quotes; nothing is expanded or
unescaped. Process search runs on the withheld text, so it cannot test a guess, and a crontab's
revision is the withheld text's hash for the same reason, as is a masked unit file's size. Every rule
is linear in the length of what it reads: a process's argv is anyone's to write, and the list reads
every one each few seconds. Creating or replacing a container refuses a specification that still
carries the placeholder in its environment, command, entrypoint, health check, labels or log options
(`dockerx.MaskedField`), and saving a crontab refuses one holding it (`dockerx.HoldsMask`), so a
reader's copy cannot write the placeholder over the real value. The frontend's on-screen masks for an administrator (`container-env.ts`) run the
same lists. `dockerx/testdata/credentials.json` pins the two together: `redact_command_test.go` and
`container-env.test.js` both read it. A compose file read whole (`/stacks/{name}/config`, a recorded
deployment's file at `/stacks/{name}/deployments/{id}` and the deploy preview's diff), a file under
Files and a log line are not rewritten. As above, none of this keeps a secret from a role that
can read the file it came from.

**Where the operator is told.** The Roles section of `SECURITY.md`, and the sentences shown wherever a
role is handed out or read: the new-user and new-key forms, the picker on each account's card and the
role ladder on the profile, where since 0.8.7 each is the tooltip of the rung's or the power's name
rather than a line under it (`frontend/src/components/account/capabilities.ts`: `ROLE_SUMMARY` and the
`read` and `file.write` descriptions, held by `capabilities.test.js`). A change to what a role reaches
changes both in the same commit.

**The decision.** Every role sees everything on the server by design: the dashboard is one panel for the
people who run one server. The owner has decided not to narrow that (audit of 10 November 2026,
findings SEC-01 and SEC-11), so no deny-list is built. It is not to be added one route at a time
either: a route that refuses a path the others still serve is a line in name only, and reads as a
promise.

**What narrowing it would take**, if the owner decides to:

1. *One owner.* The refusal lives in `files.Resolve`, which every client-supplied path already goes
   through (invariant 6), on the path after links are resolved, and takes the principal: today it
   knows the roots and not who asks.
2. *The dashboard's own state, for every role below `system.admin`:* `JD_DATA_DIR`, `JD_BACKUP_DIR`,
   the install directory's `.env` and every copy of it (`.env.backup.*`, `.env.jd-port-previous-*`,
   the `install.env` an uninstall keeps), and `/proc/<pid>/environ` of the dashboard's processes.
3. *For `file.write`, an allow-list, not a deny-list.* The paths that grant root are not a list anyone
   can finish: sudoers, cron, systemd units, PAM, `ld.so.preload`, shell profiles, `authorized_keys`
   in every home, and every program or library root runs. A `limited` that is less than root writes
   only inside roots the operator names for it, which means file roots per role instead of one
   `JD_FILE_ROOTS`.
4. *The other ways to the same values.* The Compose file at `/docker/stacks/{name}/config` (since
   0.9.22 read through `files.Read`, so inside `JD_FILE_ROOTS` like any other file, as are the
   stack's other files a deploy's preview diffs, a recorded one left out once outside them), a
   deployment run's log, the Git and Logs pages within their own roots, and a backup download each
   return what a file holds without going through the Files routes. Each needs the same answer, or
   the refusal in 1 is decoration.
5. *What a role can make the server run.* `service.control` starts deployments and restarts services,
   and a `limited` account may change what a deployment is built from. A role that is not root cannot
   decide what root runs.
6. *Proof.* A test per role that asks every route in 1 and 4 for every path in 2 and 3, directly,
   through a link, through `..` and inside an archive, and is refused; and the wording above changed
   in the same commit, because it would then be wrong in the other direction.
