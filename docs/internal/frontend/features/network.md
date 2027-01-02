# Features: Network

The route areas of `/network`: what each page is responsible for, then, under **Implementation**,
the files that own it and the specs that check it.

## `/network/*`

All eleven detail routes use `DetailPage`. The back link returns to the list, which owns search,
order and filtering. Previous and next buttons and Alt+↑/↓ no longer switch items. The Tools
workbench still has its tool picker. `tests/browser/network-detail.ts` checks the space between
the gutters, keyboard behavior and the parent link.

When text is enlarged, `DetailList` can put the label and value on separate lines.
In narrow rows the address comes first, then
readings and controls. Transfer totals can split between directions. Preserve the
units, the failed probe's explanation, the exception menu and the VPN download label
when checking these pages at 320px.

Connections, DNS, Socket history, Protection, Routing, Traffic and VPN use the shared
[page views](../components/tabs-chips-segments.md#page-views). So do the detail pages for a DNS
engine, device, egress group, saved run, live or removed tunnel, peer, packet capture, network
namespace and remote address. The identity spans the page above the controls and content.
From `xl`, when at least 1024px remain inside the gutters, a 176px list sits 24px to the left
of the content. Otherwise the **View** button opens the same choices above the content.
Traffic keeps the same 24px top inset as the Network overview with either
control. On a phone, Escape returns focus to **Group actions** on an egress group and
**Engine actions** on a DNS engine. After a view selection, focus returns to **View**
(`network-egress.spec.ts`, `network-dns-engine.spec.ts`).
Settings are centred in the active panel and fill up to 48rem.
Capture, namespace and tunnel details reserve the space for their list or picker while loading.

Eighteen reporting pages: topology/overview, interfaces/namespaces, IPv4/IPv6 routes and policy
rules, monitored egress groups, firewall, gateway/NAT, protections/blocklists,
WireGuard/Tailscale/Headscale, resolver/hosts/lookup and private retained native DNS policy/trust
evidence, traffic/shaping/eBPF, connections and tools. Connection path (a tool of the Tools
workbench since 0.8.7; `/network/investigate` redirects to it, and the command palette finds it by
its name through `TOOL_ALIASES` in `components/command-search/model.ts`) adds source/container
evidence with explicit basis and scope, the native nginx stream on the destination port as observed
evidence with the backend leg nginx logged for a measured connection, and each forwarding site's
service policy; Saved runs adds bounded durable lifecycle, retention, export and compatible
comparison, each run a page of its own (`/network/runs/[id]`, `components/network/run-page.tsx`:
Result, Compare, History and Details). The list puts the DNS record type before the target and
hides the state filters when all runs have the **Completed** state. **Watched probes** below the
runs are TCP endpoints the proxy monitor checks on its schedule, with each connect time and
controls for administrators to check now or stop watching
(`components/network/watched-probes.tsx`, `lib/watched-probes.ts`), started from the TCP port
check's **Watch on a schedule**.

`DiagnosticFacts` keeps the outcome and tool or port on the first compact line and gives
the target or capture interface and family their own line. **Rename**, **Run and save** and
**Save this result** use
`PromptDialog` with a visible Cancel. The second action snapshots the selected diagnostic and
starts it only on submission. The third saves the server-held result by ID without a new
measurement. **Retention policy** reviews both the finished-run count and the age in hours.
A failed stage names the stage and shows the recorded reason when available.

Each packet capture keeps a bounded, immutable scope, dated progress and cleanup, a private PCAP and
a separately redacted support export. **Captures** counts all captures above search on a phone,
where each row's details start with state, protocol and port. **New capture** moves from the header
into the empty list only when the server confirms there are no captures. A capture's page
(`/network/captures/[id]`, `components/network/capture-page.tsx`) shows the interface, filter and
file on **Overview** and the record on **Facts**. Both show the full **From** and **To** filters
with copy buttons when set. Reload never starts capture.

Drift adds desired/render/runtime identities, measured activation and reviewed
selected owned repair with mandatory reconnection. Egress groups (`components/network/egress/`) are
a list and a page a group: `/network/egress` opens on an identity line (how many of the six slots
are used, how many carry traffic, how many switch on their own, members proven) over one card a
group (the carrying member, how many members are down, how it switches, its verbs in a menu).
The warning stays with its group when the line wraps. **New egress group** keeps one draft
through **Members**, **Traffic**, **Probes**, **Recovery** and **Review**. On a phone each
step fills the screen. Back keeps the values and returns to the previous step, or to Review
when editing a section from there. The footer stays in reach as space permits. Moving
between steps never writes. Review links back to each section and displays selectors
and protected addresses as masked networks. The limit applies to four distinct protected
networks. Editing preserves the original input. The first invalid field gets focus in its step. Editing an existing group starts at Members and goes straight to
Review. Only the final action sends the group. A refused request leaves the draft open and
dismissing a changed draft asks before discarding it. Creation leaves the group disabled.
`/network/egress/[name]` is the group: the carrying member as its state, **Run simulation** as the
command, then views in the address (`?tab=`). **Members** shows the measuring cadence, round
trip, loss, recent samples, advice, readiness and bindings. Each member's state is separate
from **Last probe**. A probe can fail while the member is still up. **How failover works** explains
the failure and recovery thresholds and the hold between switches. Its 44px touch target ends
above the table, including on a phone in landscape. **Probes and connections**
shows the targets, protected addresses and what happens to connections on a switch.
The other views are Decisions (a timeline whose evidence opens on the routes
before and after, the measurements and the connections moved, pinned and flushed) and Simulation
(the last run's expectations and phases). Destructive confirmations guard fail over/fail back now, enable,
disable, removal and turning automation on, which stays disabled until a passed simulation of the
current configuration; an account that cannot use a verb is not shown it.
Address planning joins held reservations with fresh overlap coverage and native owner
handoffs; External checks retain scoped signed source evidence; Socket history defaults off and
separates native TCP deltas from explicitly reviewed kernel TCP/UDP payload subtotals, retained
ownership and coverage gaps. Traffic explicitly distinguishes download policing from owned IFB/CAKE
SQM. The title pairs incoming and outgoing arrows with the chart's receive and send colours.
The identity line shows the uplink, rates, age of the newest reading and whether history
is kept. On phones, Traffic and its container and eBPF program pages keep the state
visible and show only the facts that fit in full beside it.
Four views live in the address (`?tab=`: Bandwidth, Budgets,
Shaping, and the eBPF programs, each of which is a page, `/network/traffic/ebpf/[id]`, with
the type filter in its link back to Traffic). Search the program list by name, type or ID, and
the container list by name, including quiet containers. Below 16rem **Show all** gets
its own line under the container search. Totals and shares still describe the whole inventory
or window. Both lists remember the search and focused row, and the return link
keeps the exact chart span, even when the container read needs a wider named window.
Bandwidth leads with the device chart and its window. **Live on this server** follows that
first chart, before any other devices. Its three readings keep traffic on the uplink, TCP
retransmissions and round-trip times separate. Their labels make clear that they describe the
server now, even when the chart is showing a different device or a past window. Read the
uplink’s packet rates here and its errors and drops below the plot. Other devices show
both rates and faults below their plots.
The window is in the address (`?window=`, or a typed or dragged `?from=&to=`) and a recorded one says
its throughput spread in words with (admin) change/incident marks. Below `sm`, **Chart device**
sits beside **View** when several devices qualify. The window uses the row below.
On a fine pointer, the `?` for keyboard shortcuts closes the identity line.
The selector names the single plot. It disappears if the recorded window is unavailable,
and restores the choice on returning to Live. When a device goes away, the plot falls back
to the uplink or first device. The other devices stack their two rates, use the same window
and flag missing readings. The legend's **Now** becomes **Last average** for a recorded window and **At cursor**
when inspecting a point. A container's **Latest sample** shows its age and a rate from the two
newest samples. Help explains why a stale or lone sample can give zero.
Devices carry alert-only transfer budgets set in a sheet. The programs moving bytes now and the
containers that moved the most over the window are two `RankList`s with each one's share of what
moved (`workloads.tsx`; two bar
readings until #722). Under Programs, an `Explain` shows how many connections fell between
reads. A tap, keyboard focus or hover reveals the full sampling limits and the socket history
state. UDP peers have no byte counts. Every container opens its own page (`/network/traffic/containers/[name]`: chart, service,
attributed peers and a link to Docker), each queue is a one-line card whose sheet holds
its evidence for any account and the form for an administrator: what the next change does with it
(kernel default, preserved fq_codel, refused foreign tree) and the parameters drift changed in
place. CAKE shows its measured per-class delay. The upload and download forms share
`CakeFields` and the numeric limits in `cake-profile.ts`. Each direction keeps its own profile,
rate units, validation and write. Congestion control is compared on live sockets before and
after a switch. eBPF
programs open into maps, attachments and cost with the dashboard's observer marked. **Time per run**
says **Timing unavailable** unless both the average and run count are positive. Help explains the
kernel timing setting and its overhead. An install is followed by configured/active/verified phases
(`components/network/traffic/`, `components/install-handoff.tsx`).

Connections opens on its identity line, lists each address as a one-line card, gives an
address a page of its own (`/network/connections/[address]`: its sockets, closes and layers, a past
hour from socket history), and blocks with a reason, an end and an incident
(`components/network/connections/`); VPN
opens with a direct **Refresh VPN** action. The header leaves active-view totals to the view
that owns them. It shows one kind at a time as a view in the address (`?tab=wireguard`, the
default, `tailscale`, `headscale` where this server runs one, `log`; `components/network/vpn/views.ts`),
each kind on its own identity line with no tile row, opts in to IPv6 addressing and separate
egress with per-family evidence and translated-connection counts on the row that switches that
family's exit. With one active tunnel and no others, the WireGuard view shows the online count on
the tunnel itself. The first tunnel is set up inline. Subsequent tunnels use a dialog with a
persistent action row and a UDP firewall note. Device and site creation repeat the tunnel and
its network. A replacement configuration stays open until acknowledged. The tailnet's
**Stop offering** action identifies its prefix and has a separate touch target from **Keep**.
Peer previews and full lists use `ChoiceRow` links. Desktop rows align both
transfer totals and the last handshake in columns. On phones the totals stack below the status.
Back restores the focused peer and scroll position for that tunnel and view. The peer editor
compares the current fields with the values shown on opening. A device without recorded
client routes still supplies those routes on its next save. Opening it and leaving without
an edit needs no discard confirmation. The rows (`TunnelPeers`) mark stale always-on
handshakes, captured transports and passed budgets on the peer they are about and wait, before
their read, at the counts the last one had (`TunnelPeersWaiting`), a tunnel has a page of its own (`/network/vpn/<name>`:
endpoint evidence, trend and what each peer moved, lifecycle with outcomes, kept for a removed
tunnel beside its restore), and each peer has a page of its own since 0.9.22
(`/network/vpn/<tunnel>/peers/<id>`, `peer-page.tsx`, using the public key for a peer without a numeric ID) whose
**Overview**, **Traffic** and **History** views hold its findings, configuration, trend, endpoint
history, alert-only budget, site verification and a Linux kill-switch download, with **Edit** (a
device's regenerated configuration) the line's command and **Remove** behind its menu.
On a tunnel, the help beside **Check endpoint** has its own touch target. Opening help
leaves the endpoint unchecked.
Before **Save Linux kill-switch file**, the page warns that the switch blocks local routes and
leaves the device offline if the interface drops. Help covers Windows and phones.
**Forget the saved copy** deletes only the stored configuration. **Remove** revokes the peer's
key and disconnects it. The VPN page offers to restore archived tunnels and shows tailnet machines
and Headscale nodes as one-line cards. Tailscale shows its sign-in address while waiting for
sign-in, and saves the exit-node offer and subnet routes together. Headscale approval and key expiry
are read-only
(`components/network/vpn/`: `tunnel-page.tsx`, `tunnel-reading.ts`, `tailscale-offers.tsx`,
`peer-actions.tsx`, `archive.tsx`). A session opened through Just Hub is not offered what the server
refuses it there (adding or editing a peer, a peer's configuration, restoring a tunnel) nor, on DNS,
connecting an engine or changing its connection: `components/network/hub-session.ts` reads the
account's own sessions and finds the one in use. A known Hub restriction stays in effect through
a refresh. A change of session clears that reading. Twenty-six admin-only server diagnostics, each rendering one
shared structured result (verdict, checks, findings with owners, facts with their basis, tables with
in-product row links, metrics and limits) with raw output behind a disclosure, a server-held quick
result that saves without rerunning, trusted SSH fingerprints and saved Wake-on-LAN devices; an
exact IPv4/IPv6 subnet calculator available to read users with local prefix comparison and an
admin-only shared-IPAM overlap check; five new host/LAN tools, IPv6 GRE with tunnel keys and packet
limits, VXLAN multicast and bridge membership. Backend permissions/ownership/path guards govern
mutations; read-only users retain inventory; failed reads retain data with a dated retry warning.
Routing distinguishes an inferred reply path from a kernel lookup by target, source and mark.
Tailscale route drafts survive rejected writes and retry against current preferences.
`TailscaleBlock` keeps the last readable offers and the form mounted when the VPN endpoint
reports a Tailscale error or unreadable preferences. Save waits for a successful read.
On recovery, edits apply to the latest offers. A withdrawal or exit-node change made elsewhere
stops counting as an edit and cannot reappear on a later poll. The save bar reopens Tailscale
to focus an invalid subnet, and a tunnel's **History** command checks the same page guard as
its name. Covered by `tunnel-reading.test.js` and `network-vpn-page.spec.ts`.
Docker attachment candidates distinguish failed reads from an
empty list. The overview adds per-family ways out (NIC source apart from the unobserved provider
identity, forwarding per family), live rates on the topology lines, tracked flow counts in
**Paths in use**, the live ring's observation age, chart selections that drill into the devices that
carried them, explicit errors for failed readings. Interfaces flag incomplete Docker joins, read a
device's driver, offloads and error counters, show a bridge as a switch (VLANs by port, FDB) with a
native/tagged VLAN policy for managed ports, preview a bridge move before it is offered, check
tunnel/macvlan/dummy readiness without sending traffic, edit a unicast VXLAN's flood ends and open a
namespace as its own network (routes, resolver, listeners and a kernel route question) with handoffs
between veths, namespaces, the investigator and the routing form. DNS lookup follows effective
resolver policy; direct comparison requires named destinations and disclosure acknowledgment.
Gateway separates installed readiness from measured reachability (a target check from this server
and, for administrators, external evidence after the last change), previews each forward or NAT
change's impacts and modeled policy layers while the form is edited, offers one-to-one, IPv6 prefix
and destination-scoped NAT, and flags a drifted auto source-translation decision with its re-decide.
Forward rows put the source scope and device before the name, alongside the protocol and
readiness. Open **Readiness and evidence** for translation details, packet and byte counts
since the last load and any totals carried across reloads. Protection
(`components/network/protection/`) opens on an identity line (what the lists dropped and the limits
refused, New blocklist as its command) and one reading line of the connection table's fill
(`table-reading.tsx`; the lists and limits are the views' own rows), and has
three views in the address (`?tab=`): the lists, limits,
exceptions and trusted addresses as one-height rows, the connection table (administrators), and the
kernel's protections as a settings column on the shared save bar. Staged kernel changes survive
view switches. Leaving Protection from any view asks before discarding them.
On a phone each blocklist shows its state and network count. Open the editor for packet
totals, fetch errors and enforcement evidence. The country picker keeps each checkbox’s
44px touch target inside its row and the scrolling list (`network-protection.spec.ts`). The URL of a preset identifies a Spamhaus or FireHOL
feed, so a custom list name cannot supply its logo. Protection adds service-profile limits
with a ceiling for everyone and meter occupancy. From `sm`, a limit with at least two samples
shows the busiest minute's refusal count over the last 24 hours beside the cumulative count.
Protection also supports scoped expiring exceptions, trusted-address notes with staleness review,
feed schedules, signatures,
diffs and provenance, a list preview
naming local networks and open sessions, explicit session revocation, workload kernel profiles
staged beside hand edits with per-interface effective values, and the connection table's band,
charts, shares and what they point at. Private verification is available,
and IPv4 WireGuard full tunnels explain IPv6 leak blocking. DNS and VPN each keep their service's log
as a view and Interfaces ends on its own — the resolvers, tunnels and link daemons the page lists, read in the shared
`ServiceLogs` pane ([`docker-files-logs.md`](../../backend/docker-files-logs.md)). The [complete
inventory](../../../audits/2026-10-08-network-audit/README.md) distinguishes UI, API and inspection
limits

**The three evidence pages share one layout (0.8.7).** External checks, Address planning and Socket
history each opened on four tiles over a paragraph, a form and a framed table, with their forms folded
into disclosures. Each now opens on an identity line (`IdentityHeader` in its project layout, its facts
through `IdentityFacts`) whose state is the page's verdict and whose one command is its main verb.

- **External checks** (`components/network/external/`): this server's approved services are reading
  lines, each the last check's outcome (`external-services.tsx`, `reading.ts`: reached, a measured
  stage refused, partly unknown, in flight, or no measurement, which is never red). On a desktop
  the selected check opens below the table. A phone row keeps the IP family and port beside
  the service and shows the age and a written outcome for each of DNS, TCP and TLS. The
  full comparison needs 56rem of panel width, so larger text also gets compact rows. The menu
  button’s accessible name includes the family, port and time. Selecting a check takes
  the pane (`?check=`). Back or
  **Back to checks** returns focus to its row. **Compare** is on the list when at least two results
  are available. A missing check stays unavailable. Expired or cancelled checks leave unmeasured
  stages **Unknown**. Picking a source opens the check form. Run a check, Enroll a source (the one-use credential
  is shown in the sheet that made it and stays reachable from the source's menu until it expires) and
  Compare are sheets. Revoke needs `destructive` as well as `system.admin` (`network-external.spec.ts`).
- **Address planning** (`components/network/ipam/`) puts **Preview** beside the prefix
  or below it when the form is narrower than 16rem. Pools
  form a plain list of readings. Each pool shows exact planned, observed and unavailable counts
  with owner logos, or **Blocks
  unknown** without a reading. The active pool and **Reserve a block** share the free-block
  estimate (`PoolEstimate`). **Coverage unknown** precedes it if the pool or any source was
  incompletely read. The form warns that unread allocations may overlap a candidate and requires
  acknowledgement of reported source gaps (`network-ipam.spec.ts`). Coverage lists sources and
  any report limits. An empty list cannot establish that every source was read. **New pool**
  is in the menu while a pool is active, in the header when all are retired and in the empty
  state for the first pool. New pool and Reserve are sheets. On phones the owner and status
  sit below the prefix. A reservation's `ChoiceRow` links to Docker or WireGuard
  creation while reserved (`?ipamReservation=`). The plan's explanation uses `Explain` in its
  control layout to leave the actions menu a separate touch target. Retire and Release need `destructive`.
- **Socket history** (`components/network/flows/`, `components/network/kernel-observer.tsx`): with the
  recorder off and nothing kept, the page is what would be sampled and kept, one sentence and Start
  recording. The three views (`?tab=`, `flows/views.ts`) are **Socket hours** (the default),
  **Kernel observer** and **Latest sample**. Socket hours names the applied UTC day above
  the rows. Export uses that same day, including while a different date is being edited. The
  coverage summary beside the filters opens the day's recorded, unrecorded and incomplete hours. The 24-hour strip gives the detail for a selected hour. It fits
  4, 6, 12 or 24 hours per row to the panel width, leaving each hour at least 44px on
  touch screens. Its loading state reserves the same rows. Gaps are
  unknown when coverage is capped. Below 16rem of toolbar width the date gets its own line
  above Read and Filters. Choose a day in the toolbar or open **Filters** for the observed peer IP and container identity. **Apply filters** reads the
  selection and **Cancel** discards the edits. Wide tables lead with the UTC hour and place
  the endpoints together. A compact table moves the measurement source under the socket
  state. Narrow lists keep the hour beside the owner, give the endpoints
  their own line and say **Bytes unavailable** once for native UDP. The owner opens the
  selected socket hour below the rows. Totals keep native counters separate from kernel
  payload observations. The selected socket's heading wraps the full owner name. The
  24-hour strip also gives retention totals across all days. On phones, **Retained observer
  gaps** fills the screen. Closing it keeps the selected hour.
  Even with no socket rows, stored sampling cycles can take space or a pruning count
  can remain. Show those figures while there is still storage or a count to report.
  The recorder facts link to the kernel observer. The other views lead with
  their own evidence, followed by storage totals across the record (`flows-kept.tsx`).
  Sampling policy is a sheet, Erase is in the menu, and the opt-in kernel observer keeps its own
  reviewed activation. Latest sample includes the measurement limits (`network-flows.spec.ts`).

**The overview, Firewall, Gateway and Drift open on a project's line (0.8.7).** None keeps a row of
tiles. The overview's line says whether the uplink is up and has *Run a check* as its command; In
and Out are two reading lines, and the topology is a run of reading lines — the firewall, the
connections, then each link, tunnel and Docker network, each a way to its page (`topology.tsx`,
a wiring picture until 0.9.22, #721). An active, recognised firewall carries its product mark.
A Docker network adds only the distinct workload products beside its Docker mark.
Firewall has no way back, so its shortcuts' `?` closes its identity line after the `⋯`
rather than taking a row above it, and its header starts where its siblings' do. It draws its
backend as netfilter, the filter it drives, says what its log counted as two reading lines,
refused and rate-limited (`firewall-log-readings.tsx`, each a press that narrows the log), saves
defaults through the page's save bar with inbound confirmation and preflight, and offers ufw's install where
there is no firewall. Gateway puts the chain policy and warnings before forwarding families
and counts, so the route to the evidence stays visible on a phone. **Policy evidence** repeats
the full reading with separate admission warnings for each address family, even when the header
has room for only the policy. Each row opens the evidence for that entry from its own state word.
Both readings use a full screen on phones. Forward and NAT sheets share interface and address
controls. Each shows the saved and proposed translation. An edit, even one that restores an
earlier draft, immediately retires the preview. Save waits through the 400 ms delay and the
request for a valid response with no refused impacts. Warnings remain visible and allow saving.
Failed checks have a retry. Turning forwarding on checks the draft again and leaves the save
to the operator. **Decide again** needs a successful preview of the unchanged forward.
Save, **Decide again** and Remove check the current entry against the one that opened
the editor. A change to its settings or enabled state requires reopening it. Updated
traffic counters and evidence leave the review intact.
Readers can inspect entries without requesting administrator-only previews.
On a touch screen the NAT counters have their own press area below **Share a network**
when the header wraps. Drift puts comparisons before inspection history, with state filters, search and a
**Comparison scope** picker with counts. A scope that empties on inspection stays selected until
cleared. The boot unit opens **Activation**. The repair plan lists selectable resources and
opens **Excluded resources** from its count. Both readings fill the screen on a phone and
preserve the selected repairs. Controls on destructive routes are drawn only for an account
with that capability, and a reader is drawn none it cannot use. Checked by
`tests/browser/network-overview-firewall.spec.ts`, `network-gateway.spec.ts` and
`network-drift.spec.ts`.

**Implementation:** network pages, `components/network/`, shared security firewall/connection
components; checked by `network-*.spec.ts`, `security-ui.spec.ts` and `design-system.spec.ts`

## The Network pages in more detail

The DNS page (`components/network/dns/dns-page.tsx`) opens on the resolver's identity line: its name
(systemd-resolved, or `/etc/resolv.conf` where programs do not ask the stub), the address programs
ask, the upstream name and the share answered from
the cache (`reading.ts`, unit-tested), with **Resolve a name** as the command and the engines' two
verbs in the menu. Under it are five views named in the address (`?tab=`, `views.ts`); the anchors
older links carry (`#dns-links`, `#dns-upstreams`) open the view their section moved to.
DNS chooses the view, with an explicit `?tab=` taking precedence. The shell waits for
the visible heading before following `#dns-links`, `#dns-upstreams` or `#dns-hosts`,
including when the reader uses Back or Forward within the report.

- **Resolver** opens with **Lookup health** where resolved reports statistics. The **Resolver chain**
  shows what programs ask and groups global upstreams by configured DNS transport
  (`resolver-chain.tsx`). It keeps the active global server within eight rows, marks current
  servers **in use** and keeps each TLS name where set. Fallback, link and tunnel servers keep
  their scopes. Below 16rem, the DNSSEC setting, routing domains and upstream details can wrap.
  The other views summarise transport in the identity line. The view also shows
  failures and DNSSEC verdicts as two `ReadingLine`s, what answers on port 53 and each link's
  scope. Administrators can temporarily apply split DNS through the link's native profile
  (`link-scopes.tsx`, `split-dns.ts`, unit-tested). Apply and Discard use the last accepted
  profile as their baseline, even if a poll withdraws editing. A new generation holds Apply
  until **Use the latest profile** updates untouched fields and retains local edits.
  Where both sides changed a field to different values, choose **Keep my draft** or
  **Use current value** for each conflict. Unresolved differences survive further refreshes.
  Each configured DoT server's certificate is
  checked separately (`tls-check.tsx`). `resolver-owner.tsx` explains who writes `/etc/resolv.conf`,
  whether the page's resolved drop-in reaches programs, where to change DNS and what evidence
  and conflicts led to the verdict.
- **Lookups** (`lookups.tsx`, `?tool=`): one name shared by three lookups, each keeping its answer.
  The lookup compares named resolvers over DNS over TLS with the DO bit and asks before sending a
  private name to unseen forwarding, an acknowledgement that holds only for the name it was given
  for; the policy investigation and `dnssec-chain.tsx` are an administrator's and are not offered to
  anyone else.
- **Settings** (`settings-view.tsx`): one column of `SettingSection`s on the page's one save bar.
  `upstreams.tsx` is the resolver's form (public resolvers, servers, fallback, domains, clearing each
  list on purpose, DNS over TLS, DNSSEC and the cache as `Segments`, up to eight verification names);
  Save shows the server's verification plan in the confirmation, and every check's result, or the
  failed check of a change that was put back, lands at the head of the column (`verification.tsx`).
  It needs `system.admin` and `destructive`, as its routes do. If resolved stops, pending
  removals still count against its last running values. If the `/etc/hosts` markers break,
  Host records uses the managed rows from edit time. Both forms keep Discard and the leave
  warning while read-only. Save waits for a writable reading. A `network_read_only` refusal
  closes any open Apply confirmation and holds Save for the current resolver reading.
  `host-records.tsx` accepts only the latest overlap preview for the exact submitted records
  and file reading. Editing, discarding or losing write access invalidates pending previews.
  If Save finds an overlap that changes the address a program gets, it shows the warning
  and waits for another Save. After a successful write it checks local NSS resolution
  if any managed records remain.
  The save bar can return from another view to a resolver error. Opening an engine from
  Services asks before leaving unsaved resolver or host edits, whether the reader presses
  the engine's name, its endpoint or a detected server linked to it. After connecting a
  new engine, **Keep editing** leaves the connection saved and the DNS draft in place.
- **Services** (`/network/dns/services` redirects to `/network/dns?tab=services`).
  The ad-blocking cards hand a detected AdGuard Home, Pi-hole or Technitium to its
  native connection (the card opens it) or to a seeded connection form (Connect), over the connected
  engines and the owned setups. The engine's **DHCP** view (`service-dhcp.tsx`) reads private
  ranges and leases on demand. It distinguishes an empty lease table from an unavailable
  one and labels a retained reading after a failed refresh.
- **Log**: resolved's unit, the resolver programs and the DNS containers (`log-sources.ts`).

Every block waits for the first read at the height it had on the last visit (`ghost.tsx`,
`shapeOf`). Checked by `tests/browser/network-dns.spec.ts`, `network-dns-evidence.spec.ts` and
`network-dns-services.spec.ts`. The engine handoff and return to an invalid setting are
covered by `network-dns-engine.spec.ts`.

The DNS page's Services view mounts `components/network/dns/services.tsx` for administrators, including while
the host resolver reading is unavailable. A compact service line leads with the DNS listener
and identifies the admin port separately. A connected engine shows **Read-only** or
**Reviewed changes** ahead of the endpoint. Native connections default read-only. Replacement requires
the complete native credential and selected custom CA again. A connected engine is a page of its own,
`/network/dns/services/<id>` (`components/network/dns/engine-page.tsx`,
`engine-views.ts`): the product and version on the identity line, Review a change as its
command, updating the connection and disconnecting it in the menu, and its views in the address
(`?tab=`): Overview (owner and transport as lines, each reading's basis behind a tip; listeners;
upstreams; limitations), Clients (access, client
settings, native views, named networks/translations, filtering groups), Records (authoritative zones,
local overrides), Queries (the bounded native history), Filters, DHCP and Changes. Each keeps its
native evidence basis and unknowns. Overview pairs **Last read** with the generation and separates
**Management transport** from **Client DNS transport**. Verified HTTPS or loopback HTTP to the
engine leaves client DNS transport **Unmeasured**.
A retained native change's review is part of Changes
(`?change=<id>`). Back returns to Services. The connection's form, the owned Docker setup's form and an owned setup's review
stay sheets. Native credentials, owned setup and temporary split DNS use pinned actions.
Their forms call `useDraftClose` with `guardNavigation`. Closing the sheet, following a link or
choosing a page in Search asks before discarding edits. **Discard** releases the sheet and
checks the destination against unsaved Settings underneath. A saved connection releases its
guard before opening the engine. A refused credential submission clears secrets before retry.
Apply requires a fresh matching owner/policy, unchanged reviewed intent and explicit confirmation;
an attempted apply stays held across navigation/reload through account-scoped browser attempt IDs.
Only explicit native `verified` state reports verification. Owned removal separately names the
container, bridge and both data volumes and refuses changed identities. This UI exposes the backend's
closed supported actions; broader zone/view/client editing remains outside this first handoff.
Record/client controls in `service-policy-form.tsx` extend that scope with A/AAAA local overrides,
explicit unsigned Primary-zone records and TTL, and existing Pi-hole client group assignments.
The closed actions are `override_add`, `override_remove`, `record_add`, `record_remove` and
`client_groups`, validated by `lib/network/dns-service-policy.ts` and the retained DTO parser.
The client and domain forms share `GroupChoices`. `NativeReading` in `service-reading.tsx`
shows the native state and its evidence in inventory and filter views.
Authoritative zone reads show unsupported RR types without offering edits. Empty group membership
is an explicit request. Drafts survive field/native refusals; error summaries focus and link to the
associated controls. Retained review polls `/changes/{id}/current` for the selected native policy,
holding stale or changed confirmations and showing human record/client details before and after.
The [record/client acceptance](../../../audits/2026-10-08-network-capability-report/implementation-evidence/dns-service-policy-ui-acceptance.md)
keeps its final source, selected browser checks and actual native engine/current-read proofs separate
from the earlier handoff below. Explicit null and empty client comments have distinct labels.
Custom-domain controls in the same policy form add `filter_add` and `filter_remove` for AdGuard and
Pi-hole. The engine fixes the match: AdGuard covers the domain and its subdomains, while Pi-hole
matches the exact domain. Pi-hole additions use explicit existing native memberships, including
`[]` and ID zero; removals omit replacement groups. Unknown native group inventory holds additions.
A selected group absent from a configured refresh stays in the draft until explicitly removed;
the removal returns focus to the membership fieldset and preserves the domain and disposition.
Retained reviews distinguish absent, ambiguous and other-target policy with owner/exact counts,
and show native enabled/groups/comment metadata and configured
evidence before/readback. Full selected fingerprints and metadata participate in current-read and
open-confirmation checks; configured rules do not establish precedence or measured client filtering.
Technitium custom-domain controls remain unsupported. The
[assembled custom-domain acceptance](../../../audits/2026-10-08-network-capability-report/implementation-evidence/dns-service-domain-filter-ui-acceptance.md)
records the fresh production build, all 24 interactions, current-read holds, twelve captures and
separate exact-source AdGuard/Pi-hole configuration/restart proofs. Broader P17 acceptance remains open.
`service-filters.tsx` adds a separate native filter reading on read-only or managed connections:
redacted subscription origins, IDs, counts/update metadata, custom-rule fingerprints and explicit
native group memberships. Configured inventory, native status, unavailable/manual/app scope and
unmeasured client decisions stay separate. Failed reads retain dated same-owner data; changed
connection identity clears it. Unknown sections carry no zero-policy count or healthy verdict.
The [filter UI acceptance](../../../audits/2026-10-08-network-capability-report/implementation-evidence/dns-service-filter-ui-acceptance.md)
keeps its production build, strict decoder, browser captures and actual native metadata proofs
separately attributed.
Its [source-matched build, 13 interaction cases and phone/desktop inspection](../../../audits/2026-10-08-network-capability-report/implementation-evidence/dns-services-ui-acceptance.md)
pass, as do the [combined reachable checks](../../../audits/2026-10-08-network-capability-report/implementation-evidence/native-dns-integrated-acceptance.md).
Broader P17 acceptance remains open.

**Interfaces** (`app/(dashboard)/network/interfaces/`, `components/network/interfaces/`) opens on one
line (how many devices, which is the uplink, how many were made here, **New device**). It lists
devices by what they are for as cards with both rates, a preferred address and a count of the
others. An exceptional link state stays beside the name before the rates. A tunnel can still be
up when the kernel reports its operational state as unknown. On phones **New device** uses a
single type selector and keeps the chosen driver's fields together.
Below 18rem the cards narrow their gaps to keep the first address readable. Below
16rem a long address can wrap inside the card. The namespace cards follow with a device count
(a namespace is a page since 0.9.22, `/network/interfaces/namespaces/<named|container>/<name>`,
`namespace-page.tsx`, showing its devices, resolver and listeners on
**Overview** and its routes with a route question on **Routes**; the `namespaces/` segment keeps it
clear of a device's page) and the link log. A namespace keeps its details and route question when
the inventory fails. Its listing status reports the failure and offers a separate retry.
A device is a page,
`/network/interfaces/[name]` (`device-page.tsx`; the old `?device=` address redirects there), on the
process page's shape: its line with its state and guard, **Set up** as the command of a device that
is down, **Set down** and **Delete** in the menu; the views **Traffic** (any missing Docker evidence,
the last fifteen minutes, then the remote and local ends as two panels of single-column readings
in `device-ends.tsx` with a link to **Addresses**, lifetime counters, link errors, a tunnel's
readiness), **Addresses**, **Ports** (a bridge's ports as cards, the switch and its forwarding
database), **Settings** (MTU, bridge membership, VLANs and flood ends as sections under one save bar,
each its own write and a destructive one confirmed; the driver) and, for an administrator,
**History** (the audit trail's `network.link.`, `network.address.` and `network.native.` entries for
that device, narrowed in the page) with `?tab=` in the address. The page names the device's
owner and shows full CIDRs in **Addresses**, even on a phone (`network-device-page.spec.ts`).
Back restores the list's
search and Everything switch for this browser tab. The pure
part (`device-facts.ts`: grouping, state, views, the two ends, a change in words) is
tested in `bun test src`.

A device keeps Settings mounted after the first visit. Switching views keeps the edits
in memory, hides the bar and pauses the Settings reads and Save shortcut. Leaving the
device asks once about any form edits and changes to the native profile. The profile
keeps its separate Apply and Discard commands.

A device's Settings view adds the administrator-only native persistent profile editor
(`components/network/interfaces/native-profile.tsx`). It reads the supported existing owner, including
standalone veth profiles verified by the backend's private reciprocal-peer fences, and retains
typed IPv4/IPv6 address, DNS/domain and route drafts after refusals, and requires a reviewed generation
rebase when the native baseline changes. VRF routes inherit the observed table; edits to bond
mode/membership and VRF table/membership remain outside this L3 editor. Native writes always use
temporary apply and reconnection confirmation. The global
`components/network/change-confirmation.tsx` keeps incomplete native cleanup visible after the network
decision and offers an explicit owned cleanup retry. It is mounted in the shell for administrators and
reads `/network/changes/current` every 2 s while a change is unfinished, every 15 s otherwise, at once on
the `jd:network-change` event a change's own response raises, and again whenever the tab is shown. With
nothing pending it draws nothing, so a Network page opens on its own title: the switch that turns the
ordinary preference off was the first line of all nineteen Network pages until 0.8.6 and is one row,
*Confirm managed changes after reconnecting*, in the Network overview's last panel, *Managed changes*
(`components/network/reconnect-guard.tsx`, a store the notice and the row share, kept for the tab's life
so a reload arms the guard again; `tests/browser/network-confirmation.spec.ts`). These interactions
are checked by `network-native-profile.spec.ts`; the native manager's separate evidence and limits are
documented in [the backend contract](../../backend/network-native-managers.md).

The Routing page (`app/(dashboard)/network/routing/page.tsx`, `components/network/routing/`) opens on
its identity line (`identity.tsx`): the default way out, the counts of tables, routes and rules,
whether the server forwards as its state, *Add route* as the command and *Add rule* and *Refresh*
behind the `⋯`. Under it are four views named in the address (`?tab=history`, `bgp`, `forwarding`;
the first has no parameter). Overview (`decision.tsx`) opens on the IPv4 and IPv6 choices, a link
to **Policy rules** and a target field (`route-lookup.tsx`). An address or network typed there
narrows the routes to those covering it and the history to the changes touching it. A literal
address is also put to the kernel
(`GET /network/routing/lookup`, when the typing pauses and every fifteen seconds after), with the
packet's source and mark behind **Filters**. The answer sits under the question and repeats the
active source and mark.
With no target it shows this browser's reply path and whether it was evaluated or inferred.
Routes follow in a framed table
(`route-tables.tsx`). Without a target, **Both families** states the scope. A routing-table
filter shows matching counts on chips or in a compact selector. The device and source share a
column. Edit and Remove appear on the dashboard's own rows. A keyboard-accessible `ⓘ`
explains why a guarded row stays. **Policy rules** lists both families in priority order, the selected family first,
including the local rule at priority zero. A lookup marks the table the kernel named and identifies
a specific rule only when just one looks there (`policyRows` in `route-reading.ts`). Press a rule's
lookup text for its selectors, route count, default route and lookup answer where available.
Routes and BGP neighbours use a table when their panel has 48rem of space. Policy rules need
40rem. The loading rows and the results measure the same panel. The Routes header keeps
the touch targets for table filters clear of the help button.
With less space, each route or rule takes two lines. Press a table's destination or either line of a compact route
to read the complete addresses, device, source and comment. The table keeps multipath
and unreachable labels under Via, clear of long addresses. Editing and removing a
route remain separate actions. The phone header keeps the default gateway and device
together when they fit. History
(`route-history.tsx`) is a line a change with the observer's limits behind an `ⓘ`; BGP (`bgp.tsx`)
is FRR's neighbours, OSPF adjacencies and the route browser as framed tables, or a designed empty
state that links to Packages. Forwarding (`forwarding.tsx`) is a setting: a sentence of what on
this server needs it, then a switch row a family with its reading on a second line, changed as a draft and written
by the page's save bar (`SaveBarProvider`), which asks before it stops a family; the view stays
mounted so a draft stays on the bar while another view is read. An account that cannot change
anything is shown no command, no row verb and no switch. The page is drawn before its first read
at the size it had last time (`useViewState("network.routing.shape")`). Checked by
`tests/browser/network-routing.spec.ts`, with what the forms send in
`network-routing-firewall.spec.ts` and `network-audit.spec.ts`; the pure readings are
`route-reading.test.js`.

## Network panels

DNS Settings, Routing's Forwarding and VPN's Tailscale offers stay mounted when the
reader changes views. Each uses the [page guard](../components/forms.md) to ask before
leaving the page with a changed form, even when another view is visible.

**The Network section** (`app/(dashboard)/network/`, `components/network/`) has eighteen reading
pages following [`design-system.md`](../design-system.md) §15. Its layout renders the same
`SecurityState` the Security section does, so every page knows the reader's address and observed
service state. The pages that moved keep their behaviour:

- **Firewall** (`/network/firewall`) offers Enable or Disable in the identity line's `⋯` menu.
  On a desktop the log counts lead into the rules table, defaults, enforcement, changes and log.
  Preserved access holds the following sections in place until it settles. On a phone, only
  Rules waits for that read.
  Below `md`, the switcher under the title moves between **Rules** (including preserved access and
  enforcement), **Activity** (`?tab=activity`, log counts, recent changes for administrators and
  the log) and **Defaults** (`?tab=defaults`). Staged rules and edits to Defaults survive
  a pane change. Leaving the page through a link or Search asks once about both.
  Keeping the edits leaves the rules staged and the changed defaults on the save bar.
  `firewall-rules.tsx` shares search (`q`), the action filter (`ruleAction`) and eligibility
  between the table and phone list. The add-rule link uses `action` separately. Phone rows show
  destination, direction, source, action and risks. When the list has less than 16rem, the
  service and port wrap above the verdict and menu. Their `⋯` opens the full match, warnings,
  available history, permitted actions and any restrictions. **Back** from history returns to
  the row’s actions. When a sideways phone shows the table, **Rule history** opens directly
  with **Close**. Recorded requests and the searchable **Application profile** picker also
  fill the phone screen. Closing the picker preserves the proposed rule.
  The unfiltered list ends with the read-only inbound default. The editor excludes forwarding
  and interface-bound rules whose scope it cannot preserve. The rule dialog groups policy,
  destination and source, using source choice cards
  (Tailscale's own mark for a tailnet source) and service marks where the port identifies a product.
  Address-only deny/reject rules can be edited without inventing a destination port. Existing
  ordinary confirmations for toggle, reset and inbound-deny policy remain. The Firewall log uses
  `ufw.log`, else `kern.log`, else the kernel ring, read as the firewall lens. While ufw or
  firewalld says logging is off, the section says so and its button brings the logging default
  into view in **Defaults**.
- **Connections** (`/network/connections`): opens on its identity line — the sockets, the remote
  addresses and how many are from the internet — and two panels of reading lines
  (`connections/readings.tsx`): where the callers are, by network, and the programs they reached,
  which narrow the Live view. On a phone the searchable addresses come first. Choosing a
  breakdown below them returns focus to the filtered list. Administrators can switch between **Live** and
  **A past hour** (`?when=recorded`, `?hour=`). Other readers see Live alone. The
  three places are always read, a quiet one saying so;
  "Everything" and "From the internet" are filter chips with counts beside the search, and a
  program narrows the list to its callers. Four
  tiles stood over the readings until 0.8.7, every figure of theirs already on the page. Under it each
  address is a one-line card of one height (`connections/rows.tsx`): its network's mark, the address
  over the network, the program it reached as that product with its ports, sockets and active ones as
  figures in columns of their own, and its verbs — the block among them — in the `⋯` menu.
  When the program column folds away, a distinct known program mark sits in the corner of the
  address's network mark, keeping a Tailscale address identifiable. The footer is a count of the
  addresses shown, and what the read could not see (time since the last read,
  closes noticed, unconnected UDP) is behind its tip, "What this read cannot see". The past hour reads the
  socket history for a chosen UTC hour in the same cards (`connections/recorded.tsx`), and with the
  history off it offers the page that turns it on.
  **An address is a page of its own** (`/network/connections/[address]`, `connections/address-page.tsx`),
  in place of the peer sheet, on the process page's shape: a way back, the identity line with the block
  (or lifting it) as its one command and the lookups in the menu. Administrators can switch between
  **Live** and **A past hour** (`?tab=past`, `?hour=`). The Connections list remembers its search
  and scope on return. `RecordedHistory` keeps the same hour picker, retained reading,
  refresh action and sampling caveat in both places. The list folds addresses. The detail
  sends its address with the read and shows the individual sockets for that address.
  `?peer=<address>` on the list lands on it. The live view (`connections/address-views.tsx`) is
  three reading lines, the address, this server's ports and the programs behind them — what the summary folded:
  transports, far-end ports, socket states — then, for an administrator (`GET /connections/{address}`),
  every live tuple as one line with how long it has been seen, TCP's round trip, its state and its
  bytes, the tuples seen closing in the last fifteen minutes with the interval in which each
  disappeared, and the layers it crosses as cards that
  open the page that owns each: the firewall rules naming it or its network (rules for any source are
  counted, not listed) and its block, the kernel route that answers it, and the socket history's last
  day. The observed interval and the risk of missing short connections are visible, with further
  limits under **About socket sampling**. A role without the detail's capability reads the three
  summary lines alone. A long IPv6 address keeps both
  of its ends in a phone's card (`shortAddress`), and is whole on its page.
  "Block at the firewall" opens a dialog asking why, for how long (an hour to thirty days, or until
  lifted) and which incident — an existing saved run, or a new one that starts by recording who owns
  the address (`connections/block-dialog.tsx`); it is never offered for an address on the tailnet, a
  local network or this machine. The blocks made here are listed under the list, two lines each, with
  their end, their incident and whether the rule is still in the firewall; each opens its address, and
  an administrator with the destructive capability lifts one after confirmation
  (`connections/blocks-panel.tsx`).
- **Tools** (`/network/tools`): 26 probes, the connection path investigator and the browser-only
  IPv4/IPv6 subnet calculator occupy one workbench held to the window (`<Page fill>`), drawn as the Git
  workspace is: a strip across the top of the frame (the server's mark, "sent from this server", Saved
  runs as a quiet link, Every tool), a searchable rail and the chosen tool's pane, each scrolling
  inside the frame. Below 16rem the probe's origin gets its own line under **Tools**,
  leaving room for **Saved runs**. Every diagnostic has a mark,
  its glyph on its group's hue (`tools/tool-marks.tsx`:
  the glyphs the DNS, Certificates, SSH and Ports pages already wear). A tool with nothing run opens on
  its mark, what it does in one sentence and an example target as a button, which fills the field and
  sends nothing (`tools/tool-frame.tsx`); the sentence that stood under every tool's title is that
  empty pane and the title's tip. Below `sm` the mark sits beside the sentence to leave room
  for the example. From `md`, the rail sits beside the form, leaving the
  full height for the selected diagnostic even on a rotated phone. Its touch rows are at least 44px
  high. Below `md` the rail and the pane are one full-height pane at a time
  with a switcher under the title (`phone-panes.tsx`), opening on the tool. Other tools stay mounted while
  hidden, preserving drafts, results and in-flight requests when switching, but only the tool in view
  has its form fields in the page. Choosing a tool replaces `?tool=` and clears input parameters
  (`tools/tool-links.ts`). Reload restores the tool. Drafts stay in memory. **Every tool** sets
  `?tab=catalogue` in place. A tool selected in dashboard Search opens its pane directly. Back
  returns to the filtered catalogue without walking each tool the reader visited there.
  A link with inputs seeds only the requested tool. Arriving
  with `?tool=asn&target=…` never runs it. Sending traffic remains an explicit Run action.
  **Save this result** repeats the observed target, verdict and available summary.
  The SSH tool separates observed keys from saved trust. Wake-on-LAN identifies the
  destination and separates optional verification from sending the packet. A packet
  snapshot explains its limits and links to retained captures.
- **Connection path** is the rail's `path` tool (`tools/path-tool.tsx`), among the reachability tools
  after Route lookup. It was a page of its own: `/network/investigate` now redirects to
  `/network/tools?tool=path` with every parameter it carried (`target`, `port`, `protocol`, `family`,
  `measure`, `container`; `tools/tool-links.ts`). This opens one prefilled form and sends no probe
  (`network-investigator.spec.ts`). The empty pane summarizes the lookup. The title's help names
  the four kinds of evidence in the same words as the report. The report
  (`network/path-report.tsx`, also drawn by Saved runs and a published port's trace) is a chain of
  wired hops, one per layer, each mark in the colour of what the layer rests on (a snapshot, the
  model's prediction, a measurement; no colour for unknown, and none of them success's green), with
  the wire dashed where either end is unknown. The four counts that were a tile row are the key to
  those colours.
- The tools now include route/path-MTU checks, host prerequisites, bounded packet summaries and
  local Wake-on-LAN. All server probes remain administrator-only; decoded packet fields may be
  sensitive. Network forms expose IPv6 GRE/bridge membership, preferred route source, rule outgoing
  interface/notes and DNS fallback/cache settings. The [complete networking audit](../../../audits/2026-10-08-network-audit/README.md)
  records API-only controls, validation, permission handling and provider/hardware boundaries.
- The interface list that was `/security/network` is the Interfaces page, rebuilt over
  `GET /network/links`; `/security/network` redirects there.

Capability-gated controls, unavailable modules, backend paths and audit/confirmation boundaries
retain their contracts. Tables keep their frames because they own scroll regions; plain findings
and forms do not. Phone tables scroll inside those frames without expanding the page.

`tests/browser/security-ui.spec.ts` checks the Security pages and the three that moved, their mutations and lookup handoffs,
probe draft/request preservation, jail policy edits, SSH draft reversion, source-only rules,
ordinary confirmations, limited roles and unavailable modules, and each area's log — its lens, its
readings, its fallbacks and which lines offer a block — against the lines the Go lenses read
(`host-logs-fixture.ts`). It checks the viewport at 390, 1280 and 1720, and requires desktop tables to
fit their action columns. `JD_SECURITY_SHOTS` writes
review screenshots at those three widths, including scrolled content and rule/jail dialogs.
The changed-file gate also runs the design-system checks. `tests/browser/network-ui.spec.ts` (with
`network-fixture.ts`) checks every Network page's structure — no unnamed control, no pill, no frame
that is not a table, no sideways scroll on a phone — the redirects, the overview's topology and
findings, a device page's guards, the create forms' bodies, the routing decision and a peer's QR
code. New device, New namespace, Add route, Add rule and Add a device each have a separate
check for accessible control names and closing with Escape. `JD_NETWORK_SHOTS` writes review screenshots at 390 and 1440.
`network-device-page.spec.ts`
covers the Interfaces list and device details at 390, 1280 and 1440px. It checks that cards and
rows keep a consistent height and the opening line stays in place while loading. It also checks the
old `?device=` links, each verb's request, the return to the filtered list and read-only access.
`network-dns.spec.ts` also checks that the upstream rows fit a 390px
screen. `network-dns-engine.spec.ts` checks the panel's position and width before and after the
first read. `network-dns-filters.spec.ts` follows the link from Services and waits for the
engine's own view controls before choosing Filters. Both pages have a picker at tablet widths.
