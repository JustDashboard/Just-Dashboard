# The standard

What every page is held to. The operator's decisions come first, then the deploy standard (D1 to
D14), then the answers to the ten tensions the 0.9.0 analysis raised. Where any other page in these
docs disagrees with this one, this one wins, and the other page is the bug.

The deployment pages are the reference. The operator calls them "how I would like everything else":
a project's Overview (`/deploy/[id]`) for a reading page, its Runtime for a picture, its General and
Domains settings for settings, the fleet (`/deploy`) for a list, and a process's page
(`/processes/[pid]`) and a container's (`/docker/containers/[id]`) for a detail page. A flow page
takes `/deploy/new`.

Each rule says how it is held:

- **lint** `id`: an ESLint rule in `frontend/eslint-rules/design-system.mjs` (the plugin is
  `design-system/`; `tokens` rule ids are in brackets in its messages), or `jsx-a11y`.
- **spec** `file`: a browser spec under `frontend/tests/browser/`.
- **unit** `file`: a `bun test` file under `frontend/src/`.
- **type**: the type checker refuses it, because the prop does not exist.
- **convention**: a person or an agent holds it on review. Nothing checks it yet.

"Coming" names the 0.9.0 package that adds the check.

## The operator's decisions

These are requirements. Never undo one. If best practice argues with one, write a tension down (as
below) and let the operator decide; it is never a defect.

