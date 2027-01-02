# Features: Deploy

The route areas of `/deploy`: what each page is responsible for, then, under **Implementation**, the
files that own it and the specs that check it.

## `/deploy`

Routes: `/deploy`, `/deploy/notifications`, `/deploy/credentials`, `/deploy/variables`,
`/deploy/secret-stores`, `/deploy/drains`, `/deploy/templates`, `/deploy/new`, `/deploy/[id]` and
project subpages

On a phone the project header shows the live release number when it fits beside the source
and runtime. The time and promotion details stay on Overview and in the deployment history.
The address keeps its full touch target even when the domain is shortened. The project and its
environment list load together. The header makes room for the selected environment before the
commands become available. Below 52rem of page width the switch has its own line. Changing
environment from the keyboard restores focus to the selection when the new readings arrive.
The Settings shortcut carries its query to General, including a linked `?env=staging`.
An explicit environment follows the address even when Back or a link changes only the
query. The environment switch updates an existing `env` parameter in place, keeping
other filters and the fragment. A plain project link keeps the tab's last choice.
If staging is selected but missing from the environment list, the page withdraws the
project commands and offers **Check again** or **Open production**.
If a poll returns another project or environment, the page withdraws staging commands
and offers **Try again**, even after an earlier success. Rollback shows only the current
release's confirmed public routes. The project pages share their operations read, and a
retained run asks on opening the dialog, once the summary identifies its environment.
Changing the live release invalidates the previous answer. A pending, failed, incomplete
or mismatched reading leaves **Domains not confirmed**. Only an explicit empty list for
that live release confirms that it has no public domains.
Below 16rem, project cards make space for the failure rate and the run stage on separate
lines while keeping the cards the same height. In the narrow **In progress** list the
timer sits at the end of the stage line, leaving Cancel beside the project. Below 16rem
the name, environment, stage and timer each have the row's full width.
The project's **Overview** uses the same layout for its active run, allowing more lines for
the source, author and progress. Below 24rem the website preview puts the address above
the **Desktop** and **Phone** controls. Long hostnames wrap below 16rem. The tab remembers the
chosen width per project and environment. **Open site** stays visible even if the wrapper fails.
The four live readings (`live-readings.tsx`) show traffic,
errors, CPU and memory. For a running container, the last recorded minute can fill in while
the socket connects. The history poll stops when the first live sample arrives. Runtime keeps
the full usage charts. Service names take priority over metrics on a narrow column. A memory
value stays with its unit, and its limit can wrap together underneath. A non-live release keeps
its number beside the selected service. Changing service drops any paused readings from the old
container. On Console, *Live* or the release number and any root warning stay beside the name.
Help gives the full destination.

**The pages of the section.** Each opens on its identity line: the page's mark and name, its state
beside the name, its counts as facts under it, one blue command and the rest behind the ⋯. The
sidebar already lists these pages, so none of them carries a link back to `/deploy`. That page
is **Projects** (`FleetHead` in `projects-page.tsx`, its state and facts in `fleet.ts`): a
deployment in progress or a failed one is the state, and the facts are how many projects there
are, how many run and how many hold undeployed changes, read from the fleet the page already has.
The command is *New project*. The search and state filters stay under the line. Its ⋯ leads to
**Archived**, a page of its own with the count beside its name and the way back above it
(`archived-projects.tsx`). *3 of 12* in the archive's toolbar shows only while a search narrows it.

