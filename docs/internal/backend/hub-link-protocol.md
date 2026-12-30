# Hub link protocol, version 1

The contract between a Just Dashboard server and a Just Hub. A hub is a separate app that joins the tailnet as
its own machine and shows many dashboards in one place. This file is normative: the dashboard side (this
repository, `feat/0.8.5-hub-link` and later) and the hub side (the private `just-hub` repository) are both built
from it alone. A change here is a change to both.

The hub link is the account link protocol v1
([`docs/server-link-protocol.md`](https://github.com/JustDashboard/frontend/blob/main/docs/server-link-protocol.md)
in the site's repository, implemented in `backend/internal/accountlink`, described in
[account-link.md](account-link.md)) pointed at a different peer. The signed strings, the canonical JSON, the
fingerprint and the command checks are the same bytes. Section 3.5 lists every difference.

**Protocol 2** (sections 7.3 onward, from JD 0.9.2 and hub 0.6) widens what a hub may ask of a server, on
purpose and with the owner's approval (the hub's Decision D10 of 4 December 2026): kinds of its own that the
account link never runs, each behind a capability that is off on every dashboard until a person turns it on
there; results that carry `data`; a result outbox; jobs for work that outlives its command; and new heartbeat
keys. It changes no endpoint, no signed string and no reply: the body's `protocol` and the `X-JD-Link-Protocol`
header stay `1`, and a dashboard says it speaks 2 with `protocolVersions` in its heartbeat (7.4). Everything this
file says of version 1 holds for version 2 unless the protocol 2 rules in section 7 say otherwise.

The test vectors are [`hub-link-vectors.json`](hub-link-vectors.json), next to this file. Section 12 says how to
use them.

Amended on 2026-11-05 after an adversarial review. [`hub-link-errata.md`](hub-link-errata.md), next to this file,
lists each change (HL-1 to HL-24), the sections it touched, and what each side must implement and test.

In this file "must" is a requirement on an implementation. "Should" is a recommendation that an implementation
may skip with a reason.

## Contents

1. Roles and words
2. Transport and the hub URL rule
3. Signing
4. Endpoints on the hub
5. The heartbeat body
6. The heartbeat reply: fleet, notices, sign-in users
7. Commands
8. The dashboard side
9. Hub sign-in (version 1, off by default)
10. What the hub must do
11. Failure modes
12. Test vectors
13. Changing this protocol

## 1. Roles and words

| Word | Meaning |
| --- | --- |
| Dashboard, server | One Just Dashboard install. It starts every exchange of the link. |
| Hub | One Just Hub install. It answers the link API at its own tailnet name, for example `https://hub.tailed39ba.ts.net`. |
| Hub owner, hub user | A person signed in to the hub. Version 1 hubs have one owner account. |
| Server administrator | A dashboard account with `system.admin`, in a browser session, or root at the terminal. |
| Identity | The dashboard's Ed25519 key pair for the hub link. Made on first use, sealed with `JD_MASTER_KEY`. |
| Hub key | The hub's Ed25519 key. Its public half is pinned on the dashboard at approval. It signs commands and sign-in tickets. Version 1 never rotates it: a new hub key needs a new link |
| Hub node | The tailnet machine that answers at the hub's name, identified by its Tailscale `StableNodeID`. The dashboard records it at connect and refuses to talk to any other machine at that name (section 2.4) |
| Hub session | A dashboard session made by a hub sign-in ticket (`auth_method = 'hub'`). It is shorter and narrower than a normal session (section 9.9) |
| `requestId` | The hub's id for a link request that is waiting for approval. |
| `serverId` | The hub's id for a linked server. A command names it, so a command for one server fails on another. |
| Scope | `observe`, `operate` or `maintain`. Chosen on the dashboard, stored there and enforced there. |
| Sequence | The persisted, strictly increasing counter every signed request carries. |
| Account link | The dashboard's existing link to just-dashboard.com (`JD_ACCOUNT_LINK`). It is not changed by this protocol. |
| Agent mode | The dashboard's older headless design with an mTLS "hub" principal (`httpx.HubOnly`, `httpx.KindHub`). It is unrelated to this protocol. |

**Naming rule for dashboard code.** New dashboard code for this protocol is named `hublink` / `HubLink` /
"hub link" (package names, types, module fields, frontend types, settings keys `hub.link.*`, the table
`hub_link_commands`). It never reuses or renames agent mode's identifiers, and no new identifier is the bare
word `Hub` where it could be read as agent mode's principal. Audit strings and URL paths may say `hub`.

## 2. Transport and the hub URL rule

### 2.1 Conventions

- Every link exchange is a request **from the dashboard to the hub**. The hub never opens a connection to a
  dashboard, with one exception: before pairing, the hub may probe `GET /api/v1/hub/hello` (section 8.1) to
  find dashboards. A sign-in ticket travels in the person's browser, not between the machines (section 9).
- Base path on the hub: `/api/hub/v1`. JSON in and out, UTF-8, `Content-Type: application/json`.
- HTTPS with TLS 1.2 or later, verified against the system roots. The hub's certificate is the Let's Encrypt
  certificate Tailscale issues for its MagicDNS name. The dashboard never follows a redirect on these routes,
  and the hub never sends one.
- The dashboard bounds every exchange at 15 seconds, plus the `wait` it asks for on the command long poll.
- Request bodies are at most **64 KiB**; the hub answers `413 too_large` above that. Responses are at most
  **256 KiB**; the dashboard treats a larger one as an error.
- Every request carries `X-JD-Link-Protocol: 1`. A hub that does not speak version 1 answers
  `400 unsupported_protocol`.
- The dashboard also sends `Accept: application/json` and `User-Agent: just-dashboard/<version> hub-link`.
- **Base64** is standard base64 with padding (RFC 4648 section 4), except in sign-in tickets, which use
  base64url without padding (RFC 4648 section 5) because they travel in a URL.
- **Ed25519 public keys** travel as base64 of the 32 raw key bytes. **Signatures** are base64 of the 64-byte
  Ed25519 signature over the UTF-8 bytes of the signed string. **Hashes** are lowercase hex SHA-256.
- **Times** on the wire are integer unix seconds. The dashboard's own local API (section 8) uses RFC 3339
  strings, as the account link's does.
- **Errors** use the dashboard's shape: `{"error":{"code":"…","message":"…"}}`. `code` is a stable
  `snake_case` word at most 64 characters long. `message` is one sentence for a person, at most 300 characters.
- **Strict responses.** A v1 hub never adds a field to a v1 response, so the dashboard decodes responses
  strictly: an unknown field, a missing required field or anything after the JSON value is an error, and the
  response is not used. New response fields need a new protocol version. One exception: each element of the
  heartbeat reply's `fleet`, `notices` and `signIn.users` is decoded on its own, so one bad element is dropped
  rather than failing the reply (section 6).
- **Lenient requests.** The hub ignores request-body fields it does not know, so the dashboard may add
  snapshot fields without a version change. The hub must not reject a heartbeat for an unknown field, nor for a
  known field of the wrong type or outside its rule: it drops that field as if it were absent and accepts the
  rest (section 5.3).

### 2.2 The hub URL rule

The dashboard links only to a hub on its own tailnet. The rule is applied in this order when a person or the
terminal names a hub, and the first failure is the answer.

1. **Read it as an origin.** The input is trimmed. A bare host (`hub.tailed39ba.ts.net`) is read as
   `https://` plus that host. The result must parse as a URL with a host, and have no user name or password,
   no path other than `/`, no query and no fragment. Failure: `hub_url_invalid`.
2. **HTTPS only.** The scheme must be `https`. Failure: `hub_url_invalid`. (The test origin in 2.3 is the only
   exception.)
3. **Spell it one way.** Scheme and host are lowercased, a trailing dot on the host is removed, and port 443
   is dropped. Any other port is kept. This is the stored hub URL, and every later comparison uses it.
   `accountlink.originOf` lowercases and drops port 443 but keeps a trailing dot, so the hub link's own wrapper
   removes the dot first and then calls it; the result must equal this step's spelling byte for byte.
4. **A name, not an address.** The host must not be an IP literal. Failure: `hub_url_invalid`.
5. **This server's MagicDNS suffix.** The dashboard reads it from the host's `tailscale status --json`, the
   same call `selfcfg.DetectTailscale` makes: `CurrentTailnet.MagicDNSSuffix`, else the top-level
   `MagicDNSSuffix`, else `Self.DNSName` with its first label and trailing dot removed. It must be non-empty,
   end in `.ts.net`, and `BackendState` must be `Running`. If any of that fails the link is refused with
   `hub_url_not_tailnet` and the message says this server is not on a tailnet with MagicDNS. For
   `vmi3690758` today the suffix is `tailed39ba.ts.net`.
6. **One machine on that tailnet.** The host must be exactly one label followed by `.` and the suffix. The
   label matches `^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`. `hub.tailed39ba.ts.net` and `hub-1.tailed39ba.ts.net`
   pass. `hub.example.com`, `a.hub.tailed39ba.ts.net` and `hub.other.ts.net` fail. Failure: `hub_url_not_tailnet`.
7. **Not this server's own name.** The host must not equal this server's own MagicDNS name (`Self.DNSName`
   without the trailing dot). A hub on the same name, on any port, would receive this dashboard's
   `__Host-jd_session` cookie, because browsers send a host-only cookie to every port of that host. Failure:
   `hub_url_same_host`.
