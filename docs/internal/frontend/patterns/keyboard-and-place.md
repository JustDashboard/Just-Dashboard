# Keyboard and place

A page owns its keys and remembers its place.

## The rule

- **A list page's keys come from `Workspace`** (`components/workspace/`): arrows, Home and End and
  first letters move between rows, Enter opens, Ctrl/⌘+F goes to the page's search, F5 and
  Ctrl/⌘+R refresh its reads, `?` opens the help. Other page-wide keys go through `useShortcuts`.
- **Whoever is typing owns the keyboard.** A field, an editor, a terminal, a dialog, a menu and an
  open listbox take their keys first.
- **Single keys can be turned off**, in every help sheet.
- **Back returns to where the reader was**: the row, the scroll, the search and the filters. A
  filter worth sharing is in the address; a view is `?tab=`, replaced, never pushed.
  When a flow restores a field outside the reading pane or under a sticky footer, `Workspace`
  centers it in the available space and retains that position through hydration. This includes a
  field above the pane after scrolling down to advance. The top edge allows for the four pixels
  of page motion still to come. A field clear of both edges keeps its saved offset.
- **A detail page stays on one item.** Use Back to pick another on the list. The page has no
  previous or next arrows and no Alt+↑ or Alt+↓ shortcut for changing items.
- **On a phone a page of several panes shows one**, under a switcher below its title.

The contract for a keyboard and a screen reader is in [`accessibility.md`](accessibility.md). What
follows is each surface's behaviour.

`components/workspace/` supplies page-owned keyboard commands and place memory to Processes,
Services, Git, Logs, the Docker overview and containers, Docker images, Docker stacks, Docker volumes, Docker networks, Packages, Backups, deployment setup, Audit and the Security
Connections, Logins and Firewall lists. Files retains its existing interaction controller.

A workspace registers its read commands in the command palette's **This page** group. Ctrl/Cmd+F
focuses the page's search field where one is on screen; a box mounted in a pane hidden behind
another is passed over, and with none shown Find is the browser's.
The palette offers Find only for a visible search field. When help opens, it checks for visible
rows and a search field in the current view before it lists their keys.
F5 and Ctrl/Cmd+R refresh the current reads;
Shift+Refresh retains the browser's reload behavior. `?` and the `?` cap open help; there is no
named shortcuts button. One-character shortcuts (`?`, `n`, `t`, a name's first letters from outside
the list) can be turned off in the help sheet; then a list's letters answer only while focus is in
it, and chords with Ctrl, ⌘ or Alt keep working (WCAG 2.1.4).
Arrow keys, Home/End and name typing move between marked visible rows; Enter uses the row's
existing inspect or navigation action. Read-only rows advertise movement rather than an open action.
Inputs, Monaco, xterm, contenteditable elements and open dialogs, menus or listboxes own their keys.
An Escape in a page search clears its filter where supported and returns to the list.
Audit keeps its shortcuts and new-arrival controls in the trail toolbar, preserving the reading
page's opening on its figures rather than adding a context header.