| Decision | What it means | Held by |
| --- | --- | --- |
| **One mode** | Dark only. No light palette, no theme switch. | convention |
| **Three inks** | `text-foreground`, `text-muted-foreground` and `text-faint`. Faint has a 4.5:1 floor. Text is never faded with opacity. | spec `design-system.spec.ts` (*faded secondary text keeps 4.5:1*, *no page fades its words with opacity*); lint `ink-opacity` |
| **Colours are tokens** | Every colour is named once, on `:root` in `app/globals.css`. | lint `hardcoded-palette`, `tone-tint`, `colour-var` |
| **Nothing lifts** | A surface separates by a step of ground and a border. Shadows only on popovers, menus, dialogs and the floating bars. A block is plain unless it can say why it needs an edge. A control's face carries one lit pixel along its top (`--edge`), no drop shadow. | convention |
| **The sheet is the frame** (24 Nov 2026) | From `md` up every page is a sheet with its own edge. Nothing inside it draws a frame along that edge: a workbench runs to the sheet's edges with hairlines between its panes, and a pane on a reading page keeps the page's gutter. A frame 12px inside the sheet is a frame in a frame. | spec `design-system.spec.ts` (*nothing on … draws a frame inside the sheet*); [`foundations/surfaces.md`](foundations/surfaces.md) |
| **One blue, three jobs** | The brand blue is a command's face, where you are, and a location mark. Status has its own three hues. | convention |
| **No descriptions under titles** | `PageContext`, `Section`, `PanelHeader` and `ChartPanel` have no `description`. | type |
| **A verb is one word. Few words.** | D14. When the operator says "too much whitespace", cut content; do not rearrange it. | convention |
| **No colour bars** (19 Nov 2026) | No thin vertical bar or rule in a colour beside a name, down a row's edge, or on the current row: not the rail's current page, not a band's line, not a stack, service or network hue, not a staged change, a log level or an error. The fill, the word, the coloured figure or a wash says it. A chart whose lines are told apart only by colour keys them with a round dot. | spec `shell-phone.spec.ts` (the rail's current row has no `::before` bar); convention for the rest |
| **Menus are words** (24 Nov 2026, product-wide 27 Nov 2026) | A menu says each item as its word, without a glyph in front of it: "use icons only for the super necessary menus", and on 27 Nov, after a terminal's `⋯` menu drew one beside each of its five words, "on almost every menu remove the icons, just leave the text". Every dropdown and right-click menu follows it: `VerbMenu` and `VerbItems` draw no verb's glyph (the `glyphs` option is gone), and neither do the hand-built menus. What stays is what an item *is* rather than what it does: a tick on the current choice, a colour's swatch (a verb's `mark`), a status dot, a submenu's chevron, an external link's arrow after the word, and in a list of things each one's own mark, which tells them apart (the places in Files, the containers behind a traffic strip's *Show all*, Just Hub among the servers). The assistant's permission menu keeps the lock the toolbar shows for each mode, full access in amber. A new exception is named, with its reason, in the unit's list. | unit `components/ui/menu-words.test.js` (no menu item in `src` starts with a glyph, except the named ones), unit `components/verbs.test.js` (a verb's item is its word); spec `database-control-center.spec.ts`, `github-ui.spec.ts`, `deploy-stack-page.spec.ts` (an open menu draws no glyph) |
| **No arrow on a card** (24 Nov 2026) | The Databases control center's cards and its found rows carry no arrow at their end, which D5 asks for elsewhere: the card and its name open it, and a found row's verb is drawn as a small button's face (`ChoiceRow arrow={false}`). The fleet's project cards (`/deploy` and the Overview) dropped theirs on 25 Nov 2026, and so did the GitHub page's repository cards and its pull request and issue rows when it was redrawn that day. The Docker overview's container cards, its activity rows and its compose project cards dropped theirs on 30 Nov 2026 ("it's self explanatory that you can click it"; `ChoiceRow arrow={false}`, `Row arrow={false}`). Remote Desktop's computer cards dropped theirs on 11 Dec 2026 ("we don't need arrows inside the cards, it is clear we can click them"), and with it the Connect button that said the card's press again: the other way in is in the card's menu. D5's arrow stands on the other pages until the operator says otherwise. | spec `deploy-projects.spec.ts` (a project card draws no arrow), `docker-overview.spec.ts` (no card or row draws one), `remote-desktop.spec.ts` (no arrow and no Connect button on a computer's card); convention for the rest |
| **The rail is Just Hub's** (27 Nov 2026) | The sidebar is drawn as Just Hub's, after the operator compared the two: "the hierarchy and buttons, overall everything is better". The wordmark, the search glass, the way back, the panel's name, the group labels and every row's glyph stand on one line 20px in. A panel's name is `text-title` semibold after its glyph or mark, never an eyebrow. Group labels are the eyebrow in the faint ink with 20px above each group. Every row is body 500 in the secondary ink after a muted glyph, and the current row is the accent fill, primary text and its glyph in the mark's ice. The search field is the Hub's 32px control face, and the account is an unframed row under a hairline. Hover is colour only (motion.md), so the Hub's chevron nudge stays out. [`shell.md`](shell.md), *How the rail is drawn*. | spec `navigation.spec.ts` (*the rail is drawn as Just Hub's*: the one line, the panel's name a size above its rows and not in caps, faint labels, one weight, ice only on the current glyph) |
| **BarReading is leaving** (30 Nov 2026) | The operator, pointing at the Docker overview's Processor / Memory / Recent band: "do not use this component we will remove it everywhere in the app". Build nothing new on `BarReading`. A reading goes in a section head's count, a card's columns or a `ReadingLine`; what a band listed is its table's. D10's band, and every page here that still sends a band to `BarReading`, is retiring with it. The product-wide removal is its own job: until then the bands that exist stay, and the order that holds between frames lives in `lib/settle-order.ts`, where nothing depends on the band. | convention; spec `docker-overview.spec.ts` (no `bar-reading` on the overview) |
| **The Docker overview opens on its containers** (30 Nov 2026) | Not a picture: the operator found the band and the engine drawn as a `WireFlow` picture "a bit too much" for a page opened to see which containers are there and whether any are in trouble. The overview is the identity line, then its containers as cards beside what happened to them, then the compose projects beside the disk or the cleanup ([`decisions/host.md`](decisions/host.md)). It is D2's exception, and holding `/docker` to D2 puts nothing back on top. | spec `docker-overview.spec.ts` (no `wire-flow`, no `bar-reading`, no tiles) |
| **List rows never grow** | A row is one height in every state. Nothing expands under it. Details go in a popover or a page. | spec `design-system.spec.ts` (*nothing on … moves while its reads land*, *… first row stands where it lands*); convention |
| **The identity line** (16 Nov 2026) | A phone's header is one row and one line of facts, danger and warning facts first. A command on a phone is its icon. No destructive verb takes the brand face: it goes behind the `⋯`. `?` ends the identity line, and has a row only where a back link shares it. | [`components/page-header.md`](components/page-header.md#the-identity-lines-rules); spec `deploy-header.spec.ts` (one row on a phone); unit `identity-header.test.js`; convention for the rest |
| **No illustrations** (8 Dec 2026) | Pointing at the container page's wiring picture (its ways in on the left, the container in the middle, what it keeps on the right), the operator said: "remove this like illustrations, don't use them anywhere". Build no new `WireFlow` or wiring picture: say the facts as words, tables or a list where they are read. The container page drew its last in 0.9.3, and an image's page, a volume's page, a network's page and a stack's page (its map) their own on 10 Dec 2026 (a network's way out and the networks its members join it to are words and a table on its Overview), a GitHub repository's Overview its picture of the repository wired to its checkouts on 11 Dec 2026, and Remote Desktop's overview its picture of a session's path on 11 Dec 2026 (the operator: "remove the top visualization, I don't like it"); the pages that still draw one (a process's and a service's, the proxy's ports) are the operator's to call, and D2 is held to this. | spec `container-page.spec.ts` (*the overview says how it is reached in words and tables, not a picture*: no `wire-flow`), `docker-image-page.spec.ts` (*the image alone*: no `wire-flow`), `docker-network-overview.spec.ts`, `remote-desktop.spec.ts` (no `wire-flow` on the overview); convention elsewhere |
| **A container is the whole page** (8 Dec 2026) | `/docker/containers/[id]` has no rail of the other containers ("no need for it") and no Alt+↑/↓ walk: the identity line, the views, and the open view the full width. Logs, Storage, Configuration and Shell are workbenches held to the window. D9's rail does not apply to it. A volume's page (`/docker/volumes/[name]`) took the same shape on 10 Dec 2026 when the operator asked for "the same full overhaul": no rail, no walk, an Overview read in the gutter, and Files and Configuration held to the window. | spec `container-page.spec.ts` (*the page is the container alone*, *Logs, Storage and the shell take the window under the views*); spec `docker-volume-page.spec.ts` (*it opens on the volume's line and its Overview, with no picture and no rail*) |
| **An image is the whole page** (10 Dec 2026) | `/docker/images/[id]` was asked to be overhauled as a container's was: no rail of the other images, no walk, no picture. The identity line, three views (Overview, Layers, Configuration), and the open view the full width; Layers (what were Layers and History) and Configuration (with Inspect) are workbenches held to the window. D9's rail does not apply to it. | spec `docker-image-page.spec.ts` (*the image alone*, *the old addresses land on the views that hold them now*, *the workbenches draw no frame*); `design-system.spec.ts` (held to the window) |
| **A network is the whole page** (10 Dec 2026) | `/docker/networks/[name]` is held to the container page's shape ("do the same for the networks page"): no rail of the other networks, no Alt+↑/↓ walk and no step arrows; the identity line with only the facts that are not the expected answer (who made it, a driver that is not a bridge, its subnet), then the views. The Overview is read in the gutter; Members and Configuration (Settings · Inspect, `?tab=inspect` opening Inspect) are workbenches held to the window. D9's rail does not apply to it. | spec `docker-network-page.spec.ts` (*the page is the network alone*, *Members and Configuration take the window under the views*) |
| **A stack is the whole page** (10 Dec 2026) | The operator asked for what the container page had been given ("do the same for the stacks page"): `/docker/stacks/[name]` has no rail of the other stacks and no Alt+↑/↓ walk, no picture of how it is reached (`StackMap`) and no band (`StackUsageBand`). Its views are Overview (read in the gutter), and Logs, Files and Compose, workbenches held to the window; Compose is the file, its deploy preview and its history as one view, and the old `?tab=services`, `?tab=preview` and `?tab=history` land on them. D9's rail does not apply to it. | spec `stack-page.spec.ts` (*the page is the stack alone*, *Logs, Files and Compose take the window under the views*, *the old ones land where they went*) |
| **A repository is the whole page** (11 Dec 2026) | The operator asked for the container page's overhaul on a GitHub repository's page (`/github/[owner]/[repo]`): "we don't need the rail to switch between repos", and of the Overview's picture of the repository wired to its checkouts and worktrees, "just remove it". No rail of the other repositories, no Alt+↑/↓ walk, no picture: the identity line with only the facts that are not the expected answer, then the views. Overview, Access and Settings are read in the gutter, the checkouts said in words; Commits (the branches beside the history of the one picked), Pull requests, Issues and Actions are workbenches held to the window, a list beside the one thing picked in it. `?tab=branches` lands on Commits and `?tab=collaborators` on Access. D9's rail does not apply to it. | spec `github-repo.spec.ts` (*the page is the repository alone*, *an old address lands on the view that holds it now*) |
| **No metric cards on a project's Overview** | That page is a real logo, a sentence and one coloured picture. | spec `deploy-project.spec.ts` (no `stat-tile` on the Overview) |
| **Canvases move like Excalidraw** | Trackpad pans, pinch zooms, a mouse drags, frames drag. Nothing changes size with zoom. | unit `canvas-move.test.js` |
| **The assistant feels like a chat** | Answers like a chat, tools only when needed, a round arrow send, full pages over sidebars. | convention |
| **Each page declares one register** | Reading or flow ([`patterns/registers.md`](patterns/registers.md)). | spec `design-system.spec.ts` (*every page declares one register*) |
| **Bun only, Prettier, comments say why** | Prettier with no semicolons, double quotes, 100 columns. New dependencies need a licence check. | `scripts/test-changed.sh` (Prettier, ESLint); convention for the licence |

## The deploy standard, D1 to D14

Copied from the 13 Nov 2026 UI map (`tools/rubric.md`), which rated every page against it. A
workbench (the terminal, Files, a database's Data, Query, Schema and Diagram) is one surface held
to the window, the sheet its frame: judge it on D3, D5, D11, D12, D13 and D14, and on whether its chrome matches the Git
workspace, the server map and the assistant. Say which traits do not apply rather than failing them.

| Id | Trait | At the standard | Not | Held by |
| --- | --- | --- | --- | --- |
| D1 | **Identity header** | The page opens on what it is about: a logo tile, the name, one line of live facts (source, branch, release, a state dot and word), verbs at the far right (one brand-faced command, the rest in a `⋯` menu). | A bare text title, no header, or a toolbar of equal grey buttons. | spec `design-system.spec.ts` (*… keeps the identity line's rules*, at 1440 and on a touch phone); page specs check their own line (`network-overview-firewall.spec.ts`, `docker-overview.spec.ts`) |
| D2 | **A picture first** | The first block is a picture of the thing: a wiring picture (`WireFlow`, `WireNode` and `WireMark` with beams) of what is connected to what, or the thing itself (the site preview). The Docker overview is the operator's exception (*The Docker overview opens on its containers*, above), and *No illustrations* (above) stops any new wiring picture: a new page opens on the thing itself or its identity and facts. | A row of figures or a table first. | unit `wire-flow-model.test.js` (the picture's shape); convention |
| D3 | **Colour and life** | Real product logos (`ProductLogo`, `ProductGlyph`), a status dot with its word, a hue per measure with a sparkline, strips of recent runs, a beam or shimmer on work in flight. | A grey page of text, hairlines and numbers. | unit `product-logo.test.js`; convention |
| D4 | **Readings in words** | A reading is a sentence beside a mark ("16 known vulnerabilities in release 2"), or a `ReadingLine`: a glyph, a name, the reading and its last hour. Where a figure stays a tile it carries a sparkline or a strip and a colour. | A `StatGrid` of bare grey `StatTile`s opening the page. | spec `deploy-project.spec.ts` and the deploy page specs (no `stat-tile`); convention elsewhere |
| D5 | **Things you open are cards** | One bordered, rounded row per thing (`ChoiceRow` in a `ChoiceList`): logo tile, name over a mono line, state in aligned columns, an arrow at the end, a `⋯` menu. One height in every state. | A plain `RowList` or table row that happens to be clickable; a row that expands in place. | convention |
| D6 | **Sections are a title and a hairline** | Title left, a count or small fact right, the section's one verb as a small outline button on the title line. No box around the section. | Framed `Panel`s around ordinary sections; panels inside panels. Frames are for tables, panes, wells and the danger zone. | spec `design-system.spec.ts` (*a settings page's sections are the level under its title*); convention |
| D7 | **Tables only for readings** | A table where rows are read down their columns; one line per row; framed where it is a block on a page; the name is the button. A table that *is* the page draws no frame, and its heading holds to the top of the sheet as the page scrolls (30 Nov 2026, the operator on `/docker/containers`: "build it inside the page, not a frame in the page"; the sheet is already its frame). | A table for three items; rows that are really destinations; wrapped two-line cells; a frame round a table that is the whole page. | spec `docker-containers.spec.ts`, `stacks-ui.spec.ts`, `docker-images.spec.ts` and `docker-volumes.spec.ts` (*the page is the list: no band over it, no frame round it*, *the heading holds to the top of the sheet as the list scrolls*); convention |
| D8 | **Settings as a form you read** | One centred column (about 770px), sections with a title, a facts line with marks, then fields; switches as full-width rows on hairlines; `Segments` for small choices; a picture where the setting has a shape; one floating save bar; a strip of what is pending. | Framed cards side by side, a Save button per card, explanatory paragraphs. | spec `deploy-settings-a.spec.ts`, `deploy-settings-b.spec.ts`; convention |
| D9 | **Detail is a page** | An item's detail is its own route: header, views in the address (`?tab=`), a rail of its siblings from `xl` (not a container's, an image's, a volume's, a network's, a stack's or a GitHub repository's: *A container is the whole page*, *An image is the whole page*, *A network is the whole page*, *A stack is the whole page* and *A repository is the whole page*, above). A sheet is fine for a small add or edit form. | Rich detail in a `SidePanel` over the list. | spec `processes-ui.spec.ts`, `network-device-page.spec.ts`, `container-page.spec.ts` (the old address lands on the page, the views in the address); unit `rail.test.js`, `detail-page.test.js` (the one `Rail` and `DetailPage`) |
| D10 | **Bands, ranks and charts** | A band is a `BarReading`, which is retiring (*BarReading is leaving*, above): build no new band, and put a reading in a section head's count, a card's columns or a `ReadingLine`. A ranked list is a `RankList` with figures in aligned columns; latency in words ("19 in 20 inside 412ms"); a chart has a Min / Mean / Max / Now line under it and a hue per series. | `BarList`, rows under a bar, p50 / p95, an unlabelled grey chart. | lint `design-system/latency-words`, `design-system/primitives` (`[bar-list]`); unit `bar-reading-model.test.js` |
| D11 | **Holds still** | The page has its final shape while loading; rows and bands keep one height in every state. | Blocks that grow as data lands, spinners that collapse, layout shift. | spec `design-system.spec.ts` (*nothing on … moves while its reads land*, layout shift under 0.02, *… first band stands where it lands*, and at a tablet's width *… toolbar and first row hold still at 820px, as the list lands and as a search narrows it*) |
| D12 | **One pane on a phone** | At 390px a page of several panels shows one full-height pane over a bar at the foot; lists become cards; nothing is cut off. | Panels stacked into small scrolling boxes; a table scrolled sideways for its main reading. | unit `phone-panes.test.js` (no hand-drawn foot bar); convention |
| D13 | **Designed empty and unavailable states** | A picture or logos, one sentence, the next step as a button. | A grey sentence, a raw daemon error. | unit `missing-thing-model.test.js`; convention |
| D14 | **Few words** | No sentence under a title, a verb is a word, mono for names and addresses. | Paragraphs under headings, helper text on every field. | type (no `description` props); convention |

## Tensions, and the operator's answers (15 Nov 2026)

Each is a best-practice change that touches a decision above. The operator answered all ten.

| Id | Best practice asked for | Answer | Where it lives |
| --- | --- | --- | --- |
| T1 | Raise 10px and 11px text on touch screens | **Adopted, then folded into the scale** (0.9.1): every step went one pixel up on every pointer, so `text-hint` is 12px and `text-micro` 11px on a desk too. | [`foundations/type.md`](foundations/type.md) |
| T2 | A way to pause endless live motion (WCAG 2.2.2) | **Adopted.** `data-motion="paused"` on `<html>` pauses every animation, as `prefers-reduced-motion` does. The control is Pause animations in the account menu, kept per browser. | [`foundations/motion.md`](foundations/motion.md) |
| T3 | 3:1 edges on controls (WCAG 1.4.11) | **Adopted.** Inputs, selects, checkboxes and switches draw a 3:1 edge in the control-edge colour. Other borders are unchanged. | [`foundations/colour.md`](foundations/colour.md) |
| T4 | Sortable tables for compare-and-sort lists | **Not adopted.** Things you open are cards. Ports becomes a `ChoiceList` with sort in its toolbar. | D5, D7 |
| T5 | Expandable rows | **Not adopted.** List rows never grow. | the decision above |
| T6 | Percentiles for latency | **Not adopted.** Latency stays in words; the exact figure can sit in an `Explain`. | D10 |
| T7 | Help text under risky settings | **Not adopted.** No help text under titles. The reasoning goes in an `Explain`; a confirmation names its object. | D14 |
| T8 | Autosave for single toggles | **Not adopted.** Settings keep one save bar. | D8 |
| T9 | Move `--chart-5` off the success hue | **Adopted.** `--chart-5`, the RX colour of every in/out pair, moves to a cyan near hue 200. | [`foundations/colour.md`](foundations/colour.md) |
| T10 | Keyboard and single-pointer alternatives on canvases (WCAG 2.1.1, 2.5.7) | **Adopted.** Arrow keys slide the server map, the databases map, a database's Diagram and a drawing, and move what Enter or a click picked on them (2.1.1). The keys are not a single pointer: Move buttons (`MoveBar`) carry what is chosen a press at a time (2.5.7, 0.9.1), the chosen box or system from the two maps' inspector, the focused table from a Diagram's inspector, and a drawing's selection from Excalidraw's foot. | [`foundations/layout-phone.md`](foundations/layout-phone.md), [`patterns/accessibility.md`](patterns/accessibility.md) |

## What the linter refuses today

Every id the two plugins define is below; `docs-catalogue.test.js` fails when one is missing, or
when a page still calls a defined id "coming".

There is one checkbox and one spinner: `Checkbox` (`components/ui/checkbox`) and `Spinner`
(`components/loading.tsx`). `design-system/primitives` refuses a native `<input type="checkbox">`
(`checkbox`) and a hand-spun `LoaderCircle` (`spinner`) outside `components/ui`, `state.tsx`,
`loading.tsx` and `icons.tsx`, an import of `BarList` anywhere but the Query page's Chart view
(`bar-list`), and a `Field` of several controls that is not a `group` (`field-group`), whose
controls would each take its one id.

`design-system/tokens` refuses a value typed by hand where a token exists: `type-scale` (a
`text-[Npx]`), `tone-tint` (a hand-mixed tint), `radius-bare` (a bare `rounded`), `radius-scale`
(`rounded-2xl` and up), `radius-arbitrary` (a radius typed by hand), `focus-ring` (a hand-written
focus ring, or a bare `outline-none`), `row-reveal` (a hand-written hover reveal),
`hardcoded-palette` (Tailwind's own colours), `ink-opacity` (a text ink faded with `/NN`),
`colour-var` (a registered colour reached through `var()`), `z-layer` (a z-index typed as a
number), `media-literal` (a viewport width typed by hand), `container-arbitrary` (a container width
typed by hand), `animate-pulse-status` (`animate-pulse` on anything but a placeholder) and `vh-unit`
(a height in `vh`).

`retired-apis/retired` (`eslint-rules/retired-apis.mjs`) refuses a pattern assembled by hand where a
shared component owns it, and a name kept only so that its callers could move: `fact-dot` (a dot
drawn as its own item in a line of facts), `host-identity` (the identity header's old name),
`tab-strip` (a view strip by hand), `toggle-group` (a raw single toggle group), `more-menu` (a
"more" menu by hand), `clipboard` (the clipboard reached past `lib/clipboard.ts`), `copy-control` (a
copy control declared beside its caller), `list-skeleton` (a list of cards imitated while it loads),
`sweep` (a sweep bar by hand), `status-dot` (a status dot by hand), `stat-grid` (a row of tiles
outside Metrics, a container's page and a log lens), `icon-button` (an icon-only button),
`back-link` (a back link built as a constant) and `route-params` (a route segment decoded by hand).
Each message names the replacement and its page under `components/`. A file not yet held to an id is
listed in `eslint.config.mjs` with its reason, and the list only shrinks.

`design-system/latency-words` refuses p50, p95 and p99 in text. `eslint.config.mjs` holds every
`.tsx` to `jsx-a11y`'s recommended rules and lets only `Modal`, `PaletteModal` and `SidePanel`
import the raw `Dialog` and `Sheet`.
