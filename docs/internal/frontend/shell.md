# The shell

Routing, the shell around every page, the sidebar, the phone's tab bar, sign-in, the hub link, command search and the
editor. The component map that used to close this page is in
[`components/README.md`](components/README.md), and the chart notes are in
[`components/readings.md`](components/readings.md).

The App Router's `page.tsx` entry points (`find frontend/src/app -name page.tsx` counts them) include
nested database, Docker, proxy, security, and deployment workflows plus `/login` and `/welcome`. Most page modules are client components; the three
deployment detail/new wrappers remain server components and hand interaction to client components under
`components/deploy/`.

**A route imports its page from a module that is that page's alone.** The bundler keeps a module
whole: it drops neither the exports a route never names nor what they import. So a folder index that
re-exports several pages, or one file that holds several, hands every one of them to each route that
names one. The database section did both until 0.8.6 (`ops/index.tsx` over thirteen pages, the eight
settings pages in one `ops/settings.tsx`, `mongo/index.tsx` and `redis/index.tsx` over the engines'
pages): a settings page loaded 2.2 MB of entry JavaScript, half of it other pages and a chart library. Each
route now names its page's own file (`ops/settings-version-page.tsx`), what the settings pages share
is `ops/settings-frame.tsx`, and `ops/page-modules.test.js` walks every database route's imports and
fails when two routes share a page module or one reaches another's. An index over small shared parts
(`database/kit`) is not this: every page that imports it uses most of it.

## What a page brings, and what it costs at rest

`bun scripts/page-weight.ts` opens every route with its fixture against a running build and prints what
it sent (JavaScript, styles, fonts, reads) and what it did in thirty seconds while nobody touched it
(times React changed the page, components drawn, reads). `--compare before.json` sets a run beside an
earlier one. Run it before and after a change to the shell, a provider or a shared component. Six
rules keep the figures where they are:

- **The shell carries what every page draws.** What a few pages need arrives with them. The motion
  library comes through `lib/motion-library.ts`, which only a component that moves something imports;
  a remote session, its dock, the dock of a running conversation and the update notice are read when
  there is one (`remote-desktop/held-sessions.tsx`, `remote-desktop/held-dock.tsx`,
  `assistant/agent/dock-slot.tsx`, `update/update-notice-slot.tsx`); the shell reads the colours of
  folders from `components/folder-colours.tsx` and leaves the file drawings to the pages with files.
  The shell stands above the page's error screen, so a part of it that throws takes the window and a
  live session with it. Such a part is read with `useLatePart` (`hooks/use-late-part.ts`), not
  `next/dynamic`: a tab left open over an update asks for files that are gone, and there the part is
  only missing until the next page, the line or the reader's *Try again* asks once more. What the
  reader asked for says that it could not be loaded, with *Try again*: a session's page and the
  Guacamole client it draws the screen with, the held sessions, the update notice. A session whose code
  or client never came was never connected, so it is let go when its page is left.
