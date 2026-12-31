# Decisions: Deploy

Why these pages look as they do. The stories were told in `design-system.md` §14 and §15 until 0.9.0
and are moved here verbatim, under a heading per page. They are history: a rule they state is in
[`../standard.md`](../standard.md) or the page it links to, and where a story and the standard
disagree, the standard wins.

## Settings tabs took readings, then gave them up (§15 pass 2)

**A page you *configure* is not exempt.** §16 makes this argument about `/deploy/new` and it
generalises to every settings tab in the product: the deployment Runtime tab ran ten fields, four
selects and two switches with not one figure among them, so none of the three loud things this
system trades decoration for could fire, and the screen had nothing on it a reader could find
without reading. It opened on four readings — where it listens, what it may use, how it is
replaced, and what it can reach — until the operator asked for them to go (below), and each was a
fact the form beneath it sets, drawn from the draft rather than the saved revision, because what
you are setting is what the page is about. A reading was `warning` where the *absence* of an
answer is the answer: an uncapped container and a port open on every interface are the two facts
an operator wants off that page without opening a fold. Two of them read the running container
as well as the form: the memory limit was drawn against what the live release peaked at in the
last hour, and the release strategy is checked
against the rule the executor applies at the next deployment — a writable mount, a fixed host
port or the host network cannot run two releases side by side, and blue/green on such a plan was
offered there and then refused at start. Build took the pass it had skipped (what it builds with,
the last build read from the live release's own build step, the release tasks, the build
variables with a warning where a secret would be compiled into browser code), and Domains,
Storage, Databases and Automation opened on four readings each.

## The rest of the section's figures (§15 pass 2)

The rest of the deployment section took the pass as a question of *which* figures. The fleet
opened on four the chips beneath it cannot say — how many projects are live, requests a minute
across the fleet, the share of them failing, the build slots in use. The Logs page's readings
each carried their last hour, as the host Overview's did, until 27 Nov 2026, when the page
became a workbench and its figures one sentence about the window on screen (`window-headline.tsx`).
On 28 Nov 2026 the sentence and the chart left the Requests view for Insights, at the operator's
request: Requests is the rows.

## Notifications and Credentials (§15 pass 2)

Notifications took it as well. Its four (channels, delivered and failed in the last day, the
last message) went to the Channels header, which counts the channels and the paused, and to a
list of the recent messages beside the cards: the day's delivered, failed and retrying are the
counts in that list's header — a message retried until it went out is one row and counts once,
as delivered — and the last message is its first row, naming the run it announced.

Credentials took it after that. Its four (held and across which hosts, in use, never used, last
used) each said what a card says where the credential is: the count and the hosts went to the
Saved credentials header, the In use rule counts what a source reads through and each card names
the projects that do, one never used says so on its own card in amber, and when each was last
used is beside its name. The GitHub App's state stays in its own section.

## The project pages (§15 pass 2)

Three deployment pages took it in the same pass. A project's General settings did because the
project identity line already is that page's reading line: each figure of the old Project
card went beside the control that sets it, and the page's doc comment names where. Variables took the
`/git` exit exactly — every count (all, pending, secret, config, reaching the build, the runtime
or a release task, holding a reference) is a filter chip over the list, where it also narrows
to what it counts. And a
project's Runtime page carries each count in the header of the block it counts. Its five moving
readings stood as tiles over the charts they move on until the operator asked for the tiles to
go; each now heads its own chart as the chart's reading now — the processor's share of a core
or its quota beside Processor, memory against its limit beside Memory, in and out beside
Network, read and written beside Disk, the process count against its limit beside Processes —
with a short meter where there is a ceiling, and what the tiles' hints said (the counters since
the container started, the quota and limits) is a fact list beside the Processes chart. In and
out stay two readings because a flood and a large download share a sum.

Deployment history also takes this exit: each pair of readings stands over the chart it explains.
Success and weekly frequency sit over releases per day; median duration and recovery time sit over
release time per day, which draws the same days at the same height beside it, with the window's
median as a dashed rule and the slowest day naming the top of its scale. Why the releases failed
runs under both, each cause a share of every failed release — and a lone cause a line with its
count, since a bar with nothing beside it compares nothing. The timing was a list of two figures
set at the far edge of their labels over a trend with no scale, and the reason a single full bar:
a drawing that cannot be read off is not a reading. The four readings keep their basis and window
without a separate strip of tiles over the records.
The project Overview uses the same opening sentence above its releases by day and recent runs.
History's counted status filters use the
underlined view-strip look as toggle buttons; filtering the same records does not make them ARIA
tabs. Switching status or environment reserves the results' height for the page visit, so a
shorter list does not clamp the shell's scroll position. These rows skip the arrival stagger so
a filter does not replay the entrance of the same history.

