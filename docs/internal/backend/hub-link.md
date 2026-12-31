# Connecting to Just Hub

A server administrator can connect this dashboard to a Just Hub: a separate app that runs as its own machine
on the same tailnet and shows many dashboards in one place. The hub lists the server with its health and
version, offers the other linked servers in the dashboard's own switcher, and, at a scope chosen on this
machine, can ask it to do the same few things a linked just-dashboard.com account can. It is optional, does
nothing until an administrator connects, and can be switched off outright with `JD_HUB_LINK=false`.

**The contract is [hub-link-protocol.md](hub-link-protocol.md)**, with its vectors in
[`hub-link-vectors.json`](hub-link-vectors.json). That file is normative for both sides; this page records how
the dashboard implements it. It is the account link's protocol pointed at a different peer, so read
[account-link.md](account-link.md) first: everything there about signing, the sequence, the snapshot and its
scopes, command verification, the replay table, budgets, automatic updates and the dashboard's own containers
applies here unchanged, with the names below.

Hub sign-in (protocol section 9) is built and **off by default** (`JD_HUB_SIGNIN=false`): see
[Hub sign-in](#hub-sign-in). It is the documented exception to invariant 2, with its limits in
[invariants.md](../security/invariants.md#the-exception-hub-sign-in).

## One engine, two instances

`backend/internal/accountlink` is the engine: identity, signed client, sequence, request flow, heartbeat,
command verification and execution, update policy, loops and backoff. A `Profile` (`accountlink/profile.go`)
says what one instance is, and `Hooks` are where an instance adds behaviour of its own. The account link is
`accountlink.AccountProfile`; `backend/internal/hublink` builds a second instance with the hub's profile. The
two run side by side in one process and share nothing:

| | Account link | Hub link |
| --- | --- | --- |
| Settings keys | `account.link.*` | `hub.link.*` |
| Replay table | `account_link_commands` | `hub_link_commands` (`store/hub_link_schema.go`, additive) |
| Base path, part of every signed string | `/api/link/v1` | `/api/hub/v1` |
| Identity and sequence | `account.link.identity`, `.sequence` | `hub.link.identity`, `.sequence` |
| Sequence rule | `stored + 1` | `max(stored + 1, unix milliseconds)` in the same statement (`ClockSequence`), so a database restored from an older copy carries on above every number it sent |
| Where it points | `JD_ACCOUNT_URL`, fixed by configuration | Chosen at connect time, stored with the request and the link (`OriginPerLink`); must pass the tailnet rule |
| Discovery | `GET /site` before a request | None: the protocol header on `POST /requests` is the version check |
| Approval | A code approved on the site | A code approved in the hub, or a one-time token |
| Heartbeat reply | `ok`, `heartbeatSeconds`, `pendingCommands`, `siteKeys` | The same, plus `fleet` and `notices` (required) and `signIn` (optional), strictly decoded (`ReplyView`) |
| Pacing, default interval | 4 a minute, 30 s | 12 a minute, 15 s |
| Key id and owner label | `kid` may hold a dot; any non-empty label | `kid` has no dot; the label is the hub's name, `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` |
| Key rotation | `siteKeys` in a reply adds a successor and retires old keys | None: `siteKeys` is decoded and ignored (`IgnoreAnnouncedKeys`) |
| Audit actor, destructive-budget key | `account:<owner>` | `hub:<hub name>` |
| Audit actions | `account.link`, `account.unlink`, `account.command.*`, `account.update.auto` | `hub.link`, `hub.unlink`, `hub.command.*`, `hub.update.auto`, `hub.capability.on`, `hub.capability.off` |
| Command kinds | The nine of protocol 7.1 (`Options.Kinds` empty) | The nine, and protocol 2's kinds (`Options.Kinds` from `hublink/kinds.go`), each behind a capability (`Options.Capabilities`) |
| Results | Stored with the row and sent from the outbox (`accountlink/outbox.go`) | The same, and a kind of protocol 2 may add `data` |
| A `backup.run`'s trigger | `account_link` | `hub_link` |
| Receipt for a Hub backup | Omitted | With operate or maintain scope the latest run can carry its exact command ID to the Hub link that requested it, once the worker finishes |
| Messages | "the site", "on the site" | "the hub", "in the hub" |
| Switch | `JD_ACCOUNT_LINK` | `JD_HUB_LINK` |

Each instance has its own `Host` (`newAccountHost(s)` twice in `api`), so their snapshot rates are their own,
while a command does the same thing whichever link sent it. Each keeps and evaluates its own update policy; a
server installs an update when either says so, and the installer refuses a second run while one is under way.
`TestTheAccountLinkAndTheHubLinkRunSideBySide` links both on one store, heartbeats both, runs a hub command,
and ends each link in turn while the other keeps running. `TestTheAccountLinkKeepsItsKeysWhereEarlierReleasesWroteThem`
pins that the refactor moved none of the account link's stored keys.

The hooks the hub link uses:

| Hook | What the hub link does with it |
| --- | --- |
| `Admit` | Before anything is sent on a stored link: an idle link sends nothing, the URL rule as it applies to a stored link, and the hub node check (both below). It replaces the account link's "still `JD_ACCOUNT_URL`" check everywhere that check ran (the top loop, the heartbeat, a manual sync, whether an unlink tells anyone) and also runs before every command poll and every result. Its refusals (an idle link) wrap `accountlink.ErrIdle` as well as `hublink.ErrURLRefused`; any other error is a check that failed this time, which the engine counts as a failed exchange. A manual sync (`SyncNow`) answers with a refusal and puts any other error on the status as a failed heartbeat. Hub sign-in asks `admitRule`, the same without the node check, on every use of a hub session |
| `BeforePoll` | The hub node check before every poll of a pending request, in whichever process polls it. A `*RequestEndedError` ends the request as failed and nothing is sent |
| `OnReply` | Decodes and checks `fleet`, `notices` and `signIn`, and returns the write the engine runs inside the heartbeat's own transaction, only while the link is still the one it was sent for: it caches them in `hub.link.view` and ends every sign-in grant whose hub user the reply no longer offers, and audits those ends once that transaction commits. A reply that does not decode strictly fails the heartbeat and nothing in it is used |
| `OnClear` | In the same transaction that ends a link (disconnect, removal in the hub) or stores a new one: deletes `hub.link.view`, `hub.link.capabilities` (every capability off), the hub's log drain, every sign-in grant and ticket record, and every hub session. After commit the dashboard reloads the drains if needed and writes the audit entries |
| `HeartbeatExtra` | Adds protocol 2's keys (`keys.go`: `protocolVersions`, `capabilities`, `jobs`, from `operate` up `backupJobs` and the enabled features' `backupPeers`, `apps` and `logDrain`, and at `maintain` the enabled features' `ssh` and `approvedScripts`), then the fleet fields `os`, `signins` and, from `operate` up, `certificates` and `imageScans` (protocol 5.4, `fleet.go`), and with `JD_HUB_SIGNIN=true` `signIn: {grants: [...]}`; the engine keeps such keys whole and cuts the snapshot's lists to make room. None of them is in `accountlink.Snapshot`, so the account link never sends them |

## Files

| File | What it holds |
| --- | --- |
| `hublink.go` | The profile, `Options`, `Service` and its methods: `Connect`, `Poll`, `Await`, `Cancel`, `SetScope`, `Disconnect`, `Sync`; the engine's errors under this package's names |
| `url.go` | The URL rule (2.2), the test origin, the decision on a stored link (`admitStored`) |
| `node.go` | The hub's machine (2.4): the check before sending, the dialer's gate, recording a node later, setting a link idle (`goIdle`), `NodeNote` for the begin audit |
| `dial.go` | `tailscale status --json` on the host, and the dialer that only reaches a hub over `100.64.0.0/10` |
| `view.go` | The fleet, notices and sign-in offer: strict decoding, per-entry rules, the cache |
| `fleet.go` | The fleet fields of every heartbeat (protocol 5.4): `FleetSources`, one cached reading per field refreshed in the background on its own interval (6 hours for packages, 10 minutes for certificates, 5 for scans, 1 for sign-ins; 2 minutes after a failure), the scope cut, the 24 KiB cap on the two lists, and `AuditSignIns`, the sign-in counts read from the audit log |
| `status.go` | `Status` (`GET /dashboard/hub`), `Session` (the `hub` field of `/auth/session`), `Hello` and its exact bodies |
| `ticket.go` | Hub sign-in tickets: the shape, the pinned key, the signature, the payload scanned token by token, the server, time and second-factor checks, and the device check (protocol 9.4, 9.7 steps 3 to 10) |
| `redeem.go` | `Redeem`: section 9.7 from the switches to the session, and its `hub.signin` audit entry |
| `signin.go` | Grants (`Allow`, `Revoke`, `Grants`), the heartbeat's `signIn`, the hub-session check auth asks on every use, and every link and switch event that ends grants or hub sessions |
| `kinds.go` | Protocol 2's kinds (7.6): `Kind` (the engine's `accountlink.Kind` and an optional `Resume`), `registry` (one line per feature; a method, so a long kind can start its job on the `Service`), `BudgetSpent`, `ResultSent` |
| `capabilities.go` | The closed table of capabilities with their words and honest sentences (7.5), what is offered, `SetCapability`, `CapabilitiesOn`, the status's list |
| `jobs.go` | Jobs (7.7): `StartJob`, `Job.Phase`, `Succeed`, `Fail`, `ResumeState`/`SetResume`, `SucceedAfterFailing`/`KeepAfterEnd`, settling and reconsidering at start, the heartbeat's `jobs` |
| `keys.go` | Protocol 2's heartbeat keys (7.8): `HeartbeatKey`, `keyRegistry` (one line per key), the shared 16 KiB budget |
| `backup_jobs.go` | `backupJobs` (7.8.2): `BackupJobFact` and its rules; the facts come from `Options.BackupJobs` |
| `kind_ssh.go` | `ssh.key.add`, `ssh.key.remove` and the `ssh` key (7.9.2, 7.8.5): `SSHHost`, `SSHKeys` (`Options.SSH`, one per Service) holding the last reading, refreshed in the background each minute and again by each command before its result, a reading started before a command's being dropped as older; the step-12 checks, the reason words, the 20-account and 50-key limits and the halving that cuts whole accounts before keys. The rules of a key line and of whose keys these are live in `linuxusers/keyholders.go` (`ParseStrictKey`, `KeyHolders`, `AddHolderKey`, `RevokeHolderKey` and what counts as another way in), so the write checks them again whoever calls |
| `kind_site_check.go`, `site_check.go` | Public site checks (7.11), argument and address rules, the per-run HTTP transport and result. `api/hub_site_check.go` supplies the resolver and TCP dialer through `Options.SiteCheck` |
| `kind_patch.go` | `packages.upgrade` (7.9.1): `PatchHost`, the plan, the job that follows the Packages page's job and re-attaches after a restart, `refreshOSUpdates` |
| `kind_reboot.go` | `host.reboot` (7.9.1): the order before the reboot (`rebootInTurn`), and the checks right before it, and the settling after the boot by the boot's name |
| `scripts.go`, `kind_script.go` | Owner approvals for `script.run`, the `approvedScripts` key and the job (7.13). `api/handlers_hub_scripts.go` gates local review and `api/hub_scripts.go` opens and runs the definition |
| `kind_log_drain.go` | The two `logs.drain.*` commands, `logDrain` status and the delivery checks shared with `logdrain/hub.go` via `api/hub_log_drain.go` |
| `kind_backup_verify.go` | `backup.verify` (7.9.4): its argument check and `BackupVerifyHost`, which `api/hub_backup_verify.go` implements |
| `kind_backup_peers.go` | Backup partners (7.9.3): the four `backup.peer.*` kinds, their argument rules, the `BackupPeersHost` they call (`Options.BackupPeers`, from `api/hub_backup_peers.go`), `backupPeers` (7.8.4), and `ServerName`, the keeper's name from the fleet. The host's half is the `backuppeers` package (the sender's sealed key, the keeper's accounts, folders and usage) and `netsec/sshd_peers.go` (the Match blocks' drop-in) |
| `kind_apps.go` | The kinds of hub 0.8 (7.10): `AppsHost`, their arguments, their `data`, the 48 KiB checks; the host is `Options.Apps` |
| `hubstub/` | A signature-less stand-in hub for the `api` and `admin` tests |
| `standin_live_test.go` | `TestStandInHub`: the tests' signing hub served to a real dashboard process for end-to-end runs in a throwaway container, with a control API; skipped unless `JD_HUB_STANDIN_ADDR` and `JD_HUB_STANDIN_CONTROL` are set |

Outside the package: `api/handlers_hublink.go` (routes, construction), `api/hub_kinds.go` (what protocol 2's kinds
share on this side: `hubSpend` and the `backupJobs` facts; each feature's host is an `api/hub_<feature>.go` of its own,
`api/hub_ssh.go` for SSH keys, which records what the hub changed as `system.user.sshkey.*` by `hub:<hub name>`, `api/hub_patch.go` for the two kinds of 7.9.1), `api/hub_fleet.go` (the fleet fields' sources: the Packages check, the certificate inventory, the live image scans), `api/handlers_hubsignin.go` (the redeem
and grant routes), the `hub` field in `api/handlers_auth.go`, `admin/hub.go` (terminal commands),
`store/hub_link_schema.go` and `store/hub_signin_schema.go`, `auth/hub_signin.go` (hub sessions, and the end of a
grant inside auth's own transactions), `httpx.RefuseHubSession`, `JD_HUB_LINK*` and `JD_HUB_SIGNIN` in `config`,
and on the frontend `app/hub/enter/route.ts` with `lib/hub-enter.ts`, `components/hub-link/sign-in-panel.tsx`
and `components/hub-link/capabilities-panel.tsx`. In the engine, `accountlink/kinds.go` (a link's own kinds,
reasons, `data`) and `accountlink/outbox.go` (the result outbox) serve both links.

## The URL rule and how a hub is reached

`Connect` reads the address a person typed in the order of protocol 2.2 and stops at the first failure, with
that step's code: an origin only (a bare host is read as `https://`), spelt one way (lowercase, no trailing dot,
no `:443`), `https`, a name not an address (`hub_url_invalid`); this server on a running tailnet with a
`.ts.net` MagicDNS suffix, read from `tailscale status --json` on the host (`CurrentTailnet.MagicDNSSuffix`, else
the top-level field, else the self name without its first label); exactly one label under that suffix
(`hub_url_not_tailnet`); not this server's own name, on any port, because a browser sends a host-only cookie to
every port of its host (`hub_url_same_host`). Then, when tailscaled's LocalAPI can be asked
(`tailnetgate.NewLocalAPI`), `whois` on the address the dashboard would dial must name that same machine
(`hub_not_on_tailnet`); when it cannot be asked the check is skipped and logged, since the certificate and the
steps before already bind the name. A name with no tailnet address (see "Reaching the hub") leaves nothing to ask
about: the skip is logged, `Check` shows the machine as not checked, and `Connect` stops there with
`502 hub_unreachable`, so no request goes out whose step 8 never ran. Step 8 here (`confirmNode`) changes nothing:
it compares the name only, never a pinned node, so it never marks an address as checked for the connector, and
a `check` of a linked hub's address cannot stand in for the connector's own check. "One hub per server" is checked
before any of this, so a refused second connect never asks the tailnet.

**A stored link is checked again when the connector starts with it** (`admit`, once per link per process, before
anything is sent): steps 1 to 4 need no tailnet and always run, so an address that is not `https`, is an IP literal
or a loopback name, and is not the current test origin, is refused; steps 5 to 7 run when the suffix can be read
(no longer one machine under this server's suffix, or this server's own name, is refused) and are skipped this time
when it cannot. A refusal **sets the link idle in the store** (`State.Idle`, `{code: "hub_url_refused", reason,
at}` in `hub.link.state`, written by `Engine.SetIdle`), revokes every hub session in that same write transaction
(`revokeHubSessionsTx`; see [Hub sign-in](#hub-sign-in)), and audits `hub.link.idle` by `system`
with the reason and `sessionsRevoked`. An idle link stays idle across restarts, whatever the rule or WhoIs says
later: nothing is sent on it, the status says `idle: true` to every reader and gives an administrator the reason as
the last error (`refused`: "this server no longer accepts the hub's address: <reason>; disconnect, then connect
again") with `reachable: false`, the session's `hub` field says `idle: true` too, a manual sync answers
`409 hub_url_refused`, and only a disconnect clears it (without telling anyone). Dashboard settings → Hub reads the reason back
out of that shape (`idleReason` in `lib/hub-link.ts`) and draws the link as **Idle**, with the reason at the top for
an administrator, no Sync now, and a Disconnect that says the hub is not told. While it is idle nothing in the
dashboard links to the stored hub URL, which after "the hub's machine changed" answers on a machine this server
refused: the page's title is the host as text, notices lose their links, and `shellHub` drops the address, so the
switcher has no "Open Just Hub", the palette's hub opens nothing and the rail's notice card no "Open in Just Hub".
`status_test.go` holds the backend to the shape and the flag. A link made at the test origin therefore stops at the
first start after the variable is removed, and putting the variable back does not revive it.

**The hub's machine** (`node.go`, protocol 2.4). The certificate proves only that the answering machine holds the
hub's MagicDNS name, which goes to whichever machine registers it next. So step 8 of the rule keeps the WhoIs answer
as the **hub node** (`{id: StableID, name, owner (the login) or tags}`, `accountlink.PeerNode`): with the request
(`hub.link.request`), then in the link state (`hub.link.state.hubNode`) when the approval is collected, and in the
`hub.link.begin` and `hub.link` audit details (`"not checked: tailscaled could not be asked"` when it was skipped).
Before anything is sent on a stored link, WhoIs is asked about the address about to be dialled: at each connector
start, at least every five minutes (`admitNode` from `Admit`), and whenever the dialer is about to dial an address
it has not checked (`dialGate`, `dialer.gate`, so a DNS or peer change between checks is caught before a byte goes
out). With nothing pinned yet, which is `Connect`'s own request (the one that may carry the one-time token), the
dialer's check is step 8's: a machine of another name at the address is refused with `hub_not_on_tailnet`. A check
that is due when the hub's name has no tailnet address sends nothing and counts as a failed exchange or poll, since
the transport could otherwise carry the request on a connection it keeps open, with no dial and so no check.
Another `StableID` sends nothing and sets the link idle with "the hub's machine changed", in the same way as
above, audited `hub.link.node_changed` with the old and new node. No machine at the address (`ErrNotAPeer`) sends
nothing and counts as a failed exchange with "the hub's machine is not on this tailnet", backing off without going
idle. tailscaled not answering (`ErrUnavailable`, or an answer with no `StableID`) sends, and is logged at most once
an hour. A link or request stored without a node records the first answer whose node name is the stored host (an
answer naming another machine sends nothing), audited `hub.link.node_recorded` for a link. While a request is pending
the check runs before **every** poll (`BeforePoll`), in whichever process polls it: another `StableID` ends the
request as failed with no key, `serverId` or name stored, and audits `hub.link.node_changed`; the link pins the
request's node as it stood at the poll that collected the approval. At the test origin no WhoIs is asked and no node
is recorded.

**Reaching the hub.** The hub link's HTTP client (`dial.go`) uses no proxy and a dialer of its own: the system
resolver's answer if it is in `100.64.0.0/10`, else the tailnet IPv4 address `tailscale status` lists for the
peer of that name (cached for a minute, dropped after a failed dial), else the hub is unreachable. It never
dials anything outside `100.64.0.0/10`. TLS still verifies the certificate for the name, against the system
roots, and the request's `Host` is the name. Redirects are refused.

**The test origin.** `JD_HUB_LINK_TEST_ORIGIN` names one loopback origin (`http` or `https`, `localhost`,
`127.0.0.0/8` or `[::1]`); anything else refuses to start. A hub URL equal to it skips the rule and is dialled as
written, and no WhoIs is asked about it; every other URL still goes through the whole rule, and signing, scopes and
commands are unchanged. With the stored hub URL at the test origin exactly two rules relax (protocol 2.3): a notice
`href` must be on that origin, whatever its scheme, and a fleet `endpoint` may be a loopback `http` or `https`
origin, or one under this server's own MagicDNS suffix; any other `https` origin is still removed. When it is set
the backend logs a warning at start and `GET /dashboard/hub` reports it as `admin.testOrigin` (the Settings page
uses it to accept `?connect=` naming that origin, or its host, exactly). It is read by `config.go` and the terminal
commands only, and on purpose appears in no `.env.example`, no Compose `environment:` map and no operator guide.

**A loopback dashboard's own address**, as the local end-to-end harness runs it, is reported by the rules that
apply everywhere, with nothing special for tests: `access.kind` is `tunnel` when `JD_SITE` is empty, `localhost`
or `127.0.0.1` (protocol 5.1, `accountHost.access`), and `access.endpoint` is the address a browser opens it at,
for example `http://127.0.0.1:18443`. A hub in dev mode keeps a loopback endpoint (5.3's endpoint rule, its dev
clause) and relays it in `fleet`; a dashboard linked at the test origin keeps it (6.1). Protocol 6.1's "left out
when that server is reached by an SSH tunnel" is what 5.3's rule does to such an endpoint in production (it is not
an `https` origin on the hub's WhoIs node), not a separate rule on `access.kind`. The side that was wrong was this
dashboard: at the test origin it used to keep any `https` endpoint as well.

## What the dashboard keeps from each reply

The switcher and command palette use all valid cached entries, up to 1,000. A new Hub sends
a notice linking to its Servers page if the shared list is too large for one heartbeat reply.
Earlier Hubs can return only 500 entries or fewer without that notice. Open Just Hub for the
complete list available to your account. With sharing off only this Dashboard appears.

The reply is decoded strictly at the top level: an unknown field, a missing `ok`, `heartbeatSeconds`,
`pendingCommands`, `fleet` or `notices`, `ok` not `true`, a `fleet` or `notices` that is not a list, or a `signIn`
that is not an object holding exactly a list `users`, fails the heartbeat and nothing in it is used. Each element
of `fleet` (at most 1,000 kept), `notices` (at most 20) and `signIn.users` (at most 50) is then decoded on its own
(`[]json.RawMessage`, then each element strictly into its type) and checked against protocol section 6, because the
lists are for display and one server's bad value must not stop every other server's heartbeat: an element with an
unknown field, a wrong type or a missing required field is dropped, as is a `serverId` of the wrong shape, a name
outside 1 to 64 characters or breaking the text rule of 5.3 (no Unicode Cc, Cf, Zl or Zp character, so no line
break or bidirectional control), an unknown `state`, a second entry claiming `self`; a notice with a bad `id` or
`level`, a title outside 1 to 120 characters or a body over 1000; a hub user that breaks the pattern of 6.3. A
fleet `endpoint` must be an `https` origin, one label under the hub's own MagicDNS suffix, or it is removed and the
entry kept without a link. With the hub at the test origin a loopback `http` or `https` origin passes instead, or
one under this server's own MagicDNS suffix; any other `https` origin is removed there too. A notice's `href` must
be on the hub's own origin (at the test origin, with its scheme) or it is removed. Nothing in a reply
changes anything on the dashboard except the heartbeat interval and the cached view. `siteKeys` is decoded so
strict decoding passes, and never applied (`IgnoreAnnouncedKeys` in the profile): no key is added, no pinned key's
end changes, and a warning is logged once per link. A reply is authenticated by TLS alone, and a key pinned from
one could sign commands; a new hub key needs a new link.

**Writes belong to the link they describe** (protocol 8.9). `OnReply` only checks the reply and hands back its
write; the engine runs it in the transaction that records the heartbeat (`noteHeartbeat`, `kv.updateStateTx`),
which re-reads `hub.link.state` first and writes nothing, neither the interval nor the view, when the stored link
is gone or has another `serverId`. `setStatus` (the last heartbeat time and the last errors in `hub.link.status`)
does the same check in its own transaction. A reply that lands after a disconnect therefore leaves no cached view
and no status behind, and cannot bring an old hub's fleet, notices or sign-in users back under a new link. The
cache also names the `serverId` it came from, and is cleared with the link.

## The hub's words are shown as the hub's

A hub that is taken over can put any text in what it sends, and within the rules some of it could read like this
dashboard's own prompt ("your session expired, sign in again"). Protocol 8.10 says every piece of it is shown as
plain text attributed to the hub. In the backend that is the hub's `message` in an error: the profile's `Speaker`
("Just Hub") makes `APIError` quote it as `the hub answered 503 maintenance. Just Hub (hub) says: "…"`, named by the
link's `owner.label`, or by the hub's host before a link names it (`Connect`'s `hub_unreachable`). The message is
cut to 300 characters with its control, format (bidirectional), line and paragraph separator characters made
spaces (`plainText`), so it cannot reorder the sentence around it. So `admin.link.lastError` and the Connect
errors never carry the hub's words unattributed; the account link's messages are unchanged. Notices, fleet names
and `owner.label` are structured fields and stay raw in the API; the pages render them as text under the hub's
name: every notice, in the rail's card and on Dashboard settings → Hub, is headed "Just Hub (<name>) says" before its words,
and its link names the host it opens (`hubSays`, `hub-notice.tsx`, `HubNotices`); the hub's name is said as
"Just Hub (<name>)" (`hubLabel`) on the Settings page, in the palette and in the toast that
announces a link; the switcher's menu is headed "Servers" over the hub's list, with Just Hub as its last row (its
"Listed by" line was cut on 28 Nov 2026), and each palette server says who listed it. Another server's endpoint, and the hub, open from the switcher as plain links with
`noopener noreferrer` (this tab, or a new one on a modified click), and from the palette in a new tab. The Settings page calls `check` as an address is
typed or filled and shows the machine under it, shows `hubMachine` on the request and the link (or that the test
origin checks none) with the hub key's fingerprint to compare with the hub's Settings page, and leaves the scope
unchosen after a `?connect=` link ([feature map](../frontend/features/README.md)).

## Protocol 2: what a hub may ask of this server

Protocol 2 (protocol 7.3 onward) adds capabilities and hub-only kinds. The machinery is proven
with kinds only tests register (`Options.TestKinds`), and each kind arrives in the pull request that defines it:
`ssh.key.add` and `ssh.key.remove` with the `ssh` key (7.9.2, `kind_ssh.go`); `packages.upgrade` and `host.reboot`
(7.9.1, `kind_patch.go`, `kind_reboot.go`); `backup.verify` (7.9.4, `kind_backup_verify.go`); the four
`backup.peer.*` kinds with the `backupPeers` key (7.9.3, `kind_backup_peers.go`); and the kinds of hub 0.8 that are
built (below, protocol 7.10, `kind_apps.go`). Hub 1.4 adds `site.check` (7.11).
Approved scripts use `kind_script.go` and `scripts.go` (7.13).
The `logs.drain.*` kinds add the `logDrain` key (7.12, `kind_log_drain.go`).

**The kind set is each link's own.** `accountlink.Options.Kinds` is the instance's own kinds beside the nine of
7.1; the account link passes none, so `verify` refuses any other kind at step 10 whoever signed it
(`TestAProtocol2KindIsNotOneTheAccountLinkRuns`). For an own kind, `verify` checks the scope (11), then the
capability (11a, `CapabilitySource.On`, read for every command), then `Kind.Parse` (12). `process` runs
`Kind.Run` under the 10-minute limit with a `CommandContext` whose `Actor` is `hub:<hub name>`, encodes its
`Answer.Data` (`EncodeData`: no float, no null, at most 8 deep, 8 KiB or 48 KiB with `LargeData`), and stores the
result. An error made with `RefuseWith(reason, …)` is `refused` and one made with `FailWith(reason, …)` is `failed`,
each with `data.reason`; any other error is `failed` with no word.

**The result outbox** (`accountlink/outbox.go`, protocol 7.3.3). `finishWithResult` stores the result as JSON in
the command's row, in the `UPDATE` that finishes it, and `flushResults` sends every row of the current link
(`server_id`) the peer has not taken, oldest first, stopping at the first failure; `outboxLoop` runs beside the
heartbeat and poll loops with their backoff. A result the peer refuses for what it is (a 4xx about the result, not
the exchange; one with no `code` is a proxy's, not the peer's, and stays owed) is set aside, and one that has failed 10 attempts (`report_tries`) is passed over in each round after
it is tried, so no result holds the others back for long (`TestEveryRefusalOfTheResultItselfSetsItAside`,
`TestAResultThatKeepsFailingStopsHoldingBackTheNext`). `closeInterrupted` stores the "restarted" failure the same way.
Rows written before the columns existed have no `result` and are never sent.

**Capabilities** (`capabilities.go`, 7.5) are kept in `hub.link.capabilities`, written in a transaction that first
checks a link is stored, so a switch is never turned on for a link that has just ended. The value names the link
the switches were turned on for (`serverId`), and they count only while that link is the one stored: whatever
path a link ended or changed by, a switch never carries over to another hub. A capability is offered only
when a registered kind names it. Dashboard settings → Hub draws one switch per offered capability (`CapabilitiesPanel`, the
design system's `OptionRow`) with its words and its honest sentence, and says once that turning one off never
undoes what was done. The route is in `agentExcludedRoutes`, so the assistant never turns one on.

**Jobs** (`jobs.go`, 7.7) are rows of `hub_link_jobs`, one running per kind (a partial unique index). A long kind's
`Run` calls `StartJob` (which refuses `busy`) and answers `JobStarted(output)`; its work then calls `Phase`, and
`Succeed` or `Fail`, each of which asks for a heartbeat. `Start` settles running jobs once per process before the
engine starts: the kind's `Resume` if it has one, else failed with "the dashboard restarted while this ran". Then
each kind's `Reconsider`, if it has one, looks at its jobs that ended `failed` and are still listed, and may give one
its real end with `Job.SucceedAfterFailing` (`KeepAfterEnd` lets it mark a job as looked at).

**Public site checks** (7.11, Just Dashboard 0.9.23) require `operate` or `maintain` and the
`site.check` switch. The link's own dialer still reaches only its pinned hub. For the GET,
`dialPublicSite` asks the system resolver for both IP families, applies `publicSiteAddress` to the
whole answer and passes only checked numeric addresses to the host. A literal needs no lookup.
A run owns a fresh `http.Transport`, without a proxy or kept connections. Each redirect is handled
by hand, including a fresh lookup even for a relative redirect. The run's deadline also applies
to dialing, the TLS handshake and reading the final body. The URL's hostname remains the HTTP
host and TLS name. Only a matching status and a nonempty word cause a body read, capped at 1 MiB.
A blocked address, a network error and a failed expectation are observations in `data`. No response
body, headers, resolved addresses or raw network error travel back. The audit action is
`hub.command.site.check`. For verified checks the local audit includes the arguments,
so use public URLs without secrets.

**Deployment logs.** The [wire contract](hub-link-protocol.md#712-deployment-log-drain) allows only
the linked hub's HTTPS log ingest address and its fixed pair of streams. The command transaction
checks the link id, link time, scope and switch again. The manager reloads after commit.
`SendLogs` applies the link's admission checks even to a reused connection. A test or batch gets
only an HTTP status back so a peer cannot echo a header into the page, heartbeat or audit.
The switch controls setup, removal and status reporting. It can be turned off while the
[drain](../deployments/log-drains.md#the-linked-hubs-drain) keeps delivering.
`kind_log_drain_test.go` covers signed commands, status, refusals, the node pin and all unlink paths.

**Patch in turn** (7.9.1, `kind_patch.go`, `kind_reboot.go`, `api/hub_patch.go`). `packages.upgrade` plans with
the Packages page's check and `UpgradeCommand`. It refuses unsupported plans, competing package jobs
and a pending reboot. It reserves the local package job before spending the budget and writing the
hub job. Only successful admission starts the page's own job
(`packageUpgradeSpec` and `packageUpgradeRun` in `handlers_packages.go`, shared with the page) with the hub's actor
as `StartedBy`; the job's id is kept in the hub job's resume state. A goroutine follows that job: at its end it
counts what changed against the plan, reads `os.updates` again (`refreshOSUpdates`, which stores a reading that
a background one already under way never overwrites), then ends the hub job, so the heartbeat that first lists
it finished carries what is left. After a restart `Resume` follows the same job id, which `jobs.Manager.Adopt`
has taken back from its detached unit before the hub link starts; a job the manager does not have (one that ran
as a child of the process that ended) fails. `host.reboot` uses `hostpower` (`backend/internal/hostpower`), the
dashboard's only reboot and the one a page should share: `Supported` (systemd is the host's init and
`systemctl` answers, as `hostexec.CommandOnHost` reaches them), `Reboot` (`systemctl reboot`), `BootTime`
(`btime` of `/proc/stat`) and `BootID` (the kernel's `boot_id`). A reboot is refused `busy` while packages are
being changed (`upgrading`: the hub's job, or `PatchHost.PackageJobRunning`, which is any running job of
`packageJobKinds` in `api/hub_patch.go`: the page's upgrade, install and removal, VM provider installation and Certbot installation), and an
upgrade is refused `busy` on the same jobs (`rebooting` while a reboot job runs); the other way, while a reboot job
runs, those handlers refuse a person's change with `409 hub_reboot_pending` (`refuseWhileHubReboots`). Each of these
checks fails, rather than lets the change through, when it cannot look for the running job. `rebootInTurn` waits
for `ResultSent`, for a heartbeat whose `LastHeartbeatAt` is after it saw the result taken, and 5 seconds, each
bounded (`rebootTimes`); it then checks again that `reboot` is still on for this link and that no package job has
begun, failing the job instead of rebooting when either changed (`upgradingFailure`: `busy` for a package job, no
reason when the look failed), keeps `askedAt`, and asks. `resumeReboot`
compares the boot's name with the one the job began under, and the boot time with the job's start only on a host
that names no boot: the boot time moves when the clock is set. A job failed as still up keeps `stillUp` in its resume
state; `reconsiderReboot` (the kind's `Reconsider`) takes the mark off at the next start and, when the host came up
since the job began by the same rule and within `rebootCredit` (an hour) of `askedAt`, gives the job its real end,
succeeded with `bootedAt`.

**`script.run`** (7.13) stores only a revision, inode/change stamp and approval flag under the link's
capability grant. `scriptGrants` reads the live link, original administrator and scope. `runScript`
reserves the durable slot and checks them again in a write transaction shared with revocation.
The reservation stays out of heartbeats until launch. A refusal drops it. The job keeps the random
unit ID, actor, script ID and revision for recovery and the completion audit. It never stores source.
Losing the launcher can leave the service running. After an abnormal exit or restart the connector
asks systemd to stop that unit and holds the slot until the manager confirms the unit has stopped
or disappeared. A clock change cannot release the slot. Shutdown keeps an unconfirmed job for startup
recovery. Recovery audits an interrupted reservation without publishing it. An interrupted command
is never replayed. Hosts without a systemd manager refuse launch.
`TestScriptContractMatchesHubFixture` uses the pair in Just Hub's `docs/approved-scripts.md`.
`TestLiveHubScriptIsolation` exercises the real launcher on a systemd test host as root when
`JD_LIVE_HUB_SCRIPT=1`. The regular tests use local files and a stand-in launcher.

**`backup.verify`** (`kind_backup_verify.go`, host `api/hub_backup_verify.go`, protocol 7.9.4) is the Backups
page's restore test of a job's newest successful run (`backups.Store.NewestSuccessfulRun`). The host refuses a
job that does not exist or was imported, or has no successful run (`not_found`), and one with no recovery plan
(`not_supported`); then `Runner.BeginRestoreTest` takes the one place a restore test runs in, so a test a person,
a scheduled run or a deployment started is `busy` before the result says anything started. `StartJob` follows
(its own `busy` releases the place), and the test runs in a goroutine under its own 2-hour context, through
`RestoreTest.Run`, the body `VerifyRestore` runs for the page, with `trigger` `hub_link` on its record and the
phases `restoring` and `checking`. A record that ended, passed or not, is the job's success with `state`; no
record (the test could not start: no room, or `backups.ErrRuntimeUnreachable` when Docker does not answer the
`RecoveryReachable` probe the runner makes first), or one with `noSpace` or `unreachable` (Docker stopped
answering, by the same probe asked again when the check fails or when a check that passed is followed by a failed
clean-up), fails it. `backupJobs` reads those, and an
interrupted test, as `verified` `couldNotRun` (`RestoreVerification.CouldNotRun`). The job keeps the run and the highest restore test id at admission
(`RestoreTest.After`), so `Resume` finds the test's record after a restart with `RestoreTestAfter`: ended, it
settles the job as above; still running or `interrupted` (which `recoverRestoreChecks` sets on a test it finds
still `running`, at start or before the next test begins), it fails the job. A test that had ended and left only its
clean-up (`cleanup_failed`) keeps its verdict, sentence and end time when that clean-up is finished, so a backup
that failed its test is not read later as one that could not run.

### The kinds of hub 0.8

`kind_apps.go` and `kind_apps_restore.go` are the wire of protocol 7.10. The work is in `api/hub_apps.go`,
`api/hub_apps_stop.go` and `api/hub_apps_restore.go`: the host `hubApps`, set when the deployment modules are,
which calls what the deployment and backup pages call.

- `project.export` uses `DeploymentTemplate` (`exportTemplate`, which also gives the `apps` key's `copy`), and
  `deploy.PlanDomains` for `keepDomain`.
- `project.import` uses `ImportTemplate` and then `openApp`.
- `blueprint.list`, `blueprint.get` and `deploy.blueprint` read the built-ins and the server's own templates
  through `ResolveTemplate`; `offered` is the one test of what the hub may see and deploy (the list's rules,
  `hublink.Listable`, nothing privileged or on the host's network, and `withoutHostAuthority`: some fixture renders
  to a plan `deploy.RequiresHostAuthority`, the preflight's own test, lets through). `deploy.blueprint` holds the
  inputs it is sent to the same test (`deploy.BlueprintRequiresHostAuthority`) before anything is spent. A
  repeated command is found (`alreadyOpened`, with `sameAsk`: the same blueprint, version and non-secret inputs)
  before the budget is spent.
- `openApp` follows the page's steps: `Create`, `Save` of intent and source, `Analyze`, `SaveDetection`,
  `PreflightDraftWithSource` with no host authority, `SavePreflight`, `domainHeld` (the dashboard's own name, or a
  domain in another project's plan as it stands, leaves the draft blocked), `Commit`, then `blueprintSchedules` and
  `registerStackAs` (the page's own, split from their handlers), then the first deploy run.
- A draft it leaves belongs to the oldest active administrator, with `owner_username` `hub:<hub name>`. That is
  also how a repeated command finds it.
- `project.stop` and `project.start` queue the page's stop and start runs per environment. What the hub stopped
  is remembered in `hub.apps.stopped`. The stop answers once its runs have ended (`waitStops`, through the
  restore's `waitRun`, up to `hubStopWait`), and the start waits for a remembered stop still running rather than
  answering `busy`. The start passes over an environment any run but a schedule's summary touched after the
  hub's stop run (`ranSinceStop`: a run a worker took up, or one that ended well; a queued run cancelled before
  it began does not count).
- `backup.key.recipient` keeps an age identity sealed in `hub.apps.transfer-key`, whose `transferIdentity` is what
  `project.restore` opens a sealed key with, and lays out the sender's chroot through
  `backuppeers.Keeper.OfferTransfer` (`backuppeers/transfer.go`): a root-owned `/archive-recipient` and a
  `/transfer` the sender's account writes. `Keeper.Remove` without a purge retires both (`retireTransfer`): the
  recipient file and the sealed file go, and `/transfer` goes or becomes root's 0700. Nothing the account built
  in `/transfer` is descended into (`dropSealed` only unlinks).
- `backup.key.seal` runs `backups.Store.HandOverKey` (`backups/handover.go`) for a peer in `Store.Peers`: the
  SFTP session of the oldest partner job to that keeper (`dialSFTP`, pinned host key, tailnet address), the
  recipient read from `/archive-recipient`, and the sealed `backups.Store.ArchiveKeyFile` (the "Export key…"
  file, read without recording an export) written to `/transfer/archive-key.age` by a rename. The callback refuses
  this server's own recipients and spends the budget before the key leaves. The answer is the recipient only.
- `project.restore` is a job with `Resume`; its state (`hubRestoreResume`, never a key) records how far it got.
  The command reads the sealed file once through `Keeper.SealedKey` (`O_NOFOLLOW|O_NONBLOCK`, `fstat`, 8 KiB, one
  link) and
  picks the final archive with `finalArchive` (`CatalogueArchive.OriginRun` and `Finished`, from the sidecar).
  `importing` calls `EnsureArchiveKey` before `ImportArchiveKey`, so the sender's key only opens archives, then
  `Keeper.DropSealedKey`; it reads the kept folder (`Keeper.Folder`) through `Runner.KeptArchives`, checks the
  opened manifest's origin again, reuses an earlier adoption only through `Runner.AdoptedRun` (that archive of
  that folder, with its copy), and otherwise adopts with `Runner.Import` and a `CopyTo` under
  `<data dir>/hub-restores/<sender>`. `project.export` names each written volume's sender volume in the
  template (`blueprint.Volume.From`, set by `namedForRestore` from the plan's mounts and cleared by
  `TemplateFromPlan` for a saved template, by `placeTemplate` for the template a copy or a move keeps here and by
  `ImportTemplate` for one imported on the Templates page).
  `movableTemplate` (`restorableVolumes`, and no database of the Databases page) is the rule a template is held to
  before the job, and the rule a move's own export (`ExportProject` with `keepDomain`) is held to on the sender
  when the app keeps data (`moveRefusal`: an app whose `data` is `none` ends in `project.import`, so only
  `noLinkedDatabase` applies), so a move that could not end stops before the stop. `restorableVolumes` refuses Compose and asks that each
  `From` begins with the moved project's slug (`deploy.VolumeSlug` of the template's name, or the template id's)
  and a dash, and `holdingIn` takes the archive root whose volume is that `From`, or, for a
  template without one, `senderVolumeName`'s shape with that slug. `restoring` calls `openApp` with `NoDeploy`,
  which commits without queueing and answers the project in `Opened`; `restoreDefine` refuses a project the record
  did not name unless `madeByHub` (committed from the hub's draft since the job began), and takes one the record
  names by its id without opening anything, so an ask after a person changed its values still only deploys; a
  volume of the template that project does not mount fails the job before anything is written. It then writes every
  archive root in one `Runner.RestoreSourcesInto` call into volumes it made with the
  `io.just-dashboard.hub-restore.*` labels, `.for` naming the record's project or draft (`restoreOwner`);
  `RestoreSourcesInto` takes directories from the caller, never from the manifest, bounds what it writes by
  room and free inodes (`entriesRoom`), and reads the archive only while its context lasts
  (`ArchiveFile.entriesWhile`), so an entry it passes over cannot outlast the job's limit. `mayRewrite` lets a labelled volume be made or written again only while
  the record names that project or draft, holds, and its project has no deployment run. `deploying` queues under `hub-<command id>` and waits. Which
  sender owns each restored project name, by the project's id, is in `hub.apps.restores`. `StartRestore` refuses
  a live project of the asked name that no record of this sender holds as `invalid`; one another sender's record
  holds is "opened by a restore from another sender", with nothing to delete. `restoreDefine` commits the project,
  or takes one of the name its hub made since the job began, before its record names it, so it holds the name
  (`hubApps.naming`, one lock for every name, which a waiter gives up on with its context) from then until the
  record names the project or `restoreDefine` returns. `appRequest.Naming` takes it in `openApp` just before
  `Commit`, or in `alreadyOpened` before a project it found is answered. `StartRestore` reads the name under the same
  lock (`restoreName`): an ask never reads that project as nobody's restore. On a fresh run an ask waits for the
  commit and what follows it up to the record's write, not for the preflight. A restart may have cut
  `restoreDefine` short in between, leaving the project unnamed, so `ResumeRestore` takes the lock for every restore
  it resumes that imported and did not define, before the link takes a command, and hands it to `restoreDefine`.
  That lets it go once it has looked when nothing of the name is open, to take it again at a commit; with a project
  of the name open it keeps it until the record names what it took, through `openApp` (a commit there, should a
  person have deleted the project since the look, is made under the lock it already holds). `runRestore` lets it go
  if the run fails before, ahead of the job's end being heard. The running restore is read before the name
  (`RunningJob`, which fails the ask when it cannot look rather than read that as none running); if it has ended by
  the time the ask would start a job or answer a finished one (`settled`), the ask reads everything again, once. An
  ask cut short while it reads the name (its command's 10 minutes, a relink or a shutdown) as a restore runs is
  answered `busy`, ahead of 7.10.7's taken name and the refusals after it, not with the context's error. No
  restore can begin while an ask is read, since one begins only from a command and the link runs one command at a
  time, even across a relink; should that change, a second ending makes the ask `busy` with "ask again" rather than
  act on what it read. 7.10.7 leaves that answer out, since it cannot happen.
- The `apps` heartbeat key (protocol 7.8.6) is `hublink/apps_key.go`, read like `ssh` off the heartbeat's path,
  from `hubApps.Apps` in `api/hub_apps_key.go`. Per live release it keeps `copy` (from `exportTemplate`), `data`
  (`deploy.PlanStorage`, the backup gate's own reading of the plan, with a Compose release's mounts by its
  release label) and `domains`; `jobs` asks `deploymentBackupGate.coverage` per job at every reading. A reading
  (`hubAppsReading`) lists the containers once and the jobs once (`backupJobs`, imported ones left out), and its
  gate (`remembering`) checks each job's paths and inspects each volume once. A project that cannot be read, or
  panics, is an `AppFact` with `Unread`, counted in `more`. The engine observer `hubAppsRuns`, `deploy.create`,
  `deploy.archive` and the kinds in `readsAgain` (`refreshAfter`) have it read again in the background
  (`appsReport.changed`, one reading at a time, one more after a change during it), and a heartbeat is asked for
  when that lands. A reading under way for `readGivenUp` (twice its time limit) is given up: `begin` starts
  another run of readings (which takes over the heartbeat the first owed, `kicking` or `kickAfter`) and
  `readLoop` drops what the first answers by its `turn`.
- The local destination reader (`backups/destination.go`) opens with `O_NOFOLLOW|O_NONBLOCK` after an `Lstat`
  and reads regular files only, no further than their size when opened: the kept folder is written by the
  sender's own account. A `Destination` with `Foreign` (the kept folder) also refuses a file with more than one
  link; an ordinary destination keeps hard links some tools make. Listings read the directory in pieces
  (`maxListedEntries`) and at most `maxCatalogueSidecarBytes` of manifests. `RestoreSourcesInto` refuses an
  archive root that is not a directory and is bounded, counting only the entries it writes, by `freeSpace` less
  `restoreReserve` and by `freeInodes` less a twentieth (`entriesRoom`), not by `maxRestoreEntries`;
  `Runner.WithKeptFolders(backuppeers.DefaultRoot)` makes the Backups page refuse an in-place restore of a run
  adopted from a kept folder (`ErrKeptInPlace`).

### Adding a kind

A protocol 2 feature adds its own files and one line in each shared one:

1. `backend/internal/hublink/kind_<feature>.go`: a host interface, and a function returning its `[]Kind` from it
   (nil when the host is nil).
2. `hublink.Options`: one field for the host; `registry` in `kinds.go`: one line appending the feature's kinds
   (`s.<feature>Kinds(o.<Host>)`, a method of `Service` when a kind needs `StartJob`).
3. `backend/internal/api/hub_<feature>.go`: the host, which calls the services the pages call; one line in
   `initHubLink` setting the field.
4. A heartbeat key, if it has one: one line in `keyRegistry` (`keys.go`), with a `Halve` and a `More` key if it can
   grow, which puts it in the shared budget, and a `Bound` if its list has a bound of its own, so what is past it
   is counted in `More` too. A hub reads an entry missing from a cut list as unknown, not as gone, so cut last
   what a hub would act on (`backupJobs` keeps its partner jobs).
5. Its subsection of protocol 7, its vectors under `protocol2` in the vectors file, and the words and
   honest sentence in `capabilityTable` for a new capability. The page renders the table.

The Go shapes a kind uses:

```go
// accountlink
type Kind struct {
	Name       string
	Scope      Scope
	Capability string
	Parse      func(args map[string]any) (any, error)
	Run        func(ctx context.Context, c CommandContext, args any) (Answer, error)
	Target     func(args any) string // the audit target; nil leaves it empty
	AuditAction string // optional build-defined action name
	SensitiveArgs bool // omit arguments on every outcome
	LargeData  bool                  // data may be 48 KiB
}
type Answer struct{ Output string; Data map[string]any }
func RefuseWith(reason, format string, a ...any) error
func FailWith(reason, format string, a ...any) error

// hublink
type Kind struct {
	accountlink.Kind
	Resume func(ctx context.Context, j *Job) error // settles a job found running at start
}
func (s *Service) StartJob(ctx context.Context, c accountlink.CommandContext, phase string, resume any) (*Job, error)
func JobStarted(output string) accountlink.Answer
func (j *Job) Phase(ctx context.Context, phase string) error
func (j *Job) Succeed(ctx context.Context, data map[string]any) error
func (j *Job) Fail(ctx context.Context, reason, format string, a ...any) error
func (s *Service) RunningJob(ctx context.Context, kind string) (*Job, bool, error) // an error when it could not look
func (s *Service) ResultSent(ctx context.Context, commandID string) bool
func BudgetSpent(err error) error

// api: the destructive budget under the command's actor, "hub:<hub name>"
func (s *Server) hubSpend(c accountlink.CommandContext) error
```

## Local API

`GET /api/v1/hub/hello` is the hub's discovery probe: no sign-in, but inside `/api/v1`, so the allowlist runs
first, under the API rate limit per address, `Cache-Control: no-store`, and nothing in it but
`{"product":"just-dashboard","protocol":1,"hub":"available|pending|linked"}` (written by hand, byte for byte the
vectors' bodies). It is not mounted with `JD_HUB_LINK=false` or in agent mode, so those answer `404` as an older
dashboard does. It is the one route under `/api/v1` of a normal install that answers without a credential (an
agent's are its two pre-enrolment routes, [platform](platform.md)): `publicAPIRoutes` in
`routes_test.go` lists it with its exact body, `TestNoAPIRouteAnswersWithoutAuthentication` checks that body, and
the walks of what an API, deploy or MCP key may open read the same list.

| Route | Guards | Does |
| --- | --- | --- |
| `GET /dashboard/hub` | any signed-in principal; the `admin` part only for `system.admin` | The status (shape below) |
| `GET /dashboard/hub/check?url=` | `system.admin`, session; not audited | The URL rule, steps 1 to 8, without starting anything or changing anything: `{hubUrl, machine?, testOrigin}`, `machine` left out when tailscaled could not be asked or the name has no tailnet address. Connect's rule errors and `403 hub_link_disabled`. Settings calls it before Connect to show whose machine the address is |
| `POST /dashboard/hub` `{url, scope}` | `system.admin`, session; audited `hub.link.begin` with `hubNode` | Connect. `400` with the rule's code, `409 already_linked`, `409 link_pending`, `403 hub_link_disabled`, `502 hub_unreachable` (the message says what failed, `bad_token` and `unsupported_protocol` included; a `429` says the hub is not taking new requests now and to try again later, before the hub's own words, protocol 4.7) |
| `DELETE /dashboard/hub/request` | `system.admin`, session; `hub.link.cancel` | Forget the pending request (`204`); the hub is not told |
| `PUT /dashboard/hub/scope` `{scope}` | `system.admin`, session; `hub.link.scope` | Change the scope; the next heartbeat tells the hub. `409 not_linked` |
| `DELETE /dashboard/hub` | `system.admin`, session, `s.destructive`; `hub.unlink` with `hubNotified` | Disconnect: `200 {"hubNotified": bool}`, whether the hub was told; the link is cleared either way. `409 not_linked` |
| `PUT /dashboard/hub/capabilities/{name}` `{on}` | `system.admin`, session, never a hub session or the assistant; `hub.capability.on` / `.off`, target the name | Turn one capability of protocol 2 on or off (7.5), then the status. `404 not_found` for a name this build does not offer, `409 not_linked`, `403 hub_link_disabled` while switched off |
| `POST /dashboard/hub/sync` | `system.admin` (an API key may) | A heartbeat now, then the status. `409 not_linked`, `409 hub_url_refused` (an idle link only). A check of the hub's machine that fails this time (no machine at the address, or no address) sends nothing and answers `200` with the reason as `admin.link.lastError`. Held to twelve a minute: a press that would break the pace is skipped |

The `GET`s sit with the every-role reads of the `/dashboard` group (`handlers_selfupdate.go`; `check` with
`system.admin` and `RequireSession` added); the rest sit in its `system.admin` part. The status is `hublink.Status`: optional fields are left out, never `null`; times are
RFC 3339 in UTC. With `JD_HUB_LINK=false` it is exactly `{"enabled":false,"state":"…"}`. Otherwise:

- everyone: `enabled`, `state` (`unlinked`, `pending`, `linked`), `hubUrl` (pending or linked), and while linked
  `hubName`, `scope`, `reachable` (the last heartbeat succeeded, none failed since, younger than three
  intervals), `lastHeartbeatAt` once one succeeded, `heartbeatSeconds` (the hub's interval, clamped to 10–600 as
  the heartbeat loop clamps it; the page says how often it reports in it), `idle: true` while the link is idle, and
  `fleet` and `notices` (`[]` before the first reply); `signIn` is `{enabled, offered, users, mine?}`: `enabled` is
  `JD_HUB_SIGNIN`, `offered` and `users` the last reply's, `mine` the caller's own grant for this link.
- `system.admin` also gets `admin`: `fingerprint` (once the identity exists), `testOrigin`, `request` (pending:
  `hubUrl`, `userCode`, `approveUrl`, `expiresAt`, `scope`, and `hubMachine` when step 8 found one), `link` (linked:
  `serverId`, `linkedAt`, `linkedBy`, `hubMachine` once one is pinned, `lastError` (an idle link's reason, whatever
  the last exchange left; otherwise the last heartbeat's failure, else the last command poll's, which
  `clearPollErrorOnceHeld` clears once a poll has gone two seconds unanswered: the hub answers a failure at once and
  holds only a poll it took, so a poll error from before a hub restart does not sit beside good heartbeats for the
  25 s the next poll is held), `lastCommand`, `hubKeys` of `{kid, fingerprint, notAfter?}`, `updatePolicy`,
  `lastSnapshot`, the exact body of the last heartbeat sent, and `capabilities`, every capability this build
  offers as `{name, words, honest, on, by?, since?}`, left out when it offers none), `lastOutcome` (unlinked after a request that ended
  without a link — `denied`, `expired`, `failed` — or after the hub removed the link: `removed`, with "the server
  was removed in the hub", written in the transaction that clears it because the profile sets `RemovalOutcome`;
  the account link does not, so Dashboard settings → Connect never reads one), and `grants` (linked with `JD_HUB_SIGNIN` on:
  every account's grant, `{userId, username, hubUser, since}`).

`GET /auth/session` carries `hub: {linked: true, name, url, reachable}`, and `idle: true` while the link is idle,
only for a fully signed-in session (not one owing a second factor or a password change, and never to nobody), with
`JD_HUB_LINK` on and a hub link stored. The fleet and notices come from `GET /dashboard/hub`, so this stays small.

## Terminal

`scripts/manage.sh hub connect URL [--scope observe|operate|maintain] [--token-stdin] [--wait 15m]`,
`hub disconnect` and `hub status` check their arguments and run `docker compose run --rm --no-deps -T backend
--admin hub-connect|hub-disconnect|hub-status …` (`admin/hub.go`), keeping the exit status with `exec`. They read
`JD_HUB_LINK`, `JD_HUB_LINK_TEST_ORIGIN` and `JD_MASTER_KEY` from the Compose environment; `connect` and
`disconnect` need the master key, `status` does not.

`hub connect` applies the rule, prints the hub URL, the hub's machine and owner (`hublink.DescribeMachine`: "<name>,
a machine of <owner>", "<name>, tagged <tags>", or "not checked" with why), the code, this server's fingerprint and
the hub's approval screen for the request (its `approveUrl` as the hub gave it, `/servers/add/?request=<id>`; one
with a character that is not printable ASCII is printed escaped and without its query), and waits (default 15 minutes, at most an hour). The default scope is `maintain`. **A token is only ever read from
standard input** (protocol 8.4): `--token TOKEN` and `--token=` exit 1 with "pass the token on standard input with
--token-stdin", in `manage.sh` and in `admin/hub.go` both. With `--token-stdin`, `manage.sh` prompts `Link token: `
and reads with `read -rs` at a terminal, or one line from a pipe (the hub's installer), and passes it to the admin
command on its standard input, so it is in no process list (`/proc/*/cmdline`) and no shell history. A token that
is not `jht_` and 43 base64url characters is refused before anything is sent, and one the hub refuses
(`bad_token`) is a failure, never a fallback to a code. Exit **0** connected (`Connected to Just Hub "<name>" at
<url> as "<server>" (<scope>).`, then the pinned hub key's fingerprint to compare with the hub's Settings page),
**2** declined, not approved within `--wait`, or interrupted (the request is forgotten), **1** anything else.
`hub status` says when the link is idle, with the reason, instead of the last error, and "It was removed in the
hub." after a removal. A request begun in Settings is never taken over from the terminal, nor is one a `hub
connect` still waits on: the waiting command stamps `waitingAt` on `hub.link.request` every 5 seconds, a second
`hub connect` exits 1 naming the first one's code, and only a request whose command has been silent for 20 seconds
(killed outright; an interrupt forgets its request) is replaced. The waiting command polls and cancels only its own
request, and stops if another replaced it. Audited as `hub.link` (by
`root` / `cli`; failures as failed with the outcome) and `hub.unlink`.

## Failure modes

The account link's table applies, with these for the hub:

| What happens | What the dashboard does |
| --- | --- |
| The hub is down or unreachable | Heartbeat and poll back off from 1 s to 5 minutes; `reachable` goes false; nothing else on the dashboard depends on the hub |
| A reply with an unknown top-level field, or without `ok`, `heartbeatSeconds`, `pendingCommands`, `fleet` or `notices` | A failed heartbeat; the cached view is left as it was and nothing in the reply is used |
| A bad element in `fleet`, `notices` or `signIn.users` | That element is dropped; the heartbeat succeeds with the rest |
| A reply that arrives after a disconnect | Nothing is written: no view, no interval, no status |
| `410` on any signed request | The hub removed this server: link, policy, status and cached view cleared in one transaction, which also keeps the outcome `removed` for Dashboard settings → Hub to say once (and `hub status` to say "It was removed in the hub."), identity and sequence kept, `hub.unlink` by `system` with the reason "the server was removed in the hub" |
| A disconnect while requests are in flight on the link (the terminal's, with the dashboard running) | The link is cleared before the hub is told, and `clearLink` re-reads it inside its transaction, so the `410` those requests then get clears nothing: one `hub.unlink`, by whoever disconnected |
| The hub restarts while the dashboard runs | Heartbeat and poll fail and back off; the poll error clears two seconds after the hub holds a poll again, not when that 25 s poll returns |
| A Docker command (`container.*`, `stack.restart`) while Docker cannot be reached | `failed` with "The Docker daemon is not reachable from this dashboard. Docker said: …"; a daemon that does not answer a ping within 10 s fails it at once with that, rather than holding the command for its 10 minutes |
| The server moved to another tailnet, or the test origin was removed | The link is set idle in the store at the next start and says why; it stays idle until a person disconnects |
| Another machine answers at the hub's name | Nothing is sent; the link is set idle ("the hub's machine changed") and `hub.link.node_changed` audited; a pending request ends as failed with nothing stored |
| No machine holds the hub's address | Nothing is sent; the exchange fails and backs off; the link stays as it is. A manual sync answers `200` with the reason on the status |
| The hub's name has no tailnet address | Connect fails with `502 hub_unreachable` before its request. A check that is due sends nothing (not even on a connection kept open) and the exchange or poll fails and backs off |
| The hub holds too many waiting requests (`429` on Connect) | Connect fails with `502 hub_unreachable`, saying to try again later |
| The hub is reinstalled with a new key | Its commands fail the key check (refused, audited); disconnect and connect again |
| `JD_HUB_LINK=false` while linked | The link stays stored and idle; nothing is sent; a disconnect clears it and tells no one |

## Hub sign-in

Off unless the operator sets `JD_HUB_SIGNIN=true`, and only for accounts that opt in. Protocol section 9 is the
contract; [invariants.md](../security/invariants.md#the-exception-hub-sign-in) says what it weakens and every
limit on it.

| Route | Guards | Does |
| --- | --- | --- |
| `POST /auth/hub/enter` `{ticket, replace?}` | none (the ticket is the credential); with `/auth/login`: `loginLim` per address, `RequireCSRF`, at most 4 KiB; audited `hub.signin` by the handler | Section 9.7. `200` is `/auth/login`'s complete answer plus `next`, and sets the session cookie. `409 other_account_signed_in` when the browser's cookie is another account's complete session and `replace` is not `true` |
| `PUT /account/hub-signin` `{hubUser, password, code}` | the caller's session, `RefuseHubSession` | Make or replace the caller's grant. `403 hub_signin_disabled`, `409 not_linked`, `409 hub_signin_not_offered`, `400 bad_request`, `401 invalid_credentials`, `401 invalid_code`, `409 hub_user_taken`, `403 hub_session_not_allowed`. Audited `hub.signin.allow` |
| `DELETE /account/hub-signin` | the caller's session (a hub session may) | Remove the caller's grant (`204`). Audited `hub.signin.revoke` |
| `DELETE /dashboard/hub/signin/{userId}` | `system.admin`, session (a hub session may) | Remove any account's grant (`204`, `404` without one). Audited `hub.signin.revoke` |

**The redeem**, in `hublink.Service.Redeem`, stops at the first failure: both switches (`403
hub_signin_disabled`); a stored link the connector has not set idle (`403 hub_not_linked`); then `checkTicket`
(steps 3 to 9: `bad_ticket`, `wrong_server`, `ticket_expired`, `mfa_stale`), `checkDevice` (step 10:
`wrong_device`, skipped for a loopback client or a tailscaled that cannot be asked, `tailnetgate.ErrUnavailable`;
an answer naming no node or login, `ErrNoIdentity`, is refused), the nonce (`INSERT … ON
CONFLICT(nonce) DO NOTHING` in `hub_signin_tickets`, committed on its own: `ticket_used`), and one write
transaction that re-reads `hub.link.state`, finds the grant (`403 not_permitted`), checks the account and makes
the session (`auth.Service.StartHubSessionTx`: `403 account_unavailable`). The session cookie the browser sent, if
any, is revoked in that transaction; when it is another account's complete session, only if the body says
`"replace": true`, which `/hub/enter` sends after the person pressed Continue, and otherwise nothing is made and
the answer is `409 other_account_signed_in`. A hub session has `auth_method = 'hub'`, `twofa_passed = 1`, the grant's hub
user in `sessions.hub_user`, and lasts two hours at most and one hour idle. It never owes a code, so every
second-factor route refuses it, `POST /auth/2fa/verify` included, before a guess is spent. Every outcome writes `hub.signin`:
the account (or `anonymous`) as username, `hub:<name>` as actor once the signature held, the status the redeem
answered (`200`, or the refusal's own: `401`, `403`, `409` or `500`), and the ticket's
`hubUser`, `userId`, `nonce`, `tsLogin`, `tsNode`, `deviceCheck`, and `sessionId` or the refusal's `code`.

**Grants** (`hub_signin_grants`, one row per account, one account per hub user) name the link's `serverId`; a
grant for another link is void. `PUT` checks what it can without a guess first (switch, link, offer, hub user),
then spends the account's guess budget and checks the password and code with
`auth.Service.VerifyReauthentication`, which uses the code's step up. Making a grant replaces the old one in one
transaction that also revokes the old grant's hub sessions, and that transaction checks the link and the offer
again (`Allow`: not idle, and the stored reply still offers the hub user), so a change committed while the
password was being checked makes no grant. Every change sends a heartbeat at once.

**Ending.** A hub session ends in the same write transaction as whatever ends what made it, and is checked again
on every use (`auth.Service.ResolveSession` calls `checkHubSession`, which auth requires before it accepts any
hub session):

| Event | Where |
| --- | --- |
| The account removes or replaces its grant, or an administrator removes it | `Revoke`, `Allow` |
| Its password changes or is reset; its authenticator is enrolled, reset or turned off; it is disabled or deleted; all its sessions are revoked | `auth.endHubGrantTx`, inside each of those changes' transaction in `auth`; the API audits `hub.signin.revoke` afterwards through `auth.Service.SetHubGrantEnded`, and so does the terminal's `--admin reset-password` and `revoke-sessions` (as `root`, actor `cli`) |
| A heartbeat reply no longer offers its hub user, or carries no `signIn` | `onReply` (`endUnofferedTx`) |
| The link ends or is replaced | `onClear` (`endEveryGrantTx`), also from the terminal's `hub disconnect` |
| The link goes idle: its address fails the URL rule at start, or another machine answers at the hub's name | `goIdle` → `revokeHubSessionsTx`, in the one write transaction that stores the idle flag; grants stay, unusable; audited `hub.link.idle` or `hub.link.node_changed` with `sessionsRevoked`, and `hub.session.revoke` |
| `JD_HUB_SIGNIN` or `JD_HUB_LINK` off at start | `PrepareSignIn`, first thing in `api.Server.Start`; an error stops the backend starting |

The idle flag is part of the stored link, so a restart does not decide an idle link again and does not revive it:
`checkHubSession`, the redeem (`403 hub_not_linked`) and `PUT /account/hub-signin` (`409 not_linked`) all read the
link through `usableLink`, which refuses one that is idle in the store whatever the URL rule or WhoIs would say
by then. A redeem also re-reads the link inside its session transaction (`idleOrUndecided`), so one that races
the link going idle either commits first and is revoked by it, or finds the flag. Only a disconnect clears the
flag, and it ends the grants with it.

**Sockets.** A socket is authenticated once, at the upgrade, so the revocations above would not reach a terminal
a hub session already holds. `wsx.Upgrader` hands every socket it opens to a `wsx.Guard`; the API's
(`api/hub_session_sockets.go`) watches the ones a hub session opened, and `guardHubStream` does the same for the
Remote Desktop stream bridge's proxied sockets by cancelling the proxied request. Each closes at the session's
`expires_at`, at once when hublink reports hub sessions revoked (`Options.SessionsEnded`, called after each
event's transaction has committed, from `auditGrantEnd` and `auditLinkEvent`), and otherwise at its next check
every 15 seconds: `httpx.Authenticator.SessionStands`, through `auth.Service.CheckSession`, which runs every
check `ResolveSession` does without sliding the idle window, so an open socket is not use of the session.

**Refused routes.** `httpx.RefuseHubSession` sits on every route protocol 9.9's table lists (the table now holds
the seventeen routes JD's walk of every write route added to it, and the seventeen its second walk, of the routes
that show a stored secret too, added after);
[invariants.md](../security/invariants.md#the-exception-hub-sign-in) repeats the list, and
`api/hub_session_routes_test.go` holds the router to exactly that list, and both documents' tables to it. The
final review added the dashboard's own settings (`PUT /dashboard/config`, which also takes a session now). The
assistant is offered none of the grant routes (`agentExcludedAreas`, `agentExcludedRoutes`): letting the hub
sign an account in is the person's own choice.

**On the page.** Dashboard settings → Hub's "Sign in from Just Hub" (`components/hub-link/sign-in-panel.tsx`) names the hub
as `hubLabel` does everywhere else ("Just Hub (hub)"), offers the opt-in with the password and, where the account
has one, an authenticator code, and lists every account's grant as rows with Remove for an administrator. The
opt-in and its undoing are outline buttons: Connect stays the page's one brand command. While the link is idle
(`isIdle`, the status's `idle`, which every reader is sent) it offers no account a form, says sign-in is paused
until a disconnect, and keeps the account's own "Stop letting Just Hub sign me in". A `403 hub_session_not_allowed` anywhere in the app reads "Sign in on this
server itself to do this" (`HUB_SESSION_REFUSED` in `lib/api.ts`). The audit page says a hub session's rows
are "through Just Hub as <hub user>", with the session's id in the tooltip (`keyWords`, `keyTitle` in
`components/audit/marks.tsx`).

**Audit.** `Principal.HubUser` is the session's hub user, and every audit entry for a principal is built by
`httpx.principalEntry`, which records a hub session as actor `hub-session` (the assistant in one stays
`assistant`) with `hubUser` and `sessionId` (`audit_log.hub_user`, `session_id`); the session id is the
`hub.signin` entry's `sessionId`. Handlers that write their own entry start from `httpx.AuditEntry` (protocol
9.10).

**`/hub/enter`** is a document written by hand (`lib/hub-enter.ts`) and served by a route handler
(`app/hub/enter/route.ts`) rather than a page of the app: Next puts its own chunks ahead of anything a layout
renders in `<head>`, and section 9.5 needs the page's first script to take the ticket out of the address before
any other runs. Its one script, with the response's CSP nonce, reads `ticket=` from the fragment into a variable
of its own closure and calls `history.replaceState(null, "", "/hub/enter")` before anything else; it then asks
`GET /api/v1/auth/session`, asks "Continue through Just Hub?" when the browser is signed in as another account
(the ticket's `userId` read for display only), and asks the same without a name when the read answers anything
but `200` or `401`, or nothing; it redeems unasked only for nobody (`401`), the same account, or a session still
owing its second factor. It posts the redeem with `X-JD-CSRF: 1`, with `"replace": true` after Continue, tells
the browser's other tabs, which share the session, to forget what they remember of the account before
([Remembered answers](../frontend/patterns/data-flow.md#remembered-answers)), and `location.replace`s to `next`.
A refusal shows the page's own sentence for its code (`HUB_ENTER_REFUSALS`: each
step of 9.7, the sign-in rate limit and a server error, each naming the page's **Sign in on this server** where it
sends the person there, never the API's lower-case clause or its "sign in here"; an unknown code is the server's
message made a sentence) and a link to `/login`, and the ticket is never sent twice. The page
loads nothing: its style and mark are inline.

## Testing exact archive recovery

Production builds keep the normal supervised path. Only a `hublinktest` build on a
maintain link to its exact `JD_HUB_LINK_TEST_ORIGIN` can enable the extension in
[7.10.7](hub-link-protocol.md#7107-projectrestore-long). Use disposable data. Verify
`apps.transfer`, `backups.partner`, the keeper clock, runtime limits, local pinned image
and fresh post-drill inventory. Stop on failed cleanup or an uncertain writer.

`hub_move_archive.go` joins sender and keeper evidence. `hub_apps_exact.go` reopens
the receipt and matches the complete volume set before each restore. In the backup
runner, `move_archive.go` reserves the pair and command, `move_send.go` signs the
capture, and `move_receive.go` authenticates and rehashes the kept bytes. The
`backup_move_archives` ledger remains after run pruning or pair removal, preventing
a command from being rebound. A crash can leave unacknowledged files for inspection.
The keeper may use its cached verification for the heartbeat only. Restore always
rechecks the current files. The drill marker in `hub.apps.after-restore` is invalidated
by the next restore or unlink.

For exact moves and drills, `project.export` checks the exported bytes with the
keeper's decoder and exact template rules before attesting their digest.
Pass the selected `jobId` and `keeper` for the partner checks. The signed transfer
also binds the captured production definition. A changed image or command
invalidates selection, even when mount targets still match.
After a successful drill the source receives a signed `project.inventory`
request tied to the keeper's restore ID. Only a complete reading taken after
that request can carry its ID in `apps.afterInventory`. The request survives
restart in `hub.apps.after-inventory`. The marker needs a fresh engine inspection
of the same healthy, running release. Unlink clears both inventory markers.

The restore commits a `deploy_restore_holds` reservation with the project. Database
triggers block competing Dashboard deployments even across downgrade. They cannot
control an administrator using Docker directly. Leave both hosts supervised.
If promotion is interrupted, inspect the keeper, volumes and writer state before
disposing of the held project. Do not bypass the hold to start an application.

The recovery workspace stores a durable `.creating-*` directory outside the
mounts before each Docker create. An ambiguous create can remain in
`cleanup_failed` until reconciliation confirms disposal. Check the daemon,
container ownership and pending operations before any manual cleanup.

A focused Docker check uses a temporary scratch image on a disposable Linux engine.
From `backend/` with access to the local Docker socket, run
`JD_MOVE_SPARE_DOCKER_LIVE=1 go test -count=1 -run '^TestLiveMoveSpare$' ./internal/dockerx`.
It checks a read-only canary and both health outcomes without publishing a port.
This check covers only the local Docker boundary. The two-server qualification also
needs a real partner transfer, fault cases, a fresh source-writer report and cleanup.

## Verification

Protocol 2's machinery is in `hublink/protocol2_test.go` (test kinds that answer with data, refuse or fail with each
reason, and start a job: a kind refused while its capability is off, each capability on and off and in the next
heartbeat, off after an unlink and after a removal in the hub, the reasons, arguments and scope, a kind of 7.1 never
carrying `data`, the heartbeat's new keys and their budget, a job through its states, `busy`, settling at start, and
a result that outlives a process which ended before the hub took it), `accountlink/commands_test.go` (a correctly
signed kind of protocol 2 refused on the account link), `api/hub_kinds_test.go` (the capability route's roles, codes,
audit and the status) and the `protocol2` part of the vectors test. `hub-link.spec.ts` draws the switches.
`hublink/kind_site_check_test.go` checks the shared vectors, including a signed command through the
connector, the capability and scope gates and the audit. `hublink/site_check_test.go` uses controlled
DNS answers and local HTTP and TLS fixtures to check address pinning, redirects, request privacy,
deadlines and size limits. `api/hub_site_check_test.go` checks the switch in the production registry
and the browser spec checks the switch and its request.
SSH keys are in `hublink/kind_ssh_test.go` (a key added, added again, removed and removed again with the `ssh` key in
the heartbeat after each, step 12's refusals, every reason word, the scope and capability, the reading off the
heartbeat's path, the limits and the halving, and the ssh vectors run through the connector) and
`linuxusers/keyholders_test.go` (the key line's rules: options, a weak RSA key, a type its key does not match, a
certificate, newlines, NULs and other control characters; whose keys these are; an add twice; and every case of
another way in). The whole of it on a real sshd, with real accounts and a signed command from a stand-in hub, was
run in a throwaway container for issue #665; it is not part of any suite.
`hublink/kind_patch_test.go` holds 7.9.1 over a stand-in host: each refusal and its word, the budget, the upgrade's
job and its data, `os.updates` read before it ends, re-attaching after a restart, the reboot's order (the result
taken, a heartbeat listing the job `rebooting`, then at least the settle time), an undelivered result holding it
back only so long, a failing reboot command, a host that stays up, and the settling after a boot or a mere
restart; `api/hub_patch_test.go` the host over the Packages page's job manager; `hostpower` its argv and the boot
time; `accountlink/patch_kinds_test.go` both kinds refused on the account link with their real arguments. A real
upgrade and the reboot's order with a stand-in `systemctl reboot` were run in a throwaway systemd container
against `TestStandInHub` (pull request of #664); a real host reboot needs a test VM.
The kinds of hub 0.8 are in `hublink/kind_apps_test.go` (arguments, data, scope, capability, refusals, the
catalogue's size against 48 KiB, the vectors' arguments), `accountlink/kinds_apps_test.go` (refused on the account
link) and `api/hub_apps_test.go` (a blueprint committed and deployed, a draft for a secret, export and import
without a secret or domain leaking, stop and start, a stop that has not ended, the transfer key),
`api/hub_apps_catalogue_test.go` (nothing offered that the preflight always blocks, asked again with other inputs,
a domain that is the dashboard's or another project's), `api/hub_apps_stop_test.go` (a start after a person ran
the environment) and `api/hub_apps_key_test.go` (one reading of 300 apps and 50 jobs inspects each volume and
checks each job once, no imported job, an unreadable project). The move is in
`hublink/kind_apps_restore_test.go` (its arguments and data), `api/hub_apps_restore_test.go` (the seal and the
restore between two servers' real backup stores, a real kept folder, in the hub's order),
`backuppeers/transfer_test.go` (the sender's chroot, a sealed file that is a link, a pipe or too large) and
`backups/handover_test.go` (the hand-over over SFTP to an in-memory keeper, and a changed host key).

```bash
scripts/test-changed.sh origin/patch/0.8.5
cd backend && go test ./internal/hublink/... ./internal/accountlink/... ./internal/admin ./internal/config
cd backend && go test ./internal/api -run 'Hub|Link|NoAPIRoute|EveryAPIRoute|Ticket|SignIn|Grant'
cd backend && go test -tags hublinktest ./internal/config
python3 scripts/test_manage.py
cd frontend && bun test src/lib/hub-enter.test.js && bunx playwright test tests/browser/hub-signin.spec.ts
```

`hublink` tests run against a fake hub that checks the protocol header, the signature, the time window and the sequence
of every signed request in section 3.1's order with its own reading of the signed string, and answers an approved poll
on every poll until it is collected and after (4.2): connecting with a code and with a token, a refused token creating
nothing, declines, a lost approved answer healing and a repeated one ignored, one hub per server, the heartbeat body and
the cached view (bad elements of each list dropped with the heartbeat still succeeding, endpoints and links removed, the
text rule), strict top-level replies, a reply after a disconnect writing nothing, `siteKeys` in a reply changing no
pinned key, the clock-based sequence surviving a restored database, the hub's words quoted as the hub's, every kind at
every scope run as `hub:hub` or refused, replay, expiry, a forged key, an unpinned `kid`, a command for another server
and an unknown kind (refused, reported and audited, and only commands past the signature recorded in
`hub_link_commands`), disconnect, removal in the hub (and the outcome it leaves for the page), a stored link that no
longer passes the rule, and both links side by side. `node_test.go` reaches the same fake hub at
`https://hub.tailed39ba.ts.net` through a test transport, so the URL rule and the hub node check run: the node pinned at
connect, another `StableID` idling the link and surviving a restart, `ErrNotAPeer` backing off and `ErrUnavailable`
sending, the five-minute cadence, a node recorded later, a pending request ended by another machine (from the running
dashboard and from the terminal command), a test-origin link idled once the variable is gone, `Check` (and that a
`Check` of the linked hub's address while another machine holds the name still lets the next heartbeat find it, idle the
link and send nothing), the dialer's gate (with nothing pinned, another machine's name refused), a name with no address
sending no poll and no heartbeat, a sync that finds no machine succeeding with the reason on the status, and a `429` on
Connect saying to try again later. `status_test.go` pins the words an idle link's status carries, which the Settings
page reads, its `idle` for every reader and in the session, and `heartbeatSeconds` clamped as the loop clamps it. The
vectors test reads `hub-link-vectors.json` and runs every key, canonical-JSON, rejected-args, request and command case
and the hello bodies against the dashboard's own code, the hub-link command cases through the real connector.
`heartbeat_vectors_test.go` holds the file's `heartbeatBodies`: each `stored` follows from the rules of 5.3 as the
test writes them for the four fleet fields, and the fleet fields a linked dashboard sends at `operate` and at
`observe` are the ones those bodies carry. The URL
rule, the test origin, `tailscale status` parsing and the dialer have table tests. The `api` tests cover the routes and
their role rules through the HTTP stack, `check` with tailscaled answering and not, `sync` answering `200` with the
reason when no machine holds the hub's address and `409 hub_url_refused` once another machine holds its name (the
stand-in hub answers at a tailnet name through `hubstub.At`), the begin audit's node, the session field and the probe;
the `admin` and `test_manage.py` tests cover the terminal path, a token refused as an argument and read with echo off at
a terminal included, a second `hub connect` refused while the first waits, the approval screen printed as the hub gave
it, and `hub status` after a removal in the hub. The engine's own tests cover a disconnect whose `410` reaches the
running dashboard before the terminal command has its answer (no second unlink, no removal outcome), a waiting terminal
command's request kept from the next and one replaced once its command stopped, and a poll error clearing while a poll
is held; the `api` tests cover a Docker command against a socket that is missing, one this process may not open, a
daemon that never answers and one that refuses.

Hub sign-in: `TestSignInTicketVectors` redeems all 37 ticket vectors through steps 3 to 11 with the real
`checkTicket`, `checkDevice` and nonce store, `deviceCheck` and `secondRedeem` included. The `api` tests
(`handlers_hubsignin_test.go`) redeem real signed tickets through the router: a valid one (a complete session for
an account with an authenticator, two hours long, audited), a refusal at each step (expired, another key, another
server or hub, a stale second factor, another device, not on the tailnet, another account, another hub user,
garbage), a replay, a wrong device that does not spend the ticket, the switch off, no link, no grant, a locked
account, a disconnect or the link going idle between the nonce and the session, every grant-ending event of section
9.3 with the hub session refused after it (a grant row deleted, or the idle flag written, with no revocation
included), an idle link refusing the redeem and the opt-in, enrolling an authenticator ending a password-only
grant, the opt-in's checks, a hub session refused with `403 hub_session_not_allowed` on every route of the refused
list (a right code to `POST /auth/2fa/verify` among them, with no guess spent and no `auth.2fa.verify` entry),
two-hour expiry, a disconnect that starts after the session row is written and waits for the commit
(`SetBeforeSessionCommit`), and a browser's earlier session replaced (another account's only with `replace`).
`hub_session_sockets_test.go` opens a real socket from a hub session and closes it at once after every
grant-ending event of section 9.3 (at the next check for the two nothing announces), at the session's expiry,
and for a proxied stream, and leaves a password session's socket open. `hub_session_routes_test.go` walks the
router for `RefuseHubSession` and reads both route tables. `auth/hub_signin_test.go` holds a hub session to an
hour idle under a 12-hour install limit, and `admin/cli_test.go` the terminal's audit of a grant it ends.
`TestWhatAHubSessionDoesIsAuditedApartFromALocalSession` and `httpx`'s
`TestAHubSessionIsAuditedApartFromTheSameAccountsOwnSession` hold the trail to 9.10's last row, and
`TestOnlyASessionChangesTheDashboardsOwnSettings` keeps an API key off the settings route. The `hublink` tests (`signin_test.go`) cover the link going idle and another machine at the
hub's name (every hub session revoked with the flag), an idle link refusing hub sessions, redeems and grants after
every restart until a disconnect, removal in the hub, a disconnect, a late reply, the heartbeat's `signIn`, a
key a reply announces never signing a ticket, a grant refused when the link went idle or the offer changed
while `Allow` waited, and, through the real local API client, a tailscaled answer that names no login or node
refused at step 10 while an error status skips it. `hub-signin.spec.ts` holds `/hub/enter` to section 9.5 in a browser
(asking without a name when the session read fails, and `replace` only after Continue; `hub-enter.test.js` runs
the page's script against each answer, and holds every refusal code in `hublink/ticket.go` to a sentence of the
page's own) and covers Dashboard settings → Hub's opt-in, the hub's name, an administrator
removing another account's grant, and the panel paused on an idle link for an administrator and for a reader.