- **A page is fetched when its link is about to be pressed.** `components/link.tsx` is Next's link
  without its prefetch of every link in view, which cost up to 46 requests a page and saved the press
  nothing. `lib/routing/link-intent.ts` listens once, on the document: a pointer or the focus that rests
  on a link, a mouse button that goes down, or a finger that is lifted where it came down (not one that
  scrolls) fetches the page's code. The router keeps it for an
  hour (`staleTimes` in `next.config.ts`), so a page opened again asks the frontend's server for
  nothing. It is the names of a page's scripts, the same for every account; the readings are not in it.
  A tab that outlives an update holds the old build's: once the update report, read every five minutes,
  is answered by another build (`lib/routing/server-build.ts`), a press on a link loads the page anew.
  While the tab has something a load would end (a remote session, an answer being written, a secret
  typed and not saved) it stays in the app instead
  ([`patterns/data-flow.md`](patterns/data-flow.md#remembered-answers), *What a caller has to know*).
  The same listener asks for what the page reads first (`readAhead`,
  [`patterns/data-flow.md`](patterns/data-flow.md#remembered-answers)).
  ESLint refuses `next/link` anywhere else.
- **A time that runs draws its own words.** `useClock` and `ClockText` read one timer per pace for the
  whole page and draw again when the words change. `useNow` draws its component on every beat, so a
  list or a page must not hold it.
- **A chart is written in one pass** ([`components/readings.md`](components/readings.md)).
- **React has somewhere to wait.** The root layout has a `Suspense` around `<body>`. Without one, a
  document whose shell code is still arriving is drawn, found incomplete and started over without a
  pause, hundreds of times a second on the slowest devices. It stands around the body and not in it:
  inside, the server sends any page over 12 KB hidden, with a script to reveal it.
- **No rule searches a page or its blocks with `:has()`.** Where the thing that has it is that large
  (`main:has(…) .title`), whatever is added to it or taken from it has all of it restyled, some 1,500
  elements for one figure. The part that is searched for says it instead, with a ref and `mark`
  (`lib/mark.ts`): the line that names a page spreads `NAMES_PAGE` (`components/names-page.ts`), which
  marks the pane `data-named`, and a phone's title goes by that; `Hold` marks its block `data-holds`.
  ESLint refuses `data-identity` written by hand. On a row, a control or a header `:has()` is fine.

`tests/browser/page-cost.spec.ts` holds the second and the last two, `hooks/clock.test.js` the third,
`tests/browser/metric-chart.spec.ts` what a chart does under the pointer. The files a spec makes
unreadable are named with `forgetCode` (`tests/browser/missing-code.ts`).

## The shell

The window has one ground and three things on it.

| | On a desk, from `xl` | On a narrow window or a tablet | On a phone |
| --- | --- | --- | --- |
| Navigation | the sidebar, a sheet of glass 10px in from the window's edges | a strip at the top that opens the sidebar as a drawer | a tab bar at the foot, and *More* for the rest |
| The page | on the window's ground, with no frame round it | the same | the same, one screen at a time |
| What floats | menus, dialogs, the save bar, docks | the same | the same, above the tab bar |

`(dashboard)/layout.tsx` owns `CommandPaletteProvider`, `SelfUpdateProvider`, `NavScopeProvider`,
`SidebarProvider` + `AppSidebar`, `MetricsStream` — which renders nothing and exists to hold the
metrics socket open for the whole shell, so Overview's charts keep filling from other pages — and
`SavedFolderColours` around the page. Its read in `files/file-places.tsx` shares `/files/places`
with Files, Trash and the connection form for file databases. Changes to paths, bookmarks and
colours refresh it for all readers. The picker lives in `files/folder-colour.tsx` so loading the
shell does not load its menu and swatches. The layout also owns
`HeldSessionsProvider` with `HeldSessionsHost` after the page, which draw Remote Desktop's sessions
so they stay connected across pages (the session page only names which one is shown). Its
redirect to `/login` is convenience, not a control; every API call behind it is authenticated server-side.
The authenticated workspace is keyed by account ID. Session recovery for a different account remounts
its providers and pages after account working-state cleanup, removing mounted editor buffers and held
sessions. Recovery for the same account with unchanged permissions keeps those mounts and their drafts.
A change in role or capabilities remounts the workspace too. A session change announced by another
tab hides the workspace until the new session is known and remounts it even for the same account.

**The pane inside `SidebarInset` owns the scroll.** A page can ask for the remaining height
(`<Page fill>`). Keep `data-workspace-shell-scroll` positioned. It contains absolutely positioned
form inputs and screen reader text so they scroll with their rows. If they extend the outer
`main`, a section link can move both containers and leave part of the phone screen blank.
For the same reason, the vertical scrolling utilities inside the shell establish a local
positioning context in the base layer of `globals.css`. Explicit positioning still wins.
At the last row of a tall database page or container tab the shell must stay in place, even
if a chart has a visually hidden table at the bottom. The Usage checks in
`tests/browser/container-page.spec.ts` cover both widths.

**The first Tab on every page is "Skip to content"** (`SkipToContent` in
`(dashboard)/layout.tsx`). It stands above the window until it has the focus. Enter moves the
focus to the page's `h1` rather than the address, so a screen reader says which page this is and
the next Tab is the page's first control. The heading holds a `tabindex` only until it loses the
focus. `<main>` is never focusable: a click anywhere in a focusable `<main>` would move the focus
to it, and the browser scrolls with the keyboard from the focused element outwards, which would
take Page Down away from the pane that was clicked.

**A table comes fully on screen before its rows scroll.** A capped table (`max-h-[calc(100svh-22rem)]`
and the like) is sized to fit under the page's header, so with the page anywhere but its top the
wheel would scroll a grid half below the fold. Every `ui/table.tsx` container listens through
`hooks/use-reveal-on-wheel.ts`: when the wheel would scroll its rows while the shell's scroll (or a
dialog body's) clips part of it, the page first moves the smallest distance that shows the whole
container — `lib/scroll-reveal.ts`, 12px clear of the edge, its top when it cannot fit — and holds the
wheel while it glides, so the rows stay still under the reader. A wheel past the table's end already
scrolls the page and is left alone, as are a table with nothing to scroll, sideways and Ctrl-zoom
wheels; reduced motion jumps rather than glides. The database `DataGrid` fills its frame and has no
page around it to move.

From `xl` the rail stays open if the shell has 80rem available. When text grows without a
viewport resize, the rail yields its width to the workspace. A strip at the top then opens navigation.
`SidebarProvider` ignores the old `shell.sidebar` preference and
Ctrl/Cmd+B leaves the rail in place. There is no collapse button across the rail's edge, so Back
and the first workspace controls keep their full targets. When the rail is hidden, Ctrl/Cmd+B
or the button in the strip opens navigation. The `<header>` above `<main>` gives the strip 48px
plus the top safe area. It stands on the window's ground with no line under it. Below 18rem of
strip width compact spacing keeps that height even with enlarged text. Search, the navigation
button and the linked server switcher have targets at least 44px tall. The version follows the text
size when it fits, and below 18rem it stays available to screen readers. There navigation opens in a
drawer. The drawer adds the leading inset to the rail width and leaves a strip of backdrop.

### The phone's tab bar

A phone has no strip. Its navigation is one bar at the foot of every page: *Overview*, *Projects*, *Files*
and *More*, with a round *Search* button beside it. The rules of how it looks and when it gives way are in
[`foundations/layout-phone.md`](foundations/layout-phone.md#the-tab-bar).

- **It follows the account.** A tab for a section the account may not open, or keeps out of its sidebar,
  gives its place to the next page of the rail. The tabs do not change as the reader moves, because a bar
  that changes cannot be learnt.
- **It is a landmark of links**, named *Main*. The page's own tab carries `aria-current`. *More* is a button,
  because it opens a screen rather than going to a page.
- **A page outside the first three lights *More*.**
- **It is in the bottom stack, under every other bar**
  ([`components/overlays-confirm.md`](components/overlays-confirm.md#the-bottom-stack-save-bar-and-docks)).
  The save bar, a dock and a toast stand above it, and the last row of a page scrolls clear of it.
- **A page that takes the whole screen has a head in its place.** The terminal and the assistant have no
  head of their own, so the shell draws one with the way back and the page's name. An editor, a drawing, a
  remote screen and a flow already have a way back. A drawing or remote session takes the screen
  only while it shows its own header. Opening the address alone leaves the tabs available.
- **The keyboard gives the bar its space back on dismissal.** `useSoftKeyboard` compares the visible
  height to the resting screen. After a turn the old width supplies that height, even while the
  field keeps focus.
- **Running sessions fold into a small glass capsule** above it.

*More* opens the navigation as a full screen. It starts with its own name in the page's title size, and
its rows stand in groups, as the rows of any page on a phone do. The controls clear all four safe edges,
including when turned sideways. The header, navigation, notices and account scroll together within the
visible height, even when the keyboard pans the screen. The named Back button takes focus on entry. Use
`SidebarTrigger` with `backTo` inside the screen. It acts as the screen's close button unless a nested
group handles the press to return to its parent. It opens no tooltip, so one press of Escape closes
navigation and returns focus to *More*.

Choosing a destination closes navigation, even if it links to the current page. Opening a
section keeps navigation open. Dismissal returns focus to the opener unless the destination already
claimed focus. On supported phones Back leaves an open account or server screen first,
then retraces groups opened in navigation, then returns to the page. See
[phone overlays](components/overlays-confirm.md#the-phone), `shell-phone.spec.ts` and `hub-link.spec.ts`.

### Links to a section

`app/(dashboard)/section-links.ts` follows named sections after a direct visit, reload, in-app
link or history traversal. The route chooses its own tab and decides whether the operator can
see the section. Give the destination an `id`, register the fragment in `sections` and use the
page's usual scroll margin. If a heading arrives before the panel is ready, set
`data-section-pending` until the first reading settles. On a `SettingSection` or `FormSection`,
pass `sectionPending`. The shell waits for every part so marked that stands above the destination
too, since it may grow as it lands: Health checks waits for the rollback terms above it
(`SettingUnread` carries the mark while it reads). Drop the mark when the read has failed, or the
link never arrives. Rows above that carry no mark of their own are included in the destination's:
Traffic alerts waits for the webhook, schedule and preview lists. The shell waits for a visible box, scrolls
it into view once and focuses its heading. The firewall link targets the status text.
Pending navigation expires after 30 seconds and yields to a new address, scrolling, a press or
keyboard input. Polling leaves the reader in place. Sign-in, board imports, validation, selections
and old addresses continue to handle their own fragments. The shell, DNS and TLS
share the address subscription in `hooks/use-location-hash.ts`. It observes history
traversal and hash changes, including client navigation on browsers with the
Navigation API.

The direct, reload, history and slow-loading cases run in `section-links.spec.ts` and
`recovery-checklist.spec.ts`.

### Home screen

`app/manifest.ts` serves `/manifest.webmanifest`. An installed shortcut asks for a standalone
window with the dashboard's theme colour. Its id, start URL and scope are all `/`, even if the
reader added it from a project's page. The browser reads the 192px and 512px PNGs from
`/brand-logo/`. Apple devices also have `app/apple-icon.png` and the application title from
`app/layout.tsx`. Launch uses the ordinary session check. There is no offline copy of the
dashboard. `static-assets.spec.ts` checks the manifest, icon sizes and signed-out launch.

### When there is no page to show

An address no page claims goes through `(dashboard)/[...missing]` to `(dashboard)/not-found.tsx`, inside
the shell with the rail still there, and someone signed out is sent to sign in first. It answers HTTP 200:
the shell draws its splash until the session probe returns, so the server never renders the page that
throws the 404. The probe is started by an inline script in the document's head, so it is in flight
while the shell's JavaScript downloads. A probe that fails for any reason but the server saying nobody is signed in keeps the
splash and is asked again; from the first such failure the splash carries one sentence saying why it is
still there ([data layer](patterns/data-flow.md), "The first probe of a page load"). `app/not-found.tsx` is the same page without a shell, for what the login and welcome pages
throw.

A render that throws under `(dashboard)` keeps the shell (`(dashboard)/error.tsx`). One from the dashboard's
own layout, or the login and welcome pages, takes the window (`app/error.tsx`); one from the root layout
replaces it (`app/global-error.tsx`), which brings its own document, stylesheet and font and has no inline
script, because a client component cannot read the CSP nonce. `RenderDiagnostic` shows the message
and optional digest in both. **Try again** resets the affected segment. Within the shell the rail stays
available. If a full-screen page took its own back button with it, the error page gives a phone a
link to the Overview. The standalone version also offers a full load of the Overview.

### The document proxy and the build configuration

`src/proxy.ts` runs for every document request and nothing under `/api`, `/_next/static` or the files
`public/` serves by the dozen (`/monaco/`, `/logos/`, `/brand-logo/`, Excalidraw's fonts: its
`matcher`). It mints the per-request nonce and the Content-Security-Policy that goes with it, and it
is where the build's routing choices in `next.config.ts` are completed.

**A trailing slash costs an API call nothing, and a page still loses it.** About 140 calls spell a
list endpoint with its slash (`/jobs/`, `/deploy/`), which the backend's router accepts. Next answers
any such path with a 308 to the path without the slash before it consults a rewrite, so wherever Next
fronts the API (`bun dev`, the standalone server under the browser specs) each of those calls was two round
trips. `skipTrailingSlashRedirect` turns that redirect off and the request reaches the `/api` rewrite as
sent; `withoutTrailingSlash` in the proxy does the redirect for pages, so `/docker/` is still `/docker`
and the rail's `pathname === href` still matches. In production Caddy routes `/api` to the backend and
neither rule is met. The spelling of the calls is unchanged: the specs' mocks match it exactly.

### The tab's title

The dashboard's layout renders a React `<title>` from `tabTitle(pathname, host, name)` in
`components/shell/nav.ts`: "Files · Just Dashboard", the product's alone for an address under no section.

**The item leads.** The address of a detail page names only its section, so every page of every database
read "Databases", every page of every project "Deployments" and a container "Docker", and four tabs or
the Back menu's entries could not be told apart. The page knows the item, so the page says it
(`components/shell/tab-title.tsx`, a small store outside React that only the `<title>` reads):

- `PageContext` hands the words of its `h1` to the tab as well as to a screen reader. The shell uses a
  heading only where the nav has no row for the address, so a list page keeps its rail entry's word and
  a detail page reads "nginx · Containers", "orders · Query · Databases", "shop · Logs · Deployments"
  (a project's page is named from `PROJECT_NAV`), "New project · Deployments", "Page not found".
- `useTabTitle("Deployment #42", "shop")` is for a page that wants more than its heading, most specific
  first; it outranks a heading and is used on any address. The run page uses it.

Two rail rows that share a word carry their section: "Alerts · Monitoring" and "Alerts · Proxy & TLS",
and likewise Traffic and Configuration. `nav.test.js` fails when two rows of the rail
would give their tabs one title. A word said twice is said once. `/login` is "Sign in · Just Dashboard"
and `/welcome` "Welcome · Just Dashboard".

On a server linked to a Just Hub, `host` is this server's own host name (`useHostName` in
`hooks/use-metrics.ts`, the Overview's title from `/system/host`) and goes after the page — "Docker · atlas · Just
Dashboard" — so five dashboard tabs can be told apart; unlinked, or before the name is read, the title is exactly
what it was. It is never the name the hub lists the server under: that is the hub's text, which a hub that is taken
over could make read "Session expired - sign in", and a title has no room to say whose
([protocol](../backend/hub-link-protocol.md) §8.10). The root layout declares no title, and `login/` and
`welcome/` have small layouts that do. Next's metadata writes over `document.title` when it resolves, and
beside a second `<title>` it would come first.

### How the sidebar is drawn

The sidebar is one sheet of glass, `glass-panel`, over the soft light of `glass-ground`. It stands 10px in
from the window's edges with 22px corners. **Floating sidebar** in Account, Workspace is the reader's switch
for it: off, `data-shell="flush"` on `<html>` sets `--shell-inset` to zero, and the sidebar and every side
panel run to the edges, square, with a light edge only on the side of the page
(`components/shell/flush-sidebar.ts`; `--panel-inset` and `--panel-corner` follow from that one token).
Nothing scrolls under it, so it has no live blur. The code calls it the rail, and so does this page.

Everything in it stands on one line 20px in from its edge: the wordmark or the server switcher, the search
field's magnifying glass, the way back, the panel's name, the group labels and every row's glyph. The header
and the list are 12px in, and each of them starts 8px further in again.

- **Rows** (`SidebarMenuButton`, `ui/sidebar.tsx`) are 32px tall, or 44px on a touch screen, with 12px corners, a
  16px glyph in the muted ink and the name in the first ink at body 500, 1px apart. Hover is a faint fill
  with no movement.
- **The current row** is the one lighter fill on the glass. Its name is semibold and its glyph is blue. There
  is nothing at its edge.
- **Group labels** are written as a sentence is, 12px and medium in the quiet ink, 6px over the first row. A
  labelled group stands 20px below the one before it. A panel's unlabelled first shelf sits 12px under the
  panel's name.
- **The search field** is a capsule with a flat fill. Its magnifying glass is grey, because blue in the
  sidebar says which page you are on.
- **The foot** holds the notices and then the account row. No line parts them. Both stand on the glass as
  flat fills, never as glass on glass.
- **A row that goes in** ends on a faint chevron that takes the muted ink with the row's hover.

### The rail drills in

**The sidebar shows one list at a time: the list for where you are.** Opening Docker replaces the list
of everything with the list of Docker's seven pages, under Docker's own name and a control back out.
Until 0.6.7 the rail was one list whose section rows unfolded a second list beneath them — Docker and
Security open together was thirty rows deep — and because that rail could not be relied on to show a
section's pages, six section layouts also carried a strip of route tabs across the top of every page in
them. **Those strips are gone. There is no route-level tab anywhere in the product**; a switcher that
remains switches between views of one page, never between pages (see `components/tabs.tsx` below).

Which panel is showing is derived from the route, not remembered, so a pasted link opens with the rail
already inside the right section. A step back or a panel opened without leaving the page lasts until the next
navigation. A deployment or database has one more level below its section. Monitoring opens all
workloads directly, including Services, PM2 and Scheduled tasks.

`components/shell/nav.ts` is the nav registry — `NAV`, `PERSONAL_NAV`, `ACCOUNT_SECTION`, `PROJECT_NAV`,
`PROJECT_SETTINGS_NAV`, `navMatches`, `navOwns`, `navCurrent`, `sectionsFor`, `navLocation`, and for the sections an
account hides `shownFor`, `hideableSections` and `sectionEntry` — so `shell/app-sidebar.tsx` and
`command-search/palette.tsx` walk the same lists without a second copy, and neither imports the other. Items
may carry a `capability`, and every reader hides what the role cannot use. ⌘K covers every page and is
the one surface that still sees them all at once.

A section's `children` are its pages **including its own landing page, first and named for what it
shows** — "Projects", "Version", otherwise "Overview" — so every destination in a panel is a leaf
and "where am I" points at exactly one row. The palette skips the child whose href is the section's own,
which is how one array serves both.

**Which row is lit** is `navCurrent` in `nav.ts`, for a section's panel and for a database's or a
project's own alike: a row is current on its page and on the pages opened from it (a volume under
Volumes, a jail under Intrusion, a statement under a database's Performance), so an item's page two
levels down still lights one row. The exception keeps a parent and its child from both being lit: a row
other rows of the panel hang under (Docker's Overview at `/docker`, a database's Home, Metrics above its
Alerts) is the landing page and is current on its own address alone, unless it is the list its items
open under (`LIST_LANDINGS`: Processes for `/processes/<pid>`, Projects for a project and `/deploy/new`,
Databases for a database), which keeps the addresses no other row owns. A run is one of its
project's Deployments. An address under a section that no row owns lights nothing. The lit row is
drawn three ways: the chosen fill, a semibold name and a blue glyph, with no bar on its edge
([*No colour bars*](standard.md#the-operators-decisions)). The pointer gets a thinner fill, so the page you
are on and the row under the pointer never look alike. It is said, too: a page's row carries
`aria-current="page"`, and a section or group you are inside, seen from a level above, carries
`aria-current="true"`.

The rail groups related pages with `groupedChildren`. Monitoring has Performance, Workloads
and Diagnostics. Deployments has Projects, Configuration and Integrations. Dashboard settings has
Maintenance, Configuration and Connections. Network opens with Overview, followed by Connectivity,
Security, Addressing, Activity and Diagnostics. Monitoring and Host admin are buttons that open
panels without navigating. A group owns its children’s paths through `navOwns`.

**Personal shortcuts and folds.** Each labelled group is a button with an expanded state.
The current destination opens its group on arrival without overwriting the saved choice.
The pin beside Search toggles the current supported page. Pinned links are above Server
on All pages and can be removed there. Both pin controls use `IconAction`, with a label on
keyboard focus and a 44px touch target separate from Search and the shortcut.
Each account’s browser preferences use `useViewState`.
Only registered destinations, numeric project and database roots and known project pages can be
reconstructed by `sidebarPin`. Filters and queries never enter pins. Object names stay in
`useSessionState` and fall back to IDs after sign-out. Shortcuts respect hidden sections,
capabilities and the same Hub and nginx conditions as regular links.

### Sections an account keeps out of its sidebar

**The sidebar is personal.** The session carries the signed-in user's saved list in
`user.hiddenSections`. The nineteen optional section roots include Virtual machines, Server map and Assistant.
Overview, Monitoring, Dashboard settings and the account always stay accessible. Host admin groups
Packages, System users and Audit log, subject to role. The Essentials layout shows eight primary
rows for an administrator and a link to Add features. Full shows every permitted section.

The reserved entry `extra-views` in the same list keeps long lists short. The shell provides
`CompactViews` to the page. Its long tab strips and sidebar subgroups keep the current destination
and reveal the rest with More tabs and More pages. An existing account without that entry keeps
its full lists of views. The compact picker always offers every permitted choice. See [tabs](components/tabs-chips-segments.md#viewtabs).

What a hidden section loses is exactly three things, each read through `useHiddenSections()`:

- **Its row in the rail.** `shownFor` in `nav.ts` decides every row (and asks the role, so a group
  whose remaining entries the role cannot open goes with them — Host admin with Packages
  hidden, to an account without `system.admin`). A section's root is hidden, never a page inside it.
  **While you are inside a hidden section it is drawn anyway**: a deployment's domain links to
  `/proxy/sites/<name>`, about 150 such links cross sections, and the rail must still say where you
  are. It says why the row is there, too — `HiddenHere` in `app-sidebar.tsx` puts one line under the
  panel's head, "Proxy & TLS is hidden from your sidebar. Show it", and Show it removes the section
  from the list. The line is in the rail rather than over the page so a `fill` page (the terminal, a
  database workbench) keeps its exact height. On a phone the line appears in navigation.
- **Its tiles, blocks, shortcuts and reads on the Overview.** Each Services tile, each block (Deployments,
  Terminal, Drawings & boards, Databases, Backups), each shortcut and the read behind it are gated on the
  section, so the page asks the server only about what it draws.
- **Its pages in the palette's empty list.** They are `explicit`, listed as soon as a word is typed:
  search is how a hidden page is reached on purpose.

No route, link, embedded pane or permission changes. The links into a hidden section are left as they
are on purpose — wrapping them in "can I go here?" checks would make every missed one a dead end.

### The first-run question

After password and second-factor requirements the shell sends a new account to `/welcome`.
The question is a single flow page outside the shell. Its own scroll container clears the
top cutout and home indicator so Sign out and Continue stay reachable on a phone.
`WelcomeFlow` reads the server defaults
from `GET /dashboard/features` before showing the choices. A failed read can be retried. An
account reopening the page starts with its saved choices. A new account starts with the
installation profile or a local administrator's override. `lib/features.ts` maps the choice to
the optional sections. A phone shows three choices first and a wider screen shows six.
**Show more** and **Show fewer** change how many are visible. **Select all** and **Use Essentials**
change the selection. Existing projects, saved database connections and nginx inform the cards
but never change the selection.

Continue accepts even an empty set of extras, saves through `PUT /account/workspace` and opens the
Overview. New accounts with `read` and `service.control` can instead review **Found on this server**
at `/welcome?step=found`. The workspace draft stays in `Setup` across both steps. Back returns to
it. Open saves the same draft before opening the selected page, even one left out of the sidebar.
Destinations are fixed in `components/onboarding/found-services.tsx`. A failed save leaves the
selection in place. The step is optional even while inventory reads are pending or unavailable.

`useServerDiscovery` in `hooks/use-server-discovery.ts` shares the existing proxy read in
`status` mode. The `preview` mode adds the Docker inventory for the invitation's container count.
Both `review` and `migration` add the stack list, the role-filtered
`GET /databases/inventory` and `GET /ports`. The sources settle independently. A failed read,
an incomplete database scan or a proxy ingress problem can be retried without discarding other
results. `lib/server-discovery.ts` combines Compose names with the stack list, excludes the
dashboard's own containers, and keeps database products without login details, paths, ignored
instances, private state or backups. A proxy image can suggest software. Only a listener or
active Docker publication identifies an occupied port. The dashboard's own TCP Caddy listener
supplies the private port when unambiguous. The review never calls a scan, connect, import or
service action. The Server migration choice opens the same
[guide](features/workspace.md#dashboardmigration) as Settings. Only that guide requests
`GET /proxy/vhosts` through the hook. Migration uses the fresh mode of `useProxyStatusRead`,
so a recheck waits for its own response even when the rail has a recent reading.

The choice changes no packages or permissions. Dashboard settings → Features keeps the personal
workspace and the server defaults in separate drafts. A local administrator session alone can
save server defaults and the file indexing choice with `PUT /dashboard/features`.
The editor waits for a current reading, then checks the defaults again at Save. A changed
profile or indexing choice is shown with the pending edits for another review. A personal
workspace save rereads the account's sections and checks the account and session before
reapplying its edits. A newer session reading can supersede this input without retaining
the account response in the page cache.
[Runtime boundaries](../architecture/runtime-boundaries.md) describes how that setting is read.

Account → Workspace keeps the detailed editor. Six purpose shortcuts toggle groups of sections
and individual switches edit the same draft. Map and Assistant are independent. Ask me again
opens the first-run question. The shell still shows a hidden root while visiting one of its
pages and offers Show it. Older accounts are never sent through setup again by an upgrade.

### Signing in

The dashboard Users page derives missing-factor descriptions from the same `require2fa` policy.
On an optional install, an enabled unenrolled account is password-only. On a required install,
its card and the coverage reading say enrollment is required before completing sign-in, and a
two-factor reset explains that requirement. Enabled/disabled account counts describe account state;
they do not promise that an unenrolled account can bypass the sign-in enrollment step.

`app/login/page.tsx` is one `FlowPanel`, an opaque group on the window's ground: the form, and from `lg` a picture half drawing
`ProductOrbit` (`components/onboarding/product-orbit.tsx`) — the same server rack, ringed by the
products the dashboard drives with a beam running out to each. Nothing in it is read from the server, because nobody has signed in. On a phone the
picture is a strip across the top of the group. Up to 32rem tall the strip drops away.
On short touch screens the credentials share a line when the form has 28rem to use, keeping
Continue in reach above the home indicator. Both fields keep text typed or filled by the browser
while the scripts load. Only submitting the form sends those values. The spine names only the steps the account has, from
the server's answer (`needsTotp`, `needsEnrollment`, `user.totpEnabled`, `user.mustChangePassword`), and
is not drawn before that answer: it used to promise *Verify* to every account. *Forgot it?* shows
`scripts/reset-password.sh` with the typed name filled in, since recovery happens on the host. A forced
password change does not ask again for the current password the page already holds, reads the server's
rule as the reader types (`lib/password.ts`), and signs straight back in with the new password once the
change has ended the session. *Sign in with a passkey* sits under Continue, and the username field
(`autocomplete="username webauthn"`) also lists this dashboard's passkeys in the browser's autofill where
conditional mediation is available (`lib/passkeys.ts`); the autofill's request is withdrawn when the
button asks out loud. Either way the server's answer moves the page on exactly as a password does, so
an account with an authenticator lands on the code step. Opened at an IP address, at plain http off
localhost, or in a browser without WebAuthn, the button is replaced by the reason
(`passkeyPlace`), since a passkey needs the dashboard's name.

`components/shell/nav-scope.tsx` is for the two panels the route cannot describe. A section calls
`useNavScope(...)` and the rail draws what it publishes: one database's layout
(`app/(dashboard)/databases/[id]/layout.tsx`, through `database/shell/nav-scope.tsx`), because the
connection's name and which pages it has depend on its engine — the engine registry
(`database/engine.ts`) says Redis has Keys and a Console where a SQL server has Data, Query, Schema and
a Diagram — and its rows carry the reader's place (`?schema=&table=`) from page to page; and
`deploy/project-shell.tsx`, because a project's name and its mark (its favicon or product), its
game-only pages and which of its settings pages hold a saved change that is not live yet
(`PENDING_KIND_PAGE`) are not in the URL. Both sit a level *below* their section (`/databases/<id>`
under Databases, `/deploy/<id>` under Deployments), so the back control leads to the section. The rail
draws a project's rows from the route alone until that registration lands, so the panel does not reflow —
only the name fills in. It draws a database's from the route and what the tab remembers of it
(`useSessionState("databases.known")`: by id, the name from the last connection list and — once its pages
have been open — the flavour and capabilities its summary answered with), so a database opened before in
this tab is its own panel at once, with exactly the pages that then register. One the tab has not opened,
or an id the list never held, gets none until its layout registers one: a saved row knows only its
driver, and a rail of MySQL's pages for a MariaDB server, or of any pages for a database that does not
exist, is worse than the section's panel standing a moment longer. The memory is the tab's and not the
browser's because connection names are the server's data and must not outlive a sign-out. The
alternative was the rail polling the driver catalogue and a project on every page in the
product to draw a list the page beneath it already holds. A project's run page keeps the project's
panel, with Deployments marked as where you are, because a run is opened from there.

**Which database is the path, and only the path.** The section's static children in `nav.ts` are the
three pages about every database at once — Databases (`/databases`), Database map (`/databases/map`) and
Add a database (`/databases/new`, `system.admin`) — and one database's pages are
`/databases/<id>` and `/databases/<id>/<section>`, built by `sectionHref` in the engine registry and
never by hand. `database/shell/routes.ts` holds the one spelling of an id (`DATABASE_ID`, digits with
no leading zero), which the layout, the rail and the palette all read, so `/databases/007` is not
database 7 to one of them and an unknown address to another. An id no saved connection has is
"Database not found" with a way back, never some other database; any other path under a database is
"Page not found" inside its shell (`[id]/[...missing]/page.tsx`), rail and header kept, drawn with
the database's engine. A database's
panel has Home alone and then Work, Schema, Insights and Operate (`database/shell/nav-groups.ts`),
each holding only what the engine has, in the engine's words. The connection used to be a query
parameter (`/databases/browse?conn=3`), and those addresses are still out there — a board stores the
link of every database card drawn on it, and a bookmark outlives every release — so a segment that is
not a number is read by `legacyDatabasesHref` and replaced, not pushed: `overview` is the home,
`browse` Data, `structure` Schema, `find` Search, `monitor` Performance, `server` Access,
`connection` Settings, `diagram`, `query`, `backups`, `logs` and `generate` themselves,
with `schema`, `table`, `sql`, `source` and `view` carried over, and `/databases/topology` is the
map. An old page with no valid `conn` opens the control center rather than a guess.

A panel's head is its name at `text-title` semibold in the primary ink, a step above the rows, so the
name reads as what the rows belong to rather than as one of them.
Before the name stands the thing's own picture on the rows' glyph line: a section's or a group's glyph
in the muted ink (`icon` on the panel, from its `NavEntry`), or a scope's `mark`, the thing drawn as
itself at the rows' icon size, a project's favicon or product (`ProjectMark size="xs"`), a
connection's engine (`ProductGlyph`). The larger name is also what keeps the head from reading as one more
row to press. A project or a connection is a name somebody typed and is printed as written. The mark rides along with the rest of the scope but
is not what decides a republish, so it is derived from the same data as the title.

Full has 20 primary rows for an administrator, grouped in this order.

- **Server** — Overview, Monitoring, Server map
- **Apps & code** — Deployments, Docker, Virtual machines, Databases, Local Git, GitHub
- **Workspace** — Terminal, Files, Remote Desktop, Assistant, Excalidraw
- **Networking** — Network, Proxy & TLS
- **Management** — Server security, Backups, Host admin, Dashboard settings

Account security and Dashboard users stay in the footer menu. System users lives under Host admin.

Above the account card sits the update notice (`components/update/update-notice.tsx`), and only when
there is something to say: a newer version, an update running, or one that finished and has not been
dismissed. The rail imports only its slot (`update-notice-slot.tsx`), which reads the shell's one update
poll and fetches the notice's code when `updateHasNews` says there is something to draw, so the notice
and its progress load on demand. When that code cannot be had, the slot says so in the notice's place,
with *Try again*. The deployment vocabulary still loads with the shell through the
command palette's inventory (`command-search/inventory.ts`).

The notice uses [RailNotice](components/overlays-confirm.md#rail-notices). An available update shows
the dashboard's J, the installed and offered versions in words ("0.9.21 to 0.9.22"), the title and a
band of changes by kind. On installs that update in place, admins get *Update now* except on
Version, where the page has its own install command. Both open `update-dialog.tsx`, with the
installed and latest versions, restart impact, manual steps, *Not now* and *Update*. While the
update runs, the card shows the border beam, current stage and *View progress*.

Success leaves a green check beside *Updated to* and the installed version, with *See what's new*
underneath. The run supplies the version, so the notice needs no history request. Failure keeps the
red surface, the updater's error and *See what went wrong*. Only a finished run can be dismissed.
All four states link to the Version page (`/dashboard`). On a phone the same notice appears in navigation.

### A server linked to a Just Hub

A dashboard linked to a Just Hub ([protocol](../backend/hub-link-protocol.md)) is one of several, and the
shell says so in four places. All four are drawn from `HubLinkProvider` (`hooks/use-hub-link.tsx`), which
the dashboard layout puts above the tab's title and the shell, and **only while `/auth/session` carries a
`hub` field** (§8.3) — present only for a fully signed-in session on a server with a stored hub link. With
no field the provider asks nothing and `useShellHub()` is `null`, so an unlinked server's rail, strip,
palette and title are what they were, request for request. Linked, it reads `GET /dashboard/hub` every
fifteen seconds (the hub's default heartbeat) for the fleet, the notices and the freshest reachability, and a
status that says the link is gone (a disconnect from the terminal, a removal in the hub) takes the hub away
again. The browser never talks to the hub: everything is this server's cached copy of the hub's last
reply, so the CSP is unchanged. `lib/hub-link.ts` holds the pure half and its Bun tests.

An **idle** link (the session's or the status's `idle`, §8.2, §8.3) keeps the hub's name, fleet and notices, but
`shellHub` drops the hub's address and every notice's link: after "the hub's machine changed" that address answers
on a machine this server refused, and a look-alike there could ask for the hub's password. So the switcher has no
**Open Just Hub** and says *Link idle* with a red dot, the palette's hub opens nothing and says why, and no notice
offers *Open in Just Hub*.

- **The server switcher** (`components/hub-link/server-switcher.tsx`) takes the logo row's place: the J,
  this server's own host name where the wordmark was (as in the tab's title, never the hub's name for it,
  which the menu shows as a row of the hub's list), and a chevron. Its menu is headed **Servers** in the
  title size and the foreground ink; the line under it that said *Listed by Just Hub (hub)* was cut at the
  operator's word (28 Nov 2026), and the last row, **Open Just Hub**, says where the list comes from. Every
  name in it is the hub's text, drawn as plain text ([protocol](../backend/hub-link-protocol.md) §8.10).
  It lists every server the hub holds, this one
  first on the chosen face (`bg-chosen`) with the installed version the wordmark carried and a tick
  (a link to the Overview, `aria-current`), the rest by name with a `StatusDot` in the hub's state
  (online green, late amber, offline red, updating grey; the word is in the row's accessible name, and
  shown beside the name for any state but online), with no arrow (the hub sends no version for another
  server, §6.1), then **Open Just Hub**. Another server is a real link to its origin, and it and the hub
  open **in this tab**, as any link does, and in a new one on a Ctrl/Cmd or middle click (the operator's
  call, 28 Nov 2026, over the new tab every press used to open); `noopener noreferrer` either way, so
  nothing of this dashboard's goes with the address the hub handed over (§8.10). A server with no
  reported address is listed, disabled, as *No address*. While the hub cannot be reached the
  trigger carries an amber dot, the menu says *Hub unreachable*, and the others' dots go grey
  (*Unknown*), since what the hub said last may be minutes old. A link just approved whose first report
  has not gone yet is not unreachable, though the backend's `reachable` is `false` until one has: for an
  administrator with nothing failed (`firstReportDue`, `ShellHub.due`) there is no amber dot, this
  server's row reads *First report due*, and the shell reads the status every three seconds until the
  report has gone rather than every fifteen. Every address is checked again in the
  browser (`openable`: `https`, or loopback `http` for the test origin) before it becomes a link. On a
  phone the switcher stands at the top of *More* and opens a full-screen server list. On a tablet the strip's
  wordmark opens it.
- **Servers in the palette** — a scope after Recent, offered only on a linked server
  (`searchScopes(hubLinked)`; unlinked, `server:` is plain text again). Each server is a result with its
  state and where it opens, found by name or address, its preview saying who listed it (*Just Hub
  (hub)*) and that it opens in a new tab; this one opens the Overview, another is opened with
  `window.open(…, "_blank", "noopener,noreferrer")` (the palette's own navigation refuses another
  origin, `localDestination`), and **Just Hub (hub)** is the last entry.
- **The host in the tab's title**, above.
- **The hub notice** (`components/hub-link/hub-notice.tsx`), between the update notice and the account
  row, built the way the update notice is (`RailNotice`, a flat fill on the sidebar's glass with a 16px glyph
  on the first line and full-width text below) and rendering
  nothing when there is nothing to say: the newest notice this browser has not dismissed. Its first line is
  who says it, *Just Hub (hub) says*, with when at its end in the largest unit (*2m*, the full time as its
  title) and the dismiss after it; then its title, the card's one strong line, and its body as plain text
  (it came from another machine, so it is never markup and never reads as the dashboard's own words,
  [protocol](../backend/hub-link-protocol.md) §8.10); then *Open in Just Hub* with the host it opens on a
  line of its own, in a new tab with `noopener noreferrer`, when its link is on the hub's own origin, and
  *N more from Just Hub* leading to the Hub page’s Activity view at `/dashboard/hub#notices`, both as text lines rather than buttons. The
  account card’s surface stays neutral. A warning takes a triangle and a critical notice a crossed
  circle. An info notice carries the hub’s J. The glyph is drawn and
  never read, so a screen reader hears the level as words, *Warning:* or *Critical:* before the title (after
  who says it, as §8.10 asks). The rail is narrow and a
  hub's name may be 64 characters, so only the name is ever cut, and only when it does not fit, with the
  whole name as its title: *says* is what marks the words below as the hub's and is never the part that is
  lost. Dismissals are kept in `localStorage` per browser and forgotten once the hub stops
  carrying the notice.

Dashboard settings → Hub (`/dashboard/hub`) is a `hubLink` entry in `nav.ts`. `shownFor` draws it for
readers while the server is linked or the page is open. Every linked account can find it in search
by Hub or My sign-in. Only administrators can search for it before linking. A page's
preview in the palette lists its neighbours as the rail does, so an unlinked server's Settings pages do not name
Hub beside Connect, except in Hub's own preview.

Proxy & TLS's Streams and Configuration are `needs: "nginx"` entries: the pages read nginx's stream
module and nginx's directory, so on a server whose sites the Docker Caddy ingress serves they open on an
absence screen. `shownFor` (its sixth argument, `nginx`) leaves them out of the rail once the proxy's
status says `nginx: false`, and draws the row while you are on the page, so the address still opens it and
the rail says where you are. A status not read yet hides nothing. The answer is one keyed read,
`useProxyStatusRead` in `proxy/proxy-context.tsx` (`usePoll` key `/proxy/status`), shared by the section's
layout (every minute), the palette (once, administrators, for *Reload nginx*) and the rail, which asks
only while the panel on show holds such a page, so no other page reads the status for it. The rail keeps
the last answer for the tab (`shell.proxy.nginx`) so a reload inside the section draws the list it settles
on. The palette lists both pages once a word is typed, as it does Hub, and leaves them out of a
neighbour's preview. Nothing moved to another section. `nav.test.js` holds the rule and
`navigation.spec.ts` the rail on both kinds of server.

`PERSONAL_NAV` is a flat list of leaves — Profile (`/account`), Security, Sessions, API keys, Workspace
and, for `system.admin`, Users — drawn three times from the one array: `ACCOUNT_SECTION`, which is that list as a
panel the rail drills into once you are inside `/account`; the palette's Account group; and the menu on
the rail's foot. Its button is a row like the rail's, 48px tall, with a
circular picture, display name and role on the rows' glyph line, and no chevron. On a phone
the account opens a full screen with Back at its head. On a wider display, above the card
the menu is exactly the card's width (Radix's trigger width),
so it reads as the row opening rather than a panel overhanging the rail. It
opens with a small picture, display name, sign-in name and a role `Tag`, then the six pages
(Security carries a `Status` for two-factor) and a separate neutral Sign out row. It grows out of the
row and leaves the same way, as every menu does.
Menu rows are 44px on touch screens and 32px on a wide screen with a fine pointer, with the current page marked by `aria-current`, an
a lighter fill and a blue glyph. The row is named by the words it shows and then by what it opens:
"Operator, admin, account menu" (WCAG 2.5.3). Between the pages and Sign out are **Pause
animations** and **Reduce transparency**, two checked menu rows that keep the menu open when pressed. Both
are this browser's and not the account's, and both stand with **Floating sidebar** under Appearance on
Account, Workspace too (`components/account/appearance.tsx`). All three follow changes from other
tabs through `components/shell/root-switch.ts`. Clearing local storage in another tab restores the
three defaults together. The first is in `components/shell/motion-pause.ts` and
[`foundations/motion.md`](foundations/motion.md). The second turns every glass surface into a solid one,
for a reader who asks for it in a browser that does not pass on the system's own setting
([`foundations/surfaces.md`](foundations/surfaces.md)). The picture is `components/user-avatar.tsx`: the stored image when
there is one, otherwise the display name's initials in a hue taken from the username (`lib/hue.ts`'s
`LANES`, so the same person keeps one colour in the rail, the users list and their profile). Pictures and
initials are circular at every account-avatar size and carry `data-slot="user-avatar"`, the design
system's one round thing that is not pressed. `InitialsMark` for a person drawn from a bare name
retains the compact mark radius used in commit lines and forge faces.

## Workspace commands and place

### Global command search

`components/shell/command-palette.tsx` opens with Ctrl/Cmd+K, the rail's search field (a capsule with
the shortcut in keycaps for the reader's platform — ⌘K on Apple keyboards, Ctrl K elsewhere, via
`lib/platform.ts`; the field is a well with the button and the keycaps side by side, not a button
holding both: a control is named by the words it shows, and inside the button the caps were words
it showed. The button's `::after` covers the well, so a press on the caps is a press on Search,
and the shortcut is said by `aria-keyshortcuts`), the round search button beside a phone's tab bar, or the
one in a tablet's strip.
On a phone search fills the visible screen. **Cancel** restores focus to the button that
opened search. If search opened from navigation, supported browsers return there on Back.
A second Back closes the current navigation level. Picking a result closes both layers even
when only the query changes. Before opening a result or starting a chat about the
current page, search consults the same leave guards as regular links (`lib/link-guard.ts`).
If the reader stays with a draft, the destination never enters recent history.
While a dialog awaits or shows a [one-time result](components/overlays-confirm.md#protecting-one-time-results),
choosing a destination or command in Search returns to the dialog without running the action.
On touch, scopes, results, Search all and Retry have 44px targets. Navigation keeps the
shortcut available to assistive technology and hides its keycaps. Scope counts replace
repeated group totals. The result count is still announced. Progress, incomplete results,
Retry and the warning about results beyond the limit stay visible. The scopes share the
tabs' edge fade. `command-search.spec.ts` checks both launchers.

Opening the dialog loads `components/command-search/palette.tsx` on demand. The shell holds the modal, shortcut,
return focus, history and query, so keystrokes in the temporary field reach the results when the
code arrives. If that download fails, the page stays mounted and the reader can close and reopen
search to retry. An empty search puts the previous distinct destination first, then the other
recent destinations, current page commands
and permission-visible navigation outside the sections the account keeps out of its sidebar, whose
pages are listed as soon as a word is typed. Enter on that first result switches back to the previous
place without a browser history traversal; native Back/Forward remain available. The bounded
12-destination history observes pathname and query changes from every navigation entry point,
keeps resource selections, and uses `useMemoryState` per account. Filter and tab edits update the
current place without displacing the previous page; switching a query-selected resource creates
a distinct destination. Reload and sign-out discard it.

`components/command-search/inventory.ts` projects explicitly selected metadata from eleven existing
authenticated GET routes: the deployment fleet, proxy vhosts, saved database connections, Docker
containers and stacks, local virtual machines, Git repositories, systemd services, PM2 applications,
backup jobs and Excalidraw drawings. `/vms?local=1` keeps personal cloud inventories out of the index.
The dialog mounts its index only while open, with at most four concurrent inventory requests and
an eight-second timeout per source. Closing aborts reads; reopening reads fresh inventory rather
than retaining deleted resources. Reads settle independently; a failed source contributes no
stale rows and is named as incomplete search with a retry control. Retry refreshes all inventories.
Backend route permissions remain authoritative. No aggregate backend route or database migration
is introduced. Database rows, arbitrary files, logs, credentials, environment values and board
scenes are outside this index; URL userinfo, queries and fragments are excluded from addresses.

### Ask about this page

The palette's *Ask the assistant about this page* (`command:ask` in `command-search/palette.tsx`,
listed once something is typed) begins a new chat on `/assistant` about the page it was run on:
`/assistant?about=<path and query>&title=<the page's own h1>`, which the page reads once, begins
the chat with, and lets go of (`agent/about.ts` bounds both as the server does and refuses an
address that is not the dashboard's own, since it is drawn as a link back). It is not offered on
the assistant's own pages or to a role without `service.control`. Search stands alone in the
rail's head and beside the phone's tab bar. There is no keyboard shortcut for it: the shell has no registry of global keys
beyond the palette's own.

`model.ts` supplies scope aliases, AND matching of query terms, accent/punctuation normalization,
ranking (exact name/address, prefix, substring, one-edit typo), result limits and recent-history
logic. `domain:`/`site:`, `db:`/`database:`, `container:`, `stack:`, `project:`, `repo:`, `service:`,
`pm2:`/`app:`, `backup:`, `board:`, `page:`, `command:`, `recent:` and — on a server linked to a Just Hub
only — `server:` narrow the same input; a
strip of scopes under the input — words as the Files search's quiet tabs (`ViewControl`), no
glyphs, `role="group"`, one tab stop with arrow keys between them — makes the types discoverable,
presses the scope a typed prefix names, and counts each kind's matches for the words typed. Global searches omit duplicate recent
entries; the Recent scope searches history explicitly. At most 60 results are shown with a
matching count and a suggestion to narrow when there are more. A narrowed search with no matches
offers to search everything for the same words. A section's landing page is listed once under the
section's name and also answers to the name the rail gives it inside the section (Deployments'
"Projects", Processes' "Live").

Every result is one line — its mark, its name, its second line in the hint size after it, and at
the far end its state, when it was visited, *Previous*, *Current* or its shortcut — so a screen holds
twice the rows a two-line list does. The highlighted result takes the menus' hover fill and nothing
else; it is where the keyboard is, not a selection. The mark is drawn as what the result is
(`command-search/marks.tsx`). An inventory row carries the product it is as a `ProductLogo` key — a
container its image's, a database its flavour or driver, a site nginx or Caddy, a repository its forge
or Git, a service the unit's program, a PM2 app its interpreter, a stack Compose's, a project
`projectProduct`'s, a B2 backup Backblaze's — drawn bare (`ProductGlyph`), and the pages that are one
product's own (Docker, Stacks, Git, PM2, Terminal) carry theirs. Everything else is its glyph as the
rail draws it, grey at rest and ink on the selected row. There is no hue per kind. The colour in the list is the products' own. A recent destination is drawn as
the rail entry it is under, or as the resource it was opened as, with how long ago it was visited. A
container, service or PM2 app shows its running state as a `Status`; the words a title matched are
drawn in `--signal`, the search-hit colour (`highlight` in `model.ts`); page commands show their
shortcut as keycaps for the reader's platform.

From `lg` the dialog widens and the selected result is said in full beside the list
(`command-search/preview.tsx`), following the selection as the arrows move it: its mark on the
product tile, its kind, its name and state, then what the row had no room for. An inventory row
projects a few `facts` from the same explicitly chosen fields as the rest of its metadata — a
container's image, status, health and Compose service; a site's server and every domain; a
connection's engine, host, database and whether it is protected; a repository's branch and upstream,
folder, last commit and working tree; a backup's destination, schedule and folders — and never a
payload's secrets, environment, notes, database users or remote addresses. Each also names its
`links`: the domains, container names, stacks and folders other resources can know it by. A resource
sharing one exactly is listed as *Connected* — the site serving a project's domain, the container a
connection's host names, the stack and repository in one folder and the backup covering it — and a
relation that would need a guess is not drawn. A page shows the rail list it sits in with itself lit; a command
says what it does; a recent destination opened from search keeps the readings of the resource it
was. The pages and resources listed there open on a click and are out of the tab order, because the
combobox owns the keyboard and each is a result the same words reach. The preview's body takes
`animate-rise` keyed by the result, and rows that arrive as the words change rise the same way
(`useArrivals`); the list and the preview hold one height while typing so the footer stays put. A
phone keeps the whole width for the list.

Each resource result uses its existing detail address. Sites open `/proxy/sites/<name>` for
inspection rather than the legacy `?site=` editing link. Containers and stacks open their dedicated
pages, and a PM2 application opens its own (`/processes/pm2/<name>`, with `?account=` where two
accounts run one of that name), as one result per application (`pm2Apps`), never one per cluster
worker; Git and systemd retain query-selection links. Nothing in the product
writes an address that opened a sheet any more (the server map, the palette, a project's deep links,
the investigator's evidence and the pictures all name the item's page); every such address still
redirects, for the links already out there.
Names with the same spelling retain separate identities. The current database keeps the existing
engine-dependent pages and broken-connection restriction; saved databases also retain the
`open <name>` search phrase. Page commands, proxy commands and
account navigation retain capability filtering. Reload nginx and Sign out require an explicit
search or the Commands scope, so neither becomes the blank menu's default action.

cmdk keeps combobox focus, arrow movement, Home/End, wraparound and active-option announcements;
the selected identity survives independently arriving results. Its Ctrl+K vim binding is disabled
so the global shortcut also closes the menu. Escape first clears a non-empty search through
`PaletteModal.onEscapeKeyDown`, then dismisses the dialog and restores focus. The scope strip and
the retry control own their keys. `PaletteModal` hangs from a fixed line near the top of the window
rather than centring, so the input does not move as the results grow and shrink. The shortcut ignores composition, repeats and additional modifiers.
Ctrl/Cmd+K is reserved in window capture so Monaco's chord and the terminal do not consume the
same keystroke before the launcher opens.

Pure ranking/history and metadata-projection contracts are tested with Bun in
`components/command-search/`; `tests/browser/command-search.spec.ts` verifies keyboard navigation,
real detail rendering with API fixtures, live refresh, partial failures, delayed reads, permissions,
database engine navigation and mobile bounds. The design and recording are in the
[command-search audit](../../audits/2026-10-04-command-search/README.md).

`components/workspace/` registers the active page's Find, read refresh, shortcuts and contextual
actions in the existing command palette. The shell marks its scroll region, and participating pages
restore row/field focus and scroll after navigation. Editors, terminals and portalled controls keep
their own keys. `SidePanel` returns focus through a workspace when the sheet's trigger is gone, and
otherwise, like `Modal`, to whatever opened it (`hooks/use-focus-return.ts`).
See [`patterns/keyboard-and-place.md`](patterns/keyboard-and-place.md) for the page contracts and storage rules.

## The editor is served from here, not from a CDN

`components/monaco-runtime.tsx` configures the lazy loader for `CodeEditor`, file comparisons,
Markdown and SQL completions. It sets `paths.vs` to this origin's `/monaco/<version>/vs` before
initialization. `@monaco-editor/react` otherwise fetches the editor from
`cdn.jsdelivr.net` at runtime — third-party JavaScript in the same origin as a session that drives the
Docker socket and a root shell, and a permanent spinner for an operator whose workstation has no egress,
which is the workstation this is meant to be reached from. `scripts/sync-monaco.mjs` copies
`monaco-editor/min/vs` into `public/monaco/<version>/vs` from the Bun `dev`/`build` scripts and explicitly in the
Dockerfile. The copy is gitignored and excluded from eslint.

**What `public/` serves is cached, and is not a page.** A file in `public/` has no hash in its name, so
Next answers it with `max-age=0`, and the proxy gave each one a nonce and a policy it never reads:
opening an editor was dozens of conditional round trips over the tunnel this product is used through.
The two copied runtimes therefore sit under the version of the package they came from
(`/monaco/<version>/vs`, `/excalidraw/<version>/fonts`), which `next.config.ts` reads from the
installed package exactly as the sync scripts do; it writes the two addresses into the build
(`lib/vendored.ts`) and answers those paths with `public, max-age=31536000, immutable`. An update that
brings another Monaco asks under another path. The logos (`/logos`, `/brand-logo`) keep their names
when redrawn, so they get a day and a week of `stale-while-revalidate`. `src/proxy.ts` leaves all four
prefixes alone (a drawing's own page, `/excalidraw/<id>`, still comes through), and
`static-assets.spec.ts` reads the headers off the built server.

**What the proxy leaves alone is still answered with a policy.** Where one of those prefixes names no
file, the shell answers with its own page, and a page the proxy never saw would go out with no policy
at all, free to be framed. `next.config.ts` therefore answers everything under the four prefixes with
the policy of something that is not a page (`default-src 'none'; … frame-ancestors 'none'`), which is
the one Caddy adds to an answer that has none, so the app answers the same with or without the proxy
in front and nothing in `deploy/Caddyfile` changes. A script, a stylesheet, a font or an image is not
governed by the policy it arrives with; Monaco starts its workers from blob URLs, which take the
page's policy, and the spec opens an editor to hold that. A new prefix in the matcher needs its line
in `headers()`.

Files exposes Monaco's Find, Replace, Undo, Redo, Format and Commands actions, indentation, word wrap,
minimap and font size. Models use the file path, search results reveal their matching line, and
`bun.lock` is recognised as JSON. The image editor bundles ISC-licensed `react-image-crop` 11.1.2
for resizable, keyboard-accessible crop handles and aspect presets; rotate, flip, resize, adjustments,
undo/redo, zoom and export remain local canvas operations. No editor loads a runtime from a CDN.

### Bundled sanitizer advisory review (2026-09-15)

Monaco 0.56.0, the current stable release at review time, includes DOMPurify 3.4.8 inside its prebuilt
AMD bundle. Updating only the transitive package does not change the JavaScript served to browsers.
The September review found four advisories and did not establish an exploitable path in this integration.
The lockfile now resolves the separate DOMPurify dependency to 3.5.1 and Mermaid’s KaTeX to 0.18.2.
A clean `bun audit` of these dependencies leaves the bundled copy in Monaco unchanged.

- [Persistent configuration pollution](https://github.com/cure53/DOMPurify/security/advisories/GHSA-cmwh-pvxp-8882)
  requires `setConfig()` and a hook mutating its allowed-attribute map. Monaco uses per-call configuration
  and does not write that map.
- [Custom-element hook bypass](https://github.com/advisories/GHSA-c2j3-45gr-mqc4) requires
  `CUSTOM_ELEMENT_HANDLING` and an `afterSanitizeElements` enforcement hook. Neither is configured.
- [Trusted Types policy persistence](https://github.com/advisories/GHSA-vxr8-fq34-vvx9) requires a custom
  policy followed by `clearConfig()`. Monaco requests trusted output, but supplies no custom policy and
  does not call `clearConfig()`.
- [Detached subtree with in-place sanitization](https://github.com/cure53/DOMPurify/security/advisories/GHSA-55q2-fjhq-7xh7)
  requires `IN_PLACE`. Monaco does not enable it.

The application wrapper exposes no sanitizer configuration to API or editor content. Database result
cells render as React text, and SQL schema completions supply string labels and insertion text, without
trusted Markdown or HTML. Preserve these boundaries when extending editor features. Upgrade Monaco when
its shipped bundle contains the patched sanitizer, then recheck the copied runtime and `bun audit`.
