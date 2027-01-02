# Features: Proxy and Security

The route areas of `/proxy` and `/security`: what each page is responsible for, then, under
**Implementation**, the files that own it and the specs that check it.

## `/proxy/*`

Proxy overview, Sites and site details, Certificates, Streams, Ports, Configuration, TLS tools and
Traffic show observed inventories and records. Certificates keeps its views in the address
(`?tab=`: certificates, renewal, DNS challenge, ACME accounts, local CA, signing requests, watched
domains), and a certificate is a page of its own, `/proxy/certificates/<name>` with `?path=` where
two share a name (`certificate-page.tsx`; the shared console, forms and verbs
in `certificate-work.tsx`, the certificates layout); the sheet's old `?cert=<file>` lands there.
A certificate's row (`CertificateRow` in `certificate-inventory.tsx`) shows additional domain
names without repeating its title. **Unused** and time to expiry stay visible on phones. From
`md`, `UsedBy` links to the project and environment or to a leftover route under Sites
(`certificateUsers` reads the API's `usedByLabels`). A site link that would repeat the title
reads **View site**. The inventory adds the expiry date from `xl`. Beside the
source chips are Unused and Expired, drawn where a certificate is in that state. The header leaves
only a certificate Caddy holds for a name nothing routes out of refused and expiring
(`countCertificates` over `certWatched`, `lib/certificates.ts`; the Overview's figure too): Caddy lets
it lapse, and it is "N unused", which narrows the list to them. An unused certbot lineage or import
still counts, since certbot renews every lineage and `usedBy` does not see a Caddy route's copy of
one. A certificate Caddy
holds has Delete behind its menu once no route serves it (`DELETE /certificates/caddy`), and the verb
held with "Served by <project>" as its reason while one does. Under the list, "Delete unused"
(`certificate-cleanup.tsx`) waits for the inventory and lists unused certbot, imported and Caddy
certificates with readable fingerprints. Only Caddy's are ticked. It opens on **Cancel**.
Review freezes names, sources, paths and fingerprints for a second confirmation. Each attempt,
including a retry, checks the entire selection against a new inventory before the first write.
Only failed identities still listed as unused can be retried. Certbot takes its lineages in one job.

Delete and Revoke (`certificate-removal.tsx`) keep the selected leaf even when opened from the
separate Renewal list. The confirmation waits for the inventory, names the sites and streams,
and asks again if they change. A replacement needs a new selection. Every certificate removal
checks a new reading at confirmation and sends the reviewed path, fingerprint and dependencies
for [another check by the server](../../backend/proxy.md). A password file's Delete also checks
the logins and sites at confirmation. Its force flag still covers all sites using it at deletion
time, including changes between the read and the deletion.

"N leftover certificate copies · Remove"
(`caddy-evidence.tsx`) clears the copies deployments left.
Where the Docker Caddy ingress runs and certbot is not installed (`caddyOnly` in the work context,
from `/proxy/status`'s `ingressContainer` and certbot's `certbot_unavailable`), the header says
"renewed by Caddy" rather than "no certbot", the ACME accounts view is not drawn and Signing requests
only while one waits, Renewal puts Install certbot second, for an nginx site or a wildcard, and an
empty list's next step is "Add a domain to a project" (`/deploy`). Wherever the ingress runs,
certbot or not, Renewal opens on Caddy's certificates (`CaddyRenewals`) without waiting for
certbot's read. It uses the same row with an estimated renewal date or **no renewal** for an unused
certificate. For certbot, Renewal combines a missing schedule with the latest failed outcome
and distinguishes the system scheduler from an individual retry or **Renew all**. **Renewal
diagnostics** keeps the current log source next to its views. In a short or narrow History
pane, **Timeline** opens the chart from the toolbar so the matches remain readable.
The certificate page's **Files**
view groups public artifacts. **Export key…** is in the certificate menu for administrators
after a successful detail read confirms a matching key. It still requires an explicit export.

Alerts (`/proxy/alerts`, administrators) leads with **Firing**, the affected subjects, reasons and
**Mute**. Under **Rules**, **Rule coverage** opens the five areas the rules watch
(`AlertsWatched`). **Add rule** offers the ten kinds in the sheet that also edits a rule. Each
channel has a test. The page shares its [alerts kit](../components/alerts.md) with
`/metrics/alerts` and supplies the proxy's available kinds and rules. The overview's line says what
fires and leads there, and its menu has Alerts. Ports (`/proxy/ports`) opens on its counts and
the list of sockets. Each row names the networks that reach the program. Under 20rem, the owner
and interface can wrap and the full listening address has its own line. Each port has its own page
(`/proxy/ports/[port]`, keyed `tcp-443` or `udp-53-127.0.0.53` where two rows share a port) with its
reach (where it answers, its interface, the firewall and the proxy), owner, clients and history.
The phone header keeps the full listening addresses and the account that owns the socket
together at large text sizes. Docker forwarding has no socket account. Resuming the list
releases the held rows and refreshes immediately, even if both readings have the same timestamp.
On phones an image command such as **Open container** uses its logo and keeps its accessible name.
The port number and protocol stay together. Below 16rem of header width the *This dashboard*
label and interface can wrap, with the listening
address below the reach. The old `?socket=` sheet address opens
it. A port's "Routed by" names the site as a link to its page, and the stream that listens on it
likewise (`ProxyWords` in `ports-proxy.tsx`); *Publish through proxy…* and *Forward as stream…* are
nginx's forms, so without nginx a loopback app is offered *Add a domain to a project* (`/deploy`) and no
stream, and Traffic's empty hour offers the same in place of *New site*.

TLS tools (`/proxy/tls`) share the local side list and the compact **View** picker
(`TLSTools` in `request-tester.tsx`). Live report, Every site (`?view=fleet`) and Request tester
(`?tool=request`) stay links, so Back and opening a tool in another tab still work. The report and
tester links preserve the scan target. Opening Request tester never sends a request to the site.
Before a scan, **Live report** offers administrators up to three enabled TLS site names under the
target field. The port field fits all five digits beside the domain and moves to its own line
when text is enlarged. Choosing a **Scan** link starts that scan. The chain appears only while scanning or
with a report (`tls-report.tsx`, `proxy-tls.spec.ts`).

On a server whose sites the Docker Caddy ingress serves (`ingressContainer` set, no nginx), the pages that
read nginx say so in one sentence and offer no install, since Caddy holds ports 80 and 443: Streams reads
"Streams need nginx" with a link to Sites, and Configuration, which asks `ingressContainer` before `caddy`
(the backend sets `caddy` for a running ingress, which has no Caddyfile on the server), reads "Deployments
write the Caddy ingress's routes" with Sites and Deployments. The rail leaves both pages out there
([`shell.md`](../shell.md)). Alerts draws a rule kind that judges nothing on the server as "not on this
server" (`absent` on `GET /proxy/alerts`). The choice is disabled in **Add rule**, its rule's
row says it in place of *Watching*, and it is not
counted in "N rules on" or in the all-clear (`presentKinds`, `judging` in `alerts/kinds.ts`).

A finding's link on a deploy check and in the new-project review is named for where it goes
(`findingLinkLabel` in `lib/finding-destinations.ts`: *Open site*, *Open sites*, *Open certificate*,
*Open certificates*, *Open port*, *Open stream*, *Open domains*), and reads "Open owning page" only for an
address that table does not name. Site/stream configuration, certificate issuance/renewal,
requested TLS scans, nginx tests/lint and traffic diagnostics keep their own controls and
authorization. The overview has no automatic attention list or domain suggestions. Certificate
hygiene and finding snoozes are removed; nginx Settings exposes current values and edit constraints
without advice or recommended values

Streams (`/proxy/streams`, 0.8.7) opens on its identity line — the forwards as the services their
ports are, the stream module's state, how many forward and how many are open to anyone, the hour's
sessions, the verdict (a press narrows the list to what it counts) and New stream — then the module and
include steps where they are still to do (`stream-setup.tsx`), and the forwards as rows,
each a way to its own page. A warning names the streams with a confirmed port conflict
that blocks every reload. **Not live** still includes other reasons a stream is inactive.
In rows narrower than 48rem the access scope precedes the route, including **Open to
anyone**, **Open with exceptions** or **Restricted**. In narrow rows the scope can wrap in
full even when the route is shortened. A file error takes the place of the route.
Without nginx it is the overview's install screen (`engine-setup.tsx`),
except behind the Caddy ingress: there it says "Streams need nginx" (`MissingThing`), that the sites
are served by the ingress, and links to Sites, with no install offered.
A stream's page (`/proxy/streams/<name>`, `stream-page.tsx`) holds what the traffic sheet and the edit form did: Overview (the forward on its identity line,
**Session activity** with its period, traffic readings, nginx status and file, sessions and outcomes),
Clients (**Busiest clients** with the same period and Deny or Allow),
Connected now, and Settings (the form as a settings column with one save bar, administrators only),
`?tab=` in the address. The view is remembered for the visit, except Settings, which opens only
from an address that names it, as a site's does. New stream stays a sheet (`stream-form.tsx`); the verbs both places share are
`stream-verbs.tsx`, and what they say is `stream-facts.ts` (unit-tested). `?stream=<name>` lands on
the stream's page. Below 18rem of header width the listening address can wrap below the stream
name. Below 16rem, who can connect, including an allowed network or a public access warning, has its
own line under the state. In both New stream and
Settings, a narrow access list gives each address or
CIDR its own line below the rule's Allow or Deny choice and ordering controls. The rule order
matters because nginx uses the first match. New stream focuses **Service preset**. Changing
transport preserves the draft. A protocol that cannot use the selected TLS, incoming PROXY
header or name routing blocks submission until the conflict is resolved. Review keeps the
transport, listening port, access scope and destination together.

**Test** keeps the live status on each row. A list with 42rem of room shows the last
result in its traffic column. In a narrower list, Test opens a report immediately
and **View test result** reopens that reading without another request. Closing a
pending report leaves it closed when the reply arrives. The stream page and both
list widths use the same target readings. Checked by `tests/browser/proxy-streams.spec.ts`.

Configuration (`/proxy/config`) opens on nginx's directory, with counts for broken links and
backups read by nginx. The identity counts unique files read separately from directory entries
and aliases. On phones, broken links, loaded backups and the read status stay below the test
result, even with enlarged type. **Files** puts the main file first. **Filter by folder** works alongside
search and shows include sources, file counts, read status and protected folders
(`config-reach.tsx`, `config-files.tsx`). Password files and links to missing targets or outside
the directory stay closed. Administrators also have **Test config** and the views **What nginx
loads**, **Settings** (including Unknown hosts, one save bar and a reload switch), **Lint** and
**History** under `?tab=`. When **Redirect** has no destination, the Unknown hosts preview
and save bar both name the missing address. Saving is disabled until it is provided.
A file's revisions and restore are in the config editor's History view (`?view=history`, the
old `?history=` link lands there). Review names the file, validation status and reload effect.
`ConfigReview` focuses the review and listens for Ctrl+S or ⌘S on the active sheet, including
its footer. The shortcut runs **Save only** or **Save and reload** as reviewed and ignores
key repeats. History, Search and other dialogs keep their own keys. Returning to editing
restores the editor and caret. Revision comparison names both endpoints above a locally
scrollable diff. `ConfigDiff` signals when longer lines extend past its viewport.

Configuration → Settings uses `SaveBarProvider guard="view"` (`settings-panel.tsx`).
Changing the view replaces `?tab=` through [`holdNavigation`](../patterns/keyboard-and-place.md#drafts-and-navigation-failures)
so the same question protects unsaved settings on a view change as on leaving the page.
Keeping the edits leaves the address and the form in place. The save shortcut cannot
submit the form while the question is open. The proxy layout also checks `holdNavigation`
before the shortcuts `g s`, `g c` and `g p` open Sites, Certificates and Ports.

When a return visit shows remembered settings, `Answered` keeps the directive form
inert until the first current response. While Settings is mounted, saving a raw file, restoring a revision or choosing **Read again**
in the header or form refreshes the directives in place. Unknown hosts stays mounted.
A successful read releases the hold on Save even if the directives are unchanged. Enter in
a field still submits the bar's Save. A failed read keeps Save disabled and shows the error
beside the last report. `settings-drafts.ts` drops reverted edits and those the server has
already applied. Other drafts keep their text and get fresh previews. A changed value or
source file for an edited directive holds Save for **Keep my draft** or **Use current value**.
Moving a line within the same file only updates its location. A missing directive stays
guarded until it returns or the reader discards the edits. Covered by `settings-drafts.test.js`
and `proxy-config.spec.ts`. `proxy-engine-overview.spec.ts` checks the review shortcut.

Tunnel (`/proxy/tunnel`) shows the full local target when known and explains that Cloudflare
terminates HTTPS and forwards requests over an outbound tunnel. No inbound port opens.
Administrators choose **Paste a token** or **Create with the API** above one centred form.
Once connected, the page shows **Check now**, three readings for Cloudflare's edge, the connector
and this server's proxy, then the hostnames as cards.

The overview shows known sites while nginx checks upstreams. A late result changes each
card's state in place. When the TLS column does not fit, the card keeps **Plain HTTP** or a
certificate warning beside the health reading. The count of routes down or partly down links to
`/proxy/sites?chip=down`. The list applies **Upstream down**, clears any earlier search and
removes that parameter from the address, so the reader can change the filter. The header keeps
the site total while the toolbar shows the matching count. From `xl` with 56rem available in
the toolbar, the first filters and the selected filter sit beside search. Below `md`, **Filters** also holds the sort order. **Reset**
clears search and filters and restores urgency order.

The proxy overview, Sites, Traffic and a site's page share the destination lookup
(`site-backend.ts`, `site-apps.ts`, `site-marks.tsx`). It follows the first configured upstream,
resolving a pool to its first member and matching the check for that address. Disabled, broken
and leftover routes cannot inherit the current listener on an old port. A domain or port alone
cannot establish a brand. Use the project's favicon from the dashboard when available,
then a known application, the project's product, Docker when confirmed, and finally nginx or Caddy.
When the application leads, its engine can sit in the corner. If the engine leads, a file,
redirect or configuration glyph can distinguish the route. Never repeat the engine. The Sites
heading shows the most common identified products on enabled routes. It omits generic Docker
marks and uses the engines when no specific product is known.

Sites (`/proxy/sites`, 0.8.7) lists every site as a card (`SiteRow` in `vhosts-panel.tsx`).
On phones **Filters** opens a full screen for the site filters and any sort choices that
did not fit beside the search field. Back keeps the current results.
The destination mark sits beside its title over who writes it and where its requests go,
then its hour in words (`HourWords`, requests an hour and the 5xx share, read wherever
nginx or the ingress container is, since `/proxy/traffic` covers both), ports, TLS, certificate and
state in aligned columns, every verb in its menu. Keep the destination ahead of a long filename.
The available row width determines how many secondary columns fit. On a phone the hostname
and state share a line. The hour and the same **Plain HTTP** or urgent expiry as Overview
precede the local target.
Reserve the space for both readings before showing the route. On the narrowest screens let the state
drop under the name, and wrap enlarged text without hiding the action. From `sm`, a site
that supports bulk actions has a checkbox beside its menu. `PlainActions` gives each a separate
44px touch target, including on a phone turned sideways. Below `sm`, the menu keeps its place
and the checkbox is hidden. New site is the line's command, Import and Export all
are behind its menu, and under the list a line saying what an unknown host gets
(`UnknownHostsFact`, leading to Configuration → Settings, where the catch-all is a section saved
by the page's bar), then Password files (`auth-files-panel.tsx`), Access lists (`access-lists-panel.tsx`), the URL resolver
and Deleted & backups (`site-backups.tsx`) are titled sections of one-line rows; a password file's
logins and an access list's addresses, sites and include line are in the sheet its row opens. A
site's page (`/proxy/sites/<name>`, `site-page.tsx`) keeps its views in the address (`site-tabs.ts`, unit-tested): Overview, Logs
(`?tab=logs`) and, for an administrator and a file the form saves back, Settings (`?tab=settings`).
On Overview the enabled state belongs to the proxy. `upstreamProblem` in `site-overview.ts`
reports a confirmed failed connection separately from a missing local listener or a dynamic
address, which leave reachability unknown. Errors and log files remain accessible when
the site's own access log is off. On a Caddy route, the **Errors** tab and **All** chip include
certificate failures found by domain even when the host search finds no failures.
`site-route.tsx` lists **HTTPS only** and **HSTS** first when set. A count opens the
features beyond the first two (six from `xl`). Below 16rem each step in the request path
puts its reading under its label. Domains, file paths and upstream addresses can wrap to keep
the final port or file name visible.
The site form uses `SiteField` over the shared `Field`. Setup keeps the explanation below
the control, while Settings puts it beside the label as help. Validation stays with the field.
For several servers, the retry conditions share one group name. The labels for **Backup**,
**Down** and each retry condition reserve the full checkbox target on every line, including
when the options wrap below the help button.

Settings is the site form (`SiteSettings` in `site-form.tsx`, its parts a file each in
`site-form/`) as one column of sections split across
parts (`&view=` general, https, access, hardening, headers, paths, file), with a strip naming the
parts that hold unsaved changes (`site-sections.ts`, unit-tested). Under 42rem the section picker
shows the current section and the adjacent **File** link counts checks and warnings. **The file**
shows the site's known path until the preview returns the path a save writes, so a late preview
does not move the tabs below it. The selected document survives a section change.
Following **Edit field** from Checks adds a history entry so Back can return to that review. One save bar holds both commands (`site-settings.tsx`).
It moves into the form below 22rem of visible width or 30rem of visible height, including when
the keyboard opens. Where it floats, the page and settings column
[share the space](../components/forms.md) above the bar. The phone test checks that the last
field scrolls clear of the bar and Discard restores the usual page and column padding.
The HTTPS part and the new-site flow use the same [HSTS fields](../components/forms.md#hsts)
as deployment routes. Only a site with TLS sends an HSTS policy. The form translates
*Include subdomains* to the site’s own-name exception (`hstsOwnNameOnly`).
The site form and deployment routes share the header editor. Below 16rem the name and value
each get a full line, with Add below them. Saved pairs wrap beside their remove button.
Links, dashboard Search and the header's TLS report and log file commands ask before
leaving unsaved site or response edits. `?site=<name>` lands on
the site's Settings for an administrator and a file the form owns, opens the config viewer for
another file, and lands on the site's page where there is no file. On Settings the identity line does not offer Edit, as its command or in its menu: the
form is what is on screen. Checked by `tests/browser/proxy-site-page.spec.ts`, `proxy-site-builder.spec.ts`,
`proxy-sites-list.spec.ts` and `proxy-sites-tools.spec.ts`.

`PageEditor` in `page-editor.tsx` keeps hosted responses separate from the site form's save.
A map owned by the active site settings or deployment project holds each dirty response
by its full API path in memory. Cancel, Escape and Close preserve that draft. Reopening reads
the current response and flags changes since editing began. A confirmed **Reset draft** or a
successful save clears just that response. Moving between sections of the same site's
Settings keeps its drafts until the form unmounts.

On a proxy site, leaving Settings through a view, link, Search or supported history
traversal asks before releasing the drafts, even when the site file is clean. A link
inside the form to issue a certificate keeps the site fields and asks only about response
edits. The browser may warn before a reload. The [deployment project](deploy.md) keeps
separate drafts across environment switches. Save each response before leaving the project.

HTML uses a sandboxed preview beside the editor where both fit and below it otherwise.
Each revision opens in a fresh sandbox with no grants. Updating a live frame would add a
history entry per edit, leaving Back to traverse old previews after the editor closes.
**Wrap lines** for `security.txt` and `robots.txt` changes only their display.

The site form, stream and certificate controls use `Segments` for single choices. Choosing the
active option again leaves its settings intact, including the trusted proxy addresses and header.
**Backup** and **Down** on a stream server and the certificate expiry thresholds can each have
several selections, so those stay multi-select. The history view names its group **Compare revision**.

**New site** and **Duplicate** open `/proxy/new` (`?copy=<name>` for a copy), outside the
site namespace so a file called `new` keeps its own address. The three questions use the flow
register (§17) and the same fields as Settings. Kind is a radio choice. Optional starters
matching that type come first and explain when a choice replaces it. On narrow forms Review
names the domain, target, transport and effect above the save commands. Routing groups domains,
the target and HTTPS, with the remaining rules in a disclosure. Review opens on Checks with
the rendered file and warnings a tab away. Save only writes the file. Save and reload also
asks nginx to load all pending changes. Getting a certificate can itself save and reload,
so issuance for a new site is offered on Review.

`site-form/create.tsx` keeps the step in the URL and the draft in the tab. Back returns to
the previous decision with the answers intact. The Sites link and Cancel ask before discarding
edits. `site-link.ts` still takes `/proxy/sites?new=1` and strips its one-use parameters, opening
Routing if a port, container or domain supplied values. Each copy keeps its own draft and
starts without the source's name, domains or certificate paths. `site-form/use-site-review.ts`
accepts previews and preflight checks only for the draft that requested them. Neither check
invalidates the proxy status. The proxy layout keeps its forms and job console mounted while
a write refreshes that status, so the operator sees an accepted job or a refusal. A failed check
can take the operator to its field, including a field inside a closed disclosure. Once saving starts,
Review stays open during issuance and after an HTTP save so a failed challenge can be retried.
Settings keeps the certificate job mounted while other sections are open. A preview or preflight
read that fails offers **Try again** in both creation and Settings, preserving the draft.
During issuance the form protects the fields the job will save. Missing certificate and key files
alone allow issuance on Review while the usual save checks still apply. The first HTTP save
records the actual file name, including a `.conf` suffix added by the server. If reading that
file fails, the retry reads it again. The HTTPS write requires matching content and the digest
of the saved file.
In an existing site's Settings, Ctrl+S or Cmd+S during the preview waits for that draft's
file and checks. Changing the draft, a blocking check or a failed read cancels the pending
shortcut. `useShortcuts` respects handled events and other keyboard owners. A dialog, menu
or listbox taking focus cancels a queued save, and the form checks ownership again before
writing. This includes the header's Raw config editor and **Reset draft** over a hosted
response. Creation accepts the shortcut only on Review once the form is ready.

Certificates, Configuration and the detail pages for a site, stream, certificate or port use
[page views](../components/tabs-chips-segments.md#page-views). The identity spans the page above
the local view list and content. Below `xl` or with less than 1024px of inner width, the **View** button
opens the list. Embedded settings are centred in the active panel up to 48rem. The stream
window control stays with Overview and Clients. A reader who only has Files in Configuration
sees the files directly. Each detail's back link returns to the list, which keeps its filters.

A site is called by its domain, not its file (0.9.1). `siteTitle` (`site-details.ts`) is the first
real server name (not `_`, not empty) and falls back to the file name; the Sites row, the Overview's
routes, the site page's heading and every confirmation and toast say it. The file name
stays in the address (`/proxy/sites/<name>`), in the row where room permits, as a mono fact on the page's identity line, and in search. Under the title, `siteKind` (the
Overview's cards say it too, through `cardKind`) says who writes the site: `<project> · <environment>`
for a live deployment's route, `Leftover · its deployment was deleted` or `Leftover · <project> is
archived`, `Caddyfile`, `Ingress Caddyfile` for a `docker-caddy:` row, `Caddy route`, or `nginx
site`. Search (`matchesSearch`) also
finds a site by its owner's project and environment, and `/proxy/sites?q=<text>` fills the search
(the chip is let go and `q` is taken off the address once read).

A **leftover** is a route with a deployment's name (`just-dashboard-env-<id>.conf`) whose owner is
gone or archived (`isLeftover`). Its state word is a warning `leftover` in place of `serving`
(`ServingStatus`), it sorts straight after broken links (`byUrgency`) and it has a **Leftover**
filter. Each warning above Sites opens its own **Review** dialog. Readers can inspect both.
Opening a review runs no test, reload or removal (`proxy-sites-list.spec.ts`).

- Leftover routes show the domains, origin and file for each route. For administrators,
  **Remove route** or **Remove all** opens a separate confirmation naming the affected domains.
  The list includes all leftovers, even when the site list is filtered. `leftoverRetirement` and
  `retireLeftovers` in `site-verbs.tsx` retire each route in turn through
  `DELETE /proxy/vhosts/{name}/deployment-route` and report the outcome, including any refusals.
- Pending nginx changes show the last load, changed files and any validation problem
  (`pending-strip.tsx`). Administrators can **Test config** and, when no problem blocks it,
  **Reload nginx**. The dashboard checks the loaded generation after a reload and reports
  when it could not verify the result.

A site that cannot be removed from here says why in one line (`siteOrigin`, drawn by
`SiteOriginLine` on the site's Overview and as a held Remove item with the reason in the row's
menu): a live deployment's route is "Written by <project> on every deploy" with a link to
`/deploy/<projectId>/settings/domains`, a Caddyfile site says to edit the Caddyfile, a
`docker-caddy:` row that it is defined in the ingress container's own Caddyfile. A leftover's line
("Left by a deleted deployment") comes before the route's reading lines with a plain Remove button: Remove route
is a destructive verb, so it stays behind `⋯` on the identity line and the button is in the body.

The list's switch, rename, delete and route removal live in `useSiteChanges` (`site-changes.tsx`),
which the list and the site's page both call; the list passes its per-row busy word and reload
tracking, and the page goes back to the list after a delete or a removal and to the new address
after a rename. **Rename and reload** calls the site's leave guard before submitting the
rename. **Keep editing** leaves the typed name and the site's drafts intact. The page's
menu offers Enable or Disable, Rename and Delete for the same sites the
list does. `?site=<name>` for a route with no file on the host is replaced by the route's page.

Every page of the section opens on an identity line laid out as a project's header (0.8.7): the
name with its state beside it, the facts under them, one command at the end and the rest behind
`⋯`. The overview's command is Reload (Start while the engine is stopped), and Test config, Alerts,
Refresh, Service details, Restart and Stop are in its menu (`useEngineCommands` and `EngineMenu` in
`engine.tsx`). On a phone the service commands and links open as a full screen with Back.
When Refresh is the only action it stays beside its button.
`VerbMenu` shows the age of the data beside Refresh using `Ago` with two
units after reads settle. Alerts in the menu carries the firing count even if the header
runs out of space. When a source times out,
the menu names it there even if the phone header has room for only the first alert. Alerts, Service details and
the Docker ingress's Container logs are links that also open in another tab. Alerts' command
is Add rule, Streams' New stream, Ports' Find a free port, Certificates'
Issue certificate, the TLS fleet's Scan all sites, Configuration's Test config and Tunnel's Check
now. Traffic's old `?site=<name>` lands on that site's page at its Logs view; checked by
`tests/browser/proxy-opening-lines.spec.ts`

**Implementation:** `app/(dashboard)/proxy/`, `components/proxy/`; backend in
[`../backend/proxy.md`](../../backend/proxy.md#proxy)

The overview (`/proxy`, every account; 0.9.22) is the engine's identity line, then three sections:
the sites as cards, ranked by known problems, each saying whether it answers, how it is encrypted and what it
carried this hour (`overview-sites.tsx` over `site-card.ts`, at most eight, the rest on Sites); the
certificates that want a look or run out first beside the recent changes, which are an
administrator's (`overview-certificates.tsx` over `certificate-digest.ts`; `activity.tsx`); and the
logs (`overview-logs.tsx`): every site's requests as one record from `GET /proxy/requests`, every
error log grouped from `GET /proxy/errors?scope=all`, and the engine's own log files, as three
views of one pane (three kinds of card on a phone). In **Recent changes** below 16rem,
the action and target wrap above the time or failure status.
It draws no picture, chart or band. Checked by
`tests/browser/proxy-overview.spec.ts` and `proxy-engine-overview.spec.ts`; the logic is
`site-card.ts`, `certificate-digest.ts`, `overview-logs-model.ts` and `site-backend.ts`
(unit-tested).

`useNginxOutput` in `nginx-output.tsx` moves focus from a notification to a stable owner
before opening the shared, copyable output. Dismissing the notification cannot pull focus
out of the dialog. A refusal displayed in an existing editor or control dialog gets its own
focusable result. The raw editor opens with focus in the panel body so that the path's
copy tooltip stays closed. Escape from an unchanged file returns to the diagnostic that
opened it. Validation and reload remain separate commands.

TLS live and deep reports share `ScanProgress` with distinct explanations. Each operation
owns its start, cancellation and retry. A retry mounts a fresh elapsed clock. The fleet
moves lifetime and grade below the full endpoint on compact rows. A remedy returns focus to
its originating finding, including after a handoff to the raw config editor.
A TLS report link such as `/proxy/tls?domain=app.example.com#finding-hsts` opens the
finding's evidence once the report arrives. Normalising the address keeps the fragment.
Following a link within the same report opens the evidence without running another scan.
On Back and Forward the dashboard waits for `popstate` so the browser's focus reset
finishes before the evidence opens. `proxy-tls.spec.ts` checks focus on **Copy link**
and the return to the finding on a phone and at a desk, including Forward and reload.

Traffic (`/proxy/traffic`, every account) is the last hour across every site from
`GET /proxy/traffic`: requests a minute, the failing share, the slowest site's response time in
words and bytes sent, the hour by the minute, the sites busiest first (each opening its site page,
where its requests are read), nginx's own counters at its foot (`nginx-counters.tsx`), and the
error logs grouped from `GET /proxy/errors` over a window, for every site (`scope=all`, every log
nginx writes) or one (`?tab=errors&site=`). Choosing a tab brings its ranking or filters into
view without scrolling on the initial load or a refresh. Site names and error hints can wrap
and each coloured share is named. The old one-site address `?site=<name>` redirects to
`/proxy/sites/<name>`. Checked by `tests/browser/proxy-traffic.spec.ts`; the logic is
`components/proxy/site-traffic.ts` (unit-tested)

## `/security/*`

Security overview, SSH, Intrusion and Logins show the observed access arrangement, firewall/service
state, sessions, login records and enforcement evidence. The access-boundary report remains
available. SSH edits are reviewed and protected by lockout guards; intrusion controls keep their
capabilities, confirmation and audit. Automatic posture findings and settings recommendation
comparisons were removed in 0.7.5

From 0.8.7 to 0.9.22 the overview was its identity line, a picture of the ways in and the
access-boundary report; what it is now is below. Logins
(`/security/logins`, 0.9.22) opens on this server's identity line, then three views in the address:
Sessions (`?tab=` absent: the findings, then Signed in now with End behind `system.admin` and
`destructive`), History (`?tab=history`: the login record by day, searched as `?q=`, filtered by
`?account=` and `?internet=1`, Older for a longer page) and Failed attempts (`?tab=failed`,
administrators only, the old `?failed=1` lands here: by address with who already blocks it and Block,
by account tried, a 24 hours / 7 days / 30 days window that opens on 7 days). Checked by `security-logins.spec.ts` and
`security-ui.spec.ts`; captures of every state with `JD_SECURITY_SHOTS=<folder>` and
`security-logins-shots.spec.ts`

Intrusion (0.9.22) opens on its identity and Overview, with findings, the engines as cards
and each refused address listed once. Each installed engine has a view (`?tab=fail2ban`,
`crowdsec` or `suricata`). The logs share `?tab=log`. The old `?tab=blocked` opens Overview.
A jail is a page, `/security/intrusion/jails/[jail]`: its findings, who it holds with when each ban began and ends,
Release and Never ban on each address, its policy, and Ban, Tune and Release all as its verbs
(Release all asks first, naming how many go, and reads the jail again however it ends: its batches
can fail after some went through). One
form bans through CrowdSec or a jail, and refuses your own address and a malformed one as it is
typed. A stopped fail2ban is started from the page (`POST /systemd/fail2ban.service/start`,
`service.control`), one that failed on a jail's missing log is pointed at the journal
(`POST /fail2ban/{jail}/journal`), and an absent one is
installed from it. SSH (0.8.7) stages its directives in one column and applies them through the
shared save bar and a review dialog; `?setting=<key>` still lands on a directive.

SSH, Intrusion and Logins use the same frame (`view-frame.tsx`). `ViewHead` holds the identity
above `ViewBody`, which contains the local view list or picker and the active panel. The panel
scrolls independently, keeping the controls in reach. Each jail uses the same chooser for Overview and Log.
On short touch screens the frame reduces its top spacing. A jail's `DetailHead` puts the
back arrow next to its identity, as on a Docker detail page.
From `md` the header and panel both reserve space for a scrollbar so switching views keeps
their edges aligned.

**Implementation:** `app/(dashboard)/security/`, `components/security/`; backend in
[`../backend/observability-security.md`](../../backend/observability-security.md)

## Security and proxy panels

**Security and proxy** (`components/security/`, `components/proxy/`) follow the same rule — teaching next
to the control, not in a banner above it. Security pages open their owning controls directly;
SSH fixes focus their directive and retain the full access preview, confirmation and recovery flow.
Firewall findings open enforcement review, and allowlist findings open Access in configuration.
`rule-form.tsx` is why the catalogue lives on
the server: picking "Redis" fills in 6379 *and* raises the warning at the moment of choosing, not in a
report afterwards. The footer summarises the proposed rule. The SSH page stages every change and
applies them together, and its dialog says to keep the session open and check a second terminal — the one
piece of advice no error message can give afterwards. `site-form.tsx` shows the server-rendered nginx as
the form's last part (same renderer that writes the file, so the form is not a black box), with the DNS checks
(`DomainChecks`, `site-form/review.tsx`) under the domain field because "the name does not point here yet" causes most certificate failures and
certbot reports it as "challenge failed". `tls-report.tsx` says out loud what `unknown` means for a
protocol row.

The security section has four reading pages (§15–16): the overview, SSH, Intrusion and Logins.
The firewall, connections, interfaces and tools moved to the Network section in 0.7.1 and are
described with it below; the overview's Firewall and Connections rows open them there. The overview
(0.9.22, `app/(dashboard)/security/page.tsx`) is four blocks and no picture. The identity line
(`ExposureIdentity`) keeps **Dashboard access** as its name in every state. The grade beside it
says how the dashboard is reached, in red when the allowlist admits every address. It labels the addresses *you* and *this host*, omitting the client's network mark
and label only when both the grade and the client network say Tailscale. A failed read says
"Unreadable" with Retry on the line, and a read refused for the reader's role says "Unreadable"
with no Retry. **Needs attention** lists what to fix, worst first, as the
section's one findings block (`components/security/attention.tsx`: the product's `FindingList` under
that head, with its count, on every Security page): a tone dot, a few words, the sentence behind
them, and one button to the control that fixes it (a setting on SSH's page by `?setting=`, Firewall,
Intrusion's engine view, the allowlist in Configuration). The first row sits under the heading
without a second section gap. Short findings keep the remedy beside the label. Review actions
share one quiet treatment.
The order and severity dots say which to read first. When a late reading folds the list, its
summary keeps the most serious access exception beside the count, with room held while waiting. The findings are computed in the browser by `overview-model.ts` (pure, unit-tested in
`overview-model.test.js`) from the reads the page already makes. The overall verdict waits
until each read has answered, failed or timed out. If no finding applies, the line says
"Nothing needs attention". If a relevant read failed, it says "Not every layer could be read"
in amber (`unreadLine`). The day's failed sign-ins have no row, and their one finding
needs sshd to take passwords: their failure is said only then, as "Failed sign-ins could not be
read", so a host with no sign-in record is not amber for ever. A read the server refuses for the
reader's role (403 `forbidden`) is the reader's limit, not an unreadable layer: it is "administrators
only" (`held`), on its row and on the boundary, with no Retry. Any other 403 (an address the
allowlist stopped admitting, a password that must be changed) is unreadable, with Retry. A Retry
answered takes its button away, so the focus goes to the row's name, the boundary's checks or the
identity line's grade, without scrolling, rather than the page (`useRetryFocus`); a reader who
pressed or focused anything else since has moved on, and keeps their place. The grade takes an inset focus ring so it stays visible beside a long title. **Protection**
(`overview-protection.tsx`) is one framed table, a row per layer (Firewall, Intrusion prevention,
SSH, Dashboard access, Signed in, Connections): the name opens its page, the state is a dot and a
word, then *through*, *now* and *open to*. Each layer and the access boundary fill their own
space as their checks answer. While findings are incomplete their line stays busy. If that takes
more than 250 ms, a list of findings opens from a disclosure in the same space, with the total
and any critical count (`overview-findings.tsx`). After five seconds (`OVERVIEW_PATIENCE_MS`)
a check still out is treated as failed (`overdue`). A late answer fills its row and updates
the verdict. This matters when the day's failed sign-ins take seconds to read from sshd's journal.
A failed row
says "unreadable" with Retry, and one the reader may not read says "administrators only"
and is never asked for; a row whose read failed after it answered keeps its words with "Not
updating" (`Stale`) beside its state, as the identity line and the boundary's head do. The table
and the cards switch at the panel’s own width (`@3xl/protection`). At 820px the page gutters
still leave less than 48rem for the table. Each layer and each boundary row uses a card.
Below 16rem, the status and actions can move onto another line so a long warning stays
readable. A card
is a list row and keeps its height: while its read is out or unreadable it holds the fact lines its
layer can fill (`CARD_LINES`, bones while waiting, blank when unreadable), so an answer that lands
late takes them rather than pushing the cards below down; only a sparser answer, or a line that
wraps, changes it. The **Access boundary** (`BoundaryPanel`)
lists Caddy-only ingress, allowlist, tailnet, SSH tunnels and preview boundaries as held, broken or
unknown, with "4 of 5 held" in its head; a broken one is also a finding. Automatic posture findings
and their strip were removed in 0.7.5 with the backend's posture route; the 0.9.22 findings are not
that route returning (see the decisions page).

- **SSH** (0.9.22, `ssh-panel.tsx` with its `ssh-*` parts) is a `Page fill="workspace"` with views in
  the address, like a container's page. A prompt in a padlock identifies sshd in the sidebar
  and in `ssh-identity.tsx`. The key marks **Add a key**. Beside sshd, the state says how a login
  gets in (stopped, failed, *Root can sign in*, *Passwords accepted* — keyboard-interactive with
  PAM counts as a password — or *Keys only*). The facts line starts with any Match warning,
  then the listening ports in the port hue. Other facts appear only as needed (a socket holding
  the listener, values read from the file because sshd would not print them, a service not
  started at boot). Its command is Add a key, or
  Start when sshd is stopped and the reader holds `service.control`; Use it as a jump host and
  Service details are behind `⋯`. sshd's own refusal of its configuration is a `Notice` under the line
  with a way to Settings. Then three views (`?tab=`), each on the shared frame: **Overview**
  (`ssh-overview.tsx`), most important first: **Needs attention** (`NeedsAttention`; Change opens
  the directive in Settings, Add a key goes to the Users page; not drawn when nothing is wrong), the
  auth log's **Last 24 hours** as four counted filters (`day-counts.tsx`) or one explanation if
  the log cannot be read. They are one group of label and figure, with no edge round any. An em dash
  means no reading yet and a measured zero stays neutral. The section fits two counts across
  from 16rem and four from 42rem. Below 16rem they stack. A figure can wrap below its label.
  Press a count to open the matching Log lines. Press the checked one again to see every
  line. The selection follows the Log's
  filter (`security.ssh.log.filter`), including changes made in the Log and reloads in that tab.
  For counts that select the same lines, prefer the one pressed while that filter still matches,
  otherwise the first. A text search hides the selection until cleared. The request to narrow
  the log is consumed once so opening the Log again respects the reader's last filter. Then
  **How a login gets in** as a framed table (public keys, passwords, root, keyboard-interactive when
  on, forwarding, who may sign in when a list narrows it — the state a word in its tone, the detail
  muted and left out where the table is narrower than 42rem (`@2xl`: a phone, or a tablet beside
  the sidebar), Change on each row, *staged* beside a row the draft changes), with **Signed in over
  SSH** (only when somebody is signed in, with account, from, since and the terminal from `md`)
  beside it when the panel has at least 72rem after navigation and below it otherwise. Under 24rem
  the session table wraps the whole address or reverse-DNS name below the account and time. In
  wider tables a long source is cut, with the full value and network on hover. Then **Host keys**
  across the column (type, fingerprint, and from
  `lg` the file, where the fingerprint is never cut and the file's path gives way, whole in its
  hover; on a phone the fingerprint is cut, whole in its hover), and last **Authorized keys** (a
  row per key: type and bits, SHA256 fingerprint, comment, file; twenty then Show all; adding and
  removing keys stays on `/system-users`) (`ssh-tables.tsx`). Those tables wait for the first read
  of who is signed in, which decides whether the ways stand alone, as grey rows in their own place
  that say "Reading who is signed in"; the findings and the counts above them, Settings and the Log
  do not wait for it, and who is signed in is asked only once sshd is known to be there. The rules behind
  the words are `ssh-model.ts`, unit-tested. **Settings** (`ssh-settings.tsx`) is the D8 measure
  (48rem) centred in the active panel. When at least two sections are visible, a sticky **Jump to**
  menu (`settings-index.tsx`, `SettingsIndex`) shows the current section above the form. Its entries
  announce a section's count or staged edits, such as "Access 4 directives" or "Authentication,
  edited". Choosing a section moves keyboard focus to its heading and keeps that section marked
  until the reader scrolls. Reopening the menu or resizing the form preserves that choice even
  when the section cannot scroll all the way to the top. The save bar stays at the foot of the
  form (`SaveBarProvider inline`).
  Scroll padding keeps focused fields clear of the menu and save bar. Authentication, Access,
  Sessions and Forwarding each show a count and only the directives the installed sshd
  understands. A row shows the directive's name, a risk word where the
  value is risky and why behind its ⓘ (with the file and line that set it), its control on the same
  axis, and under them its key in mono beside *sshd runs …* while a change is staged.
  That line reserves room for the live value so staging a short edit keeps the next
  directive in place. On phones
  wide controls sit below the label. Switches stay inline, with the key and live value below.
  Each help button reserves its own 44px touch target, separate from the setting.
  The page holds the draft across views and asks before discarding it when leaving SSH,
  including from Overview or Log. The view list marks Settings while a draft is pending.
  Reverting a draft to its effective value removes it from the change set. **Save** opens the
  review (`ssh-review.tsx`), which focuses Cancel, names the server when known, lists each old and new value, and for a port move says the
  firewall must already admit the port and, where fail2ban runs an sshd jail, that the jail bans on
  port 22. It names the old `99-just-dashboard.conf` when the save folds it in, and each `Match`
  block that keeps its own value of a staged directive. The backend's refusals (`would_lock_you_out`,
  `not_in_force`, `selinux_port`, `would_also_change`, `ssh_change_pending`) are shown in its own words and keep the
  draft; an apply job that fails after the write (sshd refused it, or did not take it, and the files
  went back) stages its change again (`draftAfterJob`). `?setting=<key>` opens Settings on a
  directive. **Log** (`ssh-log.tsx`) is the auth log, `auth.log` or `secure`, else the journal's
  sshd, sudo, su and logind lines, with an attacker's address blocked from its line: a framed pane in
  the views' column, held to the window (`ServiceLogs size="fill"` in a `WorkbenchView`), with a
  320px floor under which the view scrolls to the pane's foot. On a phone the pane runs edge to
  edge, 16px below the picker. While the log is being found it waits as the pane it will
  be (`LogPaneWaiting`). Anyone without `system.admin` is told the page needs an administrator and
  nothing is asked for; a host with no sshd is told the package and command for its distribution;
  these and a failed read stand in for the views and scroll as a view does (`ViewInstead`). The
  **Forwarding**
  section reads the forwarding directives (`AllowTcpForwarding`, `GatewayPorts`,
  `AllowAgentForwarding`, `PermitTunnel`, `MaxSessions`, then `X11Forwarding`), stages
  a safe bastion profile into the same draft, and writes a ProxyJump snippet for the hosts behind this
  server (`bastion.tsx`). Where the host can run the independent recovery watchdog, the review
  carries a "Restore unless confirmed within 90 seconds" switch, on by default: the apply is sent pending, and
  the global network confirmation notice, worded for SSH, keeps it only after this session verifies
  a fresh response. A staged change is judged against the access boundary as it is made
  (`useBoundaryCheck`); the review shows what it does to tunnels, holds its button while a change
  would cut the way in, and confirming it acknowledges it.
- **Intrusion** (0.9.22) opens on an identity line whose state is the worst thing true of any engine
  and whose command bans an address through either engine (`ban-dialog.tsx`). Its view list
  reflects the engines installed on the server (`intrusion-panels.tsx`).
  The **Overview** (`intrusion-overview.tsx`) is findings that each carry their fix (for a reader
  without `system.admin`, a finding whose button would say Install says Open, and opens the view
  that names the package), then **Engines**, three cards under a head with no count (the identity
  line says how many watch). A card is the engine's mark, what it reads, its state, and what it
  holds as a large figure: banned now, decisions, alerts scanned, from `EngineStanding.figure`;
  CrowdSec's is the engine's whole count, with a "+" when only a cut list was read. A stopped or
  failing engine's figure is muted, its state word carrying the colour. A card with no figure says
  why in a phrase (`engineNote`): "not on this server", "administrators only", "open it to see why"
  (a read that failed, or a fail2ban that is up and does not answer), "bans nobody while stopped",
  "bans nobody without a jail", or the jail count of a fail2ban whose every jail reads nothing. An
  absent engine is a card, never a tab, with Install for an administrator (named "Install fail2ban"
  and so on, since three cards can offer it); a reader's absent card has no Install and still opens
  the view that names the package. A reader's Suricata card has no state beside its name, opens
  nothing, and stands on its neighbours' ground. The cards go three across from the section's
  `@4xl` (56rem) and stand one above the other below that, including on a tablet
  with the global sidebar in a drawer. Below 16rem the engine's name, state and explanation
  can wrap.
  **Blocked now** (`blocks-panel.tsx`) lists each refused address once. Press the name under
  **Held by** for each source's reason and expiry, including **No expiry** or **Expiry unknown**,
  and any covering ranges. Multiple sources show a count even if their names are clipped.
  The identity gives the distinct total and the list gives the number matching a search or filter.
  Source details are read-only. Release, Look up and Block for good stay in
  the row's menu when permitted. With more than eight entries, search by address or jail and
  filter by **Held by**. On phones the choices wrap. While either filter is active, both
  controls and the selected source stay available through a shorter refresh or zero matches.
  `security-intrusion.spec.ts` covers the same selection at 844, 390 and 320px.
  The table marks "your address" and offers no block for it. Two readers behind one NAT share
  that mark here, in Logins, in a jail's bans and in CrowdSec's decisions. A truncated list
  states the 500-entry limit. **Blocked now** and a jail's **Banned now** show the full address
  or range before the reader acts. Long values wrap at separators. Hover still names the network
  (`AddressLine`). From 16rem to 28rem the inner gutters narrow and **Until** can take two lines.
  Below 16rem the address uses the full row, with the holder or expiry beside the menu underneath.
  An engine is a view (`?tab=fail2ban`, `crowdsec`, `suricata`) and their logs are
  one framed pane held to the window (`?tab=log`, `intrusion-log.tsx`, a source picker per
  engine). A count's press narrows it, and is forgotten once the Log view closes, so a Log opened
  again is the reader's; while the engines are read and fail2ban gives it no source, it waits as
  the pane it will be ("Reading the engines' logs", `LogPaneWaiting`), and so it does while
  fail2ban's log is found. fail2ban's view (`fail2ban-panel.tsx`) is its engine line (version,
  jails, since, where it logs), four counted filters for the last 24 hours (`DayCounts`, each
  opens the corresponding log lines without a toggle state), the jails as a table
  (watches, failing, banned, total, the policy in words; `⋯` holds Tune and Release all), and
  repeat offenders as a `RankList` with its verbs as words. A jail's name can identify
  the service it watches, including WordPress and Bitwarden (`jailProduct`). While fail2ban
  is read, the view draws its engine line, the day's filter placeholders with the Log button
  disabled, and the *Jails* head over grey rows that say
  "Reading fail2ban", so nothing above the rows moves as it lands. Not installed is the install with the command to type (EPEL
  first on the RHEL family); stopped, failed or silent says why from the backend's `fault` with Start
  or the journal fix, and the daemon's words under a fold. A jail is a page
  (`/security/intrusion/jails/[jail]`, `jail-page.tsx`) with Overview and Log on the shared page view list or picker.
  Overview opens on findings, critical first. A `maxretry` warning names the current and
  after-restart limits when both are known (`policyFindingTitle` in `intrusion-model.ts`).
  Its title opens the original policy evidence. Then **Banned now** is a table
  (since, until, times banned; Release and Never ban in each row's menu) with its **Policy** (the
  rule as a sentence, each value and what a restart would load, the allowlist) beside it when the panel has
  at least 72rem after navigation, the two headings aligned. Below that width the two stand one above the other and the
  table keeps the column's width, so Since, times banned and the "your address" mark beside the
  address stay at a laptop's width. Below 16rem **Policy** and **What it does** put each
  explanation under the current value. **Tune** waits for the named jail's configuration and offers
  Retry when the read fails, including a failure reported inside the reply. It checks only edited
  numbers against the host's bounds, so a permanent ban can stay in place while the retry window
  changes. Apply sends those changes together. A long IPv6 range wraps inside its tag, leaving
  44px for its own remove button on touch screens. Removing a range from the keyboard returns
  focus to the address field unless the reader moved on while waiting. `security-ui.spec.ts`
  checks focus and the address sent. Until fail2ban's status, the jail's policy and the reader's own
  address have answered the Overview is one waiting block ("Reading <jail>"): they decide the
  findings, which stand over every section, and drawn before them the findings landing moved the
  page down. As any hold does, the block lets go four seconds after the jail arrives in the status
  (`HOLD_AT_MOST_MS`), the policy then waiting in its own place: it is ten `fail2ban-client` calls,
  and a slow one must not keep the bans behind it. While the bans are then read, Banned now is drawn as the table it
  will be, with as many waiting rows as the status says the jail holds (to a window's height of
  rows), or "Nobody is banned right now." when it holds none, so *Policy* and *What it does* do not
  move when the list lands. A policy that could not be read says so under Policy, and *What it
  does*, which is the policy's, is not drawn. **What it does** (what it
  reads, what each action does with a ban, whether the sshd ban covers sshd's actual port), and its
  log as `?tab=log`, narrowed to the jail each time the view opens (the reader can widen it while
  there). A jail fail2ban no longer has, a fail2ban that is not running and a read that failed each
  stand in for the views and scroll as a view does (`ViewInstead`). The tuning form is a dialog: it shows the
  subject, groups the three policy numbers, and offers the browser's address for the allowlist; draft
  values use fail2ban's lowercase parameter names while the saved configuration uses camel case.
  CrowdSec and Suricata (0.9.22) are each a reading view on one column: the engine's line
  (`engine-head.tsx`, facts from `crowdsec-model.ts` / `suricata-model.ts`), the findings with one
  button each, then tables. Where an engine is missing it installs from the page when the package
  manager has it and otherwise says the distribution's own step with the commands to copy
  (`engine-parts.tsx`, from the view's `install` hint); a CrowdSec in a container is named. While a
  read is out the view holds its line and grey rows (`EngineHolding`). CrowdSec's line is the
  server's enforcement verdict (`enforcement.ts`) rather than whether the engine runs, with version,
  local API and console; its findings (`crowdsecFindings`) are the reader's own address in a
  decision (Release), stopped (Start), local API down and a stale or flushed firewall bouncer
  (Restart), no or only proxy bouncers and a firewall mode without its tool (Install), a log no
  acquisition reads or reads without its parser (Read / Install, `POST
  /security/crowdsec/logs/{service}`) and hub items out of date (Upgrade). Its tables
  (`crowdsec-tables.tsx`) are Decisions (search past eight rows, who decided as filters, origin in
  words, fifty rows until Show all, the read's cap said as a cap, the community blocklist and
  subscribed lists as one line above it, Release as `system.admin` and `destructive`). Below 48rem
  of table space the source moves under the full address. Below 24rem the address takes the full
  row above type, expiry and Release. A range breaks before its prefix and an IPv6 address after
  its colons (`DecisionValue`). Press the source or scenario for the decision ID, full scenario
  and expiry. Release confirms that ID and address. Other tables include Alerts (this
  server's detections, not bans by hand), Bouncers and Reads side by side from `2xl`, and Hub items
  only when one needs attention. Suricata's view is an administrator's (`NeedsAdmin` otherwise): its
  line says version, IDS or IPS, the interface, the rules and their age (amber past seven days); its
  findings (`suricataFindings`) cover stopped, no or unloaded or stale rules, a missing or down
  interface, an inline mode nothing queues to, an unreadable or unrotated eve.json and kernel drops.
  Alerts show two lines of each signature with its count and severity. A press filters Events
  below and names the selected signature and ID there. Press an event for its full signature,
  time and endpoints. One severity filter and one search cover both tables. The rule ID opens
  a screen on a phone or a popover beside the row on a larger display. It shows the
  full signature and rule (`GET
  /security/suricata/rules/{sid}`: text, sid, rev, references) (`suricata-tables.tsx`). **Set-up**
  (`suricata-setup.tsx`) is a table of what Suricata needs — the interface from the host's own (Move,
  confirmed, written where the service has it), whether it sees packets, the mode, the rules
  (Update), the log, Start, and a **Settings file** row only when systemd refuses the service's
  environment file (a line that is not valid UTF-8; it says whether Suricata does not start, will not
  start again while it runs now, or starts without any of that file; Needs attention raises it too,
  and neither offers a Start or a Move that systemd would refuse: the Service row says it can start
  once the file is fixed, and the interface row says the change is held) — first while Suricata is not running with rules and last after, with the
  read-only **Queue rules** saying whether each queue rule drops when Suricata stops. Both ban forms
  say which engine already holds the typed address (`blocks.ts`) and what the ban does to the access
  boundary, and send the acknowledgement only after showing it. Checked by
  `security-engines.spec.ts`.
- **Each area reads its own log in place.** SSH, Firewall and Intrusion read the file an operator
  would open first, each asked after with `GET /logs/source` rather than out of the whole log index,
  and fall back to the journal's reading of the same program, saying in the pane's facts whether the
  file is missing or outside `JD_LOG_ROOTS` (`host-logs.ts`, `log-section.tsx`). The day's counts
  from the log are one group of four on SSH and on fail2ban's view (`DayCounts`) and are Firewall's two
  reading lines, refused and rate-limited, each a press that opens the log narrowed to it.
  The client of a line takes the same address verbs as a peer anywhere else in the section, but the
  block only where the line is an attack a deny answers — a failed or invalid login, a strike or a
  ban, a rate-limited packet — never an accepted login, an `ignoreip` match or an allowed packet,
  which can be the operator's own; an outbound packet's address is this host's, and gets no verbs.
- **Logins** (0.9.22) opens on this server's identity line, then three views (`logins-panels.tsx`),
  each a `ReadingView` on the shared frame that scrolls in its own box:
  Sessions (`logins-sessions.tsx`: findings, then **Signed in now** with room for the full IPv4
  address and terminal beside **End**), History
  (`logins-history.tsx`) and Failed attempts (`logins-failed.tsx`, administrators only). The tables
  share `logins-table.tsx` (heading held to the top of the view, rows on hairlines, one height in
  every state, a list below `lg`). Below 54rem within **Signed in now**, sessions also switch
  to the list. The account, terminal, source and running command wrap beside or below **End**.
  On narrow screens administrators can open Failed attempts from the count and time window beside
  the view picker. That count is attempts. The tab counts distinct source addresses.
  End and Block are `logins-actions.tsx` (End by the
  leader's process, or by logind's id for a session whose leader has gone: `sessionEndPath`); the words, the
  findings and the day groups are `logins-reading.ts`. Addresses use the inline `Address`; the address
  lookups remain in `address-verbs.tsx`.