The rest of the deployment section took the exit in 0.7.1, because the operator asked for every
row of figures at the top of a deployment page to go. The fleet starts on its runs in flight:
each card carries its own traffic, the per-state counts are the chips', and a site failing badly
is an Attention finding. The Build, Runtime, Domains, Storage, Databases and Automation settings
start on their first section, whose head says what it currently is — Runtime's limits are drawn
against the last hour's peak beside their fields and a blue/green plan the executor would refuse
is said at the strategy, Domains' warning about a public bind address sits in its section, and
Databases' cards say whether the gating job dumps each one. Logs was the one deployment page that
kept its row until 27 Nov 2026, when the operator asked for no stat cards there and the row became
the window's own sentence ([request observability](../../deployments/request-observability.md#frontend)):
four readings of the ingress's last hour that no row or chip says. Its fifth,
Container, went — the Events tab already counts the hour's disruptions.

## Many names, many steps (27 Nov 2026)

A media stack is eight containers and seven names, and the Overview's wiring stacked all of them:
the Runtime node named every container in full over two lines, and the Domains node listed seven
names, each with "Certificate valid" and its days, the tallest thing on the page with its mark
floating halfway down. The operator called it "awful". The node now lists up to two names as
before, since folding two saves no height and hides one; from three it leads with the address the
deployment is reached at, puts every name behind "N more" (a popover with each name and its own
certificate), and says the certificates in one line under it: the state that most needs a look
and how many are in it, the soonest one's days left, then the other states counted short. Past
four containers the Runtime node names three by their Compose service, one that is not running
or fails its health check first, and counts the rest into the Runtime page (`wiring-model.ts`, held by
`wiring-model.test.js` and `deploy-stack-page.spec.ts`).

The Stack page's Setup was a row per step with "Done" and a second sentence of what the step did:
twenty-seven rows of grey text the operator called "useless". It is a checklist now, two columns
from `md`, a tick for a done step and a word only for one that is not done; what a step did, its
error and its report are behind the line in a popover. A failed step's whole error still leads the
page among the next steps, so nothing that needs a look is behind a press.

## The last sheets: a page, a link or a popover (§15 pass 2, 0.9.22)

Five smaller item details still opened in a side sheet over their list (#724). Each was held to D9
and given the shape its reader needs:

- **A preview environment is a page**, `/deploy/<id>/settings/automation/previews/<preview>`
  (`automation/preview-page.tsx`), with a link back to Automation. It carries a
  pull request, its address, its isolation with its verbs and every run it has had: rich detail a
  reader walks between, which a sheet over Automation hid.
- **A domain's DNS record is a page**, `/deploy/<id>/settings/domains/record/<hostname>`
  (`settings/dns-record-page.tsx`), with a link back to Domains. A run's finding already
  sent the reader to an address (`?record=`); that address now redirects to the page, so a link in
  an old run still lands.
- **A service's container facts are a link.** Runtime's Details panel repeated what the container's
  own page says. It went; the card and **Open in Docker** lead to `/docker/containers/<id>`.
- **A data copy's comparison is a popover** beside the copy's row. A copy lives two hours and its
  comparison is one table read once, so it has no address worth keeping; the popover keeps the list
  and its verbs in view.
- **The path to a container's published port is a page** under the container's,
  `/docker/containers/<id>/published/<binding>`, a binding such as `tcp-443` or `udp-53-ipv6` (`docker/published-path.tsx`), with a
  way back to the container and no rail, as the container's page has none. The proxy's port page
  could not stand for it: that page starts from the host's own listening socket, which a publish
  served by Docker's in-kernel forwarding (userland proxy off) does not have.

**Release comparisons and full-width details (17 Dec 2026).** A release comparison can outlive
the deployment that was live when someone opened it. The link from a release or run names its
environment and both releases so a reload can show the same evidence. The preview and DNS
record pages give their work the full width, with the parent list one link away.

The three history sheets (a notification's, a webhook's deliveries and a schedule's firings) stay
sheets: they were given one shared design on 15 Nov 2026 on purpose.
