# Features: Workspace

The route areas of sign-in, the boards, Remote Desktop, the dashboard's settings, the account, the
audit log, the assistant, Files, Local Git, Logs and the terminal: what each page is responsible for,
then, under **Implementation**, the files that own it and the specs that check it.

## `/hub/enter`

Where Just Hub opens this server with a sign-in ticket in the fragment (§9.5). Not a page of the
app: a document written by hand with its style and mark inline, on the sign-in page's dark ground,
whose one script takes the ticket out of the address first. It reads *Signing you in*, asks
*Continue through Just Hub?* with **Continue** and **Stay** when the browser is signed in as another
account, and the same without a name when it cannot tell who is (the session read answered neither
`200` nor `401`), sending `replace` only after **Continue**; on a refusal says *Could not sign you
in* with a sentence of its own for the refusal's code (`HUB_ENTER_REFUSALS`, naming **Sign in on
this server** rather than the API's "sign in here") and **Sign in on this server** (`/login`); it
never retries. The script accepts a local destination with one leading slash and no backslashes.
The standalone document scales with the reader’s type size, wraps long identities and gives
each action at least 44px of height, including the direct route back to sign-in.

**Implementation:** `app/hub/enter/route.ts`, `lib/hub-enter.ts` (unit-tested); checked by
`tests/browser/hub-signin.spec.ts`

## `/login`