8. **The name belongs to that machine.** The dashboard takes the address it would dial (see "Reaching the
   hub" below) and asks tailscaled's LocalAPI (`tailnetgate.NewLocalAPI`) `GET /localapi/v0/whois?addr=<ip>`.
   The answer's node name, without its trailing dot, must equal the host. A different node, or no node
   (`ErrNotAPeer`), is refused with `hub_not_on_tailnet`. The answer's `Node.StableID`, its node name and its
   owner (the `UserProfile.LoginName`, or the node's tags when it is tagged) are the **hub node**: the
   dashboard shows them before Connect (8.2 `check`), keeps them with the request, and stores them in the link
   state when the link completes (2.4). If tailscaled cannot be asked (`ErrUnavailable`), the check is
   skipped, the skip is logged and recorded in the `hub.link.begin` audit detail, and the hub node is recorded
   later (2.4). A version 1 dashboard must run this check whenever tailscaled answers.

**When the rule runs.** At connect time, on the whole URL. Again each time the connector starts with a stored
link, before it sends anything:

- Steps 1 to 4 need no tailnet and always run: a stored URL that is not `https`, or whose host is an IP literal
  or a loopback name, and that is not the current test origin (2.3), fails. A link made at the test origin
  therefore stops at the first start after the variable is removed, on any machine.
- Steps 5 to 7 run when the suffix can be read. If it cannot be read at this start, they are skipped this time
  and the link runs.
- The hub node check of 2.4 runs before the first request.

A failure sets the link idle; it is not cleared. The Settings page says why (`hub_url_refused`), every hub
session is revoked in the same write transaction that sets the link idle (9.3), and the link stays idle until a
person disconnects.

**What the URL rule does not cover.** The `approveUrl` and notice links the hub returns must be on the stored
hub URL's origin (sections 4.1 and 6.2). Fleet endpoints have their own rule (section 6.1).

**Reaching the hub.** The backend runs with host networking, but whether it can resolve a MagicDNS name
depends on how the host's resolver is set up. So the address the dashboard dials is chosen this way:

1. The system resolver's answer for the host, if it gives an address in `100.64.0.0/10`.
2. Otherwise the tailnet IPv4 address that `tailscale status --json` lists for the peer whose `DNSName`, without
   its trailing dot, equals the host. The dashboard may cache this for a minute and must look again after a
   failed dial.
3. Otherwise the hub is unreachable (`hub_unreachable`, or a heartbeat error).

In every case TLS verifies the certificate for the host name, and the request's `Host` is the host name. The
dashboard never dials an address outside `100.64.0.0/10` for a hub, so link traffic stays on the tailnet. A hub
at the test origin (2.3) is dialled as written.

### 2.3 The test origin (tests only, never production)

Local end-to-end tests run a hub on `http://127.0.0.1:<port>` with no tailnet. For them, and nothing else:

- `JD_HUB_LINK_TEST_ORIGIN` names **one exact origin**, for example `http://127.0.0.1:43180`. It is read once at
  start. Its host must be a loopback host (`localhost`, `127.0.0.0/8` or `[::1]`), its scheme `http` or
  `https`, and it must pass step 1 and step 3. Any other value refuses to start, like a bad `JD_ACCOUNT_URL`.
- A hub URL that equals the test origin after step 3 is accepted without steps 2 and 4 to 8. Every other URL
  still goes through the whole rule. The test origin widens nothing else: signing, scopes and commands are
  unchanged.
- It is set by root only. It is not in `.env.example`, not in `docker-compose.yml`'s `environment:` map and not
  in the configuration guide's table, so a Compose install cannot pick it up from `.env`. Setting it takes a
  deliberate Compose override or a test harness that starts the binary.
- When it is set the backend logs a warning at start (`JD_HUB_LINK_TEST_ORIGIN is set; this is for tests and
  must never be used in production`), `GET /dashboard/hub` reports it as `admin.testOrigin`, and the Settings
  page shows a banner.
- With the stored hub URL at the test origin, exactly two rules relax, and nothing else: a notice `href` must be
  on the stored hub URL's origin whatever its scheme (6.2), and a fleet `endpoint` may be a loopback `http` or
  `https` origin as well as one that passes 6.1's MagicDNS rule (6.1). No WhoIs is asked and no hub node is
  recorded (2.4).
- `JD_HUB_SIGNIN=true` together with a test origin refuses to start, like a bad value, unless the binary was
  built with the Go build tag `hublinktest`. Release builds never carry that tag. The local end-to-end harness
  builds with it when it turns sign-in on.
- Removing the variable stops a link made at the test origin at the next start (2.2 "When the rule runs").

Its name contains `TEST` on purpose. It must never be documented as a way to reach a hub off the tailnet.

### 2.4 The hub's machine

The certificate proves only that the answering machine holds the hub's MagicDNS name. On a tailnet that name
belongs to whichever machine registers it: once the hub's machine is deleted, the next machine called `hub` gets
the name and can get a certificate for it. So the dashboard also pins the hub node.

- **Recorded at connect** (2.2 step 8) in the link state as `hubNode: {id, name, owner, tags}`: the
  `StableID`, the node name without its trailing dot, the owner's login (absent for a tagged node) and its tags.
- **Checked before sending.** The dashboard asks WhoIs for the address it is about to dial when the connector
  starts, whenever that address differs from the last one it checked, and at least every 5 minutes. With a
  recorded hub node:
  - The same `StableID`: the request is sent.
  - A different `StableID`: nothing is sent. The link goes idle with `hub_url_refused` and the message "the
    hub's machine changed", every hub session is revoked in the same write transaction that sets it idle
    (9.3), and `hub.link.node_changed` is audited by `system` with the old and new node. It stays idle until a
    person disconnects and connects again.
  - No node (`ErrNotAPeer`): nothing is sent. The exchange counts as failed (backoff) with the error "the hub's
    machine is not on this tailnet". The link does not go idle.
  - tailscaled cannot be asked (`ErrUnavailable`): the request is sent, and the skip is logged at most once an
    hour.
- **Recorded later.** A link stored without a hub node (tailscaled could not be asked at connect) records the
  first node a later check returns for the stored host, after the same node-name check as 2.2 step 8, and
  audits `hub.link.node_recorded`.
- **While a request is pending.** The approval answer (4.2) is where the hub key is pinned, so the check must
  also run before **every** request poll, by whichever process polls it (the running dashboard or the terminal
  command, 8.4), against the hub node kept with the request (`hub.link.request`, 8.5). A different `StableID`:
  nothing is sent, the request ends as failed (outcome `failed`, "the hub's machine changed"),
  `hub.link.node_changed` is audited, and no key, `serverId` or name is stored. No node (`ErrNotAPeer`): nothing
  is sent and the poll counts as failed. `ErrUnavailable`: the poll is sent. A request kept without a node
  records the first node a later check returns, after the node-name check of 2.2 step 8. The dashboard stores
  an approved answer only from a poll whose check passed or was skipped for `ErrUnavailable`, and the link
  state's `hubNode` is the request's node at that poll.
- **At the test origin** no WhoIs is asked and no hub node is recorded.

A hub restored from its own backup brings its node back (the backup holds the node's state), so the check does
not fire. A hub whose machine was made again from nothing is a new node and needs a new link, as a hub with a
new key does.

## 3. Signing

### 3.1 Request signing (dashboard to hub) — identical to the account link

Every request except `POST /requests` is signed and carries these headers:

```
X-JD-Link-Protocol: 1
X-JD-Server: <serverId, or the requestId while the link request is pending>
X-JD-Time: <unix seconds>              # within ±60 s of the hub's clock
X-JD-Sequence: <int64>                 # greater than the last one the hub accepted; persisted before sending
X-JD-Signature: <base64 Ed25519 signature by the dashboard's identity>
```

The signed string is five lines joined by `\n`, with no trailing newline:

```
<METHOD>
<path with query, exactly as sent, for example /api/hub/v1/commands?wait=25>
<hex sha256 of the raw body bytes, or of "" when there is no body>
<X-JD-Time>
<X-JD-Sequence>
```

This is `accountlink.requestMessage` and `signRequest`, unchanged. The path includes the `/api/hub/v1` prefix.
A signature made for the account link can never verify here, because its path starts `/api/link/v1`.

**The sequence.** One counter for the life of the hub link identity, kept in `settings['hub.link.sequence']`.
It is raised and read back in one statement that is committed before the request is built (`kv.nextSequence`),
so a number is on disk before it is on the wire and two processes (the dashboard and a terminal command) are
never handed the same one. The new value is `max(stored + 1, unix time in milliseconds)`, computed in that same
statement, so a database restored from an older copy (a VPS snapshot rolled back) continues above every number
it used before, as the licence protocol's sequence does. It is never reset by an unlink. It starts with the
request polls and continues into the linked server's heartbeats. It is a different counter from the account
link's. The hub checks only "greater than", so the vectors, which take the sequence as an input, are unchanged.

**What the hub checks, in this order.**

1. `X-JD-Link-Protocol` is `1`. Else `400 unsupported_protocol`.
2. `X-JD-Server` names something:
   - on `GET /requests/{requestId}`, a pending or decided link request whose id equals `{requestId}`;
   - on every other signed route, a linked server.
   A request id is never accepted on any other route. A server the owner removed answers `410 server_removed`.
   Anything else is `401 unknown_server`.
3. `X-JD-Time` is an integer within 60 seconds of the hub's clock, either way. Else `401 stale_time`.
4. `X-JD-Signature` verifies against the public key stored for that request or server. Missing or malformed
   headers are also this error. Else `401 bad_signature`.
5. `X-JD-Sequence` is greater than the stored `last_sequence`, and the hub stores it in the same statement
   that compares it, so two requests with one number cannot both pass. Else `401 replayed_sequence`.

**Nothing about the named request or server changes before step 5 passes.** `X-JD-Server` is not signed, and
every linked server learns every other server's id from `fleet`. Before step 5 the hub may spend only a budget
keyed on the caller's tailnet address. Only after it: the per-server rate budgets (4.3), poll replacement (4.4),
last-seen, the node recorded from WhoIs, activity about the server, and the call's own effect. A request that
fails a step leaves the named row exactly as it was.

When an approval is collected (4.2), the new server row starts with the request's `last_sequence`.

### 3.2 Command signing (hub to dashboard) — identical to the account link

Each command carries `signature`, base64 Ed25519 by the hub key over five lines joined by `\n`, no trailing
newline:

```
<serverId>
<commandId>
<kind>
<hex sha256 of the canonical JSON of args>
<expiresAt>
```

This is `accountlink.commandMessage`, unchanged. The `serverId` is the receiving server's id, so a command
signed for another server does not verify.

### 3.3 Canonical JSON — identical to the account link

Object keys sorted by Unicode code point (a byte sort of UTF-8 is the same order), no whitespace, strings as
JSON string literals with only `"`, `\` and control characters escaped (`\b \f \n \r \t`, others as `\u00XX`
in lowercase hex), no HTML escaping, integers in plain decimal, `true` and `false`, nested objects canonical
too. An empty object is `{}`.

Arguments hold objects, strings, integers and booleans. There is one ordered array in the signed format,
`"streams":["output","requests"]` beside `endpoint` and `token` in the three-field top-level object of
[`logs.drain.set`](#712-deployment-log-drain). Any other array, `null`, a fraction, an exponent,
`1.0`, an integer outside ±(2^53 − 1), a non-object at the top, trailing content and nesting deeper than five
objects are refused before canonicalisation (`accountlink.decodeArgs`). This keeps every implementation's
bytes identical.

### 3.4 Key fingerprint — identical to the account link

The first 16 hex characters of SHA-256 over the 32 raw public-key bytes, in four groups of four separated by
`:`. The dashboard and the hub both show it while pairing, so a person can compare them. The server key in the
vectors has the fingerprint `21fe:31df:a154:a261`.

### 3.5 What is identical and what differs

| Part | Identical to the account link | Different for the hub link |
| --- | --- | --- |
| Request signing | Headers, the five-line string, ±60 s, the sequence rule, the hub's check order | The base path inside the signed path: `/api/hub/v1` |
| Command signing | The five-line string, canonical JSON, the argument value set, ULID ids, the one-hour ceiling on `expiresAt`, the replay table | The signer is the hub key, and the table is `hub_link_commands` |
| Fingerprint | Algorithm and format | It is the hub link identity's fingerprint, not the account link's |
| Identity | Ed25519, made on first use, sealed with `JD_MASTER_KEY`, kept across unlinks | A **separate key**, in `settings['hub.link.identity']`. The site and the hub never see the same key, and one link's key or counter never affects the other |
| Where it points | An `https` origin, no redirects | Must pass the tailnet rule in 2.2. There is no environment variable that names the hub; the URL is chosen at connect time and stored in the link state |
| Discovery | — | The account link starts with `GET /site`. The hub link has no such call: the protocol header on `POST /requests` is the version check, and the hub finds dashboards with `GET /api/v1/hub/hello` |
| Approval | A short code approved by a person, signed in | The code typed into the hub by its owner, **or** a one-time token from the hub (section 4.1). The approval is collected by the first signed approved poll (4.2) |
| Pending request poll | Shape and status codes | An approved answer repeats on every poll until the collection window ends (4.2); the account link hands it out once |
| Response field names | `siteKey`, `siteKeys`, `owner.label` keep their names so one decoder reads both | Here "site key" means the hub key, and `owner.label` is the hub's name |
| Key rotation | `siteKeys` in a heartbeat reply adds a successor key and retires old ones | None in version 1. A v1 hub never sends `siteKeys`; a dashboard decodes it if present and never applies it (4.3). A new hub key needs a new link |
| The peer's machine | Web PKI on just-dashboard.com | The hub node is pinned by `StableNodeID` (2.4) |
| Heartbeat body | The snapshot, field for field (section 5) | Adds optional top-level keys of its own: the fleet fields `os`, `signins`, `certificates` and `imageScans` (5.4), `signIn`, only when hub sign-in is switched on (section 9.3), and protocol 2's keys (7.8). The hub validates them field by field (5.3) |
| Command kinds | The nine of 7.1. Every other kind is refused at step 10 of 7.2, whoever signed it | The nine, and protocol 2's kinds (7.6), each behind a capability (7.5). The kind set is each link's own: the account link is given none of protocol 2's |
| Command results | `status`, times, `output`, `error` | A kind of protocol 2 may add `data` (7.3.1, 7.3.2). Both links store every result and send it from an outbox until the peer takes it (7.3.3) |
| Heartbeat reply | `ok`, `heartbeatSeconds`, `pendingCommands`, `siteKeys` | Adds `fleet` and `notices` (always), and `signIn` (optional). `siteKeys` is never sent |
| Heartbeat interval | Clamped to 10–600 s | The hub's default is 15 s, not 30. The dashboard paces itself to 12 in any 61 s, not 4; the hub allows 15 per server in any 60 s |
| Sequence | Raised by one | `max(stored + 1, unix milliseconds)` (3.1) |
| Key ids | `kid` matches `^[0-9A-Za-z][0-9A-Za-z._-]{0,63}$` | No dot: `^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$`, so a sign-in ticket splits on `.` without ambiguity |
| Storage | `account.link.*` settings, `account_link_commands` | `hub.link.*` settings, `hub_link_commands` (section 8.5) |
| Switch | `JD_ACCOUNT_LINK` | `JD_HUB_LINK`, default on (section 8.6) |
| Audit actor | `account:<owner label>` | `hub:<hub name>` (section 8.7) |

## 4. Endpoints on the hub

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/hub/v1/requests` | none; 10 a minute per source address; at most 3 pending per tailnet node and 50 in all | Start a link request (4.1) |
| `GET /api/hub/v1/requests/{requestId}` | signed, `X-JD-Server: <requestId>` | Poll it (4.2) |
| `POST /api/hub/v1/heartbeat` | signed | Send the snapshot; get the fleet, notices and command count (4.3) |
| `GET /api/hub/v1/commands?wait=25` | signed | Long poll for signed commands (4.4) |
| `POST /api/hub/v1/commands/{commandId}/result` | signed | Report how a command ended (4.5) |
| `POST /api/hub/v1/unlink` | signed, empty body | The server leaves (4.6) |

There are no other link routes. Sign-in adds no hub route: its data rides on the heartbeat (section 9.3).

### 4.1 `POST /requests`

Unsigned. The dashboard sends:

```json
{
  "publicKey": "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=",
  "scope": "maintain",
  "server": {
    "name": "vps-07749119-vps-ovh-net",
    "hostname": "vps-07749119-vps-ovh-net",
    "version": "0.8.5",
    "os": "Ubuntu 24.04",
    "arch": "amd64",
    "endpoint": "https://vps-07749119-vps-ovh-net.tailed39ba.ts.net:8443"
  },
  "token": "jht_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
}
```

| Field | Rule |
| --- | --- |
| `publicKey` | Base64 of the 32-byte Ed25519 public key of the dashboard's hub link identity |
| `scope` | `observe`, `operate` or `maintain` |
| `server.name`, `server.hostname`, `server.os` | The text rule of 5.3, 1–64 characters |
| `server.version` | The version rule of 5.3: `^[0-9A-Za-z.+-]{1,32}$`. The hub may show it; it is never needed for anything else |
| `server.arch` | The arch rule of 5.3: `^[0-9A-Za-z_-]{1,16}$` |
| `server.endpoint` | Optional. This dashboard's own address, as `access.endpoint` in the snapshot (section 5). Present when the dashboard knows it. At most 255 characters |
| `token` | Optional. A one-time token from the hub. `^jht_[A-Za-z0-9_-]{43}$` |

The dashboard cuts each text to its limit (`fitText`) and sends `unknown` for an empty one, as the account link
does. Everything except `token` and `server.endpoint` is the account link's request body.

`server` is self-reported, and `server.name` and `server.hostname` become the new server's name on the hub,
which `fleet` relays to every other server until its first heartbeat. So the hub checks each `server` field
against its rule above and never refuses the request for one: a `name`, `hostname`, `os`, `version` or `arch`
that is missing or fails is replaced by `unknown`. An `endpoint` that is not an `https` origin of at most 255
characters (5.3's endpoint rule without its host check) is dropped; one whose host is not the WhoIs node's name
is kept and flagged (`endpoint_not_node`). The request's `endpoint` is only ever shown on the approval screen;
the server's endpoint comes from its heartbeats alone (5.3). Nothing from `server` is stored, shown or relayed
without passing its rule.

The hub answers `200`:

```json
{
  "requestId": "2c9e41d7-0000-4000-8000-000000000001",
  "userCode": "K7QM-29XD",
  "approveUrl": "https://hub.tailed39ba.ts.net/servers/add/?request=2c9e41d7-0000-4000-8000-000000000001",
  "expiresAt": 1761351300,
  "pollSeconds": 2
}
```

| Field | Rule (the dashboard refuses the answer otherwise) |
| --- | --- |
| `requestId` | `^[0-9A-Za-z][0-9A-Za-z-]{7,63}$`. Just Hub uses a lowercase UUID |
| `userCode` | `^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$`: eight characters from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, shown as `ABCD-2345` |
| `approveUrl` | An absolute URL on the stored hub URL's origin, compared as in 2.2 step 3 |
| `expiresAt` | In the future and at most one hour away. Just Hub uses 15 minutes |
| `pollSeconds` | The dashboard clamps it to 2–30 |

The request is bound to `publicKey`. The hub's approval screen leads with what WhoIs says about the source
address (the tailnet node and its owner's login, or its tags), then the key fingerprint, the scope and what the
server says about itself (name, hostname, version, OS, endpoint). Everything in `server` is self-reported, so
the screen flags a request whose `server.endpoint` host is not the WhoIs node's name, and a pending request
whose name another pending request also uses. **Every approval made in the hub requires the owner to type the
user code the dashboard shows** (its Settings page, or the terminal), a token request the hub could not approve
at once included; only a valid token's own approval at `POST /requests` needs no code. The hub compares the
typed code with the request's code (case, spaces and the hyphen ignored) and refuses a mismatch. Five wrong codes deny the request. The hub never
shows a pending request's code, so the code can only come from the server's own screen; this is what stops an
owner approving a look-alike request picked from the pending list. The dashboard shows the code and the
fingerprint, and the hub's machine and owner (8.2), on its Settings page.

**Pending requests.** At most 3 requests per tailnet node (by WhoIs `StableID`, else the source address) are
pending at once; a fourth from the same node expires the oldest. At most 50 are pending in all; beyond that the
answer is `429 rate_limited` and no request is created. A request approved at once by a token does not count.

**The one-time token.** The hub's "Add by command" screen and the hub installer make tokens for the terminal
path (`manage.sh hub connect … --token-stdin`, section 8.4). Only the terminal path sends a token. The Settings
page never does: there the hub owner approves the code.

- A token is `jht_` followed by 43 base64url characters (32 random bytes). The hub stores only its SHA-256.
- It never appears on a command line. The hub shows the command and the token separately, and `--token-stdin`
  asks for the token with echo off (8.4).
- It is single use: the first `POST /requests` that names it consumes it, whatever happens next, a refusal
  for the wrong node included.
- It expires at most one hour after it is made. Just Hub's own screen makes one that lasts 15 minutes unless
  the owner picks another length; the installer makes one that lasts 30 minutes.
- It may be bound to one tailnet machine. A bound token presented from another node (by WhoIs of the source
  address) is consumed and answered `403 bad_token`, and no request is created. The hub's `local` token, the
  one that makes "This server", is always bound to the hub's own host (`HUB_LOCAL_NODE`).
- An unknown, used or expired token is answered `403 bad_token`, and **no request is created**. The dashboard
  reports this as a failure. It does not fall back to a code.
- A valid token means the hub owner has approved in advance. The hub creates the request already approved,
  unless it cannot approve yet (for example while it waits for a seat from its licence). Then the request is
  pending and is approved in the hub like any other, with the typed code. The dashboard cannot tell the two
  apart and does not need to: it polls as usual.
- The token never replaces the dashboard's own approval. The terminal path is root on that server, and the
  browser path is a server administrator pressing Connect.

Errors: `400 unsupported_protocol`, `400 bad_request` (the body is not a JSON object, or `publicKey`, `scope` or
`token` breaks its rule), `403 bad_token`, `413 too_large`, `429 rate_limited` (the address's budget, or 50
pending requests).

The hub accepts `POST /requests` only from an address WhoIs knows (it listens only on the tailnet).

**Asking again with a known key.** A public key that already belongs to a linked server may ask again, for
example after the dashboard lost its link state. `POST /requests` is unsigned, so anyone who has seen that key
can open such a request; only the key holder can collect its approval (4.2). Approving it changes nothing about
the live server. When the approval is collected, the hub ends the old server row in the same transaction that
creates the new one, and the old row's requests then get `410 server_removed`. The hub treats approving such a
request as a destructive action, and flags it when it comes from another tailnet node than the server it
replaces.

### 4.2 `GET /requests/{requestId}`

Signed with `X-JD-Server: <requestId>`. Polled every `pollSeconds` until it is decided or the request expires.
Only the process that started the request polls it (section 8.9), and it runs the hub node check of 2.4 before
every poll; an approved answer is stored only from a poll whose check passed (or was skipped because tailscaled
could not be asked).

- `200 {"status":"pending"}` until it is decided.
- Once approved, on every poll until the collection window ends (below):

  ```json
  {
    "status": "approved",
    "serverId": "7a0d3c1e-0000-4000-8000-000000000002",
    "siteKey": { "kid": "hub-2026-11", "publicKey": "PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw=" },
    "heartbeatSeconds": 15,
    "pollWaitSeconds": 25,
    "owner": { "label": "hub" }
  }
  ```

  | Field | Rule (the dashboard refuses the approval otherwise, and the request ends as failed) |
  | --- | --- |
  | `serverId` | `^[0-9A-Za-z][0-9A-Za-z-]{7,63}$` |
  | `siteKey.kid` | The hub key's id: `^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$` (no dot) |
  | `siteKey.publicKey` | Base64 of a 32-byte Ed25519 key. The dashboard pins it |
  | `heartbeatSeconds` | 10–600. Just Hub sends its configured interval, 15 by default. The dashboard clamps it |
  | `pollWaitSeconds` | 1–25. The hub sends 25. The dashboard clamps it |
  | `owner.label` | The hub's name: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. The installer's default is `hub`. It becomes the audit actor `hub:<label>` |

  **Collection.** The first approved answer collects the approval. Only the key holder can make this signed
  poll, so collection, not approval, is where the hub acts on the key: in one transaction it creates the server
  row (its `last_sequence` is the request's), ends any live server row with the same public key (4.1), and
  marks the request `consumed`. Approval itself creates no server row and ends none. Every later poll of the
  same request answers the same body, with the same `serverId`, until 10 minutes after the request's
  `expiresAt`, so an answer lost in transit heals on the next poll. An approval nobody collects by then
  expires: the request becomes `expired`, and what its approval held is released (a seat claimed for its key,
  unless a live server holds that key).

  The dashboard stores the link in one transaction, switches `X-JD-Server` to `serverId`, stops polling the
  request and keeps its sequence going. A dashboard that already stored the link ignores a repeated answer.
- `410` with code `request_expired`, `request_denied` or `request_consumed` once it is over. `request_consumed`
  means the collection window is over; if the link is stored on the dashboard it is linked, and if not, the
  request has failed and a new one is needed. This is the account link's handling, unchanged.
- `401 unknown_server` when the hub no longer knows the request. The dashboard ends the request as failed.

### 4.3 `POST /heartbeat`

Signed. The body is the snapshot (section 5), plus the fleet fields (5.4), `signIn` when hub sign-in is on
(section 9.3), and protocol 2's keys (7.8). The dashboard
sends one every `heartbeatSeconds`, right after a command finishes, after `snapshot.now`, after a scope change
and when a person presses Sync.

The hub answers `200`:

```json
{
  "ok": true,
  "heartbeatSeconds": 15,
  "pendingCommands": 0,
  "fleet": [
    {
      "serverId": "7a0d3c1e-0000-4000-8000-000000000002",
      "name": "vps-07749119-vps-ovh-net",
      "endpoint": "https://vps-07749119-vps-ovh-net.tailed39ba.ts.net:8443",
      "state": "online",
      "version": "0.8.5",
      "self": true,
      "lastSeenAt": 1761350400
    },
    {
      "serverId": "5b1f9a20-0000-4000-8000-000000000001",
      "name": "vmi3690758",
      "endpoint": "https://vmi3690758.tailed39ba.ts.net:8443",
      "state": "late",
      "version": "0.8.5",
      "self": false,
      "lastSeenAt": 1761350340
    }
  ],
  "notices": [
    {
      "id": "update-0.8.6",
      "level": "info",
      "title": "Update ready on 1 server",
      "body": "0.8.6 is out. vmi3690758 can install it from Just Hub.",
      "href": "https://hub.tailed39ba.ts.net/updates",
      "at": 1761350280
    }
  ]
}
```

| Field | Rule |
| --- | --- |
| `ok` | Always `true` on `200` |
| `heartbeatSeconds` | 10–600. A change takes effect from the next heartbeat. The dashboard clamps it |
| `pendingCommands` | Commands queued for this server and not yet delivered. A hint only; the long poll is what delivers them |
| `siteKeys` | **Never sent by a v1 hub.** The field keeps its place in the account link's shape (`[{"kid", "publicKey", "notAfter"}]`) only so one decoder reads both. A dashboard that receives it on the hub link decodes it, so strict decoding still passes, and then ignores it: it adds no key, changes no pinned key's `notAfter` and drops none, and logs a warning once per link. The reply is authenticated by TLS alone, and on a tailnet a machine name is a weak anchor for a key that can run commands (2.4). A new hub key needs a new link |
| `fleet` | Always present, possibly `[]`. Section 6.1 |
| `notices` | Always present, possibly `[]`. Section 6.2 |
| `signIn` | Optional. Present only when the hub offers hub sign-in. Section 6.3 |

The dashboard caches `fleet`, `notices` and `signIn` with the time it received them (section 8.5) and serves
them to its own pages. Nothing in the reply can change anything on the dashboard except the heartbeat interval,
the cached view, and the end of grants whose hub user the reply no longer offers (9.3).

**The body.** The hub decodes it field by field (5.3). An unknown field, a field of the wrong type, or a value
outside its rule is dropped as if absent, and the heartbeat is still accepted.

**Rate.** The hub accepts at most 15 heartbeats per server in any 60 seconds, counted only after the signature
and sequence pass (3.1), and answers `429 rate_limited` beyond that. The dashboard paces itself to 12 in any 61
seconds at send time (the account link paces to 4); the hub's three extra absorb heartbeats delayed in transit
and the bursts after commands and Sync. A manual Sync that would break the dashboard's pace is skipped and the
status is returned as it was.

**Size.** The hub keeps the encoded reply at most 240 KiB (6.1), under the dashboard's 256 KiB limit.

Errors: the signed-request errors of 3.1, `400 bad_request` (the body is not a JSON object, or `protocol` is not
the integer `1`), `413 too_large`, `429 rate_limited`, `410 server_removed`.

### 4.4 `GET /commands?wait=25`

Signed. A long poll. `wait` is an integer from 1 to 25; the dashboard sends `pollWaitSeconds`. Anything else is
`400 bad_request`.

- `200 {"commands":[Command, …]}` as soon as at least one command is queued, with every queued command for
  this server up to 20.
- `200 {"commands":[]}` after `wait` seconds with nothing to send.
- One poll per server at a time. A newer poll replaces an older one, which answers `{"commands":[]}` at once
  without claiming anything. Only a poll that passed verification (3.1) replaces anything: an unverified poll
  that names a server touches nothing of it.
- A returned command moves to `sent` on the hub and is never returned again.

A command:

```json
{
  "id": "01JB0000000000000000000011",
  "kind": "container.restart",
  "args": { "container": "shop-web" },
  "issuedBy": "owner",
  "issuedAt": 1761350400,
  "expiresAt": 1761351000,
  "kid": "hub-2026-11",
  "signature": "6F9aRT0gyp09zPXKhMteGbeG5YlFP6JeR8T6pDHFliPU2H9k6ZH4b6jwTr9PJo33A8aO/5P/Uo5+GY6LGqPIBQ=="
}
```

| Field | Rule |
| --- | --- |
| `id` | A ULID: `^[0-9A-HJKMNP-TV-Z]{26}$`. Unique for the hub's whole life |
| `kind` | One of section 7's kinds, at most 64 characters |
| `args` | An object in the value set of 3.3 |
| `issuedBy` | The hub user who asked, or `rollout` for a step of an update rollout. At most 254 characters. Informational: it is not signed, and the dashboard records it but trusts only the hub key |
| `issuedAt` | Unix seconds |
| `expiresAt` | Unix seconds. Just Hub sets 10 minutes after `issuedAt`, or two minutes for `site.check` (7.11) and the [log drain commands](#712-deployment-log-drain). The dashboard refuses one more than an hour away |
| `kid` | The id of the hub key that signed it |
| `signature` | Section 3.2 |

A command for a server that does not poll stays queued until `expiresAt` and then expires on the hub unsent.

### 4.5 `POST /commands/{commandId}/result`

Signed. The dashboard sends:

```json
{ "status": "succeeded", "startedAt": 1761350401, "finishedAt": 1761350403, "output": "shop-web restarted" }
```

| Field | Rule |
| --- | --- |
| `status` | `succeeded`, `failed` or `refused` |
| `startedAt`, `finishedAt` | Unix seconds |
| `output` | Optional. The dashboard sends at most 8 KiB; the hub accepts up to 64 KiB |
| `error` | Optional. The dashboard sends at most 1000 characters; the hub accepts up to 4 KiB |
| `data` | Optional, protocol 2 only: an object, on a result of a kind of protocol 2 (7.3.1). A kind of 7.1 never carries it, and a hub that does not speak 2 ignores it |

The hub answers `204`. A result for a command that is not this server's, or that already has one, is
`404 unknown_command`. Either answer ends the outbox's sending of that result (7.3.3). A delivered command with no result five minutes after `expiresAt` is marked expired on
the hub; a result that arrives later is still recorded.

### 4.6 `POST /unlink`

Signed, empty body. The hub marks the server removed, frees its seat and answers `204`. Every later signed
request from that server gets `410 server_removed`. The dashboard clears its link state either way (section 8.9).

### 4.7 Status codes

| Status | `code` | Where | Meaning, and what the dashboard does |
| --- | --- | --- | --- |
| `200` / `204` | | all | Success |
| `400` | `unsupported_protocol` | all | The hub does not speak version 1. Connect fails with `hub_unreachable` and says to update |
| `400` | `bad_request` | all | A field breaks its rule. Not retried until something changes |
| `401` | `unknown_server` | signed | The id is not known. While pending: the request ends as failed. While linked: shown as "the hub does not accept this server's signature"; the link is not cleared |
| `401` | `stale_time` | signed | Clocks differ by more than 60 s. Shown as "correct the time on this server"; backoff |
| `401` | `bad_signature` | signed | Shown as for `unknown_server`; backoff |
| `401` | `replayed_sequence` | signed | Two of this process's own requests crossed. Resent at once with a new number, up to 3 times |
| `403` | `bad_token` | `POST /requests` | The token is unknown, used or expired, or was presented from a machine it is not bound to. Connect fails |
| `404` | `unknown_command` | result | Stop reporting this result |
| `404` | `not_found` | all | No such route. Treated as an unreachable hub |
| `410` | `request_expired`, `request_denied`, `request_consumed` | request poll | The request is over (4.2) |
| `410` | `server_removed` | signed | The hub removed this server. The dashboard clears its link (8.9) |
| `413` | `too_large` | all | The body is over 64 KiB. The dashboard never builds one (section 5) |
| `429` | `rate_limited` | all | Backoff. On `POST /requests` it can also mean the hub holds 50 pending requests; Connect fails and says to try again later |
| `5xx` | any | all | Backoff |

### 4.8 Intervals, retries and backoff

These are the dashboard's rules. They are the account link's code (`service.go`, `link.go`, `commands.go`) with
the hub's numbers.

| Exchange | Rule |
| --- | --- |
| Request poll | Every `pollSeconds` (2–30) while pending, by the process that owns the request only. A local expiry by the dashboard's clock ends it too |
| Heartbeat | Every `heartbeatSeconds` (default 15, clamped to 10–600). On failure, back off: 1 s, doubling to at most 5 minutes, each wait multiplied by a random factor from 0.8 to 1.2. A success resets it |
| Command poll | Held for `wait` seconds plus 15. On failure, the same backoff as the heartbeat, kept separately. An empty answer that came back in under a second is followed by a one-second pause |
| Command result | Stored with the command's record in the write that finishes it, then sent from the outbox (7.3.3): at once, then with the heartbeat's backoff (1 s doubling to 5 minutes, × 0.8 to 1.2), oldest first, across restarts, until `204` or `404 unknown_command`, for as long as the record is kept (7 days). Stops on `410`. A 4xx about the result itself sets that result aside, and one that has failed 10 attempts no longer holds back the results after it (7.3.3). A refusal before step 9 of 7.2 has no record, and is sent as before: up to 3 attempts, 1 s then 2 s apart |
| `replayed_sequence` | Resent at once with a new sequence number, up to 3 times. Not counted as a failure |
| Unlink | One attempt, 15 s. The local link is cleared whether or not it succeeded |
| Pacing | At most 12 heartbeats in any 61 seconds, on the real clock |
| A restarted dashboard | A command whose record is still `running` is closed as `failed` with the reason "the dashboard restarted before this command's result was sent", and its result is stored and sent from the outbox like any other. A job still `running` (7.7) is settled by its kind, or failed with "the dashboard restarted while this ran" |

The hub never retries anything toward a dashboard: it never calls one, except the hello probe.

**When the hub is down.** Every dashboard feature keeps working. The heartbeat and poll back off to 5 minutes,
the Settings page shows the last error, `/auth/session` reports `reachable: false`, and the server switcher
says "Hub unreachable". Nothing on the dashboard depends on the hub.

## 5. The heartbeat body

The heartbeat body is the account link's snapshot, field for field (`accountlink.Snapshot`, pinned by
`snapshot_test.go`), built by the same `Host.Collect` and cut by the same `Snapshot.Redact(scope)`. The hub link
adds optional top-level keys of its own: the fleet fields `os`, `signins`, `certificates` and `imageScans` (5.4),
and `signIn` (section 9.3). They are never part of `accountlink.Snapshot`, so the account link never sends them.

Every section except `protocol`, `sentAt` and `server` may be absent when the dashboard cannot read it, which is
different from empty: `"alerts": []` says nothing is firing, and no `alerts` key says the dashboard does not
know. Optional fields are left out, never `null`.

### 5.1 Every field, and the scope that sends it

"observe" means every scope sends it. "operate" means `operate` and `maintain` send it and `observe` leaves it
out.

| Path | Type | Scope | Meaning |
| --- | --- | --- | --- |
| `protocol` | int | observe | Always `1` |
| `sentAt` | int | observe | Unix seconds when the body was built |
| `server.name` | string | observe | The host name |
| `server.version` | string | observe | The installed dashboard version |
| `server.latest` | string, optional | observe | The newest version this server is offered, when known: from the project's own repository the newest with a release tag, so a version that is merged and not yet tagged is not it |
| `server.updateAvailable` | bool | observe | A newer version is on offer |
| `server.updateBreaking` | bool | observe | The newer version's notes mark it breaking |
| `server.updateRun` | object, optional | observe | An update under way, or one that ended in the last 10 minutes |
| `server.updateRun.status` | string | observe | `pending`, `running`, `success` or `failed` |
| `server.updateRun.phase` | string, optional | observe | `queued`, `fetching`, `building`, `restarting` or `finished` |
| `server.updateRun.toVersion` | string, optional | observe | The version it updates to |
| `server.scope` | string | observe | The scope the dashboard enforces now |
| `server.uptimeSeconds` | int | observe | Host uptime |
| `server.os` | string, optional | observe | For example `Ubuntu 24.04` |
| `server.kernel` | string, optional | observe | Kernel version |
| `server.arch` | string, optional | observe | For example `amd64` |
| `server.updatePolicy` | object, optional | observe | The automatic-update policy this link set; absent means off |
| `server.updatePolicy.auto` | string | observe | `patch` or `all` (`off` is sent as absence) |
| `server.updatePolicy.window.start`, `.end` | string | observe | `HH:MM`, server local time |
| `access.kind` | string | observe | `tailscale`, or `tunnel` when `JD_SITE` is empty, `localhost` or `127.0.0.1` |
| `access.endpoint` | string, optional | observe | The address a browser opens this dashboard at. The hub's Open button uses it |
| `access.port` | int, optional | observe | The dashboard's port |
| `access.tls` | string, optional | observe | The TLS mode, for example `tailscale` |
| `access.tailscale` | object, optional | observe | Only when `access.kind` is `tailscale` |
| `access.tailscale.hostname` | string, optional | observe | This server's MagicDNS name |
| `access.tailscale.ip4` | string, optional | observe | This server's tailnet IPv4 address |
| `access.tailscale.running` | bool | observe | tailscaled is up |
| `access.sshHost` | string, optional | observe | Defined, but never sent today |
| `metrics.cpuPercent` | number | observe | 0–100 |
| `metrics.load1` | number | observe | One-minute load |
| `metrics.memPercent` | number | observe | 0–100 |
| `metrics.memUsed`, `metrics.memTotal` | int | observe | Bytes |
| `metrics.swapPercent` | number | observe | 0–100 |
| `metrics.diskPercent` | number | observe | The fullest mount, 0–100 |
| `metrics.diskMount` | string, optional | observe | That mount point |
| `metrics.netRx`, `metrics.netTx` | number | observe | Bytes per second |
| `metrics.cpuSteal` | number | observe | 0–100 |
| `metrics.psiCpu` | number | observe | CPU pressure, 0–100 |
| `containers.running`, `.stopped`, `.unhealthy` | int | observe | Counts over every container on the host |
| `containers.list` | array | operate | Containers, without the dashboard's own |
| `containers.list[].id` | string | operate | Short id |
| `containers.list[].name` | string | operate | Name |
| `containers.list[].image` | string | operate | Image reference |
| `containers.list[].state` | string | operate | Docker state |
| `containers.list[].health` | string, optional | operate | Health status |
| `stacks` | array | operate | Compose stacks, without the dashboard's own |
| `stacks[].name` | string | operate | Project name |
| `stacks[].services`, `stacks[].running` | int | operate | Services, and how many run |
| `stacks[].managed` | bool | operate | A stack whose compose file is on disk |
| `alerts` | array | observe | Alerts firing now, not muted |
| `alerts[].kind` | string | observe | For example `cpu_high`, `memory_high`, `disk_filling`, `container_down`, `backup_failed` |
| `alerts[].subject` | string, optional | observe, see below | What the alert is about |
| `alerts[].reading` | string, optional | observe, see below | A number only: `95%`, `91.2%` or `exit 137` |
| `alerts[].since` | int | observe | Unix seconds it started firing |
| `backups.jobs` | int | observe | Backup jobs on this server (imported ones are not counted) |
| `backups.failed` | int | observe | Jobs whose last run failed |
| `backups.lastRun.status`, `.at` | string, int | observe | The newest run |
| `backups.list` | array | operate | Jobs |
| `backups.list[].id` | int | operate | Job id, the `jobId` of `backup.run` |
| `backups.list[].name` | string | operate | Job name |
| `backups.list[].lastStatus`, `.lastAt` | string, int, optional | operate | Its last run |
| `backups.runReceipt` | boolean, optional | operate | True when this Dashboard correlates a Hub-triggered run with its signed command |
| `backups.list[].lastCommandId` | command ULID, optional | operate | ID of the verified `backup.run` command that started this exact latest run on this link. Only after the worker finishes. Absent on other runs and after relinking |
| `deployments.projects` | int | observe | Projects that are not archived |
| `deployments.lastRun.status`, `.at` | string, int | observe | The newest run |
| `deployments.lastRun.project` | string | operate | Its project's name |
| `os.updates` | object, optional | hub link only, observe | The host's package updates (5.4) |
| `os.updates.pending` | int | observe | Packages with an upgrade available |
| `os.updates.security` | int, optional | observe | How many of those are security updates. Absent on a package manager that cannot tell (Alpine, Arch) |
| `os.updates.rebootRequired` | bool | observe | The host asks for a reboot |
| `os.updates.checkedAt` | int | observe | Unix seconds the list was read |
| `signins` | object, optional | hub link only, observe | Sign-ins to this dashboard over the last 24 hours, counts only (5.4) |
| `signins.successes`, `signins.failures` | int | observe | Completed and refused sign-ins |
| `signins.lastFailureAt` | int, optional | observe | Unix seconds of the newest refused sign-in in the last 30 days |
| `certificates` | array | hub link only, operate | Every certificate this server serves, soonest to expire first (5.4) |
| `certificates[].name` | string | operate | The certificate's name: its domain, or the certbot lineage's or file's name |
| `certificates[].daysLeft` | int | operate | Whole days until it expires; negative once it has |
| `certificates[].issuer` | string, optional | operate | The issuer's common name, for example `R11` |
| `imageScans` | array | hub link only, operate | The latest finished scan of each deployment's live release, worst first (5.4) |
| `imageScans[].deployment`, `imageScans[].environment` | string | operate | The project's and the environment's names |
| `imageScans[].critical`, `imageScans[].high` | int | operate | Findings of that severity that the owner can act on |
| `imageScans[].scannedAt` | int | operate | Unix seconds the scan finished |
| `signIn` | object, optional | hub link only, every scope | Section 9.3. Only when `JD_HUB_SIGNIN=true` |

**Alerts below `operate`.** At `observe`, an alert keeps its `subject` and `reading` only for `cpu_high`,
`memory_high` and `disk_filling`, which name a measurement or a mount point. Every other kind, including a
kind added later, is sent with `kind` and `since` only. At every scope a `reading` that is not
`^(exit )?[0-9]{1,3}(\.[0-9]{1,2})?%?$` is dropped.

**The heartbeat excludes these at every scope** — `.env` contents, `JD_ALLOWED_CIDRS`, dashboard accounts (except the opt-in grants
in `signIn`, section 9.3; `signins` is counts only, with no account, address or device), API keys, file paths beyond mount points, logs, alert messages, connection strings,
deployment variables, backup credentials. An opt-in [deployment log drain](#712-deployment-log-drain)
sends records separately from the heartbeat.

### 5.2 Size

The body is at most 64 KiB. The dashboard keeps the whole body, `signIn` and the fleet fields included, under
63 KiB. Lists are cut to 200 containers, 100 stacks, 100 backup jobs and 50 alerts, and the fleet lists to 100
certificates and 100 image scans. The two fleet lists together are kept under 24 KiB: the longer of the two, in
bytes, is halved until they fit, and since each is sorted worst first, what goes is what needs attention least.
If the body is still too large, the container list, then the job list, then the stacks, then the alerts are halved
until it fits. The counts always stay, and `signIn`, `os`, `signins` and what is left of the fleet lists are never
cut further (at most 100 grants is a few KiB). The hub stores at most those numbers of each list.

Protocol 2's keys (7.8) are never cut by this rule either. Those that share a budget are kept under 16 KiB
together by their own rule (7.8.1), so with the fleet lists' 24 KiB the hub link's own keys leave the snapshot
at least 22 KiB.

### 5.3 What the hub accepts

The snapshot is written by one server and shown to the owner, put into email and webhook messages, and relayed
to every other linked server in `fleet` and `notices`. So the hub decodes it field by field into typed values
and keeps only what passes. It never stores, serves or relays the raw body.

1. The body must be a JSON object whose `protocol` is the integer `1`. Anything else is `400 bad_request`.
2. Each field is decoded into its type from 5.1 and checked against its rule below. A value of the wrong JSON
   type, or one that breaks its rule, is dropped as if absent. An unknown field is dropped.
3. A list is cut to the counts of 5.2. A list element that fails a rule for a field 5.1 does not mark optional
   is dropped whole; the rest of the list stays. An object other than the top level or `server` that lacks a
   required field after this is dropped whole.
4. `server` is never dropped. A required field of `server` that fails is replaced by the last good value the
   hub holds for that server (or `""`, `false`, `0`, or the scope approved at link time, before there is one),
   so the snapshot the hub serves always has the shape hub-api.md describes. A missing or failing `sentAt` is
   replaced by the hub's receive time.
5. The hub stores and serves the result re-encoded from the typed values, never the body as received. `fleet`,
   notices, alerts, activity and notification messages are built only from these validated values.

**Text rule.** Valid UTF-8, and no character in the Unicode general categories Cc (control: CR and LF among
them), Cf (format: the bidirectional controls among them), Zl or Zp.

| Field | Rule |
| --- | --- |
| `sentAt`, `server.uptimeSeconds`, `alerts[].since`, `backups.lastRun.at`, `backups.list[].lastAt`, `deployments.lastRun.at` | Integer, 0 to 2^53 − 1 |
| `server.name` | Text rule, 1–64 characters |
| `server.version`, `server.latest`, `server.updateRun.toVersion` | `^[0-9A-Za-z.+-]{1,32}$` |
| `server.updateAvailable`, `server.updateBreaking`, `access.tailscale.running`, `stacks[].managed` | Boolean |
| `server.updateRun.status` | `pending`, `running`, `success` or `failed` |
| `server.updateRun.phase` | `queued`, `fetching`, `building`, `restarting` or `finished` |
| `server.scope` | `observe`, `operate` or `maintain` |
| `server.os`, `server.kernel` | Text rule, 1–64 characters |
| `server.arch` | `^[0-9A-Za-z_-]{1,16}$` |
| `server.updatePolicy.auto` | `patch` or `all` |
| `server.updatePolicy.window.start`, `.end` | `^([01][0-9]\|2[0-3]):[0-5][0-9]$` |
| `access.kind` | `tailscale` or `tunnel` |
| `access.endpoint` | The endpoint rule below |
| `access.port` | Integer, 1 to 65535 |
| `access.tls` | `^[a-z0-9_-]{1,32}$` |
| `access.tailscale.hostname` | `^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$` |
| `access.tailscale.ip4` | A dotted IPv4 address in `100.64.0.0/10` |
| `access.sshHost` | Always dropped (never sent today) |
| `metrics.cpuPercent`, `.memPercent`, `.swapPercent`, `.diskPercent`, `.cpuSteal`, `.psiCpu` | A finite number, 0 to 100 |
| `metrics.load1`, `.netRx`, `.netTx` | A finite number, 0 or more |
| `metrics.memUsed`, `.memTotal`, `containers.running`, `.stopped`, `.unhealthy`, `stacks[].services`, `.running`, `backups.jobs`, `.failed`, `deployments.projects` | Integer, 0 to 2^53 − 1 |
| `metrics.diskMount`, `alerts[].subject`, `containers.list[].image` | Text rule, 1–255 characters |
| `containers.list[].id` | `^[0-9a-f]{1,64}$` |
| `containers.list[].name`, `stacks[].name` | `^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$` (the name rule of 7.1) |
| `containers.list[].state`, `.health`, `backups.lastRun.status`, `backups.list[].lastStatus`, `deployments.lastRun.status` | `^[a-z_-]{1,32}$` |
| `alerts[].kind` | `^[a-z0-9_]{1,64}$` |
| `alerts[].reading` | The reading rule of 5.1 |
| `backups.list[].id` | Integer, 1 to 2^53 − 1 |
| `backups.list[].name`, `deployments.lastRun.project` | Text rule, 1–128 characters |
| `signIn.grants[]` | At most 100. `userId` an integer of at least 1, `username` text rule 1–64 characters, `hubUser` the pattern of 6.3. An element that fails is dropped |
| `os.updates.pending`, `.security`, `signins.successes`, `.failures`, `imageScans[].critical`, `.high` | Integer, 0 to 2^53 − 1 |
| `os.updates.checkedAt`, `signins.lastFailureAt`, `imageScans[].scannedAt` | Integer, 1 to 2^53 − 1 |
| `os.updates.rebootRequired` | Boolean |
| `certificates[]` | At most 100. An element that fails a rule is dropped |
| `certificates[].name` | Text rule, 1–253 characters |
| `certificates[].daysLeft` | Integer, −100000 to 100000 |
| `certificates[].issuer` | Text rule, 1–128 characters |
| `imageScans[]` | At most 100. An element that fails a rule is dropped |
| `imageScans[].deployment`, `.environment` | Text rule, 1–128 characters |
| `certificates`, `imageScans` in a body whose `server.scope` is `observe` | Dropped whole |
| `os` | Kept only with its `updates`: an `os` whose `updates` was dropped is not stored |

**Endpoint rule.** `access.endpoint` is kept only if it is an `https` origin (no user name or password, no path
other than `/`, no query, no fragment, at most 255 characters) whose host equals the node name WhoIs gives for
this heartbeat's source address, without its trailing dot, on any port. A hub in dev mode (no tailnet) accepts a
loopback `http` or `https` origin instead. Otherwise no endpoint is stored for that server from this heartbeat:
the hub does not keep an older one, and Open, the server's links and sign-in tickets are unavailable until a
heartbeat carries a good one. The same rule decides the approval screen's flag for `server.endpoint` in 4.1.

**Messages.** Server-supplied text goes into an email header only Q-encoded (`mime.QEncoding`) after the text
rule has removed CR and LF, and into webhook, Discord, Telegram and ntfy bodies only as a JSON string value or
the channel's own escaping.

### 5.4 The fleet fields (hub link only)

What a hub needs to know what each server needs (patches, certificates, fixes) and who failed to sign in. They are
request fields, so a hub that does not know them drops them (5.3 step 2) and nothing else changes; they came in
Just Dashboard 0.9.1, and a hub that wants them reads their absence from an older server as "not reported". The
dashboard sends them through the hub link's own `HeartbeatExtra`, never through `accountlink.Snapshot` (section 5).

Each field is read off the heartbeat's path: a heartbeat carries the last reading, and starts the next one in the
background when that reading is older than the field's interval. A field that has not been read yet, or whose last
reading failed, is absent, which says "not known", exactly as an absent snapshot section does. A failed reading is
tried again after 2 minutes. An empty list says "none".

| Key | Read from | Read every | Scope |
| --- | --- | --- | --- |
| `os.updates` | The Packages page's check (`updates.Service.Check`), which reads the package database already on disk and never refreshes it. Absent on a host with no package manager the dashboard reads, and when the listing failed | 6 hours | observe |
| `signins` | The audit log, over the last 24 hours (below) | 1 minute | observe |
| `certificates` | The Certificates page's inventory (`proxysvc.CertificateInventory`): certbot's, imported, the local CA's and the Docker ingress's. One that could not be read is left out | 10 minutes | operate |
| `imageScans` | The latest finished scan of each live release (`deploy.LiveImageScans`): every environment that scans, without previews and archived ones. A release not yet scanned, or whose scan failed, is left out | 5 minutes | operate |

**Sign-in counts.** A success is a completed sign-in. `auth.login` is written as soon as the password is right, even
while a code is still owed, so `auth.login` and `auth.passkey.login` count only when their entry says nothing was
owed (`needsTotp` and `needsEnrollment` false or absent); the code that completes one that owed a code counts as its
own successful `auth.2fa.verify`. One that had to enrol an authenticator first completes with `auth.2fa.enable`, which
is not counted: the same entry is written when a signed-in person adds an authenticator in Settings. A successful
`hub.signin` counts. A failure is an `auth.login`, `auth.2fa.verify` or
`auth.passkey.login` that was refused, a locked account included. A refused `hub.signin` is not counted: the hub
refused it, or knows of it from the ticket it signed. `lastFailureAt` is the newest failure of the last 30 days, which
can be outside the 24 hours the counts cover. No account, address or device is ever sent (Decision D6 of the hub's
plan: counts only).

**Image scan counts.** `critical` and `high` count only the findings the owner can act on: an upgrade of the
application's own package, or a rebuild that picks up a fixed base, as the deployment's own page counts them
(`ImageScan.Actionable`). A base image's findings that nobody has published a fix for, and a development tool's, are
not counted: they are most of a scanner's total and none of them is work for anyone.

## 6. The heartbeat reply: fleet, notices, sign-in users

These are what make a linked dashboard hub-aware: the server switcher, Servers in Ctrl K, the notice card and
the sign-in opt-in. The browser never talks to the hub; the dashboard's backend serves its cached copy.

**Decoding.** The reply object is decoded strictly at the top level (2.1): an unknown top-level field, a missing
`ok`, `heartbeatSeconds`, `pendingCommands`, `fleet` or `notices`, a `fleet` or `notices` that is not an array,
or a `signIn` that is not an object holding exactly an array `users`, fails the heartbeat. Each element of
`fleet`, `notices` and `signIn.users` is then decoded on its own (in Go: the array as `[]json.RawMessage`, then
each element strictly into its type) and checked against its rules. An element that fails, by a wrong type, an
unknown or missing field, or a rule, is dropped and the rest are kept, because these lists are for display and
one server's bad value must not stop every other server's heartbeat. Elements past a list's maximum are
dropped.

**Shown as the hub's.** Everything in these lists is the hub's text. The dashboard shows it as plain text
attributed to the hub (8.10), never as its own prompt.

### 6.1 `fleet`

At most 1,000 entries. Every server linked to the hub and not removed, including the one receiving the reply. A
server the hub has paused for its plan is listed like any other.

| Field | Type | Rule |
| --- | --- | --- |
| `serverId` | string | The hub's id for that server, `^[0-9A-Za-z][0-9A-Za-z-]{7,63}$` |
| `name` | string | The text rule of 5.3 (no Unicode Cc, Cf, Zl or Zp character), 1–64 characters. The name the hub shows |
| `endpoint` | string, optional | The server's last reported `access.endpoint`. Left out when that server is reached by an SSH tunnel or has not reported one |
| `state` | string | `online`, `late`, `offline` or `updating` (below) |
| `version` | string | On the `self` entry, the server's last reported `server.version`, or `""` before its first heartbeat. On every other entry always `""`: a dashboard does not need other servers' versions, and a rogue linked server should not learn them. At most 32 characters |
| `self` | bool | `true` on exactly one entry: the server receiving the reply |
| `lastSeenAt` | int, optional | Unix seconds of that server's last heartbeat |

**States.** With `h` the server's `heartbeatSeconds` and `age` the time since its last heartbeat:

| State | When |
| --- | --- |
| `online` | `age` is at most `max(45, 3h)` seconds |
| `late` | `age` is over that, up to `max(90, 6h)` seconds |
| `offline` | `age` is over `max(90, 6h)` seconds, or it has never sent one |
| `updating` | Its last snapshot had `server.updateRun.status` of `pending` or `running`, or the hub delivered a `dashboard.update.install` to it that has no result yet. `updating` stands in for `late` and `offline` for up to 10 minutes from the start of the update |

With the default 15 seconds, `late` starts at 45 s and `offline` at 90 s. A server whose plan pauses it on the
hub keeps its real state here: dashboards never learn that plans exist.

**Endpoint rule on the dashboard.** An `endpoint` must be an `https` origin with no path, query or fragment,
at most 255 characters, whose host is one label under the hub URL's MagicDNS suffix. When the hub URL is the
test origin, an endpoint passes if it is a loopback `http` or `https` origin (`localhost`, `127.0.0.0/8` or
`[::1]`), or if it passes the rule just given with this server's own MagicDNS suffix when that can be read.
Nothing else passes. An endpoint that fails is removed from its entry; the entry stays, without a link.

**What the hub shares.** By default `fleet` lists every live server, so the switcher works on every dashboard.
The hub's owner can turn off "Share the server list with linked servers"; then `fleet` holds only the `self`
entry, and `notices` hold only notices about the receiving server or the hub itself, never one that names
another server.

**Size.** The hub keeps the encoded reply at most 240 KiB. It orders `fleet` with `self` first and the rest by
name, and while the reply is too large it removes `fleet` entries from the end, never `self`. Only if `fleet`
then holds `self` alone and the reply is still too large does it remove notices from the end.

Just Dashboard through 0.9.22 keeps at most 500 entries. Hubs supporting 1,000 entries include a
`fleet-directory` notice if the shared list exceeds the receiving Dashboard's limit or the reply has to
drop servers to fit. The notice counts towards the 20-notice limit and points to the Hub's `/servers/`
page when the Hub's URL is available. The usual access checks and same-origin rule apply.

### 6.2 `notices`

At most 20 entries, newest first. Short messages the hub wants every linked dashboard to show, such as an
update ready on some servers or a server offline.

| Field | Type | Rule |
| --- | --- | --- |
| `id` | string | `^[0-9A-Za-z][0-9A-Za-z._:-]{0,63}$`. Stable while the notice stands, so a dashboard can hide one a person dismissed |
| `level` | string | `info`, `warning` or `critical` |
| `title` | string | 1–120 characters, plain text |
| `body` | string | 0–1000 characters, plain text. The dashboard renders it as text, never as markup |
| `href` | string, optional | An absolute URL on the stored hub URL's origin: the same scheme, host and port, compared as in 2.2 step 3, at most 512 characters. With an `https` hub URL that means `https`; at the test origin it is the test origin's own scheme. Anything else is removed from the notice |
| `at` | int | Unix seconds the notice was raised |

A notice disappears from the dashboard when a later reply no longer carries it. The dashboard shows a notice
under the hub's name, and an `href` as a link that names its host (8.10).

### 6.3 `signIn` in the reply

Present only when the hub offers hub sign-in (its own setting is on). Absent means the hub does not offer it.

```json
{ "signIn": { "users": ["owner"] } }
```

`users` lists the hub user names a dashboard account may choose to let sign it in: at most 50, each
`^[a-z0-9][a-z0-9._-]{0,63}$`. Section 9 uses it.

A hub user name names one person for the hub's whole life: once a name has been used by a hub user, the hub
never gives it to any other hub user, after a rename or a deletion included (architecture 18.2). On the
dashboard, a grant whose `hubUser` the latest reply's `users` does not list, or every grant when the latest reply
carries no `signIn`, ends (9.3). So a rename ends the grants that name the old name, on every server, at its
next heartbeat.

## 7. Commands

### 7.1 Kinds

The account link's nine kinds, unchanged. On protocol 1 anything else is refused; protocol 2 adds the hub
link's own kinds (7.6), which the account link refuses as it refuses any kind it does not run.

| Kind | `args` | Scope | On the dashboard |
| --- | --- | --- | --- |
| `snapshot.now` | `{}` | observe | Send a heartbeat now |
| `container.start` | `{"container": name}` | operate | The container page's start |
| `container.stop` | `{"container": name}` | operate | Its stop. Spends the destructive budget |
| `container.restart` | `{"container": name}` | operate | Its restart. Spends the destructive budget |
| `stack.restart` | `{"name": stack}` | operate | The stack page's restart. Spends the destructive budget |
| `backup.run` | `{"jobId": int}` | operate | Backups' Run now. Reported when the run has started. The run's trigger is recorded as `hub_link`, not `manual` |
| `dashboard.update.install` | `{"version": "0.8.6"}` | maintain | The self-update install. Spends the destructive budget. `refused` with `version_moved` in the error if that version is no longer the newest |
| `dashboard.update.policy` | `{"auto": "off" \| "patch" \| "all", "window": {"start": "03:00", "end": "05:00"}}` | maintain | Stored in `settings['hub.link.update-policy']` and evaluated every minute by the dashboard itself |
| `dashboard.restart` | `{"rebuild": false}` | maintain | Restart the dashboard's own stack. Spends the destructive budget |

**Values.** A container or stack name matches `^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`. `jobId` is an integer from 1
to 2^53 − 1. `version` matches `^[0-9]+(\.[0-9]+){1,2}$`. Window times match `^([01][0-9]|2[0-3]):[0-5][0-9]$`
in the server's local time; an end earlier than the start runs past midnight, the end is exclusive, and equal
times are refused unless `auto` is `off`. Each kind takes exactly the keys shown: no extra key and no missing
key.

**Scopes nest.** `operate` includes `observe`. `maintain` includes both.

**The dashboard's own containers.** `container.*` on any container of the dashboard's own Compose project, and
`stack.restart` on that project or another stack in the same directory, are refused with "… is one of the
dashboard's own containers; restart the dashboard itself with dashboard.restart, which needs the maintain
scope". The snapshot leaves those rows out of its lists, so the hub is not shown a row it would be refused on.

**Protocol 2's kinds.** Each is defined, with its arguments, its `data` and its job, by the pull request that
adds it. The table links each kind to its own section. Until a build registers
a kind it is refused at step 10 like any unknown kind, and its capability is not offered (7.5).

| Kind | Capability | Scope | Long | Defined in |
| --- | --- | --- | --- | --- |
| `script.run` | `script.run` | maintain | yes | 7.13 |
| `packages.upgrade`, `host.reboot` | `packages`, `reboot` | maintain | yes | 7.9.1 |
| `ssh.key.add`, `ssh.key.remove` | `ssh.keys` | maintain | no | 7.9.2 |
| `backup.peer.offer`, `backup.peer.accept`, `backup.peer.connect`, `backup.peer.remove` | `backups.partner` | maintain | no | 7.9.3 |
| `logs.drain.set`, `logs.drain.remove` | `logs.drain` | operate | no | 7.12 |
| `backup.verify` | `backups.verify` | operate | yes | 7.9.4 |
| `site.check` | `site.check` | operate | no | 7.11 |
| `project.export`, `project.import`, `project.stop`, `project.start`, `backup.key.recipient` | `apps.transfer` | operate (`project.export`) or maintain | no | 7.10.1 to 7.10.3, 7.10.6 |
| `backup.key.seal`, `project.restore` | `apps.transfer` | maintain | `project.restore` | 7.10.6, 7.10.7 |
| `project.inventory` | `apps.transfer` | maintain | no | 7.10.7, verified recovery only |
| `blueprint.list`, `blueprint.get`, `deploy.blueprint` | `apps.deploy` | operate (list, get) or maintain | no | 7.10.4, 7.10.5 |

### 7.2 What the dashboard checks, in order

This is `Service.verify`, unchanged. The first failure is a `refused` result with the reason.

1. `id` is a ULID.
2. `kind` is 1–64 characters.
3. `kid` names a pinned hub key that is not past its `notAfter`.
4. `signature` is base64 of 64 bytes.
5. `args` decode in the value set of 3.3.
6. The signature verifies over this server's own `serverId`, `id`, `kind`, the hash of canonical `args` and
   `expiresAt`.
7. `expiresAt` is in the future.
8. `expiresAt` is at most one hour from now.
9. `id` has not been seen before. The record is written here, in `hub_link_commands`, before anything runs.
10. `kind` is one of section 7.1, or one of this link's own kinds of protocol 2 (7.6).
11. The scope held now includes the kind's scope.
11a. For a kind of protocol 2: its capability is on (7.5). Read for each command, so turning one off takes
    effect for the next.
12. `args` have exactly the kind's keys and values.

A command that fails before step 9 is not recorded, so a forged command cannot use up a real command's id. It
is still reported to the hub, which is waiting for a result. A second delivery of an id that is recorded is
audited and nothing else: it neither changes the record nor reports under that id.

After verification the command runs through the same `Host` methods the dashboard's own pages call, under a
10-minute limit. The destructive budget is spent under the key `hub:<hub name>`, separately from people and
from the account link. When it is exhausted the result is `failed` with "too many destructive actions".

### 7.3 Results

`succeeded` with the service's own message as `output`, `failed` with the error, or `refused` with the reason.
Output is cut at 8 KiB and errors at 1000 characters. Compose output never leaves the machine, because it can
carry values from a stack's environment. A refusal reads like:

```json
{ "status": "refused", "startedAt": 1761350400, "finishedAt": 1761350400,
  "error": "dashboard.update.install needs scope maintain; this server is linked at observe" }
```

After each result the dashboard sends a heartbeat, so the hub sees the effect.

#### 7.3.1 Data (protocol 2)

A result of a kind of protocol 2 may carry `data`, an object typed per kind:

```json
{ "status": "succeeded", "startedAt": 1764850000, "finishedAt": 1764850001,
  "output": "Restore test started", "data": { "job": true } }
```

| Rule | |
| --- | --- |
| `data` | Optional. A JSON object; omitted when the kind answers nothing. The hub validates it field by field, as it does a heartbeat (5.3), and drops what fails |
| Values | Strings, integers from −(2^53 − 1) to 2^53 − 1, booleans, objects and arrays, nested at most 8 deep. No floats and no null: an absent key says "not known" |
| Size | At most 8 KiB encoded, or 48 KiB for a kind that says it needs it (`project.export`, `blueprint.list` and `blueprint.get`, 7.10). The whole result body stays under 60 KiB: an `output` that would push it over is halved, and a `data` that still would makes the result `failed` with `data.reason` `too_large` |
| Not sent | A kind of 7.1 never carries `data`, nor does a refusal at steps 1 to 11 of 7.2. A kind whose answer breaks a rule here is `failed` with `too_large`, so a dashboard never sends what the hub would drop |
| Secrets | Never. What may travel is public: public keys, host keys, fingerprints, tailnet addresses, user names, counts. Each kind's section says what its `data` holds |

#### 7.3.2 Reasons (protocol 2)

A `refused` or `failed` result of a kind of protocol 2 carries `data.reason`, one word, beside the sentence in
`error`. The hub shows the sentence and acts on the word. The list is closed: a word outside it is never sent,
and a hub that reads one treats the result as it would with no word.

| `data.reason` | When |
| --- | --- |
| `capability_off` | Step 11a: the kind's capability is off. `error` is "`<kind>` is turned off on this server; turn on "<the switch's words>" in Settings, Hub" |
| `not_supported` | This host cannot do it |
| `not_found` | The thing named does not exist |
| `busy` | The same kind of work is already running here (7.7) |
| `invalid` | Step 12, or an argument that passed the shape rules and is still not usable |
| `unsafe` | Doing it would lock people out or lose data |
| `too_large` | The answer does not fit in `data` (7.3.1) |
| `budget` | The destructive budget is spent ("too many destructive actions; try again shortly") |

A refusal at steps 1 to 11 carries no word: it is protocol 1's, sent before the dashboard knows the kind is one
of its own and allowed.

#### 7.3.3 The result outbox (both links)

A result must not be lost: a kind of protocol 2 can answer with a key or an address the hub needs, and
`dashboard.restart` used to have a window between finishing and reporting in which a restart lost its success.
So every result recorded at step 9 or later, of every kind and on both links, is stored as JSON in its command's
row (`result`), in the same write that finishes the row, beside the link it came on (`server_id`). The outbox
sends the rows whose result the peer has not taken, oldest first, at once and then on the heartbeat's backoff,
until the peer answers `204` or `404 unknown_command`, which it records (`reported_at`). One result never holds
back the ones after it for long:

- **Refused for what it is.** A result the peer answers with a 4xx about the result rather than the exchange (any
  4xx with a `code` but `401`, `404` other than `unknown_command`, `408`, `410`, `429` and `400
  unsupported_protocol`; `400 bad_request` and `413 too_large` among them, and a `413` with no code too) is set
  aside: logged, never sent again and never counted as taken (`reported_at` `-1`), and the results after it still
  go. 4.7 says such a request is not retried until something changes, and a stored result never does. A `401`
  (the signature, the clock, the server id), a `404` without `unknown_command` (no such route), a `408`, a `429`,
  a `400 unsupported_protocol` (the header every result carries) or a 4xx with no `code` (not the peer's own
  answer: a proxy, firewall or gateway in front of it) is about the exchange and would fail every result alike,
  so the result stays owed; `410` ends the link (8.9).
- **Failing for a reason that may pass** (a 5xx, `401`, `404 not_found`, `408`, `429`, `400
  unsupported_protocol`, a 4xx with no code, no answer). The result stops
  the round, so the order holds, and the attempt is counted (`report_tries`). Once a result has failed **10**
  attempts (about eight and a half minutes on the backoff) it stops holding the round: each round still tries it,
  then sends the results after it, until the peer takes it or its row is pruned. From then on a peer can receive
  a later result before an earlier one.

It runs while a link is stored, across restarts, for as long as the
row is kept (7 days), and sends a result only on the link it came on: after an unlink and a new link, an old
result is never sent to the new peer. Rows written before the outbox existed have no result and are never sent. If
the write that finishes a row fails, the result is not stored and so not the outbox's: it is sent at once as a
refusal before step 9 is (up to 3 attempts).

A peer must therefore accept a result that arrives late, or twice after a `204` it sent was lost: the second is
`404 unknown_command`, which ends it. A long kind that must not act before its result is in (`host.reboot`) asks
the outbox whether its result was taken (`ResultSent`).

### 7.4 Protocol 2: negotiation

A dashboard that speaks protocol 2 sends in every heartbeat, at every scope:

```json
"protocolVersions": [1, 2]
```

An array of 1 to 8 integers from 1 to 255, ascending, no repeats. Anything else is dropped, and the server reads
as version 1. Absent means version 1 only. The hub remembers the highest version both sides speak from the
server's last heartbeat, and sends a kind of protocol 2 only when that is 2 or more and the kind's capability is in
the same heartbeat's `capabilities` (7.5). A dashboard still verifies every command by itself: a kind of protocol 2
that reaches a dashboard which does not run it is refused at step 10, as any unknown kind is.

For a page that needs a kind, the hub says which of these holds for a server, most basic first, and offers the
feature on the others: it does not list protocol 2 ("Needs Just Dashboard 0.9.2"); its link's scope is below the
kind's; the capability is not listed ("Turned off on this server", with the switch's words and a link to that
server's Settings, Hub page); or it already answered `not_supported`, remembered until its version or its
capabilities change.

### 7.5 Capabilities

Protocol 1 promised that a hub never touches Linux users, keys, backup destinations or the host's packages.
Protocol 2 lets a hub ask for exactly those things, so each is **off on every dashboard until a person turns it on
there**. The switches are on Dashboard settings → Hub, changed only by an administrator in a session of the dashboard's own
(`PUT /dashboard/hub/capabilities/{name}`, 8.2): never an API key, never a hub sign-in session, and never the
assistant. Each switch carries an honest sentence: what someone who took over the hub could do with it on.

| Capability | The switch says | Someone who took over the hub could |
| --- | --- | --- |
| `script.run` | Run scripts approved on this server | Repeat any locally approved script revision at maintain scope |
| `packages` | Install system updates on this server | Upgrade the server at a time the owner did not choose |
| `reboot` | Reboot this server | Reboot it at any moment |
| `ssh.keys` | Add and remove SSH keys of this server's users | Add a key of its own to an account, root included: **a shell on the server**. The strongest of these, and its switch says so |
| `site.check` | Check public sites for the hub | Open public pages from this network and learn their status, response time, certificate expiry and whether they contain a word (7.11) |
| `backups.partner` | Keep this server's backups on another server, and keep another server's here | Point a copy of a job at another machine on the tailnet. The copy is encrypted with a key that never leaves the server, so it gets ciphertext on a machine already inside the owner's network |
| `backups.verify` | Test that backups restore | Start a restore test, which takes disk and time |
| `apps.transfer` | Copy or move apps between this server and others | Stop and start an app. Import an app's definition here, which runs the images the definition names, chosen by the hub. Have this server's archive key handed, encrypted, to a server it already sends its backups to, over their own link: with `backups.partner` also on and a machine of its own on the tailnet, this server's backups, readable. Restore an app here from the backups this server keeps for another, which starts it. Which app's data a restore takes is the hub's word (the template names it) and the app it runs in is the hub's choice of image, so with the switch on at both ends, any volume that one server backs up to the other can be restored on the other into a container of the hub's choosing |
| `logs.drain` | Send this server's deployment logs to the hub | Collect output and HTTP request records for every deployment, including any secrets applications log |
| `apps.deploy` | Deploy apps from the catalogue | Start any app of the catalogue this dashboard carries |

The table is closed and its words are the code's (`hublink/capabilities.go`); the switch's words are what a
`capability_off` refusal quotes. A capability is **offered** (in the status, on the page, and accepted by the
route) only when a kind this build registers names it, so a build with none shows nothing. Each kind needs both its
scope (step 11) and its capability (step 11a).

The dashboard reports the capabilities that are offered and on, in every heartbeat at every scope:

```json
"capabilities": ["backups.verify", "packages", "reboot"]
```

An array of at most 16 strings matching `^[a-z][a-z0-9.]{0,31}$`, sorted, no repeats; `[]` with none. A hub drops
an element that fails and ignores a name it does not know. Absent or empty, none is on.

Turning one on or off is audited `hub.capability.on` or `hub.capability.off` with the name as the target, takes
effect for the next command, and asks for a heartbeat at once. It never undoes what was done while it was on:
keys stay, partner jobs stay, and the page says so. **Unlinking turns every capability off**: the state is kept
in `settings['hub.link.capabilities']` (who turned each on, and when), deleted in the transaction that ends the
link, whether a person disconnected or the hub removed the server. The state also names the link it was turned
on for, and counts only while that link is the one stored, so a switch can never carry over to another hub.

### 7.6 The kind set of each link

The kinds of 7.1 are the engine's and run on both links. A kind of protocol 2 is the hub link's alone: the hub
link's build assembles them from its features (`hublink/kinds.go`, `registry`) and hands them to the engine in its
options; the account link is given none, so a command of protocol 2 that just-dashboard.com signs, however
correctly, is refused at step 10 with "the kind "…" is not one this dashboard runs" and audited
`account.command.invalid`. The default audit action is `hub.command.<kind>`, with the kind's own target
and the exceptions in 8.7. Each kind runs under the 10-minute limit of 7.2, as `hub:<hub name>`, and spends the destructive budget under
that key where its section says so; a spent budget is `failed` with `budget`.

### 7.7 Jobs

A command runs under a 10-minute limit, and its result must reach the hub soon after `expiresAt`. A package
upgrade, a reboot or a restore test can take longer, and a reboot ends the process that would report it. So a
**long kind** answers in two parts:

1. **The command result**, as soon as the work has started: `succeeded` with `data` `{"job": true}`. If it
   cannot start, the result is `refused` or `failed` as usual, and there is no job.
2. **The job**, in the heartbeat's `jobs` key (7.8.3) from the next heartbeat on: `running`, then `succeeded`
   or `failed` with its own `data`.

The job's id is its command's id. Jobs are stored on disk (`hub_link_jobs`, 8.5), so one survives a restart of
the dashboard and a reboot of the host. At start, before the first heartbeat, a job still `running` is settled
by its kind if the kind can (a reboot that came back up is its success; an upgrade that goes on is re-attached),
and otherwise `failed` with "the dashboard restarted while this ran". Each change of phase and the end ask for a
heartbeat at once. One job of a kind runs at a time on a dashboard: a second command of that kind while one runs
is `refused` with `busy`. A finished job is listed for 24 hours, or until 20 newer ones push it out; a running job is
always listed, whatever finished after it started. A job is kept
across an unlink but listed only to the link it came on.

The hub treats a long kind's job as failed when the server has been connected for 10 minutes without listing a
job for a command whose result said `job: true`, and as timed out per kind.

### 7.8 The heartbeat keys of protocol 2

They are the hub link's own top-level keys, beside the fleet fields (5.4), and never in the snapshot, which the
account link also sends. They are request fields, so a hub that does not know them drops them. A key that could
not be read is absent ("not known"); an empty list says "none".

| Key | Scope | Sent | Section |
| --- | --- | --- | --- |
| `protocolVersions` | every | Always | 7.4 |
| `capabilities` | every | Always | 7.5 |
| `approvedScripts` | maintain | While `script.run` is on | 7.13 |
| `jobs` | every | Always; `[]` with none | 7.8.3 |
| `backupJobs` | operate | Always; `[]` with none | 7.8.2 |
| `backupPeers` | operate | While `backups.partner` is on | 7.8.4 |
| `logDrain` | operate | While `logs.drain` is on | 7.12 |
| `ssh` | maintain | While `ssh.keys` is on, on a host with an SSH server | 7.8.5 |
| `apps` | operate | While `apps.transfer` or `apps.deploy` is on | 7.8.6 |

#### 7.8.1 The shared budget

`jobs`, `backupJobs`, `backupPeers` and `ssh` together stay under 16 KiB, measured as the sum of their encoded
values. While they are over it, the longest in bytes that can still be cut is halved: a list keeps its first half
(each is in order of what matters most), `jobs` keeps every running job and the newer half of the finished
ones, and `backupJobs` gives up its jobs without a `peer` first, from the end, and a partner's job only when
nothing else is left. What was cut is said by a count in a key of its own, sent only when something was: `jobsMore`,
`backupJobsMore`, `backupPeersMore` (an integer, 1 or more). `ssh` counts its own cut in `ssh.more`. The other keys
of protocol 2 are never cut by it: `apps` is held to 8 KiB of its own (7.8.6). Like the fleet fields they come
out of the snapshot's room (5.2).

**A count above 0 says the list is not whole.** A hub must not read an entry that is missing from a list as a
thing that is gone while that list's count is sent: a job absent from `backupJobs` with `backupJobsMore` 3 may be
one of the three.

#### 7.8.2 `backupJobs`

What the hub needs of each backup job beyond the snapshot's `backups.list[]`, which both links share and which
stays as it is. Same jobs, in the same order, joined by `id`. Sent from operate up.

```json
"backupJobs": [
  { "id": 3, "target": "sftp", "encrypted": true, "recovery": true, "bytes": 5368709120,
    "verifiedAt": 1764800000, "verified": "passed" }
]
```

| Field | Rule | Meaning |
| --- | --- | --- |
| `[]` | At most 100. An element that fails a rule is dropped. Jobs past 100 are cut as the budget cuts (7.8.1: those without a `peer` first) and counted in `backupJobsMore` | |
| `id` | Integer, 1 to 2^53 − 1 | The job's id, as in `backups.list[].id` |
| `target` | `local`, `s3`, `b2`, `sftp` or `rclone` | Where it writes |
| `encrypted` | Boolean | Its archives are encrypted with this server's archive key |
| `recovery` | Boolean | It has a recovery plan, so `backup.verify` can test it |
| `peer` | Optional. A server id (`^[0-9A-Za-z][0-9A-Za-z-]{7,63}$`) | Set on a job `backup.peer.connect` made: the keeper it writes to (7.9) |
| `sourceJobId` | Optional, only with `peer`. Integer, 1 to 2^53 − 1 | The job this one copies |
| `bytes` | Optional. Integer, 0 to 2^53 − 1 | The size of its newest successful run |
| `verifiedAt` | Optional, only with `verified`. Integer, 1 to 2^53 − 1 | Unix seconds its newest finished restore test ended |
| `verified` | Optional, only with `verifiedAt`. `passed`, `failed` or `couldNotRun` | How that test went. `couldNotRun` is a test that ended with no verdict on the backup: it stopped for want of room in staging, Docker stopped answering during its check or its clean-up, or a restart cut it short (7.9.4). One whose clean-up failed otherwise reads as `failed`; one still running is not an answer yet. A hub that does not know a word drops `verified` and `verifiedAt` together and keeps the job |

An optional field that breaks its rule is dropped and the element kept. A job imported from another server is
another server's record and is never listed, as in `backups.list[]`.

#### 7.8.3 `jobs`

```json
"jobs": [
  { "commandId": "01JB0000000000000000000043", "kind": "backup.verify", "state": "running",
    "startedAt": 1761350340, "phase": "restoring" },
  { "commandId": "01JB0000000000000000000042", "kind": "packages.upgrade", "state": "succeeded",
    "startedAt": 1761346800, "finishedAt": 1761347220, "data": { "rebootRequired": true, "upgraded": 14 } }
]
```

| Field | Rule | Meaning |
| --- | --- | --- |
| `[]` | At most 20, newest first. An element that fails a rule is dropped | Jobs running now, and those finished in the last 24 hours. The running ones are chosen first, so a newer job that has finished never pushes out one still running |
| `commandId` | A ULID | The command that started it |
| `kind` | `^[a-z][a-z0-9.]{0,63}$`, one of the long kinds | |
| `state` | `running`, `succeeded` or `failed` | |
| `startedAt` | Integer, 1 to 2^53 − 1 | Unix seconds |
| `finishedAt` | Required unless `running`, where it is absent. Integer, 1 to 2^53 − 1 | Unix seconds |
| `phase` | Optional, only while `running`. Text rule (5.3), 1–64 characters | A word for where it is: `downloading`, `installing`, `restoring`, `checking`, `rebooting` |
| `error` | Optional. Text rule, 1–1000 characters | Why it failed |
| `data` | Optional. An object, at most 1 KiB, the values of 7.3.1, typed per kind | Its result. A failed job may carry `data.reason` (7.3.2) |

#### 7.8.4 `backupPeers`

What this server keeps for others, as a keeper (7.9.3). What it sends to others is in `backupJobs` (`peer`).
Sent from operate up, only while `backups.partner` is on.

```json
"backupPeers": [
  { "sender": "5b1f9a20-0000-4000-8000-000000000001", "user": "jdpeer-5b1f9a20", "bytes": 16106127360,
    "files": 42, "lastWriteAt": 1764849000 }
]
```

| Field | Rule | Meaning |
| --- | --- | --- |
| `[]` | At most 20. An element that fails a rule is dropped. Senders past 20, the newest pairings, are cut as the budget cuts and counted in `backupPeersMore` | One per sender `backup.peer.accept` made an account for, oldest pairing first |
| `sender` | A server id | The server whose backups these are, as the hub named it |
| `user` | `^[a-z_][a-z0-9_-]{0,31}$` | The account it writes as |
| `bytes` | Integer, 0 to 2^53 − 1 | What its folder holds |
| `files` | Integer, 0 to 2^53 − 1 | Regular files in it |
| `lastWriteAt` | Optional. Integer, 1 to 2^53 − 1 | Unix seconds of the newest file; absent for an empty folder |
| `partial` | Optional. `true` | The walk stopped at its bound (100,000 entries or 30 seconds a folder): `bytes` and `files` are at least these |
| `paused` | Optional. Text rule, 1–300 characters | Present while the keeper's disk floor (7.9.3) has paused every partner's writes: why, and when they resume, in words |

The dashboard walks the folders at most every 10 minutes, in the background and never on the heartbeat's path,
following no link and opening nothing outside the folder (an `os.Root`). It reads each directory 256 entries at a
time and stops a folder at 100,000 entries or 30 seconds, so a sender's millions of files cost neither memory nor
time; that folder's entry then carries `partial`. Until the first walk has finished the key is absent ("not known"), not `[]`.

#### 7.8.5 `ssh`

Which keys each account a person signs in to accepts, by fingerprint, so the hub can say truthfully where a key is
(7.9.2). Fingerprints and user names only: never a key's text, comment or options. Sent at maintain while `ssh.keys`
is on. Absent while it is off, on a host with no SSH server, before the first reading and after one that failed:
the hub reads that as "not known".

```json
"ssh": {
  "users": [
    { "name": "root", "keys": ["SHA256:2HS8bJpYBy7bDfWIQN304coFKT0s6CVPABFLYq+IX5E"] },
    { "name": "deploy", "keys": [] }
  ],
  "more": 0
}
```

| Field | Rule | Meaning |
| --- | --- | --- |
| `users` | At most 20. An element that fails a rule is dropped | `root` first, then by name every account that is not a system account (a UID of 1000 or more, other than 65534) and has a login shell (not `nologin` or `false`), never one of the dashboard's own (7.9.2). An account whose keys cannot be read, whose home is missing or not its own (7.9.2), or whose name breaks the rule below (some systems' `useradd` takes `first.last`), is left out rather than listed as having none, and counted in `more` |
| `users[].name` | `^[a-z_][a-z0-9_-]{0,31}$` | |
| `users[].keys` | At most 50 strings matching `^SHA256:[A-Za-z0-9+/]{43}$`; one that fails is dropped | The fingerprints of the keys in its `~/.ssh/authorized_keys`, the file the Users page writes, in file order, each once, as `ssh-keygen -lf` prints them; `[]` for none. A key in another file sshd reads (`authorized_keys2`, an `AuthorizedKeysFile` elsewhere) or from an `AuthorizedKeysCommand` is not listed: the hub can neither add to those nor remove from them |
| `more` | Integer, 0 to 2^53 − 1. Required: without it the key is dropped | What was left out: one for each account left out to fit, because its keys could not be read, because its home is missing or not its own or because its name breaks the rule, and one for each key left out of an account that is listed. Above 0, the list is not every account: a hub still asks for one it does not see |

**Reading.** Off the heartbeat's path: a heartbeat sends the last reading and, once that is a minute old (two
minutes after one that failed), starts the next in the background. `ssh.key.add` and `ssh.key.remove` read it again
before their result, whatever the outcome, and a reading still under way from before is then dropped as older; the
heartbeat that follows every result (7.3) carries it.

**Cutting.** Past 20 accounts, or 50 keys of one account, the rest is counted in `more`. In the shared budget
(7.8.1) whole accounts go before any key: each cut takes the last half of the accounts, so `root` stays longest,
and only when one account is left, the last half of its keys. A key cut from a listed account reads to the hub as
"not there"; an account cut reads as "not known", and with `more` above 0 the hub sends a command for an account it
does not see and relies on `not_found`.

#### 7.8.6 `apps`

The projects of the Deploy page as a hub lists them, with what it may do with each: copy it, move it with its
data, or open the catalogue. Built in `hublink/apps_key.go` (the key) and `api/hub_apps_key.go` (the facts). Sent
at operate while `apps.transfer` or `apps.deploy` is on; `catalogue` only while `apps.deploy` is.

```json
"apps": {
  "list": [
    { "name": "shop",
      "environments": [ { "name": "Production", "kind": "production", "state": "live" },
                        { "name": "Staging", "kind": "staging", "state": "stopped" } ],
      "copy": "ok", "data": "linked", "jobs": [3, 5], "domains": ["shop.example.com"] }
  ],
  "more": 0,
  "catalogue": "4f2ee130c2d79678"
}
```

| Field | Rule | Meaning |
| --- | --- | --- |
| `list` | At most 100, by project name. Always present | Every project that is not archived |
| `list[].name` | A project's name (7.10) | The `project` of 7.10's kinds |
| `list[].environments` | At most 8, production first. Always present, `[]` for none | The project's environments that are not previews |
| `…environments[].name` | The text rule, 1–64 characters | The `environment` of `project.export` |
| `…environments[].kind` | `production` or `staging` | Every environment that is not production is `staging` |
| `…environments[].state` | `live`, `stopped` or `none` | `live`: its live release runs (or sleeps until a request wakes it). `stopped`: its runtime was stopped. `none`: it has no live release |
| `list[].copy` | `ok`, `no_release`, `source`, `settings` or `too_large` | What `project.export` of the first production environment would answer now, worked out by the same code (7.10.1): `ok`; `no_release`, never gone live; `source`, it builds from its source here; `settings`, it uses something a template cannot carry; `too_large`, its template does not fit in 48 KiB |
| `list[].data` | `none`, `volumes` or `linked` | What production keeps, as the deploy backup gate reads its plan. `linked`: it writes to a database connection that is not one of its own containers. `volumes`: volumes or host folders of its own, and also a Compose release whose containers are not there to read, or a plan the gate could not read (never called covered). `none`: nothing |
| `list[].jobs` | Optional. At most 8 integers, 1 to 2^53 − 1 | The backup jobs that each cover every persistent source and every linked database production writes to, by the gate's own test of "covered", among the jobs `backupJobs` lists and `backup.run` takes: an imported job (another server's record) is never one. Absent with `data` `none`, when no job does, and when the volumes are not known. A partner job (7.9.3) is listed when it covers, beside the job it copies |
| `list[].domains` | Optional. At most 4 DNS names in lower case, each at most 253 characters | The hostnames production's release plan answers on, redirects left out, in the plan's order |
| `exactRecovery` | Optional true | Both partner receipt and isolated restore are available on this maintain link (7.10.7) |
| `afterRestore` | Optional ULID | The drill command whose cleanup preceded this complete inventory |
| `afterInventory` | Optional ULID | The source inventory request that preceded this complete reading |
| `incomplete` | Optional true | At least one environment could not be represented in the exact inventory |
| `more` | Integer, 0 to 2^53 − 1. Always present | Projects left out: past 100, cut to fit, one whose facts would fail a rule above, or one that could not be read |
| `catalogue` | Optional. 16 lower-case hex characters | The first 16 hex characters of the SHA-256 of the canonical JSON (3.3: keys sorted, arrays in their order) of the `data` `blueprint.list` would answer now (7.10.4) |

The dashboard never sends what the hub would drop. A list element that would fail a rule is left out and counted
in `more`; an environment, job or domain that would fail is left out alone. So a hub that reads the key by these
rules keeps every element it is sent, and the `catalogue` it works out from the list it keeps is the one reported.

**Size.** The key is at most 8 KiB as sent. Projects are cut from the end of the list, an eighth at a time, and
counted in `more`, until it fits with room for `catalogue` whether or not that is sent. It is not in the shared
budget (7.8.1). A hub drops an `apps` over 8 KiB, or one without `list` or `more`, whole.

**Reading.** Off the heartbeat's path, as `ssh` is (7.8.5): a heartbeat sends the last reading and starts the
next once that is a minute old (two minutes after one that failed). What production's live release gives
(`copy`, `data`, the volumes it writes, `domains`) is worked out once per release and kept until another release
is live; which jobs cover it is read again every time, since a job can change without a release. That costs one
listing of the jobs and of the containers per reading, each job's paths checked once and each volume inspected
once, however many projects and jobs there are. A Compose release whose containers were not found is not kept, so
it is read again. A project that cannot be read (its release or plan unreadable, or a fault while reading it) is
left out and counted in `more`, and the others are still sent; the dashboard's log says so once per reading, by
name. The key is read again at once when a deployment run ends, when a project is made or archived, and after the
kinds of 7.10 that can change it, whatever they answered: `project.import`, `deploy.blueprint`, `project.stop`,
`project.start` and `project.restore` (the others only read, or touch no project). That reading runs in the
background, never holding the command's result or the commands after it, and a heartbeat is asked for when it
lands. One reading runs at a time: a change during one has exactly one more reading follow it, so what a command
changed is in a heartbeat once the reading under way and one more have landed. A reading is given 2 minutes; one
that has not come back after 4 is given up, another may start in its place, and whatever the first answers later
is dropped; a heartbeat the first owed, for the change that started it or for one that waited on it, is asked for
when the other lands. A reading that could not be taken leaves the key out ("not known") rather than sending an
older list as current; a catalogue that could not be read leaves only `catalogue` out.

**What the key cannot say.** `project.restore` restores a single-container app's volumes only (7.10.7). A Compose
app whose production keeps volumes is still listed with `copy` `ok`, `data` `volumes` and the jobs that cover it,
which a hub reads as movable with its data: no value of these three says "it can be copied, but not moved with its
data". `copy` other than `ok` would stop a copy that works, no `jobs` would ask the owner to pair a backup that
exists, and `linked` would name a database it does not use. So the key does not misstate the app to stop a move.
The move of such an app stops at its first step instead: `project.export` with `keepDomain` true refuses what the
restore would refuse of its template (7.10.1), before anything is stopped. A wire change would be needed to say it
in the key. An app listed with `data` `none` is not held to the restore's rule: the hub ends its move in
`project.import`, which takes a Compose template as a copy does.

### 7.9 The kinds of hub 0.6

Defined by the pull requests of issues #664 to #667, each in a subsection of its own here, with its heartbeat key
in 7.8 where it has one. Until then none is registered, and 7.1's table says which is whose.

#### 7.9.1 `packages.upgrade` and `host.reboot`

What the hub's "Patch in turn" sends to one server at a time: upgrade its packages, reboot it if that is waiting,
wait for it to come back, then go to the next. Both are long kinds (7.7) of scope `maintain`, each behind its own
capability, and both spend the destructive budget under `hub:<hub name>`.

| Kind | `args` | Scope | Capability | Long | Spends |
| --- | --- | --- | --- | --- | --- |
| `packages.upgrade` | `{"securityOnly": bool}` | maintain | `packages` | yes | yes |
| `host.reboot` | `{"ifRequired": bool}` | maintain | `reboot` | yes | yes |

Each takes exactly its one key, a boolean; anything else is `refused` with `invalid` at step 12. Audited as
`hub.command.packages.upgrade` (target `every package` or `security updates`) and `hub.command.host.reboot` (target
`now` or `if required`).

**`packages.upgrade`** runs what the Packages page's Upgrade runs: the command `updates.UpgradeCommand` gives,
as the same `updates.apply` job, detached into a unit of the host's systemd, with the hub (`hub:<hub name>`) as
the one who started it, so the Packages page shows it as it shows one a person started. In order:

1. `refused`, `not_supported`: the host has no package manager the dashboard knows; or `securityOnly` is true on
   one that cannot tell a security update from any other (`pacman`, `apk`). An upgrade of every package is still
   done there.
2. `refused`, `busy`: a job that changes packages is already running: an upgrade, the hub's or one a person
   started on the Packages page, or an install or a removal a person started (on the Packages page, or certbot's
   from the Certificates page); or a `host.reboot` job is running, from its command until the host goes down, since the shutdown would cut the
   upgrade off halfway. When the dashboard cannot read whether the hub's own jobs run, the result is `failed`,
   never an upgrade beside one.
3. `failed`: the pending packages could not be listed, or the security-only plan could not be made.
4. `failed`, `budget`: the destructive budget is spent.
5. `succeeded` with `data` `{"job": true}`, and the job runs with `phase` `upgrading`.

The job ends `succeeded` with `data` `{"upgraded": int, "rebootRequired": bool}`, or `failed` with the upgrade's
own error (the last lines of its transcript say more, on the Packages page). `upgraded` counts the packages that
were pending when it started (only the security ones for `securityOnly`) and are no longer pending, or are
pending from another installed version: the packages that changed. `rebootRequired` is read after the upgrade.
Before the job is marked finished the dashboard reads `os.updates` (5.4) again, without waiting for its six
hours, so the heartbeat that first lists the job as finished already carries what is left. Nothing pending is
not a refusal: the job ends with `upgraded` 0.

A restart of the dashboard does not end it: the detached unit carries on, the dashboard takes the job back under
its id when it starts, and the hub's job follows it to its end. On a host whose systemd the dashboard cannot
hand the command to, the upgrade runs under the dashboard's own process, and a restart ends it: the job is then
`failed` with "the dashboard restarted while this ran, and the upgrade did not carry on without it". A reboot of
the host in the middle ends it as well, as the Packages page says. The hub's time limit for the job is 2 hours,
the Packages page's own.

**`host.reboot`** asks the host's systemd to reboot (`systemctl reboot`, run on the host through the dashboard's
host commands with that argv and nothing from the command). In order:

1. `refused`, `not_supported`: the dashboard cannot ask for a reboot here: systemd is not the host's service
   manager as the dashboard sees it (which is also the case for a dashboard container that does not share the
   host's PID namespace), or `systemctl` does not answer.
2. With `ifRequired` true and no reboot waiting now (`os.updates.rebootRequired`, read at that moment):
   `succeeded` with `data` `{"job": false, "rebooted": false}`. Nothing is done and the budget is not spent; the
   same command again answers the same.
3. `refused`, `busy`: a reboot job is already running; or packages are being changed, by the hub's upgrade or by
   an upgrade, install or removal a person started (the jobs of `packages.upgrade`'s step 2). A reboot in the
   middle of one leaves packages half installed, so the hub sends `host.reboot` only after its `packages.upgrade` job has ended.
   When the dashboard cannot read whether the hub's upgrade runs, the result is `failed`, never a reboot under one.
4. `failed`, `budget`: the destructive budget is spent.
5. `succeeded` with `data` `{"job": true}`.

A reboot ends the process that would report it, so the order is fixed:

1. The job is written, `running` with `phase` `rebooting`, before the result.
2. The result `{"job": true}` is reported.
3. Once the dashboard sees that the hub has taken the result, it asks for a heartbeat at once and waits for a
   heartbeat that ended after that moment, which lists the job `running` with `phase` `rebooting` (it waits at
   most 30 seconds for one).
4. At least 5 seconds after it saw the result taken, the reboot is asked for.

A result that cannot be delivered holds the reboot back at most 60 seconds from the job's start: the reboot is
then asked for anyway, and the result outbox (7.3.3) delivers the result after the boot.

While the job runs, the other side holds too: a package change a person starts (the Packages page's upgrade,
install or removal, or certbot's install from the Certificates page) is refused with `409 hub_reboot_pending`,
naming when the hub asked, since the shutdown would cut it off halfway. Once the job has ended, failed or
succeeded, they start again.

The wait is also when the owner can still say no. Right before it asks, the dashboard checks again what it checked
when it took the command, and the job is `failed`, the server staying up, with `data.reason`

- `capability_off` when `reboot` was turned off on the server, or the link ended, in the meantime;
- `busy` when an upgrade, install or removal of packages has begun in the meantime;
- no reason, with "whether packages are being changed could not be read, so the server stays up: …", when the
  dashboard could not read whether one has.

If `systemctl reboot`
fails, the job is `failed` with "the reboot could not be asked for, and the server stays up: …" and the host
stays up. If the dashboard is still running 10 minutes after asking, the job is `failed` with "the server was
asked to reboot … ago and is still up". A host slow to go down (stop jobs that take their time) may still reboot
after that: the first start of the dashboard after such a failure looks at the job once more, and if the host has
come up since the job began (by the rule below) and within an hour of asking (systemd forces a stuck shutdown
after 30 minutes), the job is given its real end, `succeeded` with `data`
`{"bootedAt": int}` and a new `finishedAt`, listed in that start's first heartbeat with no `error`. It looks only
once, so a start in the same boot leaves the job `failed` for good, and a boot more than an hour after asking is
someone else's reboot and is never credited to it. A hub
that has already recorded the failure records the later end, as it does for a job it timed out itself.

After the boot, before its first heartbeat, the dashboard settles the job by whether the host came up since the job
began. It keeps the kernel's name for the boot the job began under (`/proc/sys/kernel/random/boot_id`, a new one
each boot) and compares it with the name now; only on a host that gives no such name does it compare the boot
time (`btime` in `/proc/stat`, unix seconds) with the job's `startedAt`. The boot time is the wall clock less the
uptime, so it moves when the clock is set, as it is on every boot of a host with no battery-backed clock: that is
why the name decides, and why `bootedAt` may be earlier than the job's `startedAt` on such a host until its clock
is right.

- **Booted after the job began**: `succeeded` with `data` `{"bootedAt": int}`, the boot time. The first heartbeat
  lists it, and its `sentAt` is not before the job's `finishedAt`. That first heartbeat carries no `os` (a new
  process has not read the packages yet, so the reboot that is no longer waiting is not reported as waiting);
  the dashboard reads `os.updates` at once and sends another heartbeat with it.
- **Booted before the job began**, so only the dashboard restarted: `failed`, with "the dashboard restarted before
  it asked for the reboot, so the server did not reboot (up since …)", or, when it had asked, "the server was
  asked to reboot but did not: it has been up since …". It is never asked again by itself; the hub may send a
  new command.

The hub's time limit is 15 minutes from the result to a heartbeat that lists the job as finished.

#### 7.9.2 `ssh.key.add` and `ssh.key.remove`

For "SSH keys everywhere" (#665): the owner keeps their public keys in the hub and puts one on every server, or
takes it off everywhere, at once. A key is a shell, root included, which is why `ssh.keys` is the strongest
capability (7.5) and why the rules below are exact.

| Kind | `args` | Scope | Capability | Long | Spends |
| --- | --- | --- | --- | --- | --- |
| `ssh.key.add` | `{"user": name, "key": line}` | maintain | `ssh.keys` | no | no |
| `ssh.key.remove` | `{"user": name, "fingerprint": fp}` | maintain | `ssh.keys` | no | yes |

**Values (step 12).** Exactly those keys, each a string. `name` matches `^[a-z_][a-z0-9_-]{0,31}$`; `fp` matches
`^SHA256:[A-Za-z0-9+/]{43}$`. `line` is one public key line:

- one line of 1 to 1024 characters, valid UTF-8, with no character in Cc, Cf, Zl or Zp (no CR, LF, NUL or tab,
  no bidirectional control);
- `<type> <base64>` or `<type> <base64> <comment>`, one space apart, nothing before the type and no space at either
  end. A line that starts with anything but its type, an options field (`command="…"`, `restrict`, `from="…"`) among
  them, is `invalid`;
- the type is one of `ssh-ed25519`, `ecdsa-sha2-nistp256`, `ecdsa-sha2-nistp384`, `ecdsa-sha2-nistp521`, `ssh-rsa`:
  no DSA, no security-key type (`sk-…`) and no certificate (`…-cert-v01@openssh.com`);
- the base64 is standard and padded, and decodes to a key of exactly the type written with nothing after it, in the
  form `ssh-keygen` writes (the key read back encodes to the same bytes). An `ssh-rsa` key has at least 3072 bits;
- the comment, if there is one, is 1 to 128 characters.

The dashboard reads the key with the SSH library it reads `authorized_keys` with (`golang.org/x/crypto/ssh`) rather
than by hand, compares the type the key reports with the one written, and reads the whole line once more in
sshd's format, which must give one key, no options and the same comment. The same check runs at step 12 and again
right before the write (`linuxusers.ParseStrictKey`). A line that fails is `refused` with `invalid`.

**Whose keys.** `user` must be one the `ssh` key lists (7.8.5): `root` (the account of that name with UID 0), or an
account with a UID of 1000 or more, other than 65534, and a login shell. The dashboard's own accounts are refused
as if they did not exist: every name that starts `jdpeer-` (a backup partner's account), and the account the
dashboard runs as unless that is `root` (the shipped stack runs as root, which its owner may manage from the hub
like any account). Any other name, one that does not exist included, is `refused` with `not_found`. So is an account
whose home directory is missing or does not belong to it (root's to root), unless root owns it and nobody else can
write in it, as sshd's StrictModes allows and a `ChrootDirectory` home requires: there is nowhere of its own to keep
its keys, and the key writer makes no `.ssh` in another person's directory. Its `error` says so ("… has no home directory
of its own on this server …"), and the `ssh` key counts it in `more` rather than listing it. A host with no
SSH server is `refused` with `not_supported`.

**`ssh.key.add`** writes `<type> <base64>` and the comment, if any, at the end of the account's
`~/.ssh/authorized_keys`, through the Users page's own writer (`linuxusers.AddKey`), never with an option. A key the
account already has there (the same fingerprint on any line, whatever that line's options or comment) is
`succeeded` and nothing is written. Result `data`: `{"added": bool, "fingerprint": fp}`, the fingerprint of the key.

**`ssh.key.remove`** takes every line with that fingerprint out of `~/.ssh/authorized_keys` and keeps every other
line, comments included (`linuxusers.RemoveKey`, under the lock `RevokeKey` takes, held from judging another way in
(below) to the write; the Users page's key edit and password changes wait for it, so neither can take the other way
in away in between). A key the account does not have
there is `succeeded` with `{"removed": false}`. Every command that passes step 12 spends one of the destructive
budget first, as the Users page's DELETE does whatever its outcome; a spent budget is `failed` with `budget`. It
does not end a session the key already has open: that is the Users page's End session. Result `data`:
`{"removed": bool}`.

**Another way in.** Removing is `refused` with `unsafe` when, once every line of that key is gone, the account would
have no other way in over SSH: the hub must never be how an owner is locked out. Erring toward refusing, another way
in is only

- a password: one is set (not locked, not empty), sshd's configuration as it resolves for that account
  (`sshd -T -C user=<name>,host=localhost,addr=127.0.0.1`) has `PasswordAuthentication yes`, and for `root`
  `PermitRootLogin yes`; or
- another key: one of another fingerprint, with no options at all (a forced command or a `from=` limit is not a way
  in for everyone) and not weak (DSA, or RSA under 2048 bits), in a file sshd reads for that account: the files its
  `AuthorizedKeysFile` names as sshd reports it, and no other. `~/.ssh/authorized_keys2` counts only where that
  names it, which OpenSSH's own default does and several distributions' shipped configuration does not. It counts
  while `PubkeyAuthentication` is on for the account, PAM is on or its password is not locked, and for `root`
  `PermitRootLogin` is `yes` or `prohibit-password`.

Neither counts when sshd would not report its configuration, or when sshd refuses the account outright: it has
expired, its password's age rules have closed it, it has no login shell, `AllowUsers`, `DenyUsers`, `AllowGroups`
or `DenyGroups` leave it out, or it is `root` with `PermitRootLogin no`. A key sshd would fetch with an
`AuthorizedKeysCommand` or from a file the dashboard cannot read is not counted, and nor is the dashboard's own
terminal, which stops the day the stack does. It is `refused` with `unsafe` as well when the Users page itself would
refuse it: when nobody could sign in over SSH and become root any more.

**After either** the dashboard reads `ssh` again before it reports the result, whatever the outcome, so the heartbeat
that follows (7.3) says where the key is now. That heartbeat keeps to the dashboard's 12 a minute, so after a burst
of commands it can come up to a minute later. The hub waits for it, 2 minutes at most from sending, and then shows
what the last `ssh` says.

**Records.** Each command is audited `hub.command.ssh.key.add` or `hub.command.ssh.key.remove`, its target
`<user> <fingerprint>`, whatever happened. A key the hub added or removed is also recorded as the Users page records
a person's change, `system.user.sshkey.add` or `system.user.sshkey.remove` with the account as the target, by
`hub:<hub name>` and with the command's id, so the account's activity shows it; the key itself is on the Users page
like any other.

**Not a route.** These are signed commands, checked as 7.2 checks every command. The Users page's key routes stay
refused to a hub sign-in session (9.9).

```json
{ "status": "succeeded", "startedAt": 1761350400, "finishedAt": 1761350401,
  "output": "Added the key SHA256:2HS8bJpYBy7bDfWIQN304coFKT0s6CVPABFLYq+IX5E to deploy",
  "data": { "added": true, "fingerprint": "SHA256:2HS8bJpYBy7bDfWIQN304coFKT0s6CVPABFLYq+IX5E" } }
{ "status": "refused", "startedAt": 1761350400, "finishedAt": 1761350401,
  "error": "this is the account's only way in: deploy would have no other key and no password SSH accepts. Give it another key or a password first, on this server's Users page",
  "data": { "reason": "unsafe" } }
```

#### 7.9.3 Backup partners: `backup.peer.*`

A **sender** backs up to a **keeper** over SFTP on the tailnet. The hub carries three public things between
them and no secret: the sender's public key, the keeper's host key, and an address.

```
hub → sender   backup.peer.offer    {}                          ← { publicKey }
hub → keeper   backup.peer.accept   { sender, publicKey }       ← { host, port, user, path, hostKey }
hub → sender   backup.peer.connect  { keeper, jobId, host, … }  ← { jobId }      once per job
```

| Kind | `args` | Spends the budget |
| --- | --- | --- |
| `backup.peer.offer` | `{}` | no |
| `backup.peer.accept` | `{"sender": id, "publicKey": line}` | no |
| `backup.peer.connect` | `{"keeper": id, "jobId": int, "host": host, "port": int, "user": name, "path": path, "hostKey": line}` | no |
| `backup.peer.remove` | `{"peer": id, "role": "sender" \| "keeper", "purge": bool}` | yes |

All four are maintain scope, capability `backups.partner`, not long, and run on the hub link only: the account
link refuses each as a kind it does not run.

**Values.** `id` is a server id, `^[0-9A-Za-z][0-9A-Za-z-]{7,63}$`. `name` (a Linux user) matches
`^[a-z_][a-z0-9_-]{0,31}$`. `line` is one line of at most 1024 characters, `<type> <base64> [comment]`, where
type is `ssh-ed25519`, `ecdsa-sha2-nistp256`, `ecdsa-sha2-nistp384`, `ecdsa-sha2-nistp521` or `ssh-rsa` (at
least 3072 bits), the base64 decodes, with the SSH library, to a key of that type, and the comment, if any,
follows the text rule (5.3) and is at most 128 characters. No options field: a line that starts with anything but
the type is `invalid`. `host` is a tailnet IPv4 address (100.64.0.0/10) or a DNS name of at most 253 characters;
`port` is 1 to 65535; `path` matches `^/[A-Za-z0-9._/-]{0,254}$` with no `..` segment. `jobId` is 1 to
2^53 − 1. An argument that breaks its rule is `refused` with `invalid` before anything runs.

**`backup.peer.offer`** (sender). Makes, once, an Ed25519 key pair this server uses to send its backups to
keepers. The private half is sealed with the dashboard's master key like any backup target secret (the setting
`backup.peers.sender-key`) and never leaves the server: no result, log, audit entry or heartbeat carries it.
Every later offer answers the same key. Result `data`: `{"publicKey": line}`, with the comment `jd-backup`.

**`backup.peer.accept`** (keeper). Makes a place for one sender's backups:

- **An account** `jdpeer-<first 8 characters of the sender id, lower case>`: a system account with its own
  group, the shell `nologin`, and the password `*` (no password can match it, and, unlike a locked `!`
  password, sshd without PAM still lets its key in). Its home is the chroot below.
- **Its key**, exactly `publicKey` and nothing else, in a file of its own outside the chroot,
  `/etc/ssh/just-dashboard-peers/<user>` (root, 0644, in a root directory of 0755), as
  `restrict,command="internal-sftp" <type> <base64>`. `restrict` closes every forward, the agent, X11 and the
  pty for that key whatever sshd allows, and `command="internal-sftp"` makes SFTP the only thing the key can
  run: should an earlier `Match` of the operator's take the block's `ForceCommand` away (`ForceCommand none`),
  a shell or a command is still refused ("This service allows sftp connections only"). A `ForceCommand` the
  operator sets to something else wins over the key's, as sshd puts the configured one first. Proven on
  Debian 13 (OpenSSH 10.0) and Rocky Linux 9 (OpenSSH 9.9): SFTP into `/backups` works with the block, and
  with the block's `ForceCommand` and `ChrootDirectory` both overridden a shell and `ssh … id` are still
  refused, where `restrict` alone ran `id`. sshd opens an authorized keys file as the account it is for, so the file is outside
  the dashboard's data directory, which only root may enter.
- **A folder only that account can write**: the chroot `/var/lib/just-dashboard/peers/<sender>` is root's and
  0755, as sshd requires of every component of a `ChrootDirectory`, and inside it `backups` is the account's
  and 0700. No component may be a link; one that is makes the accept fail. Inside `backups` the account can
  make links of its own, which point anywhere on the host outside its session: everything the dashboard does
  there as root (the size it reports, giving the folder to root, a purge) goes through links without
  following them, and so must anything that later reads the archives from it.
- **A disk floor.** A folder has no quota of its own and shares a filesystem with the dashboard's store, so the
  dashboard's own data comes first. Every 15 seconds the keeper reads what an account other than root may still
  write on the filesystem of `/var/lib/just-dashboard/peers` (statfs's available blocks). Under the floor, the
  larger of 2 GiB and 5% of the filesystem, every partner's writes pause: its key file is written with no key in
  it, so sshd lets it in no more, and what the account has running is ended (`pkill -KILL -u`), so a write under
  way stops too (on a host without `pkill`, an open session lasts until it ends). The account, its folder and its sshd block stay as they are. Writes resume, the key written
  back, once the floor plus a margin is free, the larger of 1 GiB and 2%, so they do not flicker around one
  figure. After a restart, between the floor and the margin, they are paused, or stay so, until there is room, since
  the dashboard cannot know whether they were. While paused, `backupPeers[].paused` and the Backups page say so in
  words, an accept for a sender not yet kept is `refused` with `unsafe`, and the senders' runs fail at sign-in
  until there is room. An accept for a new sender reads the floor itself too, so a keeper that keeps nobody
  yet makes no account on a disk already under it. A pairing whose key was never stored (an accept that
  stopped after writing its key file) is shut by a pause like the rest and stays shut until an accept stores its
  key. The dashboard's log says when writes pause and resume, and when a check of the floor fails. A sender can
  still fill what is left above the floor between two checks.
- **An sshd rule**, one `Match User` block per account in a drop-in of its own,
  `/etc/ssh/sshd_config.d/99-just-dashboard-peers.conf`:

  ```
  Match User jdpeer-5b1f9a20
  	ChrootDirectory /var/lib/just-dashboard/peers/5b1f9a20-0000-4000-8000-000000000001
  	ForceCommand internal-sftp -d /backups
  	AuthorizedKeysFile /etc/ssh/just-dashboard-peers/jdpeer-5b1f9a20
  	PasswordAuthentication no
  	PubkeyAuthentication yes
  	AllowTcpForwarding no
  	AllowStreamLocalForwarding no
  	AllowAgentForwarding no
  	GatewayPorts no
  	X11Forwarding no
  	PermitTunnel no
  	PermitTTY no
  ```

  A Match block captures every directive after it, so the blocks are never in the Settings page's managed
  drop-in (`00-just-dashboard.conf`), where a later global directive would land inside one. sshd reads each
  included file with its own Match state, so nothing in another file can fall under these blocks either. The
  file is written whole, from every sender this server keeps, sorted by account, and removed when none is
  left. The change is tested and restored like the dashboard's other sshd changes: `sshd -t` first, then
  `sshd -T -C user=<account>,…` for each account must report the block's chroot, forced command, key file and
  every "no" above (an earlier `Match` or an included file that wins for the account is `failed`), then the
  reload. sshd answers for one connection, so it is asked for four: from loopback, and from this server's own
  tailnet address, `100.64.0.1` and `100.127.255.254`, each to its tailnet address (`laddr`) and SSH port
  (`lport`), the way a sender arrives; an earlier `Match Address` or `Match LocalAddress` that wins only for
  tailnet connections is caught too. A removal while the tailnet address cannot be read checks loopback only; the file as it was is put back if any of the three fails. `AuthorizedKeysFile` is in the block, so
  without the block the account has no key at all.

  **The limit.** The keeper is not told the sender's own tailnet address, so it cannot ask sshd about the
  connection exactly as the sender makes it. An earlier `Match Address` of the operator's on a narrow range
  inside `100.64.0.0/10` that holds the sender but none of the three probed addresses would go unseen, and
  could take the block's `ChrootDirectory` (or any other setting) away for that sender alone. The key's own
  `restrict,command="internal-sftp"` still holds it to SFTP with no forward, tunnel or terminal, but without the
  chroot that SFTP reaches whatever the account may read on the host. Such a block is the operator's own
  configuration; the dashboard does not write one.

It answers where to send: `data` `{"host": host, "port": int, "user": name, "path": path, "hostKey": line}`.
`host` is this server's tailnet IPv4 address (`tailscale ip -4`), `port` the port sshd listens on (`sshd -T`),
`path` is the path inside the chroot, `/backups`, and `hostKey` is the SSH server's Ed25519 host key, without
its comment. The record of who the account is for is the setting `backup.peers.kept`; it is written before the
account is made, so an account is only ever taken as the dashboard's own when the record names it.

- A second accept for the same sender with the same key answers the same; with a different key the key is
  replaced, and the answer is otherwise the same.
- **Names.** Two senders whose ids share their first 8 characters, or a `jdpeer-` account the dashboard did not
  make, would collide. The second sender's account is then `jdpeer-<first 8>-<first 8 hex of SHA-256 of the
  exact sender id>`; when that is taken too, the accept is `refused` with `unsafe`. An account that exists
  and is not in the record is never taken over.
- A sender id equal to this server's own is `refused` with `unsafe`. No SSH server, or an `sshd_config` that
  does not read `/etc/ssh/sshd_config.d/*.conf` before its own settings, is `refused` with `not_supported`, and
  so is a server with no tailnet address.
- A first accept that fails part-way takes back what it made: the record, the account, the folders and the
  key.
- **SELinux.** On a host where SELinux enforces (the RHEL family), sshd's policy may keep a chrooted
  `internal-sftp` from writing in a folder under `/var/lib`. The pairing then fails safe: the accept succeeds,
  and `backup.peer.connect`'s test write is `failed` with the SFTP error, so no partner job is made. The
  dashboard does not change SELinux booleans or labels; this is proven on Ubuntu and on Debian and Rocky Linux
  without SELinux only.

**`backup.peer.connect`** (sender). Makes the copy of one job that writes to the keeper. A backup job has one
target, so the dashboard does not move the job: it makes a second job, named "`<job's name>` on `<keeper's
name>`", with the same sources, excludes, schedule, retention (count and days), paused state, recovery plan,
SQLite paths, database dumps and containers to pause. Its target is SFTP at the address given, signing in as
`user` with the offered key, the host key pinned to `hostKey` from the start (never trust on first use), and
**encryption on**. The keeper's name is what the hub's fleet called it in the last heartbeat reply on this link
(6.1), or its server id when the fleet did not name it; the job records it as `peerName`. When a job of that
name already exists the new one is "`<job's name>` on `<keeper's name>` (`<keeper id>`)".

Before it answers it checks, in order:

- the keeper is not this server (`refused`, `unsafe`);
- `host` is a tailnet IPv4 address, or a name that resolves only to tailnet addresses (100.64.0.0/10, or
  Tailscale's IPv6 range `fd7a:115c:a1e0::/48`); one address off the tailnet is `refused` with `invalid`. A
  partner is never a machine on the open internet. The same check runs again each time the job connects, and
  the job dials the address it checked, preferring IPv4;
- the job exists (`not_found`) and is not itself a partner job, nor one imported from another server
  (`invalid`);
- `backup.peer.offer` has made the key (`not_found` otherwise);
- it can sign in and write a test file, with the pinned host key (`failed` with the SFTP error, no word).

Result `data`: `{"jobId": int}`, the partner job's id. The same `keeper` and `jobId` again answers the same job,
with its target, key and the keeper's name brought up to date. The new job appears in `backups.list[]` like any
job, and in `backupJobs` with `peer` and `sourceJobId`. It runs on its schedule; the hub may send `backup.run`
for it at once.

**A partner job stays one.** An edit from the Backups page or the API cannot turn its encryption off, change its
destination to another kind, point it at an address off the tailnet, or forget its host key; each is refused
with a sentence. A run of a partner job whose row says otherwise is refused before it starts. Its peer fields
are not editable.

**`backup.peer.remove`** spends the destructive budget first (`failed` with `budget` when it is spent, 7.6).

- With `role` `sender`: deletes this server's partner jobs for keeper `peer`, and nothing on the keeper. Their
  runs go with them, as with any deleted job. While any of those jobs is running, or a restore test of one is,
  it is `refused` with `busy` **before any job is deleted**, so a refusal leaves the pairing whole. The check
  and the deletions are one transaction that a starting run waits for, so the jobs go all together or not at all. A hub asks
  the sender again until it answers, and removes the keeper's half only then: a keeper removed first leaves
  jobs here that write to an account that is gone. It asks no more often than every 2 minutes and for at most 24
  hours (a backup run or restore test ends well within that); after that it stops, leaves both halves in place and
  tells the person, who removes the pairing again once the sender is idle.
- With `role` `keeper`: deletes the key file, locks the account (`usermod --lock --expiredate 1`) and ends what
  it has running, rewrites the sshd drop-in without its block, removes the account, and drops the record. With
  `purge` true the folder is deleted too, through the dashboard's path rules and only under
  `/var/lib/just-dashboard/peers`; otherwise it stays for the owner and is given to root, so that a later
  account given the same uid does not own it.

A peer that is not there is `succeeded` with `{"removed": false}`. With `purge` and a folder left by an earlier
removal, the folder is deleted and the answer is `{"removed": true}`. Result `data`: `{"removed": bool}`.

**The dashboard's own.** A partner's account changes only with its pairing: the System users page and its
routes refuse every write to it (`409 backup_partner_account`), whatever `allowSystem` says, and a key copy
never targets it. The Backups page lists what this server keeps for whom, and an administrator can remove a
partner there (`DELETE /api/v1/backups/peers/{sender}?purge=`, behind `system.admin` and the destructive
budget) for when no hub will send the removal.

**Audit.** Each command is `hub.command.<kind>` (8.7). What it does is recorded as well, as the hub's actor
(`hub:<name>`), under the actions the page's own changes use: `system.user.create` and `system.user.delete`
for the keeper's account, and `backup.job.create`, `backup.job.update` and `backup.job.delete` for the
sender's partner jobs.

#### 7.9.4 `backup.verify`

For Just Hub's restore tests: the hub runs each backup job's restore test on a schedule and alerts when one
fails.

| `args` | Scope | Capability | Long | Spends |
| --- | --- | --- | --- | --- |
| `{"jobId": int}` | operate | `backups.verify` | yes, 2 hours | no |

`jobId` is an integer from 1 to 2^53 − 1, and the only key; anything else is refused at step 12 with `invalid`.

It runs the Backups page's restore test (`Runner.VerifyRestore`) on one job's newest successful run, through
the code a person's **Verify restore** takes: the archive is copied and re-hashed into private staging,
unpacked within the plan's limits, the job's recovery image checks the restored canary with no network, and
what the test made is removed. The test is recorded as started by the hub link: its record's `trigger` is
`hub_link` (a person's is `manual`, the one after a scheduled run `automatic`, a deployment's `deployment`),
the run's page says **Started by Just Hub** beside its verdict, and the command is audited as
`hub.command.backup.verify` with actor `hub:<hub name>` and target `job:<id>`.

**Which run.** The newest run of the job that succeeded and kept an archive, by start time and then id: the run
whose size `backupJobs[].bytes` reports (7.8.2). A newer run that failed has no archive to restore, so it does
not hide an older success; `data.runId` says which run was tested.

**Refused before it starts**, with no job:

| `data.reason` | When |
| --- | --- |
| `not_found` | No job of that id; a job imported from another server, which is never in `backupJobs`; or a job with no successful run |
| `not_supported` | The job has no recovery plan (`backupJobs[].recovery` is false), or this build has no restore check |
| `busy` | A restore test runs now, whoever started it: a person on the Backups page, the one after a scheduled run, a deployment's, or another `backup.verify` job. One test runs at a time on a server, and the dashboard holds that place before it answers, so a test it said started is never then turned away |

**Result** `data`: `{"job": true}`, with the output "a restore test of backup job `<id>` started".

**The job.** `phase` is `restoring` from the start (fetching, copying and unpacking the archive) and `checking`
while the recovery image runs. The test runs outside the command, under a limit of its own of 2 hours, the hub's
limit for the job; the image has the plan's `timeoutSeconds` within it. The job ends:

| Job | When |
| --- | --- |
| `succeeded` with `state` `passed` | The restored canary matched and what the test made was removed |
| `succeeded` with `state` `failed` | The test ran and did not pass: an archive that changed or could not be read, one over the plan's limits, an entry that could not be restored safely, an application check that failed or printed another canary, a clean-up that did not finish with Docker answering, or the 2 hours ran out. The command did its work, and the backup is what failed |
| `failed` | The test could not start, or stopped for want of disk or of Docker, and there is no verdict on the backup: the archive could not be fetched from its destination, the run has no complete, unfiltered manifest, the plan is not valid, an interrupted earlier test still needs cleaning up, staging has no room for it (below), or Docker does not answer (below). `data.reason` is `not_supported` when this build has no restore check |

Job `data` when it succeeded, at most 1 KiB:

| Field | Rule | Meaning |
| --- | --- | --- |
| `state` | `passed` or `failed` | The Backups page's verdict. One it shows as `cleanup_failed` is `failed` here, as `backupJobs` reads it (a test that could not run never succeeds, so never has this field) |
| `runId` | Integer, 1 to 2^53 − 1 | The run tested |
| `bytes` | Integer, 0 to 2^53 − 1 | What the test restored, in bytes; 0 when it stopped before unpacking |
| `entries` | Integer, 0 to 2^53 − 1 | The files and folders it restored |
| `detail` | Optional. Text rule (5.3), 1–200 characters | The sentence the Backups page shows under the verdict. The dashboard takes out what the rule does not allow (a line break in an error's text) and cuts a longer sentence to 200 characters; a sentence with nothing left is absent |

**Disk.** The test writes into the dashboard's staging folder, which is on the disk that holds its database, so it
always leaves 1 GiB or 5% of that filesystem free, whichever is larger. Before an archive is fetched from a remote
destination it needs room for the archive (its recorded size, or the plan's `maxBytes` when none was recorded);
before it copies and unpacks it, room for twice the archive's size (what it unpacks to is at least that); and
while it unpacks, room for each file before it is written. Refused before it begins, the job is `failed` with
"the restore test could not run: there is not enough free space in the dashboard's staging folder …" and nothing
is recorded on the Backups page. Stopped while unpacking, what it wrote is removed and the page records the test
`failed` with `noSpace` and "the restore test stopped: free space in the dashboard's staging folder ran low while
unpacking"; the job is `failed` with that sentence, not `succeeded` with `state` `failed`, and `backupJobs[].verified`
reads that record as `couldNotRun`, as it reads an interrupted one.

**Docker.** The recovery image runs on the server's Docker, so the test asks Docker for a reply (waiting up to 10
seconds) before it begins, again when the application check fails, and again when a check that passed is followed by
a clean-up that failed. Not answering before it begins, the job is `failed` with "the restore test could not run:
Docker does not answer: …" and nothing is recorded on the Backups page; a clean-up an earlier test left waits
until Docker answers. Not answering at either later point, the page records the test with `unreachable` and "the
restore test stopped: Docker stopped answering", `cleanup_failed` when what it made could not be removed either
(the next test or the next start removes it once Docker answers, and the record keeps its sentence and `unreachable`);
the job is `failed` with "the restore test could not run: the restore test stopped: Docker stopped answering", and
`backupJobs[].verified` reads the record as `couldNotRun`. A check that fails while Docker answers is the backup
failing, as above. The question is asked after the fact, so a check that failed for its own reason while Docker
was also restarting is read as one that could not run: the hub asks again, and the next test gives the verdict.

**`backupJobs` follows it.** The test's record is written before its job ends, and the end asks for a
heartbeat, so the heartbeat that carries the job's end carries `backupJobs[].verifiedAt` and `verified` from
the same test. Those follow the newest finished test of the job, whoever started it (7.8.2).

**A restart.** The backups code never resumes a restore test: at the next start it removes what a test that was
cut short left (its workspace, its recovery container, and an archive it fetched from a remote destination), and
records it as `failed`, interrupted, which the Backups page shows ("restore verification was
interrupted; run it again"). A `backup.verify` job found running at start follows its test's record: a test
that had ended (the dashboard stopped between the record and the job) ends the job as above; one still running
or recorded as interrupted fails it with "the dashboard restarted while the restore test ran; the Backups page
shows it as interrupted"; one that never wrote a record fails it with "the dashboard restarted before the
restore test began". `backupJobs[].verified` reads an interrupted test as `couldNotRun`, so the hub tells it from
a backup that failed without needing the job, which `failed` rather than `succeeded` with `state` `failed`.

Vectors: `protocol2.commandSignatures` (at operate, with its canonical `args`), `protocol2.results` (started,
and each refusal) and `protocol2.jobs` (checking, passed, a backup that failed its test, a test that could not
run, one a restart cut short).

### 7.10 The kinds of hub 0.8

Copying, moving and deploying apps: issue #668, built in `hublink/kind_apps.go` (the wire) and
`api/hub_apps.go`, `api/hub_apps_stop.go` (the work, on the deployment code the pages use). What may travel is
fixed. **App secrets stay off the hub.** A template leaves with its secret values left out, each one a secret
input that a person types on the receiving server's own dashboard. The only keys that pass through the hub are
public halves. An archive key never does, not even sealed: a move hands it from one server to the other over the
partner link they already back up over (7.10.6).

| Kind | Capability | Scope | Budget | Long | Data | Built |
| --- | --- | --- | --- | --- | --- | --- |
| `project.export` | `apps.transfer` | operate | no | no | 48 KiB | yes |
| `project.inventory` | `apps.transfer` | maintain | no | no | none | verified recovery only |
| `project.import` | `apps.transfer` | maintain | no | no | 8 KiB | yes |
| `project.stop` | `apps.transfer` | maintain | when it stops one | no | 8 KiB | yes |
| `project.start` | `apps.transfer` | maintain | no | no | 8 KiB | yes |
| `backup.key.recipient` | `apps.transfer` | maintain | no | no | 8 KiB | yes |
| `backup.key.seal` | `apps.transfer` | maintain | yes | no | 8 KiB | yes |
| `project.restore` | `apps.transfer` | maintain | yes | yes | job, 1 KiB | yes |
| `blueprint.list` | `apps.deploy` | operate | no | no | 48 KiB | yes |
| `blueprint.get` | `apps.deploy` | operate | no | no | 48 KiB | yes |
| `deploy.blueprint` | `apps.deploy` | maintain | yes, the first time | no | 8 KiB | yes |

Each kind takes exactly the keys shown, with these values; anything else is `refused` with `invalid` at step 12
and nothing runs:

| Value | Rule |
| --- | --- |
| A project's name (`project`, `name`) | `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, as the deployment pages name a project |
| `environment` | The text rule (5.3), 1–64 characters. An environment's name, failing that its slug, failing that a name that differs only in case (a committed project's first environment is named `production`) |
| `keepDomain` | A boolean (`project.export`) |
| `template` | Valid UTF-8 of at most 49 152 bytes holding one JSON object: what `project.export` answered, passed on unchanged |
| A blueprint's id (`id`, `blueprint`) and an input's name | `^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$` |
| `version` | `^[0-9]+\.[0-9]+\.[0-9]+$`, at most 32 characters |
| `inputs` | An object of at most 64 strings: each key an input's name, each value valid UTF-8 of at most 4096 characters with no control character. A number or a boolean is written as its text (`"8080"`, `"true"`). An input left out takes its default, so `{}` takes every default |
| `peer`, `sender` | A server id, `^[0-9A-Za-z][0-9A-Za-z-]{7,63}$` |
| `jobId` | A backup job's id on the server that named it, an integer 1 to 2^53 − 1 |
| `notBefore` | Unix seconds, an integer 1 to 2^53 − 1 |

**Common rules.**

- **Sizes.** A command's canonical `args` (3.3) are at most 8 KiB for `project.export`, `blueprint.list`,
  `blueprint.get` and `deploy.blueprint`, and at most 64 KiB for `project.import`, which carries a template;
  over that they are `refused` with `invalid` at step 12. A hub's poll answer stays under 256 KiB, so a
  command that carries a template may wait for the next poll.
- **A refusal about one app is `invalid`, never `not_supported`.** A hub remembers `not_supported` for the
  whole server and kind (7.4), so that word is kept for a server that cannot take the kind at all. An app
  that cannot be exported, or a blueprint that is not offered, is refused with its own word and the page's
  sentence.
- **Audit.** Each command is audited `hub.command.<kind>` with its target: the project (`project.export` as
  `<project>/<environment>`), the name asked for, the blueprint's id, the peer or the sender. What a kind makes
  or changes is also audited as a person's action on the page would be, with `hub:<hub name>` as the actor:
  - `deploy.template.import`;
  - `deploy.draft.create`;
  - `deploy.create`;
  - `deploy.run.request` (with the operation `deploy`, `stop` or `start`).
- **The dashboard's own things.** The dashboard is never a deployment project: it runs as its own Compose stack
  (7.1). So no kind here can name it. `project.stop` and `project.start` reach only deployment projects, and an
  older Compose deployment is refused (7.10.3).
- **Asking again.** The hub may send the same arguments again under a new command id after a lost result (7.3.3
  makes that rare). Every kind here answers what it answered before and does not do the work twice. Each
  section says how.
- **Not found.** A project that does not exist (or is archived) is `refused` with `not_found`: "there is no
  project named … on this server".

#### 7.10.1 `project.export`

When both peers advertise exact recovery (7.10.7), the signed move or drill
request at maintain scope is exactly
`{project, environment, keepDomain: true, exactRecovery: true, jobId, keeper}`.
The source checks the selected partner job and keeper before downtime.
It refuses an existing competing backup to the same keeper. A new backup can
still win the race before capture, so the runner reserves the keeper atomically.
The exported image, command and managed writable mounts must match the frozen
production runtime, including deployments originally made from a blueprint.
It decodes the final exported bytes and applies the keeper's
exact template rules. On success it returns `secrets: 0` and adds
`exactTemplateSha256` matching the template's `sha256`. Hub checks both
before exchanging keys or stopping production. An unsupported definition
refuses this request without disabling ordinary exports.

`{"project": name, "environment": name, "keepDomain": bool}`. This is "Save as template" for the release now live
in that environment, without keeping the template here. The template holds the plan the release was deployed
with. Each value the deployment keeps as a secret becomes a required secret input with no value; a value its owner
stored as a plain variable is part of the definition and travels. The domain the plan answers on becomes a
required domain input: with `keepDomain` false it has no default, so a copy never claims the domain of the app it
came from; with `keepDomain` true (a move) its default is that domain, and the owner moves only the DNS record.
The template's id is `user-<project>`, and its description says it was copied by the hub. Each of its volumes that a
deployment writes to names, as `from`, the Docker volume the release mounts at that path: this server's backups
name the volume's data so, and a restore elsewhere finds its copy by it (7.10.7). A Compose template's volumes are
its services' and name none. Nothing is stored and nothing changes, so it spends nothing and is answered again as
often as it is asked.

```json
{ "template": "{\n  \"id\": \"user-shop\",\n  \"version\": \"1.0.0\", …}", "sha256": "e89…", "secrets": 1 }
```

| Field | Meaning |
| --- | --- |
| `template` | The definition's JSON as a string, byte for byte as this server would store it |
| `sha256` | Lower-case hex SHA-256 of `template`'s UTF-8 bytes, for the hub to check the copy it hands on |
| `secrets` | How many secret inputs the server that imports it asks a person for, 0 to 200 |

| Refused | Word |
| --- | --- |
| No environment of that name or slug, or one that is a preview: previews are never copied | `not_found` |
| The environment has never gone live: "… has never gone live; a template is made from the plan a running release was deployed with" | `invalid` |
| A deployment built from git, a local folder or Compose from git, or one using what a template cannot carry (privileged mode, the host's network, devices, host folders, several Compose files), with the page's own sentence | `invalid` |
| More than 200 secret inputs | `invalid` |
| `keepDomain` is true (a move), the app keeps data (`apps.list[].data` is not `none`, 7.8.6), and the template is one `project.restore` refuses whichever server is asked (7.10.7): a Compose template, or one with a volume that is not named for the project. A project renamed since its volumes were made is in the last case: "… is moved under the name it had then". A copy's export (`keepDomain` false) of the same app is answered | `invalid` |
| `keepDomain` is true and the template uses a database of this server's Databases page, whatever the app keeps: a move does not carry it | `invalid` |
| The data would be over 48 KiB: "the template of … is N KiB once encoded, and at most 48 KiB travels through the hub; copy it with the Templates pages of the two dashboards". A user template may be up to 256 KiB here, so a person copies one that large | `too_large` |

`apps.list[].copy` (7.8.6) says each of these ahead, from the same code, so a hub does not offer what would be
refused. The one exception is the move's own row: the key has no value for "copied, but not moved" (7.8.6).

#### 7.10.2 `project.import`, and what it shares with `deploy.blueprint`

`{"template": "<JSON>", "name": name}`. This server keeps the template as one of its own, then opens a project
called `name` from it, the way New project's "From a template" does.

**The template.** It is read as an imported template is on the Templates page. An id without the `user-`
prefix gets one, and a template with no id takes one from its name. If a template with that id is already here
with the same definition, it is used as it is. If one is here with a different definition, the import is kept
under the first free id of `<id>-2` to `<id>-20`. An owner's template is never changed. A template this server
would not keep is `refused` with `invalid` and the reason. Twenty taken ids are also `invalid`. The template kept
here carries no volume's `from` (7.10.1), as one imported on the Templates page carries none: that names a volume
of the server it was exported on, and the kept
template is this server's own.

**The project.** The following steps are shared with `deploy.blueprint` (7.10.5), and are tried in this order:

1. **A project named `name` exists.** If its Production environment was made from the same template (or
   blueprint), version and inputs, the answer is the same `deployed` as before. Otherwise it is `refused` with
   `invalid`: "a project named … is already on this server; choose another name".
2. **An unfinished draft for it exists.** The draft was left by this same hub, has the same name, the same
   template (or blueprint), version and inputs, is not committed and is not expired. The answer is that draft
   again. A draft lives 30 days, as every draft does. A draft of that name with other inputs is not this ask, and
   the steps go on: a hub that corrects a value after a draft that blocked gets a new draft.
3. **A new draft is made.** It belongs to this server's oldest administrator who is not disabled, so it is
   offered among that person's unfinished setups. Any administrator opens it by its path. Its maker is recorded
   as `hub:<hub name>`. No administrator is `not_supported`. A hub's protocol says such a draft belongs to no
   one person and is marked as the hub's; this dashboard's drafts belong to a user, so it keeps them with the
   oldest administrator, which every administrator can still open by its path. The name and the source are
   saved as the page saves
   them. One the page would refuse is `refused` with `invalid` and the page's reason, and the draft is discarded.
4. **The draft is left for a person** when a value only a person can give is missing. These are checked in
   this order:
   - `secrets`: the definition has a secret input. A secret is typed only on this server.
   - `inputs`: a required input has no value and no default.

   The source is still checked first, so the draft opens where the page would be.
5. **The source is checked and the preflight runs**, as the page runs it: the project takes the profile detection
   selects (a web app is checked as `web`, which allows its blue/green start), and the check runs **with no host
   authority**. The hub is not an administrator in a session of this server's own, so a plan that asks for
   host-equivalent access (privileged, the host's network, the Docker socket, added capabilities, devices, GPUs,
   or a Compose service's advanced options) is blocked here, as it is for a deploy key. Nor does the hub give a
   project a domain that is this dashboard's own name (or a wildcard over it), or one that the plan of another
   project on this server names as it stands now, served yet or not (a domain taken out of a plan is free once
   the proxy no longer serves it): the preflight's own check reads only the domains the host's proxy already
   serves, and a person decides on this server whether an app answers on such a name. Then:
   - a check that could not run leaves the draft as `unchecked`, with the cause in the output;
   - a finding that blocks, or that asks for a decision, or a domain held as above, leaves it as `blocked`,
     with the finding's title or the domain's reason in the output.
6. **The draft is committed.** Its warnings are acknowledged in the hub's name. Its schedules and stack are made
   as the page makes them. Its first deployment is queued under the idempotency key `hub-<command id>`.
   **Committed** means the project exists and its deployment is queued. How the deployment goes is the
   project's page, and the deployment's own record. A deployment that cannot be queued is `failed` with "… is
   created, but its first deployment could not be queued: …; deploy it from its page".

```json
{ "state": "deployed", "project": "shop", "path": "/deploy/7" }
{ "state": "draft", "path": "/deploy/new?draft=01JB0000000000000000000D01" }
```

| Field | Meaning |
| --- | --- |
| `state` | `deployed` or `draft` |
| `project` | With `deployed`: the project's name |
| `path` | The page on this dashboard, a path on its own origin: the project's (`/deploy/<id>`), or the draft's (`/deploy/new?draft=<id>`). The hub links it with the server's dashboard address, and the owner signs in there |

Why a draft waits (a secret to type, a required value with no default, a check that blocks or asks for a
decision, a source that could not be checked, in that order) is said in `output` for a person; `data` carries
only what a hub reads.

**Asking again** is matched by `name`, the template's id (or the blueprint's), its version and the inputs sent:
steps 1 and 2. Secret inputs are not compared, since they are typed here and never sent: a draft a person has
finished typing them into is still the hub's ask. A hub's protocol keeps the template's SHA-256 on the draft and
the project instead. The answer is the same for the same template; a different template under the same id was
kept under another id (above) and so does not match.

An import never deploys by itself while a secret is unfilled or a preflight finding blocks.

**An import spends nothing; `deploy.blueprint` spends the destructive budget.** An import starts a copy of an app
a person already runs: the hub's protocol sends a template only from `project.export` of another of the owner's
servers. This server cannot tell where a template came from, so it holds an import to the same checks as
`deploy.blueprint` (no secret, no host authority, no held domain, the preflight), but what it starts was chosen by
a person where it runs now. `deploy.blueprint` starts a new app with values the hub chose, and that is what the
budget bounds.

#### 7.10.3 `project.stop` and `project.start`

`{"project": name}` for both.

There is no single stop for a whole project. The page stops one environment at a time, as a stop run of that
environment's live release, and these kinds use the same code.

`project.stop` asks for that run for every environment that meets all of these:

- it is not a preview;
- it has a build plan;
- it has a live release;
- its runtime is not already stopped.

Its idempotency key is `hub-<command id>-<environment id>`.

It **remembers** each environment it asked to stop, with the stop run's id. The memory is kept in
`settings['hub.apps.stopped']`, keyed by project id. It is not a `hub.link.*` key, so an unlink and a new link
keep it: a project the hub stopped can still be started again. A memory that cannot be read fails both kinds and
is never written over.

**The answer comes once every stop has ended.** The command waits for each stop run it asked for, and for any the
hub asked for earlier that is still on its way, up to 8 minutes: inside the 10 minutes a command may take (7.3),
with room to report. The result's `finishedAt` is a time by which every stop this kind asked for, or found on its
way, had ended, and a move passes it to `project.restore` as `notBefore` (7.10.7). It proves no more than that:

- previews, and an older Compose deployment (which has no stop run), are passed over and keep running;
- nothing here holds a stopped environment stopped. A push or a webhook, a schedule's deploy or restart step, a
  person's Deploy or Start, MCP or the API can run it again before the final backup, as they can any stopped
  environment. Only the Git watcher passes a stopped environment over. A move's final backup is then of an app
  that ran again after `finishedAt`.

The dashboard runs a hub's commands one at a time: it takes the next only once one has its result. So while a
stop waits, up to 8 minutes, the hub's other commands to this server wait behind it. Answering earlier would let
other commands run between the stop and its end, which running them one at a time exists to rule out, so the wait
stays inside the command. The `apps` key's reading after it runs in the background (7.8.6) and adds nothing to the
wait.

- Every stop ended stopped: `succeeded`.
- One ended otherwise: `failed`, "the stop of … ended failed". What did stop stays stopped and remembered, and
  `project.start` puts it back.
- One still running after 8 minutes: `failed` with no reason word ("has not ended after 8m0s; it goes on"). The
  stop is not cancelled and stays remembered: asking again queues no second stop and waits for it again, and
  `project.start` waits for it before it starts anything.

An environment whose stop the hub asked for and which has not ended yet is counted in `stopped` and not asked for
again. The destructive budget is spent once, and only when a new stop is asked for. Nothing to stop is
`succeeded` with `stopped` 0. An older Compose deployment has no stop run. A project that has only those is
`refused` with `invalid` ("stop its stack on the Docker page"): the hub reads `not_supported` as the whole server
being unable to stop any app, so a refusal about one app is `invalid`. Others are passed over.

`project.start` **starts only what the stop remembered**, and only while the hub's stop is still the last thing
that happened to the environment. An environment a person stopped is left alone. So is one anything ran on after
the hub's stop run (a deployment, a start, a stop, a restart), whoever asked for it, even if it is stopped again
now: it is the person's, not the hub's to undo. A run counts once a worker took it up, or if it ended well; one
that was queued and then cancelled or refused before it began changed nothing and does not count. A schedule's
summary run starts nothing and does not count either. One
started again since is passed over too: its start is refused as not stopped. Then the memory of those
environments is forgotten.

- Nothing remembered is `succeeded` with `started` 0, so asking again does nothing.
- A remembered stop run that has not ended is waited for, up to 8 minutes, and then the start goes on: a start
  queued behind it would have nothing to start. The hub sends the undo once and does not ask again, so the start
  is never `busy`. A stop still running after 8 minutes fails the start ("start it on its page once it has").
- An environment whose start could not be queued stays remembered, with every one after it, and the result is
  `failed`.

It spends nothing, because starting is the undo.

```json
{ "stopped": 2 }
{ "started": 2 }
```

| Field | Meaning |
| --- | --- |
| `stopped` | Environments this ask stopped, or found stopping on an earlier ask of the hub's, 0 to 8. One already stopped is not counted |
| `started` | Environments whose start was asked for, 0 to 8 |

A count above 8 (a project with more environments that are not previews) is written as 8, the most the hub
takes; `output` says the true count. The start runs are queued, not finished, and the project's page shows them.

#### 7.10.4 `blueprint.list` and `blueprint.get`

`blueprint.list` takes `{}`. It lists what this server can deploy for the hub: the blueprints this dashboard's
version carries and the server's own templates (a `user-` id, `origin` `user`), summaries only, by id.

```json
{ "blueprints": [
    { "id": "mongo-express", "name": "Mongo Express", "version": "1.0.0", "category": "database",
      "origin": "builtin", "memoryMb": 256 },
    { "id": "user-shop", "name": "shop", "version": "1.0.0", "category": "http", "origin": "user" } ],
  "more": 0 }
```

| Field | Rule | Meaning |
| --- | --- | --- |
| `blueprints` | At most 400, by id | Left out: one this host cannot run (the page's "deployment supported" is false), a retired one, one that is privileged or uses the host's network, one whose every render the blueprint vouches for (its render fixtures, which every built-in and template carries) the preflight would block for the hub (it asks for host authority: the Docker socket, added capabilities, devices or GPUs, or a Compose service's advanced options), a template with a problem the Templates page shows, and one whose summary would fail a rule below |
| `…id` | A blueprint's id (7.10) | |
| `…name` | The text rule, 1–80 characters | |
| `…version` | `version` (7.10) | |
| `…category` | `http`, `database`, `tool`, `automation` or `game` | |
| `…origin` | `builtin` or `user` | `user`: one of this server's own templates |
| `…memoryMb` | Optional. Integer, 1 to 2^31 − 1 | The memory it asks for: its own, or the sum of its services'. Absent when it does not say |
| `more` | Integer, 0 to 2^53 − 1. Always present | Blueprints left out past 400, or cut from the end, an eighth at a time, to fit in 48 KiB. The output says "N more on its own New project page" |

The catalogue of 0.9.2 holds 164 blueprints, of which 159 are not retired and 157 are offered (two mount the
Docker socket); their list is about 17 KiB, a little over a
third of the 48 KiB. A test
(`TestTheCatalogueFitsTheRoomOfItsKinds`) fails the build if the list grows past three quarters. `apps.catalogue`
(7.8.6) is a hash of this answer, so servers with the same catalogue say so without being asked.

`blueprint.get` takes `{"id": id}`, a built-in or a `user-` id. It answers what the blueprint asks for, in the
form's order:

```json
{ "id": "mongo-express", "version": "1.0.0", "name": "Mongo Express", "category": "database",
  "description": "A web page for browsing and editing a MongoDB server.", "memoryMb": 256,
  "inputs": [
    { "name": "mongodb-url", "kind": "secret", "label": "MongoDB connection URL", "required": true },
    { "name": "admin-user", "kind": "text", "label": "Admin user", "required": true, "default": "admin",
      "pattern": "^[a-z][a-z0-9_-]{0,31}$" },
    { "name": "page-size", "kind": "number", "label": "Documents per page", "required": false, "advanced": true,
      "default": "20", "minimum": 1, "maximum": 200 } ] }
```

| Field | Rule | Meaning |
| --- | --- | --- |
| `id`, `version`, `name`, `category`, `memoryMb` | As in `blueprint.list`; `category` always present | |
| `description` | Optional. The text rule, 1–600 characters | |
| `inputs` | At most 64, in the form's order | An input whose `name`, `kind` or `label` would fail is left out whole |
| `…name` | An input's name (7.10) | The key of `deploy.blueprint`'s `inputs` |
| `…kind` | `text`, `secret`, `number`, `boolean`, `choice`, `domain`, `memory` or `accept` | |
| `…label` | The text rule, 1–120 characters | The input's name when its label would fail |
| `…required`, `…advanced` | Booleans; `advanced` only when true | |
| `…description` | Optional. The text rule, 1–600 characters | |
| `…default` | Optional. At most 1024 characters, no control character | The value used when `inputs` leaves it out |
| `…minimum`, `…maximum` | Optional. Integers within ±(2^53 − 1) | For `number` and `memory` |
| `…pattern` | Optional. At most 256 characters, no control character | For `text`: the expression a value must match |
| `…choices` | Optional. At most 50 of `{"value", "label"}`, each the text rule, 1–120 characters | For `choice` |
| `…acceptUrl` | Optional. An `https` URL of at most 512 characters, with a host and no user name | For `accept`: the terms a person accepts |

An optional field that would fail its rule is left out. A **secret** input carries its `name`, `kind`, `label`,
`required` and at most `description` and `advanced`: never a default, a bound, a pattern or choices. A secret the
blueprint generates (a database password) is not an input; it is made on this server and never read.

The following are refused:

- An id this server has no blueprint or template for, and one `blueprint.list` leaves out, are `refused` with
  `not_found`.
- An answer over 48 KiB is `refused` with `too_large`.

Both kinds only read.

#### 7.10.5 `deploy.blueprint`

`{"blueprint": id, "version": text, "name": name, "inputs": {…}}`. This opens a project from a blueprint of the
list, a built-in or one of the server's own templates, as New project does.

Before anything is made or spent, each of these is checked in turn:

1. The blueprint exists (`not_found` otherwise). One that `blueprint.list` leaves out (privileged, on the host's
   network, needing host access in every render it vouches for, retired, or one this host cannot run) is `refused`
   with `unsafe`: "… is not offered to the hub; deploy it on this server's own New project page".
2. `version` is the one this server carries. Otherwise the kind is `refused` with `not_found`: "The catalogue
   changed: this server carries … 1.1.0, not 1.0.0; ask blueprint.list again". A hub with an older list sees
   this, never a different app.
3. Every key of `inputs` is one of the blueprint's inputs (`invalid` otherwise).
4. **No key names a secret input.** If one does, the kind is `refused` with `invalid`: "… is a secret, which is
   typed on this server's own dashboard and never sent through the hub".
5. The values meet the blueprint's own rules (a number in range, a choice offered, a text matching its pattern,
   a domain that is one), so the definition renders with them (`invalid`, naming the input, otherwise).
6. The plan these values render to does not ask for host authority, by the preflight's own test (step 5 of
   7.10.2). A value can turn it on where a blueprint offers the choice, so this is checked for the values sent:
   `refused` with `unsafe` otherwise, before the budget is spent or a draft is made.

Then, if this same command was answered before (7.10.2 steps 1 and 2: a project of that name made from this
blueprint, version and inputs, or this hub's unfinished draft of it), the same answer is given again **and nothing is spent**: a hub
that lost a result can ask again with its budget spent. Otherwise it spends the destructive budget, and opens the
project as 7.10.2 does from step 3, with the same data. A secret input a person must type leaves a `draft`.

#### 7.10.6 `backup.key.recipient` and `backup.key.seal`

Moving an app with its data (7.10.7) needs the source's archive key on the target, and the hub must never carry it,
not even encrypted. The two servers already share a link: the source's partner job writes to an SFTP-only account
on the target (7.9.3), signed in with the source's own key, to the host key pinned when the pair was made, at an
address checked to be on the tailnet. The key travels over that link. The hub names the two servers and compares
one public recipient, and that is all it sees.

**`backup.key.recipient`** (on the target, `{"sender": id}`). In order:

1. This server keeps no backups for `sender` (there is no folder 7.9.3 made for it): `refused` with `not_found`,
   and nothing is made.
2. On the first ask it makes an age X25519 key pair, the **transfer key**. The private half is sealed with the
   master key, as the archive key is, and kept in `settings['hub.apps.transfer-key']`. It never leaves, is never
   shown, and is not this server's archive key.
3. At the top of the sender's chroot (`<peers root>/<sender>`, root's, mode 0755) it writes `/archive-recipient`:
   the recipient and a newline, owned by root, mode 0644, written under a temporary name and renamed. The
   sender's account reads it and can neither change nor replace it, since the folder it is in is root's.
4. Beside `/backups` it makes `/transfer`, owned by the sender's account, mode 0700. It removes
   `/transfer/archive-key.age` (and a `.partial` of it) that an earlier move left, a link without what it names,
   and a folder in its place only when it is empty: nothing the account built is descended into. So asking again
   clears a sealed key that is waiting there, and a move that was sealed but not yet restored must be sealed again.

```json
{ "recipient": "age1…" }
```

Every later ask answers the same recipient and lays the same out again. An unlink keeps the key, which opens
nothing until something is sealed to it. When the sender is removed and its folder kept (7.9.3),
`/archive-recipient` is removed, and `/transfer` with it once the sealed file is gone and nothing else is in it;
otherwise `/transfer` becomes root's with mode 0700, so a later account given the same uid reaches nothing the old
one left.

**`backup.key.seal`** (on the source, `{"peer": id}`). It hands this server's archive key to keeper `peer` and to
nobody else. In order:

1. `peer` is this server's own id: `refused` with `unsafe`.
2. No partner job of this server writes to `peer` (a job `backup.peer.connect` made, listed in
   `backupJobs[].peer`): `refused` with `not_found`. The archives the key opens are already on that peer.
3. This server has no archive key yet, because it has never encrypted a backup: `refused` with `not_found`.
4. It opens the SFTP session of its oldest partner job to `peer` exactly as that job's run does: its own key, the
   host key pinned at pairing and no other (one that changed fails it), and the address checked to be a tailnet
   one when it is dialled.
5. It reads `/archive-recipient`, checked with `Lstat` first. A file that is not there is `failed` with
   `not_found` ("ask the keeper for backup.key.recipient first"). One that is not a regular file of at most
   1 KiB holding exactly one age X25519 recipient on one line is `failed` with `invalid`. A recipient that is this
   server's own archive recipient, or its own transfer key's, is `failed` with `invalid`. Nothing is written.
6. It spends the destructive budget. Then it encrypts, with age to that recipient and armored, the file "Export
   key…" saves on the Backups page, read without recording an export (the page's "exported" date stays what a
   person did). It writes it to `/transfer/archive-key.age.partial` and renames that over
   `/transfer/archive-key.age`, so the keeper never reads half a file.

```json
{ "recipient": "age1…" }
```

The answer is the recipient it encrypted to; the hub goes on only when it equals what the target's
`backup.key.recipient` answered. The seal is audited as `backup.key.export`, beside a person's key exports, with
this server's archive recipient as the target and `peer` and the recipient (`sealedTo`) in the detail. Each ask
seals afresh. Nothing of the key, plain or sealed, is in a result, a job, a log or an audit entry, and nothing is
stored on the source. The plain key file is held only in memory, while it is encrypted, and the buffer it was read
into is cleared after. That is not a promise that no copy is left in memory: the key is unsealed from the database
as a string, which the runtime does not let the dashboard clear, so a copy can stay until that memory is reused.

**What it still lets a hub do.** The hub names no recipient, so the most it can cause is this server's archive key
reaching a machine this server already sends its backups to, readable by that machine only. A taken-over hub that
also has `backups.partner` here and a machine of its own on the owner's tailnet could first make that machine a
keeper (7.9.3), then have the key sent to it. And with `apps.transfer` on at the keeper too, the hub decides what
a restore there takes and runs (7.10.7): the key reaching a keeper of this server's lets the hub have any app's
data that this server backs up there restored on that keeper, in a container of the hub's choosing. The switch of
`apps.transfer` says both (7.5).

**Where this differs from the hub's text.** The hub's protocol 2 has the target answer the public half of its own
archive key. This server answers its transfer key instead. On the wire it is the same, one age X25519 recipient
that stays the same while the key does, and it is safer: this server's archive key can leave it (Export key…, or a
`backup.key.seal` when an app moves away from here), and a sealed file waiting in `/transfer` must open with
nothing that has left. The hub's text also has the target make its own archive key here when it has none; this
server makes it in the restore, right before it imports the sender's (7.10.7), which keeps the same promise that
the imported key never becomes this server's own.

#### 7.10.7 `project.restore` (long)

**Availability.** This extension is under test. Release binaries omit `apps.exactRecovery`
and reject both project-bound backups and exact restore selectors. A local test build
(`hublinktest`) must be linked to its configured loopback test origin with maintain scope.
Both peers need the two local grants below. Normal `backup.run` and supervised restores
retain their existing arguments and scopes.

In that test profile the Hub can request `backup.run` with exactly `{jobId, project}` after
both peers advertise support. The link's own command ID and sender identify the reservation.
The encrypted, unfiltered partner job must include each writable production volume
exactly once, without other sources or native dumps. It must have a recovery plan
with the same image. Recheck the job, production release and actual archive at capture
and publication. Empty data, unsupported file types and incomplete manifests fail.
Every volume must have content. Docker can seed an empty named volume from
image files on deployment, unlike a private staging bind mount.
The sender signs the identity, the digest of the authenticated manifest, a keeper-clock
capture bound and the source volumes with their mount targets. Its signed partner
marker also binds `templateDigest`, the prefix `sha256:` and lowercase hex digest
of the decoded blueprint marshalled as Go JSON after clearing only
`provenance.maintainer` and `provenance.reviewedAt`. Keep domains in this comparison.
Missing digests fail closed. The eight-field Hub selector stays unchanged.
The keeper checks the
current pair, signature, metadata and ciphertext before acknowledging. A successful
sender job in `backupJobs` and the corresponding sender in the keeper's `backupPeers`
carry the same optional `archive` described below. Wait for matching evidence on both
links. Relinking, a replaced archive, stale proof or a differing identity blocks selection.

**Verified recovery extension.** With `apps.exactRecovery` on both servers, a maintain link and both
`apps.transfer` and `backups.partner` enabled, the alternative arguments are exactly
`{sender, jobId, template, name, archive, drill}`. The Boolean `drill` is mandatory. The archive holds
`commandId` of the backup, `sender`, `keeper`, `project`, `jobId`, `runId`, `archiveId` and the lower-case
`sha256` of all ciphertext bytes. The top-level fields must agree. A build without an authenticated
receipt reader or a Linux Docker runtime with resource limits leaves the flag out and refuses this form.
The supervised cutoff never participates in this selection.

The exact path needs a self-contained single-image template pinned by digest and retained locally.
Only its own writable named volumes may appear in the complete and unfiltered archive. Supply the
same image's read-only canary command through the sender's backup recovery plan. The image must
declare a Docker health check, have no anonymous volumes, and use only OCI image metadata labels.
Compose, secrets, startup operations, external services, linked databases, and applications needing
deployment variables are outside this profile. The operator must ensure that the canary checks the
application data and the image's health check exercises the application.

The keeper rechecks its current authenticated receipt, capture clock and volume mapping, opens the
sealed manifest and verifies the adopted copy against the pinned digest. The restore test owns
both containers and a private staging directory. Every regular file is compared to a second archive
read. Links, skipped entries and ambiguous roots fail. Both containers have network mode `none`,
no published ports, routes, deployment credentials or production mounts. The checker gets only the
read-only restored copy. The application gets the private volume copies at its own paths.
The Docker health check must pass while the application is running. The keeper removes both
containers, confirms their absence, deletes the workspace and checks the receipt again.
Both extraction paths preserve and verify root ownership and mode on their new volumes.
If Docker creation has an unknown outcome, retain the cleanup record across restart.
An empty container listing alone cannot settle a pending create.

A successful job returns `project`, `state` and `recovery`. The recovery object repeats the complete
`archive` and has `isolated`, `outboundDisabled`, `contentsVerified`, `healthy` and `cleanedUp` all true.
`ageSeconds` and `healthSeconds` count whole seconds from capture and from the start of the job to
the health check. An unknown clock basis or a restore over three hours fails. A drill creates no project,
draft or permanent volume. Its `verified` result and the marker in `hub.apps.after-restore` commit
together after a fresh inventory has confirmed absence. Earlier background reads are discarded.
Sample the keeper again for each marked heartbeat, even if no change was reported.
If the app list changes during collection, sample again. Defer reporting a verified
drill job until the same signed body contains the matching complete inventory.
Timestamp the report after collection. A restart collects again before sending the
marker. Another restore or unlink clears it. The imported
archive and sender key remain under the usual backup retention and key management rules.

After accepting a drill result, Hub signs `project.inventory` on the source with
exactly `{project, environment, afterRestore}`. The last field names the keeper's
restore command ULID. The source records the new inventory command ID for the
current link. Its signed result only confirms that it accepted the request.
The next signed heartbeat must sample the app list again and include
`apps.afterInventory` equal to this **inventory command ID** on the complete
reading. Retain that ID on subsequent complete readings until another request
or unlink. Supersede in-flight older reads and sample again on restart.
Confirm the current production release in the engine before acknowledging,
including on cached readings. A stopped, restarting, unhealthy, replaced or
paused container cannot confirm the source writer.
Hub requires both acknowledgements, verifies the original production writer
and checks the keeper's isolation again before reporting a successful drill.

For a move, only after successful cleanup can the keeper open a new draft or project and restore the
same pinned bytes again to its new volumes. It checks their contents before the first deployment.
A held promotion blocks supervised rewrites as well as competing deployments.
Its volumes carry a separate owner label that precludes reuse by older readers.
The project is reserved until the restore queues its own deployment of the committed plan
revision. No other deployment can satisfy the result. A separate checkpoint envelope
prevents old supervised readers from promoting an interrupted drill.
A restart before promotion repeats verification with the original selector. Once promotion may
have started, an interruption requires manual reconciliation. Never retry over a live writer.
A `deployed` job still needs a subsequent live report.

**Supervised recovery.** The following rules describe the original argument set.

On the target: `{"sender": id, "jobId": int, "notBefore": int, "template": "<JSON>", "name": name}`.

It moves a project with its data from a sender whose backups this server already keeps (the folder 7.9.3 makes).
In the hub's order the sender has stopped the app (`project.stop`, 7.10.3) and then run its partner job once more,
so the archive restored here holds everything the app wrote:

- `jobId` is that partner job's id **on the sender**, as the archive's own record names it;
- `notBefore` is unix seconds, the `finishedAt` of the sender's `project.stop`: no archive whose run began before
  it is restored;
- `template` is what the sender's `project.export` answered;
- `name` is the name the project takes here.

The archive key comes the other way: the sender's `backup.key.seal` left it in `/transfer/archive-key.age` of the
sender's folder here, sealed to this server's transfer key (7.10.6).

It spends the destructive budget. One restore runs at a time. The job's limit is 3 hours.

**Before the job starts**, the command is refused in this order:

| Case | Word |
| --- | --- |
| This server has no backups or no Docker, or cannot keep another server's backups | `not_supported` |
| `sender` is this server | `unsafe` |
| This server keeps no backups for `sender` | `not_found` |
| A project named `name` exists that this sender's restore is not known to have made (the record, below, does not hold it): "choose another name, or delete it on this server if an earlier restore left it unfinished"; one another sender's restore made: "opened by a restore from another sender; choose another name" | `invalid` |
| `template` is refused as 7.10.2 refuses one, is a Compose template, uses a database of the sender's Databases page (`${{database.…}}`), or names as a volume's `from` a volume whose name does not begin with the moved project's slug and a dash | `invalid` |
| No sealed key in `/transfer`, and no key held here opens the final backup: "ask the sender for backup.key.seal" | `not_found` |
| The sealed key is not a regular file of at most 8 KiB (a link, a pipe, a folder), does not open with the transfer key, does not hold exactly one archive key, or holds one that does not open the final backup | `invalid` |
| No finished archive of job `jobId` whose run began at or after `notBefore`: "The final backup has not arrived yet" | `not_found` |
| The final backup is not encrypted; or, with a sealed key, it is sealed to another key than that one; or, without one, it is sealed to this server's own archive key | `invalid` |
| A restore is running | `busy` |

- **What a restore refuses of a template, a move's export refuses first.** A Compose template names its volumes
  per service, which a restore does not map. The rule is `movableTemplate` (`api/hub_apps_restore.go`:
  `restorableVolumes`, and no database of the sender's Databases page). The sender's `project.export` with
  `keepDomain` true holds its own answer to it when the app keeps data (7.10.1, `moveRefusal`), so in the hub's
  order such a move stops before the app is stopped and its final backup taken. This server holds the template it
  is sent to the same rule, since it is the hub's word what was exported. The slug in a `from` is the one the
  project had when its volumes were made: a project renamed since is refused by this rule, at its export.
- **The sealed key is read once**, without following a link and without waiting on a pipe. `/transfer` is checked
  with `Lstat`; the file is opened with `O_NOFOLLOW` and `O_NONBLOCK`, checked with `fstat` to be a regular file
  of at most 8 KiB with one name (a hard link is refused), and read no further than its size. The sender's account owns `/transfer` and could leave
  anything there. The opened key is checked and dropped; the job opens what was read again in its first phase.
- **The final backup** is the newest archive in the folder kept for `sender` that is finished and whose own record
  names a run of job `jobId` begun at or after `notBefore`. Before the job that record is the archive's sidecar,
  which is in the clear; the job opens the archive's manifest and checks it again. An archive with no sidecar is
  not finished, as on the Backups page.
- No sealed key is needed when a key held here already opens the final backup: an earlier ask imported it and
  deleted the file.
- **A plain archive is never restored.** A partner job always encrypts with the sender's archive key (7.9.3), so
  an archive in the clear, or one sealed to a key other than the one the sender handed over, is refused. That is a
  check of what an archive is, not of who wrote it: the sender's account can write an archive encrypted to the
  sender's public recipient, which every sidecar names, with any record inside, and age proves nothing about who
  encrypted a file. What keeps this server safe from what that account writes is that only that account writes the
  folder, so what it writes can spoil only the sender's own move, and that the folder is read and an archive
  extracted only as the points here and below allow.
- The check that no restore runs, the spend and the start of the job happen together: an ask refused as `busy`
  has spent nothing.
- **An ask cut short while it reads the name** (its command's 10 minutes, a relink or a shutdown) while a restore
  runs is `busy`, ahead of the taken name and the rows after it, which it did not reach: the running restore holds
  the name.
- **An ask while a restore runs reads around it.** A restore commits its project, or takes one of the name its
  hub made since it began, and then records it as its own; the name is read only before the one or after the
  other, after a restart too, so the project a running restore opened is never answered to its sender as a name
  another took, unless that restore failed first, when the project is left as nobody's. When the restore that ran
  as the command arrived ends before the job would start, or before a finished move is answered, everything is
  read again, once, and the answer is the one to what it left. A look at the running restore that fails fails the
  ask.

Otherwise the result is `succeeded` with `{"job": true}`, and the work goes on as a job (7.7). Its phases are the
hub's words, in order:

1. **`importing`**.
   - The target makes sure it has an archive key of its own first (as a backup job would). Then it imports the
     opened key with `ImportArchiveKey`, as a key that opens archives, never as this server's own. A key imported
     onto a server with none becomes its own, so this order matters, and an import that would still have become
     its own fails the job with `unsafe`. The opened key is held only in memory until `ImportArchiveKey` seals it
     with the master key. It is never written in the clear, logged, or put in an error, the job's data or its
     resume state. Audited as `backup.key.import`. Then `/transfer/archive-key.age` is deleted from the sender's
     folder.
   - The kept folder is read as a local destination: every name is checked with `Lstat`, opened with
     `O_NOFOLLOW` and `O_NONBLOCK`, and read only if it is a regular file with no other name on this host (a
     hard link), no further than its size when opened. A link, a pipe or a hard link the sender's account left
     there is neither followed nor read. The folder is listed in pieces, at most 100,000 names of any kind, and
     one listing reads at most 128 MiB of manifests in all, newest archive first; an archive past that is listed
     without its manifest and is not finished.
   - The final backup must open here, and its manifest must name job `jobId` and a run begun at or after
     `notBefore`; otherwise the job fails with `not_found`. For each volume the template writes to (its volumes
     that are not read-only), the archive's root holding the sender's copy is the root whose volume is the one the
     template's `from` names (7.10.1), whatever shape that name has: a project opened from a template names its
     volumes `<project slug>-<16 hex>-<template volume>`, one made from an image on the New project page
     `<project slug>-<8 hex>-<purpose>`. Before the job each `from` was held to the moved project's slug: the one
     its name gives a volume (the template carries the name `project.export` gave it), or the template id's,
     followed by a dash. A template that names no `from` (one exported before it was set) is matched by the name a
     template's project gives a volume, `<project slug>-<16 hex>-<template volume>`, with that slug. So a root of
     another app is never taken from a template its own export made, whatever else the archive holds. A volume
     the archive does not hold fails the job with `not_found` ("the final backup holds no copy of volume …"), with
     nothing changed yet; two roots that could be it fail it with `invalid`, since a guess could restore another
     app's data.
   - `Runner.Import` adopts the archive with the sender as its origin and keeps a copy in
     `<data dir>/hub-restores/<sender>`, owned by the dashboard. The restore reads only that copy, never the
     folder the sender's account can still write. An archive adopted by an earlier attempt is reused only when
     the run it made is that archive of this folder, with its copy here that still proves its digest. An archive
     whose record names a run imported from elsewhere, or one imported on the Backups page without a copy, fails
     the job with `invalid`: "remove that imported backup on the Backups page, then ask again". A copy an import
     left before its run was recorded is replaced. Imported archives are the sender's record, listed apart from
     this server's own (7.8.2), and the Backups page never restores one in place: its manifest, which names the
     paths, is the sender's word. Audited as `backup.import`, with the number of database dumps it holds in the
     detail.
2. **`restoring`**.
   - The restore records first that this sender's restore owns `name` (the record, below). A project of that name
     that the record did not already name, and that was not committed from a draft the hub opened since the job
     began, is someone else's: the job fails with `invalid`, and it is never adopted nor written to. A project
     the record already names is taken by its id, whatever a person changed of its values or its template's
     version since, and nothing more is opened. If its volumes are still to be written (they were not, or its app
     has not run since they were) and it mounts nothing where a volume of the template belongs, the job fails with
     `invalid` and writes nothing ("… no longer mounts a volume at …"), rather than restore data beside the app.
     Otherwise the
     template is kept as 7.10.2 keeps one, and a draft is opened and checked as it describes. The draft is **committed without
     its first deployment**, so the project exists and its volumes have their names (the volume the committed
     plan mounts at the template volume's path, `<project slug>-<16 hex>-<template volume>` for a project opened
     from a template), and the record names that project by its id. If a person must finish it (a secret, or a
     blocking finding), it stays a draft. Its volumes are still restored, under the names the draft's commit
     gives them while it keeps the name, so the owner's commit deploys it with its data.
   - Each volume is restored **into the volume the new project mounts at the same path**. It is never restored
     "in place" under the sender's name, and never into a path an archive's manifest names: the archive's root
     for that volume is extracted into the volume's directory and nowhere else, with the owners the archive
     recorded. That root must be a directory: a root of any other kind, a link above all, fails the job and
     nothing is written through it. Nothing is written through a link at the volume's directory either. The
     volume's directory is held to the file roots before anything in it is removed. All of a template's volumes
     are restored in one pass over the archive, and only what the restore writes counts against its bounds, never
     the archive's other roots: the room the volumes' filesystem has less 256 MiB, and the inodes it has free less
     a twentieth of all it has (on a filesystem that keeps no count of inodes, one entry for each 4 KiB of that
     room). The Backups page's bound of 200,000 entries is not this one: a volume of a mail or photo app holds
     more. Passing over an entry the restore does not want reads all of it, whatever size the archive gives
     it, so the archive is read only while the job's context lasts: the job's time limit, and its cancelling,
     hold inside one entry too.
   - Every volume is checked before any is made or emptied. A volume that does not exist is made, before a byte
     is written, only while the restore may write it (as below), with three labels:
     `io.just-dashboard.hub-restore.sender`, `io.just-dashboard.hub-restore.project` (the name), and
     `io.just-dashboard.hub-restore.for`, which names what the record holds: `project:<id>` for the project it
     committed, `draft:<id>` for the draft it left.
   - A volume that exists without all three labels, the last naming the very project or draft the record now
     names, fails the job with `unsafe`, even an empty one, and nothing is written to it. So a volume a person kept
     when deleting a restored project is never written by a later restore of the same name, whose project is
     another. One that an earlier restore of this name from this sender made, for a project or a draft that is
     not the one this restore opened (a draft a person discarded, a project deleted with its volumes kept, or one
     renamed and still running), says so and leaves the choice to a person, since whether an app wrote to it
     cannot be known here: "Choose another name, or, if the volume is no longer needed, remove it on this server's
     Docker page and ask again". While a container mounts it, only another name is offered. One with them, which an earlier ask of this restore made, is emptied and written again only while
     the record still holds `name`, its project (if one is committed) has never had a deployment run of any kind,
     and no container mounts it. Otherwise the job fails with `unsafe` and nothing is written.
   - Audited as `backup.restore`, one entry naming the volumes written, with the bytes and entries.
3. **`deploying`** (not for a draft). Unless the environment already has a live release, the first deployment is
   queued under `hub-<command id>` and audited as `deploy.run.request`. The job waits up to 30 minutes for it to
   end; any end but success fails the job, with the project and its restored data in place.

**A database that is not the app's own** is not moved. A template that uses a connection of the sender's
Databases page is refused before the job: a dump restores into a connection that must exist here, with
credentials only its owner types. A database that runs as one of the app's own containers keeps its files in a
volume and moves with it, whole, because the sender was stopped before its final backup. A dump the archive also
holds is not restored; the owner restores it from the Backups page into a database they choose.

Two limits follow from moving files and never a secret:

- **A database's own accounts move with its files.** A database template's generated password is generated anew
  on the target (7.10.2), but the restored data directory still holds the sender's accounts and their passwords,
  so the target's variable does not open it over the network. The owner sets the account's password on the target
  to the variable's value (or the variable to the sender's) before an app connects with it.
- **The paths are the Backups page's.** The kept folder, `<data dir>/hub-restores` and Docker's volume directories
  are read and written through the same permitted roots as every backup path (`JD_FILE_ROOTS`, `/` by default).
  A server whose roots leave one of them out fails `importing` or `restoring` with "path is outside the permitted
  roots".

Job data, at most 1 KiB, with `volumes` 0 to 1000 and `bytes` 0 to 2^53 − 1. A draft names no `project`, since
none exists yet:

```json
{ "state": "deployed", "project": "shop", "path": "/deploy/9", "volumes": 2, "bytes": 52431 }
{ "state": "draft", "path": "/deploy/new?draft=…", "volumes": 1, "bytes": 4096 }
```

**The record.** A record that cannot be read stops every restore with an error and is never written over, since
read as empty it would lose what keeps a person's project from being written over. `settings['hub.apps.restores']`
keeps, by name: the sender, the command, the ask's `jobId` and
`notBefore`, the id of the project it committed (0 while there is none) or of the draft it left, the archive its
volumes were written from, whether they were (never set for a draft), how many bytes, and the answer once it
ended. A record **holds** only while what it names still carries the name: the live project named `name` is the
project of that id, or, with no project id, no project has that name. A record that no longer holds is dropped the
next time the setting is written, and so is one that made no project and leaves no waiting draft, after 7 days.

**Asking again** never loses data an app has written:

- After a restart, the job goes on from the phase it reached (7.7). One cut short before the key was imported
  fails with "ask for the restore again"; the sealed file is still in `/transfer`.
- The same ask (`sender`, `jobId`, `notBefore` and `name`) once it ended answers a job that succeeds at once with
  the same data, spends nothing and changes nothing, while its project, or its draft, is still there.
- After a failure, an ask spends again and runs each phase again, each a no-op where it is done: the key and the
  adopted archive stay, the project the record names is taken again by its id, a waiting draft is the same
  draft, and a deployment already live is not queued twice. The volumes the failed ask made are written again
  only while its project has never had a deployment run. Once it has (a deployment that started its container and
  then failed, say), the same ask goes straight to `deploying`, and an ask whose final backup is a newer one is
  `refused` with `unsafe`: "delete shop on this server to restore it from the newer backup".
- A draft a person committed, or a project a person made under the name after the restore's project was deleted,
  is not the record's: the ask is `refused` with `invalid` and nothing is written. The same answer meets a project
  the job committed but could not record before it was cut short: nothing tells it from a person's, so the owner
  deletes it and the ask is sent again.

**Left behind when it fails halfway**, and said in the job's `error`: the sender's archive key (Backups lists it
among imported keys), the adopted backup, the draft or the project, and the volumes it made. Nothing of it runs
unless the deployment itself started, and nothing on the sender is touched.

A failed job carries its phase in `error` (`restoring: volume … is already on this server and this restore did not
make it; nothing was written to it`) and `data.reason` where one fits:

- `unsafe` for a volume that holds someone else's data, that an app may have written, or that is in use;
- `not_found` for a backup that has not arrived, or that holds no copy of a volume;
- `invalid` for archives that cannot be told apart or adopted, a key that does not open them, a project
  someone made under the name while the restore ran, or a project that no longer mounts a volume of the template;
- no word when this server already holds the 64 imported archive keys it keeps ("the sender's archive key could
  not be kept: this server already holds 64 imported backup keys").

**The domain** is the owner's own step on the target: the project's domain and its DNS record. No kind here
changes DNS.

**What the hub decides.** The template is the hub's word. Which app's data is restored is what its name and its
volumes' `from` say, and the app it runs in is its image. The slug rule above keeps an honest hub's move of one app
from taking another's volume; it is a rule about the names a template gives itself, not a proof of whose a volume
is, and cannot hold a hub that writes the template itself. `notBefore` is the hub's word as well: this server
cannot know when the sender's app stopped. With `apps.transfer` on at both
ends, whoever controls the hub can have any volume that the sender backs up to this server restored here, into
a container of their choosing, deployed at once (`state` `deployed`). The switch says so (7.5). Closing that would
take a restore that commits and never deploys, which the hub's move is not built on.

**Where this differs from the hub's text.**

- The sealed key opens with this server's transfer key, not its archive key (7.10.6).
- The hub's text has a second ask first delete the volumes and the draft that a failed one made. Here nothing is
  deleted. A volume the failed ask made is emptied and written again only while its project has never run, a
  project it committed is reused, and a waiting draft is the same draft. The second ask still starts from what the
  backup holds, which is what the hub's rule is for, and nothing an app may have written is ever written over.
  A second ask for a project the failed one committed takes that project as it is: the template sent again is
  checked, and not applied a second time.
- The hub's text refuses any project named `name`. Here a project this sender's restore made, which the record
  still holds, is not refused, so an ask after a failure can go on.

### 7.11 Public site checks (`site.check`, hub 1.4)

Just Hub can ask up to three other servers to check a public page after two consecutive failures
from its own network. Each signed command asks for one observation from the receiving server. The
dashboard never schedules a repeat. A new command with a new id makes a new observation.

| Kind | Exact keys of `args` | Scope | Capability | Long | Spends |
| --- | --- | --- | --- | --- | --- |
| `site.check` | `{"url": url, "expect": expect, "word": word, "timeout": int, "certValid": bool}` | operate | `site.check` | no | no |

Only the hub link runs this kind. The switch **Check public sites for the hub** is off by default.
Its hint reads “This server opens the addresses the hub names, from its own network, and says what
it saw. It never opens a private, loopback or tailnet address.” The audit action is
`hub.command.site.check`. The target of a parsed command is the URL's host, including any port.

#### 7.11.1 Arguments

All five keys are required. At step 12 a missing, extra or invalid argument gives `refused` with
`data.reason` of `invalid`. No DNS lookup occurs during argument validation.

- `url` is text (5.3) of at most 2048 bytes with no spaces. It must specify `http` or `https` and
  a host, with no user information or fragment. An explicit port is from 1 to 65535. IP literals
  must be public under 7.11.3. A DNS name has up to 253 characters excluding an optional final dot.
  Each label has 1 to 63 ASCII letters, digits or inner hyphens. Send internationalised names in
  their `xn--` form. The final label cannot be `localhost`, all digits, or `0x` followed only by
  hex digits, ignoring case. This excludes alternate IPv4 spellings such as `127.1` and `0x7f000001`.
- `expect` is a string. A class from `"1xx"` to `"5xx"` matches the first digit. A single status
  from `"100"` to `"599"` matches exactly.
- `word` is `""` to skip the body, or 1 to 128 characters under the text rule of 5.3. Match its
  UTF-8 bytes literally, with case significant, in the first MiB of the final response body.
- `timeout` is an integer from 1 to 30 seconds for the whole run, including name resolution,
  connections, TLS, redirects and reading the body.
- `certValid` is a boolean. With `true`, every HTTPS hop requires a certificate valid now for that
  host and trusted by the system. With `false`, skip certificate verification and still report the
  final HTTPS certificate's expiry.

#### 7.11.2 Request

Send one GET without a body with `Accept: */*` and `User-Agent: just-dashboard/<version> site-check`.
Use TLS 1.2 or newer for HTTPS. Never use credentials, Authorization, cookies, the environment's
proxy, a cache or a kept connection. Read at most 64 KiB of response headers. Close each response
without reading its body unless it is the final response, the status matches and `word` is set.
Then read up to 1 MiB and close the connection. A 101 has no HTTP body. Never search an upgraded
connection for the word.

Follow at most five redirects. Only 301, 302, 303, 307 and 308 with a nonempty `Location` count.
Resolve relative references against the current URL and discard the fragment. Count each hop up to
five, including a refused target. Apply the URL and address rules again before each new GET, even
when the name stays the same. A non-public IP or `localhost` (including a subdomain) gives `blocked`
even when that target also has credentials, a disallowed scheme or an out-of-range port.
A sixth redirect or any other invalid destination, including credentials or another scheme, gives
`redirects`. Never report an intermediate response as the final one.

#### 7.11.3 Public addresses

Before connecting on **every hop**, resolve the host for both IP families. Check **every** address
returned before attempting any connection. One non-public answer blocks the entire hop. If they
all pass, connect only to numeric addresses from that answer, without another lookup. Keep the
original host for HTTP and TLS. Apply the same checks directly to a literal.

Reject a zone, including on a mapped address. Unmap IPv4-mapped IPv6 (`::ffff:0:0/96`) and judge
the IPv4 address inside. Require global unicast and exclude all of these ranges.

- IPv4 excludes `0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`,
  `172.16.0.0/12`, `192.0.0.0/24`, `192.0.2.0/24`, `192.88.99.0/24`, `192.168.0.0/16`,
  `198.18.0.0/15`, `198.51.100.0/24`, `203.0.113.0/24`, `224.0.0.0/4` and `240.0.0.0/4`.
- IPv6 excludes `2001::/23`, `2001:db8::/32`, `2002::/16` and **everything outside** `2000::/3`.
  That includes `::/96`, `::ffff:0:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`,
  `fc00::/7` (including the tailnet's `fd7a:115c:a1e0::/48`), `fe80::/10`, `fec0::/10` and `ff00::/8`.

#### 7.11.4 Answer

A completed observation is `succeeded`, including a blocked hop, a network failure or a page that
failed the check. The ordinary scope and argument refusals apply. The switch being off gives
`refused` with `capability_off`, and a host unable to make the request at all gives `refused` with
`not_supported`. Reserve `failed` for a dashboard error. The result's `data` stays within 8 KiB (7.3.1).
The hub drops unknown or invalid fields individually.

| Field | Value |
| --- | --- |
| `ok` | Required boolean. True when the status matched and any requested word was found |
| `redirects` | Required integer from 0 to 5 |
| `status` | Final HTTP status from 100 to 599, absent without a final response |
| `ms` | Integer from 0 to 30000, from the start to the final response headers, absent without a final response |
| `word` | Boolean only when a word was requested and the body read |
| `certExpiresAt` | Expiry of the final HTTPS response's leaf certificate in Unix seconds |
| `failure` | One of the following strings when `ok` is false, absent on success |

| Failure | Meaning |
| --- | --- |
| `dns` | No address resolved |
| `connect` | No connection succeeded or the connection failed while reading the response |
| `timeout` | The run exceeded its time limit |
| `tls` | The TLS handshake failed |
| `certificate` | Certificate verification failed with `certValid` on |
| `blocked` | An address failed 7.11.3 or a redirect named localhost |
| `redirects` | More than five redirects or an invalid redirect target |
| `status` | The final status did not match, whatever the body holds |
| `word` | The requested word was missing from the first MiB |

#### 7.11.5 How the hub uses the result

The hub gives the command a two-minute lifetime. A result with `ok: true` says up. With `ok: false`
it says down, except that `blocked` gives no verdict. A missing `ok`, a refusal, a failed command or
no reply within 150 seconds of sending also gives no verdict. The hub calls the site down if at
least one server reports down or none can answer. Otherwise it marks the check disputed and asks
again at most once per ten minutes while its own checks keep failing. Its next successful check
clears the dispute. It sends no further commands while the site is up or down.

The first Just Dashboard release for this kind is **0.9.23**. Apply 7.4 with one refinement. A
protocol 2 server missing the capability needs Just Dashboard 0.9.23 or newer if its version is
older, comparing version components numerically. From 0.9.23 on, the missing capability means
“Turned off on this server”. A server advertising the capability qualifies regardless of version,
subject to scope. Skip an ineligible server and count it as unable to answer.

### 7.12 Deployment log drain

Both commands require `operate` and `logs.drain`, spend the hub's destructive budget and finish inline.
The server checks the link, scope and grant again in the transaction that changes the drain.

- `logs.drain.set` takes exactly `{"endpoint":"https://<hub>/api/ingest/v1/logs","token":"jhl_…","streams":["output","requests"]}`.
  The endpoint must equal the stored HTTPS origin followed by that literal path. A mismatch is
  `refused` with `bad_args` in the error and `{"reason":"invalid"}` in data (7.3.2's closed vocabulary).
  The token is `jhl_` followed by 32 bytes encoded as unpadded base64url. The dashboard seals
  `Authorization: Bearer <token>` as the only header of an enabled HTTP drain named *Just Hub* for
  every project. Repeating setup replaces that link's settings and re-enables the same drain.
  A manual drain of the same name causes an `unsafe` refusal. Success returns `{"drain":<id>}`.
- `logs.drain.remove` takes `{}` and returns `{"removed":true}` or `{"removed":false}` if absent.
  It can only remove the linked hub's drain.
- The optional heartbeat key `logDrain` carries `{"set":true,"lastSuccessAt":<Unix seconds>,"lastError":<string>}`.
  Missing status values are `null`. A paused drain still counts as set. With no managed drain the
  server reports `false` and two nulls. No header or destination response text is reported.

Turning the switch off stops both commands and omits the heartbeat key. A configured drain keeps
sending over the link's pinned transport until paused, removed or disconnected. See
[delivery and unlink](../deployments/log-drains.md#the-linked-hubs-drain).

### 7.13 Approved scripts

The original Dashboard administrator (user 1, enabled and still an administrator) turns on
`script.run` in a local session and separately saves and approves each definition for this link.
The root heartbeat key `approvedScripts` is a sorted list of at most 32 unique IDs at `maintain`,
outside the shared budget. An empty list withdraws all approvals. Missing or unreadable means no
authority. Each entry is exactly the signed command's `args`. The shared example from Just Hub's
`docs/approved-scripts.md` is

```json
{"id":"check-storage","revision":"7ca203167ca203167ca203167ca203167ca203167ca203167ca203167ca20316"}
```

The ID matches `^[a-z][a-z0-9._-]{0,63}$` and names one locally installed `.sh` file. The revision
is lowercase hex SHA-256 of the NUL-separated sequence `jd-script-v1`, ID, `25m0s`, every element
of `api.scriptPolicy` in order, and the exact UTF-8 file contents, with no added terminator. That
policy includes the interpreter, environment, execution identity and systemd limits. A random unit
name identifies an invocation. The local pin also checks device, inode and change time. Edits,
replacement or policy changes invalidate the approval. Disabling or unlinking deletes the pins.

Only files in `/etc/just-dashboard/hub-scripts` are considered. The host checks each directory and
file for root ownership, no group or other writes and no symbolic links. It accepts regular files
with one link, 1 to 65536 bytes, no control or formatting characters except LF and tab, at most
128 directory entries in total. The dashboard rechecks link, switch, scope, account, pin and file
after claiming the job and launches from the checked bytes. There are no parameter overrides.
The transient systemd service runs `/bin/sh -s` as a dynamic user with a fixed PATH, private network
and temporary storage, protected system and home paths, at most 32 tasks, 256 MiB and 50% of a CPU.

`script.run` spends the destructive budget, allows one running job, and uses the standard command
replay record. A disabled switch gives `capability_off`. A missing, changed or revoked definition gives
`not_found`. Acceptance returns `succeeded` with `data: {"job":true}`. The `jobs` entry for that command
uses `running` as its phase. Success has no payload. Failure reports only `data.reason`, including
`budget` at the local deadline of 25 minutes (Hub waits 30), `invalid` on unsuccessful exit and
`unsafe` on interruption. A restart stops the recorded unit and fails the job without replay. Output is discarded. The audit
records `hub.command.script.run` and `hub.script.finish` by command and revision.

## 8. The dashboard side

### 8.1 `GET /api/v1/hub/hello`

The hub's discovery probe. No sign-in, but inside `/api/v1`, so the network allowlist runs first (invariant 1),
and under the API rate limit per address. `Cache-Control: no-store`. It answers `200`:

```json
{"product":"just-dashboard","protocol":1,"hub":"available"}
```

| Field | Values |
| --- | --- |
| `product` | Always `just-dashboard` |
| `protocol` | The hub link protocol version this dashboard speaks: `1` |
| `hub` | `available` (no hub link and no request), `pending` (a request is waiting) or `linked` |

It never carries the version, the host name, the hub's URL or anything else. It is not mounted when
`JD_HUB_LINK=false` or in agent mode, so those answer `404` as an older dashboard does.

**How the hub uses it.** For each online Linux peer, `GET https://<peer MagicDNS name>:<port>/api/v1/hub/hello`
with a 2-second timeout, trying 8443, then 8444 to 8446. `200` with this body: a dashboard that can link. `404`
here but `200 {"status":"ok"}` at `/healthz`: a dashboard older than 0.8.5, shown as "Update this dashboard to
0.8.5 to connect". The probe sends nothing secret. The hub may accept a certificate it cannot verify for the
probe only, and must then mark that result unverified; linking itself never depends on the probe.

**Starting a link from the hub.** The hub's Connect button opens, in a new tab,
`<endpoint>/dashboard/hub?connect=<hub host>`, for example
`https://vps-07749119-vps-ovh-net.tailed39ba.ts.net:8443/dashboard/hub?connect=hub.tailed39ba.ts.net`. Anyone
on the tailnet can send an administrator such a link with a look-alike name, so the page treats `connect` as a
suggestion. It fills in `https://<hub host>`, says that the address came from a link and to check it is the hub
they meant, shows the hub's machine and its owner from `GET /dashboard/hub/check` (8.2), and leaves the scope
unselected: the administrator must choose one before Connect is enabled. It shows exactly what the hub will see
and be able to do at the chosen scope, and does nothing until a server administrator presses Connect. The hub's
new tab is often signed out; the dashboard then sends it to sign in and back to this address afterwards (this
address only, rebuilt from its `connect` value, so a link someone else wrote cannot send a fresh sign-in anywhere
else).

### 8.2 `/api/v1/dashboard/hub`

| Route | Who | Does |
| --- | --- | --- |
| `GET /dashboard/hub` | Any signed-in principal (session or API key, any role). The `admin` part only for `system.admin` | The status below |
| `GET /dashboard/hub/check?url=<url>` | `system.admin`, session only | Apply the URL rule (2.2 steps 1 to 8) without starting anything. `200 {"hubUrl", "machine", "testOrigin"}`, below. Errors as Connect's URL-rule errors. Not audited |
| `POST /dashboard/hub` `{"url", "scope"}` | `system.admin`, session only | Connect. Audited `hub.link.begin`, with the hub node in the detail |
| `DELETE /dashboard/hub/request` | `system.admin`, session only | Forget the pending request (`204`). Audited `hub.link.cancel`. The hub is not told; the request expires there |
| `PUT /dashboard/hub/scope` `{"scope"}` | `system.admin`, session only | Change the scope. Audited `hub.link.scope`. The next heartbeat tells the hub |
| `DELETE /dashboard/hub` | `system.admin`, session only, `s.destructive` | Disconnect. `200 {"hubNotified": bool}`: whether the hub was told, since the link is cleared either way and a hub that was not still lists the server until it is removed there. Audited `hub.unlink` with `hubNotified` |
| `POST /dashboard/hub/sync` | `system.admin` (an API key may) | A heartbeat now, then the status |
| `DELETE /dashboard/hub/signin/{userId}` | `system.admin`, session only | Remove one account's sign-in grant (`204`). Audited `hub.signin.revoke` (section 9) |
| `GET /dashboard/hub/scripts?serverId=…` | Local owner session, `maintain`, `script.run` on | Uncached `{serverId, identity, limits, scripts}`. Each script has `id`, `revision`, `source`, `saved` and `approved`. Audited `hub.script.review` |
| `PUT /dashboard/hub/scripts/{id}` | Same | `{serverId, revision, approved}`. Save with false, approve a saved revision with true. `204`, or `409` on a stale review. Audited `hub.script.save` or `hub.script.approve` |
| `DELETE /dashboard/hub/scripts/{id}?serverId=…&revision=…` | Same | Forget the matching pin, leaving the file alone. `204`. Audited `hub.script.revoke` |
| `PUT /dashboard/hub/capabilities/{name}` `{"on": bool}` | `system.admin`, session only, never a hub session, never the assistant | Turn one capability of protocol 2 on or off for the stored link (7.5), then the status. `404 not_found` for a name this build does not offer, `409 not_linked` with no link, `403 hub_link_disabled` with `JD_HUB_LINK=false`. Audited `hub.capability.on` or `hub.capability.off`, the name as the target, `changed` in the detail |

"Session only" means an API key is refused with `403 session_required` (`httpx.RequireSession`): an API key
must not be able to hand this server to a hub or take it back. A hub session (9.9) is refused with
`403 hub_session_not_allowed` on `POST /dashboard/hub`, `DELETE /dashboard/hub/request`,
`PUT /dashboard/hub/scope` and `PUT /dashboard/hub/capabilities/{name}`; it may disconnect, sync and remove
grants, which only take power away from the hub.
The `GET`s sit with the other every-role reads of the `/dashboard` group (`check` with `system.admin` added);
the rest sit in its `system.admin` part.

**The check.** `GET /dashboard/hub/check` answers:

```json
{
  "hubUrl": "https://hub.tailed39ba.ts.net",
  "machine": { "id": "nK7f2QbPaa21CNTRL", "name": "hub.tailed39ba.ts.net", "owner": "wayy01@github", "tags": [] },
  "testOrigin": false
}
```

`machine` is left out when tailscaled could not be asked, and the page then says the machine was not checked.
`owner` is the node owner's login; a tagged node has `owner` left out and its tags in `tags`. The Settings page
calls it as the address is typed or filled in, and shows "hub.tailed39ba.ts.net, a machine of wayy01@github" (or
"tagged tag:server") next to the address before Connect.

**Errors.**

| Status | `code` | When |
| --- | --- | --- |
| `400` | `bad_request` | `scope` is not `observe`, `operate` or `maintain`, or the body is malformed |
| `400` | `hub_url_invalid`, `hub_url_not_tailnet`, `hub_url_same_host`, `hub_not_on_tailnet` | The URL rule, 2.2 |
| `403` | `hub_link_disabled` | `JD_HUB_LINK=false` |
| `409` | `already_linked` | Connect while linked to a hub. One hub per server: disconnect first |
| `409` | `link_pending` | Connect while a request is waiting |
| `409` | `not_linked` | Scope, disconnect or sync with no hub link |
| `409` | `hub_url_refused` | Sync while the link is idle: the stored hub URL fails the rule now (2.2), or the hub's machine changed (2.4) |
| `403` | `hub_session_not_allowed` | A hub session (9.9) on Connect, cancel or a scope change |
| `502` | `hub_unreachable` | The hub could not be reached, refused the request, or answered with something that is not protocol 1. The message says which |

**The status.** `GET`, and the `200` answers of `POST`, `PUT` and `sync`, return this shape. Optional fields are
left out, never `null`. Times are RFC 3339 in UTC. The example shows every field at once; a real answer carries
only the ones its state allows, as the table after it says.

```json
{
  "enabled": true,
  "state": "linked",
  "hubUrl": "https://hub.tailed39ba.ts.net",
  "hubName": "hub",
  "scope": "maintain",
  "reachable": true,
  "lastHeartbeatAt": "2026-11-05T10:00:00Z",
  "heartbeatSeconds": 15,
  "idle": true,
  "fleet": [
    {
      "serverId": "7a0d3c1e-0000-4000-8000-000000000002",
      "name": "vps-07749119-vps-ovh-net",
      "endpoint": "https://vps-07749119-vps-ovh-net.tailed39ba.ts.net:8443",
      "state": "online",
      "version": "0.8.5",
      "self": true,
      "lastSeenAt": "2026-11-05T10:00:00Z"
    }
  ],
  "notices": [
    {
      "id": "update-0.8.6",
      "level": "info",
      "title": "Update ready on 1 server",
      "body": "0.8.6 is out. vmi3690758 can install it from Just Hub.",
      "href": "https://hub.tailed39ba.ts.net/updates",
      "at": "2026-11-05T09:58:00Z"
    }
  ],
  "signIn": {
    "enabled": true,
    "offered": true,
    "users": ["owner"],
    "mine": { "hubUser": "owner", "since": "2026-11-05T09:00:00Z" }
  },
  "admin": {
    "fingerprint": "21fe:31df:a154:a261",
    "testOrigin": "http://127.0.0.1:43180",
    "request": {
      "hubUrl": "https://hub.tailed39ba.ts.net",
      "userCode": "K7QM-29XD",
      "approveUrl": "https://hub.tailed39ba.ts.net/servers/add/?request=2c9e41d7-0000-4000-8000-000000000001",
      "expiresAt": "2026-11-05T10:15:00Z",
      "scope": "maintain",
      "hubMachine": { "id": "nK7f2QbPaa21CNTRL", "name": "hub.tailed39ba.ts.net", "owner": "wayy01@github", "tags": [] }
    },
    "link": {
      "serverId": "7a0d3c1e-0000-4000-8000-000000000002",
      "linkedAt": "2026-11-05T09:00:00Z",
      "linkedBy": "ion",
      "hubMachine": { "id": "nK7f2QbPaa21CNTRL", "name": "hub.tailed39ba.ts.net", "owner": "wayy01@github", "tags": [] },
      "lastError": "the command poll failed: the hub answered HTTP 503",
      "lastCommand": {
        "id": "01JB0000000000000000000011",
        "kind": "container.restart",
        "status": "succeeded",
        "issuedBy": "owner",
        "at": "2026-11-05T09:59:03Z"
      },
      "hubKeys": [ { "kid": "hub-2026-11", "fingerprint": "39f7:13d0:a644:253f" } ],
      "updatePolicy": { "auto": "patch", "window": { "start": "03:00", "end": "05:00" } },
      "lastSnapshot": { "protocol": 1, "sentAt": 1761350400, "server": { "name": "vps-07749119-vps-ovh-net" } }
    },
    "lastOutcome": { "result": "denied", "at": "2026-11-05T08:00:00Z", "message": "the request was declined in the hub" },
    "grants": [ { "userId": 1, "username": "ion", "hubUser": "owner", "since": "2026-11-05T09:00:00Z" } ]
  }
}
```

| Field | Who sees it | Meaning |
| --- | --- | --- |
| `enabled` | everyone | `JD_HUB_LINK`. When `false` only `enabled` and `state` are sent, and the page explains the switch |
| `state` | everyone | `unlinked`, `pending` or `linked` |
| `hubUrl` | everyone | The stored hub URL, when pending or linked |
| `hubName` | everyone | `owner.label` from the approval, when linked |
| `scope` | everyone | The scope held, when linked |
| `reachable` | everyone | When linked: the last heartbeat succeeded, no heartbeat has failed since, and it is younger than three intervals |
| `lastHeartbeatAt` | everyone | When linked and one has succeeded |
| `heartbeatSeconds` | everyone | When linked: the interval the hub set (4.2, 4.3), clamped to 10–600 as the heartbeat loop clamps it. The page says how often the server reports in it |
| `idle` | everyone | `true`, only while the stored link is idle (2.2 "When the rule runs", 2.4); left out otherwise. The reason is `admin.link.lastError`. While it is set no page offers the stored hub URL as a link: after "the hub's machine changed" it answers on a machine this server refused |
| `fleet`, `notices` | everyone | The cached reply (section 6) with times as RFC 3339. `[]` before the first reply. Only when linked |
| `signIn.enabled` | everyone | `JD_HUB_SIGNIN` |
| `signIn.offered` | everyone | The last reply carried `signIn` |
| `signIn.users` | everyone | Its `users`, or `[]` |
| `signIn.mine` | everyone | The calling account's own grant, if it has one |
| `admin` | `system.admin` | Left out for everyone else |
| `admin.fingerprint` | | The hub link identity's fingerprint, once it exists |
| `admin.testOrigin` | | Only when `JD_HUB_LINK_TEST_ORIGIN` is set |
| `admin.request` | | When pending. `hubMachine` is the hub node 2.2 step 8 found, left out when it was not checked |
| `admin.link.canManageScripts` | | True only for the original administrator in a local session when this build offers `script.run`. Only this session may also change its switch |
| `admin.link.capabilities` | | Protocol 2 (7.5): every capability this build offers, in the table's order, as `{"name", "words", "honest", "on", "by"?, "since"?}`, with who turned it on and when while it is on. Absent when the build offers none |
| `admin.link` | | When linked. `lastSnapshot` is the exact body of the last heartbeat sent, so the page shows what is shared and not a description of it. `linkedBy` is the account that connected, or `cli`. `hubMachine` is the pinned hub node (2.4), left out until one is recorded. The page shows each `hubKeys[].fingerprint` with "compare with the key fingerprint on the hub's Settings page". `lastError` is the last heartbeat's failure, else the last command poll's; a poll's failure is cleared once a poll has been held 2 seconds, since the hub answers a failure at once and holds only a poll it took (4.4) |
| `admin.lastOutcome` | | When unlinked and the last request ended without a link: `denied`, `expired` or `failed`; or the last link was removed in the hub (8.9): `removed`, with the message "the server was removed in the hub" |
| `admin.grants` | | Every account's sign-in grant (section 9) |

### 8.3 The `hub` field on `GET /auth/session`

The shell reads it before its first paint and renders hub features only when it is there. It is present only
when the session is fully authenticated (`authenticated: true`), `JD_HUB_LINK` is on, and a hub link is stored.
It is never sent to a session that owes a second factor or a password change, or to nobody. The example
shortens `user`.

```json
{
  "authenticated": true,
  "user": { "id": 1, "username": "ion" },
  "capabilities": ["system.admin"],
  "needsTotp": false,
  "needsEnrollment": false,
  "require2fa": false,
  "hub": {
    "linked": true,
    "name": "hub",
    "url": "https://hub.tailed39ba.ts.net",
    "reachable": true
  }
}
```

| Field | Type | Meaning |
| --- | --- | --- |
| `hub.linked` | bool | Always `true` when `hub` is present. The frontend gates on `auth.hub?.linked` |
| `hub.name` | string | The hub's name (`owner.label`) |
| `hub.url` | string | The stored hub URL, for "Open Just Hub" |
| `hub.reachable` | bool | As `reachable` in 8.2 |
| `hub.idle` | bool, optional | `true` only while the link is idle, as `idle` in 8.2; the shell then offers no link to `hub.url` |

In Go this is a field `Hub *hubLinkSession` on `authStatus`, with the tag `json:"hub,omitempty"`. In TypeScript
it is `hub?: { linked: true; name: string; url: string; reachable: boolean; idle?: true }` on `AuthStatus`. The
fleet and notices come from `GET /dashboard/hub`, not from here, so this field stays small.

### 8.4 Terminal: `manage.sh hub`

```
sudo ./scripts/manage.sh hub connect URL [--scope observe|operate|maintain] [--token-stdin] [--wait 15m]
sudo ./scripts/manage.sh hub disconnect
sudo ./scripts/manage.sh hub status
```

`manage.sh` checks the arguments, then forwards to the backend's admin commands like `link` does:
`docker compose run --rm --no-deps -T backend --admin hub-connect …`, `--admin hub-disconnect` and
`--admin hub-status` (in `internal/admin`). It keeps their exit status with `exec`. The commands read
`JD_HUB_LINK`, `JD_HUB_LINK_TEST_ORIGIN` and `JD_MASTER_KEY` from the Compose environment. `connect` and
`disconnect` need `JD_MASTER_KEY` to open the identity; `status` does not.

| Command | Does | Exit status |
| --- | --- | --- |
| `hub connect URL` | Applies the URL rule, starts a request at `--scope` (default `maintain`), prints the hub URL, the hub's machine and owner (2.2 step 8; "not checked" when tailscaled could not be asked), the code, the fingerprint and the hub's approval screen for the request (`approveUrl` as the hub gave it), and waits up to `--wait` (default 15 minutes, at most 1 hour) for approval. With a token the approval usually arrives on the first poll. On success it prints `Connected to Just Hub "<name>" at <url> as "<server name>" (<scope>).` and the pinned hub key's fingerprint | `0` linked. `2` declined, expired, not approved within `--wait`, or interrupted; the request is forgotten. `1` anything else: switched off, already linked to a hub, a request already pending from Settings or from another `hub connect` still waiting, the URL refused, the hub unreachable, `bad_token`, `JD_MASTER_KEY` missing |
| `hub disconnect` | Clears the link and tells the hub (`POST /unlink`). Prints whether the hub was told | `0` disconnected. `1` not linked, or the store could not be written |
| `hub status` | One line: not connected (and how the last request ended, or that the hub removed the link), the pending code, or connected to whom, at which scope, the last heartbeat and the last error. Says so when `JD_HUB_LINK=false` | `0` printed. `1` the store could not be read |

`--token-stdin` is the only way to give a token. When standard input is a terminal, `manage.sh` prompts
`Link token: ` and reads it with echo off (`read -rs`); otherwise it reads one line, which is how the hub
installer pipes its token in. `manage.sh` hands the token to the admin command on that command's standard input,
never as an argument, so it is in no process list (`/proc/*/cmdline`) and no shell history. There is no option
that takes the token as an argument. A request started at the terminal is polled only by that command; one
started in Settings is never taken over from the terminal, as with the account link. Nor is one whose command
still waits: that command says so every 5 seconds, and a second `hub connect` is refused with the first one's
code. Only a request whose command has been silent for 20 seconds (killed outright) is replaced by the next
`hub connect`; a command whose request was replaced stops. Audited as `hub.link`
(or `hub.link` failed, with the outcome) and `hub.unlink`, by `root` / `cli`.

### 8.5 Storage

All link state is in the `settings` table, under `hub.link.*`. Only the identity is secret, and it is sealed.

| Key | Holds |
| --- | --- |
| `hub.link.identity` | The Ed25519 seed, sealed with `auth.Sealer` |
| `hub.link.state` | The link: hub URL, `serverId`, pinned hub keys, the hub node (2.4), whether it is idle and why, scope, who linked and when, the hub's name, the server's own name, intervals |
| `hub.link.request` | The pending request: id, code, approval address, expiry, scope, the hub node found at connect, who asked, which process polls it |
| `hub.link.sequence` | The request counter. One for the life of the identity, never reset, raised to `max(stored + 1, unix milliseconds)` (3.1) |
| `hub.link.update-policy`, `hub.link.update-attempt` | The update policy the hub set, and the last version it was tried for |
| `hub.link.outcome`, `hub.link.status` | Why the last request ended; the last heartbeat time and the last heartbeat and poll errors |
| `hub.link.capabilities` | Protocol 2: the link's server id and the capabilities that are on for it, each with who turned it on and when (7.5), and for `script.run` the local revision pins (7.13). Deleted in the transaction that ends the link, and ignored for any other link |
| `hub.link.view` | The last heartbeat reply's `fleet`, `notices` and `signIn`, with the time received. Not secret, cleared with the link. Written only inside the transaction that checks the link is still the one the heartbeat was sent for (8.9) |

Three keys of protocol 2 are the server's rather than the link's. They are kept outside `hub.link.*` on purpose, so
an unlink and a new link keep them:

| Key | Holds |
| --- | --- |
| `hub.apps.stopped` | What `project.stop` asked to stop, by project id: each environment and its stop run, so `project.start` undoes only that (7.10.3). Not secret |
| `hub.apps.restores` | Which sender's `project.restore` owns each project name, by name: the sender, the command, the ask's `jobId` and `notBefore`, the project's id or the draft's, the archive, whether its volumes were written and how many bytes, and its answer once it ended (7.10.7). Not secret |
| `hub.apps.after-inventory` | Server and command IDs of the latest signed source inventory request. Cleared on unlink. No inventory is persisted |
| `hub.apps.transfer-key` | The key `backup.key.recipient` answers the public half of (7.10.6): the age identity sealed with `auth.Sealer`, its recipient, when it was made |

The commands table, added by the normal additive migration (`store/hub_link_schema.go`, invariant 8 in
[invariants.md](../security/invariants.md)):

```sql
CREATE TABLE IF NOT EXISTS hub_link_commands (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  status      TEXT NOT NULL,
  finished_at INTEGER,
  error       TEXT NOT NULL DEFAULT '',
  issued_by   TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hub_link_commands_received ON hub_link_commands(received_at);
```

It is `account_link_commands` with another name: `status` is `running`, then `succeeded`, `failed` or `refused`;
rows older than a week are pruned. Hub sign-in adds two tables (section 9.8). Nothing existing is altered.

The result outbox (7.3.3) adds four columns to both commands tables, through `store.addedColumns`, so an
existing install gains them with their defaults: `server_id TEXT NOT NULL DEFAULT ''` (the link the command came
on), `result TEXT NOT NULL DEFAULT ''` (the result as sent, stored in the write that finishes the row),
`reported_at INTEGER NOT NULL DEFAULT 0` (when the peer took it; `-1` for one the peer refused for what it is, 7.3.3)
and `report_tries INTEGER NOT NULL DEFAULT 0` (the attempts that failed for a reason that may pass; from 10 the
result no longer holds back the ones after it). Jobs (7.7) have a table of their own:

```sql
CREATE TABLE IF NOT EXISTS hub_link_jobs (
  command_id  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  server_id   TEXT NOT NULL,
  state       TEXT NOT NULL,
  phase       TEXT NOT NULL DEFAULT '',
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  error       TEXT NOT NULL DEFAULT '',
  data        TEXT NOT NULL DEFAULT '',
  resume      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_hub_link_jobs_started ON hub_link_jobs(started_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_link_jobs_running ON hub_link_jobs(kind) WHERE state = 'running';
```

The partial unique index is what makes one job of a kind at a time hold across processes. `resume` is what the
kind kept to settle a job after a restart; it never leaves the server. A finished job is pruned after 24 hours.

### 8.6 Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `JD_HUB_LINK` | `true` | `false`: no hello route, no connect, no terminal connect, no `hub` field in `/auth/session`, and the connector runs nothing. An existing link stays in the store, idle; disconnect still works and then tells no one. Hub sign-in counts as off while this is `false`. Independent of `JD_ACCOUNT_LINK` |
| `JD_HUB_SIGNIN` | `false` | The operator's switch for hub sign-in (section 9). Off, tickets are refused, grants cannot be made, and the heartbeat carries no `signIn`. Found off at start (or with `JD_HUB_LINK=false`), every grant is deleted and every hub session revoked (9.3), in one transaction that commits before the API serves its first request; if it cannot be written the backend does not start. While it is off, a hub session is refused on use even if one was missed (9.3) |
| `JD_HUB_LINK_TEST_ORIGIN` | unset | Tests only, section 2.3. With `JD_HUB_SIGNIN=true` the backend refuses to start unless built with the `hublinktest` tag |

`JD_HUB_LINK` and `JD_HUB_SIGNIN` follow the configuration rule's four places (`config.go`, `.env.example`,
`docker-compose.yml`'s `environment:` map, the table in `docs/guides/configuration.md`). They take the same
boolean spellings as `JD_ACCOUNT_LINK`. The test origin deliberately appears only in `config.go` and in this file.

### 8.7 Audit

Every command, run or refused, writes the action the build defines for its kind (normally
`hub.command.<kind>`), or `hub.command.invalid` for an unknown kind. Username and actor are `hub:<hub name>`, method
`LINK`, path `/api/hub/v1/commands`. The target is the container, the stack, `job:<id>`, the version or the
policy. The detail holds the command id, kind, status, error and the `issuedBy` the hub states.
It includes up to 300 characters of verified arguments. Unverified arguments are withheld.
Both log drain commands omit arguments entirely, including on a refusal before signature verification.

| Action | Written when | Actor |
| --- | --- | --- |
| `hub.link.begin`, `hub.link.cancel`, `hub.link.scope` | The Settings page starts, cancels or re-scopes | The account |
| `hub.link` | A link completes. Detail: scope, `serverId`, hub URL | The account, or `root` / `cli` |
| `hub.unlink` | A person disconnects (detail `hubNotified`), or the hub removed the server (`system`, with the reason) | The account, `root` / `cli`, or `system` |
| `hub.link.node_recorded`, `hub.link.node_changed` | The hub node was recorded after connect, or a different machine answered at the hub's name and the link went idle (2.4). Detail: the old and new node id and name | `system` |
| `hub.link.idle` | The connector set the link idle under the URL rule (2.2). Detail: the reason, and how many hub sessions were revoked | `system` |
| `hub.logdrain.set`, `hub.logdrain.remove` | Setting or removing the hub's drain, including refusals | `hub:<hub name>` |
| `hub.command.<kind>`, `hub.command.invalid` | Other commands of 7.1 or of this link's protocol 2 kinds (7.6) | `hub:<hub name>` |
| `deploy.template.import`, `deploy.draft.create`, `deploy.create`, `deploy.run.request` | A kind of 7.10 keeps a template, opens a draft, commits a project, or asks for a deploy, stop or start run: what the page writes for a person, with the command id in the detail | `hub:<hub name>` |
| `hub.capability.on`, `hub.capability.off` | An administrator turns a capability of protocol 2 on or off (7.5). Target: its name. Detail: `changed` | The account |
| `hub.update.auto` | The update policy installs a version | `system`, username `hub:<hub name>` |
| `hub.signin`, `hub.signin.allow`, `hub.signin.revoke` | Section 9.10 | |

The `issuedBy` of a command is recorded but not trusted. The hub's own activity log is what says which hub user
asked.

### 8.8 One hub per server, the account link and agent mode

- **One hub per server.** A server has at most one hub link. Connecting a second hub needs a disconnect first
  (`409 already_linked`).
- **Beside the account link.** A server may be linked to just-dashboard.com and to one hub at the same time.
  The two never share state: separate identity, sequence counter, link state, command table, update policy,
  loops, rate pacing, destructive-budget key and audit actor. Switching one off, unlinking it or losing its key
  does not touch the other. Both use the same `Host` implementation, so a command does the same thing whichever
  link sent it.
- **Two update policies.** Each link keeps its own policy and evaluates it on its own. A server installs an
  update when either policy says so; the installer refuses to start a second run while one is under way. Each
  link's snapshot reports only its own policy.
- **Agent mode.** No hub link connector is built and no hub link route is mounted. Agent mode's mTLS hub is a
  different thing (section 1).

### 8.9 The connector's life

The account link's loops, run as a second instance with the hub's prefix, table, base path, URL rule and switch.

- **Unlinked.** The connector looks at the stored state every 15 seconds. A request started in Settings is
  polled by the running dashboard; one started at the terminal is polled only by that command. Either one runs
  the hub node check before every poll (2.4 "While a request is pending").
- **Start.** Before the first request on a stored link, the connector applies the URL rule (2.2 "When the rule
  runs") and the hub node check (2.4). A failure sets the link idle (`hub_url_refused`) and revokes every hub
  session in one write transaction, and audits `hub.link.idle` or `hub.link.node_changed`. An idle link sends
  nothing until a person disconnects.
- **Linked.** Four loops: heartbeat, command poll, update policy (every minute), and a watch that ends the loops
  within 5 seconds when the stored link changes (a disconnect or connect from the terminal). Nothing needs a
  restart.
- **Writes belong to the link they describe.** What a heartbeat reply changes (the interval, `hub.link.view`, and
  the grants it ends, 9.3) is written in one transaction that first re-reads the link state and writes nothing
  if its `serverId` is no longer the one the request was sent for, as `noteHeartbeat` does with
  `updateState(serverId)`. A status write (`hub.link.status`: last heartbeat, last error) is skipped when the
  link it describes is gone. A reply that arrives after a disconnect therefore cannot bring back the old hub's
  users, notices or fleet.
- **Disconnect** (Settings or terminal): in one transaction, the link state, request, status, policy, policy
  attempt, outcome, `hub.link.view`, capability grants and the hub's own log drain are deleted,
  along with every sign-in grant and ticket record (section 9),
  and every hub session is revoked. Then, when the link may still send (switched on, not idle, the hub's machine
  checked), `POST /unlink`, signed, one attempt. The link is gone before the hub hears: the hub answers `410` to
  every request still in flight on it, the running dashboard's included when the terminal disconnects, and one
  that finds no link stored clears and records nothing, so a disconnect is one `hub.unlink`. `clearLink` and
  `Unlink` both clear in their own transaction, and `clearLink` reads the link inside it. The identity and the
  sequence stay, so a later link shows the same fingerprint.
- **Removed in the hub** (`410` on any signed request): the same clearing, audited as `hub.unlink` by `system`
  with the reason "the server was removed in the hub". The same transaction keeps the outcome `removed` with that
  reason (8.2 `admin.lastOutcome`), so the Settings page says so once; a new request or link clears it.
- **Identity unreadable** (`JD_MASTER_KEY` changed): an unlinked install makes a new identity; a linked one
  reports the error and needs a disconnect and a new link ("re-link needed").

### 8.10 What the dashboard shows from the hub

A hub that is taken over can put any text in notice titles and bodies, any name in `fleet`, any `owner.label`,
and any message in the errors the Settings page shows. Within the rules each of these could read like the
dashboard's own prompt ("your session expired, sign in again"). So:

- Every piece of text that came from the hub (notice titles and bodies, fleet names, `owner.label`, the hub's
  `message` in an error, `admin.lastOutcome.message`, `admin.link.lastError` when it quotes the hub) is shown as
  plain text attributed to the hub, for example "Just Hub (hub) says: …", never as markup.
- It is never styled like the dashboard's own sign-in, session, password or two-factor prompts, and never shown
  in the place those prompts use.
- A notice link shows its host next to its text and opens in a new tab with `rel="noopener noreferrer"`.
- The fleet switcher shows names as text and opens an endpoint as a plain link with `rel="noopener noreferrer"`
  (in the same tab, or a new one on a modified click); it never sends a credential or a ticket to one.

## 9. Hub sign-in (version 1, off by default)

Hub sign-in lets a person open a server from the hub and land on it already signed in. The hub makes a
single-use ticket that lasts at most 60 seconds, signs it with the hub key, and opens the server's
`/hub/enter` page with the ticket in the URL fragment. The dashboard checks the ticket and starts a session.

### 9.1 The exception to invariant 2

Invariant 2 says an account with an authenticator is always asked for a code on this server. A hub ticket
starts a **complete** session (`twofa_passed = 1`) without that code. The second factor that stands in for it is
a code from the hub user's authenticator app (TOTP), proved in the hub session that asks for the ticket, at most
10 minutes before the ticket was made, which the hub states in the ticket (`mfaAt`) under its pinned key. A
recovery code on the hub does not count.

This is a deliberate, documented weakening, and it is allowed only when all of these hold:

1. **The operator signed off.** `JD_HUB_SIGNIN=true` is set by root on this server. It defaults to `false`.
   Before a release turns the code on anywhere, a written security review of this section against
   [invariant 2](../security/invariants.md#invariant-2-what-two-factor-still-guarantees) must be done and
   recorded, and invariants.md must name this exception in its invariant 2 section, with the limits of 9.9.
   The review of JD 0.8.5 is recorded in
   [docs/audits/2026-11-05-hub-signin/security-review.md](../../audits/2026-11-05-hub-signin/security-review.md),
   with the line the owner signs.
2. **The account holder opted in**, while fully signed in on this server, by entering their password again and,
   if the account has an authenticator, a current code (section 9.3). Each account decides for itself. A grant
   made while the account had no authenticator ends when it enrols one, so a grant never stands in for a code
   the account now requires but never gave.
3. **The grant names one hub user.** Only that hub user's tickets can sign in as that account. A hub user name
   is never given to another person (6.3).
4. **The hub's check is fresh.** `iat − mfaAt` is at most 600 seconds, and the hub must have asked for the code
   itself (section 10).
5. **Nothing on this server says no.** The account is not disabled, not locked, does not owe a password change,
   and is not an unenrolled account on a server with `JD_REQUIRE_2FA=true`.
6. **The ticket is used by the device that asked for it.** The ticket names the hub session's tailnet login and
   the tailnet node of the device that asked the hub; the dashboard checks both against WhoIs of the browser's
   address (9.7 step 10).

What it costs, plainly: with hub sign-in on, anyone who takes over the hub can open a session as every account
that opted in, from a device on the tailnet, and do what that account can do, except what 9.9 refuses to a hub
session. 9.9 refuses the dashboard's own forms that create, change, rotate, import, export or reveal a credential
(API, MCP or deploy keys, dashboard accounts, its own password, authenticator, recovery codes or passkeys, another
account's authenticator, Linux users and their keys and passwords, database users and their passwords, basic-auth
users, deployment hook secrets and secret variables, saved Git, registry, DNS and remote-computer credentials,
secret stores, notification channels, VPN peers' keys, GitHub sign-in, TLS keys, the backup key), connecting or
re-scoping a link, opting in to hub sign-in, and changing the dashboard's own settings (its allowlist, address,
second-factor requirement, session lifetimes and terminal), because each of those would outlive the grant. A hub session
lasts at most 2 hours and ends at once when its grant ends, when hub sign-in is switched off and when the link
ends or goes idle, and every socket it opened (a terminal, a container's shell, a log tail, a remote desktop)
closes with it. What none of this stops: the dashboard's general tools are not restricted. The Files page reads
every file under `JD_FILE_ROOTS` (the whole server by default) as root, for every role, so a hub session can read
every credential on disk, this dashboard's own master key and database included; with `file.write` (the
administrator and `limited` roles) it can write any file, an SSH key or a sudoers rule included; and an
administrator's hub session has the terminal. So for those two roles a hub session is as good as root, and for
every role it reads what root can read. Ending hub sign-in ends the hub's sessions; it does not undo what was done
in them; what was done is in the audit log, every entry marked as a hub session's with its hub user and session
(9.10). Without hub sign-in, a taken-over hub is limited to the scope's commands. That is why it is off by
default and needs both the operator and the account holder, and why the opt-in screen says all of this.

### 9.2 The three switches

| Switch | Where | Default |
| --- | --- | --- |
| Operator | `JD_HUB_SIGNIN` on each server | `false` |
| Hub | The hub's own setting; when on, its heartbeat replies carry `signIn.users` | off |
| Account | "Let Just Hub sign me in", per dashboard account, on Dashboard settings → Hub | off |

All three must be on, and the server must be linked to that hub.

### 9.3 Grants

A grant is one account's permission for one hub user to sign it in.

**Routes**, under `/api/v1/account` (the caller's own account, session only, `httpx.RequireSession`):

| Route | Does |
| --- | --- |
| `PUT /account/hub-signin` `{"hubUser", "password", "code"}` | Make or replace the caller's grant; replacing ends the old grant and revokes its hub sessions ("A grant ends", below). `code` is required when the account has an authenticator. The password and code are checked with `auth.Service.VerifyReauthentication`, which spends the account's shared guess budget and uses up the TOTP step, not with a new check. Refused to a hub session. `204`. Audited `hub.signin.allow` |
| `DELETE /account/hub-signin` | Remove the caller's grant, and revoke its hub sessions. No password needed; a hub session may do it. `204`. Audited `hub.signin.revoke` |

The page reads the caller's own state from `signIn` in `GET /dashboard/hub` (8.2); there is no second read
route.

`PUT` refuses with `403 hub_session_not_allowed` from a hub session, `403 hub_signin_disabled` when
`JD_HUB_SIGNIN` is off, `409 not_linked` with no hub link or an idle one, `409 hub_signin_not_offered` when the
last heartbeat reply had no `signIn`, `400 bad_request` when `hubUser` is not in its `users`,
`401 invalid_credentials` for a wrong password, `401 invalid_code` for a wrong code, and `409 hub_user_taken` when
another account on this server already granted that hub user. Administrators remove anyone's grant with
`DELETE /dashboard/hub/signin/{userId}` (8.2).

**Storage** (additive, in M7):

```sql
CREATE TABLE IF NOT EXISTS hub_signin_grants (
  user_id    INTEGER PRIMARY KEY,
  hub_user   TEXT NOT NULL UNIQUE,
  server_id  TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
```

`server_id` is the link's `serverId` when the grant was made. A grant whose `server_id` is not the current
link's is void.

**A grant ends** when:

- the account removes it, or an administrator removes it;
- the account replaces it: a `PUT /account/hub-signin` while a grant exists ends the old grant (its row is
  deleted and its hub sessions revoked) and makes a new row with a new `created_at`, in one transaction, whether
  or not the hub user changed;
- the hub link ends (disconnect, removal or a new link);
- the account is deleted or disabled;
- its password changes or is reset;
- its authenticator is enrolled, replaced, reset by an administrator or turned off (a grant made without a code
  must not outlive the account getting one; the person opts in again with a code);
- its sessions are all revoked;
- a heartbeat reply no longer offers its hub user: the reply carries no `signIn`, or its `users` does not list
  the grant's `hubUser` (6.3). A failed heartbeat changes nothing;
- `JD_HUB_SIGNIN` is found off at start, or `JD_HUB_LINK` is `false` at start (all grants are deleted then, so
  turning the switch back on does not bring old grants back).

Each of these deletes the row in the same transaction as the change, and **in that same transaction revokes every
session of that account whose `auth_method` is `hub`**. Where the event is about the whole link or the switch
(the link ending, the switches found off at start), every hub session of every account is revoked. The link going
idle (2.2, 2.4) revokes every hub session too, in the same write transaction that sets it idle; its grants stay,
unusable, until a person disconnects. The switches found off at start are handled in one transaction that commits
before the API serves its first request; if it cannot be written, the backend does not start. Each event has its
own test: a hub session made before it is refused after it.

**A hub session lives only while what made it still holds.** The revocations above are required, and in addition
every time the dashboard resolves a session whose `auth_method` is `hub` (`auth.Service.ResolveSession`), it checks
that `JD_HUB_LINK` and `JD_HUB_SIGNIN` are both on, that a hub link is stored and not idle, and that a grant
exists for the session's account whose `server_id` is the link's `serverId` and whose `created_at` is not later
than the session's `created_at`. If any of these fails, the session is deleted and the request is answered as for
a revoked session (`401`). So a revocation that was missed, failed, or lost a race with a redeem cannot leave a
hub session working. A test deletes a grant row without revoking its sessions and checks that the hub session's
next request is `401`.

**Telling the hub.** When `JD_HUB_SIGNIN=true`, every heartbeat on the hub link carries one extra top-level key,
at every scope:

```json
{ "signIn": { "grants": [ { "userId": 1, "username": "ion", "hubUser": "owner" } ] } }
```

`grants` is every valid grant, at most 100, possibly `[]`. `userId` is the dashboard account's id, `username` its
current user name (for display on the hub only), `hubUser` the hub user it trusts. When `JD_HUB_SIGNIN` is off the
key is absent, and the hub must treat that as "sign-in off here". A grant change sends a heartbeat at once. This is
the only place an account name leaves the server, and only by that account's own choice; the opt-in screen says
so.

### 9.4 The ticket

```
ticket        = "v1" "." kid "." payloadSeg "." sigSeg
payloadSeg    = base64url-without-padding(payload JSON bytes)
signed string = "jd hub sign-in ticket v1" LF kid LF payloadSeg
sigSeg        = base64url-without-padding(Ed25519(hub key, signed string))
```

`kid` matches `^[0-9A-Za-z][0-9A-Za-z_-]{0,63}$`, so a ticket splits into exactly four parts on `.`. The first line
of the signed string contains a space, which no `serverId` can, so a ticket signature can never be taken for a
command signature (whose first line is a `serverId`) or the other way round. The whole ticket is at most 2048
characters.

The payload is a JSON object with exactly these fields (no others):

| Field | Type | Rule |
| --- | --- | --- |
| `v` | int | `1` |
| `typ` | string | `hub.signin` |
| `hub` | string | The hub's origin, which must equal the dashboard's stored hub URL |
| `serverId` | string | The target server's `serverId` on this hub |
| `userId` | int | The dashboard account's id, from that server's grant. At least 1 |
| `hubUser` | string | The hub user who asked. `^[a-z0-9][a-z0-9._-]{0,63}$` |
| `tsLogin` | string | The tailnet login the hub session is bound to, lower case, for example `wayy01@github`. 1 to 254 printable ASCII characters with no space and no upper-case letter: `^[\x21-\x40\x5b-\x7e]{1,254}$` |
| `tsNode` | string | The `StableNodeID` WhoIs gave the hub for the device that asked for this ticket. `^[0-9A-Za-z_-]{1,64}$` |
| `nonce` | string | 16 random bytes, base64url without padding: `^[A-Za-z0-9_-]{22}$` |
| `iat` | int | Unix seconds when the hub made it |
| `exp` | int | Unix seconds. `iat < exp ≤ iat + 60` |
| `mfaAt` | int | Unix seconds of the hub user's last successful TOTP code in the hub session that asked (a recovery code does not count). `iat − 600 ≤ mfaAt ≤ iat` |
| `next` | string, optional | A path on the dashboard to open after sign-in. Matches `^/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,511}$` and does not start with `//`. Default `/dashboard`. Left out when not wanted, never `null` |

The dashboard verifies the signature over the exact `payloadSeg` bytes before it parses any JSON, so the hub
may encode the payload with any JSON encoder that follows these rules, which the dashboard enforces:

- The payload is one JSON object and nothing else; whitespace between tokens is allowed.
- Keys are compared byte for byte: `UserId` is not `userId`, it is an unknown key.
- A key that appears twice is refused, whatever its values.
- Every field above that is not marked optional is present; no other key is.
- Integers are written in plain decimal, with no fraction, exponent or quotes (`1`, not `1.0`, `1e0` or `"1"`),
  within ±(2^53 − 1). Strings are JSON strings; `null` is never a value.

A Go dashboard therefore scans the payload with `json.Decoder.Token` (as `decodeArgs` already does for command
arguments) rather than decoding into a struct, which would accept a case-variant or repeated key.

### 9.5 Transport

The hub opens, in a new tab, a top-level navigation to:

```
<endpoint>/hub/enter#ticket=<ticket>
```

`<endpoint>` is the server's last reported `access.endpoint`. The ticket is only ever in the fragment: browsers
do not send a fragment to the server, so it does not reach access logs, proxies or a `Referer`. The hub must not
put a ticket in a query string, a log, a redirect or its own activity log.

`/hub/enter` is a dashboard page outside the signed-in shell and outside the `(dashboard)` route group, like
`/login`. It must:

1. **Take the ticket out of the address before anything else runs.** The page's `<head>` carries an inline
   script, with the page's CSP nonce, that is the first script in the document. It reads `location.hash`, takes
   `ticket=`, keeps the value where only the page's redeem code reads it, and calls
   `history.replaceState(null, "", "/hub/enter")`, so the ticket leaves the address bar and the history entry
   before any framework chunk, provider or other script runs. Nothing on this path redirects while the path is
   `/hub/enter`: not the root layout, not the auth provider, not a signed-out redirect. No code anywhere in the
   dashboard copies `location.hash` into a URL, a `next=` parameter, storage or a log.
2. **Do not replace another account's session silently.** Ask `GET /api/v1/auth/session` (same origin; the
   ticket is not sent). If the browser is fully signed in as an account whose id is not the ticket's `userId`
   (read from the payload segment for display only; the server still verifies everything), show "You are
   signed in as ion. Continue through Just Hub? This signs ion out in this browser." with Continue and Stay,
   and redeem only on Continue. If it is signed out (`401`), signed in as that same account, or only half
   signed in (owing a second factor), go on at once. If the answer is anything else (another status, no
   answer at all), ask the same question without a name, never redeem unasked.
3. `POST /api/v1/auth/hub/enter` with `{"ticket": "<ticket>"}`, and `"replace": true` beside it only after
   the person pressed Continue, with the header `X-JD-CSRF: 1`.
4. On `200`, navigate to the response's `next` with `location.replace`.
5. On an error, say why in words of the page's own for the error's `code` (the API's `message` is a lower-case
   clause for other text, and is said only for a code the page does not know), a link to `/login`, and nothing
   else. It never retries a ticket.

The page loads nothing from another origin, and the ticket leaves the page only in the redeem call's body.

### 9.6 `POST /api/v1/auth/hub/enter`

Inside `/api/v1`, behind the allowlist, in the same group as `POST /auth/login`: the sign-in rate limit per
address (`loginLim`), `httpx.RequireCSRF`, and its own audit entry (the handler records it and calls
`SkipAudit`). Not authenticated: the ticket is the credential. Body `{"ticket": string, "replace"?: true}`, at
most 4 KiB; `replace` is the page saying the person chose to end another account's session in this browser
(9.5 step 2).

`200` answers the same body as `POST /auth/login` for a complete session, plus `next`, and sets the
`__Host-jd_session` cookie:

```json
{ "authenticated": true, "user": { "id": 1, "username": "ion" }, "capabilities": ["system.admin"],
  "needsTotp": false, "needsEnrollment": false, "require2fa": false, "next": "/dashboard" }
```

### 9.7 Verification order

The dashboard checks, in this order, and stops at the first failure.

| Step | Check | Failure |
| --- | --- | --- |
| 1 | `JD_HUB_LINK` and `JD_HUB_SIGNIN` are both on | `403 hub_signin_disabled` |
| 2 | A hub link is stored and the connector has not set it idle (2.2, 2.4) | `403 hub_not_linked` |
| 3 | The body decodes; the ticket is at most 2048 characters, splits on `.` into exactly four parts, the first is `v1`, the second matches the kid pattern, the other two are non-empty and use only the base64url alphabet (`A–Z a–z 0–9 - _`; no `=`, `+` or `/`) | `401 bad_ticket` |
| 4 | The `kid` names a hub key pinned in the link state and not past its `notAfter` | `401 bad_ticket` |
| 5 | The signature decodes to 64 bytes and verifies over the signed string (9.4) with that key | `401 bad_ticket` |
| 6 | The payload decodes from base64url to valid UTF-8 and follows every rule of 9.4: one JSON object, exactly the fields of 9.4 with their types, keys case-sensitive and not repeated, integers in plain decimal; `v` is 1, `typ` is `hub.signin`, `userId ≥ 1`, `mfaAt ≥ 1`; `hubUser`, `tsLogin`, `tsNode`, `nonce` and `next` match their patterns; `iat < exp ≤ iat + 60` | `401 bad_ticket` |
| 7 | `hub` equals the stored hub URL and `serverId` equals the link's `serverId` | `401 wrong_server` |
| 8 | With `now` the dashboard's clock: `iat − 30 ≤ now ≤ exp + 30` | `401 ticket_expired` |
| 9 | `mfaAt ≤ iat` and `iat − mfaAt ≤ 600` | `401 mfa_stale` |
| 10 | **Device.** With `addr` the client address (the trusted client address behind the dashboard's proxy, as the allowlist reads it): if `addr` is loopback (an SSH tunnel), or tailscaled cannot be asked (`ErrUnavailable`: no answer, or an error status), the check is skipped and the audit entry says so. Otherwise WhoIs `addr` must name a tailnet peer whose `UserProfile.LoginName`, lower-cased, equals `tsLogin` and whose `Node.StableID` equals `tsNode`. A non-tailnet address (`ErrNotAPeer`), another login or another node fails, and so does an answer that names no node or no login (`ErrNoIdentity`): tailscaled was asked | `401 wrong_device` |
| 11 | The `nonce` is recorded as used (9.8), in its own statement that commits at once. If it was already there | `401 ticket_used` |
| 12 | In one write transaction with steps 13 and 14: the link is re-read and is still stored, not idle, with the ticket's `serverId`, and both switches are still on (else `403 hub_not_linked`); a grant exists for `userId`, its `hub_user` equals `hubUser`, and its `server_id` equals the link's `serverId` | `403 not_permitted` |
| 13 | The account exists, is not disabled, is not locked (neither `locked_until` nor `totp_locked_until` is in the future), does not owe a password change, and is not an unenrolled account while `JD_REQUIRE_2FA=true` | `403 account_unavailable` |
| 14 | A session is made (9.9) and the transaction commits; then the cookie is set and `200` is answered. When the browser's cookie is another account's complete session and the body has no `"replace": true`, nothing is made or revoked | `409 other_account_signed_in`; else `500` |

The 30-second grace in step 8 covers a small clock difference between the hub and the server. The longest a
ticket can be accepted is therefore 120 seconds after it was made, and only once. Steps 10 and 11 come after the
signature and time checks, so a forged or stale ticket cannot use up a real one's nonce, and step 10 comes before
step 11, so a stolen ticket tried from the wrong device does not spend it. Step 11 comes before the grant and
account checks, so a ticket that reached step 11 is spent even if it is then refused.

**Transactions.** Step 11 commits on its own, before step 12 starts. Steps 12 to 14 run in one write transaction
(`BEGIN IMMEDIATE`). A refusal at 12 or 13 commits nothing and does not give the nonce back. Every event that ends
a grant or the link, or sets the link idle (9.3, 8.9, 2.2, 2.4), is itself one write transaction that also revokes
the hub sessions it ends, so the two serialise: either the redeem commits first and the event then revokes the
session it made, or the event commits first and the redeem finds no link, an idle link or no grant. Doing the
event's change and its revocation in two transactions, in either order, is not allowed. A test disconnects between steps 11 and 12, and another between 12 and the
commit, and checks that no live hub session is left.

### 9.8 Single use

```sql
CREATE TABLE IF NOT EXISTS hub_signin_tickets (
  nonce      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL,
  used_at    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
```

Step 11 is one `INSERT … ON CONFLICT(nonce) DO NOTHING`, committed on its own; zero rows affected means
`ticket_used`. Rows are pruned a day after `expires_at` (`exp + 30`), far past the time a ticket could be
accepted. The rows are cleared with the hub link.

### 9.9 The session

Made through `auth.Service` like every other sign-in, with `twofa_passed = 1`, `auth_method = 'hub'` and the
grant's hub user recorded on the session. It lasts **2 hours at most** (not 12), and 60 minutes idle.
`last_login_at` is stamped. If the request carried a valid session cookie for this browser, that session is
revoked first, so one browser does not hold two sessions. When it is another account's complete session, it is
revoked only when the body says `"replace": true` (the page asked first, 9.5); without that the redeem is refused
with `409 other_account_signed_in` and both accounts keep what they had (the ticket is spent). The account's
session list shows the method as signed in through Just Hub, with the hub user.

**Ending.** A hub session is revoked in the same transaction as the end of its grant, and every hub session is
revoked in the transaction that ends the link or sets it idle, and when hub sign-in is found off at start, before
the API serves a request (9.3). Every time a hub session is resolved, the switches, the link and its grant are
checked again (9.3 "A hub session lives only while what made it still holds"), so a missed revocation cannot keep
one alive. A socket is authenticated once, when it opens, so every socket a hub session opens (a terminal, a
container's shell, a log or event tail, a Remote Desktop session or stream, the stream bridge's proxied sockets)
is tied to the session: it closes at the session's expiry, at once when a revocation of hub sessions commits,
and within 15 seconds when the session ends any other way, by a check that does not count as use of the
session.

**What a hub session cannot do.** The rule decides; the table applies it to today's routes. A route that
creates, changes, rotates, imports or exports a credential, creates or changes a link, or changes the dashboard's
own settings, refuses a session whose `auth_method` is `hub` with `403 hub_session_not_allowed`. Exporting includes a read: a `GET` whose purpose is to
show a stored secret is refused as an export is. A credential is anything that lets someone act on this
server, or on a system it holds access to, after the hub session has ended: a dashboard account, its password,
authenticator, recovery codes and passkeys; an API, MCP or deploy key; a Linux user, its password, its SSH keys and
its groups; a database user, role, privilege or ACL, a database's password (its connection string, a data copy's
login, the Redis server's `requirepass`, `masterauth` and ACL file); a proxy basic-auth user; a deployment
trigger's or hook's secret, a deployment's secret variables; a saved Git, registry or DNS credential, a DNS
server's API credential, a Cloudflare tunnel token, an AI provider's key, a backup destination, a remote computer's
saved sign-in and a stream pairing with it, a secret-store connection, a notification channel or a log drain (each
holds credentials of its own); a WireGuard peer's key; the enrolment token of a machine that runs external checks;
the dashboard's GitHub sign-in and its GitHub App; a TLS private key; the backup key. The dashboard's own settings
are who may reach it (`JD_ALLOWED_CIDRS`), where it listens, whether an unenrolled account may sign in
(`JD_REQUIRE_2FA`), how long a session lasts and whether it has a terminal: they are not a credential, but they
outlive the session as one would, and turning `JD_REQUIRE_2FA` off would loosen condition 5 of 9.1, under which
the session was opened. The rule covers the
dashboard's own forms for these; it does not reach a file read or written through the Files page or the terminal,
which 9.1 says plainly. One middleware does it,
`httpx.RefuseHubSession`, found by function identity as `httpx.RequireSession` is, so a route-walk test lists every
route that carries it and fails when one in the table does not.

| What | Routes (JD 0.8.5) |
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

Where the table and the rule differ, the rule wins. The change that added the middleware (JD-SIGNIN, M7) walked
every write route of the router, applied the middleware to each one the rule covers, listed them all in
`docs/internal/security/invariants.md`, and made the route-walk test check that list. The walk found seventeen
routes the rule covers that the table first missed (errata HL-3, route walk); they are in the table above: Linux
accounts made in bulk and group membership, a database login and a role's privileges, a saved Git host token, the
DNS servers' API credentials, Cloudflare tunnel tokens, WireGuard peers and the restore of an archived tunnel, a
machine's enrolment for external checks, backup destinations, and AI provider keys. A second walk, of the routes
that show a stored secret as well as of every write route again (errata HL-3, second walk), found seventeen more:
a WireGuard peer's configuration (its private key), a database's connection string, the Redis server's
configuration (its password and ACL file), a production data copy and its address (a database login and its
password), a deployment's secret variables revealed, generated or rotated, a project's webhook secret, NPM's
basic-auth users imported, and a remote computer's saved sign-in and stream pairing; they are in the table above.
The end-to-end run of sign-in found one more: `POST /auth/2fa/verify`, the one second-factor route a hub session
still reached. A hub session is made complete and never owes a code, and a code given from one would turn it into an
ordinary session that none of this section's limits reach, so it is refused there as on every other second-factor
route, before a guess is spent from the account's budget or a right code is audited as a wrong one. The final
review found one more: `PUT /dashboard/config`, which reached the handler from a hub session and could widen the
allowlist, bind a public address, turn `JD_REQUIRE_2FA` off, lengthen sessions and turn the terminal on, each of
which outlives the session; the rule now names the dashboard's own settings, and the route also takes a session
(`RequireSession`), so an API key cannot change them either. Restarting the dashboard
(`POST /dashboard/restart`) stays open: it comes back on the configuration already on disk. A route added
later that the rule covers joins the set, the test and the list in the same change; the route-walk
test reads this table and `invariants.md`'s and fails when either differs from the router. Disconnecting either link,
`POST /dashboard/hub/sync`, removing a grant, revoking sessions, deleting a key, user, credential or channel, and
signing GitHub out stay open to a hub session: they only take power away.

### 9.10 Audit

| Action | When | Username / actor | Detail |
| --- | --- | --- | --- |
| `hub.signin` (success) | A ticket was redeemed | The account / `hub:<hub name>` | `hubUser`, `kid`, `nonce`, `iat`, `mfaAt`, `tsLogin`, `tsNode`, `deviceCheck` (`checked`, or `skipped` with the reason), `sessionId` |
| `hub.signin` (failure) | Any refusal | Username: the account once step 12 found it, else `anonymous`. Actor: `hub:<hub name>` once step 5 passed, else `anonymous` | `code`, and `hubUser`, `userId`, `nonce`, `tsLogin` and `tsNode` once step 6 passed; for `wrong_device`, the login and node WhoIs gave |
| `hub.signin.allow` | An account made or replaced its grant | The account | `hubUser` |
| `hub.signin.revoke` | A grant ended, for any reason in 9.3 | The account, an administrator, or `system` | `hubUser`, `reason`, `sessionsRevoked` |
| `hub.session.revoke` | Hub sessions were revoked by a link or switch event (9.3) with no single grant behind it | `system` | `reason`, `sessionsRevoked` |
| Every entry a hub session's request writes | A hub session made a write (any status, refusals included), opened a socket, or made a read that is audited | The account / `hub-session`, or `assistant` for the assistant acting in one | The route's own entry, plus `hubUser` and `sessionId` (`audit_log.hub_user`, `session_id`); `sessionId` is the one the `hub.signin` entry that made the session records |

Refusals at steps 1 and 2 are audited too, with only the code, so probing a server that has sign-in off is
visible. Every entry's status is the one the redeem answered: `200`, or the refusal's status in 9.7.

The last row is what the operator reads after a hub is lost: the same account's work in a session of the server's
own is actor `session` with no hub user or session, and the device check makes the hub session's address the
same device the person uses, so the address alone cannot tell them apart. One builder writes the principal's part
of every entry (`httpx.principalEntry`, and `httpx.AuditEntry` for a handler that writes its own: a socket at open,
a read before it runs, an outcome after the response), so no writer can leave the hub out.

### 9.11 Failure modes

| What happens | Result |
| --- | --- |
| The ticket is opened twice (refresh, back button, a copy) | The second gets `ticket_used`. The page offers `/login` |
| The person waited too long, or the clocks differ by more than 30 s | `ticket_expired`. The message says to open the server again from the hub, and to check the clock if it keeps happening |
| The hub's TOTP check is over 10 minutes old | `mfa_stale`. The hub should never send one: it asks for a code first |
| The ticket was made for another server, or by another hub | `wrong_server` |
| A key the dashboard did not pin, or a changed payload | `bad_ticket` |
| The account removed or replaced its grant, or the grant was for an earlier link | `not_permitted` for a ticket naming the old grant's hub user; the old grant's hub sessions were revoked with it |
| The hub stopped offering the hub user (sign-in turned off in the hub, or the hub user renamed) | The grant ended at the next heartbeat, with its hub sessions; `not_permitted`. The account opts in again |
| The ticket is opened on another device, or by another tailnet login | `wrong_device`. The ticket is not spent; the right device can still use it |
| The account is disabled, locked or must change its password | `account_unavailable`. Its own sign-in page is the way in |
| The operator never turned it on, or turned it off | `hub_signin_disabled`; all grants were deleted and all hub sessions revoked at the start after it went off |
| The hub is reinstalled with a new key | Every ticket fails at step 4 until the server is linked again; the grants were cleared with the old link |
| A hub session tries to make an API key, an account, a password or a link, or to change the dashboard's settings | `403 hub_session_not_allowed`. The page says to sign in on the server itself for that |
| The browser is signed in as another account, and the page could not ask or was not answered | The page asks without a name; a redeem without `"replace": true` over another account's complete session is `409 other_account_signed_in`, and both sessions stay |
| A hub session is two hours old | It ends. Opening the server from the hub again makes a new one |
| A browser extension or proxy reads the fragment | It can use the ticket once, within 120 seconds, from the same device and tailnet login that asked the hub (step 10), or from the server itself over loopback. This is the residual risk of the fragment transport |

### 9.12 Before turning it on

The security review that signs off on 9.1 checks at least: that the hub asks for its own TOTP code within the
10 minutes and that a recovery code does not count (section 10); the verification order and its tests, using the
ticket vectors; the device check of step 10; the transactions of 9.7, with the disconnect tests; that grants end
in every case listed in 9.3, replacement included, and that each of those events revokes the account's hub
sessions in its own transaction, with a test per event; that going idle and revoking are one transaction; that the
switch-off clean-up commits before the first request is served; that a hub session whose grant row is gone, or
whose link is idle or gone, or whose switch is off, is refused on its next request even when no revocation ran
(9.3); that a hub session is refused on every route of 9.9, by the route-walk test, and ends after 2 hours; that
everything a hub session does is audited as a hub session's, with its hub user and session (9.10); that
every socket a hub session opened closes when the session ends, at its expiry included; that
the redeem route is rate limited and audited; that `/hub/enter`'s first script removes the fragment before any
other script runs, that no request leaves the page before that, that the ticket goes only in the redeem call's
body and that the page loads nothing from another origin; that the page asks before replacing another account's
session; that `JD_HUB_SIGNIN` with a test origin refuses to start in a release build; and that the user-facing
text on the opt-in screen says what the hub can then do, what a hub session cannot do, and that turning sign-in
off ends the hub's sessions but does not undo what was done in them. The review of JD 0.8.5 goes through these in
order, with the code and the test for each, in
[docs/audits/2026-11-05-hub-signin/security-review.md](../../audits/2026-11-05-hub-signin/security-review.md).

## 10. What the hub must do

This list is for the hub implementation. Each item is stated above; this is the checklist.

- Serve the six routes of section 4, and nothing else under `/api/hub/v1`, on its tailnet name with a valid
  certificate.
- Check signed requests in the order of 3.1, with the ±60 s window and an atomic sequence compare-and-store.
  Before step 5 passes, spend only a budget keyed on the caller's tailnet address; change nothing about the
  named request or server.
- Keep request ids and server ids apart (3.1 step 2). Answer `410 server_removed` to a removed server.
- Bind each request to its public key. Approve only after the hub owner types the request's code, which the
  hub never shows while the request is pending, or on a valid one-time token. Keep at most 3 pending requests
  per tailnet node and 50 in all. Store tokens as hashes; make them single use and at most an hour long; never
  put one on a command line; bind the `local` token to `HUB_LOCAL_NODE`, and any token the owner bound to a
  machine to that machine.
- Create the server row, end an older row with the same key, and mark the request consumed only when the
  approval is collected (4.2). Repeat the approved answer until 10 minutes after `expiresAt`; then expire an
  uncollected approval and release what it held.
- Sign every command with the pinned key over the receiving server's `serverId`. Use ULIDs and the expiry
  for the kind (4.4). Never send a command outside the scope the server last reported.
- Deliver commands only through the long poll, one verified poll per server, and keep results.
- Decode heartbeats field by field (5.3), keep only what passes, and build everything shown or relayed from those
  values. Accept 15 a minute per server, counted after verification.
- Reply to heartbeats with `fleet` and `notices` that follow section 6: other servers' `version` empty, the
  owner's sharing setting honoured, the whole reply at most 240 KiB.
- Never send `siteKeys`. Never rotate the hub key in version 1.
- Never reveal plans, seats or pauses to a dashboard.
- Confirm each request's and heartbeat's source address with WhoIs, show it first on the approval screen, and
  flag what does not match it.
- For sign-in: offer it only when its own setting is on; issue a ticket only for a hub user with a complete
  session whose last TOTP code (not a recovery code) in that session is at most 10 minutes old (else ask for a
  code first), only to a server whose latest heartbeat carried a grant for that hub user, with the session's
  tailnet login and the asking device's `StableNodeID`, a fresh random nonce and `exp ≤ iat + 60`; put the ticket
  only in the fragment of a top-level navigation; never log it. Never give a hub user name that was ever used to
  another hub user.
- Use the test origin only in tests, and never present a hub at a test origin as a product feature.

## 11. Failure modes

| What happens | What the dashboard does |
| --- | --- |
| The hub cannot be reached, or answers 5xx | Backoff from 1 s to 5 minutes with jitter. The page shows the last error; the switcher says "Hub unreachable". Nothing else changes |
| `stale_time` | The page says the clocks differ by more than 60 s; every request is signed with the local clock |
| `bad_signature`, `unknown_server` | The page says the hub does not accept this server's signature and suggests disconnecting and connecting again. The link is not cleared automatically |
| `410` on a signed request | The hub removed this server: the link, policy, cached view and sign-in grants are cleared, the identity kept, `hub.unlink` written by `system`, the loops stop |
| A response that is not protocol 1 (an unknown field, trailing content, over 256 KiB) | An error; never partly trusted |
| A redirect | Refused |
| A key announced in a heartbeat (`siteKeys`) | Ignored: no key is added, no pinned key's `notAfter` changes and none is dropped. A warning is logged once per link (4.3) |
| Another machine answers at the hub's name | Nothing is sent to it. The connector goes idle (`hub_url_refused`, "the hub's machine changed"), hub sessions are revoked, `hub.link.node_changed` is audited. Disconnect, then connect again once the hub is the machine you expect (2.4). While a request is pending, the request ends as failed instead, and nothing from that machine is pinned |
| `JD_MASTER_KEY` changed | The identity cannot be opened. An unlinked install makes a new one; a linked one says "re-link needed" |
| The database is restored from an older copy | The sequence continues from the clock (`max(stored + 1, unix milliseconds)`, 3.1); the hub accepts it. Nothing to do |
| The server moved to another tailnet, or the test origin was removed | The connector goes idle and says why (`hub_url_refused`), and hub sessions are revoked. Disconnect, then connect to a hub on this tailnet |
| One element of `fleet`, `notices` or `signIn.users` is malformed | That element is dropped; the rest of the reply is used (6) |
| The hub is reinstalled with a new key | Commands fail at the key check (refused, audited). Disconnect and connect again; restoring the hub's backup avoids this |
| The server is mid-update | Its heartbeat stops for about a minute and comes back with the new version; the hub shows `updating` meanwhile |
| The scope is narrowed while a heartbeat is being built | The scope is read again after the machine is read, and the body is cut to it |
| The dashboard restarts mid-command | The record is closed as failed on the next start and reported once |
| `JD_HUB_LINK=false` while linked | The link stays stored and idle. Nothing is sent. Disconnect clears it and tells no one |

## 12. Test vectors

[`hub-link-vectors.json`](hub-link-vectors.json) holds every vector. Ed25519 is deterministic, so each signature is
exact. Both implementations must carry these in their unit tests.

| Section | What to check |
| --- | --- |
| `keys` | Three keys from RFC 8032 section 7.1 (tests 1, 2 and 3): `server`, `hub` (kid `hub-2026-11`) and `other-hub`. Derive the public key from the seed; compute the fingerprint |
| `canonicalJson` | Decode `input` in the value set, canonicalise, compare with `canonical` and its `sha256` |
| `rejectedArgs` | Each `input` must be refused before canonicalisation |
| `requestSignatures` | Build `signedString` from method, path, body, time and sequence; sign with `seedHex`; compare with `signature`. The hub side verifies `signature` against `publicKey` |
| `commandSignatures` | Canonicalise `args`, build `signedString`, sign with `signerSeedHex`, compare. Then verify as the dashboard does, over `verifyServerId` with `verifyPublicKey`: `expect` is `valid` or `refused` |
| `heartbeatBodies` | Decode `body`, the exact text of one `POST /heartbeat`, by the rules of 5.3; what the hub stores must equal `stored`, compared as JSON. `scope` is the body's `server.scope`. The cases are the fleet fields of 5.4: all four at `operate`; the same body at `observe`, where both lists are dropped whole; list elements that fail a rule and are dropped while the rest stay; `os.updates` without `security`; optional fields that fail and go alone; fields that fail whole; and empty lists, which are stored as empty. The dashboard's side checks that the fleet fields it sends are the ones these bodies carry |
| `signInTicketContext`, `signInTickets` | Redeem `ticket` against the context (pinned kid and key, hub origin, `serverId`) at `now`, from the case's `client` or else the context's `client` (an address and tailscaled's WhoIs answer for it), through steps 3 to 11 of 9.7; the result must be `expect`, and an accepted ticket's step 10 must record `deviceCheck`. Where a case has `secondRedeem`, redeeming the same ticket again from the context's client must give it (`ticket_used` after a success; `ok` after a `wrong_device`, which spends nothing). `payload` is `null` where the JSON text has a repeated key. A case with `altered` had its ticket changed after signing (a swapped payload, a fifth part, a padded segment, a signature in the standard alphabet), so the identities `ticket = v1.<kid>.<payloadSegment>.<signature>` and `payloadSegment = base64url(payloadJson)` hold only where `altered` is absent. The hub's signer must reproduce `ticket` for every `ok` case with `hubEncoded: true` (compact JSON, keys in the order of the 9.4 table). Steps 1, 2 and 12 to 14 need a real dashboard and are not in the file |
| `helloBodies` | The three exact hello bodies |
| `protocol2` | Protocol 2's vectors, under one key so every key above stays byte for byte. Its lists `heartbeatBodies`, `results` and `jobs` hold entries `{name, scope, body, stored, note}`: `body` is the exact bytes sent (only protocol 2's keys, for a heartbeat), `stored` what the hub keeps after dropping what fails a rule of 7.3.1, 7.4, 7.5 or 7.8. Where `body` equals `stored` the dashboard writes exactly those bytes, and its tests check it. `commandSignatures` has the shape of the top-level list: a kind of protocol 2 is signed as every kind is, and a build that does not run it refuses it at step 10. The pull requests that add kinds and keys add their own entries to these lists |
| `protocol2.siteCheck` | The argument, address, status and result vectors of 7.11, including invalid fields the hub drops and the verdict it reads. The signed command is in `protocol2.commandSignatures`. |

The keys and their fingerprints:

| Role | Public key | Fingerprint |
| --- | --- | --- |
| server | `11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=` | `21fe:31df:a154:a261` |
| hub | `PUAXw+hDiVqStwqnTRt+vJyYLM8uxJaMwM1V8Sr0Zgw=` | `39f7:13d0:a644:253f` |
| other-hub | `/FHNjmIYoaONpH7QAjDwWAgW7RO6MwOsXeuRFUiQgCU=` | `dac0:73e0:123b:dea5` |

The `server` and `hub` keys are the account link's own vector keys, and the cases marked `"source":
"account-link"` are that protocol's published vectors. They pass unchanged, which shows the algorithms are the
same.

One request vector, for reading without the file. `POST /api/hub/v1/heartbeat`, body
`{"protocol":1,"sentAt":1761350400}`, time `1761350400`, sequence `42`, the server key:

```
signed string   POST\n/api/hub/v1/heartbeat\nee341c8e79b968efdc9c6624e4082ef76da73cb863eea0d9254865a9af8b0d69\n1761350400\n42
signature       8KpmyTh5ycuZjRNnxY3Wi0fFVB1lzQ5mxETekoaX33wET1bqAIMSzWD90zgIBIJZfLNqVmIwUr3cqGY9GwFgDg==
```

One command vector. Server `7a0d3c1e-0000-4000-8000-000000000002`, id `01JB0000000000000000000011`, kind
`container.restart`, args `{"container":"shop-web"}`, expires `1761351000`, the hub key:

```
args sha256     0b9f5b229e2ef3629c47700b7b4e220ba1bef8fa61bd2a1c2c9433c1a9528a36
signed string   7a0d3c1e-0000-4000-8000-000000000002\n01JB0000000000000000000011\ncontainer.restart\n0b9f5b229e2ef3629c47700b7b4e220ba1bef8fa61bd2a1c2c9433c1a9528a36\n1761351000
signature       6F9aRT0gyp09zPXKhMteGbeG5YlFP6JeR8T6pDHFliPU2H9k6ZH4b6jwTr9PJo33A8aO/5P/Uo5+GY6LGqPIBQ==
```

The request and command vectors were checked against the dashboard's own `requestMessage`, `signRequest`,
`decodeArgs`, `canonicalJSON`, `commandMessage`, `Fingerprint` and `Service.verify` when this file was written.
The ticket vectors were regenerated on 2026-11-05 for the amended 9.4 (every payload now carries `tsLogin` and
`tsNode`, so every ticket signature changed) and grew from 12 to 37 cases: the accepted side of each time
boundary, the JSON rules of 9.4, the ticket shape, and the device check. They were checked by two independent
implementations of 9.7 steps 3 to 11, one in Go that scans the payload with `json.Decoder.Token` and one in
TypeScript, since the dashboard has no ticket code yet. A Go decoder that decodes the payload into a struct
fails three of them (a key in another case, a repeated key, `next: null`), which is what they are for.

The heartbeat bodies were added on 2026-12-04 for the fleet fields. Each `stored` was checked against two readings
of 5.3: the dashboard's test, which holds the rules of the four fields as this text states them, and Just Hub
0.5's own decoder.

## 13. Changing this protocol

- A field added to a **response** is a new protocol version. A v1 dashboard decodes responses strictly.
- A field added to a **request** body is not, because the hub ignores what it does not know. A field added to
  the snapshot still has to be added to `snapshot_test.go`'s pinned set and to the scope table on the Settings
  page, and here in 5.1. A field only the hub should see goes into the hub link's own keys (5.4), never the
  snapshot, which the account link sends to just-dashboard.com.
- A new command kind is a new protocol version on both sides. Protocol 2 is the exception it set up: within it, a
  new kind is added by registering it in `hublink/kinds.go` behind one of 7.5's capabilities, with its
  section here and its vectors under `protocol2`, and the hub sends it only to a dashboard whose heartbeat lists
  the capability. A new capability changes 7.5's closed table, here and in `hublink/capabilities.go`.
- A key added to protocol 2's heartbeat goes in 7.8's table and `hublink/keys.go`'s registry; one that can grow
  joins the shared budget of 7.8.1 with a way to halve it.
- The hub link must stay byte-compatible with the account link's signing. If one changes, both change, and the
  reference vectors here are updated with the site's.
- Every change updates the vectors file and this document in the same pull request, and the hub repository's
  copy (`just-hub/docs/protocol/`) in its next change.
- The amendments of 2026-11-05 were made in the hub repository's copy first, with
  [`hub-link-errata.md`](hub-link-errata.md); the dashboard's copy takes them, and the errata file, in its next
  change. They change the ticket payload (two required fields) and nothing else that is signed. Until then the
  two copies differ, and `scripts/sync-vectors.sh` reports it.
