# Virtual machines

[Operator setup and provider matrix](../../guides/vms.md) · [Frontend](../frontend/features/vms.md)

The dashboard asks the manager responsible for each guest. It does not own a second VM database.
`internal/api/modules.go` constructs the local `vms.Service`, the provider catalogue in `vms.Cloud`
and the installation planner. `api/handlers_vms*.go` mounts the routes under `/api/v1/vms`.
An install profile can hide this area. The route guards apply independently of that preference.

## Request boundaries

| Method and path relative to `/vms` | Gate and effect |
| --- | --- |
| `GET /` | `read`. `?provider=id` limits discovery to a manager. `?local=1` excludes all cloud discovery and account data. |
| `GET /{provider}/{id}` | `read`. Fresh details, allowed actions and an opaque review token. |
| `GET /{provider}/setup` | `read`. Inspect prerequisites and resolve an installation plan for a local provider. |
| `POST /{provider}/install` | Session and `system.admin`. Accept a reviewed plan for a supported host. |
| `GET /{provider}/choices`, `PUT /{provider}/connection` | Local administrator session only. Read creation choices or test and save credentials. |
| `DELETE /{provider}/connection` | Local administrator session and `s.destructive`. Forget this connection. |
| `POST /{provider}` | Session and `system.admin`. Validate synchronously, then enqueue creation. |
| `POST /{provider}/{id}/…` | Session. Literal verbs select the action and permission. `service.control` for start, shutdown, restart, pause and resume. `system.admin` for resize, snapshot and both autostart changes. `s.destructive` for force-stop, delete, undefine, restore and delete-snapshot. |
| `GET /{provider}/{id}/console`, `GET /libvirt/{id}/display` | Same-site WebSocket, session, `terminal` and enabled web terminal. No generic proxy endpoint. |

Every cloud request also passes `vmCloudOwner`. A local dashboard administrator's session identifies
one account by its numeric user ID. Hub sessions, tokens and assistant dispatch cannot supply an owner.
An unauthorized inventory omits cloud providers entirely. Cloud mutations reuse the same action routes
and capability checks. The credential routes explicitly refuse hub sessions. VM responses with inventory,
setup or credentials must not be cached by intermediaries. The assistant catalogue offers local reads
only. Return setup details and media descriptions to the assistant without the install plan value,
media selection IDs or machine review token. Redact a copy so cached media remain usable by people.
Keep both socket handlers in `agentStreamHandlers` and all VM writes out of model dispatch.

## Discovery and operations

- `providers.go` registers local managers, the process observer and the cloud implementations.
  `service.go` and `cloud.go` probe in parallel with per-provider limits. Local reads have a 12 s
  budget and 3 s list cache. Cloud reads have a 25 s budget and 10 s cache, bound to owner, connection
  revision and generation. A failed probe is distinct from a successful empty list. Successful writes
  invalidate the list. A provider page avoids polling unrelated accounts.
- For a local manager use its own registry, local member or system connection. Incus and LXD use
  isolated client settings and local selection. Use the local daemon’s list of supported drivers to
  determine whether QEMU is available. Keep the inventory readable even if it is absent. Recheck
  before queueing and launching an image. Reject duplicate project and name pairs on this member.
  Bind the UUID or, for older daemons, the reported creation time to the guest link so a reused
  name cannot silently acquire the replacement’s review token. The process observer enumerates running hypervisors,
  matches managed QEMU UUIDs only when supported by active inventory and never signals a process.
  A missing stable identity for a reusable slot, name or path leaves the guest read-only.
- `validate.go` handles reserved route segments and unsafe native IDs. Route IDs are compared with
  freshly listed candidates. A cloud URL contains a digest of the per-connection revision and native
  ID plus a tag checked against the current connection. Only the owner's response has the native
  `externalId`. The tag detects reconnection during a console. Authorization always comes from the
  current principal and the provider inventory.
- `targetToken` detects stale confirmation. Re-read the guest and compare identity, state, resource
  dependencies, disks, interfaces and snapshots before acting. A clone reviews `sourceToken`. Image, media and cloud
  creation use driver-specific choices. The browser cannot supply a tool, arbitrary flags, a path,
  device index or API base URL. Keep unavailable actions out of the driver response and reject
  unsupported changes server-side. A vendor write can still race an independent operator after the
  final read. A stable storage reference cannot establish that the bytes on disk are unchanged. Do not blindly replay a timed-out write.
- For a cloud resize, verify the original plan as well as the CPU and memory allocation. Different
  processor families may offer the same allocation. Recheck the guest after paging through sizes,
  including EC2 disk and interface attachments. OCI compares the reviewed instance fields,
  including its image and shape, before using the latest ETag for the conditional write.
- Linode replaces its only manual snapshot on creation. Recheck the slot and active backups after
  the network lookup, immediately before submitting a snapshot. On UpCloud, recheck the server
  and disk attachments after paging through backups before power changes or deletion.
- `runner.go` resolves fixed host tools with `hostexec`, explicit arguments, a controlled environment
  and bounded output. Root's VirtualBox and Workstation clients need a host systemd scope so their
  children can outlive the dashboard container. Their daemon startup must never fall back to the
  container cgroup. Check trusted registry and storage ownership before acting on file-backed IDs.
  For Workstation, bind VMX disk attachments and saved state to the review separately from the
  snapshot database. Recheck the attachments in the last inventory before calling `vmrun`.
