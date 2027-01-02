# Preview trust and resource isolation

Provider signatures authenticate deliveries; they do not authorize repository contributors to execute
code on a root-equivalent server. Each PR revision requires an authenticated administrator session to
approve the full Git object ID. No preview environment, build or runtime is created while it is pending.
Production network allowlisting, provider signature verification and capability checks still apply.

`deploy_preview_approvals` stores the provider event, trigger, PR number, immutable revision and approving
actor. Its states are `pending`, `approved`, `superseded`, `closed` and `rejected`. A new head supersedes
earlier heads; returning to a closed or superseded head requires approval again. `rejected` is an
administrator's `POST …/previews/approvals/{approval}/reject`: the row stays rejected through every later
attempt at that revision (`recordPreviewRevisionTx` re-enters `pending` only from `closed` or `superseded`),
and only a different head gets a fresh row. Queue admission checks approval and the
preview's saved revision. Manual runs use that saved revision, not the current remote PR head. GitHub
previews fetch the base repository's PR ref, preserving the repository credential boundary for forks.
Approval generations distinguish a reopened or returning head from an earlier run of the same SHA.
Configuration checks approval again inside its transaction so a concurrent close or new-head event
cannot revive a superseded approval. The ref a preview fetches is the provider's own read-only one,
`refs/pull/N/head` (`refs/merge-requests/N/head` on GitLab), and until the pull-request-preview pass it
could not be fetched at all: `validSourceRef` refused every `refs/` namespace but `heads` and `tags`, and
`planningGitRef` would have turned it into `refs/heads/refs/pull/N/head` had it passed. `providerPullRefRE`
(`planning_model.go`) now admits exactly that shape after the traversal and option checks, and
`planningGitRef` passes it through unchanged so `materializeRemoteGit` fetches `+refs/pull/N/head` from
the base repository; every other `refs/` namespace stays refused (`refs/pull/1/merge`, `refs/notes/x`).
The shape is admitted only where the preview flow writes it (`IsProviderPullRef`): `ResolveGitRef`
refuses a pull request head with `ErrInvalidRef` before any git subprocess runs, a manual run's `ref`
naming one on anything but a preview environment answers `400 ref_not_applicable`, and `PUT …/source`
outside a preview and a draft's source save answer `400 invalid_ref` (`refusePullRequestHead`) — a name
like `refs/pull/7/head` typed into a project's source would otherwise build anyone's pull request as
production with no approval at all.

`GET /deploy/{id}/previews/approvals` lists pending/approved requests and whether configuration completed.
Session-only administrator `POST /deploy/{id}/previews/approvals/{approval}/approve` accepts `revision` and
optional `deploy` (default false). Approval is audited even if subsequent configuration fails; the same
request can be retried. `deploy:true` uses a stable approval idempotency key. An approval carries
`headRef`, the branch the pull request proposes — kept apart from the ref the build fetches, which is
the provider's own ref, `refs/pull/N/head` on GitHub and `refs/merge-requests/N/head` on GitLab — and
approvals recorded before it was kept have none. The UI shows the author as their face, the repository, the branch and the revision, warns
before approving a head that comes from a fork, opens the preview's own variable editor, and provides a
separate deployment action.
The key includes the approval generation. Reopening requires completed prior cleanup and a fresh
approval; it cannot reuse an earlier generation's run. New environment slugs include the trigger ID so
the same PR number from different triggers cannot select the same environment.