**New project.** The source tabs cover Git repository, Docker, Template, Stacks and Database.
Git and Docker use their product marks. Build marks follow the identified framework, recipe
or toolchain. A Railpack build only names a provider's product when the provider is known.
On phones, *Use URL* jumps to the clone form and *Change template* returns to
the catalogue. A Docker selection stays available while filtering. The selection and Git clone
options stay below the filter and import shortcuts. `StickyFlowFooter` keeps the focused row
clear of those controls and [lets them scroll with the list](../recipes/flow-page.md#the-regions-in-order)
when they would cover it. With less than 56rem of available width the Git import panels stack
and the page scrolls. With enlarged text, **Refresh repositories** moves beside **Use URL**
and the actions on hostnames and variable values get their own line.
The [Stacks tab](../../deployments/smart-stacks.md#the-stacks-tab-and-the-stack-page)
compares presets before the settings and keeps the generated addresses together under the domain.
The standalone Database tab shows its own progress. Project, Runtime and Variables lead to Review,
which separates fixes, warnings, the release plan and passed checks. *Review warnings* focuses the
first outstanding acknowledgement. After commit the flow shows the saved project and a route to
its history if starting the first release fails (`new-project.tsx`, `new-project/configure.tsx`).

**Project reads.** The project layout, run page, release comparison and request records ask for
`log=false` on `GET /deploy/{id}`, keeping the chosen environment where applicable. The archive and
the project pickers in Boards and Assistant settings ask for the same on `GET /deploy/`. The run
page reads the transcript separately. The [project API](../../deployments/implementation.md)
still returns the last run's log by default.

**Release comparisons.** A release's menu on Deployments or on a run opens
`/deploy/[id]/deployments/compare?environment=<id>&from=<id>&to=<id>`. Both releases are fixed
when the link is made. The page reads the named environment independently of the project's
current environment switch. A missing pair shows an unavailable state. Secret values appear only
as digests. Below 16rem, changed names and image references can wrap, and the *digest only*
mark can sit below the name. The upstream image shows one update status and the reason if the check was
unavailable. Back returns to Deployments or to the run named by the optional `run` parameter
(`comparison-address.ts`, `release-comparison-page.tsx`). Opening a comparison from the history
keeps the originating run, environment, filter and page depth in memory. On return, Deployments
re-reads older pages as needed and focuses the row. A missing row stops the search after at most
one page beyond the old depth. Both pages use `useStandaloneProjectNav`
in `project-shell.tsx` to keep project navigation available outside the layout. A preview
environment opens at full width with a link back to Automation. Its header shows the pull request,
revision and any *tailnet* or *production variables* tags above the runs. Once published, its
address has a dedicated 44px touch target. It stays inline in the preview card so long addresses
can truncate. Below 48rem of detail width, revision, environment, time and actions move below
the preview name. On a touch screen the address has room for its full press above **Deploy
preview**. Preview and DNS record pages keep shortcut help beside Back on desktop.
On media sources, DNS record creation and the project assistant the page owns the primary
command. The project menu keeps Deploy or the link to the current run. On a phone the run
header pairs its state with elapsed time and the deployment number. The current step is in
the release path and the comparison with earlier runs stays in the wider header.
Below `lg`, *Logs* shows the transcript and *Steps* lists the attempts. Choosing a row opens
*Step details* and moves focus to its heading. On a touch screen under 30rem tall the deployment
number, state and commands stay above the pane. *Summary* opens the full header and release
path. Back returns from *Summary* to the previous pane, or from *Step details* to the chosen
row. Turning upright closes *Summary* because the header and release path are visible again.
The console keeps the search, stage and follow state through rotation. *Follow* keeps the newest
line in view when the text reflows. Scroll up to read earlier lines and return to the end to
resume. In a narrow column with enlarged text, the controls scroll horizontally to keep the
stage and transcript in reach. Below `md` in the short layout, *Build log options* holds the filters
(`run-panes.tsx`, `build-console.tsx`, `deploy-run.spec.ts`).

On a touch screen the project name opens the project and the address below it opens the
site. Each gets a separate 44px line. With a mouse the two links have separate 24px
targets within the 168px card. The address stays centred beside the state
(`deploy-projects.spec.ts`, `design-system.spec.ts`). The loading card reserves the same
space as the project card, including when a phone is rotated (`deploy-touch.spec.ts`).
Overview and Deployments use the same project card. Its [press and live edge](../components/card-row.md#fleet-cards)
are shared with Databases. Project actions, traffic and build progress stay in `deploy/fleet-card.tsx`.

`ProjectProvider` waits for a fresh environment list and matching detail when entering staging.
In promotion, **Continue** keeps the release the user saw even when another becomes available.
An unavailable or removed staging environment offers a retry or an explicit choice of production.
The environment id scopes settings drafts and domain passwords, including when a staging
environment is removed and recreated within the same tab (`deploy-staging.spec.ts`).
After a dashboard update, project links defer a full reload while a hosted maintenance
or error page draft remains in the project (`page-cost.spec.ts`).

The watch and canary panels disable decisions while showing a remembered reading or after a failed
read. An open confirmation follows the current releases and requires a new acknowledgement if they
change. On every decision `release-decision.ts` rereads the window, checks the run and both releases,
then sends its id in `X-JD-Expected-Window-Id` so a replacement cannot receive the decision
(`deploy-rollback-watch.spec.ts`, `deploy-canary.spec.ts`).

Projects, in-progress runs and native state filters; project Overview, Assistant ([the deployment
assistant](../../deployments/operator.md)), Deployments, Logs, Runtime, Console and settings, read for
production or — through the header's environment switch — staging, with Add staging, Promote,
promotion-only and, on a pull request's row of the Overview, Promote to staging for its preview's
image ([staging and promotion](../../deployments/staging-promotion.md)). Promotion names the release
shown in the confirmation, so a newer preview needs its own review. Operations show observed
runtime, domains, storage, backups and dependencies. Deploy/version/retry queue work directly;
source detection and actual execution preflight/readiness checks remain. New-project planning, Git
automation, credentials, shared variables and notifications retain their controls. Automatic
fleet/project attention panels and optional Before you deploy reports were removed in 0.7.5. Build
settings carries the migration rehearsal's terms under the release tasks (`settings/rehearsal.tsx`):
the switch, the database to restore when the tasks reach several, whether a release that cannot be
rehearsed stops or continues with a warning, and the restore and size limits, with a note naming a
task the rehearsal cannot run; the run page reads a `rehearse_migration` step's report as one
sentence on the step's mark with a line of facts (`run-verdict.tsx`, its words in the unit-tested
`run-verdicts.ts`) — whether the tasks passed, the restore and its source, the longest lock, the copy
removed — over each
task's exit and every lock with what production will wait for (`run-rehearsal.tsx`, its words in
`rehearsal-model.ts`, unit-tested). While a release just cut over to is on watch, the project
Overview opens on its window (`release-watch.tsx`), in the Overview's block shape: the proxy's mark
with the reading as one sentence (how much of the new release fails and how long 19 in 20 of its
requests take), what it was judged as and the window's countdown under it, then the previous release
and the new one as two reading lines — the release's number as the mark, the share failed, how many
it answered and how fast, and one strip of the same length at each line's end, none while a release
has answered nothing — with *Keep release #N* and *Roll back instantly*; a window that rolled back stays an hour with the reading that decided it,
and one that closed clean is not drawn. Deployments marks the rolled-back release and the warm one,
and the one Live row is the run whose outcome is live now; Runtime settings edits the terms under
*After a release goes live* (`settings/rollback-watch.tsx`, its words in `rollback-watch-model.ts`,
unit-tested) — skew protection too, *Keep each visitor on the release that answered them*, which is
the plan's `runtime.skewProtection` saved as a one-field change of the plan and said back with the
window it lasts; with it on, the Overview's window says how many of its visitors' requests the warm
release, running rather than paused, answered —, and the Releases section offers one to eight
replicas, only to a stateless plan and with the reason when not; the Overview's runtime line reads a
replicated release as *2 of 3 replicas healthy* and the Runtime page's cards say which replica each
is (`replicas-model.ts`, unit-tested). The Releases section also offers Canary beside Blue / green
and Stop first, with its share, window and *Promote on its own*. If the plan rules out the selected
strategy, the form says *Current strategy, unavailable* and explains why. The run page draws a
canary's trial while its step runs — the window's countdown, the candidate and the live release side by side
(requests, 5xx share, p95) and *Promote now* / *Abort* (`run-canary.tsx`, its words in
`canary-model.ts`, unit-tested; `tests/browser/deploy-canary.spec.ts`). Runtime settings also
carries the traffic replay's terms under *Traffic replay*, beside the release strategy and saved
with the runtime plan (`settings/replay.tsx`): the switch, the requests replayed, the status drift
allowed, the slowdown factor, the time limit and the path prefixes, each refused under its own field
before the save when the server would refuse it; the run page reads a `replay_traffic` step that ran in the
Verify stage as one sentence on the step's mark with a line of facts (`run-verdict.tsx`) — how many
replayed requests matched, then those drifted against the share
allowed, how long 19 in 20 of the candidate's answers took against the recorded ones, the time taken
and how many were recorded — over each request the candidate answered differently by method, path, recorded status and its
answer (`run-replay.tsx`, its words in `replay-model.ts`, unit-tested); one the plan skipped is a
line under the steps beside its reason. Deployments also carries
each release's data point as a tag, *Restore data as of this release…* under the release's verbs,
and the *Data copies* panel — a copy's address revealed on request, *Compare with live*, *Keep 1
more hour*, *Restore in place…* (a link to the database's Backups page or the backup run's restore,
prefilled by `?recover=` and `?run=&restore=`) and *Remove now*; the rollback dialog's side-copy
checkbox and the run page's link to the copy it asked for (`data-copies.tsx`, its words in the
unit-tested `data-rollback-model.ts`; [data-aware rollback](../../deployments/data-aware-rollback.md)).
Under Production the Overview's **Right-size** card reads the environment's suggested memory and CPU
limits from its retained samples — the verdict and *Apply suggested limits* in its head, each
limit as a reading line that says what to do with it ("Raise to 640 MiB from 512 MiB"), what it used
under that and its gauge at the line's end — and the fleet lists the environments whose limits are
off under the projects, each with *Apply*; both save through the configuration PUT
([right-sizing](../../deployments/right-sizing.md); `right-size.tsx`, words in `sizing-model.ts`,
unit-tested). The Overview's production panel carries *Diagnose* for a role with `service.control`:
a link to the project's Assistant page (`/deploy/[id]/assistant?ask=diagnose`,
`project-assistant.tsx` over `components/assistant/agent/`), which asks the assistant the diagnostic
question about the environment ([the deployment assistant](../../deployments/operator.md)).
When the assistant is off, administrators see one *Set up* button and the prompt “Choose a
provider to read and change this deployment.” A failed settings read offers *Try again* on both the
project and database Assistant pages (`assistant/off.tsx`).
The Overview's *Vulnerabilities* panel reads the live release's latest image scan
(`vulnerabilities.tsx`, its words in `vulnerabilities-model.ts`, unit-tested) and says only what can
be done: one row per rebuild or upgrade that fixes something at the floor, with *Rebuild* — the runs
route's own `force_build` of the live commit — or, with nothing to do, one sentence on where the
findings are (tools the start command runs, development tools shipped with the app, the base image), no
total and no bar. *Report* leads to `/deploy/[id]/vulnerabilities` (`vulnerability-report.tsx`).
The report and scanning terms use the shared onward link. Each linked finding has a separate
44px target on touch screens, including when its title wraps. The report offers *Scan now*
and groups findings by origin, showing groups with listed packages at or
above the severity floor before those with counts alone. When the scan counted more findings
than it lists, the section gives the listed count separately from the severity totals.
Deployments marks a release only with
what can be fixed on it ("2 to fix"), and Build settings carries the scanning terms
(`settings/vulnerability-scan.tsx`) ([image
vulnerabilities](../../deployments/image-vulnerabilities.md)). Templates added on this dashboard sit
beside the reviewed catalogue ([implementation](../../deployments/implementation.md)): the picker on
`/deploy/new` opens on *Your templates* above the shelves, with a *Yours* chip, each a card like a
built-in's drawn by its public image's product, and its empty state saying the two ways to make one
with a link to Templates; a chosen one says *Added … on this dashboard* where a built-in says
*Reviewed*. `/deploy/templates` (Deployments → Templates, `templates-page.tsx`) opens on **Templates**
with the count and creation actions. The cards use the picker's layout (the product its image is, what it runs, Compose stack or image, *Used by
N*). The selection (`?template=<id>`) opens beside the grid across a divider,
defaulting to the first card. Below
`md` the catalogue fills the page until a card opens in its place. Back restores the scroll position
and focuses the selected card's title, including after a tap elsewhere on the card. Opening a card
moves focus to *Back to templates*. A direct link leaves focus where the browser put it, and its
*Back to templates* clears the selection in place. The details show
who made the template, when and from what, its id and version, how many deployments use it or why
it cannot be deployed, and each service's image with the public service marked.
A card's own verbs are *Deploy* (into the picker with it chosen, not offered for a
template that cannot be deployed), *Export as JSON* and *Remove template* (whose confirmation says
those deployments keep running from their own copy); the head counts them (*3 templates · 1 in
use*) and carries *Add from Compose file*, and *Import a template file* in the ⋯ beside it; Add
from Compose file opens a sheet with *Public service and health path* folded until needed.
*Check* brings the preview (`template-preview.tsx`) or the catalogue's refusal into view.
Long image names wrap inside the sheet. The empty page offers three ways to start, each with
a product's mark. Settings → General carries *Save as template…* on a deployment that runs published
images (`settings/save-as-template.tsx`): a dialog that reads the live release's plan as it opens
and says what the template will run, ask when it is chosen and ask on the Variables screen, or why
it cannot be one. The words are in `templates.ts` (unit-tested).