- `libvirt_media.go` enumerates trusted read-only ISO files and the active default directory pool.
  Bind image identity, pool, network and boot method to the selection. Create a new volume. The serial
  path uses `virt-install --location`. The graphical path uses `--cdrom` and `vnc,listen=none`.
  Installation runs inside the guest after job completion.
- `libvirt_xml.go` binds disk source attributes, nested endpoints, backing chains and external
  data files to the guest review without exposing them in the API. Leave cloning and internal
  snapshots of images with separate data files to the native manager.

## Credentials, jobs and audit

`store/schema_vm_connections.go` adds one row per `(owner_user_id, provider)` with an account
foreign key. `vms/accounts.go` seals the owner, provider, random revision and credentials together.
A first save checks a draft bound to the opening session. Replacement and removal compare the prior
revision in storage. If decryption fails, retain the revision so the owner can disconnect without
using the damaged secret. [Master key rotation](../security/master-key.md) covers these rows. Keep
the assistant's secret inventory complete across owners and fail closed on an unreadable seal.

`cloud_client.go` checks the fixed vendor HTTPS hosts and paths, resolved public addresses, redirects,
timeouts, pagination and response bounds. Keep authorization tied to the selected origin. Never accept
credential-file token URLs, pagination origins or raw vendor error bodies as trusted data. Before
each request that uses a saved connection, verify the owner still has an active administrator
account and the saved revision still matches. This covers delayed writes after catalogue lookups.
A request already sent to a provider can still complete after access changes. Adding a
provider requires tests for malformed and incomplete inventory, scope escape, ambiguous identity,
stale choices, destructive dependencies, guest access eligibility and unavailable resources.

Creation is a `vms.create.<provider>` job with a 30-minute limit. Leaving a page releases the watcher.
Cloud jobs carry a server-only owner ID checked for list, detail, stream and cancel. The stream also
checks session revocation. Local actions and connection changes go through the audit middleware.
Creation and installation record acceptance and a separate result. Cloud creation uses a shared
opaque correlation value for its two audit entries. The creation recorder takes its outcome from
the terminal job state, including cancellations and recovered runner failures. Keep API keys,
cloud names, SSH destinations,
login data, snapshot names and provider payloads out of shared cloud audit details. The provider,
action, actor and opaque machine reference remain visible to audit readers.

`handlers_vms_install_*` owns the reviewed host recipes. Check the host, boot, package state and KVM
before offering installation. Read the host's distribution and full version through
`netsec.HostDistribution`. Only Debian and Ubuntu qualify for APT by their own distribution ID.
A matching `ID_LIKE` alone cannot enable a recipe. Recheck the digest on acceptance and in the job.
For APT, use the fixed isolated Python helper and host bindings, holding the package and list locks
across re-resolution and commit. Match additions including version, architecture, SHA256 and automatic
flag. Refuse removal, repair or upgrade. The LXD snap review names the default channel. Other platform
setup can be manual.
The package admission lock covers dashboard package changes, updates, Certbot installation and hub
upgrades. An adopted detached install recovers the result recorder from its accepted audit entry.
Never trust a process output file to establish an actor.

## Live access

A connection revalidates the session before and after attachment and periodically while open.
In detail reads, `consoleIdentity` lets an open text client recognize the same running guest
across unrelated resource changes. It includes the provider, guest identity, name and project.
Cloud route IDs also bind the connection. Every new attachment still requires `targetToken`.
Disconnect or revocation cancels the provider session, including blocked I/O. Opening, refusing an
attachment and closing are audited. Guest input is never a command on the host. Provider shell and
serial sessions are disposable and do not use the persistent host terminal holder. Multipass exec
requires explicit consent and `service.control` because it can start an instance.

SSH uses port 22 and only a freshly reported literal private IP for a local guest or an eligible
public address for a cloud guest. Do not treat a guest agent as proof of ownership. Password login
asks OpenSSH to check the fingerprint interactively without the host's config, keys or agent.
Key login accepts a bounded one-use message after upgrade, checks the supplied host fingerprint,
then authenticates in memory. It is unavailable to hub sign-ins. No key material belongs in the URL,
argv, logs, database or the PTY input queue.

The display handler relays binary RFB on a separate authenticated socket. Libvirt must identify a
single VNC display. A fixed Python helper passes a local socket to `virDomainOpenGraphics` through
the system connection, preserving VNC authentication. It does not parse a VNC address or bind a port.
The client connects explicitly and releases input when hidden.

## Verification

Use the changed-file checks from [CONTRIBUTING](../../../CONTRIBUTING.md). For the VM boundary,
exercise `go test -race ./internal/vms` and `go test -race ./internal/api -run '^TestVM'` from
`backend/`. Provider tests use scripted clients, local sockets and simulated HTTP responses.
Check a real installer, console or power operation only on disposable infrastructure with no
production guests, networks, disks or credentials attached. A contract fixture establishes the
outbound request and result handling. It does not establish live account permissions or billing.
