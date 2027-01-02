# The server map

`/map` draws every system the server runs as its own diagram: each deployment, each Compose stack
nobody deployed, each PM2 app, a service something is wired to, a container or a database on its own —
and this dashboard itself — with what it is made of and what it is wired to, left to right the way a
request travels and the data settles. It answers "what does this deployment touch, and what touches
it" without opening every section in turn, and every box on it is a way to the page that manages that
thing.

The backend is `api/handlers_map.go` (the routes, the reads, the per-account filter),
`api/map_sources.go` (the held answers), `api/map_build.go` (the pure join: the kinds and the lines a
kind draws as it is read) and `api/map_links.go` (the lines between kinds, and one line per pair); the
store holds `map_layouts`. The frontend is `app/(dashboard)/map/`, `components/map/` (a system's
frame is `frame.tsx`), `lib/server-systems.ts` (which systems there are, and where every box in one
goes), `lib/server-map.ts` (what each kind is called, and the arrangement's document) and
`lib/map-room.ts` (what keeps two frames, or two boxes, from being drawn one over the other).

The same canvas draws the databases map (`/databases/map`, [below](#the-databases-map)): one diagram
for each database instead of each system.

## What the map is not

- **Not a place to change the server.** Nothing on the map mutates anything. A box opens its own page,
  which keeps its own capability checks, destructive guards and typed confirmations; *Deploy a
  project*, on a server with nothing to draw, goes to the page that does that. The only write the map
  makes is the account's own arrangement.
- **Not a diagnosis.** A box's state is what that thing's own page measures — a container's state and
  health, a backup's last run, a certificate's days left, whether a database answered the fleet's
  dial — cut to one word and one dot. The map reaches no verdict of its own and carries no attention
  list (0.7.5's rule). A source that could not be read says so, with its reason, and is never drawn
  as an empty system (security invariants: an unavailable reading is neither healthy nor a problem).
- **Not a guess.** A line joins two things only where the server knows they are joined: a label, a
  route the proxy holds and the socket's owner behind it, a binding, a variable's typed reference, an
  address the databases topology found in a running container's environment, a mount, a folder a
  backup takes (a volume's by the folder its files are always in, `dataPath`: a bind volume's bound
  folder, none for a share's, whose mountpoint is empty while nothing mounts it). No relation is
  inferred from a name.

## What is on it

Only what a system is made of: deployments, this dashboard, Compose stacks, containers, databases,
volumes, domains and their certificates, streams, the checkouts things are built from or run in,
backups, the services and PM2 apps something is wired to, and the tailnet. Images, networks,
accounts, API keys, shells, drawings, schedules, alert rules and the firewall are on their own pages
and not here; the backend still sends them (`GET /map` is one reading for every page that wants one),
and `SYSTEM_KINDS` is what the map takes of it. A systemd unit nothing is wired to is not drawn: a
thousand units are the services page's to list. Nor is a volume the server reads as `unused` with no
link to anything: a server can pile up hundreds of them, and the volumes page is where they are
reviewed and removed. A volume with a backup, or one that is in use, stays drawn.

## Systems

`detectSystems` (unit-tested in `lib/server-systems.test.js`) finds them in this order, which is the
rail's: this dashboard (`dashboard:self`), the deployments, the stacks no deployment runs, the PM2
apps, the containers on their own, the databases nothing above took, the services something is wired
to, and last one system — *Everything else* — for what nothing claims (a domain whose upstream is not
on this machine, an unused volume that is backed up, a folder backup, a checkout nobody builds
from). Within each kind, worst first and then by name.

A system grows from its anchor along the links the server sent, and only along them (`CLAIMS`): a
deployment takes its release containers and stack, the databases it is bound to, names or depends on,
the domains routed to it and the checkout it is built from; a stack takes its members; a container
takes the volumes it mounts, the databases it serves, pools for or names, the domains and streams
routed to it, and the backups that pause it; a database takes the container or unit it runs in, its
pooler and the backups that dump it; a domain takes its certificate; a volume or a checkout its
backups; a PM2 app its working folder's checkout and its domains; this dashboard its own stack, the
domains routed to it, its address, its store and the tailnet its address is on. Claims run one way,
from what a system is towards what it keeps — a container never takes the stack it is in — so a
database container in somebody else's stack does not pull that stack into a deployment's diagram.

What two systems both reach is drawn in each and marked shared (`SystemNode.shared`): one Postgres
three deployments use is in all three, with its container, its volume and its dump, so each diagram is
whole on its own; the inspector lists *Also drawn in* and flies to the others.

## The shape

Each system is laid out in columns (`place`): the tailnet, then where traffic arrives (domains,
streams, the dashboard's address), then what the system is (the deployment, this dashboard, a stack's
own card), then what it runs (containers, services, PM2 apps), then what that keeps (databases,
volumes, the dashboard's store), then what takes a copy (backups). A column a system has nothing in is
not drawn. Lines leave a box on its right and arrive on the next one's left, a workflow editor's
wiring. Within a column the boxes are ordered to cross as few lines as the column before allows (two
sweeps of barycentres), then set level with what they are wired to where there is room and pushed down
where there is not. The same reading lays out the same diagram.

- **A stack a deployment or this dashboard runs is a frame** round its containers, with one line from
  the deployment to the frame rather than one to each member. A stack that is a system of its own is a
  card at the head of its members, wired to each.
- **What hangs under a box rather than in the flow is a satellite** — a round sub-node on a dashed
  line from a labelled port on the box's foot, n8n's tools under its agent: the checkout a deployment
  is built from or a PM2 app runs in (*Source*), a domain's certificate (*TLS*, one under each name it
  covers), and the logs a deployment, this dashboard, a container on its own or a PM2 app opens on
  (*Logs*, a box the frontend adds that opens that thing's own logs).
- **Every kind is its own shape** (`Face`), so a domain is told from a database before either name is
  read: the deployment and this dashboard are the large card (`hero`); where traffic arrives is
  rounded on its left like a trigger (`entry`); a database is a cylinder; a volume a disk; a backup a
  card with its schedule along its foot; a service or a PM2 app a terminal's window; a container is
  drawn by its role (`containerRole`) — a web container wears a browser's bar, a proxy is cut to a
  gateway's point, a database container is a cylinder, a cache and a queue are smaller and rounder,
  an API, a worker, storage, search and monitoring say so in the eyebrow. The role is read from the
  image's product (Postgres is a database wherever it runs) and, for a language's image, from the
  container's name (`shop-worker-1`, `just-dashboard-backend-1`). It decides how a box looks and
  nothing else: no line is drawn from it.
- **What nothing claims stands on shelves** (`shelve`), because it is not one flow: thirty checkouts
  nobody builds from are thirty unrelated things, and in the one column their kind has they were a
  tower taller than every other system put together. Each thing is laid out with what a line joins it
  to — a domain over its certificate, a volume beside the backup that takes it — as a small diagram
  of its own, and the diagrams stand in rows, one kind after another in the rail's order. A kind that
  fills a row wraps under itself; kinds with a few things each share a row. A row runs to about one
  and a half times the square the diagrams' areas make, and to no less than `SHELF.least`, so a
  handful of things is one row. Its head and its rail row lead with what there is most of.
- **The atlas** (`layoutAtlas`) puts every system's frame on one canvas, in rows that read in the
  rail's order, about one and a half times as wide as the square their areas make. A frame's head is
  the system's mark, name, kind, what it holds and its anchor's state.
- **A frame is drawn as its kind** (`SYSTEM_LOOK`, `components/map/frame.tsx`), so a deployment's is
  told from a stack's before its head is read: a deployment, this dashboard, a container or a
  database on its own is a card with its head as a band; a Compose stack is a folder with its head
  on a tab, never the frame's whole width, so the body's top shows beside it; a PM2 app or a service
  is a window with three dots on its bar, in the line's ink rather than its colour, since they stand
  on the line its state's dot does; what nothing claims is a dashed outline. Each kind has a colour
  of the tag ramp without red or amber, which a status speaks in (blue for a deployment, cyan for
  this dashboard, green for a stack, violet for a process, slate for a container, pink for a
  database), as a wash on its head, its edge and, faintly, its ground. The head's wash is 12% of it
  on the deepest ground (`--map-head`; the card without a colour): at 20% on the card a failing
  system's state, in the red, measured 3.7:1, and `lib/utils.test.js` now holds every ink to 4.5:1
  on every frame's head and ground in every colour. The ground is opaque: it was the card's at 42%
  over the canvas, and where two frames met one was read through the other (29 Nov 2026). A stack's
  frame inside it is a step back towards the canvas, opaque too. Its corners are the radius ladder's
  (`rounded-xl` for a block, `rounded-lg` for a window).
- **The system being read** wears the brand's blue on its edge, the chosen box's, with a pixel more
  of it outside so nothing inside moves; it was the pale `--rule-brand`, as faint as a coloured
  frame's resting edge. Under forced colours, which draw every edge in the text's colour and no
  shadow, that edge is the system's `Highlight`, and a colour's swatch in the menu keeps its colour.

## Moving it

The canvas moves the way a whiteboard's does (Excalidraw's), set once for every canvas of the product
in `components/canvas-move.ts`: `CANVAS_MOVE` is spread into each `<ReactFlow>` and `useCanvasPinch`
takes Safari's pinch, so the map and a database's Diagram answer one gesture the same way.
`canvas-move.test.js` fails for a canvas that takes neither, or that sets one of the gestures itself.

- **On a trackpad** two fingers slide it (`panOnScroll`, at the fingers' own pace) and a pinch zooms it
  about the fingers — a pinch arrives as a wheel with Ctrl held (`zoomOnPinch`). Safari sends its
  pinch as `gesture*` events instead, and would zoom the page with it: the canvas takes those itself,
  zooming about where the pointer last was, and lets go of any Ctrl-wheel Safari also sends during
  one so a pinch zooms once.
- **With a mouse** a drag on open ground slides it — inside a system's frame as well as between frames,
  since a frame is not draggable and so not `nopan` — and so does a middle-button drag anywhere. Its
  wheel slides it too (Shift for sideways); Ctrl or ⌘ with the wheel zooms. Space held makes any drag
  a slide. Double-clicking the canvas does not zoom.
- **Keys**, wherever the page has the keyboard and not a field: Ctrl/⌘ `+` and `−` zoom, Ctrl/⌘ `0` is
  the real size, Shift+1 fits every system and Shift+2 what is chosen. The zoom buttons show the
  percentage, which goes back to 100% when pressed. A database's Diagram has the three zoom keys
  too (`zoomKey`), heard like its other keys only while the keyboard is in the diagram.
- **Arrows**, while the keyboard is on the canvas (a click on open ground, or Tab): they slide it 48px,
  240 with Shift, never past where 48px of the picture is left on screen, and the place is kept as a
  slide by the pointer is. A box or a system's frame reached by Tab shows the focus ring and is not
  picked: the arrows go on sliding until Enter picks it, as on a database's Diagram. A chosen box, or a
  frame Enter picked, moves 8px, 40 with Shift, saved as a drag is. Escape lets it go and leaves the
  keyboard on the canvas (`components/map/canvas-keys.ts`).
- **Nothing changes size but by the zoom.** Every word, box and line is drawn once at its own size and
  the zoom scales the picture; from far out the boxes and their names are smaller, never re-lettered,
  faded or swapped for a title.

A box can be dragged where the reader wants it inside its system: the place is kept against the
account, by node id and relative to its system (`system:project:1/db:3`), so a reading that adds a
container lays that one out and moves nothing the reader put. A satellite nobody moved follows the box
it hangs under, a stack's frame is drawn round wherever its containers and what hangs under them
are, and the system's frame
grows round whatever left it (`settle`, `frameBox`).

**Nothing is drawn over anything** (29 Nov 2026: a frame that grew round a box dragged out of it
grew over the one beside it, and a system carried onto another stayed there).

- A box let go of over another box of its system, or over a stack's frame it is not in, stands at the
  nearest place clear of them, 12px apart — the closest the atlas itself lays two out, a stack's
  containers or a box's satellites, so a box put back where it was fits there — with the satellites
  that follow it counted as part of it (`clearDrop`). Only a box let go of *on* another is moved: one
  put close beside another stays where it was put. A stack's container, or what hangs under one,
  takes its stack's frame with it, and that frame may not grow over what is not the stack's either
  (what already stands closer to the frame as it was drawn than two boxes keep, on any side, may
  stay as close); where no place will do, the box goes back to where it stood, as close to what was
  beside it there as it was. A press of an arrow or a Move button is held to the same, along the
  line it was stepped on: stepped into another box it goes up to it, and the next press takes it
  past, never back. A drop, a step, a carry or a look that ends where it began changes nothing and
  is not saved: a carry put down where it was taken from is not handed on, and `update` drops a
  change whose updater hands the document back unchanged. A box let go of is moved by whole pixels
  of the canvas from where it stood, so one brought back to a half-pixel atlas place is back exactly
  there. A place worked out against a fractional edge is not taken for over it (`overlaps` allows a
  hair).
- A stack's frame holds its containers and what hangs under them, as the atlas lays it out, and is
  redrawn round them only when one of them moved (`settle`): it was drawn round its containers
  alone, so a container's checkout hung out of it, and a box moved anywhere in the system, or kept
  exactly where the atlas put it, redrew every stack's.
- Frames keep 24px between them (`FRAME.room`), less than the atlas's 96, so systems can be put
  closer than the map puts them. Every frame stands where it was carried, or where the atlas puts
  it, unless one with more say is there; then at the nearest clear place (`makeRoom` in
  `lib/map-room.ts`, a tie going on the way the atlas reads: right before under, under before over).
  The system in the reader's hands has the most say — the one a box is being dragged in, or whose
  frame is being sized, moved by the keys or unfolded — then the rail's order. So a frame grown by a
  drag or a size pushes what it grows into out of its way as it grows, and lets it back as it
  shrinks, measured from where everything stood when the reader took hold (`held`).
- A system carried by its head goes over the rest while it is carried, every part of it (each
  system is a layer of its own: its frame, its stacks, its lines, its boxes, `layer` in
  `canvas.tsx`), and is put down at the nearest place clear of them: dropped on another system, it
  lands beside it. The others do not move for a carry.
- What moved to make room is written down with the change that moved it (`settleFrames`), so the
  next visit draws the same picture. A reading that grows a system, or an arrangement saved before
  this, is drawn clear the same way without being written until the reader next changes something.

A whole system is carried by its frame's head (`map-frame-grip`, a grab cursor): the canvas picks it
up on the press, moves it once the pointer has gone a few pixels — less is a click, which only makes
it the system being read, without moving the camera — and saves the frame's corner by system id when
it is put down. A system nobody carried keeps the place the atlas gives it. The head takes no native
drag: pressed on the system's logo, the browser took the press for a drag of the image and cancelled
the pointer a few pixels into the carry, which put the system down there. A carried frame, and a
frame being sized, follows the pointer as the view is at each move, so a pinch or a slide in the
middle of one keeps it under the pointer.

**A frame is the reader's to shape** (`MapDocument.sections`, by system id):

- **Its size**, from any edge or corner (`map-frame-edge`; the bottom right corner is drawn while
  the pointer is on the frame). A folder's are drawn against what it draws, not the node's box,
  whose top right beside the tab is open canvas: its top is the tab's top and its top left the tab's
  corner, and its top right, its right and the body's top beside the tab are the body's. It is never
  drawn smaller than what is in it, nor narrower than its head needs (`SECTION_MIN`), so a box still
  takes the frame with it past an edge. What is saved is the size drawn. *Autosize* in the head's
  menu lets the size go (it was *Fit to contents*: three words, and the zoom bar's *Fit* is the
  camera's). With a single pointer, the inspector's *Size* buttons make the system being read a step
  wider, narrower, taller or shorter from its far corner (WCAG 2.5.7, as *Move* is for carrying it);
  a way that would change nothing is held (`MoveBar can`, `aria-disabled`, so the keyboard stays on
  it) and its tip says why.
- **Its colour** and **its shape** (card, folder, window or outline), from the head's *Colour* and
  *Shape*. Each list marks its kind's own *(default)*, and choosing that forgets the reader's choice
  rather than writing the kind's down; what nothing claims has no colour of its own, so its list
  starts with *None (default)*.
- **A fold**: the chevron on the head (*Fold monitoring*, *Unfold monitoring* once folded, the verb
  it does as the menu's says it), or *Fold* in its menu, draws the system as its head alone and
  nothing in it — no box, no line. Folded, the head is the whole 64px frame, inside its edge. A box
  chosen from the inspector in a folded system unfolds it.
- **Reset**, in the menu, forgets its look, its size and where it was carried. It goes back to where
  the atlas puts it, or, when the reader has put another system there since, beside that one, which
  stays: a Reset pushes nothing the reader placed.
- Folding a system with one of its boxes chosen lets go of the box, which is no longer drawn. A box
  chosen on a phone in a folded system unfolds it on the phone alone (`opened`), since a phone
  writes nothing.
- A click in the head's menu, or on its buttons, is theirs: it does not also pick the system (the
  click reaches the frame through the portal). ArrowDown on the menu's button opens the menu and is
  not also a step of the canvas. A size whose release brings no click, or one that ends where it
  began, is not taken for a click on the frame, and a size that ends where it began is not saved.

The head's chevron and menu (*More actions for monitoring*) have a column of their own, always
drawn and quiet until the pointer or the keyboard is on the frame (`DimActions`). Their glyphs
scale with the map. As the camera pulls away, each button reserves 24px of screen width for a mouse
and 44px for touch, up to half the header for both buttons together. On an open frame, a
taller target uses the clear space between the top resize grip and the first node. On both editable maps, the inspector's **⋯** menu repeats the same commands
(`sectionVerbs`) when a system is in focus and no box is selected. Its size stays independent
of the camera. On a touch screen the trigger and items each reserve a 44px target even when
a folded frame is smaller than that. A phone shows no frame controls. The head is held
in the same element in every outline, so a shape chosen or a Reset pressed from the keyboard keeps
the keyboard on the menu's button. *Drag to move this system* is said over the head's mark, name and
state, not over its buttons, which have tips of their own. A key pressed in the menu is the menu's:
the canvas no longer hears it through the portal, so Enter on an item does not open the chosen box's
page.

**Tidy up** forgets every box's position, every system's place and every frame's size (with *Undo*
in its toast), and keeps each frame's colour, shape and fold, which are what the reader made of a
system rather than where it stands. Its *Undo* gives back the places and the sizes and keeps a colour, a
shape or a fold given since. It sits in the zoom controls and appears only once something has been
moved or sized.

## What is on the canvas

Nothing runs over the canvas: no toolbar, no search, no minimap. On a desk the rail starts at the top
of the frame, under the map's mark and its name (`MapBoard.rail.head`, which the databases map
shares, so both maps' rails are headed level with the inspector's head), the zoom controls float at the bottom left (with *Fit*, *All* and *Tidy up*), and the
inspector's toggle and full screen float at the top right. On a touch screen or when the columns
move into the pane switcher, those two controls sit at the bottom right to keep Fold reachable.
The save status sits above them. A failed save still says so in a toast.

At the bottom right, once the reader moves, sizes, colours or folds something, one word says whether
it is kept (`SaveWord`, `map-saved`): *Saving* while it is on its way, *Saved* for a moment once it
has landed, *Not saved* when it did not. *Saving* stays until the save carrying the reader's last
change lands, however soon after an earlier *Saved* it was made. Only *Saved* and *Not saved* are said aloud, once each
time, in a polite region in the page from the first render; *Saving* on every pause of a drag was
noise. A slide or a zoom of the canvas is kept too, without a word: it is not something the reader
made. The arrangement was always kept against the account, and nothing said so, so a reader could
not tell whether it was (29 Nov 2026).

The 15rem rail and 20rem inspector move into the pane switcher when the available workspace
falls below 56rem, including when the reader enlarges text. The map refits after the columns
move. A desktop keeps its frame menu, Move and Size controls in the inspector.

Below `lg` (1024 px) the map opens on the edge-to-edge canvas. A switcher under the title moves between
*Systems*, *Map* and *Inspector* (`components/phone-panes.tsx`). Here *Fit* frames the current
system between the source notices and the actions. The same space holds a linked or remembered
system when the map opens. With a box selected, *Zoom to node* brings it to at least its full
size. Without a selection, the map starts at the head of the dashboard's own system at half
size or larger so names remain readable. A finger pans and pinches. Moving boxes is disabled.
Tapping a box or system header shows *Open …* above the tab bar. The bar clears the home
indicator and the button reserves space below notifications and docks. Tapping open ground
dismisses the button.
A phone writes nothing to the account's arrangement. Picking a system from the list shows it on
the canvas.

Both maps use `MapCanvas` with `panes`. The list (*Databases* on the databases map) and inspector
cover the mounted canvas, which is inert underneath. Opening either adds one history entry
(`?pane=list` or `?pane=inspector`). Switching between them replaces that entry. Pressing the
current pane again does nothing. *Map* or Back uncovers the same selection, position and zoom.
Forward reopens the pane. On a direct link to a pane, *Map* clears `pane` in place so it cannot
take the reader off the page. `components/map/pane-navigation.ts` preserves the other parameters
and the fragment.

## Reading it

- **The rail** lists every system, grouped by what anchors it, with what it holds in a few words and
  its anchor's dot; a row flies the canvas to its system, which the next visit opens on. The
  canvas's *All* fits every frame. `/map?system=<id>` opens on one system.
- **The first view** is the system the address or the last visit named, else where the reader left
  the canvas, else every system at once while their names can be read. Where everything at once
  would be drawn under two fifths of its size (`homeViewport` in `viewport.ts`), the board's own system
  is opened instead (`MapBoard.home`: the dashboard's, else the first), from its head and at no
  less than half size (`ARRIVE`); *Fit* shows the whole of it and *All* is still everything. That
  choice is the page's and is not written to the arrangement. The databases map names no home and
  opens on everything.
- **Choosing a box** lights what it is wired to in its system, draws those lines in the brand's blue
  with how each is known written on them — a pulse travelling the line where both ends are up — and
  steps the rest of the system back. Double-clicking a box, or Enter, opens its page; double-clicking
  a frame opens its anchor's.
- **The inspector** has one shape: a head naming the kind; the thing itself with *Open*, its logs
  where it has them, *show it with what it is wired to* and *copy the name*; then *Details* (the facts
  the server sends with it), *Wired to* (each line as a `Tag`, a pair the server knows several ways
  named by the surest, `mapViaOrder`, the others in its title) and *Also drawn in*. With a system and
  no box chosen it is the system's account, box by box; with neither, the whole server's: *On this
  server* is a row for each kind (its glyph, its name, how many), and a row lights every box of
  that kind on every system, steps the rest back and brings them into view; the same row, Escape or
  open ground lets them go. A board whose figures name no kinds (the databases map's) keeps them as
  figures. Pointing at a row rings its box on the canvas.
- **No box spills.** A box's name and state are cut short with an ellipsis rather than wrapping or
  running past its outline, so the sizes `server-systems.ts` lays out are the sizes drawn.
- **A source that could not be read says so**, and is never drawn as an empty system (security
  invariants: an unavailable reading is neither healthy nor a problem). On the server map it is
  said in the inspector, above whatever is being read, one line per cause (`map/unread.ts`):
  everything a Docker that did not answer would have listed is "Docker is not answering:
  containers, stacks and volumes not drawn" with **Open Docker**, the client's own sentence folded
  behind *What the server said*. Enter and Space open or close each report independently
  and leave the chosen box in place. Another failure is "Domains and certificates not read" with its
  reason folded; a kind still being read for the first time is "Still reading …". With the
  inspector put away, and on a phone, the same lines float at the top left of the canvas without
  the fold. The databases map (`MapBoard.unread` unset) keeps a line per kind over its canvas.
  Reports on the canvas scroll within 40% of its height. On phones the inspector scrolls the
  full explanations with its contents, so expanding a long report leaves every filter reachable.
- **Keys**: `f` fit the system being read (or every system), `i` the inspector, Enter
  picks the box the keyboard is on and opens a chosen box's page, Shift makes an arrow's step longer, Escape lets it go; the zoom keys are under *Moving it*.

## What keeps it light

- **One request.** `GET /map` answers for the whole server, and is polled every 20 s (every 3 s while a
  source is still being read on arrival, so the map fills in seconds). The last answer seeds the next
  visit.
- **Each source is held** (`mapSources`): its answer stays true for as long as that kind of thing does,
  only one read of a source is ever in flight however many maps are open, and a request waits a short
  budget for a fresh answer and otherwise draws the last one. A read that fails keeps the last good
  answer beside its error.

  | Spec | Sources | Holds | Waits |
  | --- | --- | --- | --- |
  | fast | containers, projects | 10 s | 2.5 s |
  | steady | images, volumes, networks, databases (the fleet's own dial, shared through its cache), bindings, the deployments' references, dependencies and poolers (`relations`), the listening sockets and their owners (`listeners`, as `GET /ports` reads them), sites, backups, PM2, channels, drawings, API keys, alert rules, accounts, computers | 30 s | 2.5 s |
  | slow | the databases topology (`uses`: every running container inspected for the addresses it names, every engine asked for its sessions), certificates, streams, timers, systemd units, the system's cron files, VPN, firewall | 2 min | 1.2 s |
  | rare | repositories (a walk of the Git roots), Linux accounts, this dashboard's version | 5 min | 1.2 s |
  | holding | open shells (in memory) | 3 s | 1 s |

  A failed source is asked again after 30 s at most. Every account's crontab (`crontab -u` per account)
  and the package manager are not read at all: their pages are where those costs belong.
- **Each kind is capped** at 300 things, worst first, with the true total.
- **The canvas draws what is on screen** (`onlyRenderVisibleElements`), and a box's data is the same
  object while nothing it draws has changed (`faceData` in `canvas.tsx`), so a click re-renders the
  boxes it lit or dimmed rather than all of them; zooming or sliding re-renders none (it is the
  viewport's transform), and carrying a system moves only its own boxes.
- **Every node carries `measured`.** React Flow keeps a node's handles — where its lines attach — only
  while the node it is handed says it was measured; a reading or a click that hands it fresh nodes
  without that drops every line on the canvas. The layout knows each box's size, so it hands it over
  measured.

## Links

Each line is read from the source that knows it. Where one pair is known several ways it is drawn once
(`mergeLinks`), as the surest way in its direction, the rest in `also`.

| `via` | From → to | Known by |
| --- | --- | --- |
| `binding` | project → database | `deploy_database_bindings` |
| `reference` | project → database, domain | a `${{database.…}}` or `${{domain.…}}` among the environment's current variables, its target read as the runtime reads it (`databaseReferenceTarget`) |
| `dependency` | project → database, volume, domain, backup job | the environment's planned dependencies (`deploy_dependencies`, `release_id = 0`); a bind path draws nothing |
| `release` | project → container, stack | the container's `io.just-dashboard.environment-id` label, and its Compose project |
| `route` | domain → project | the site's owner (`markDeploymentRoutes`) |
| `route` | domain, stream → container, service, PM2 app, this dashboard | the port the site's or stream's upstream names on this machine (`SitesForUpstreamPort`, `StreamsForUpstreamPort`) and who holds it (`AttributeOwners`, as the ports page reads it); a container publishing a loopback port the site forwards to |
| `serves` | container, service → database | the fleet's placement of the connection's server: its container, or the systemd unit a native server runs under |
| `pooler` | container → database | `db_poolers` |
| `source` | project → repository | the checkout a local source is read from (the deepest repository holding it), or every checkout whose remote is the one a Git source is fetched from (`remoteKey`: `git@host:a/b.git` and `https://host/a/b` are one) |
| `workdir` | PM2 app → repository | the repository holding the app's working folder |
| `member` | stack → container, volume, network | the Compose project label |
| `self` | this dashboard → stack | the Compose project of the container mounting the dashboard's data directory (`SelfContainer`) |
| `route` | the dashboard's address → this dashboard | its own configuration (`JD_SITE`): `dashboard:site`, the name its Caddy answers on, with the certificate `JD_TLS` says it serves |
| `tailnet` | the dashboard's address → Tailscale | `JD_TLS=tailscale` (a certificate issued to the machine's MagicDNS name) or a `*.ts.net` address |
| `mount` | container → the dashboard's store | the container mounting the data directory, which keeps `dashboard:store` (`vpsd.db`, its size from a stat, never its folder) |
| `mount` | container → volume | the container's mounts |
| `certificate` | domain → certificate | the certificate's `UsedBy` naming the site |
| `backup` | database, container, volume, repository → backup job | the job's dumps, the containers it pauses, and its source folders holding the volume's mount point or the checkout (or held by it), less an absolute exclude |
| `starts` | timer → service | the unit the timer activates |
| `access` | API key → database | the databases an MCP key reaches |
| `owner` | API key → account | the key's account |
| `notifies` | alert rule → channel | the channels the rule names, or every enabled one where it names none |
| `user` | terminal, PM2 app, cron job → Linux account | the account the shell, the app or the job runs as |
| `image` | container, project → image | the container's image id; the live release's image references |
| `network` | container → network | the container's user networks (not `bridge`, `host`, `none`) |
| `env` | project, container → database | the databases topology: a running container's environment holding one of the server's addresses (the `db-N.jd.internal` alias, the container's name or service, a published address) — a `DATABASE_URL` written by hand, which no binding records |
| `session` | project, container → database | the databases topology: the engine reporting a session from the container's address |

Lines to a thing that is not on the map, or not this role's to see, are dropped (`linksBetween`).

## Who sees what

`GET /map` is open to every authenticated account (scoped and MCP keys are refused as on every other
route); what it answers is what that account's own pages would show it (`filterServerMap`):

- Terminals need `terminal`; Computers, Accounts, System users, Alert rules and VPN need
  `system.admin`. Those kinds are neither read for nor sent to anybody else.
- API keys are the account's own unless it administers the server — the line `GET /tokens` draws —
  and the kind says *yours only* (`state: "limited"`). The map itself draws no keys; the reading
  keeps them for the page that does.
- No value the list routes keep back is sent: no environment, no DSN, no channel URL, no secret.

## The arrangement

`GET`/`PUT`/`PATCH`/`DELETE /map/layout` keep one JSON document per account in `map_layouts` (goes with the
account). They need a browser session (`RequireSession`): arranging your view of the server is open to
every role and is no business of an API key. The server checks only that the body is a JSON object under
512 KiB; `decodeDocument` reads it back defensively. `PUT` without `?board=` replaces the whole document;
with it, the part that board owns (`server` for the top, any other lowercase name for `boards.<name>`),
put in the stored document in one transaction with every other part kept, the whole still under 512 KiB.
`PATCH` takes a JSON merge patch (RFC 7396: what it names is set, what it sets to null is removed)
and applies it in the same way, to the part `?board=` names or to the whole document. A server map's part, or a
patch of it, that carries `boards` is refused. The page always writes a board's part. A save is debounced (900 ms) and sent one at a
time while the page is open: a change made while one is on its way waits for it, so an older
arrangement never lands after a newer one. It is said by the canvas's save word and, when it fails, in
a toast; a save that failed is carried by the next change, sent as the page goes, sent when the canvas
is left inside the app, or sent when the page is shown again (unless a change made since carries it).
Leaving the canvas inside the app sends what is waiting through the same queue. A change still
waiting, or still on its way, when the page itself goes is sent at once on a request the browser keeps
alive, since the page may not be there to wait (an older save still on its way can then land after
it). Sent or not, the change stays waiting (whether a request sent was kept is not heard), unless the
save on its way lands meanwhile, and no save is started for it while the page is away. A page the
browser keeps and shows again (back, forward) sends the change once more once that request has been
answered (ten seconds at most), so the two do not land out of order unless the answer takes longer
than that. It reads nothing again first: what another canvas arranged meanwhile is in a part this one
never sends. A save that fails while the page
is away, or cut off by its going, says nothing, and is sent again only when the page comes back. What
the page sends next, and what a canvas opened next in the same page reads, wait for that answer too. A browser caps
such a request at 64 KiB, so a part larger than that is sent as a merge patch instead (`PATCH`,
`goingRequest` in `memory.ts`): what changed since the last save the page knows landed, made good for
that one and for every arrangement sent since whose answer it has not had, so it turns whichever the
server holds into the one waiting (`mergePatchFrom` in `lib/merge-patch.ts`). A record emptied, as Tidy
up empties the positions, is removed in one null, which `decodeDocument` reads as empty. Only a change
of more than 64 KiB since then, or a part never read, is not sent as the page goes: it waits for the page
to be shown again, and is lost to a page closed for good. Saves are audited as `map.layout.save` / `map.layout.reset`. The document (`version: 2`) holds
the positions of the boxes dragged, by node id inside their system; the corners of the systems
carried, by system id (`frames`, absent from a document saved before systems could be carried); what
the reader made of each system's frame, by system id (`sections`: a `rect` against its corner, a
`tint`, a `shape`, `folded`, each left out until chosen, and the whole absent from a document saved
before frames could be shaped); the system last read; and the view. `decodeDocument` keeps only a
look the canvas can draw: an unknown colour or outline, or a size with no area, is dropped. A version-1 document — the mind map this replaced, whose positions
placed shelves round the server — is read as a fresh arrangement. Nothing in the page calls `DELETE`
any more; the route stays for the API it has always been.

Another canvas's arrangement is kept in the same document under `boards.<name>` — the databases
map's under `boards.databases` — in the same `version: 2` shape (`boardLayout`). Each canvas sends
only its own part (`PUT /map/layout?board=server` or `?board=databases`), and the server puts it in the
document as it is stored then, so `/map` and `/databases/map` open side by side, in two tabs or on two
devices, never write back each other's part from what they read when they opened. Two canvases of the
same board still keep whichever saved last. A page reads the document only after the saves the canvas
before it queued, and what it sent on its way out, have landed, so it draws the arrangement just kept.
A canvas that could not read the document starts fresh, and its first save replaces its own part
only. No table was added for a second picture of the same server.

## The databases map

`/databases/map` (`components/database/fleet/map.tsx`) is this canvas with one diagram for each
saved database (`lib/database-systems.ts`, unit-tested), held to the window as `/map` is. A
database's diagram runs left to right from what reads it — deployments, containers, this server's own
processes, another machine — through a pooler, the database itself, the container or service it
runs in (`serves`), the volume that container keeps its data in (`mount`), to the backup jobs that dump
the database or back that volume up. What two databases are wired to is drawn in each and marked
shared, as on `/map`. The drafts and their own order of columns go through the same layout
(`systemsFrom`, a `Draft`'s `column`); the server map's own systems are unchanged by it.

It joins two readings. The server map's `GET /map` — the same held answers, read only for the kinds a
database's diagram is made of — gives what each thing is and the lines it can prove. The databases
topology (`GET /databases/topology`) gives who is connected now: *This server* and another machine
(the `host` and `remote` kinds, drawn with the process face), how many sessions each line carries, a
binding that broke or went stale, and a container that shares the database's stack or network.
A deployment is the server map's project and a container is matched by name; a reader or a database
the map has not read is drawn from the topology alone. A line with sessions open pulses whether or
not it is lit, one known only as a stack or network shared is dashed, a broken or stale link is in
the danger or warning colour, and the inspector names each with its sessions (`link broken`,
`linked database · 3 sessions`). Either reading may fail and the other is still drawn, with what
could not be read said over the canvas; both failing is the page's error state.

Below `lg` or with less than 56rem of clear width it is one pane at a time, *Databases*, *Map* and *Inspector*, picked from a bar at the
foot. A database picked from the rail is shown on the canvas, and so is a link or a kind picked in
the inspector; the canvas stays drawn under the other two, so it is where it was left. Like the
server map's, a phone's view keeps nothing against the account. Both maps use the same opening
view for a chosen database, which fits below the notices in either orientation. The default
database starts at half size or larger. A short frame is centred vertically below the notices,
and a wide one starts at its first column so the reader can pan to explore it.

What differs from `/map` is a `MapBoard` (`components/map/board.ts`): the rail grouped by engine and
named *Databases*, a diagram summed up as what it feeds, the sessions open and where it runs, and the
inspector's account of every database at once. `?database=<id>` opens on one. It replaced, in 0.8.6
at the operator's request, a fixed two-lane picture with a list of readers beside it; the control
center's own copy of that picture went at the same time.

## Tests

- `lib/server-systems.test.js`: a container's role from its image and its name; a deployment taking
  what it runs, keeps and answers to and not what other pages own; its release stack drawn as a frame
  with one line to it; the satellites under their boxes; lines running left to right; no two boxes
  overlapping and every box inside its system; determinism; a database two systems use drawn in each
  and marked shared; a stack of its own as a card wired to its members; this dashboard as a system
  (its tailnet, address, stack and store); services drawn only when wired, a native database named by
  itself; what nothing claims as one system last, in rows by kind however much of it there is, with
  what a line joins kept together, and a few things on one row; absent and unread kinds drawing
  nothing; the atlas's rows; dragging (a box, its satellites following, a stack's frame redrawn); neighbours;
  a frame's size (the atlas's, the reader's, never under what is in it, its head alone folded) and
  each kind's look; a box let go of over another standing clear with what hangs under it, one close
  beside another left where it was put, a stack's container let go of a little over the next going
  back to its place, its stack's frame never grown over what is not the stack's (with a box standing
  close by it, above or below, changing nothing), what hangs under a stack's container taking the frame
  with it over nothing, a box stepped into another stopping against it and then going on past it,
  and a stack's frame holding what hangs under its containers and redrawn only when one of them
  moved; the document decoder reading a version-1 document as fresh and a
  frame's look defensively; Tidy up keeping looks and forgetting sizes. `lib/map-room.test.js`: the
  nearest clear place, its tie, a place beside a fractional edge, and nothing left over anything once
  room is made.
- `api/map_build_test.go`: the joins, the measured states (exit codes, project states), unread and
  absent sources, worst-first capping, a box's facts and the per-role filter; `map_links_test.go`: every
  line between kinds in the table above, what must not be joined (a rule's disabled channel, an
  excluded folder, another remote, a shallower checkout, a revoked key, a socket nothing forwards to),
  one line per pair, the remote and folder readings, and the store read of references, dependencies and
  poolers; `map_sources_test.go`: one read while fresh, the budget, the last answer through a failure;
  `TestMapDrawsTheDashboardsAddressAndStore` and its tailnet table: this dashboard's address, the
  tailnet line only where its configuration puts it there, and its store in the container mounting
  the data directory, without the folder;
  `handlers_map_test.go`: the arrangement per account, refused to a key, each board's write keeping
  the other's in either order, the board names and parts refused, board writes arriving together all
  kept, a merge patch changing only what it names (numbers it did not touch kept as written, a patch
  of the server map's part carrying `boards` refused) and RFC 7396's own examples, and the map on a
  server with nothing running; `proxysvc/ports_routes_test.go`: the sites and streams forwarding to a port;
  `store/schema_server_map_test.go`: the table on fresh and upgraded installs.
- `api/map_live_test.go` (`JD_DEPLOY_LIVE=1`): a real daemon's running container wired to its
  volume and a container that exited 3 drawn as down; an application whose `DATABASE_URL` names a
  Postgres container joined to that database by `env`, and the database to its container by `serves`.
- `tests/browser/server-map.spec.ts` (fixture `server-map-fixture.ts`, a server with every kind of
  system on it): the rail's groups and a frame per system; a deployment's columns, its stack's frame,
  its satellites and its shapes, with images and keys left off; this dashboard's tailnet, address,
  stack, roles and store; choosing a box (its lines named in the inspector, the rest stepped back,
  Escape); a shared database's *Also drawn in* flying to the stack that runs it; the rail flying the
  canvas; no bar or minimap over the desk's canvas, and its two floating buttons; a phone's pane bar,
  its full-width list and inspector, its one *Open* button and a finger sliding the canvas across a
  box; a drag saved by node id, kept across a reload and
  tidied away; a version-1 arrangement read as fresh; every word the same size far out; a trackpad's
  slide, its pinch and the zoom keys; a mouse sliding the canvas from inside a frame; the arrows sliding the canvas, moving a chosen box
  and a frame Enter picked (with its focus ring), and doing nothing from elsewhere on the page; a system carried
  by its head with everything in it, not taken for a click, kept across a reload and tidied away; a
  frame's ground opaque; a system carried onto another put down beside it, and still clear after a
  reload; a box let go of over another standing beside it; a box dragged past its frame's foot
  growing it with nothing left over anything; a frame sized by its corner, making room, kept across a
  reload and tidied away; a frame's colour, shape and fold chosen from its head's menu, kept across
  a reload, unfolded by choosing one of its boxes and forgotten by Reset; the inspector's *Size*
  buttons; a carry that moves nothing else and lands the least room from what it was dropped on; a
  box dragged past its frame's foot pushing what it grew into, the pushed places written down; a
  frame grown and shrunk before it is let go giving every place back and writing nothing; a frame
  sized from its left edge; folding letting go of the chosen box while a menu choice keeps it; Reset
  beside what stands at its place; the canvas's letters from a rail row; ArrowDown on the menu's
  button; Tidy up's Undo keeping a fold given since; a box or a system brought back to where it
  stood saving nothing; on a page shown again, what was waiting as it went sent once more, a newer
  change sent after the request sent as it went is answered, a save cut off as it went saying
  nothing until then and sent once more, a save on its way landing after it went not sent again,
  nothing read again on a page shown again and a change sent as it goes, the same with its save
  landed, a save starting while the page is away and failing saying nothing until it is shown again,
  and the other map's arrangement kept on a page shown again; two maps open side by side keeping each
  other's arrangement, with only the server map's part sent; an arrangement over 64 KiB changed as
  the page goes sent as a small patch, then whole once it is shown again, and that patch undoing what
  a save still unanswered kept;
  *Saving* and *Saved* after a drag, no word for a slide, *Saving* held through a slow save, and
  *Not saved* for a failed one; the frame's head (the keyboard
  kept on its menu's button through a shape and a Reset, the chosen frame's edge apart from a
  resting one's, a folded head fitting its 64px frame in every shape, a folder's top edges against
  the tab and the body, the menu's words, its buttons drawn at rest, the save word said aloud only
  where it lands); no
  box's words running out of it with every name and state stretched; thirty checkouts nothing claims
  drawn in rows inside their frame, none over another; a fresh server's offer to deploy with
  what it is still reading; a crowded server opening on the dashboard's own system at a readable
  size with nothing written down, a server whose systems can all be read opening on all of them,
  and the last focus kept over both; what Docker did not answer for as one line in the inspector
  (and floating once with the inspector away, and on a phone above the first system); and *On this
  server* as rows of one height that light a kind's boxes. `components/map/unread.test.js` covers
  the lines' words. `/map` is one of `design-system.spec.ts`'s surfaces, and
  `forced-colours.spec.ts` holds the system being read apart on its edge and a colour's swatch to
  its colour under forced colours. `components/move-bar.test.js` covers the Size bar's held way.
- `lib/database-systems.test.js`: a diagram for each database holding only what it is wired to; its
  columns from readers to backups; what two databases share drawn in each; the server map's own
  systems unchanged by it; the topology's readers, sessions, broken links and could-reach lines; a
  reading of the topology alone; the census line; and each board's part read from the document, the
  server map's without the other boards. `lib/merge-patch.test.js`: a patch carrying only what
  differs, good for several bases at once and for a part never written, nothing when nothing differs,
  an emptied record removed in one null, and a large arrangement's change kept small.
  `tests/browser/database-control-center.spec.ts` (*the map*): the rail by engine, a diagram's
  columns and shapes, the inspector's link words, a diagram carried and kept under
  `boards.databases`, sent as that part alone and keeping what another tab kept of the server map's
  arrangement meanwhile, what could not be read, and a phone's three panes.
- `components/map/pane-navigation.test.js` checks the single history entry and direct links.
  `components/map/viewport.test.js` checks how a system fits below source notices.
  `tests/browser/map-panes.spec.ts` zooms about a box on each map using a two-finger pinch in
  Chromium and the equivalent trackpad event in other engines. It taps the box, checks its
  position and zoom after *Map*, Back and Forward, and checks that the next Back reaches the
  previous page. It also checks *Zoom to node* and *Fit* on both maps. In landscape it checks
  linked systems, the clearance above *Open* and access to long reports.
  `tests/browser/server-map.spec.ts` measures Fold and More at double text size before and after
  zooming and visiting the inspector.