Preview configuration deliberately inherits no variables or database/dependency links. Every top-level
mount, including read-only mounts, is rewritten to a distinct, managed named volume (a Compose stack's
mounts are rewritten service by service at start: [Compose previews](#compose-previews)). Production release
tasks and explicit build-secret mappings are removed. Preview-specific values can then be configured
through the normal scoped-variable API. Existing previews without provenance lose copied variable/link
state when approved configuration is regenerated. Production resource contents are never copied or deleted.
Database references are checked before build or runtime values are returned (a preview holding a
[database branch](#database-branches) of the database reads the branch instead): known links/bindings to
another environment cannot share a connection or saved endpoint when either environment is a preview
(or a staging environment, for its own reason: [staging and promotion](staging-promotion.md)).
This includes aliases with another saved connection ID. Runtime joins also compare observed container
identity. Separate preview databases must be configured explicitly; arbitrary literal credentials,
untracked endpoints and outbound network access remain an administrator trust boundary.

Container previews use a dedicated Docker bridge with owner labels and loopback publication through the
existing ingress owner. Docker does not publish ports on containers attached only to an internal network;
the dedicated bridge permits outbound traffic and is not a hostile-code sandbox. Administrator code
review remains required. Host network, privileged mode, devices, added capabilities, any release task,
fixed host ports, production mounts and compatibility (`legacy_compose`) plans are refused at admission and
execution; a Compose stack is admitted and isolated service by service, below.
The process flags are the application's and come with the copy — the user it runs as, a read-only root
with its writable paths, ulimits and kernel parameters ([runtime flags](implementation.md)) — but the
server's GPUs do not: the copy leaves `runtime.gpus` out unless the environment's request says
`previews: true` (*Pull request previews get them too* on Runtime settings), and `validatePreviewPlan`
refuses a preview plan that holds GPUs without it. `TestAPreviewInheritsTheProcessFlagsAndTheGPUsOnlyWhenAsked`
(`deploy/runtime_flags_test.go`) holds both.
Dockerfile instructions run only after approval; an approved Dockerfile is trusted executable code.

Checks target the preview's own endpoint rather than inherited production URLs. A configured domain
pattern has one `{number}` placeholder. A preview's name is a plain name, so its certificate step reuses
any wildcard one label above it: with `pr-{number}.preview.example.com` and `*.preview.example.com`
issued once — on the Certificates page, or by a deployment whose plan serves that wildcard over DNS-01 —
no preview orders a certificate of its own. Without one, each preview orders its own over HTTP-01 (or
Caddy per name), which needs the preview name to resolve here. PR close cancels queued/build work, lets an atomic activation
settle, and queues resource cleanup; the environment is archived
only after that succeeds so a failed cleanup can be retried. Removal checks exact owner labels and volume/
network namespaces, removes preview containers and their anonymous volumes, then preview named volumes
and network. Ordinary run submission cannot invoke preview removal against production.
Closing a PR deletes its preview-owned volumes; this storage is disposable.

A preview's runtime is a copy of production's taken when it is configured, so a preview domain's route
carries production's allowed addresses, response headers, HSTS and sign-in as they were then. A sign-in set to
**Previews only** (`runtime.forwardAuth.previewsOnly`) is that copy's whole purpose: production's own
route stays open and every preview's asks the auth server first, so work in progress is seen only by
people who sign in. The auth server has to answer for the preview names too (Authelia's session cookie
domain, for instance, covering the preview pattern's parent). A tailnet-only address does not pass
through the public route's sign-in; the tailnet is its fence — unless the environment it previews is
tailnet-only and names who may open it, in which case the preview's copy of the plan names the same
logins and tags and its address is gated the same way ([tailnet-only deployments](tailnet-apps.md)).

## Previews from the dashboard

A preview no longer needs a delivery. `POST /deploy/{id}/pull-requests/{number}/preview` (`system.admin`,
session only, mounted beside the approval route it stands in for) takes `{revision, copyVariables,
acceptFork}` and *is* the administrator's approval of exactly that head: `RecordPreviewApproval` writes
the row a webhook would have left `pending` and approves it in one step, with the caller as
`approved_by`, under the same supersede rule as `requirePreviewApproval` — a later dashboard approval
supersedes a configured head until it is reconfigured, and a rejected head stays rejected. The trigger
it hangs on is one the route makes for the environment, `EnsurePullRequestTrigger`: a GitHub trigger
named "Pull requests" — or "Pull requests (owner/name)" when an unrelated GitHub trigger on the
environment already holds the plain name — with `preview: true`, a quota of 5, no preview domain and no
delivery (a disabled one matching the repository is re-enabled rather than duplicated); with both names
held it answers `ErrTriggerNameTaken`, `409 trigger_name_taken`, asking the operator to rename one. Then `EnsurePreview`
configures the isolated environment as before, `MarkPreviewOrigin` records `origin: dashboard` and the
title, `RecordPreviewHead` the head, and the run is enqueued under `preview-approval:<approval>:<generation>`;
re-testing the same head answers with that run while it is in flight, or succeeded while its address is
still published; after a failed or cancelled run, or once the sweep marked the address unpublished, a
retest enqueues again under `:a<n>` as `preview_update`, since republishing the mapping is the run's
job. Everything is audited as `deploy.preview.test` (target the number): the row is claimed just before
the approval is written, with the project, revision and whether the head is a fork, so a refusal past
that point — `preview_cleanup_pending`, a store failure — is recorded (`success` false) against the head
it was for, and a success replaces the detail with the run and the copied and skipped variable names.
The `Pull requests` panel on the project Overview, the header's **Test a pull request…** and the
Git page's card strip and workspace all post here, and all hold the verb back while the preview is
Ready at this commit, Building, Closing or its cleanup failed (`previewHeld`, `lib/pull-requests.ts`);
the dialog then says "Nothing to build right now" with the reason (`heldReason`) and disables Build.
The dialog first matches the host, repository and pull number on the selected row to the project's
live listing. Build stays disabled if the project cannot confirm that same open request. The listing
supplies the head and the preview, and the fork acknowledgement is keyed to the head sha, so a head that moved after a
`pull_request_head_changed` refusal is reviewed again before Build enables.

The head the route builds is read from GitHub through the trusted identity, never from the request alone
and never from a checkout: the GitHub App's installation where the App is installed on the repository,
else the dashboard's own gh login (`dir ""`). A host account owning a checkout under `JD_GIT_ROOTS` would
otherwise be supplying the commit this server builds and runs. The refusals, in order: `400 bad_request`
(not a full sha), `404 not_github`, `409 not_remote_git` (a local checkout has nothing to fetch the ref
from), `409 preview_compose` (a compatibility Compose deployment, which has no release engine), `409
preview_compose_host_access` (a Compose service needs the server itself, or production's plan carries no
Compose analysis to isolate), `409 preview_no_port` (no internal port to publish), the identity
(`409 sign_in_required | app_not_installed | not_installed`, `404 pull_request_not_found`,
`429 github_rate_limited`), `409 pull_request_closed`, `409 pull_request_head_changed` (the message
ends with the head GitHub reports now, so the operator reviews the new commits before testing them),
`409 pull_request_fork` unless `acceptFork` (the dialog warns that a fork's Dockerfile and build steps
run on this server once approved, and sends the flag only after "I have reviewed this fork's changes" is
ticked), `400 preview_fork_variables`, `409 tailnet_unavailable` (the tailnet unusable, or its serve
configuration unreadable), `409 trigger_name_taken`, then `previewCapacity` — `409 preview_quota` when
the trigger's open previews already fill its quota and this number's is not among them, `409
preview_address_exhausted` when no port in the range is free of both an address row and a served
mapping and this preview has no row yet — and only then the writes (`preview_cleanup_pending`, and
`preview_quota` again should two requests race past the preflight).

Closing is `POST …/pull-requests/{number}/preview/close`: destructive (`s.destructive`, session) with an
ordinary confirmation and no typed phrase, since the pull request can be tested again in a minute. It
runs the same `preview_remove` path a webhook close does, idempotently under
`pull-request-close:<preview>[:a<n>]` — a second close while the removal runs answers the same run id, a
failed removal is retried through the run's own retry route rather than closed again: **Retry cleanup**
on the Overview and on the Git page's strip and workspace (`service.control`, `POST
/deploy/{id}/runs/{run}/retry`, then the run's page), offered while the newest `preview_remove` run
ended short of success, cancelled and superseded included, which the server's listing
(`listedPreviews`) keeps and the UI reads as "Cleanup failed" — and is audited
`deploy.preview.close` with reason `closed`. The reconciler below closes through the same helper with
actor `reconciler` and reason `merged` or `closed`.

## Compose previews

A preview of a Compose release isolates every service of the stack the way one preview container is
isolated, and the public service — the one the release routes to (`build.primaryService`, else the
analysis's) — is the only one anything outside the stack reaches. `createIsolatedPreviewPlansTx` keeps the
`compose` build, strips its release tasks and build secrets as for any preview, sets the runtime plan's
`previewIsolation`, no host port, `bindAddress` `127.0.0.1`, and `stop_first`, since one Compose project
per environment (`jd-e<preview environment>`) holds one release at a time. It refuses, before an
environment exists, a stack whose saved analysis says a service needs the server itself — the Docker
socket, privilege, devices, added capabilities or the host's network (`composePreviewFacts`) — and a plan
with no Compose analysis to read. `validatePreviewPlan` admits `compose` and still refuses
`legacy_compose`.

The start is the authority, and what it reads is the pull request's own files, which production's saved
analysis says nothing about. Before Compose reads anything, `composePreviewSources` reads each Compose file
of the release — a file of the commit, with no symbolic link on the way (`dockerx.CheckoutPath`) — and
analyses them as planning analyses a stack (`analyzeComposeDocuments`: a path outside the source, an
`include`, an `extends`, a secret literal refused there), refuses a service that needs the server
itself, and requires every file Compose would read on this server — each service's `env_file` and
`label_file`, each config's and secret's `file` — to be the commit's own, from the project directory and
from the Compose file's, never named by a variable. A `.env` beside the files is never read: the release
passes Compose its own `--env-file`. Then `DockerRuntimeOwner.startCompose` hands the release to
`composePreviewRelease`, which reads the stack as Compose resolves it — the source files alone, merged and
interpolated with the preview's own frozen variables (`dockerx.ComposePreviewOverride`, the same `compose
config` the storage coverage reads) — and writes the release override that isolates it, every field in it
a Compose `!override` or `!reset` so nothing of the source files' own value survives the merge:

- **Networks.** Every service joins `jd-preview-e<env>` (created and owned as for a container preview) and
  the preview's own database-link networks, and nothing else; the aliases the file gave it on its own
  networks are kept on the preview's bridge, and Compose adds the service name there, so the services
  still find each other. A `network_mode` of any kind is refused. The top-level networks are replaced, so
  Compose creates none of the file's (no `jd-e<env>_default`) and joins none of production's.
- **Ports.** Every service publishes nothing, the public one only `127.0.0.1:<leased port>:<internal
  port>`, the loopback port the preview's route and tailnet address reach. The override names that port,
  so it is a file of its own, `.just-dashboard/preview-<port>.yml`: a retried start on another lease must
  not meet the immutable bytes of the first.
- **Storage.** A named volume becomes `jd-preview-e<env>-<hash>` keyed by the volume's name in the file (two
  services that share one in production share one here), an anonymous volume one keyed by its service
  and target, and a writable bind one keyed by its source; each is created with the preview's labels
  before Compose runs and adopted only with them (`ensurePreviewVolume`), and the top-level volumes are
  replaced so production's, external or not, are never named. A read-only bind of a file of the commit
  itself — inside the release's checkout, with no symbolic link anywhere on the way
  (`filepath.EvalSymlinks` must answer the path itself) — is kept read-only: those are the bytes the
  build already read, and a volume over a file would not start. Any other read-only bind, a path of this
  server or a link out of the checkout, is left out, and the run's transcript says which (`Left out
  /etc/localtime of service web: a preview reads no path of this server`). `tmpfs` stays.
- **Everything else production's.** Compose secrets are reset on every service and at the top level,
  `container_name` (production's container's name) and `external_links` are reset, and every service is
  labelled `io.just-dashboard.preview=true` beside the release's labels, which is what removal finds.

The same read refuses, as `ErrPreviewIsolation` naming the service, what no preview may have however the
file reaches it: `network_mode`, privilege, added capabilities, devices, GPUs or device reservations, a
`host` or `container:` pid, ipc or uts namespace, a `host` user or cgroup namespace, a cgroup parent, a
runtime other than `runc` or `runsc`, a provider service, `volumes_from`, the Docker socket, an `image`
or other mount type, a security option that turns confinement off (`seccomp`/`apparmor` unconfined,
`label:disable`; `no-new-privileges` is fine), a privileged lifecycle hook, and an `io.just-dashboard.*`
label of the file's own (it could hide a container from cleanup or hand it to another owner's sweep).
Only structure leaves the resolved document — targets, the preview's own names, aliases and the
checkout's own paths, never an interpolated value.

Removal is the container preview's: `RemovePreviewResources` removes every container carrying the
preview's labels (all of the stack's services, with their anonymous volumes), then the
`jd-preview-e<env>-` volumes carrying them, then the bridge, so nothing is left with the preview's
labels and production's volumes, binds and network are never named. Variables are copied only on the
existing opt-in and never for a fork; database links are never copied.

`GET /deploy/{id}/pull-requests` answers `composePreview {public, services[{name, public, ports, volumes,
checkout, leftOut}], refusals}` for a Compose project, read from the saved analysis
(`PlanningStore.ComposePreviewFacts`), and each live Compose preview's `services` as Docker reports them
(`ObserveRuntimeServices` of the preview environment's live release). The test dialog lists what each
service will and will not get under **Every service is isolated** and says a refusal in place of
building (`previewBlocker`, `composeServiceLines` in `lib/pull-requests.ts`); the preview's row on the
Overview lists its services, the public one first, each with its health or state
(`previewServices`, `previewServiceReading`).

## Copying production variables

The one thing a dashboard-started preview may inherit is production's variables, and only when asked:
`copyVariables` is on by default in the dialog for a head that lives in the same repository and refused
outright for a fork (`400 preview_fork_variables`; the dialog's box is off and disabled, with the reason
beside it). The copy is
`PlanningStore.CopyEnvironmentVariables`, one transaction: the target must be a preview of the same
project, the preview's earlier copies (`deploy_variable_revisions.copied_from_environment <> 0`) are
deactivated first, then every active production variable — sensitive or not — whose value is not a
`${{` reference and whose key the preview has not set for itself is written through
`writeVariableRevisionTx` with `copied_from_environment` set to production's environment id. The rest
are skipped and named in `skipped`: a database, credential, domain or service reference resolves to
production's own resources, which a preview must never reach — except a database reference, plain or
shaped (`${{database.5.url}}`, `${{database.orders}}`, never `.pooled`), to a database the preview holds
a [branch](#database-branches) of, which is copied because it resolves to the branch — a variable alias means nothing without
its target, and a key with an active revision of the preview's own (`copied_from_environment` 0,
`ownVariableKeysTx`, read once the earlier copies are deactivated) is the operator's word over
production's — the copy never overwrites it, and neither `DeactivateCopiedVariables` nor the close drops it. The head the copies were made for is kept in
`deploy_preview_refs.variables_copied_revision`, so the copy is per revision: testing a new head with the
box unchecked deactivates the copies (`DeactivateCopiedVariables`) and clears the column, and
`CompletePreviewRemoval` does both when the preview closes, leaving whatever the operator typed into the
preview's own editor untouched. A webhook preview still starts with none. The Automation page's previews
tag such a preview `production variables`.

## Database branches

A preview reaches no database of production's, which keeps production safe and leaves most applications
with nothing to show. An environment may instead give its previews a **branch** of a database it links:
its own copy, restored from the newest backup, on the preview's own network, with a sign-in made for it,
removed with the preview. It is off by default and set per link on Settings → Databases, under **Previews
get**: *Nothing*, *A branch* (from the newest backup) or *A masked branch* (with named columns
overwritten). `deploy_preview_branch_policies` holds one row per environment and connection that gives
previews something (`mode` `branch` or `masked`, `masked_columns` a JSON list of `table.column` or
`schema.table.column`, each a plain identifier: `NormalizePreviewBranchPolicy`); `PUT
/deploy/{id}/environments/{env}/database-links/{connection}/previews` (`system.admin`, session, audited
`deploy.preview_branch.policy`) saves one for a connection the environment links (a dependency or a
binding), never on a preview, and `GET …/database-links` reports each link's `previews`. Only PostgreSQL,
MySQL and MariaDB are restored.

`EnsurePreview` asks for the branches (`requestPreviewBranchesTx`, in the transaction that configures the
preview, for the dashboard's route and a webhook's approval alike): a `waiting` row in
`deploy_preview_branches` for each policy the preview holds no active branch of. A head whose repository
is another than the pull request's — **a fork's**, or one whose repository was not recorded — is asked for
none, and loses any it holds: its code would read the data. A new head keeps the branch it has. The
Databases owner (`api/deployment_preview_branches.go`, `previewBranchOwner`, a pass every ten seconds and
on a poke) claims one waiting branch at a time and restores it through the migration rehearsal's own path
(`prepareCopy`, shared with [data copies](data-aware-rollback.md)): the production server's container
configuration on a fresh volume, archiving off, none of its ports, labels or writable mounts, recovered
from its point-in-time archive to the archive's end where it has one, else from the newest native dump a
backup job took, within the previewed environment's [rehearsal limits](implementation.md) (restore time,
largest backup). The copy, `jd-preview-e<env>-branch<id>-db`, joins the **preview's own database network**
(`jd-e<preview>-db-…`, created for it) under a name of its own, `db-<connection>-branch.jd.internal` —
production's `db-<connection>.jd.internal` is never on that network. On a masked branch every named
column is overwritten first, while only production's passwords open the copy and the preview holds neither
(a refreshed branch's preview already holds its address, so the order matters), then the application's
account is given a password made for it (`setCopyPassword`) and the superuser's network password is
replaced too (`lockSuperuser`), so no password production accepts opens the branch. The masking
(`deployment_preview_branch_mask.go`) goes through the readers and writers
the Databases pages use (`dbx.BrowseTablePage`, `dbx.ApplyChanges`), a thousand rows at a time by primary
key, as the server's superuser on the copy, each value replaced in its shape — every letter by a letter of
the same case, every digit by a digit, everything else (an `@`, a dot, a dash, a space) kept, a number's
sign and point kept and no leading zero gained, a UUID still a UUID — drawn from HMAC-SHA256 of the value
under a key made for the branch and forgotten after it, so equal values mask equally and a join on the
column still joins, and a short value cannot be recovered by hashing guesses. NULL stays NULL. Text,
integer, decimal and UUID columns are masked; an enum, set, XML, date, JSON, binary or other column, a
column of the primary key, a table with no primary key or more than 200,000 rows refuses the branch, which
ends `failed` with the reason rather than standing unmasked. The sign-in `{user, password, url}` is sealed
in the row; the source (dump run and time, or the recovered moment), engine, database, masked rows and
restore time are recorded.

The preview's `${{database.N…}}` resolves to the branch (`ResolveVariable`: `previewBranchURL`), shaped as
asked (`.jdbc`, `.url.<database>`); a branch still being restored is waited for within the restore limit,
a failed one fails the resolution with its reason, and `.pooled` is refused (a branch has no pooler).
`NetworksForRuntime` joins the preview to its database network for a variable naming a branch host
(`previewBranchConnectionIDs`) — the branch must be ready and on that network — and binds nothing of
production's; any other managed database name is checked against isolation as before. A preview without a
branch of the database meets the isolation refusal it always did. The branch carries the preview's labels,
the rehearsal label with `branch-<id>` and `io.just-dashboard.preview-branch=<id>`, so runtime observation
and host alerts leave it out, the database network's reconciler leaves it where it is, the start-up sweep
of rehearsals keeps a ready or waiting one (`livePreviewBranches`) and removes the rest.
`SettleInterrupted` marks a restore interrupted by a restart as `failed` so it can be refreshed.

The owner's `sweepOrphans` removes what an ended branch left. It uses the
[same gate as data copies](data-aware-rollback.md#cleanup-and-labels) with the branch IDs and states
and a ten-second retry interval. A partial listing still supplies the IDs it found, and a failed
row lookup leaves the branch untouched until a retry. `RemovePreviewResources` removes the branch's
container and volume with the preview's. Then `removeEnvironmentBranches` (from `removeRuntimeNetworks`,
before the preview's database network goes) ends its row `removed` and removes anything else carrying its label.

`POST /deploy/{id}/pull-requests/{number}/preview/branches/{connection}/refresh` (`system.admin`, session,
audited `deploy.preview_branch.refresh`) restores a ready or failed branch again from the newest backup:
the ready copy's container and volume go first, then `RefreshPreviewBranch` ends the row and asks for a new
one carrying the sealed sign-in over, so the preview's host and password stay what they were and the
application reconnects (`409 preview_branch_busy` while one is restoring, `preview_branch_fork`,
`preview_branch_policy` once the environment gives previews nothing, `404 preview_branch_not_found`).
The pull-request listing carries each preview's `branches` and production's `databaseBranches`; the
preview's row on the Overview lists each branch (engine, state, source backup, age, masked columns) with
**Refresh the branch** behind a confirmation, and the test dialog says what the preview will get — and that
a fork's gets none.

## Tailnet-only addresses

A preview's container publishes on loopback exactly as production's does, and what reaches it is
`tailscale serve` on the host: tailscaled listens on the node's tailnet address and forwards one port to
`http://127.0.0.1:<upstream>`. The dashboard binds no routable address for a preview itself, and the exception to
invariant 7 is written down in [invariants](../security/invariants.md). `deploy_preview_addresses` holds
one row per preview environment (`kind`, `port`, `upstream_port`, `url`, `published`, `updated_at`,
`UNIQUE(kind, port)`); `AllocatePreviewAddress` takes the lowest free port in **21000–21999** that
tailscaled is not already serving (`ServedTailnetPorts` is passed in as the exclusion) and that nothing
on the host holds on `127.0.0.1`, where the address's front answers, and answers
`ErrPreviewAddressExhausted` (`409 preview_address_exhausted`) when the range is full. A non-preview
environment is refused with `ErrPreviewIsolation`. An environment that is not a preview gets a row of
the same table, from the same range, only when its plan is tailnet-only (`AllocateTailnetAddress`,
[tailnet-only deployments](tailnet-apps.md)); everything below — the publish, the restore, the
withdrawals and the startup sweep — treats its row as it treats a preview's.

The mapping never points at the container itself. The address is a port of the node's MagicDNS name,
which is the name a Tailscale install's dashboard is reached by, and a browser sends a cookie to every
port of its name: a browser signed in to the dashboard would hand the dashboard's session to the pull
request's code. So `upstream_port` is the address's own port number, where its **front** answers on
`127.0.0.1` — the host's nginx or the dashboard's loopback Caddy — and the front forwards to the
container with the dashboard's cookies taken out of the request and every other cookie kept
([the dashboard's session cookie](tailnet-apps.md#the-dashboards-session-cookie)). When the plan names
who may open it, the front is its tailnet gate as well. An address an earlier release mapped straight to
its container is moved behind its front when the dashboard starts (`FrontTailnetAddresses`).

Publishing is a step of activation (`activation_executor.go`): after the route is verified and before
`ActivateCandidate` moves the release pointer, so a mapping that cannot be made never leaves a live
release nobody can reach. `selfcfg.TailnetServe.Publish` validates both port numbers before any argv
exists, requires a usable tailnet (`DetectTailscale`), reads `tailscale serve status --json` and refuses
a port served with any target that is not its own (`ErrTailnetPortTaken`) or funnelled to the public
internet, withdraws and re-adds its own mapping when the tailnet's HTTPS setting changed (tailscaled
will not switch a port's scheme in place), runs `tailscale serve --bg --yes --https=<port>|--http=<port>
http://127.0.0.1:<upstream>`, and reads the status back: a mapping that did not take or came back
funnelled is withdrawn and reported, not handed over as an address. The address is
`https://<node>.<tailnet>.ts.net:<port>` when the tailnet has HTTPS certificates and `http://…` when it
does not; a `Served` status that cannot be parsed is an error, never an empty configuration to overwrite.
The evidence carries `tailnet {url, port, reachable, probeError}`; `reachable` is advisory because the
node's certificate is minted on the first request. A mapping whose row could not be written (`MarkPreviewAddressPublished` failing) is withdrawn
before the failure is reported, under `context.WithoutCancel`: left standing, it would refuse every
later publish of the preview as somebody else's. A refused or failed publish stops the candidate and
puts the port back the way it was (`restoreTailnet`; recovery evidence `tailnetRestored`): pointed at
what reached the predecessor while the predecessor runs — its front, which the recovery has just put
back, or its container when it was published before every address had a front — and otherwise — no predecessor, or a stop-first predecessor
that could not be restarted — withdrawn and the row marked unpublished, so the preview reads "Not
reachable" rather than offering a dead link. Step codes are `tailnet_unavailable`,
`preview_port_missing`, `tailnet_publish_failed` and, on removal, `tailnet_withdraw_failed` (retryable:
the row stays so the retried `preview_remove` withdraws again). `preview_remove` withdraws the mapping on
both of its exits (`addressWithdrawn`) and deletes the row. Restore and removal withdraw only a mapping
the row vouches for (`ownsServedTailnetPort`: the row's `upstream_port` is non-zero and tailscaled
serves that very loopback port there); a row with upstream 0 vouches for nothing, so a mapping the
operator put on the port after ours came down is never turned off.

At start, before the engine — `Server.startDeployEngine` sweeps and only then calls
`deployEngine.Start`, since a run resumed at boot may publish a preview the moment it starts and a sweep
still reading the config would take that fresh mapping for a dead one — `SweepTailnet` reconciles the
serve configuration with the table under a two-minute budget. It reads the address table first and the
serve configuration second, so no mapping is judged against a record older than itself.
`ServedTailnetPorts` answers a map of served port to the loopback port a plain, unfunnelled
`http://127.0.0.1:<port>` proxy points at — the one shape of mapping the dashboard makes — and 0 for
anything else served there (a directory, a funnel, a raw forwarder; `selfcfg.ServeEntry.LoopbackUpstream`).
A loopback mapping inside the range that no address row owns is withdrawn; a port the operator serves
a directory or a funnel on is left alone, and allocation steps around every served port whatever its
shape. An owned port served with a loopback upstream other than the row's `upstream_port` — the row of
an unpublished address too — is a publish whose record never landed: the mapping is withdrawn and a
`published` row marked unpublished. A row marked `published` on a port tailscaled no longer serves is
marked unpublished (its URL kept, `upstream_port` 0) so the UI says "not reachable, redeploy" instead of
offering a dead link. Ports outside the range are never touched. A serve configuration that cannot be
read is an error only while some row is a published tailnet address; otherwise the sweep answers
nothing, and the adapter answers an empty configuration on a host without the `tailscale` binary, so a
host without Tailscale is not warned at every boot. The server logs `withdrawnPorts` and
`unpublishedEnvironments` when there were any, and a warning when the sweep erred. Then, still before
the engine, `FrontTailnetAddresses` moves every published address whose row still points at a container
behind its front ([tailnet-only deployments](tailnet-apps.md#the-gate)).

## Reconciliation with GitHub

A tailnet-only install receives no webhook, so `PreviewReconciler` (`preview_reconciler.go`) asks GitHub
about every open preview whose source identity resolves to the trigger's own github.com repository
(`OpenPreviewTargets`; a preview fetched from another host or another repository is not handed over)
every 60 seconds, through the same trusted identity as
the route above (`PullRequestStateReader`, implemented by `api.pullRequests`). It closes a preview only
on a state it decoded as not open — `merged` decides the audited reason — and never on a failure to
read: a 404, a revoked credential, a rate limit or no network wraps as `ErrPullRequestUnreadable` and
the preview stays. A head that moved is recorded (`RecordPreviewHead`), which is what the panels draw as
"Out of date" with an **Update preview** verb; a changed title is written through `MarkPreviewOrigin`.
Each pass spends at most 50 reads over 4 workers, rotating where it starts so a large fleet is covered
across passes, and the first failure in a repository stops that repository's remaining previews for the
pass. A quota refusal wraps as `ErrPullRequestRateLimited` — as `api.pullRequests` decides it, and it
alone: a 429 from the App, a 403 saying rate limit or abuse detection, or `HTTP 429` / `status 429` /
those words relayed by gh as text (`rateLimitWordsRE`), never a bare number, so pull request #429 or a
request id mentioning one is not a refusal — and stands the reconciler down for ten minutes; the
reconciler backs off on nothing but that sentinel (`rateLimited` is `errors.Is`), since a false backoff
pauses every repository. `ReconcileRepository`, which
the merge routes on both pages call synchronously after a successful merge, reads through that backoff
because the merge just proved the credential. Provider webhooks keep closing previews as before, and
`ProviderEvent` now carries `Merged` and `BaseRef` for GitHub, Gitea, GitLab and Bitbucket. Production
redeploys through the existing git watcher or App push delivery.

## Promoting a preview into staging

A preview's image can go on to the project's staging environment, never straight into production
([staging and promotion](staging-promotion.md#promoting-a-pull-requests-preview-into-staging)). What
crosses is the image alone — the exact local image id the preview built — and only while the preview is
open, isolated, serving that release, and the release's commit carries the pull request's current
administrator approval (a fork's preview is refused in words that say it is a fork's and why). Staging
runs it with staging's frozen plan and variables; none of the preview's own variables, and none of the
production values a dashboard preview copied in, reach staging, and no staging release task that runs
in the dashboard's shell is allowed to run against the pull request's checkout. A preview runs no
release task, but staging's image tasks run in its image once promoted, so a preview's Node recipe build
keeps their tools and, for a standalone Next.js server, the whole application, as it does for a volume
staging or production mounts inside `/app` ([staging and promotion](staging-promotion.md#promotion)). Promoting takes an
administrator (`system.admin`, a deploy key included) on top of the route's `service.control`, because
it is the second place the approved code meets real configuration; approving the commit stays a
person's in the dashboard.

Promotion changes nothing about the preview: it keeps running, keeps its address and its variables, and
is closed exactly as before. Its row in the listings carries `promotion` (the newest promotion run that
took its image, however it ended), which the Overview's Pull requests panel draws as a `Promoted to
staging` tag. Retention holds the preview's image while a promotion of it is unfinished ("source of an
unfinished promotion to staging"), so merging the pull request — which closes the preview — right after
promoting does not take the image from under the queued run; once promoted, staging's release holds
its own tag of it. A queued promotion whose approval an administrator rejected meanwhile stops at its
render step.

## Existing previews on upgrade

Before the deployment engine starts, `PreviewQuarantineController` finds previews without a reviewed,
isolated desired plan or with older release plans that lack isolation. It persists an additive
`deploy_preview_quarantines` record, fails old nonterminal work with trace events, and removes its leases
before touching Docker or ingress. An existing quarantine record survives restart.

Quarantine stops only containers whose managed/environment/release labels match the saved preview
releases, rechecks immutable container IDs, disables Docker restart policy and verifies the stopped
state. It withdraws only the environment's route, including when a container needs another stop attempt.
It never invokes the old Compose files, deletes a container, or removes a volume. Stored container IDs
with missing/mismatched ownership keep the quarantine incomplete rather than granting deletion rights.
All phases are audited as `deploy.preview.quarantine.*`.

Docker/proxy failures retain the admission block and retry every 30 seconds. The dashboard remains
available and the preview list explains incomplete isolation. Success clears the live pointer and
marks old releases/runtimes quarantined, preventing restart, redeploy or rollback through deployment
controls. Stopped legacy containers and their storage remain available for deliberate operator cleanup.

After isolation, redeliver the PR event and approve its exact revision. Reconfiguration clears inherited
variable/dependency links and creates isolated plans before enabling a fresh deployment. Already exposed
external credentials cannot be revoked by stopping a container; rotate any credentials shared with an
older preview. A Compose preview made before Compose previews were isolated has no `previewIsolation`
plan, so it is quarantined like any other; reconfiguring it builds the isolated stack above.

## Verification

`TestPreviewWebhookRequiresSessionApprovalAndCloseRemainsRetryable` verifies the API trust boundary and
retry semantics. `TestLivePreviewStorageCredentialsNetworkAndCleanup` serves distinct canary contents,
checks that production credentials are absent and the production bridge endpoint is unreachable, then
removes preview resources while production continues serving (its `container` subtest); its `compose`
subtest previews a two-service stack whose file asks for production's container name, published ports,
named volume, a host directory it writes, a host file, a secret and production's network, beside a
production container holding them: both services are on the preview's bridge alone, only the public one
publishes, on the loopback port the route reaches, the private one answers nothing on the port its file
publishes, the commit's own file is mounted read-only, the host file, the secret and production's
credentials are absent, the services reach each other by name and alias and neither reaches production,
and removal leaves no container, volume or network of the preview's (nor any of its Compose project)
while production's volume, host directory and answer are unchanged. `TestComposePreviewOverride…`
(`dockerx/compose_preview_test.go`) pins the override — deterministic bytes, the rewritten mounts, a
checkout link left out, every refusal — `TestComposePreviewSourcesRefuseFilesOutsideTheCommit` the pull
request's own files (a linked env file, config or Compose file, an absolute env file, a variable path, an
include, a privileged service), and `TestComposePreview…` (`deploy/compose_preview_test.go`) and
`TestTestPullRequestPreviewOfAComposeStack` the plan, the facts and the route. Browser coverage verifies
revision review, empty preview variables and separate deployment, and (`deploy-project.spec.ts`) a Compose
preview's services under its row and the dialog's account of each service and its refusal. These tests do
not certify arbitrary Dockerfile code, public provider delivery, or public DNS/TLS.
`TestLiveLegacyPreviewQuarantinePreservesProduction` stops a real legacy container with a production
mount/credential, refuses a production container identity, preserves production's HTTP canary and volume,
and verifies approved reconfiguration. Its route adapter is a fixture; proxy removal has separate owner
tests. The five-engine database live fixture refuses production references before returning credentials
or allocating a preview database network, then verifies production replacement/reconnection.

The dashboard-started path: `TestRecordPreviewApprovalConfiguresAPreviewWithoutAWebhook`,
`TestRecordPreviewApprovalKeepsARejectedHeadRejected`,
`TestLaterDashboardApprovalSupersedesTheConfiguredHeadUntilReconfigured`,
`TestEnsurePullRequestTriggerCreatesOnceAndReusesTheRepositoryTrigger`,
`TestEnsurePullRequestTriggerQualifiesItsNameWhenPullRequestsIsTaken`,
`TestMaterializeFetchesAPullRequestHeadFromTheBaseRepository` (a real fetch of `refs/pull/1/head` from a
local bare repository) and the `refs/pull/…` rows of
`TestSourceAndPlanValidationRejectsTraversalAndPlaintextCredentials`; the pull-ref refusals: the
`IsProviderPullRef` table in `planning_test.go`, `TestResolveGitRefDistinguishesNotFoundFromUnavailable`,
`TestDeploymentRunCreateRefusesAPullRequestHeadOutsideAPreview` and
`TestDeploymentSourceUpdateAndDraftRefuseAPullRequestHead`; the variable copy:
`TestCopyEnvironmentVariablesIntoAPreview` (a preview-authored key survives the copy) and
`TestCompletePreviewRemovalDropsCopiedVariables`; the
tailnet address: `TestAllocatePreviewAddressPicksTheLowestFreePortOnce`,
`TestAllocatePreviewAddressUnderConcurrencyNeverSharesAPort`,
`TestAllocatePreviewAddressReportsAnExhaustedRange`,
`TestActivatePublishesThePreviewOnTheTailnetBeforeTheReleasePointerMoves`,
`TestActivateStopsTheCandidateWhenTheTailnetRefusesThePort`,
`TestActivateReportsTheTailnetUnavailableWithoutAPublisher`,
`TestFailedTailnetPublishPointsTheAddressBackAtThePredecessor`,
`TestFailedTailnetPublishWithdrawsTheAddressWhenThePredecessorStaysDown`,
`TestPublishPreviewAddressWithdrawsAMappingItCouldNotRecord`,
`TestRestoreTailnetLeavesAForeignMappingAloneAndUnpublishesTheRow`,
`TestWithdrawPreviewAddressWithdrawsOnlyTheMappingTheRowVouchesFor`,
`TestRemovePreviewWithdrawsTheTailnetAddressOnBothExits`,
`TestSweepTailnetWithdrawsOrphanedPortsAndUnpublishesDeadAddresses`,
`TestSweepTailnetWithdrawsAMappingTheRowDoesNotVouchFor`,
`TestSweepTailnetReadsTheAddressTableBeforeTheServeConfig` and
`TestSweepTailnetStaysQuietAboutAnUnreadableServeConfigWithoutLivePreviews`, with `tailscale serve` itself
driven through a fake in `selfcfg/tailscale_serve_test.go` (`TestPublishArgvFollowsTheTailnetsHTTPS`,
`TestPublishRefusesAPortSomebodyElseServes`, `TestPublishRefusesAFunnelledPort`,
`TestPublishWithdrawsAMappingThatDidNotTake`, `TestWithdrawFallsBackToTheOtherScheme` and
`TestLoopbackUpstreamReadsOnlyAPlainLoopbackProxy` among them); the
reconciler: `TestPreviewReconcilerClosesOnlyAPullRequestItReadAsClosed`,
`TestPreviewReconcilerRecordsEachHeadMoveAndTheTitle`, `TestPreviewReconcilerBacksOffAfterARateLimit`
(only the wrapped sentinel backs off; three unreadable texts, "429" among their words, do not),
`TestOpenPreviewTargetsHandOverOnlyPreviewsOfTheTriggersGitHubRepository`,
`TestPreviewReconcilerSpendsItsReadBudgetAcrossPassesAndRepositories`,
`TestPreviewReconcilerStopsAtARepositorysFirstFailure` and
`TestPreviewReconcilerStartRunsAPassAndStopWaitsForIt`; the routes:
`TestTestPullRequestPreviewApprovesBuildsAndCopiesVariables`, `TestTestPullRequestPreviewRefusals` (a
pull request numbered 429 is not a rate limit), `TestPullRequestRateLimitIsAQuotaRefusalNotANumber`,
`TestTestPullRequestPreviewRefusesQuotaAndPortsBeforeWriting`,
`TestTestPullRequestPreviewAuditsARefusalAfterTheApproval`,
`TestTestPullRequestPreviewRebuildsAfterItsAddressWentDead`,
`TestPullRequestListsDropAPreviewWhoseCleanupSucceeded` (both listings),
`TestClosePullRequestPreviewIsDestructiveIdempotentAndAudited`,
`TestDeploymentMergeRejectsMalformedOrIncompleteTargetsBeforeGitHub`,
`TestDeploymentMergeRechecksTheTargetDespiteACachedListing` and
`TestMergePullRequestFromDeployPageReconcilesAndRequiresSession`;
`TestOpenAddsPullRequestPreviewColumnsToAPreExistingDatabase` covers the added columns and table on a
pre-feature database. Database branches: `TestNormalizePreviewBranchPolicy`,
`TestPreviewBranchesAreRequestedForAPreviewAndNeverForAFork` (once per preview, kept across heads, none
for a fork or an unrecorded head, the branched reference copied and the pooled one skipped),
`TestPreviewBranchLifecycleKeepsItsSignInAcrossARefresh`, `TestMaskShapeKeepsAValuesShapeAndNothingElse`,
`TestPreviewBranchPolicyIsAnAdministratorsInASession` and `TestPreviewBranchFromTestToRefresh` (the
listing, the resolution in every shape, `.pooled` refused, a fork's preview still isolated, the refresh
carrying the sign-in); live, as root, `TestLivePreviewDatabaseBranchIsThePreviewsOwnAndGoesWithIt`
(PostgreSQL from a dump), `TestLivePreviewDatabaseBranchOfAMariaDBDump` and, with `JD_TEST_WALG`,
`TestLivePreviewDatabaseBranchRecoversFromThePointInTimeArchive`: the preview resolves the branch's own
address and password and joins its own database network alone, the branch holds the backup's rows, a row
written there is not in production and production's later row is not there, production's name does not
resolve on the preview's network, the start-up sweep keeps the branch, a masked branch has the column
overwritten in its shape with its NULL kept, a fork's preview gets none and still meets isolation, and
removing the preview removes the branch with nothing left carrying its label and production's rows intact. Browser coverage (`deploy-project.spec.ts`, `git-features.spec.ts`, `git-ui.spec.ts`)
posts the exact head with the variable choice and the fork acceptance, reads a fork before building it,
refuses a held preview from the picker and re-reads a head that moved under the dialog, retries a failed
cleanup from the Git page's row rather than testing again, holds the strip's verb on a Ready preview, and
confirms the close against its project. A merge from Overview sends the reviewed repository, base and
head, and a refused retarget at the same commit keeps confirmation disabled.
`lib/pull-requests.test.js` pins the readings the surfaces share
(a removal that ended short of success is a failed cleanup, which previews hold the verb back, the Merge
verb's promise, why a listing could not be read). Not verified here: a real tailnet — `tailscale serve`
is exercised through its recorded status shapes; the sweep's place before the engine is
`TestStartSweepsPreviewAddressesBeforeTheEngineResumesRuns` (an expired lease the fake publisher observes
still expired when the sweep reads the config), while the reconciler's start is compile-checked, not
driven end to end.