In Build settings, Node, Python, PHP, Java and .NET use the same `RuntimeVersion` picker.
The choices scroll within the field when space is tight. A saved version outside today's
list stays visible beside the field's validation message. The stage of each build
variable, the severity threshold for scanning and the database policy for previews
also use scrollable `Segments`.

The plan checks its revision. Migration rehearsal, image scanning, rollback terms and each
preview database policy are saved separately and replace the whole policy without a revision.
Their forms wait for their own reads. Immediately before each replacement, `settings/fresh-policy.ts`
asks the server again and compares the terms with the draft's saved values, including the exact
seconds behind a rounded time field. A changed policy, a missing link, a failed read or a newer
answer that overtakes the check leaves the edit for review and refreshes the form. The rollback
form also refuses incomplete terms. A completed check compares only the policy, ignoring live
watch and scan results. The GET and PUT are separate requests, so this check cannot detect a
change made between them (`deploy-settings-saves.spec.ts`).

Build settings offer Railpack beside the recipes, a Dockerfile and a static site, with its one-line
description, its provider (Railpack's detection unless one is chosen) and its configuration file,
and the run page reads a Railpack prepare step as what Railpack decided — the release, the provider,
the packages it resolved and whether it wrote a plan in one sentence (four `StatTile`s until 14 Dec
2026, #724), then its plan's steps and start, and the images it builds from — with
Railpack's own errors first when it refused (`run-railpack.tsx`, its words in the unit-tested
`railpack-model.ts`; [Railpack](../../deployments/recipes.md#railpack)). Runtime settings carries the
release container's process flags under *Inside the container* — the user it runs as, a read-only
root with its writable paths (started from /tmp, and for a static site where nginx writes), and
behind a fold the ulimits and sysctls, each one per line as `docker run` writes them — and its GPUs
under *Container access* (none, every one, a number or named, and whether previews get them), read
and refused line by line in the unit-tested `runtime-flags-model.ts` before a save and under the
field the server's refusal names after one (`settings/runtime.tsx`,
`tests/browser/deploy-runtime-flags.spec.ts`). Domains settings give each saved domain *Open the DNS
record*. Its page reads the dry run of `GET /deploy/{id}/domains/{domain}/dns-record` once as it
opens — where the record stands, each set as the line to copy beside what the zone holds now, the
zone and provider whose saved DNS credentials write it, and who created what is managed here and
when — with one button in the dry run's words — *Create the record*, *Correct the record* or *Replace
the record* (which sends `replace`), beside the title and under the records on a phone, where
they are read first — and a refusal as a notice naming what stands in the way, under
the records to create by hand, leading to Certificates where a saved token is the answer; a run's
`dns_record_writable` finding offers *Create the record*, which opens that record's page,
`/deploy/<id>/settings/domains/record/<hostname>` with a link back to Domains (the old
`?record=` address on Domains redirects there; `settings/dns-record-page.tsx`, its words and address
in the unit-tested `dns-record-model.ts`;
[DNS records](../../deployments/dns-records.md)).

In Domains, an administrator can open the redirect editor from *Redirect to another domain*
in the row's menu or from the row's redirect button. Both put the keyboard on *Sends visitors
to* as the editor opens, independent of the menu's exit animation. Escape returns focus to
the redirect button (`settings/domains.tsx`, `tests/browser/deploy-domains-row.spec.ts`).
On a narrow row the password and redirect controls sit beside the hostname. The redirect
button shows the code and opens the full destination on tap. The line below has room for
the route, certificate state and days until expiry. The proxy site link in the section heading keeps
a full touch target when *Add domain* wraps below it (`deploy-touch.spec.ts`). Below 16rem
the hostname takes a line above those controls, the route and expiry can wrap and the
switches scroll within their track. At that width each response header field gets a full line.
Each added pair wraps beside its remove button.

*Access and headers* offers [HSTS](../components/forms.md#hsts) when a served domain uses
HTTPS or a saved policy still needs to be removable. The route names the domains that send
the header, skips redirects and keeps the status and server refusal beside the controls.
The [ingress](../../deployments/caddy-ingress.md#per-name-schemes-and-hsts) applies the policy
to HTTPS responses.

**just-dashboard.com addresses** ([app domains](../../backend/app-domains.md)) meet deployments in
two places, administrators only. On `/deploy/new` the public address step offers the names as an
*Address* `Segments` above the Hostname field once the server holds an active address: the zone's
name (the suggestion itself when new deployments get the address, otherwise asked for with
`/deploy/hostname?name=…&method=app-domain`), the other suggestion (the operator's wildcard or
sslip.io, or the sslip.io name made from the same app label when the app-domain name was the
default) and *Your domain*, which empties the field and focuses it; a name already answered for is
not checked again. A server that is not linked or holds no address gets one quiet line linking to
Settings › Connect instead, never a blocking state, and this step has no tunnel choice to hide it
from. On a deployment's Domains settings a switch row under the list, *<zone> address*, adds
`<slug>.<handle>.<zone>` through the save Add domain uses and removes it as the menu's Remove does
(into the draft, for the save bar); it is not drawn while every name is served through Cloudflare
Tunnel, and a name under the address holds its Tunnel segment off. A name under a handle this
server no longer holds leads its line of readings with a warning *Detached*. It opens **Detached
domain** on a phone and a popover on wider screens. Both explain the warning and offer
**Remove** and the way to Settings › Connect. The row keeps its height. Whether
a name is detached is decided in one place, `appDomainStateOf` (`lib/app-domain.ts`): the backend's
`appDomain` mark on the observed route first, the server's own address state otherwise
(`tests/browser/app-domain-deploy.spec.ts`).

A project's Logs opens on *Requests* for routed web traffic and *Output* for workers, game
servers and projects with no route. *Insights* summarises the selected window and *Events*
shows container changes. Below
`md` the four views share a switcher under the title. Below `sm`, *Filters* groups audience and HTTP method
beside the path search. On touch screens under 30rem tall the request filters share one
scrollable line and *Filters* also holds the active chips. From `md` in this layout the views
join the project name in the same strip. The totals follow the last request and *Jump to the
newest* moves into the toolbar to leave room for the rows.
On a phone in portrait, the window, duration, **Live** and **Export** controls keep their
44px targets inside the scrollable row, clear of the filter chips above them.
Response classes stay visible ([request observability](../../deployments/request-observability.md)).
At enlarged text sizes the inspector can wrap its actions separately from the request path.
Request and event details can take a full line and the controls leave room for the records.
Deployments shows runs in progress and filtered history before *Delivery*. Its opening sentence
counts successful releases in the selected window. The facts give frequency, usual time and recovery
when available (`deliveryFacts` in `delivery-model.ts`, each fact's basis in its title). A run's row
shows its duration once, in amber when it ran long. Until the first line arrives the console says
*Waiting for output* and names the current step when known (`build-console.tsx`).
On `/deploy/new` the GitHub App that is not connected is one
row saying so (*Not set up on this server* or *Waiting for an account to install it*, in `new-project/source-git.tsx`), with Connect on the section's title line,
the Git column ends on Import, and a shelf of one template stands beside its neighbours in the cards'
columns. A line of facts that wraps is `components/fact-line.tsx`,
which never leaves a separator at a line's end.

**Implementation:** `components/deploy/`; see
[`../deployments/implementation.md`](../../deployments/implementation.md); checked by
`tests/browser/deploy-data-rollback.spec.ts`, `tests/browser/deploy-rollback-watch.spec.ts`,
`tests/browser/deploy-rehearsal.spec.ts`, `tests/browser/deploy-replay.spec.ts`,
`tests/browser/right-sizing.spec.ts`, `tests/browser/assistant.spec.ts`,
`tests/browser/deploy-vulnerabilities.spec.ts`, `tests/browser/deploy-responsive.spec.ts`,
`tests/browser/deploy-dns-record.spec.ts`,
`tests/browser/deploy-templates.spec.ts` and `tests/browser/deploy-section-pages.spec.ts`

## A deployment's project pages in more detail

On a phone, **Compare with live** on a data copy, the list of domains on Overview and
a recorded step in a stack each open a full screen. At a desk the details open beside
the row. Closing the comparison returns to the copy's actions. Closing **Domains** or
**Step details** returns to the button that opened it.

Version deployment, promotion and rollback reviews name the project and target environment.
A promotion's review opens on the move, the release that goes live over the one it replaces,
before the image's id and what differs in the configuration (`promote-dialog.tsx`).
The in-place restore dialog names the database and recovery point before opening Backups for
the final confirmation. `ProjectProvider` keeps hosted response drafts in memory for the life
of the project layout. Each path includes the project, environment ID and response name.
Arrow keys still switch environments immediately. When Domains remounts, opening a response
reads the saved page again and restores only that path's draft. *Reset draft* asks before
restoring its saved content. The page saves the response choice and bypass settings together.
`deploy-staging.spec.ts` checks keyboard switching and independent drafts for the same status code.

The project identity line and Settings → General show read-only production Git monitoring status,
including repository access failures. Branch deployments are automatic after the first deployment;
additional webhooks remain separate integrations. Run labels use a per-project sequence starting at 1,
while permanent run URLs retain their global identifiers. A run that failed or rolled back offers *Ask
why it failed* under its failure (`components/deploy/run-diagnosis.tsx`): the assistant's provider is
asked only on the press, its answer — cause, quoted lines that open the build logs at themselves, steps,
and the exact masked text that was sent — is kept with the run, and an administrator sets the assistant
up from there (`deploy-run-diagnosis.spec.ts`). The failure itself is words, with no tile of the step
beside them (`run-outcome.tsx`), over the lines of the step's output that say why
(`failure-excerpt.ts`, unit-tested): the line the server's diagnosis proved, else the output of the
BuildKit instruction that failed read from its first error, else the step's last error, a stack trace
cut to two frames — never BuildKit's closing recap of the Dockerfile, which is what a failed build's
last lines are. *Show in build logs* opens the console at that line. The build logs are the transcript
alone, its stages a select at every width (the rail of stages beside it went in 0.9.1); a `RUN`'s
`--mount` flags are drawn faint, BuildKit's per-instruction clock gives way to the console's
elapsed column, and a thrown error's kind (`TypeError:`) is an error line the Errors filter finds
(`build-console.tsx`, `transcript-line.tsx`, `lib/transcript.ts`). Details lists only the steps that ran:
the ones the plan skipped are a list under them, each beside its reason (a skip that did something
first, such as preview cleanup removing the route and address of a preview with no live release, is a
row with its record instead, `run-step-rows.ts`), the ones the run did not
reach — or has not reached yet — one line of names. A stage with no step that ran is omitted.
Before any step starts, the desktop Details section stays hidden and the phone's *Steps* and
*Step details* panes say that no step has started. A step's record shows a failed step's excerpt, a
running step's newest lines and a short step's whole output, and leaves a long passing output to the
console (`run-steps.tsx`).

On Credentials, each saved credential links to the first three projects that use it, with any
others in a menu (`credentials-page.tsx`). Each link and the menu have 44px on touch screens.
The editor uses `CredentialSecretField` for a token, registry secret or private key.
It checks the issuer or key format before submission.
The host and username wrap in full. If the usage figures no longer fit beside them they
move to the next line. In a narrow column the kind stacks above the project marks.
On phones the usage count can wrap beside the marks. The credential picker keeps a separate
44px touch row for the link to manage or add credentials. The GitHub App panel shows setup steps
while the App still needs to be created or installed. A failed read shows the error and *Try again*.
Once installed, the panel lists the accounts and their access (`github-app-card.tsx`).
The `#github-app` link waits for the App's first response independently of the credential
list. This places the heading and account actions together even when the list loads first.
Below 16rem, the App name and repository scope wrap and the project count moves below the account.

Traffic rules in Automation and Logs open the same form in `settings/traffic-alerts.tsx`.
Its [alert editor](../components/alerts.md) shares the kind cards and channel switches with
Databases. The project owns the window and limit, including the rule for no traffic, which
has no limit field. Paused channels stay selectable and do not count as delivery recipients.

`/deploy/notifications`
(`components/deploy/notifications-page.tsx`) manages Discord, Slack, Microsoft Teams, Mattermost,
Telegram, ntfy, Gotify, Pushover, e-mail and signed webhook channels with event selection, pause/resume, test delivery and delivery history.
It opens on channel rows with delivery status and recent results beside the messages, newest
first. The phone menu includes *Send test*. An empty list offers an administrator a choice of
services. Saved Slack and Discord webhook URLs stay masked and editing a paused channel keeps
it paused. Switching provider during creation keeps the name, event choices and enabled state
and clears the previous delivery credentials. A signed webhook stays in the creation sheet
with its one-time signing secret and verification command. `CredentialValue` leaves the secret
available to copy again. `useDiscardGuard` asks before dismissal and *Done* clears the result.
A channel's history sheet is titled `{name} · history`.
It shows each attempt, including retry details and failures. Both lists omit *accepted* for
delivered 2xx responses. Recent messages and daily counts group retries by run and event or by
`alertDeliveryId` for queued alerts. Each explicit test stands alone (`components/alerts/delivery.ts`).

The schedule's **Timezone** field opens **Time zone** on a full screen on a phone.
Search by city or region and press Enter to set the zone. Closing without choosing keeps
the previous zone. Both paths return to the field with the schedule draft intact.

A webhook, schedule, preview or waiting pull request in Automation says its state beside its name;
the end of the row is for its last result, its next run and its strip. A phone keeps one line under
the facts for these in every state, so the rows of a list are one height, and says a waiting pull
request's state there.

Notification, schedule and webhook history sheets (`history-sheet.tsx`) open on the heading, leaving
commands one Tab away. They share loading, retry, stale readings and dated groups. Webhooks and
notification attempts use the local day. A scheduled run stays with its firing in the schedule's
time zone. Traffic alert editors show the threshold and number of enabled recipients beside Save.

Deployments → Shared variables (`/deploy/variables`, `shared-variables-page.tsx`) and Settings →
Variables → *Project variables* use the same list (`shared-variables.tsx`). The server page shows
*Server* and the variable count under **Shared variables**. For a nonempty list, `sharedState`
in `shared-variables-reading.ts` shows how many variables have readers running an earlier value
(*2 not live yet*). Otherwise it says *All live* if any variable has readers or *Not read yet*
if none do. At every width, *Read by N* or *Not read* opens the reference
(`${{server.NAME}}` or `${{project.NAME}}`), type, last change and readers by project and environment.
Each project links to its Variables page. *Not live yet* marks a pending change on the row and
identifies the readers still using the earlier value.

The readers of a shared variable, a drain's delivery record and a secret store's status
or readers open in a popover at a desk and on a full screen on a phone. Closing returns
focus to the count or state that opened it. Reading the details and closing them leave
the row's editor closed. A shared secret stays hidden.
Shared variables and secret stores group reader rows by project with `readersByProject`
in `deploy/readers-by-project.ts`. The details keep their own links and permission checks.

**Copy reference** always copies the reference, even with the value visible. Below 20.625rem
of available list width it joins the existing row menu to leave more room for the key. Readers
without a menu retain the direct button. A pending secret keeps both its type and its warning.
The row menu
offers an administrator *Reveal value* (audited), then *Hide value* and *Copy value*. Editing
requires `system.admin` and removal requires `destructive`. The editor shows the name as a reference
and takes the Secret/Config type and value. An edit may leave the value empty to keep the sealed
one. Entering an existing name identifies the action as a replacement before saving.

*Add variable* and *Import .env* sit together in the empty list or above a populated one.
Search precedes the filters at every width. A long name wraps without exposing the value.
Environment and shared variables use the same masked value input (`settings/variable-type.tsx`).
The environment variable editor and `.env` import keep drafts in tab memory only
(`settings/variables.tsx`). Only list search and filters use session storage. On supported phones,
Back sets aside one editor draft per project and environment. Reopening *Add variable* or editing
the same variable restores the fields with any revealed secret masked. Value and Reference keep
separate text and secret settings. Switching modes masks the value. Save sends only the active
field. *Cancel* discards the draft, as does starting a different variable. Rotating, removing or
importing over that name clears its held edit, including a pending *Add variable* for that name.
After a refresh a held edit can only resume against its original revision.
With *Reference* on, the editor offers the project's and then the server's shared variables by
name beside the linked databases (`SharedReferencePicker`). Choosing a secret makes the variable
secret too. A variable reading one links `server.NAME` or `project.NAME` to its definition.
On touch screens, links to databases, shared variables and secret stores sit on the leading mark.
The reference name remains visible and the row opens Edit. Preview sheets keep references as text.
In Settings → Databases, each card groups the names that reach the database into one link back to
Variables. Multiple names and keys up to 128 characters wrap below the address when needed.
The stacked card keeps the link's 44px touch target clear of *Test connection*, including after
scrolling at 320px. The backup and volume selectors show the configured job ID and volume name
while their lists load. The job card replaces the ID once the job is known.
Checked by `deploy-shared-variables.spec.ts`, `deploy-settings-a.spec.ts`,
`deploy-settings-b.spec.ts`, `deploy-touch.spec.ts` and
`phone-overlays.spec.ts`.

The Automatic deployment section on General carries the GitHub commit-status switch.
The `#automatic-deployment` link waits for the first branch watch response before
handing focus to the form or the unavailable message.

`/deploy/drains`
(`components/deploy/log-drains-page.tsx`, its sentences in `log-drains.ts`, its state word, figure and
line in `log-drain-state.ts`) reads as Notifications does: one line per drain, drawn as the service it
sends to (OpenTelemetry, Grafana, the webhook mark for JSON lines): the host and
what it carries, a dot and a word (*Shipping*, *Failing 3m*, *Paused*, *Nothing sent*) and one figure
(what waits, what was dropped, else what was shipped). The state of them all stands beside the
page's name (*1 failing*) with the drain and queue counts under it,
and under the list the projects no running drain copies (*Not copied: …*).
The totals and the destination's reply open from the state word. On a phone, *Send test* is
in the row menu. The editor can return to the saved headers after starting a replacement.
A drain marked *Managed by Hub*
shows only the HTTP status on a refusal. An administrator can test, pause, resume or remove it.
Only the linked hub can replace it, so the row has no editor. A first read that fails is one
settled failure: the list's `ErrorState` (*Could not read the log drains*, with Try again even for a
plain network failure) (`deploy-log-drains.spec.ts`). It adds or edits one in a side panel: format, endpoint, sealed
headers, streams — container output, requests and, for an OpenTelemetry drain, traces with the link
its service opens one at — and projects. A request opened in a project's Logs names its trace and
links to it through the first drain that exports the project's traces with a link (`traceLinkFor`). `/deploy/secret-stores` (`components/deploy/secret-stores-page.tsx`, its
sentences and the reference grammar in `secret-stores.ts`) lists the Vault, OpenBao, Infisical, Doppler, AWS
Secrets Manager and Azure Key Vault connections (their state words in `secret-store-state.ts`): each store one
line with the product's mark, the name, the endpoint (derived
from the region or the vault name for the last two) with the mount, namespace and sign-in (or the Infisical
environment, the region, the tenant), a dot and a word for the newest test or run's read (*Answering*,
*Refused 2m ago*, *Not tested*) that opens on the store's own words, and *Read by N*, which opens on every
variable that reads it by project, each project a link to its Variables. The state of them all stands
beside the page's name (*1 refused*) with the count under it. When a project's next run cannot
read a key, a notice between the head and the list links to that project's Variables. Longer
project lists can wrap without cutting off a link. The side panel takes the store, the name (shown as the reference it is read as, fixed once
saved), the address, the kind's settings, an optional CA, the sealed credentials and whether previews may read
it. Choosing the current provider again preserves the fields. Edits can keep the saved
credentials or replace them. *Test saved connection* uses the saved settings, with an optional
path and key, and shows the version found without the value. Below `sm`, Test moves into the
row menu. An environment variable's editor, with *Reference* on, offers the connected stores
with path, key and an
optional version (`StoreReferencePicker`, `components/deploy/secret-store-picker.tsx`), which makes the
variable secret; a variable reading one draws the store's mark and name, linked here, and where in it the
key is (`StoreReferenceLabel`). A first read that fails is one settled failure: the list's
`ErrorState` (*Could not read the secret stores*, with Try again even for a plain network failure). The
line under the page's facts names the projects whose next run cannot read a key; it keeps its place
while the stores load and while none refuses, so the list never moves. Checked by
`deploy-secret-stores.spec.ts` and, for the place, `design-system.spec.ts`. Settings → Runtime exposes memory,
CPU and process limits, the restart policy, a Shutdown section (stop signal, grace and drain
periods — `settings/shutdown.ts`) and the health-check editor. Its sheet and Build's release-task
sheet keep the page-level save reminder beside *Done* at every width. Settings → Databases names
the preview branch policy *Preview databases*. *No branches selected* leaves engine availability
to the individual choices. Settings → Storage labels mounts *Read only* or *Writable* at every
width. The lock stays named *Read only* and exposes its pressed state. With enlarged type the
mount kind can move below the source. Each configured volume shows its backup status
(`settings/volume-backup.ts`). A declared policy's failure
takes precedence. Its maximum age verdict applies only when `lastRunId` matches the volume's
`runId`. Otherwise the latest successful job remains unconfirmed for this volume. Any time shown
belongs to that job's backup of this volume. On Runtime, service cards narrower than 16rem
show the image and Compose service on separate lines so both can wrap. Where the card also
shows a container ID, the service name opens Docker and the ID copies the full value.
Each has its own target, 24px with a mouse and 44px on a touch screen. Each card carries the
container's own Start, Stop, Restart and Pause/Resume verbs, every published port with its scope
(`runtime-ports.tsx`); the card itself and **Open in Docker** lead to the container's page for
everything else about it (its Details panel, a second copy of that page's facts, went in 0.9.22). The Console tab
(`components/deploy/project-console.tsx`) embeds the Docker exec pane on the live release container
for every non-game deployment, using automatic shell detection and the image's user, without
`cmd` or `user` overrides (`console-session.ts`). Its toolbar contains only Terminal actions and
fullscreen; shell, user, container, search, snippet and terminal settings controls are absent.
Runtime's Console action still selects a service through `?service=`. The footer names the service
and release. *What this shell reaches* shows the full container name and release number even
when the footer runs short of space. It explains the container boundary and what a new release
replaces. Its icon reserves a separate 44px touch target beside *Logs* and *Open in Docker*
(`deploy-project.spec.ts`). The shared
`TerminalViewport` (`components/terminal/terminal-frame.tsx`) fits the shell and control keys
to the visible area when a phone keyboard opens, pans or closes. The
`docker.container.exec.open` audit entry records the exec command and user. A console with nothing
to open (no capability, no answer from Docker, no running container; a game server that is not
running, on its Console, Players and Server settings alike) is `ProjectEmpty`
(`components/deploy/project-empty.tsx`): the project's mark, one sentence, the backend's reason
under it and the next page as a button, in the height the pane takes. A game's Players
(`game/players.tsx`) draws each player as `PlayerFace` (`game/player-face.tsx`, the game's
eight-pixel head drawn from the name, since the image policy admits no skin server) and says since
when the page has seen them on (`game/players-model.ts`: the game reports who is online and not
when they joined, so "joined 3m ago" is only for a player the page saw arrive). The shared vocabulary
(`components/deploy/vocabulary.tsx`) is the one place a run state, a project state, a source line or a
release path is put into words, and the one
place a project is resolved to the product it is drawn as (`projectProduct`, `sourceProduct`); a
project's verbs are declared once in `project-verbs.tsx` and a run's in `run-verbs.tsx`, for every
surface that draws them. What a pull request and its preview say about themselves — the tone of the
folded check state, whether the head moved past the built revision, the one word for where the preview
stands, why a project cannot have one at all, what each service of a Compose stack gets in its preview
how a Compose preview's services stand, and how a preview's database branches read, where their data
came from and what a preview of a fork gets — is decided in `lib/pull-requests.ts` so the Git page's
card, the project Overview and the fleet card cannot disagree, and the verbs a deploy project offers a pull request are declared once in
`deploy/pull-request-verbs.tsx`. **Merge** uses the repository URL, base branch and full commit of
the selected request. A changed target in the listing or a `pull_request_changed` refusal disables
the open confirmation. After a refusal the Overview refreshes its list for the next review.