One card on plain Ground (`bg-ground`, as Just Hub's sign-in): the form (password, TOTP
challenge, enrolment where the install requires it, recovery codes, a forced password change that
signs straight back in, and partial-session states) beside the product orbit from `lg` (on
`.auth-art`'s one soft pool of signal). On a phone the orbit is a strip. It disappears
below 16rem of available width or at heights up to 32rem, leaving room for **Continue**.
On a touch screen up to 32rem tall, Username and Password share a line when the form
has at least 28rem of space. When a touch keyboard reduces the visual viewport alone,
`fitSignIn` makes room to scroll the focused field and, where they fit together, the submit
action into view. It follows the active password or second-factor step and leaves pinch zoom alone.
The top and bottom insets stay clear of the phone controls. The spine names only
the steps the account has. *Forgot it?* gives the host's reset command. It sits beside the
password label. Below 16rem it moves under the field and the command wraps above **Copy command**.
*Forgot it?* follows the field and **Show password** in keyboard order. The two actions
have separate 44px touch targets. At an IP address the page
asks the operator to open the dashboard by host name to use a passkey. A Permissions-Policy that
blocks passkeys also gives a reason in place of the button. A signed-out browser
the shell sent here carries the page it asked for as `?next=` and goes back to it once signed in, so
a link from an alert still ends on its page the morning after the session expired;
`returnAfterSignIn` in `lib/sign-in-return.ts` rebuilds that address from checked parts (a plain
path whose first segment is a page behind the sign-in, `tab` anywhere, `source` on Logs, `system` on
the map, and `connect` on the hub's Connect door `/dashboard/hub?connect=<hub host>`). A project's
comparison keeps its validated environment, release pair and optional run. Its Logs page accepts
`view=requests` paired with one UTC `moment` to the second. Other keys are dropped so a `next=`
someone else wrote cannot prefill anything. Anything that fails a
check, a sign-out, and a session that ended under the reader (`?reason=session`) sign in to the
Overview as before

**Implementation:** `src/app/login/page.tsx`, `components/onboarding/product-orbit.tsx`, auth hooks,
shared logo/state/controls; [shell](../shell.md#signing-in); checked by
`tests/browser/sign-in.spec.ts`

## `/welcome`

The [first-run question](../shell.md#the-first-run-question) accepts the starting profile or any
selection of permitted extras in one step. It offers three suggestions on a phone and six on
wider screens. **Show more** reveals the rest and counts hidden custom selections. **Show fewer**
collapses the list without changing the choices. **Select all** switches to Full and becomes
**Use Essentials**.
New operators can review **Found on this server** and choose a starting page before saving.
Below 16rem both steps give the name and detail the full width under the mark and check.
Viewers and accounts returning through Account → Workspace keep the single question.
`components/onboarding/welcome-flow.tsx`, `components/onboarding/found-services.tsx` and
`lib/features.ts` drive the page. `lib/server-discovery.test.js` checks the inventory and
`tests/browser/onboarding.spec.ts` covers the review, partial reads, personal and server saves,
and the links into sections left out of the sidebar.

## `/excalidraw`

Routes: `/excalidraw`, `/excalidraw/[id]`

Workspace Excalidraw drawings (`/boards` redirects here). The header shows totals and *Saved on
this server*. Editors have one **New** command beside the title, a plus labelled *New drawing* on a
phone, even for an empty list. Each card shows the drawing's name, edit time and a preview of its
scene with the linked server items. An empty canvas invites editors to *Draw this server*.
The editor fills the window. A phone keeps the shell tabs while the editor and drawing load.
Only the loaded drawing mounts `WholeScreen` alongside its own Back button.
Below 32rem of usable width the header hides the Excalidraw mark,
shortens the command to **Add** and gives the save state the full line below the name and actions.
Back stays clear of the editable name. The header holds Back, the mark when it fits, the name and
the save state as a dot and its words, then Add server item as the one command (Reload while another tab's
change stops saving) and a menu holding Save now, Reload and Delete drawing; a failed save offers
Try again beside its words. The native welcome menu can scroll between the toolbars on a short
canvas. More tools stays at the end of a scrollable strip when the tools outgrow the drawing
(`board-touch.css`). The page names Excalidraw's menu trigger and takes the footer role off
its zoom strip (`board-menus.tsx`). The library offers no prop for either. When the drawing footer
is visible on a touch screen, zoom and undo controls reserve 44px. While something is
selected and the drawing can be edited, four Move buttons in Excalidraw's foot carry it a step a press,
for a pointer that cannot drag (`MoveBar`, made of Excalidraw's own arrows so bound text and arrows
follow). A drawing that is not there, or an address that is no drawing's, is an
empty state with Excalidraw's mark and Back to drawings. The editor embeds
Excalidraw and autosaves to server SQLite with a revision guard, or by merging once it has joined
the drawing's live room, where everyone with it open sees the others' changes, pointers and names as
they happen; images are stored apart from the scene; the insert panel adds live cards for the host,
deployment projects and saved databases, each reading its resource now; YouTube, Vimeo and Figma
embed; the shape library is kept on the server and packs from libraries.excalidraw.com are
downloaded by it; Describe a diagram writes Mermaid through the assistant's provider; the menu and
the empty canvas are the dashboard's

On a phone **Add server item** opens a full-screen picker in either orientation. The
canvas stays mounted. Back returns without adding a card. A wider desktop keeps the picker
beside the canvas. `boards-ui.spec.ts` covers rotation, focus return and the desktop column.

**Implementation:** `components/boards/`, `lib/board/boards.ts`, `lib/board/*.ts`,
`lib/drawing-preview.ts` and `tests/browser/boards-ui.spec.ts`. See the [drawing contract](../../boards.md).

## `/remote-desktop`

Routes: `/remote-desktop`, `/remote-desktop/new`, `/remote-desktop/[id]`

Workspace remote desktop. The overview opens on the computers' systems as their own marks with
guacd's version beside the name, the verdict (sessions open, or how many are ready) and a line of
facts (a tailnet that cannot carry a session first, in warning, then the tailnet and when the last
session ended), Add a computer as the one command and Check every computer again in
the menu after it. When there are no computers, Add a computer moves to the empty state.
There is no picture of a session's path: the
operator asked for the page without it on 11 Dec 2026, and what it drew is the cards' words and
the line's facts. Then the computers as cards you open (`computer-card.tsx`, `ChoiceRow` with no
arrow and no Connect button: a press on the card opens the screen in the computer's own mode): the
system's mark, the name over the ways in ("Remote Desktop", "Stream and Screen Sharing" once a Mac
is paired) and `account@address:port` in mono with what is not saved in warning, a state dot and
word over how long the session has run, when it was last used or when the tailnet last saw it, and
the round trip over its path; the menu holds the other way in (Open in Control, Open in Stream, or
Set up Stream), Edit and Remove. On a phone or in a card narrower than 32rem the round trip ends
the name’s line and the state sits below. Under 20rem the account warning or last contact gets
its own line, so it stays clear of the state at large text sizes. The section's head says how
many there are (how many are ready is the verdict's), or
*Not updating* once a later read fails. Beside the computers from `2xl`, and under them below it
(a column beside them any narrower cut a card's line short), the tailnet's desktops not added
yet as rows with **Add**. Below 16rem each name and address can wrap above a full-width
**Add** button. A server off the tailnet or without Tailscale shows the step to take instead.
With neither block, the computers take the width. An account that is
not an administrator is told so and asks nothing, here and at a session's or the add flow's address
(`remote-desktop/needs-admin.tsx`): the session's socket takes only `terminal`, but every read a
session makes is the administrator's. In Edit, **Forget it** clears the saved password on save
(sessions then ask for it). **Keep it** cancels that choice before saving. Each has its own
44px touch target. Edit refuses an empty name or address. A server without the engine opens on its install,
run as a job.
An engine that is stopped, removed, shadowed by another container or unread is the missing-thing
screen as a block with its step (Start, Install, Open Containers, Check again), and Docker not
answering is Docker's own screen there, never the client's sentence.
The add flow offers the tailnet's desktops and **Enter address**. The name follows the address
until edited. **Back** returns to the list and reopening the address form keeps the draft. Changing
the address clears the username, domain and password. Picking a different computer starts a fresh
sign-in. The flow shows where to turn on Remote Desktop or Screen Sharing for that system, watches
the port until it answers, then saves the sign-in.
`remote-desktop/instructions.tsx` supplies the ordered steps for adding a computer,
setting up Sunshine, pairing and recovering the stream.

A session uses the terminal's workspace with the live screen between the computers and the
session tools. Only the visible session with its own **Back to the computers** link mounts
`WholeScreen`. A phone keeps the shell tabs while the computers load, when the read fails or the
account lacks access. A session held in the background leaves the current page's navigation alone.
The top bar toggles the computers and shows the computer, mode and round trip,
key combinations, fullscreen, keyboard and Disconnect. The session tools show latency only
once the session is live and a measurement is available, as a state: a dot toned by how it will feel
and the figure. What carries the stream is plain text beside its codec. Below 28rem of screen pane width the
name and state stack. Below 18rem the commands can wrap under the computer name. This keeps Disconnect in reach when a phone uses
enlarged text. In the session tools, **How the screen
is drawn** offers Control through guacd (labelled *Remote Desktop*, *Screen Sharing* or *VNC*)
and **Stream** through Sunshine (`?mode=stream`). The mode, RDP picture density and Stream
quality use single-choice `ChoiceGrid`s with arrow-key navigation. Each mode describes the
server's path to the computer in words. Control offers the clipboard both ways and key
combinations. RDP also offers transfers through the Just Dashboard drive. Stream offers pointer
controls and pairing. Both have the keyboard.

The screen shows a wait message until the bridge displays a picture. After 30 seconds the
reader can switch to Control there. A failed initial stream read offers **Try again**. Setup
also offers Control above the instructions.

Stream installs its bridge as a job, says how Sunshine is turned on
for that system while it watches port 47989, pairs and shows the PIN (held over the Control screen
while it is typed into Sunshine there), then frames the bridge's stream page in a frame of the
computer's screen's own shape (read off the black padding Sunshine adds round it in the 16:9 stream
and remembered per computer), with the padding drawn past the frame's edges rather than shown and
the stream never loaded again for a new shape, with the quality (Light, Smooth, Sharp, Max at
1440p120 and 80 Mb/s) and unpairing in the tools and the transport on its route (WebRTC on the
tailnet, else the WebSocket); a paired computer's card names Stream among its ways in. Below `lg` a
session is one pane at a time over the shared bar (Screen, Tools, Computers). While connecting,
Screen names the computer and Tools holds the route details. Both Control and Stream show the
session readings in a single `DetailList` with the values aligned at the end of each row. Long
values wrap within the pane. The screen keeps its connection and
size while another pane is up. From `lg` the computers can occupy a rail when the workspace
has 40rem. From `xl` the tools can also dock when the workspace has 60rem. Otherwise a
sheet keeps the computer name and Disconnect alongside the session tools. On touch screens the return link and each computer in
the rail have a 44px target. The shell keeps sessions connected while another page is open.
The session dock groups the computer's name, connection and round trip into one return link.
Disconnect has a separate target. Below `xl` on a short touch screen or while a floating bar
is open, use the session button beside Search to reach those controls. The rail's Remote Desktop opens the last
session. The stream hides this computer's pointer over the picture unless asked. Fullscreen
locks the keyboard so Alt+Tab and the Windows key reach the computer.

**Implementation:** `components/remote-desktop/`, `lib/remote-desktop.ts`; [Remote Desktop
contract](../../backend/remote-desktop.md) and `tests/browser/remote-desktop.spec.ts`.

## `/dashboard`

The panel's own version: one identity line laid out as a project's header (the mark and the
installed version with the check's verdict beside it, the GitHub repository and branch it follows
and how far behind it is as the facts, *Check now* and a blue *Update to …* at the far end),
what the update needs said first as a line each under it (that it wants something done by hand, with
*Read the notes* going to that release's own note; that the checkout carries uncommitted edits the
update keeps, with *Show* listing them), the current or last upgrade, and the release
history as a searchable timeline. A build between releases shows its commit after the version.
Below 16rem of header width the commit can take its own line and the product name remains
available to screen readers. *Show* opens **Local changes** on a full screen on a phone
and in a popover at a desk. Below `sm`, the install directory appears alongside the
changed paths. From `sm` it stays in the notice. Upgrade progress includes the pre-update
database copy path or the reason the copy failed. A successful upgrade can still carry that warning.
The building phase covers both pulling verified images and compiling locally. The sidebar and
Version page describe this as image preparation until the restart.
The sidebar entry is "Settings" — inside a product called
Dashboard, an entry called Dashboard said nothing — and this page is its "Version". It is also where
the sidebar's update notice leads: *View patch notes*, *View progress*, *See what's new* and *See
what went wrong* all open this page. *Update to …* here and *Update now* on other pages open
the same dialog. It shows both versions, the restart, any manual steps for each release and
whether a fork installs an untagged branch head. *Not now* and the blue *Update* follow. When there is less than 16rem for a release note, the kind goes
above its text so the change can use the full line.

**Implementation:** `components/update/` (`release-timeline.tsx`, `update-progress.tsx`,
`update-notice.tsx`, `update-dialog.tsx`, `update-art.tsx`), `lib/release-kinds.ts` (unit-tested),
`components/run-transcript.tsx`, self-update provider; checked by
`tests/browser/dashboard-ui.spec.ts`

## `/dashboard/operations`

Dashboard settings → Operations collects the jobs this account can read, active and recent deployment runs,
the last local run of each backup job and the dashboard's last update. Administrators also see the
last configuration run. On a phone the header keeps Refresh as an icon, as on Recovery.
Opening a job focuses its output, reads the bounded transcript by id and follows it while active.
The transcript wraps long lines inside its own scroll area. Closing returns to the operation.
Deployment and backup links name the specific run. Maintenance links open Version or Configuration.

The page reads the existing APIs independently and keeps their retention limits. A failed read marks
the results partial. A hidden Deployments or Backups section makes no request. Active work comes first.
Search and the outcome chips appear once there are operations to filter. Cancelled and superseded
work falls under Finished and rollbacks under Failed. A search with no matches offers **Clear
filters**. This page does not start or replay operations. Here and on a stack, a fresh
jobs list can finish an open console when the socket is unavailable. The console re-reads the
job by id for the final transcript. A missing list item alone cannot dismiss it, but a confirmed
404 frees the selection so a subsequent job can be followed.

**Implementation:** `src/app/(dashboard)/dashboard/operations/page.tsx`,
`components/operations/model.ts`, `components/job-console.tsx`. Covered by
`components/operations/model.test.js` and `tests/browser/operations.spec.ts`.

## `/dashboard/recovery`

Dashboard settings → Recovery is an administrator's checklist. Other accounts never request the inventory.
It combines `/backups/resources`, the public status at `/backups/key`, the shared update
report, `/dashboard/health` and the host's `/system/alerts`. It orders health recommendations by
urgency, keeping muted firing subjects visible and ignoring disabled, pending and quiet ones.
Enabled rules without a reading are Unknown. Any retained firing subjects are labelled as last
known. A failed refresh labels the retained answers. With *Partial results* the header counts
unknown checklist and health entries, or unavailable sources if no entry is marked Unknown.
It still counts any Urgent and Review entries. Only a complete read can say none need attention.
**Recovery checklist** links directly to Backups. Each check keeps its evidence beside the
title and status in a wide list and under them on a phone. Titles and evidence wrap. Status stays on the far right in both layouts.

Coverage excludes externally managed volumes and distinguishes a current scheduled archive from a
matching restore check. Count distinct current archive runs across all the jobs for each resource.
A failed restore on an enabled job remains urgent even beside a verified copy. The remote check requires a current scheduled dashboard archive whose
manifest matches the job's remote destination. An unconfirmed account or SFTP key is Unknown.
Key export records an event. Neither proves that a copy will be available elsewhere. The page
never reads private keys, starts a restore or changes a schedule. Its links go to the job, run,
coverage, key, health report, host alerts or Version page where the operator can act. The Coverage
and Backup key links use the [shell's section navigation](../shell.md#links-to-a-section).
The Backup key link waits for the first results or errors for Jobs, Coverage and the key. Both
lists can move the heading as they load. Docker icons fill existing space and never delay the jump.
Encrypted archives keep the key panel visible even when the local key is missing.

**Implementation:** `src/app/(dashboard)/dashboard/recovery/page.tsx`,
`components/recovery/checklist.ts`, its unit tests and `tests/browser/recovery-checklist.spec.ts`.

## `/dashboard/features`

The account can choose Essentials, Full or individual optional sections, show all tabs and
reach the detailed Workspace editor. The header records the scope, preset and count of
optional pages. Scope and **Starting point** share a line where space allows. **Compare
starting points** explains the presets. On narrow phones the shared `Segments` control
reserves room for each label and wraps the scope choices if needed. One list groups the switches. The help beside the
section heading explains what hiding a feature keeps available.
A local administrator can set defaults for new accounts,
control background file indexing and open package searches for optional host tools. The scope
picker labels **My workspace** when available. Other accounts see that label as the section title.
The scope stays fixed while the form holds edits. Opening another page through a link or
Search asks before discarding them, including the link to the detailed Workspace editor.
If the defaults changed during editing, Save reads them again, applies only the switches
edited here to the newer values and asks for review before writing. A change to whether
indexing is available requires reopening Features. The read and save are separate requests.
The [installer guide](../../../guides/install.md#choose-a-setup) describes the choices.

## `/dashboard/migration`

**Dashboard settings → Server migration** is also a first-run destination. The rail requires
`service.control`, and the guide checks that and `read` before mounting discovery. It makes no
writes. Docker and Compose, Databases and Proxy & TLS still own changes and their capability
checks. It never creates a deployment from a running service.

**Implementation.** `components/migration/guide.tsx` uses the flow register. `?step=` moves through
selection, recovery review, management and verification. The tab remembers one account's selection
(kind, simple identifier and recovery acknowledgment) with `useSessionState`. Other identifiers,
including paths, use `useMemoryState`. The guide resolves links from the current inventory only.
Complex database keys open Found without a key in the URL. The operator picks the instance again.
`hooks/use-server-discovery.ts` adds the site list in migration mode.
`components/migration/plan.ts` joins the filtered inventory to port bindings, Compose availability,
database actions and saved connection IDs, and site ownership. It checks listener addresses for
explicit binds and loopback upstreams. An incomplete database scan warns across the inventory but
blocks only instances that rely on that collector. **Scan incomplete** names the unread sources
and the header offers one **Try again**, even if no services could be read. Only a complete scan can report
*No existing services found*. Recheck and retry mount fresh reads
and clear manual confirmation. Verification requires the selected resource, the relevant readings
and the operator's check. A finished review clears the selection and does not record a server
migration. Checked by `components/migration/plan.test.js` and `tests/browser/server-migration.spec.ts`.

## `/dashboard/configuration`

The panel's own settings. The **Configuration** identity line shows the current state, the
address the dashboard answers at and the installation's details. Its menu offers Restart
and Rebuild with the Compose command and the impact of each action. The settings use a
single column up to 48rem wide. A manual installation explains how to change `.env` over SSH.
Pending work and the latest restart outcome come before the settings. A dated line records a
successful restart and offers Dismiss. When settings are pending the headline identifies the
last successful apply, rebuild or restart. Timing, stages and transcript open together. Caveats
and a changed address remain in view. A running or failed restart keeps stages and output
open. **Open current address** leads to the running endpoint while the draft previews the new one.
On a touch screen the link and the preview keep the same 44px row, clear of the Address field’s help.

**Stack** precedes the danger zone and follows the request through the browser, tailnet,
loopback or other network, Caddy and the Next.js and Go processes with their ports and states.
Below 16rem, Stack values move below their labels. The pending configuration warning
wraps, and the last restart can put Dismiss on a separate line.
The settings follow the same sections as a project's settings
(`components/settings/settings-column.tsx` around `SettingSection`): Certificate (three cards with their
products' logos; picking one carries the address, listening interface and allowlist with it, filled
from the machine's own tailnet identity), Address, Access, Sessions, Features. Each head carries
what the section currently is and *Edited* while it holds an unapplied change; no sentence stands
under a field or a switch, the reason is behind the ⓘ beside its name, and a switch is one full-width
line. What `.env` holds that the running stack does not is the strip at the column's head
(`PendingStrip`). A single change shows the old and new values inline before **Restart**. On a
phone **What differs** opens the list when several changes are pending. The allowlist shows networks as
Tailscale, this server, local or public, with add and remove (the only loopback entry cannot be
removed); session durations are read back in words in the section's head and a value that is not a
duration is flagged. An edit raises the settings pages' floating bar, which names the sections the
edits are in and whose command is *Apply and restart*: it opens the same confirmation, listing every
change old to new, and sends the same request. Then the [usage count](../../backend/usage-ping.md) as a
section of its own that says it applies at once, with no Apply or restart: its switch, the report as
exact bytes, any failure, a link to the totals and the pointer to Dashboard settings → Connect.
While the usage choice is saving, the switch keeps keyboard focus and ignores further presses
until the request succeeds or fails. Last, a Danger
zone in the danger rule with Uninstall. Its dialog starts on Cancel and asks whether the deployments and data are kept
for a reinstall or wiped — what each removes and leaves is read off the server, a wipe asks for the
host name and whether the backups go too — and whose run takes the top of the page, hiding the stack
and settings, until the dashboard stops and the record says what is left to do. Apply takes a
session this server opened: a session Just Hub opened is answered `403 hub_session_not_allowed`,
read as *Sign in on this server itself to do this* (`HUB_SESSION_REFUSED`), and an API key `403
session_required`

**Implementation:** `components/config/request-path.tsx`, `components/config/allowlist.tsx`,
`components/config/restart-progress.tsx`, `components/config/uninstall.tsx`,
`components/config/usage-ping.tsx`, `components/settings/settings-column.tsx`,
`components/run-transcript.tsx`, `components/run-phases.tsx`, `hooks/use-self-config.tsx`,
`hooks/use-self-uninstall.tsx`, `lib/uninstall.ts` (`system.admin` only)

## `/dashboard/link`

Dashboard settings → Connect: linking this server to a site account. The sidebar names what the page does
rather than the site's domain, under the `Link` glyph (it wore Version's cloud). An identity line
first, laid out as the Hub's — the site's J on a 40px tile, the site as its name and a link to it,
the link's state beside the name (said once, not again among the facts), who the server is linked
to, at which scope and when and by whom (or its own key fingerprint while it is not), and once
linked **Sync now** at its far end with **Unlink** in the identity’s action menu.
Both pages use `LinkSync` for the pending button and request errors. Each page still
interprets its own reply, so the site reports its heartbeat and the hub reports delivery.
The two Activity sections share their marks
(`account-link/marks.tsx`: `commandMark`, `COMMAND_STATUS`, `ACTIVITY_ROW`); the keys, the policy
and the shared fields are `DetailList`s. What this server reads is said in words under *What this
server shares* (or *will send*); a picture of it wired to the site stood under the line until
14 Dec 2026 (issue #721). Then one section at a time with 64px between heads,
the deploy settings rhythm. Not linked: **Choose what the site can do**, three `ChoiceCard` scopes
each with a mark of what it touches (an eye in its lane hue, Docker, the J) and a wrapping
description of what the site may then do, Observe chosen, then **Link this server** at `size="lg"` with `sudo
./scripts/manage.sh link` beside it; then **What this server will send** at the chosen scope, one
thing to a line with its mark (the names Operate adds arrive as a line of their own), and **Never
sent** as a list. A request waiting for approval shows the code large and copyable inside a
`BorderBeam`, the minutes left over a `Meter` draining across the request's fifteen minutes,
**Approve on just-dashboard.com** (a new tab, `noopener noreferrer`) and **Cancel**, and the page
asks every five seconds so approving in the other tab flips it to linked. Linked: **Activity** — the
heartbeat and the last command as rows with their `Status` at the far end (the command in words,
drawn as what it acted on), the last failed exchange as a warning above them; the scope as the same
cards with an explicit **Change to …** command (a pick is not applied until it is pressed); what was
actually sent read back from the last heartbeat in the groups it was sent in, each group headed by
its product's mark and set in columns so a short group sits under the one above it, each list of
records (containers, stacks, alerts firing, backup jobs) a line per record led by its name with the
rest truncated, folded after five behind **Show all**; the automatic-update policy as a read-only
mirror of what the site set beside this server's key and the pinned site keys. No stat tile anywhere
(§15 pass 2 dropped as `/git` drops it; the page's doc comment names where each figure went). Unlink
asks first. A link request that ended without a link is said once, and dismissing it is remembered
for the tab. With `JD_ACCOUNT_LINK=false` the site name is plain text, the state reads *Turned off*
and the notice gives the `.env` change and restart steps. No link controls appear.
The last section is **just-dashboard.com address** (named after the zone `GET
/dashboard/link/domain` reports; [app domains](../../backend/app-domains.md)), one state at a time:
not linked, a sentence on what it is and that the link above comes first; linked but not offered,
the site's reason; site unreachable, a warning with the reason; ready, a **Handle** field whose four
rules (`lib/app-domain.ts`, the protocol's section 3) are `FieldCheck`s lit while typing, a live
preview `app.<handle>.<zone>` with the zone from the answer, one line that claiming publishes this
server's IP address in public DNS, then **Claim**; held, a ruled `DetailList` of the address, the app
names, the address it points at and the wildcard certificate's `Status` with **Issue** or **Renew**
(issuing polls every three seconds until it settles), the *New deployments get this address* switch,
which applies at once, **Used by** as rows leading to each deployment's Domains settings, and
**Release** on the title line, destructive, confirmed, and off while anything uses the address
(the line under the rows says why). Suspended and detached are a notice with the reason, what it
means and the deployments it leaves without a name; detached offers the claim again with the old
handle. Every refusal (protocol section 5, plus `domain_in_use`, `session_required`, `not_linked`)
is a sentence from `refusalWords`, `address_mismatch` naming the address the site saw. Connect
reads the address afresh on entry and again when a change in this tab or another may affect it.
The claim form keeps the handle through a pending request and a refusal. **Unlink** checks
current usage before enabling confirmation and lists the names that would stop resolving. If
the list changes while the question is open, the operator must acknowledge the new list.
A failed check offers **Check again** and keeps the server linked. A backend without
the route (404) draws no section at all. `JD_APP_DOMAINS=false` is one line naming the switch.
An address the account chose when it approved the link (`offer`, claimed by the server itself;
[app domains](../../backend/app-domains.md)) is one line led by a live dot, *Claiming
acme.just-dashboard.com, the address chosen when this server's link was approved…*, while the page
asks every three seconds until it is held; a failed automatic claim is the backend's sentence in a
notice over the claim form, filled in with the offered handle. While app domains are on, the link
card before linking (choosing and waiting) ends with one line: when you approve the link on the
site, you can give this server an address for its apps there.
Configuration carries one line pointing here.

The account and Hub pages share `LinkTile` (the regular J on a sunken 40px square) and
`MarkTile` (small for activity, medium for scope choices, with product logos at the matching size).
`approval.tsx` lays out the code, expiry and actions for a pending request. Each page supplies the
peer facts, approval address, copy and cancel actions, and its own guidance. It owns polling
and the link’s lifetime. The disabled notice names the corresponding configuration key and
explains what happens to an existing link. On a connected server **Now** and **Proposed** keep
the saved scope distinct from an edit until it is applied.

**Implementation:** `app/(dashboard)/dashboard/link/page.tsx`, `components/account-link/`
(`link-panel.tsx`,
`status-panel.tsx`, `scope-cards.tsx`, `shared-fields.tsx`, `marks.tsx`, `policy.tsx`,
`app-domain-section.tsx`), `hooks/use-account-link.ts`, `hooks/use-app-domain.ts`,
`lib/app-domain.ts` (unit-tested), `tests/browser/app-domain-link.spec.ts`, `hooks/use-now.ts`, `lib/account-link.ts` (unit-tested; the scope
wording is the contract's table, the command kinds' words are `commandWords`); checked by
`tests/browser/account-link.spec.ts` (`system.admin` only)

## `/dashboard/hub`

Dashboard settings → Hub: this server's link to a Just Hub ([protocol](../../backend/hub-link-protocol.md) §8).
On a linked server every account can reach Hub in the rail’s Connections group or find it in the
palette by Hub or My sign-in. Before linking, administrators can find it in search, and the hub's
Connect button opens it as `/dashboard/hub?connect=<hub host>`.
Connect's page pointed at the hub, in the same reading register: an identity line (the hub's address
as a link, as text while the link is idle, its name said as the hub's, *Just Hub (<name>)*, the
scope, how many servers it holds once the hub has answered a report, when and by whom it was
connected — or this server's fingerprint while it is not — the link's state beside the name, said
there and nowhere else on the line, and at its far end, once connected, **Sync now** and
**Disconnect** in the identity’s action menu). Connected, the identity shows administrators how many of the available permissions
are on. The views below it use `?tab=`.

Before connection, **Connect this server to Just Hub at <host>** fills the address from `?connect=`
(kept through a sign-in when the hub's new tab is signed out) only when it is a bare host or, with
`JD_HUB_LINK_TEST_ORIGIN` set, that exact origin or its host (`connectTarget`; anything else fills
nothing), a notice that the address came from a link, under the field whose machine it is (`GET
/dashboard/hub/check` as it is typed or filled: *The hub's machine: hub.…, a machine of <owner>*, or
*tagged …*, *not checked*, the test origin, or the rule's refusal as a sentence, said there once:
while the check refuses the address — a look-alike name off this tailnet — Connect stays disabled
and the terminal's command is not offered), the three scope cards with `maintain` chosen when the
address is typed and none chosen after a `?connect=` link (Connect stays disabled until one is, and
**What this server will send** appears once it is, with what only a hub is sent after Connect's own items:
package updates, sign-in counts and opt-in sign-in grants at every scope, certificate names, fixable
image-scan findings and optional backup partner and app inventories from `operate` up, optional SSH
usernames and key fingerprints at `maintain`, `sharedItems(scope, "hub")`, [protocol](../../backend/hub-link-protocol.md) §5.4), **Connect** and `sudo ./scripts/manage.sh hub
connect <url>` beside it, and one line on turning key expiry off with its link to the Tailscale
admin console; nothing is sent to the hub until Connect is pressed. No sentence stands under the
field or the cards. The ⓘ controls explain address requirements, separate permissions for SSH key
management and Hub sign-in, and key expiry. Connect's own refusal is *Could not connect* with the
backend's reason as a sentence; a hub that gave it no answer (`502 hub_unreachable`) is said as the
Activity section says a failed exchange, *Could not reach <host>: the connection was refused.*, with
Go's words behind *What this server said* (`exchangeFailure`). Waiting: the code inside a
`BorderBeam` to type into the hub (which never shows it), this server's fingerprint beside it (the
hub's approval screen shows it), the hub's machine (*not checked yet* when Tailscale could not be
asked, and at the test origin that none is checked), the minutes left over a `Meter`, **Approve in
Just Hub** (the request's `approveUrl`, a new tab) and **Cancel**; the page asks every three
seconds, so approving in the hub flips it and refreshes the session, which turns the shell
hub-aware. Approved, before the first report has gone, the backend answers `reachable: false` with
no `lastHeartbeatAt`; for an administrator with no `admin.link.lastError` that is the report being
due, not the hub out of reach (`firstReportDue`), so the line reads *Connected, first report due*,
the report *Not yet*, the server count is left out and
the switcher shows no amber dot, and the page and the shell keep asking every three seconds until
the report has gone; without `admin` nothing tells the two apart and the link reads as unreachable.
On a connected server, **Activity** opens by default. It shows the report and the last command the hub ran here, asked by whom, with a
link to every `hub.command.*` entry in the audit log; a failed last exchange as a sentence, *Could
not reach <host>: the connection was refused.* for a request that got no answer, with Go's own words
behind *What this server recorded*, `exchangeFailure`, and **Sync now** says *Report not sent to
<host>* with the same sentence. The view also holds **From Just Hub** (`#notices`, every notice the hub carries, each
headed *Just Hub (<name>) says*, its link naming its host). For administrators,
**Permissions** (`?tab=permissions`) holds the scope, individual permissions and local script
approvals where allowed. Changing views preserves the draft scope and pending permission updates
for the current link. The script panel opens only on the authorized Permissions view.
**Shared data** (`?tab=shared`) shows the last report and lets the reader copy an endpoint. Sign-in grants name the Dashboard user ID,
username and chosen Hub user. SSH entries show Linux usernames and public key fingerprints, with
wrapping so touch readers can inspect them. The view also shows the automatic-update policy beside
this server's key and the pinned hub keys, with the line to compare
the hub key's fingerprint with the hub's Settings page and the pinned machine
(`admin.link.hubMachine`). Disconnect asks first and says the key is kept; afterwards it says
whether the hub was told (`DELETE /dashboard/hub`'s `hubNotified`): *Disconnected from <host>*, or
*Disconnected here* and that the hub could not be told and still lists this server until it is
removed there. An idle link — one this server stopped using because the hub's address fails the URL
rule now or another machine answers at its name, `idle` on the status (`isIdle`), its reason read
back from `admin.link.lastError` by `idleReason` — reads *Idle* in red at the identity line's far
end, says why in a danger notice at the top (*The link is idle*, the reason, and that nothing is
sent or run until a disconnect and a new connect), shows the report as *Not sent*, offers no **Sync now**, and its Disconnect says the hub is not told;
without `system.admin` it reads *Idle* with no reason. While it is idle nothing on the page or in
the shell links to the hub's address, which may now answer on a machine this server refused: notices
keep their words and lose their links. A request that ended without a link, or a link the hub
removed (*Removed in Just Hub*, §8.9), is said once, a failed one with its reason as a sentence
(*The hub's machine changed: …* when another machine answered at the hub's name before the approval
was collected). With `JD_HUB_LINK=false` the state reads *Turned off*. One notice explains that
the server will not contact a hub, any stored link stays idle and changing the switch requires a
restart. `JD_HUB_LINK_TEST_ORIGIN` is a warning banner. Without `system.admin` the status has no `admin` part
and the page shows the hub, the scope and the notices without administrative controls. Connected,
every account finds **Sign in from Just Hub** in **My sign-in** (`?tab=signin`) (§9): off on this server (it names `JD_HUB_SIGNIN=true`), not
offered by the hub, or the account's own choice — what it costs said in full first (whoever takes
over the hub could open a session as this account; the Files page reads every file it reaches, and
with file changes or the terminal such a session is as good as root; what the dashboard's own forms
refuse it; that ending it does not undo what was done), then the hub user (shown when the hub offers
one, chosen when it offers several), the password and, with an authenticator, the code, and **Let
Just Hub sign me in**, a grey button; once chosen, the hub user and since which day, and **Stop
letting Just Hub sign me in**. Leaving My sign-in clears the password and authenticator code.
A pending request and any refusal stay with this account and link across tab changes.
The hub is named there as everywhere else on the page, *Just Hub
(<name>)*. On an idle link, for every account (`isIdle`), it offers no form and says sign-in is
paused until a disconnect, keeping **Stop letting Just Hub sign me in**. An administrator also sees
every account's choice as rows with **Remove**, which asks first. A `403 hub_session_not_allowed`
anywhere reads *Sign in on this server itself to do this* (`HUB_SESSION_REFUSED`, `lib/api.ts`)

**What the hub may do here** uses `capabilities-panel.tsx` to render each capability in
`admin.link.capabilities` as a switch with the server's label and explanation. The public site check
uses `PUT /dashboard/hub/capabilities/{name}` with `site.check`. It starts off and the command
also needs the `operate` or `maintain` scope ([protocol](../../backend/hub-link-protocol.md) §7.11).
The same route and scopes apply to `logs.drain`. Its explanation says that turning the switch off
leaves [the managed drain](../../deployments/log-drains.md#the-linked-hubs-drain) running.
The scope preview lists log drain status from `operate` up. The hub's *Never sent in the heartbeat*
list excludes log records from that report. The drain sends records in separate requests.

Only `admin.link.canManageScripts` lets the original administrator control `script.run`. On a live
Maintain link with that switch on, `components/hub-link/scripts-panel.tsx` fetches the local definitions
separately. Review shows the source, full digest, Hub, identity and limits. Save and Approve require
separate visits. A write or refusal refreshes the list. The link ID and revision travel with each change.
Revoke removes the pin and keeps the file. The source stays out of shared status and heartbeat data.

**Implementation:** `app/(dashboard)/dashboard/hub/page.tsx`, `components/hub-link/`
(`connect-panel.tsx`, `status-panel.tsx`, `sign-in-panel.tsx`), Connect's
`scope-cards.tsx`, `shared-fields.tsx`, `policy.tsx` and `Keys`, `hooks/use-hub-link.tsx`
(`useHubLink`), `lib/hub-link.ts` (unit-tested); checked by `tests/browser/hub-link.spec.ts` and,
for sign-in, `tests/browser/hub-signin.spec.ts`

## `/account`

Routes: `/account`, `/account/security`, `/account/sessions`, `/account/keys`, `/account/workspace`,
`/account/users`

Open the account pages from the footer menu or command palette. Inside Account, the rail
lists the same destinations. **Dashboard users** requires `system.admin`.

Profile, Workspace and the password form in Security use the
[page guard](../components/forms.md) while the save bar holds edits. The password form
counts a new password or its confirmation. Typing just the current password leaves the
bar closed. Only the destination goes to the guard. Passwords stay in the form.

**Workspace** lets the operator revisit the first-run choices. It starts with
the number of visible sections and active purposes. *Ask me again* opens `/welcome`.
Purpose cards toggle groups of sections. **Route the network** is experimental.
On a phone the sliders open *Ask me again*. Each card keeps its first logo, affected sections
and selection tick. At large text sizes the words wrap below the logo and tick. A switch
for each section follows in rail order. One floating Save bar commits the draft.
The lists, chips and verdicts share the readings in `components/account/access.ts`.

**Profile** identifies the account by picture, @username, role and two-factor status.
The role moves below the username when they no longer fit together. On narrow lines the
role uses sentence case so the full label stays visible at larger text sizes.
`IdentityHeader` also shows when the user joined and last signed in, their browser and
network, and for administrators a link to Dashboard users. The display name supplies the
page context and is editable in **Profile**. The section header offers the picture controls.
When a name changes, a preview below the fields shows how the picture, display name and username
will appear in the rail and the audit log. The browser crops and shrinks the picture before upload. The two names share a draft, an *Edited* marker
and the floating save bar. The help beside each explains where it is used.

**Signed in** (`signed-in.tsx`) shows counts and direct links to **All sessions** and **All
keys**. Expanding the summary previews up to four sessions and four usable keys belonging
to the account. Sessions identify the client and the network. Keys show the role and last use.
**What this account can do** (`role-ladder.tsx`) marks the current role and shows what
each role adds. Each permission keeps its product marks, short name and explanation. A lock marks
powers the signed-in account lacks.

Security: an identity line as its siblings open on (a shield, the second
factor as its state, then *required on this install* while it is off and required, the passkeys and
the sessions as facts), then one centred
column of four sections (a picture of what a sign-in passes stood over them until 14 Dec 2026;
what it said is the two-factor section's facts), each a title, one line of facts and its verbs — two-factor (*on · code after
password or passkey · optional on this install*; enrol with the grouped secret, copy and
open-in-authenticator, recovery codes shown once with copy-all, regenerate after the current
password, turn off, why behind the ⓘ beside the verbs), then passkeys (`passkeys.tsx`: each a row
with when it was added and last signed in, whether it is synced, and the name it signs in at when
that is not the one open; Add a passkey on the title line asks for the password and, with an
authenticator, its code before the browser's prompt; rename and remove from each row's menu; at an
IP address, or where the page's Permissions-Policy forbids passkeys, the reason instead of the
button), then password (three empty fields sharing a row where there is room, the server's rule lit as it is met, `lib/password.ts`;
typing a new one raises the floating bar, whose command is *Change password* and whose line says
what is still missing; the current password alone does not raise it), then where the account is
signed in, each session a row drawn as its client with its network and what let it in, with the
way to Sessions on its title line. Sessions: this device as an identity line; every other session as a row drawn as its
browser with its system in the tile's corner, the network its address is on (`lib/clients.ts`),
the sign-in method and when it was last seen. A pending second factor stays visible beside the
method on every screen. Below 48rem of panel width the network and activity take a full
line under the session name and action. **Other sessions** shows a count and **Sign out
other sessions** only when there are others. Each can also be signed out individually.
With enlarged type, the controls for signing out and replacing recovery codes can move below
their descriptions.

While enrolment is required, the two-factor section explains how to finish signing in. A password
alone is described as enough only where enrolment is optional and no code is set up.
Turning off two-factor or replacing recovery codes opens a separate current-password prompt
with the consequence attached to the field. Cancel clears that password and returns focus to
the command. A new set of codes receives focus for copying. Adding a passkey starts at its name,
and renaming it opens a prompt with the sign-in site and a 64-character limit.

The profile picture, recovery code and API key help controls reserve their own touch targets
beside Upload, Turn off and Copy.

The **API keys** header shows expiry before the role counts. **In use** counts usable keys and,
when filtered, how many match. **New key** is in the header or, for the first key, in the empty
state. On phones the **In use** and **Accounts** headings hold the same **Filters** menu
for their respective choices. On **API keys**, administrators can use **Yours** beside
**Filters** to narrow any selection to their own keys. Search and sort sit below the heading.
The title uses a key between code brackets. It stays in place when a read fails.
The header says **Unavailable** until the next read. Usable keys share the account
card layout. The key's commands live under **⋯**.
Each filter shows a count and stays visible while selected or while it has matches.
Revoked and expired keys use the same cards in a collapsed history. The name leads
and can wrap in the compact layout. The prefix stays visible. From 36rem of card width, the creation date follows
the prefix and deploy keys show which deployments they reach. The next two columns
pair the owner with last use and the key's scope with expiry. Below 48rem of panel width these pairs move
to full-width lines. Below 16rem of card width the prefix, owner, scope and expiry each have
their own line so larger type fits. **You** marks the signed-in owner. The example request is formatted as a command.
The create dialog groups its role options and shows the key's mark beside its name. The list has search over name, prefix, role and owner, an
administrator's Yours filter, newest/last-used/expiry/name order, and chips for use older than 30
days or no expiry. The shared verb menu distinguishes Revoke from Delete record (an administrator's
inactive-only deletion, audited separately); Replace key is offered only for the signed-in owner's
keys, opens the create form prefilled at an equal or narrower role capped by the current account
role (an MCP key, drawn through an *MCP only* door, is replaced with the same databases and the same
reach over the deployments, its chosen deployments and generated tools included; a deploy key with
the same deployments), and keeps the previous key working until explicitly revoked after the new
secret is copied into the tool. An administrator's create dialog also offers the kind as two radio options,
*API key* and *Deploy key*: a deploy key takes every deployment or a checklist of the fleet, says in
two short lists what it can and can never do, and after minting shows the `jd login` line, the jd
download and a link to the deployment API's OpenAPI description (`/api/v1/deploy/openapi.json`, for
generating a client, opened in a new tab so the secret stays on screen).
`components/account/deploy-keys.ts` describes deployment reach and has unit tests. The API and MCP key
dialogs share the **Expires** choices through `Segments` and `EXPIRY` in `account/api-keys.tsx`.
The default is 90 days. A fixed term, starting at seven days, previews its expiry date.
The secret dialog stays mounted through the first-key refresh. While creation is pending,
links, Search and supported Back and Forward moves cannot leave the page. The dialog focuses
**Copy key** when the key arrives. Until the operator chooses **I have saved it**, trying to
leave, pressing Escape or using the close button or backdrop asks in the footer whether to
lose the only copy (`useDiscardGuard`). **Go back** keeps the value and the command.
**Close** clears them, leaving the previous key alone. **Revoke previous key** has its own
confirmation. After revocation the new key stays visible and **Copy key** regains focus.
Closing returns to **New key** if the original command has gone away. Key and user forms
keep refusals in the dialog alongside the draft and offer Cancel. With no keys the empty
state says what one is for.

**Dashboard users** puts **New user** on the title line. The first fact flags missing enrollment
or password-only access according to policy. The warning highlights administrators if any
lack an authenticator. Press it to see all enabled accounts without one.
With enlarged text, the warning keeps the count, role and two-factor status on one line.
The button's accessible name also states the full warning. Counts and
the last sign-in follow as space allows. Accounts open in the editor from a card with their face,
name and menu. Below 64rem of panel width, two-factor status and recent sign-in share a line. The role picker and
labelled sign-in switch have their own row below. When large text leaves less than 16rem for a
card, put the name below the face and menu and the sign-in switch below the role.
On a desktop these readings and controls align
in columns. The chips filter by role,
Enrollment required or Password only according to policy, Never signed in and Disabled. The menu
keeps two-factor reset guidance and the deletion confirmation. The account card shows the
full role name and flags *Must reset password* beside the username. Edit changes the name,
username or password. An account cannot disable its own sign-in. A new account's role is picked from a radio group with a description for each role.

**Implementation:** `components/account/` (`access.ts` and its test; `role.tsx`, a role's name, mark
and hue and `RoleTag`, the one way a role is shown — the picker, a key's card, the profile's header
and the ladder all say *Read-only*, *Limited*, *Administrator*, and the key stays in the API and the
address; `marks.tsx`, the session, key and account marks the lists and rows share; `user-avatar.tsx` is also the rail's picture and holds
`InitialsMark`, the face of anyone drawn from a bare name, and `AvatarRun`; `totp-secret.tsx` is
also the sign-in page's enrolment; `role-choice.tsx`), `components/client-mark.tsx` (a session's
client drawn as itself, shared with a deployment's requests), `lib/clients.ts`, `lib/password.ts`,
account layout/pages, auth hook, confirmation primitives; checked by
`tests/browser/account-ui.spec.ts`, `account-passkeys.spec.ts` (Chrome's virtual authenticator at
localhost) and `api-keys.spec.ts`; key filtering, ordering and replacement roles are unit-tested in
`components/account/key-list.test.js`

## `/audit`

An identity line saying how the last day went: what the server refused as its state ("1 of 10
failed", and "1 sign-in refused" in amber), then this server, the changes in the last day, the
people behind them as faces with the automated changes, and the sign-ins with where the last came
from. At enlarged text sizes the address and time can move below the actor together.
`?` and a `⋯` menu at the end hold Export as CSV and Refresh. Under it the day as one
strip, an hour to a stretch in the colour of how its changes went (green, amber where some were
refused, red where all were, the track where nothing changed), with the busiest sections on the
line under it and the pointed hour in their place, said on the 24-hour clock (`minuteAt`) as every
other time is (`components/audit/day-strip.tsx`, the model in the unit-tested `day.ts`). Both are read from their own `since` query, on the hour, so a filter
does not narrow them, and both stand at their final height while the day is read. Then the
filtered, paginated trail grouped by day. A table fits when the panel has at least 56rem, with
a reserved Result column. Below that width compact rows reserve room after the actor for the
same API key, assistant or Just Hub attribution before the target. An assistant action through
a Hub session keeps both sources. On the narrowest screens, the counts under the day
strip scroll together. Below 16rem, the action has its own line in the trail and in
the record. Long labels wrap and the record places each value below its label.
The table shows the
time, the actor as a face (a key in the corner for an API key, with the key named — "· key
ci-deploy", its id in the tooltip — when the row recorded it; "· by the assistant" for the
assistant; "· through Just Hub as <hub user>" for a session a hub sign-in ticket opened, the
session's id in the tooltip, which is the `sessionId` of the `hub.signin` row that opened it; the
webhook's and the dashboard's own marks for machines) with its address as the network it is on, the
action with the mark of the section it touched and its namespace in a lane hue that is never green
(a refused change must not read as one that went through), the target with any detail after it, and the
outcome's code in its family's colour. The action is the row's button and its keyboard stop.
It opens the full entry (`entry-detail.tsx`) beside the row on a wide screen or on its own
screen on a phone. The entry shows the method and path in the request log's hues, the key's
record or the session's id, and whatever a one-line cell cut short. Closing it returns focus
to the action.
Below `2xl` a row that came through a key or a session says that in place of its address's digits.
The records scroll with the page. In the table the column headings stay pinned to the top while
the records pass underneath. The table has no second vertical scrollbar.
The user and action filters are on the frame's title line and one row of chips is under it
(Failures only, then the sections with their marks, which set the action filter); entries a poll
brings wait behind "N new entries · Show" beside the count and rise into place. Export as CSV
downloads what the filters match, every page of it up to 20,000 rows and none newer than the press
(`export.ts`, unit-tested; cells a spreadsheet would run as a formula are made text). An account
without `system.admin`, or one the server refuses, is told the log is for administrators and is
offered no filter

**Implementation:** audit page, `components/audit/` (`marks.tsx`, `day.ts` and `export.ts`
unit-tested); checked by `tests/browser/audit-ui.spec.ts` (fixture in `audit-fixture.ts`) and
`tests/browser/system-ui.spec.ts`

## `/assistant`

On a phone an administrator can press the model name to open **Choose a model** on a
full screen. Closing the search without choosing keeps the current model and any unsent
prompt. The model choice applies to the whole installation.

A chat about the whole server beside every chat the person has had, grouped by what each is about
(the server, each deployment, each connection). Chat and Settings use the shared view list or
picker with native links. During a phone chat the pane bar includes Settings. In the server,
deployment and database chat lists, **New chat** and each saved conversation have separate
44px touch targets. Choosing either brings the conversation into view. Until a provider
is configured, or without permission to chat, Settings opens directly. Only the chat takes
the viewport. Settings scrolls with the page down to the last link. Its centred column
controls who the assistant asks for every page (`SettingSection`s on hairlines): Model (the provider, the model
and who set it up as a line of facts, the picker at its end), Providers (a `ChoiceGrid` of cards
with their real logos, the one in use lit), Default mode (three cards; written the moment one is
pressed, one write at a time) and **Where it works**, a `ChoiceList` of eight `ChoiceRow` links,
then Ask about a deployment ([the deployment
assistant](../../deployments/operator.md#providers)). Where Settings is the whole page it opens on
its name line, *Assistant* with *on* or *off* and who answers, and off the line holds the single
**Set up the assistant** command in place of the Model section. A phone's head already has the name,
so there the Model section says that it is off and holds the command. Either opens setup. An administrator can also choose a provider by name to open that provider's
fields. Each opening reads the current settings before accepting edits. Looking up models
keeps the picker open. A save holds the form in place until the provider answers, with a refusal
beside the fields the person can correct. Only saved providers carry a state. In a provider card narrower than 16rem
the name stays beside the logo. The model or description and the state each get a full line. `?about=`
and `?title=`, from the palette's *Ask the assistant about this page* on any page (`agent/about.ts`,
unit-tested), begin a new chat told which page it came from, with a chip back to it;
`tests/browser/assistant.spec.ts`, `tests/browser/assistant-settings.spec.ts` and
`tests/browser/database-assistant.spec.ts`.

## `/files`

The host's files as a workbench: a sidebar of places and starred folders (`files-sidebar.tsx`,
`places-menu.tsx`), the path bar, list and grid views with selection, drag and drop and uploads,
name and content search (`quick-open.tsx`, `search.ts`) and a preview and details panel
(`preview-panel.tsx`).

Files, Local Git and Terminal measure the row left inside the shell or the embedding page
(`hooks/use-column-width.ts`). The unit-tested `lib/workspace-columns.ts` fits the saved pane
widths to that row. Changing the available space leaves the saved widths intact.

Files reserves 480px for the folder when columns sit side by side. With Places at its default
264px and Details at 320px, all three fit from 1064px. If the saved widths would squeeze the
folder, **Show the details** opens a drawer. With the dashboard sidebar open at 1280px, the
drawer shows the selected entry's server context and a link to its version history when available.
Escape returns focus to the button. When the row widens, the saved Details preference applies
again. Below 680px the switcher under the title moves between Places, Folder and Details.
A touch screen under 30rem tall keeps this one-pane layout up to 1024px of workspace width
so rotating a phone leaves room for the listing. The strip keeps Back, the path,
Find and New in one row. **More** opens a full screen of folder commands on a phone.
With enlarged text, the path shares its row with Back. Find, New and More take the
second row. File sizes move below names and **More** still offers sorting by size.
In this single pane, tap a folder once to open it in either list or grid view. Start a selection with a checkbox and
subsequent taps toggle entries, including folders. Back restores the folder's place and selection.
`entryPress` in `selection.ts` prevents a second tap from opening a folder just unchecked.
The More menu uses the same groups as the listing's context menu. View, sort and folder
colour choices expose their checked state. A submenu may cover part of **More** when the
remaining width would cut off a choice. The path and navigation controls keep their touch
targets when the phone rotates. Folder names and the menus between them each have 24px
to press with a mouse and 44px on touch screens, including short names such as `/` in Details.
The path shares the tabs' edge fade where more folders
can be scrolled into view. An empty folder offers **Upload files** to writers.
On a phone the folder list at a path segment and Quick Open each fill the visible screen.
Back leaves the folder unchanged. Quick Open keeps **Cancel** in the search header and
results above the keyboard.
Below 16rem, **Clear** and **Cancel** move under the input. In Details, the folder colour
swatches share one tab stop and the arrow keys move the choice. Each swatch keeps a 44px
touch target as the group wraps.

In **Permissions**, each box for Owner, Group and Other keeps its full 44px touch target
inside its row. Changing the octal mode adds or removes checkmarks without moving the boxes.

The selection and clipboard actions float above the folder. The destination follows the browser
address as soon as a folder opens, including a paste immediately after Enter. On touch the footer shows
the selection count and size, leaving one row for the actions. With a mouse, the count
and size sit beside the actions and the footer keeps the folder totals. While visible they join the
[bottom stack](../components/overlays-confirm.md#the-bottom-stack-save-bar-and-docks) so the copy notice clears
**Clear the selection**, **Paste here** and **Forget the clipboard**, even with a pane switcher
under the listing. The actions clear the measured height of the footer and transfer strip.
On short touch screens with 640–1023px available, transfers sit beside the folder instead.
Closing the last action bar releases its space (`files-ui.spec.ts`). With enlarged text,
selection actions use a single row of icons with accessible names so the next folder stays in reach.

The folder follows the disk over a socket (`live-folder.ts`, `live-patches.ts`), with
the rows that changed laid over the listing so selection, scroll and dialogs stay put.
`files-transfer.spec.ts` checks that a live update preserves the selected rows and the inspected
file both in the drawer at 1280px and in the side pane at 1440px. The uploads panel
(`uploads.tsx`) holds uploads (in pieces over 32 MiB, with pause, resume and cancel, carrying on after a
dropped connection) and links being fetched by the server (New → *From a link*), each one line with
how far it is in words (`transfer-words.ts`). A worker stops for good once its upload is paused, and
Resume pressed while that worker still waits on a request leaves the upload queued until it has
exited, so one upload never has two workers sending its pieces

Each row says the most telling thing the server knows about the entry after its name, with its logo
("Postgres volume of shop-db", "Served at example.com by nginx"); a tile carries the logo in its
corner; the details pane's *On this server* says everything known as linked sentences, including
what the entry is inside and "Not backed up" for a folder that matters (`server-context.tsx`,
`server-context-words.ts`, `GET /files/context`, checked by `tests/browser/files-context.spec.ts`).
Every row is one height in every state (`file-row.tsx`): a link says where it leads after its name,
on the same line and cut before the name is, as the phrase is, and a file's Edit and Download sit in
a cell with no padding of its own. Held inside a place, the details pane calls the place's top by
the place's name, under either name of a mount whose source is a link (`isPlaceTop`, `scope.ts`).

A text file reads as what it is in the details pane and the viewer: Markdown rendered with a press
back to the source, a CSV or TSV as a table, one-line JSON indented (`rendered-text.tsx`). Pictures
list as the server's small copies (`/files/thumbnail`); the viewer walks a folder as a gallery with
a strip, swipe and a slideshow; audio plays as a queue whose player is one line in the listing's
foot and keeps playing across folders (`audio-queue.tsx`). Playback controls stay in the footer
after rotation. Each playback and transfer control has its own 44px touch target. A video the
browser cannot play offers Download (`playable-video.tsx`). Checked by
`tests/browser/files-viewing.spec.ts` and `tests/browser/files-transfer.spec.ts`.

**Implementation:** the route renders `FileManager` (`components/files/file-manager.tsx`, with
`file-manager-strip.tsx`, `file-manager-listing.tsx`, `file-manager-verbs.ts`,
`use-file-operations.ts` and `use-files-keys.ts`); given a `scope` the same manager is held to one
folder in container Storage, stack Files and volume Files, with its own trail in memory and no
`/files` session keys; the side column is handed where the manager is and a way to show a folder or
choose a file in its folder (`ScopeAt`, `use-scope-reveal.ts`), and `scope.onOpenFile` takes a file
the page opens itself (a stack's compose file) before any way into the editor reaches it,
and `scope.side.pending` keeps a hidden sidebar mounted until its selection reaches a new root
on a phone. A link that leads out of that folder is not followed, read through or written through — judged
by the server's `linkEnd` where it gives one — and a folder listed outside is stepped back from
(`scope.ts`, `scope-guard.ts`, `use-scoped-navigation.ts`, checked by
`tests/browser/container-storage.spec.ts`). On `/files` itself every link is followed as before. The
page's keys are decided in the unit-tested `keymap.ts`; checked by `tests/browser/files-ui.spec.ts` and `tests/browser/files-transfer.spec.ts`;
backend contract in [`../backend/docker-files-logs.md`](../../backend/docker-files-logs.md#files)

A delete moves to the Trash (`delete-flow.tsx`): before the confirmation opens it asks
`GET /files/trash/check` for each entry, so the sentence says where things go ("It goes to the Trash,
kept 30 days") or, for what the Trash cannot take, why it is deleted permanently instead. Shift+Delete
and "Delete permanently" in the menu skip the Trash. Every delete, move, rename, copy and duplicate is
recorded as data (`undo.ts`: the steps that undo it, in order) on this visit's stack
(`use-file-undo.ts`); its notice carries Undo, and Ctrl/Cmd+Z undoes the newest, then the one before,
while text fields, dialogs and menus keep their own. Undos run one after another in the order asked
for: a press while the last one is still with the server waits its turn rather than being dropped,
and an operation asked for twice runs once. A move or copy answers the identity of what it left
(`identity`), and its undo sends it back as `expect`: an entry that took the name while the undo waited
is refused (`409 entry_changed`, "Something else has taken its name since, and was left alone") rather
than moved or put in the Trash. A save in the editor sheet writes a new file over the name, so the
write answers the identity it replaced and the one it left, and an undo still to run that names the
saved file follows it (`carryIdentity`); a rename, then a save, then Ctrl+Z still undoes the rename,
while a step expecting something else at that name is left as it was. An operation that cannot be
undone (a permanent
delete, a copy by an account that may not delete) says so on its notice instead. Name search passes
the folder on screen as `here` and says the index's age beside the count when the index answered.

## `/files/trash`

The Trash (`trash-view.tsx`) is the last entry in Places (`trash-place.tsx`) and its menu. From
`lg` a table lists each item's name, original folder, deletion time and user, retention and size as
space allows. The original folder loses its leading directories first and the full path stays
in Details. Below `lg` or with less than 48rem inside the workspace, the bar offers Places,
Trash and Details. Each `ChoiceRow` in Trash opens
its details (`?item=`). Below `xl` or with less than 60rem inside the workspace these open in a sheet. **Done** returns to the same place in
the list and **Details** can reopen the last item. Names occupy one line above the deletion time.
In a card under 16rem, a long name wraps below the actions. Wider screens keep details beside the table.

**Restore** needs `file.write` and a recorded original path. The phone list's **Restore** button
shows that path for confirmation first. If the destination is taken, the conflict dialog offers
**Keep both** or replacement. On a phone, **Delete permanently** is in the item's details and
**Empty Trash** is in the *Trash actions* menu. From `lg`, Refresh and Empty Trash appear directly
in the header. Permanent deletion and emptying require `destructive` and confirmation. Empty Trash
waits for a listing requested when the dialog opens. The sorted item ids are the question's
`comesTo`, so a new set needs another review even when the names and count match. The dialog
identifies additions by path. Confirmation checks the ids against a direct read and sends them
as `expectedIds` for the server to check before deletion. A changed listing or a partial failure
refreshes the page's list for another review. The partial-removal warning uses the confirmed count.

**Implementation:** `app/(dashboard)/files/trash/page.tsx` and `components/files/trash*.ts*`; checked
by `tests/browser/files-trash.spec.ts` and `trash.test.js`

## `/files/editor`

A file opened as a page: a folder tree (`file-tree.tsx`) beside the text editor (`file-editor.tsx`)
or the image editor (`image-editor.tsx`), with name and content search. The header shows the name
and parent folder. Press the name to read or copy the full path. Focus starts on the path dialog,
Tab reaches Copy and Escape returns to the name. The text editor keeps the caret
position, selection, byte count and save state above the code at every width. Its commands are
grouped (`editor-toolbar.tsx`), with text size, indentation and the command palette in a menu.
Below `lg` or with less than 56rem in the frame a switcher under the title moves between the tree and
editor. Both stay mounted. The page moves Replace, formatting and review to **More editor commands**
when the strip has less than 45rem, leaving Find, Undo and Save in reach. On a phone
**Editor commands** fills the screen in both editors. **Indentation** opens the next
level. Back restores the row and text size can be adjusted repeatedly. The header
shows *Unsaved changes* while a draft is hidden by the tree or version history. Following a link
or picking a dashboard Search result that leaves the file asks before discarding the draft.
On touch screens the tree gives each entry and each adjacent action a separate 44px target.
The editor and Terminal use the same tree, including its folder controls.

On phones **Mode**, **Save as** and **Export image** each open a screen. Other touch
screens below `lg` use popovers. When space is tight the fields take a full line.
The editor keeps the file name, commands and **Save** within reach as text grows.
The image tools scroll sideways on a narrow touch screen. The same edge fade as the
folder path shows where more tools are available. Tab brings each tool fully into view.
**Open full editor** carries the edited image and its original revision from the sheet.
The sheet stops accepting edits and saves while the page opens. If the original has changed
on the server, a save keeps the edits and offers a copy or a confirmed reload.
The image preview, **Apply** and both save commands use the same brightness, contrast and
saturation settings. Where the browser lacks canvas filters, the editor adjusts the pixels
in strips and preserves transparency.
**Original** switches the preview, dimensions and zoom to the source picture without
changing the edits. **Cancel crop** removes just the selection. Undo and Redo return to
the working image. The format button opens the export options and **Save as**. The canvas
fits the space left by the commands. In landscape **Save** sits beside the commands when
the pane is wide enough. The full editor and Terminal use `lib/workspace-viewport.ts` to
track how much of the workbench is visible above a touch keyboard, including after a pan.
While typing with less than 300px left, the editor hides the header and pane switcher
until there is room again. Pinch zoom keeps the existing layout.

**History** in the strip opens the file's versions as a view of the same page
(`?view=history&version=e12&against=previous`, `version-history.tsx`): the earlier contents as 48px
rail rows (`RailRow`) beside Monaco's diff editor (`version-diff.tsx`), against the file as it is now
or the version before it. In a narrow comparison pane the version name gets its own line. Download
and Restore reserve separate 44px touch targets in both comparisons. A picture's versions are the two
pictures side by side; any other binary is download and restore only. A backup's copy on another
machine is read only after a press that says it is fetching. The editor stays mounted, hidden, and is
keyed without the history's keys (`editorKey` in `versions.ts`), so a draft outlives the history; the
page's leave guards let the same file's history addresses by (`sameEditorFile`). Below `lg` the bar's
stops become Files, Versions and Compare. The details pane's **Versions** line (`versions-detail.tsx`)
says how many there are and when the file last changed, or why none are kept, and links here.
The full editor asks before leaving a file with edits through a link, Search or
[supported Back and Forward moves](../patterns/keyboard-and-place.md#drafts-and-navigation-failures).
*Cancel* keeps the file open.

**Implementation:** files/editor page and shared `components/files/` editors; checked by
`tests/browser/files-ui.spec.ts`, `tests/browser/files-editing.spec.ts` and
`tests/browser/files-versions.spec.ts`. The words and addresses are checked by
`components/files/versions.test.js`

## `/git`

**Local Git** in the rail and the tab (it was "Git" until 0.9.1, when GitHub became a page of its
own: [`github.md`](github.md)). It opens on its name line (D1): the Git mark, what the checkouts
wait for as one state (conflicts first, then *2 uncommitted, 1 behind*, then unpushed, else *clean*),
how many repositories there are and the folders they are under (`repositoryFolders`, read off the
list rather than asked for), the GitHub account, **Add repository** as the one command, and Rescan
beside it. The line, the search and the chips stand while the list is read. With no repository
**Add repository** is the empty page's own button, and without git the line keeps the name over the
install hand-off. The checkouts under the git roots (`JD_GIT_ROOTS`) shelved by the account their remote belongs to
(`lib/git-repos.ts`), as repository cards under the chips All, Uncommitted, Behind, Unpushed,
Detached, Pull requests and Worktrees, with worktrees in a section of their own; Clone is for
`service.control`. A selected checkout takes the whole page as
its workspace (`repo-workspace.tsx`). The remote link stays clear of the draft button
above it and the branch below it. Each history entry has its own full touch target.
`git-features.spec.ts` checks both the remote and the draft with a mouse and on touch.

An explicit `?tab=` selects the opening view. A pull request link opens GitHub.
Choosing a view in the checkout updates the local `git.repo.tab` preference and leaves
the address alone. Reopening the checkout without a tab or pull request uses that
preference. Reloading a link that names a tab opens the named view again.

For a GitHub remote the **Pull requests** filter reserves its place before
the summary arrives. Its count is the number of checkouts with open requests.
Each wrapped filter line owns a full 44px touch row. Inside a checkout the
Changes and GitHub tabs also keep space for their counts during refresh.

A pull request preview starts reading checks and comments together. The first checks response
reveals the review tabs and the first conversation response reveals the comment form. This keeps
the controls from moving while the reader reaches for them. The shared [loading rule](../components/states.md#loading)
releases each wait after four seconds even if a read is slow. Later refreshes leave the form
in place. A successful GitHub comment clears only the submitted draft. New text or a new verdict
starts a separate draft even while the comment is sending. `git-features.spec.ts` delays both reads
and the comment submission and checks that a draft survives a visit to **Files changed**.

The repository's row needs 868px for all three columns. The file tree takes at least 208px,
the work list 300px and the preview 360px. At 660–867px, **Show file tree** and
**Show repository views** switch the left column between the tree and the list while the preview
stays open. Below 660px a switcher under the title picks a list or Files, and opening an item gives its
preview the whole row. The work list defaults to 424px so Changes, History, Branches and GitHub
fit with their counts. The branch graph opens from the header or its menu. Alt+↑ and Alt+↓ walk
the changed files.

A file keeps its name, saved state and **Save** beside the way back. The next row
shows the folder, **Review** for a draft and the file menu with **History**, **Blame**,
**Copy path** and **Discard draft**. Review leaves Monaco mounted, so **Edit draft**
returns to the same selection, scroll and undo stack. Ctrl+S or Cmd+S saves against
the revision that was opened. A pending save follows the file across previews.
You can keep typing while it finishes. The next save uses the revision it returned.
A failed write keeps the draft, and discarding names the file before reading it again.
**Review current file** and opening the discard confirmation each cancel the previous read. Editing,
closing the preview or signing out also cancels it. Only the draft that started the read
can take the new revision or be cleared. A failed revision check offers **Try again**
above the open draft. Drafts and their review state stay in memory.
Back or Escape from an inspected revision returns to the line, graph or comparison
that opened it. In the graph, focus returns to the chosen commit even if the graph
finished drawing while its revision was open. On a phone, leaving the file returns to the same tree.

The **Result** of a Git conflict stays in tab memory across Back, Escape and visits to
other checkouts. Only the same checkout, file and conflict version can restore it.
**Discard draft** asks before restoring the original conflict text. Successful resolution,
a fresh status that no longer lists the conflict, or sign-out clears the draft. The browser
may warn before a reload, which clears outstanding edits.

In **Worktrees**, the branch, full checkout path and state precede **Open** and
the checkout menu. Terminal and removal actions follow their own permissions.
Removal keeps the branch. A checkout with known changes needs **Delete** and its
loss preview with the folder name typed out. Locked checkouts and the current
checkout have neither removal action. Submodules keep **Open in Git** or
**Initialize** in the row. Their menu groups the other commands, with the full
path and state repeated for removal and deinitialization.

Patch exchange keeps pasted text while switching to Export and back. Returning
to Import or changing the content or staging choice requires a fresh check.
The confirmation names the receiving checkout. A prepared export belongs to
one source and revision and clears when either changes.

**Yours is #…**, the **this branch** mark and **New pull request** use the
same push destination (`githubPushSource`). For a matching branch name the
panel checks the source repository against Git's effective push remote,
including a personal fork override. A missing source leaves **New** available.
The fork and its parent need separate remotes so that pushing cannot replace
the parent tip used for comparison.

**New pull request** compares the current branch to a fetched target. Each branch
can use 255 bytes before the remote name is added. Within one repository, a local
copy of GitHub's default branch can supply the comparison when no fetched copy
is available. **Push and open** waits for a non-empty comparison of the selected
refs at the listed commits. A changed branch, a missing target or a failed
read keeps the draft and offers a recheck. For a fork, the source owner and
the upstream repository appear together. The server checks the owner,
push permission, push destination, comparison repository and reviewed local commits
again before publishing the branch. The verified repository remains the target
through creation. After a refusal, **Check branches again** refreshes the
comparison without repeating the push or throwing away the title and draft.

GitLab and Gitea share the description, draft switch and footer. **Open request**
uses branches already on the provider. The provider checks that both exist.
Gitea can identify a fork's source as `owner:branch`. A draft on either provider
adds the draft prefix to the title. The form checks the same UTF-8 byte limits
as the provider route before sending. Each trimmed branch name, including a
fork owner, and the trimmed title can use 255 bytes each. The description
keeps its whitespace and can use 60,000 bytes.

The shelf and checkout use one project picker for **Test this pull request**.
The checkout's GitHub CLI default can differ from `origin`. The shelf carries
the resolved repository with the list. Both views match the request's host,
owner, repository and number against the project's list before enabling Build.
Each choice names the project and production environment. The test dialog
repeats both with the preview environment and full head commit. Cancelling
returns to the selected project when there was a choice. Fork approval belongs
to that head alone, and production variables stay unavailable to a fork.

GitLab and Gitea use the same local tabs as a GitHub review to switch between
one request's files and conversation. Each tab keeps its own page number. Switching between
them or reloading the same revision keeps the selected file, review text and
verdict. **Preview** shows an unpublished draft. A GitHub review stays pinned
to the selected repository, base branch and commit until an explicit reload.
When the request closes while a review is being written, the verdict is
blocked. The author can switch to
**Comment** to post just the text. The confirmation for a merge
names the account, source and destination, method and commit. A GitHub merge
checks the confirmation against the latest poll. A missing request, a different
repository or a changed base disables the confirmation even at the same commit.
On GitLab an
approval carries no comment, so the draft stays with **Comment**. In the GitLab
and Gitea preview, a new head clears any approval, request for changes or merge
choice. The draft stays and the reader must choose again for the new commit.

The GitLab and Gitea preview waits for the checkout's account before offering
setup or disconnect. It reads the account again when opening the form and before
saving or disconnecting. A changed connection requires a fresh review. Changing
the provider or server in the form clears the token. The account revision also
keeps remembered request details, files and conversations separate across
connections. With an older server the preview skips those remembered reads and
compares the public account fields, which cannot detect a change to the token alone.

The remote address, branch and each sync action have separate 44px touch targets.
The two-row header uses its padding for those targets so the file list keeps its space.
Fetch, Pull and Push keep their accessible names even when only the icons fit.
With less than 16rem, the sync actions can take a separate line from the branch and
the Changes headings scroll with the files.

In Changes, **Stage** and **Unstage** each have a separate 44px touch target. With `destructive`,
the menu named for an unstaged, unconflicted file offers **Discard** for a tracked file or
**Delete** for an untracked one. Each confirmation names the path and explains the loss.
Discarding one file restores its staged version, or its last commit if nothing is staged.
The **Discard all** choices name the checkout and branch and cover both staged and unstaged
tracked changes. Only **Discard everything** deletes untracked files too. Ctrl+Enter and
Cmd+Enter share Commit's eligibility checks and stay inactive during another operation.

**Affected files** lists the paths each reset would touch. Discard reads status again at
confirmation. A change to the checkout, branch, HEAD, operation or affected paths and their
status requires a fresh review. Commit checks the checkout and staged changes again, and
**Amend** stays tied to the HEAD where it was selected. **Commit & push** also checks
that the branch and destination still match after the commit moves HEAD. The header's
**Push** checks the tip as well. **Stage** and **Unstage** check the relevant side of
Changes, including the whole-file and line controls in the diff. They wait for status on
return, as do **Continue** and the confirmation for **Abort**. The question follows the
operation, checkout and tip as the poll changes. A different target requires another
acknowledgment and an ended operation leaves nothing to confirm.

`change-target.ts` asks for status again at the press. Failed reads stop the action.
Stage, Unstage, Push, Continue, Abort and changes to the working tree from Stashes also send
the new `checkoutVersion` as `expectedCheckout` for the server to check under its checkout
lock. Older servers lack that guard. A whole-file status can miss edits that leave the same
status letters. A terminal can still change a checkout during the Git commands.

`stash-place.ts` finds the selected stash by its SHA before opening its diff and again
before Apply, Pop or Drop. The preview waits for its own answer (`remember: false`) and
the query includes the SHA, so a reused number cannot recall another stash's diff. The
preview and the Drop question show the same short ID. **Pop the latest stash** stops if
the entry the list showed first has moved. `git-ui.spec.ts` moves the list before opening
the diff and again with the confirmation open, and covers a removed entry.

When Changes has at most 24rem of height, the files and commit form share one scroller.
In a narrow column, the author and Amend move above the commit buttons. In a partial diff,
`DiffView` reserves at least 24px under a mouse and 44px under a finger for each selectable
line or chunk. The sticky gutter leaves 4px for the adjacent resize handle, including
when the diff scrolls sideways.
`git-landscape.spec.ts` checks Stage, Unstage, author and commit in three short windows.
`git-features.spec.ts` checks both press sizes and the line number sent after a tap near the
lower edge of a checkbox.

Branches opens on a search box that narrows its local branches,
remote branches and tags by name (case aside, every word typed in any order: `lib/git-refs.ts`),
in the place History's search stands, with the verbs under it, both drawn while the list is read
(the box not for a checkout with no commits, which has nothing to search);
it applies 200ms after the last key (at once on Enter), since each value redraws every row. A group
with no match is left out, and nothing matching says so with **Clear the search**, which leaves the
keyboard in the box. A branch or tag created or renamed to a name the search would hide clears the
search. The box is remembered per checkout, so switching to the branch it found keeps it. The panel
is keyed on the head and drawn again by a switch, a check out or a merge, so a verb says where the
keyboard lands once the list is read again: the row it was about (the branch switched to, checked
out, made, renamed or merged; the tag made, once the tags are read), else the search box (after a
delete or a Match, or where the search hides the row). It lands only on a keyboard left on nothing,
never while a dialog or menu is still up (its own hand-back goes first), and the reader's next key
or press ends the wait. Cancel on a create row goes back to **New branch** or **New tag**.
**Rename** and **Set upstream** require a changed name. History and the open commit use
the same branch and tag prompts, each bound to the selected commit.

**Implementation:** `app/(dashboard)/git/page.tsx`, `components/git/`, `lib/git-repos.ts`; checked
by `tests/browser/git-ui.spec.ts`, `git-panel.spec.ts` and `git-features.spec.ts`; backend contract
in [`../backend/git-backups-users.md`](../../backend/git-backups-users.md#git-working-copies)

## `/logs`

The source rail (`source-rail.tsx`) sits beside **Stream**, **History**, **Insights** and any
views specific to that source (`log-workspace.tsx`). Service pages use the same workspace through
`service-logs.tsx` and call the first view **Live**. The stack and container Logs workbenches open
on the lines with Events alongside. With enlarged text the control strip can scroll
horizontally. It leaves space for the stream and keeps the filter and pane controls reachable.

**Latest lines** names the time window. The console announces *Connecting* until the open socket
receives metadata or lines from the source. Only a running, unpaused stream shows *Live* and the
activity pulse. **Pause** holds incoming lines separately. On `eof`, `tailBuffer` appends any held
lines once, even if the last batch and end arrive together. The console keeps the output, shows
*Stopped* and replaces Pause or Resume with **Reconnect**. A dropped connection retries automatically.
Reconnecting to the same query skips lines already shown in the replay.
Changing a filter replaces the stream. The old connection can finish closing without taking
Pause away from the new one. Resizing the pane keeps the latest line visible while following.
If you scrolled back to read an earlier line, **Jump to the end** resumes following.

Below `md`, **Log** and **Sources** share the switcher under the title. On a phone, pressing the
source name opens **Source details** on a full screen. Closing it keeps the filter and
the stream's paused or live state. Export, mode, time window and search stay in the pane.
On phones **Log mode** opens
a full screen for switching views. Service logs with several sources open their source list
the same way. **Read as** keeps its choices beside the field.
**Filters** counts active choices and opens a full screen on a phone for levels, lens
shortcuts, fields, units and search options. In the journal, **Unit** opens **Find a unit**
on its own screen. Search by name or description. Closing returns to Filters with the
same selection. Choosing a different unit opens its journal. **View** opens a full screen on
phones for time and display choices, **Copy all lines** and **Clear lines**. On phones this
workbench and stack logs wrap lines by default and fold History's **Timeline**.
An embedded History measures its own pane. Below 32rem wide or 28rem tall, **Timeline**
opens the chart from the results toolbar and the console keeps at least 10rem for its rows
and controls. Below 32rem wide it also wraps lines by default. An explicit **Wrap** choice
applies across panes.

In Requests and Queries, the visible Back control and supported device Back return to the
selected row and its scroll position. When both panes fit there is no local Back step.
`tests/browser/logs-views.spec.ts` checks the return while the keyboard is open.

On short landscape touch screens below `lg` the same two panes share a bar. From 32rem
wide, the bar fits the labels beside their icons in 44px.
The source name and Export stay above a single row for mode, time window, search and
filters. Counts and Jump sit beside the stream or search state. History's **Timeline**
opens on its own screen so zooming the chart leaves room for the lines on return.
From `md` the search options stay inline.
On a touch screen the regular expression and case controls each have 44px of space beside
the search field, including when the full toolbar is visible on a tablet.
The source rail toggle also has its own 44px beside the first view. In stack logs the
Timeline control starts below the level chips' touch targets. On compact screens
the chart appears with its disclosure or screen, with no separate entrance animation.

History and Insights keep one zoom button per time interval. If those buttons need
more than the available width at 44px each on touch, swipe the columns sideways.
A thin overview above them keeps the full window visible and marks the part in view.
The times follow the visible columns as they scroll or receive keyboard focus.
A tap, Enter or Space zooms to one interval. With a mouse, drag across several to
zoom to the whole span.

A database and a scheduled job put readings on the lens row's chips. Insights keeps the
histogram separate from the readings. Errors and Warnings still filter the lines. A breakdown
of one or two values is a ranked line each. The whole journal's identity line carries the systemd
logo, how many units write to it, its size on disk and its oldest line
(`GET /logs/source?source=journal:`, asked once
the journal is the source on screen; the two facts keep their room while they are asked). A kind
of source that is absent is one line in the rail with the thing's mark and the page that says
more (`MissingLine`, worded by `logKindMissing`): "Docker is not running" to `/docker`, "PM2 is
not installed" to `/processes/pm2`, "No systemd on this server" to `/processes/services`

**Implementation:** logs page, `components/logs/` (including the buffer and level counts tested in
`logs-model.test.js`), `lib/log/filter.ts`, `lib/log/lenses.ts`,
`lib/log/sources.ts`; checked by `tests/browser/logs-ui.spec.ts`, `logs-lens.spec.ts`,
`logs-views.spec.ts`, `logs-handoff.spec.ts`, `logs-buffer.spec.ts` and `missing-states.spec.ts`;
backend contract in
[`../backend/docker-files-logs.md`](../../backend/docker-files-logs.md#logs)

## `/terminal`

Direct PTY sessions held on the host so they outlive the dashboard (opened and closed, nothing else
— no folders, renaming or pinning), windows with retained screens and connections while switching,
directional nested splits with pointer/keyboard divider resizing and focused input, Codex/Claude run
in the focused shell (a sibling window only when that terminal is holding a program), a window strip
that scrolls without a scrollbar behind edge fades and chevrons, compact controls that leave
room for a whole window tab below 18rem, tabs and rows named after what the
shell is doing (without the agent's own title glyph) with a working mark and the running program's
own logo (a terminal's where it has none), a Files and Git companion column (full-width tabs; files
open with a floating Save that appears only once edited; the Git tab is the repository's changes
read file by file, branch switching and checking out an open pull request, with a link to the Git
page for everything else), the last-open session and window remembered across navigation, side
tools, replay, a dropped socket reconnecting by itself, clipboard upload, renderer, and keyboard
customization. The workspace fits its side columns around the emulator. In the narrowest layout,
a switcher at the top moves between Sessions, Terminal, Files and Git. The emulator keeps its
socket and grid while hidden and fits the available space when shown again. Turned off
in Configuration, the page is the missing-thing screen with the terminal's mark and Open
Configuration for an administrator

**Implementation:** terminal page, `components/terminal/`, `components/xterm-pane.tsx`; see
[`workspace.md`](workspace.md#the-terminal-panel)

## The terminal panel

`components/terminal/` is the session rail and window strip; `components/xterm-pane.tsx` is the emulator. The
split matters — the pane is reused by the compose runner and knows nothing about sessions.

- **Initial focus.** Opening a terminal gives the prompt the keyboard if focus is still on
  the opening link or tab, or no control holds it. A late connection leaves focus in a search
  field, menu or **Terminal settings**. A reconnect has no opening control to take focus from.
  The selected window still reports itself to the server.
- **It can be read.** Screen reader mode (xterm's `screenReaderMode`) is a switch in the settings
  and a button that is the stop before each terminal, drawn only under the keyboard. It is off by
  default because the mirror costs a busy terminal time, and a browser cannot tell that a screen
  reader is running. Bright black is `--faint` and `minimumContrastRatio` is 4.5.
- The page is **one workbench surface**, run to the window's edges with no border of its own. The rail, the emulator and the Files/Git column are `Pane flush`
  inside it, separated by a hairline each (drawn on the rail's right
  edge and the tools column's left edge). The three columns' heads align at 40px on a desk or 48px
  for a single line on touch. The command group can wrap on a narrow pane so a window tab
  stays readable. Immersive mode drops the page frame and clears the safe edges itself.
  `TerminalFrame` fits the working area to the visible viewport with
  `lib/workspace-viewport.ts` when a touch keyboard opens or pans. It leaves pinch zoom
  to the browser. The toolbar and Find controls have 44px touch targets.
  The control keys keep focus in the emulator
  on pointer presses so the keyboard stays up and WebKit delivers the tap. Tab still reaches
  each button. A file's Save and Discard strip reports its
  actual reach to the bottom stack and reserves room below the editor on touch. It releases
  that room when the file is hidden or clean.
- At the default text size 824px of workspace width holds Sessions (208px minimum),
  the emulator (360px) and Files/Git (256px). Enlarged text scales these minimums and the
  breakpoints below with the root font size. `useColumnRoom` measures the workspace and
  one rem so a font change alone triggers a refit. Saved column sizes stay in pixels. At 616–823px the emulator's toggles and shortcuts switch
  between the two side columns. Sessions gets the space first if both were enabled. Widening the
  row restores the saved columns. See `terminalColumns` and `tests/browser/terminal-diff.spec.ts`.
- Below 616px and on landscape touch screens below `lg` the page opens on the emulator and
  shows **one pane at a time**. The shared bar
  (`phone-panes.tsx`) carries Sessions, Terminal, Files and Git, with the count of changed files on
  Git. The shortcuts switch panes and the bar replaces the column toggles and the tools strip.
  In landscape at 616px or wider, when less than 240px remains above the keyboard, the
  emulator uses the two toggles in its header to make room for the prompt. Opening a side
  pane or dismissing the keyboard brings back the bar.
  Both layouts remember the selected tool in `terminal.tools.tab`. A hidden emulator receives
  `visible={false}` and keeps its socket and grid. The grid ignores zero measurements so a phone
  keyboard opening over the session filter cannot resize the shell. Picking or opening a session
  shows the emulator, fits it and gives it the keyboard. Returning from Files or Git via
  **Terminal** also restores input to the active window.
- `session-rail.tsx` is a plain column: a "Sessions" strip with the new-session button, then the
  list, newest first. A row is one line — the program mark, the session's label and, at the end, the
  activity mark (below), with the close button after it under the pointer (`rowReveal`). That is
  everything a row offers: the operator asked for folders, renaming, pinning and the row's `⋯` menu to
  go, because sessions that name themselves after what they run need no filing system — a session is
  opened and closed. Rows carry no directory line under the title (the label carries the directory at
  a prompt). Rows are plain rounded rows with no fence or divider between them; the active one is
  `bg-accent` and the others take the row hover, and that is the whole difference — no brand bar or
  other colour on the active row. The filter box appears only once there are more than five
  sessions — a filter over one session is a box with nothing to do. The backend's folder, pin and
  rename routes remain; the page no longer calls them.
- **Names follow the shell.** An unnamed session or window is "Terminal" (numbered from 2 when that is
  taken), and that default is only a fallback. A tab is labelled the way a desktop terminal's title
  bar is: the title the foreground program set through OSC 0/2, the program's name when it set none,
  and the directory at a prompt (the bundled prompts set that title). The glyph an agent animates in
  front of its title — Claude Code's asterisk, Codex's half-moon — is dropped from the label
  (`plainTitle`): saying "working" is the activity mark's job, and a label that carried both said it
  twice. A session is labelled after its
  *current* window — the one last on screen in any browser (the pane sends a `focus` frame), or
  failing that the newest. The page offers no renaming; a name given through the API (`named`) is
  still shown as given. `lib/terminal/activity.ts` holds the rule
  once for the strip and the rail. The state arrives two ways: polled with the window list and the
  session listing (every five seconds), and pushed over each visited window's attach socket as a
  `state` frame the moment it changes, which is what makes a tab's mark and title move with the
  shell rather than with the poll. The server side is in
  [`processes-terminal-github.md`](../../backend/processes-terminal-github.md#the-terminal).
- **The activity mark** (`activity-mark.tsx`) is one still `StatusDot` whose colour is the window's
  state, in this order: **red** when this browser's socket to the window has dropped, **green** while
  it is *working*, and **orange** when it is idle. Nothing on it moves and there is no "finished"
  state: a breathing dot while working and a green finish held for a while after made an agent at its
  prompt, whose odd redraw the server used to read as work, cycle orange, green and back all day. It
  is drawn at the end of every window tab and, for the session, at the end of its row in the rail —
  the same place in both, beside the close; a row is red when any window of it that this browser
  attached has dropped. The mark's box is one fixed size, so a tab does not change width as its state changes.
  Working is the server's word for "output has been arriving for a second and still is, or the job is
  burning CPU": an agent streaming an answer, a build, a test run. A program that is merely open — an
  editor, Claude Code or Codex waiting for the next message — holds the terminal and is idle, because
  nothing is happening; that is exactly when an agent's own title glyph goes still, and the tab
  follows the same signal. Nothing is announced for a command over in a blink (`ls`), so the label
  never flickers, and one redraw is not a run of work (see
  [`processes-terminal-github.md`](../../backend/processes-terminal-github.md#the-terminal)).
  Disconnected is known only in the browser — to the
  server the PTY is alive — so `page.tsx` sets it when a window's socket closes and clears it on the
  first `state` frame a reattached socket receives, which the server sends on every attach. Idle is
  the resting state and is hidden from screen readers; the other two are named (`role="img"`), and
  the mark carries its state as `data-activity`.
- **The page remembers where you were.** Which session was open, and within each session which
  window, live in `view-state` (`terminal.session`, `terminal.windows`) rather than in component
  state, so leaving for another page and coming back lands on the same window rather than on the
  first session's first one. It is the one selection that store keeps: a terminal's selection is the
  tab you had open, which is furniture. Entries for sessions that have ended are dropped as the
  listing arrives.
- `window-strip.tsx` places compact, horizontally scrolling direct-PTY tabs between exactly two workspace
  toggles: sessions on the left and Files/Git on the right. Each draws the side its panel is on and
  the way pressing it moves the panel (`SidebarLeftOpen`/`Close`, `SidebarRightOpen`/`Close`). The strip
  lives in the shared terminal title bar above the pane canvas; there is no separate workspace bar or
  working-directory/shell title.
  A tab reads as a rail row does: the program mark, the label, then the activity mark beside the close.
  Below 24rem of terminal width the space between marks shrinks before the label gives up
  its last letters. The close target keeps its size. Moving focus to a window or its close
  control brings the pair into view. When the strip resizes or the phone rotates, keep
  the focused window visible, or the selected one when focus is elsewhere.
  Close appears under the pointer (`rowReveal`), the way a browser's does; the active tab keeps it
  visible. There is no rename (double-click only selects) or colour action. Each standalone window or
  split group has one tab, owned by the group's original window; split children do not add tabs.
  The active tab remains selected whichever pane has focus. Selecting another group restores it;
  selecting the current tab retains its focused pane. Window shortcuts traverse these same tabs,
  while pane shortcuts traverse the visible leaves.
  Closing the last window closes its session through the session endpoint.
  **Overflow:** tabs give up width first, the way a browser's do, but only to 128px (`min-w-32`), so
  a label still reads a word rather than "cl…". Past that the tabs scroll inside their own scroller,
  which draws **no scrollbar** — a ten-pixel bar across the labels in a 40px title bar was the
  loudest thing on the page — and fades whichever edge has tabs past it (a `mask-image` driven by the
  scroll position, `data-overflow-start`/`-end`). While anything is out of view, a chevron sits at
  each end of the strip (disabled at the end already reached) and scrolls it by most of its width —
  the fade alone read as a gap rather than as more tabs. A vertical mouse wheel scrolls the strip sideways,
  the active tab scrolls itself into view, and **New window** sits outside the scroller, right after
  the last visible tab, so it never scrolls away with the tabs it adds to.
  The chevrons, New window and Close have 44px touch targets. `touch-targets-pages.spec.ts`
  and `terminal-diff.spec.ts` cover narrow strips, keyboard movement and the file actions.
- **Directional splits** use `lib/terminal/layout.ts`'s binary layout trees, grouped per session in
  `terminal.layouts`. Each new split adds a direct-PTY window above/below/left/right of the focused
  leaf; a new window or agent launch creates an independent tab. Closed leaves collapse their parent,
  and a listing from another browser reconciles missing/new windows. Each group's optional `tab`
  stores its owner; older saved trees recover their oldest live window as the owner. Removing the
  owner promotes a surviving pane. Each split pane has close and **Open as separate window** controls;
  detaching removes that leaf, collapses its divider and selects its new standalone tab without a
  PTY mutation. Dragging a window tab over a visible terminal previews the half nearest the pointer's
  normalized edge (left/right/above/below). A drop moves the existing window or entire source group
  beside that target leaf. The target group retains its tab and the moved window receives focus.
  `split-drop-overlay.tsx` renders the preview; insufficient room shows a blocked preview. Drops on
  the same group are ignored; leaving the pane, cancelling or ending the drag clears the overlay.
  Only the internal window drag type is intercepted, preserving terminal image drops. The split menu's
  **Move window into split** submenus provide a non-drag alternative with the same size checks.
  Pane rectangles and dividers are
  computed separately from the stable flat keyed collection of emulators: changing the layout never
  reparents xterm or reconnects its socket. Every visible pane fits and sends changed rows/columns.
  Controlled pane dimensions fit in a layout effect before composition, rather than clearing WebGL
  in an application animation frame after xterm has painted. The observer still covers font and
  internal-header changes.
  Only the focused pane auto-focuses and sends the `focus` frame. Pointer and keyboard focus capture
  selects a pane before xterm can stop propagation. An active inset rule and pane title identify where
  typing goes; Files/Git follows that pane. Hidden groups continue parsing at their last visible size.
  `split-divider.tsx` supports pointer capture, arrows (Shift for larger steps), Home and double-click
  balance. Pointer moves stay in component state; the final ratio is remembered. Nested minimum sizes
  bound each divider. On narrower viewports existing groups shrink proportionally within the canvas;
  splits that cannot give both new panes usable space are disabled. The split canvas clips output and
  all hosts remain absolutely inset, so an emulator cannot expand its parent.
  A successful create inserts the returned window immediately; a failed follow-up listing cannot
  discard it. Each session's listing revision prevents a pre-create/pre-close poll from replacing
  newer windows. Creation also merges into the latest in-progress divider layout, so releasing a
  pointer after an asynchronous split cannot remove the new pane. The split menu returns keyboard
  focus to the terminal instead of its trigger; the new pane takes focus when its socket attaches.
- The control-key row under the emulator is a run of monospace words on the footer strip, not framed
  keycaps.
- `workspace-tools.tsx` is the Files/Git companion. Its header is two section tabs (`ViewControl`, the
  brand underline, no glyphs) that **split the strip between them** — each `flex-1`, label centred —
  with the changed-file count beside "Git". Two small words at the left edge of a 336px column read as
  a label rather than as the panel's switch. Under that, the Files half is a
  strip with the root path (middle-truncated), **new file** and **refresh** inline, and hidden files /
  new folder / open in Files behind one menu — `file-tree.tsx` draws that strip, and each entry in the
  same folders and pages the Files page draws (`components/file-icon.tsx`), in the colours folders were
  labelled with there. (The Files page's own sidebar is no longer this tree but a fixed list of
  places, `files-sidebar.tsx`.) A file opens over the panel body (`InlineFile`) with no Save in its
  header: a Save on every file opened to be read was a command with nothing to do. The first edit
  brings up a floating bar at the foot of the text — *Unsaved changes*, **Discard**, **Save**, on the
  glass the settings save bar uses (`design-system.md` §2) — and it leaves once
  the file on disk matches again. Ctrl/⌘+S in the editor is the same Save. An edit made during
  a write, including an undo, is compared with the version that landed. Every write checks the
  revision read or returned by the last save. If a checkout changes or removes the file, the
  editor keeps the draft and warns that the file changed on disk. An unsaved edit stays
  with its file across Git, the file diff and a hidden tools panel. Switching to Git still
  closes a clean file. Escape from the diff returns to the editor. Closing a dirty file asks
  before discarding and focuses Cancel. Enter applies only to the focused button inside that
  confirmation, so input to the shell cannot discard an edit.
  Only a visible file editor registers `usePhonePaneBack`. Device Back leaves the diff first,
  then asks before discarding a draft. While saving, the file stays open. A hidden editor
  keeps its draft without taking Back from the shell.
  The Terminal, Git and full editor file trees share `ConfirmRequest` and `ConfirmDialog` for removal.
  The tree reports the result once and keeps the undo action for a move to Trash. Terminal
  announces the question as an alert dialog and starts on Cancel.
  **Open in Files** in the Git and Terminal trees is a link, so a reader can open the folder in a
  new tab. In the full editor, the same action checks for unsaved changes before leaving.
  The second tab is **Git** (`git-tools.tsx`): the repository the shell is in. A strip names the
  branch (with the git mark, and ahead/behind) as a button that opens the branch list, and links
  **Open in Git** to `/git?repo=<path>`. Three chips below it choose the view (`terminal.tools.git`).
  On touch screens the branch, link, view chips, fold controls and file headings each have a
  separate 44px target.
  - **Changes** (`diff-tools.tsx`) is the diff, and only that — *what have I changed?* A strip says
    how many files and how many lines added and removed, with fold-all and unfold-all; then every
    changed file under its name — the status letter in its colour (M amber, A and untracked green, D
    red, R cyan), the directory muted before the file name, the file's own +/− — with its diff below
    it, staged and unstaged halves both shown and labelled when a file has both. Long diffs start
    folded. Fold choices and scroll position survive a visit to Branches or Pull requests
    within the same repository and branch. The list uses the panel's existing status poll.
    While Changes is visible, a change to the list fetches the staged and unstaged diffs and
    one diff per untracked file (the first twenty). `lib/diff-files.ts` splits them by file.
  - **Branches** lists local branches (current one ticked, a branch another worktree holds says
    where and offers nothing) with **Switch**, and remote branches with no local counterpart with
    **Check out**, which makes the tracking branch (`POST /git/checkout` with `local`). A filter box
    appears past six branches.
  - **Pull requests** lists the open pull requests through gh (`/git/github/pulls`), each with its
    number, head branch, author, age, checks dot and draft tag, and **Check out**
    (`/git/github/pulls/{n}/checkout`, i.e. `gh pr checkout`) to try it in this checkout.
    For a matching branch in the visible list, `lib/terminal/checkout-pull.ts` checks the effective
    push repository with `githubPushSource` and `pullFromCheckout`. Status and the current branch
    both abbreviate HEAD. The full commit from `/git/log?limit=1` must agree with both and match
    the request's head exactly before the row says **checked out**.
    gh is asked only while the Git tab is on screen, which is
    also what gives the chip its count. Without gh, or signed out, the view says so and links to the
    Git page, where signing in lives.
  Switching and checking out need `service.control`; a refusal is shown in git's own words. Staging,
  committing, pushing and the rest stay on the Git page: these are the two moves made *from* a
  shell's directory, and the shell's prompt shows the result. A browser that had the earlier Diff tab
  open (`terminal.tools.tab` stored as `diff`) comes back to Git.
  Each rail row and each window tab also carries **the program it is running** as that program's own
  mark (`ProgramMark` in `activity-mark.tsx`, `programProduct` in `product-logo.tsx`: Claude, Neovim,
  Vim, Node, Bun, Python, Go, git, Docker, psql, redis-cli, kubectl and the rest), read off the
  foreground process the backend reports while a window is busy — Codex as OpenAI's mark, the same one
  its toolbar button carries. A shell at its prompt, or a program
  with no mark of its own (`htop`, OpenCode), is drawn as a terminal
  (`public/logos/terminal.svg`, drawn for this product): left empty, an agent with no logo read as a
  window with nothing in it.
  The shared toolbar offers **Codex** and **Claude** (each drawn as its maker's mark — OpenAI's and
  Claude's — with the name as its accessible label and the exact command in its tooltip), **Split
  terminal** (two panes in a window, `terminal/split-glyph.tsx`, with a tooltip: the bar's `+`
  stays New window and New session), Terminal actions and fullscreen. Below 30rem of
  emulator width, Terminal actions carries both agent commands and their exact arguments.
  Fullscreen hides the phone pane bar only while the terminal is visible. Opening Sessions,
  Files or Git with a shortcut, or narrowing the screen with a tool selected, brings the bar
  back so a tap can return to the shell and its fullscreen exit. The two pane shortcuts also
  work while a button in the terminal header has focus after a tap. Session and window
  shortcuts stay with the terminal.
  The window strip reserves room for a readable tab before the other controls wrap.
  Search, snippets and terminal behaviour buttons are absent from the terminal page; search remains
  available through its shortcut. The workspace and standalone panes use one `TerminalActionsMenu`
  (`terminal/actions-menu.tsx`, a `VerbMenu`). Copy selection, Save scrollback, Keyboard shortcuts and
  Clear screen act on the focused pane in the workspace or the console's own pane. On phones
  the workspace gives **Terminal actions** and **Split terminal** a full screen. Selecting another
  window shows its split directions in place. Back returns to that window in the list.
  A standalone pane keeps its short list beside the button on a rotated phone. Clear returns
  keyboard focus to the terminal. Escape returns focus to the menu button. **Open working
  folder** links to the focused directory in Files when known. A standalone pane offers it only when
  given a directory and a handler. Docker consoles keep their own emulator controls. On a phone,
  **Send a saved command** shows each name and command on a full screen. Back closes the list
  without sending input. Deployment
  console toolbars show only Terminal actions and fullscreen, with search available through its shortcut.
  Codex/Claude **run in the focused terminal**: the exact `codex --yolo` or
  `claude --dangerously-skip-permissions` line is typed into that pane's shell with Enter
  (`XtermActions.run`), as if you had typed it, so it starts in whatever directory the shell is in
  and opens no tab. The one exception is a focused terminal already holding a program (`busy` — an
  editor, another agent, a TUI): typed there, the command would be that program's input, so the page
  falls back to the window API and opens a sibling window with the agent, after the native Bash/Zsh
  configuration loads. The backend reads the focused `sourceWindowId`'s directory at creation time,
  including a recent `cd`; the existing pane's running program is unaffected. Missing tools print the
  shell error and leave the shell usable. Unsupported shells report the launch limitation rather than
  silently opening an ordinary terminal.
  Input stays in the shell: there is no separate composer or Workspace/Focus mode. Bundled Bash and
  Zsh startup files install a compact directory/chevron prompt — which also sets the window title to
  the directory (`\W`, `%1~`), the title the tab shows at a prompt — and native Tab completion in new
  windows.
  The Zsh startup also loads the host's `zsh-syntax-highlighting` and `zsh-autosuggestions` packages
  when present (Debian's `/usr/share/<plugin>` or Arch's `/usr/share/zsh/plugins/<plugin>`), guarded so
  an account rc that already loaded one is not wrapped twice, and sets a history file, `HISTSIZE` and
  `SAVEHIST` only when the account left them unset — a bash-by-default account has no `.zshrc`, and
  suggestions drawn from history need one. Full setup installs those packages and writes
  `JD_TERMINAL_SHELL` so a fresh Full install has the ghost text without touching the account's login shell.
  Account profiles and interactive configuration still load; account dotfiles are never edited. The
  login half runs the account's own shell from `/etc/passwd` when it is a POSIX one (bash, sh, dash,
  zsh, ksh, mksh), as ssh does, and then execs the window's shell: a bash account's `~/.profile` —
  where Debian and Ubuntu put `~/.local/bin` — used to go unread by the zsh `JD_TERMINAL_SHELL`
  selects, so a command ssh ran was "not found" in the dashboard. The bundled `.zshenv` also adds
  `~/bin` and `~/.local/bin` when they exist and are missing, as Debian's profile does, for root (whose
  profile does not) and for a PATH line an installer wrote to `~/.bashrc`, which zsh never reads.
  `term.SetupShell` atomically installs readable scripts in the process-owned shared terminal root's
  `.shell` directory, rejecting symlink or foreign-owned directories. A constant login bootstrap passes
  shell and startup paths as positional arguments; unsupported shells retain their ordinary startup.
  Existing running shells are not modified.
  The terminal host is absolutely inset into its output region so its own rows cannot grow its parent.
- `ResizeHandle` is an invisible eight-pixel hit target over each panel's own border. The border is the
  visual affordance, so the layout draws no extra divider. Arrow keys and double-click reset remain the
  non-drag alternatives.
- `lib/terminal/settings.ts` keeps scrollback and behaviour in localStorage — on the screen, not the
  account, because it belongs to the machine you are sitting at. Font metrics are deliberately fixed: user-selectable line height,
  spacing and fonts made the emulator grid cease to be a stable terminal grid.
- `lib/terminal/keymap.ts` is every shortcut, all rebindable. A chord must get past the browser, the page
  and the shell, and no default suits everybody. Ctrl+Alt is the default family (neither browser nor shell
  wants it); Ctrl+Shift is the emulator's own. Matching is on `event.code`, the **physical** key, so a binding recorded on QWERTY
  survives a Romanian layout. Actions carry a **scope** — `navigation` is the page's (it alone knows the
  sessions), `terminal` is the pane's (the compose runner needs copy/paste/search with no session at all)
  — and that split is what stops one keydown being handled twice. `shortcuts-dialog.tsx` is both cheatsheet
  and editor, because a read-only list is opened once and a hidden settings page never. Split creation
  defaults to Ctrl+Alt+Shift plus a direction arrow; pane focus defaults to Ctrl+Alt+H/L/I/K
  (left/right/up/down), and Ctrl+Alt+P cycles visible panes. These appear in that same editable dialog.
  The dialog opens on its title so the first shortcut's tooltip stays closed. Each action
  names its shortcut, **Unbind** and, for a custom binding, **Reset**. The controls wrap
  together when the row runs out of room. Keyboard focus returns to the shortcut when the
  action disappears. Closing the dialog with **Done** also stops recording so the next keystroke
  reaches the terminal. `terminal-ui.spec.ts` checks both paths and restores a default at 320px.
  Ctrl/Cmd+K remains the shell's global command search: the window capture listener opens it before
  xterm receives the keystroke, so opening search does not also alter the shell's current line.

In `xterm-pane.tsx` and the page, load-bearing and easy to undo:

- **New session always opens a direct PTY, held on the host.** New window creates a sibling direct PTY
  and the browser connects each visited window's emulator to that window's opaque id. Each PTY must
  be owned by a host holder rather than by the dashboard
  ([`processes-terminal-github.md`](../../backend/processes-terminal-github.md#sessions-outlive-the-dashboard)),
  so a session keeps running — an agent included — with every browser closed and across dashboard
  restarts, rebuilds and upgrades, until it is closed or its shell exits. There is no idle timeout.
  The listing's `persistent` says whether new holders can be started; `persistenceError` supplies the
  reason when they cannot, shown in a danger notice while existing windows remain usable. The empty
  state disables Open session until protection is available, and the API refuses all new terminals
  and windows with HTTP 503 rather than falling back to a terminal that would end on restart. A host
  reboot ends running terminals. Splits are a browser layout of independent window PTYs; there is
  no multiplexer.
- **A dropped socket reconnects by itself.** A terminal-page pane whose socket closes (the dashboard
  restarting, a laptop waking, the network) retries on its own, backing off from one second to ten,
  and the banner says the session is still running and that it is reconnecting; Reconnect only skips
  the wait. A window that has really ended leaves the next listing, which unmounts the pane and ends the
  retrying. Compose has its own job console and reconnects by job id. A failing listing poll no longer replaces the workbench with an error once it has
  loaded, so a restart does not take the panes down with it.
- **Visited windows keep their emulator and socket while hidden.** A TUI updates the screen incrementally;
  remounting xterm on each window/session switch loses its parser, alternate buffer and unchanged cells.
  The server's last 128 KiB of raw output is not a screen snapshot and may start inside an escape sequence.
  The page retains visited windows until their window/session is removed from the live lists or the page
  is left. `terminal-ui.spec.ts` exercises both renderers across a resize from 1440px to 1200px.
  It leaves through the sidebar drawer and checks that the browser socket closes.
  Window lists are cached per session so switching sessions never borrows the previous session's
  windows while its request is pending. Hidden panes keep parsing bytes and answering live terminal
  queries, but remain inert and retain their last visible grid size. Selection fits and refreshes every
  visible pane and focuses only the selected one; browser visibility/focus changes refresh it even if the dimensions have not changed.
  Showing a pane, returning to the browser tab and focusing the browser window also *resend* its size even
  when unchanged: `sent` is what this tab last said, not the PTY's size, and another browser attached to the
  same window resizes the PTY too. The server ignores a size the PTY already has.
- **`clipboardKey`**: Ctrl+C copies **only when something is selected** and clears the selection as it
  goes, so the interrupt is never more than one keypress away. Ctrl+V returns false *without*
  `preventDefault`, so xterm leaves the key alone instead of sending ^V and the browser's own paste runs —
  arriving through `onData`, where the multi-line confirmation still sees it. Reading the clipboard there
  instead needs a permission Firefox does not grant at all.
- **Clipboard images never enter the PTY.** A capture-phase paste listener on xterm's actual host leaves
  text-only events completely alone, but sends PNG/JPEG/WebP files to
  `POST /terminal/{id}/clipboard`. The handler binds the upload to the authenticated dashboard owner of
  the live session, verifies the declared MIME against the bytes, and chooses the destination under
  `/tmp/just-dashboard/<session-id>` itself. Only the returned absolute path goes through the existing
  terminal socket, with no Enter. The backend container bind-mounts that temporary root at the same path
  on the host; session directories are removed when their PTY ends and old files expire after seven days.
- **Multi-line paste is confirmed, and the guard lives in `onData`.** A pasted block runs every line but
  the last immediately, and Ctrl+V, the context menu and the X11 middle click all arrive as one `onData`
  call — guarding only the Ctrl+Shift+V handler guarded the one route nobody uses. That handler must call
  `preventDefault`: returning false from `attachCustomKeyEventHandler` stops xterm, not the browser, so
  without it the confirmation opened *and* the native paste went through.
- **Direct PTY reconnect uses best-effort shell-history replay.** A direct PTY has no independent screen
  model, so the handler subscribes before resizing and then sends its bounded output suffix — after a
  dashboard restart, the suffix the holder kept, including what was printed while nobody was attached.
  The replay protocol below prevents terminal capability replies from being typed into the current
  prompt.
- **Replies are suppressed while direct-PTY scrollback is replayed.** `CSI c` and friends are the shell asking the
  terminal a question, and xterm answers down the channel a keystroke uses — so replaying a buffer
  containing one typed `1;2c0;276` at whatever prompt exists now and left a column of "command not found".
  The server announces the replay with a `scrollback` frame before the binary snapshot (from the browser's
  side the bytes are identical either way) and the client drops its own output until xterm's write callback
  says the replay is parsed.
- `allowProposedApi` is on because the search addon's match count and highlight-all use xterm's decoration
  API, which is not frozen; without it `findNext` throws and the counter reads "none" over a scrollback
  full of matches.
- **The xterm-6-matched WebGL renderer is the default.** xterm 6's DOM renderer explicitly omits custom
  glyph support, so enabling `customGlyphs` there still leaves box-drawing and block-element characters
  to browser font fallback; that produced disconnected Codex borders and gaps in Claude's block artwork.
  `@xterm/addon-webgl` 0.19 matches xterm 6.0 and paints those structural glyphs to the full cell. Every
  alternate-buffer change schedules a complete refresh to prevent the stale/blank rows seen in the old
  WebGL integration. Context loss disposes WebGL and **fits** the DOM fallback: WebGL floors the cell width
  to whole device pixels and DOM keeps the fraction, so the WebGL-fitted grid ran off the pane under DOM,
  and the box had not changed for any observer to notice. A terminal whose context was lost stays on DOM
  until it remounts. Contexts are rationed by `WEBGL_BUDGET` (8): Chrome keeps sixteen per page and
  destroys the oldest — possibly the pane on screen — and every visited window stays mounted. Each fit of
  a visible pane claims WebGL and moves it to the recent end; past the budget, the least recently fitted
  *hidden* pane drops to DOM and claims WebGL again, before fitting, when next shown. Setting
  `jd.terminal.renderer=dom` in local storage is the diagnostic A/B override. The Canvas addon remains
  absent because its stable release targets xterm 5 internals. Font metrics remain fixed at unit line
  height and zero letter spacing. DOM columns are fitted from the measured font width and the
  actual scrollbar reservation, because xterm's rounded screen width makes the addon's cell width
  depend on the previous column count; returning from a split must restore the same grid at the
  same pane width. WebGL uses the fit addon's renderer metrics. `@xterm/addon-unicode11` keeps
  cursor arithmetic aligned with the Unicode-width rules used by modern TUIs.
- **PTY output and input are binary WebSocket frames.** JSON text frames are controls only. Raw PTY chunks
  go straight to `terminal.write(Uint8Array)` (whose streaming decoder preserves a UTF-8 character split
  across chunks); keyboard and paste strings are encoded once with `TextEncoder`. The backend neither
  decodes nor rewrites terminal bytes.
- **The navigation listener runs in the capture phase and must not skip the terminal.** Bubbling lands after
  xterm has forwarded the keystroke, so Ctrl+Alt+→ would switch the window *and* type an escape sequence.
  The usual "ignore keys while a text field has focus" guard needs an exception for `.xterm`, since xterm
  receives keystrokes through a hidden `.xterm-helper-textarea` — the plain form disables every shortcut
  exactly when the terminal has focus.
- **Shortcuts fire only where the shell has the keyboard.** These chords move sessions and close windows;
  anywhere-in-the-workspace was too wide and could close a window while the operator clicked around the
  file tree. The target must be inside `.xterm`, or nothing focused at all (`document.body` on a
  fresh load, which is the difference between "new session" having a shortcut and not). Any open dialog
  vetoes the lot, because focus sits on the body while one closes. The other half: **every switch hands the
  keyboard back** — window tabs are buttons and keep the focus they were given, so `XtermPane` takes a
  `focusRef` owned only by the active pane, which fits and focuses itself when selected. Background
  socket connections and pending image uploads must not steal that focus.

`tests/browser/terminal-ui.spec.ts` exercises both DOM and WebGL renderers with output exceeding the
server's replay limit, ANSI/UTF-8 split across messages, background terminal replies, resize while hidden,
size resent on every return, a lost WebGL context refitting the DOM fallback inside its pane,
window/session switching, screen preservation, input routing and cleanup when windows/sessions close.
It also checks all four split directions, mixed nested splits, pointer/keyboard divider resizing,
focused-only input, pane shortcuts, reconnect focus, saved layouts, fullscreen and narrow viewport
containment. It also checks pane detachment, one-tab groups, actual tab drags in all four directions,
live overlay movement/cancellation, nested drops and menu placement with unchanged socket attachments.
`tests/browser/terminal-diff.spec.ts` checks the working folder link, menu keyboard focus and the
standalone shell's shorter menu on touch screens in both orientations. It switches panes with
a file draft, exercises Back with the editor visible and hidden, verifies Cancel and Discard,
and delays a save until after an undo. It also checks that only the matching fork and revision
lose the **Check out** button, alongside `lib/terminal/checkout-pull.test.js`.
`lib/terminal/layout.test.js` covers tab ownership, detachment, group docking, drop direction and size
constraints alongside tree reconciliation, geometry and directional focus
without a browser.
`tests/browser/terminal-live.spec.ts` is optional proof against the isolated backend PTY harness:
set `JD_TERMINAL_LIVE_READY` to the ready file that harness writes and `JD_TERMINAL_EVIDENCE` to a temporary
output directory, then run that spec against a production frontend build with `JD_BROWSER_BASE_URL`.
It compares each xterm grid with kernel PTY dimensions after splitting and resizing, checks actual
input routing and the launch command/directory, and records screenshots and video. Its separate
detach/dock test uses real mouse drags, captures each overlay direction and checks native input after
dropping below and beside the target, with one attachment per PTY. Without the
readiness variable it is skipped. `JD_TERMINAL_LIVE_RENDERER=dom` selects the DOM renderer for a
comparison recording; the default is WebGL. The harness setup is documented in
[`../backend/processes-terminal-github.md`](../../backend/processes-terminal-github.md#the-terminal).

**Open-shell links are consumed once.** The page removes `cwd` from the current history
entry before creating the session, preserving other query parameters and the hash. A refresh cannot
replay a launch or recreate a closed session; a later explicit Open shell link can still launch anew.
The link gives the session no title: the prompt names the directory, and a title would have pinned the
row to the folder the shell started in.

**The page has no separate header or workspace bar.** A terminal is the one screen whose content *is* the
viewport. "New session" sits alone in the rail's strip; the emulator title bar contains the two
panel toggles and window tabs, with no shell, user or working-directory title.

**A failed login stays visible in fullscreen.** `TerminalNotices` sits inside `TerminalFrame`, above
the panes. It reports unavailable restart protection, a missing login account and the listing's
`refused` shell. Only the opening session sees its latest failure, for up to five minutes or until
it opens another window. For a shell that closed immediately it shows the account and the last lines the
shell wrote, or names the shell if it said nothing. Only a failure for the default account suggests
changing `JD_TERMINAL_USER`. Long lines wrap. The notices share at most a third of the available
height and scroll by touch or keyboard. That leaves room for a running terminal or, with no
sessions, a pane that scrolls to **Open session**. `terminal-ui.spec.ts` checks a refusal that
arrives in fullscreen and a long unbroken message on a 320px touch screen.