On a phone, **Search** opens from the round button beside the tab bar or from the navigation screen. Cancel and
[Back where supported](../components/overlays-confirm.md#the-phone) return focus to the button
that opened it, even in a browser where a tap leaves focus elsewhere. Ctrl/⌘+K remembers the
control that held focus. From navigation, Back closes search first, then retraces any
groups the reader opened. Choosing a destination closes both, even when only the query changes. Opening either
adds no history entry. Search and ordinary links give the editor the same chance to
[ask before leaving](#drafts-and-navigation-failures). A link that opens another tab or
downloads a file leaves the current editor in place.

Page-wide keys go through `useShortcuts` (`hooks/use-shortcuts.ts`): written as the help prints
them, guarded by `isTypingTarget` and `keyOwnedElsewhere` (`lib/keys.ts`). The proxy section's `t`,
Shift+R, `/` and `g` then s, c or p are its layout's; Sites' `j` and `k` walk the list only while
focus is in it.

| Surface | Behavior |
| --- | --- |
| Processes | Pause stops scheduled inventory reads; changing the question (a search, a chip, a workload) and explicit refresh still read it. Ranking and row-count changes retain the live table, its scroll and its last readings while fetching; its footer describes the ranking that actually answered. Pointer inspection, row focus and open menus or details hold the returned order across Live, PM2, Services and timers while readings update. Exited identities disappear and new ones follow the held rows. Leaving inspection releases the ranking; explicit Live refresh or a changed filter/focus choice also releases it. Live identities include PID and creation time; signals retain the existing confirmation and identity checks. Escape clears the search, then the workload, then the held order. A row new since the last read rises once; a changed filter is a new list, not arrivals. Cron row identities exclude disabled state and line position, so enable/disable updates the same row and toggle without losing focus. |
| PM2 | The application table has the shared row navigation and place memory; Enter opens a row's application page (`/processes/pm2/[app]`; `?app=`, which opened the sheet, redirects there). Back returns to the list with its filters. Escape clears the search, then the application chosen on the band, then the state chip. A row that arrives with a poll rises into place, and a restart count that moves rises with it. |
| Services | The unit list keeps reading every five seconds; a row is a unit by name, so focus and place survive a read that reorders it. Escape clears the search, then the startup chip, then the state chip. The palette's **This page** group toggles the failed units. A new unit rises once; an existing unit updates its state in place without replaying its arrival. A changed filter is a new list, not arrivals. |
| Docker networks | Both tables have the shared row navigation; Enter on a network row opens its page (`/docker/networks/[name]`; `?network=<id>`, the address of the sheet it replaced, redirects there) and on a container row its page. Escape clears the search, then the network the containers table is narrowed to, then the containers chip, then the owner chip. The palette's **This page** group toggles the unused networks. A new network or container rises once. A network's page keeps its view in `?tab=` (replaced, not pushed, so Back leaves the network; `?tab=inspect` opens Configuration on Inspect). It has no rail and no Alt+↑ / Alt+↓ walk since 0.9.22: the network is the whole page, and the list is one press back. |
| Git | Commit messages are session drafts per checkout and clear after a successful commit. Alt+Up/Down and the adjacent-file buttons walk changed files. Escape closes the preview and returns focus to its file. The repository list has the shared row navigation and place memory. Find targets the search on History or Branches; Escape in the Branches search empties it before it leaves the box. After Switch, Check out, a merge, a branch made or renamed, or a tag made, a keyboard left on nothing lands on that row once the list is read again (after any dialog has gone); after a delete or Match origin, or where the search hides the row, on the Branches search. Cancel on a create row returns it to New branch or New tag. |
| Logs | Source and mode changes, run handoffs and settled filters become history entries. Typing settles after 400ms; submission commits immediately. Back/Forward rebuild the question from the URL. Consoles remember the opened and active record and following state in memory. Opaque content/position identities match fresh responses, distinguish repeated records and retain no raw log text in Web Storage. F3/Shift+F3, n/N and visible match buttons cycle search hits; opening or walking a line stops following. Refresh reconnects or searches in place. |
| Docker overview | ↑ and ↓, Home and End walk the container cards and then the project cards (each card's name is a workspace item), and a name's first letters find one; Enter opens it. The activity rows are links Tab reaches, and no key walks them. The table of every container is the Containers page's: the palette's **This page** group opens it narrowed to the failing containers. Refresh reads the containers, stacks, disk figures and events. |
| Docker containers | Returning from a detail restores the list's focused container and the sheet's scroll position (the list scrolls with the page since 0.9.2, its heading held to the top). A row's stop is its name; from `xl` the box that chooses it comes before. Escape in the search, with words in it, clears the words first; elsewhere it lets go of the chosen containers first, then the search, the project and the state, and while a bulk verb runs it lets go of nothing, in the search either (a search or filter changed by hand mid-run is a new list, and lets go of the choice, its failures included). On the bar of chosen containers (drawn outside the page's element) Escape lets go of them too. The bar's verbs are in the palette's This page group while any are chosen and no verb is running. When the bar closes, or a run ends with it still up, and the keyboard is on nothing (it was on the bar, or the palette or a dialog whose opener has gone), it goes to the bar's verb again if something failed (to Clear where that verb reaches nothing now), else to the first chosen container still listed, or after a Remove to the box that chooses everything shown; where the list has gone (a Remove that emptied it, then or with the socket's next frame), to the empty state's action, the search, or the page's first control. That watch ends with the page: a container opened from the list at once is not handed the list's landing. Name typing selects a container. |
| Docker volumes | A row opens the volume's page (`/docker/volumes/<name>`); `?volume=` redirects to it. Rows support keyboard movement and name typing; Enter opens the page. Escape in the search clears what was typed; elsewhere it lets go of a bulk choice first (from `xl`), then clears the search, then the holder chosen from the menu, then the chip, and does nothing while a bulk delete runs. Pointing at Reclaim with a mouse, or reaching it with the keyboard, washes the rows it would delete (a tap does not, and a button taken away takes its wash with it). A volume new since the last read rises once; container state changes update the rows in place from the containers socket. A volume's page is the whole page since 0.9.22, with no rail and no walk; its open view is in the address as `?tab=` (replaced, not pushed). |
| Database account | `/databases/<id>/access/<account>` replaces `?tab=` for a view. The page's Back link returns to the Access list with its search and chip. With unsaved edits, leaving the page follows the [draft checks](#drafts-and-navigation-failures). |
| Docker stacks | A stack is one card that opens its page; nothing unfolds under it, and a stack's containers are rows on that page. The stack list is read again the moment the containers socket reports a container whose state or health changed, so a card updates in place rather than up to fifteen seconds later. Escape clears the search, then the stack the band narrowed to, then the state chip. Back returns to the filtered stack list. |
| Docker images | The list (since 0.9.22 a grid read as a table, its heading held to the top) has the shared row navigation and place memory; a row's name is a link to the image's page (`/docker/images/<id>`, the id's 64 hex digits) and Enter on it opens it; from `xl` the box that chooses the row comes before it. `?image=` from an older link lands on that page. Escape in the search, with words in it, clears the words first; elsewhere it lets go of the chosen images first, then the search, the registry answer chosen in the menu or the verdict, and the use chip, and while a bulk verb runs it lets go of nothing. The bar's Pull and Remove are in the palette's This page group while any image is chosen, as Show images with an update is while there is one. Refresh reads the images, the disk figures and the containers; it does not ask the registries again, which Check now does. A pulled image rises once into the list. On an image's page `?tab=layers\|configuration` names the open view (the Overview is not said) and is replaced, not pushed; `?tab=history` from an older link opens Layers with every step listed and `?tab=containers` the Overview. Since 0.9.22 it has no rail and no walk: the list is the back line's way. In Layers a step's row name is its keyboard stop and Enter or a press reads that step beside the list (on a phone, as a page with the way back). On a phone focus moves to Back. The arrow and the phone’s Back gesture both restore focus to the selected step once the list is visible. Closing the detail by filtering leaves focus in the filter. Escape clears a nonempty Layers or Inspect filter. A reference in the address (`ghcr.io%2Facme%2Fapi%3Amain`, one escaped segment) is resolved and replaced by the image's own address. |
| A GitHub repository's Pull requests and Issues | The list beside the one read: ↑ and ↓, Home and End walk the rows from a row (the page's `Workspace` takes no row keys), and Enter reads one beside the list (`?pull=` / `?issue=`, pushed, so Back steps back through what was read). The state and label the list is filtered by are in the address too (`?state=`, `?label=`), replaced, and left behind with the view. Below `lg` there is no bar: the list is the page, and a row opens the one read as a page of its own with `PaneBack`, which takes the keyboard; the back arrow gives it back to that row, and is the browser's Back only when the list is the step under it (`components/github/repo/list-workbench.tsx`). |
| Packages | A package is a page (`/packages/[name]`), so Back returns to the list and its place; `?package=`, which opened the sheet, redirects there. Installed/update rows and cards and Add software results support keyboard movement; Enter opens the package's page and never starts an install. A dependency opens on the same view and Back returns from it. Refresh reads inventory and updates on the list, and the package and the inventory on its page; it does not refresh the package-manager index or start an install. The session-scoped software-group filter opens Installed, clears search and selects Everything to include dependencies. Escape clears that group before the search. Commands copy only, while service and file choices link to their existing pages. |
| Backups | `?run=` selects a shareable, remembered run on the job page. Each archive remembers its filter, opened state and selected paths for the tab. Shift+click and Shift+Up/Down extend a range; Ctrl/Cmd+A selects visible entries. In the archive filter, Escape clears the text first. Within the archive, Escape clears the selected paths before leaving the run. Restore retains its existing review and confirmation. |
| Deployment setup | `?step=source\|project\|runtime\|variables\|review` lets browser history traverse the source and configure steps. Back to source keeps the inspected flow; explicitly changing the source retains the existing discard behavior. Step visits restore field focus and scroll without storing field values. Existing flow persistence and memory-only unsaved secrets remain authoritative. |
| Audit | Username, action, failed-only and offset are URL questions. Settled edits create one history entry; pagination commits immediately. Polls update current rows in place, while new entries wait behind a counted Show button. |
| Security lists | Connections (`q`, `scope`), Logins (`q`, `failed`) and Firewall (`q`, `ruleAction`) expose URL filters and restore them on Back. Firewall reserves `action` for the rule a link asks the editor to propose. Connections and login history hold newly arrived identities until Show is pressed. Existing readings update and removed rows disappear. Login row/place memory stays in RAM because a failed username can contain a mistyped password. Firewall row numbers remain readings rather than mutation identities. |
| External checks | Below `md`, opening a result on `/network/external` pushes `?check=<id>` and focuses *Back to checks*. Back returns to the same row by ID even if a poll has moved it. On a direct link, *Back to checks* removes `check` in place. A missing or expired check never selects another result. |
| Canvases (the server map, the databases map, a database's Diagram, a drawing) | Click open ground or Tab to the canvas. The arrows slide the picture 48px, 240 with Shift (`PAN_STEP`), and stop while 48px of it is still on screen. Walking onto a box or a system's frame picks nothing, and it shows the focus ring: the arrows go on sliding the canvas until Enter picks it, as a click does. Then they move it 8px, 40 with Shift (`MOVE_STEP`), and the move is saved as a drag is; Enter again opens a picked box. On the Diagram they move the selected tables, on the grid when it snaps; a locked layout only slides. On a drawing, Excalidraw moves a selection (1px, 5 with Shift) and the arrows slide it only when nothing is selected. A field, a dialog or a menu keeps its arrows. Escape lets a pick go and leaves the keyboard on the canvas. The model is `components/map/canvas-keys.ts` (`canvas-keys.test.js`); the legends at the foot of the inspectors say Enter, the arrows and Shift's longer step through `Keycaps`, and wrap rather than hide one. |
| Metrics | Clicking a chart or pressing Enter/Space pins the shared instant. Left/Right, Home/End and the host page's adjacent-sample buttons move it. Each chart shows pinned values and ignores pointer movement until released with Escape or Release moment. The host page links to the journal's History view for the minute on either side, from a strip that appears only while a moment is pinned and holds at the top of the scroll. Drag zoom and the existing live pause remain available. |

Place memory stores row identifiers, field indices and scroll offsets, never field values or server
row payloads. It is session-scoped except for the Logs and Login workspaces, which use RAM.
The default workspace path is captured on arrival so an inactive cached route cannot adopt another
page's URL as its storage key. Deployment steps and log questions supply their own keys; log query
parameters are sorted so rewriting the same question cannot reset its place. Explicit refresh rereads
specialized log views in their own pane, while live/history consoles keep their place memory. Restoration
waits for visible rows and scroll regions, retries cached-route reveals and late hydration replacements,
and stops after two seconds or any pointer, keyboard or wheel interaction. It runs after Next's route
focus, and a SidePanel inside a workspace returns
focus through the workspace's remembered row when its original trigger is no longer mounted.
On navigation, cleanup writes any pending scroll offsets from the last scroll event. A loading
view that received no focus or scroll leaves no position behind, so the first scroll in the loaded
list sticks. The container inventory and a VPN tunnel verify both scroll and row focus on Back.

`useFilterHistory` owns only its named URL parameters and leaves other handoffs intact. Native
history writes pass application state rather than copying Next's private history markers, so
`useSearchParams` stays synchronized. Files also preserves its own folder marker when Next rewrites
the same entry, so a router update cannot reset the Back/Forward trail. A different address or
an explicitly supplied marker keeps its own state. Files reads the native path with the history
position so a paste just after Enter cannot run against the previous folder while the router
catches up. `useHeldList` keeps only identities in React state;
it never stores audit, connection or login responses. The shared crosshair remains an external store;
only its overlays subscribe to moving instants, while charts subscribe to pin status.

Verification lives in the existing page browser specs (tests prefixed `workspace:`) and pure tests
for row navigation, held ordering, range selection, log identity and pinning. The Files history
spec waits for each destination address before the next traversal, because retained listing rows
can still describe the previous folder while native history is moving. Run
`scripts/test-changed.sh <base>` against a production frontend built from the task worktree;
`JD_BROWSER_BASE_URL` selects that worktree's loopback server.

## Drafts and navigation failures

Each editor decides which destinations would drop its draft.
`useRouteGuard` (`hooks/use-route-guard.ts`) checks ordinary links and, by default, asks
when the path changes within the dashboard. A command that opens a page must call
`holdNavigation` (`lib/link-guard.ts`) before changing the address, as Search and the
database connection switcher do. If it returns true, stop there. A page editor holds the
destination. Pass the action as the third argument to resume a specific operation, such as
replacing the current view in nginx Configuration.

The topmost `guardOverlayLinks` handler runs before page guards. A draft sheet can receive a
local path with its query and fragment. On **Discard**, release the sheet's guard and call
`holdNavigation` again so the page underneath can protect its own edits. Commands without a
page, custom callbacks and external links supply no destination. A dialog waiting for or showing
a [one-time result](../components/overlays-confirm.md#protecting-one-time-results) always drops
the attempt and keeps the value in the dialog.

Back and Forward can ask the same question when the browser lets the page cancel a move
within the current document through the Navigation API. A phone screen that owns Back
gets the first step. On confirmation, `guardHistory` returns to the chosen entry by key,
preserving forward history even when two entries share an address. For a reload,
closing the tab or leaving the document, `useUnloadGuard` requests the browser's own
warning. The browser decides whether to show it. These checks do not retain a draft
after its editor unmounts.

Editor-owned board Back and resource-link navigation drains every dirty snapshot through
acknowledgement; further edits during a save must also be acknowledged before those controls leave. Failed save/duplicate attempts retain the workspace and
its leave warning. Drawing documents also retain dirty snapshots and their original
revision in RAM across every SPA exit, including sidebar, palette and native history navigation.
Returning waits for the previous editor's outstanding save to settle before restoring the retained
snapshot; later acknowledgements update the saved revision without clearing newer edits. Raw proxy
editors retain each dirty buffer and its original content revision per engine/path, so Back closing
a query-selected editor and Forward reopening it preserves the draft. The shared unload guard
stays active even while these editors are closed or their pages are unmounted. Explicit discard,
successful save/deletion and `jd-working-state-cleared` clear retained contents. Cleanup increments
a generation so an old request cannot recreate or remove a new account's draft. These buffers are
never persisted in Web Storage and a confirmed reload discards them.

Git file drafts stay in memory per checkout/path across SPA previews, with an unload guard across
repositories. Cron builder drafts keep their captured crontab revision in memory per account. Their
explicit Close/discard and sign-out paths clear the retained content. File Cut clipboard entries are
removed only for successfully moved sources, preserving canceled, skipped and failed items.

## Phone panes

Below 660px of available width the Git workspace shows one pane at a time. A switcher under the page's
title picks Changes, History, Branches, GitHub or Files. Pressing a row opens its preview as a full page
with the switcher hidden and a back arrow in `PreviewHeader`. `pick` closes an open preview there, so anything
that asks for a list shows it. The branch graph has no tab strip to live in on a phone and is also in the
More menu. The hardware back button still leaves the page rather than closing a preview.

That layout is `components/phone-panes.tsx`, and a page with several panels uses its parts rather than
stacking them: `paneShown(shown, until)` on each pane (hidden below the break while it is not the one
picked, untouched from the break up), `PaneBar` under the page's head and `PaneBack` in the head of a
page a row opened. The page keeps its own state for which pane is shown, and the frame is held
to the window below the break so the active pane fills the height down to the tab bar.

`PaneBar` is one capsule track across the page with the pane on screen as its lighter part. A stop is a
word, with its glyph beside it once every stop has the room, and a count after the word. Stops that do
not fit scroll inside the track, and the picked one is brought into view. It is a `nav` of buttons with
the stop on screen `aria-current="page"`, each 44px to press, and it is not drawn from the break up. The
foot of a phone belongs to the product's tab bar, so a page never puts a second bar there
([`../shell.md`](../shell.md)).

For a local detail that replaces a list on phones, connect `usePhonePaneBack` to the visible
return control or the editor. A hidden pane releases the step. The hook creates no history
entry. Leave URL-backed panes to the router. See [Phone Back](../components/overlays-confirm.md#the-phone).

| Page | Break | Stops | Opens on |
| --- | --- | --- | --- |
| Git workspace | 660px available | Changes, History, Branches, GitHub, Files | Changes |
| Assistant chat | `lg` | Chat, Chats, What it read (and Settings on the assistant's own page) | Chat |
| `/logs` | `md` | Log, Sources | the log |
| `/network/firewall` | `md` | Rules, Activity, Defaults | Rules unless `?tab=activity` or `?tab=defaults` asks for another pane |
| `/network/tools` | `md` | Tool, Every tool | A tool link opens Tool. Every tool sets `?tab=catalogue`, so Back after a Search choice restores the filtered catalogue. |
| `/files` | 680px available, 1024px on touch screens under 30rem tall | Places, Folder, Details | the folder |
| `/files/editor` | `lg` | Files, Editor | the editor |
| `/deploy/[id]/logs` | `md` | Requests, Insights, Output, Events | the view the address or the project asks for |
| `/terminal` | 616px available, `lg` on landscape touch screens | Sessions, Terminal, Files, Git | the emulator |
| A Remote Desktop session | `lg` | Screen, Tools, Computers | the screen |
| The databases map | `lg` | Databases, Map, Inspector | the canvas |
| The server map | `lg` | Systems, Map, Inspector | the canvas |
| A deployment run | `lg` | Logs, Steps, Step details, plus Summary on touch screens under 30rem tall | Logs while it runs, else Steps (how it ended over its steps) |
| A database's Logs | `lg` | Live, History, Insights, its queries and the source's own views | the view the address or the tab last read |
| A GitHub repository's Commits | `lg` | Branches, Commits | Commits by default. Branches keeps `?tab=branches` on reload and Back. A press on a branch shows its history |
| A GitHub repository's Actions | `lg` | Workflows, Runs | Runs (picking a workflow returns to them); no bar when there are no workflows |

Logs and the tools run to the screen's edges below `md` and open on the thing the page is for; picking a
source or a tool returns to it. Logs keeps its tablet layout from `md` to `lg` (the rail stacked over the
lines, the page scrolling), which was a choice made for a request record's chart. *Hide the sources* is a
wider screen's toggle and is not drawn on a phone, where the bar reaches the sources whether or not they
were hidden at a desk. `tests/browser/phone-panes.spec.ts` holds both at 390×844 (the working control in
view without scrolling, the switcher right above its pane, every row reachable), a tablet's stack and a desk's columns;
`git-panel.spec.ts` and `database-assistant.spec.ts` hold the two that came first. A deployment's Logs
has its own strip above the pane. Below `lg` a request opens in place of the list, with `PaneBack`
to return to it (`deploy-logs-page.spec.ts`). In a deployment run a step opens with focus on its
heading. Back from *Step details* restores the list's position and focuses the selected step.
Back from *Summary* returns to the previous pane (`deploy-run.spec.ts`).
The terminal keeps a hidden emulator's socket and grid and fits it again
when shown, and a session keeps its connection and its size while another pane is up
(`features/`). A detail page (a container, a process, a stack) is one pane that scrolls as a whole.

Both maps keep the canvas mounted below `lg`. Opening the list (`?pane=list`) or Inspector
(`?pane=inspector`) from Map pushes one history entry. Switching between the two replaces it.
Back or the Map button uncovers the same selection and viewport. Forward reopens the last pane.
On a direct link to a pane, Map removes `pane` in place so it cannot take the reader off the page
(`components/map/pane-navigation.ts`).

Files keeps its pane against the folder it was picked in, so arriving at a folder by any route (a place,
a crumb, Back, a search result) shows the listing without an effect to put it there, and a place that is
already open is still shown when picked. In the one-pane layout, Back, the path, Find,
New and More share one row. In this single pane a tap opens a folder. A file takes two presses,
the first to select it. With a selection in progress or a modifier held, a folder press selects
it too. A tap on **More → View → Tiles** switches to the grid.

The full editor and Terminal follow the visible viewport as a touch keyboard opens or pans.
The editor gives the header and the switcher's space to the file while typing with less than
300px left. On a landscape phone with at least 616px of workspace width and less than
240px of height, Terminal moves its pane controls to the header to leave the prompt visible.
The bars return when the keyboard closes.
To move or copy files by touch, use Cut or Copy on the selection bar or long-press an entry.
Paste is on the clipboard bar and in More. Places and Details stay on the phone's pane switcher
even when hidden on desktop. The file tree and editor stay mounted while switching between them,
so browsing the tree preserves an unsaved draft. Picking the current file returns to the draft.
Picking a different file asks first. Where the browser lets the editor intercept Back, open
layers close before the editor asks to leave an unsaved file. Back or Cancel on that question
keeps the draft and its guard. *Discard and leave* continues to the requested history entry.
`files-ui.spec.ts` taps through the menu at 390×844 with motion enabled and reduced.
It also checks the wider controls at 844×390 and the Details drawer at 1024px.

A database's four workbenches are on it too, through `components/database/workbench/chrome.tsx`
(`WorkbenchFrame` takes the bar as `bar`, and it stands under the head every one of them shares). The frame's measured width decides when to show the bar. `useSideColumn` in
`database/workbench/chrome.tsx` keeps the rail beside the work while the work keeps at
least 480px at normal size. At 200% text the work needs 960px. The saved rail width
stays in CSS pixels.
SQL Query also switches to one pane on a touch screen under 30rem tall. The editor and the result
grid then take turns using the whole frame. `until="measured"` keeps the bar available whenever
the frame needs it, even above `lg`.

| Workbench | Stops | Opens on |
| --- | --- | --- |
| Data, SQL | Tables, Rows, Details | the tables with none open, else the rows; a row's card opens Details |
| Data, MongoDB | Collections, Documents | the collections with none open |
| Data, Redis | Keys, Key (Keyspace with none open) | the keys with none open |
| Query, SQL | Editor, Results, Saved, Assistant where it is offered | the editor; running or explaining shows Results |
| Query, MongoDB | Collections, Aggregations | the collections with none open, unless the view needs none |
| Query, Redis | Console, Commands | the console |
| Schema | Objects (Collections on MongoDB), then Table, View, Dictionary, Object or Schema | the tree with nothing chosen |
| Diagram | Diagram, then Table, Relation or Tables | the canvas |

Under 480px of frame the table editor's rows are cards (`data/row-cards.tsx`: a row's first two columns
over a mono line of the rest, one 3.25rem height in every state) and the row panel is their detail, so
nothing is read by scrolling sideways; a new row is staged and opened in the panel, since there is no
grid to move to it. `database-data.spec.ts`, `database-query.spec.ts`, `database-schema.spec.ts`,
`database-mongo.spec.ts` and `database-redis.spec.ts` each hold their own at 390×844.
