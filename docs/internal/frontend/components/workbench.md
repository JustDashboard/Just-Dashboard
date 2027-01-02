# Workbench

One surface held to the window, with the window as its frame: the panes it is made of, one pane at a
time on a phone, the handles between them, the page's keys and place, the terminal, the editor and the canvases.

**Members:** `Pane`, `PaneHeader`, `PaneFooter` (`panel.tsx`); `PaneBar`, `PaneBack`, `paneShown`
(`phone-panes.tsx`); `ResizeHandle` (`resize-handle.tsx`); `Workspace`, `WorkspaceHelp`,
`useWorkspaceFocus` (`components/workspace/`); `XtermPane` (`xterm-pane.tsx`); `CodeEditor`
(`code-editor.tsx`); `CANVAS_MOVE`, `zoomKey`, `zoomAbout`, `useCanvasPinch` (`canvas-move.ts`);
`useIsPhone`, `useMediaQuery` (`hooks/use-mobile.ts`); `WorkbenchHeader` (`workbench-header.tsx`);
`CanvasZoom`, `CanvasViewControls` (`canvas-zoom.tsx`), `MoveBar` (`move-bar.tsx`) and `useFullscreen`
(`hooks/use-fullscreen.ts`). The page frame
is `Page fill="workspace"` (`components/page.tsx`), with no inset at any width: the working surface
runs to the window's edges and draws no border of its own, because the window is its frame
([`../foundations/surfaces.md`](../foundations/surfaces.md)). `WORKBENCH_WAITING` is its loading
state's class list.

**Surface.** The work itself is opaque: the terminal, the editor, a grid of rows, a log and a diff
never stand on glass. Two panes side by side are parted by one hairline, or by the step from the
window's ground to a darker one. The tools floating over a canvas share the
[live blur budget](../foundations/surfaces.md#the-budget).

**Register.** A workbench is a page the reader works in for minutes (the terminal, Files, Git, a
database's Data and Query, the boards, the map), not one they read. Its recipe is
[`../recipes/workbench.md`](../recipes/workbench.md); the page frame is `Page fill`, whose content
is the viewport.

## Which one

| You need | Use | Not |
| --- | --- | --- |
| A working region of the page: a rail, a tree, a console | `Pane` | a `Panel` (that is a block of content) |
| The strip a workbench opens on: back, what is open, its verbs | `WorkbenchHeader` | a `PaneHeader` of your own, a text "← Files", a visible `h1` |
| Several panes on a phone | `paneShown` on each, `PaneBar` under the title, `PaneBack` in an opened page | stacked short boxes inside a scrolling page |
| A side column the reader can widen | `ResizeHandle` beside it | a fixed width |
| A list page's keys (rows, search, refresh, help) and the place it returns to | `Workspace` | key handlers on `window` |
| A shell | `XtermPane` | anything else; it owns the socket and the PTY's size |
| Text or code to edit | `CodeEditor` | a `Textarea` for more than a few lines |
| A canvas (React Flow) | spread `CANVAS_MOVE` and call `useCanvasPinch` | the library's default gestures |

## Pane

**Purpose.** A working region rather than a block of content. Where it stands on a page it is a group
with the same rounded fill as a `Panel`. Where it runs to the window's edge it has no corners and no
fill of its own. Its header and its footer are text and controls with one hairline, and no tint.
**Not** a block on a reading page.

## Database panes

Inside `WorkbenchFrame`, put the editor or grid in `WorkbenchMain`. Pass `covered`
when a visible `WorkbenchSide` fills the work area. The content stays mounted and
becomes inert until the pane closes or the columns fit next to one another. A second
side pane can also cover an existing rail, so give that rail the same `covered` state.
Keep the frame header and pane bar outside the covered region.

A database page hands its verbs up to the workbench's one head. `HeadVerbs` draws its children in the
head's place for verbs, and `useHeadMenu` puts verbs in the menu, under the page's name and above the
database's own.

- **One blue command on the page.** Insert row, Add label or Edit stands in the head. On Query it is Run,
  between the statement and its result, and Format and Save stand in the head as grey buttons. MongoDB's
  Insert is grey, because Find in its query bar is that page's command.
- **An icon-only control is also a word in the menu**: read again, show or hide a side column, lay out the
  other way, clear the transcript.
- **An object's own verbs stay beside its name.** Renaming or dropping a table is not among the
  database's verbs.
- **What a table amounts to is one line of facts under its name**, a `FactsLine` such as "~9,000 rows ·
  3.2 MB · owned by app" (`workbench/table-facts.ts`). Its statistics are sentences
  (`schema/stat-sentences.ts`), never a strip of figures with captions.

A notice on a workbench has a 12px margin (`NOTICE_ON_A_WORKBENCH`), because the working surface runs to
the window's edges and the notice is not part of it.

## WorkbenchHeader

**Purpose.** The strip a workbench that opens one thing starts on: the board, Git's repository and
the editor. Back, what is open, how it is, and what can be done to it, read left to right. Its
controls are capsules and circles with a flat fill, and the commands that belong together stand in one
joined group. The strip itself is opaque with one hairline under it. A remote
screen's session bar and the terminal's window strip are other controls and keep their own; Files,
the terminal and the map keep their toolbars and carry their mark in them (the terminal's rail head,
the map's rail).

**Props.** `back: { label, hint?, onClick | href }`, always an arrow (`PaneBack`'s look, at every
width), named by `label` ("Back to repositories", "Back to Excalidraw", "Back to Files") with
`hint` as its tooltip. `heading` is the page's `h1`, said and not drawn, and the tab's name: it is
drawn beside the strip, so a phone that hides the strip while a pane is read keeps the page's
name. `mark` (the product or the thing as itself), `name` (words, or the field that renames it),
`state` (beside the name where the strip has room, under it where it does not), `subline` (the
remote, the folder), `tools` (the workbench's own controls; a row of their own when narrow),
`command` and `menu` (the one command and the `⋯`, at the end). The strip measures itself, not the
window: narrower than one row it folds on purpose, the back, the name and the verbs over the tools.

**Accessibility.** One `h1` per page, here; the back is a named button with a tooltip.

**Example.** `components/git/repo-workspace.tsx`: the repository, its remote as the subline, HEAD
and the sync verbs as tools, the `⋯` and the GitHub account as the menu.

## Space for the work

At the default text size Terminal reserves 360px for its active pane, Git reserves 360px for the diff and
Files reserves 480px for the listing when it shows side panes. `useColumnWidth` measures
the row when the tool mounts and whenever its container changes, including when embedded. Files can open Details in a side panel. Terminal and
Git can drop one column before switching to a single pane. Restore saved widths when the
room returns. Database Data, Schema, Query and Diagram take the full window. Keep these
surfaces free of an extra page navigation column. See `lib/workspace-columns.ts`.

Use [`useColumnRoom()`](list-row.md#room-for-the-row) when the tool also needs to respond
to a change in text size alone. Attach `rowRef` to the row. Compare `width` with a multiple
of `rem` to decide when to move the panes.
Keep saved column sizes in pixels. Until the row mounts, `width` is zero and `element.current` is null.
Use `useColumnWidth` alone for a fixed pixel minimum. Terminal, Remote Desktop, the maps
and Excalidraw use the additional measurement. Their browser specs check enlarged type and
the reach of keyboard and touch controls.

Embedded Docker and GitHub tools measure the space left after the page inset and local
navigation. Use `@container/tool` on the active panel and `until="tool"` on its pane controls.
At 696px (`@split/tool`) a repository list has room for its 336px header and a 360px detail
pane. Below that width, show one pane at a time. Docker Inspect uses a section picker while
the page list is visible so the two lists never compete for space.

When switching to a tool leaves a floating Save bar from another view, let the view group
reserve space with `data-reserve-stack` on its page tabs. `DetailFrame` lets the header scroll
out of the way if needed. The GitHub repository uses a final grid row as tall as
`--bottom-stack` for actions and the pane switcher together. Count the switcher once.

## One pane on a phone: PaneBar, PaneBack, paneShown

**Purpose.** Side-by-side columns are not smaller columns on a phone. A page with several panes
shows one at the full height of the screen. A switch directly under the title picks which. What a row
opens is a page of its own, with the switch out of the way and a back arrow in its head. The foot of
the screen belongs to the app's tab bar and is never a second switch.

**Props.** `paneShown(shown, until)` hides unselected panes below the chosen breakpoint
(`md`, `lg`, `tool` or `editor`). Above it, every pane is visible. The editor asks for
both `lg` and 56rem inside the frame so the tree, history and comparison switch together.
`PaneBar({ label, stops, active, onPick, until })` draws the switch
([`PaneBar`](tabs-chips-segments.md#panebar)). It is a segmented control when the names fit and a row of
capsules that scrolls sideways when they do not. A `count` follows the name it belongs to. It hides
from the break up. `PaneBack` goes in the head of an opened page. The page keeps its own state for
which pane is shown, and holds its frame to the window below the break (`Page fill`) so the pane has a
height to be the whole of.

A phone's terminal, editor, remote screen, drawing and assistant conversation take the whole screen.
The tab bar is away there, and the way back is in the head.

Database workbenches set `until="measured"` on `PaneBar` and mount it only while they
show one pane. A second window breakpoint can hide the switcher when a saved rail width
leaves too little room for two columns, including on a wide tablet. The rail and
assistant use the measured frame and root text scale. A change in text size can fold a
side pane without changing its saved width. Both maps use the measured switch too so a
narrow canvas can give way to its inspector and return to the same zoom.

**Accessibility.** The switch is a `nav` named by `label` holding a button for each stop, the shown
one `aria-current="page"` and its count as a description; `PaneBack` is named "Back to the list"
unless told otherwise. A row that opens a page in its place, and `PaneBack` that closes it, each
hide the control that has the keyboard, so the page moves the keyboard with the switch: onto the
opened page's heading (`tabIndex={-1}`), and back onto the row it came from. A backup job's runs
are the reference (`components/backups/job-detail.tsx`, spec `backups-ui.spec.ts`, *on a phone
the keyboard goes with a run*).

**Example.** The pages on it are listed in
[`../patterns/keyboard-and-place.md`](../patterns/keyboard-and-place.md): the Git workspace, the
assistant, Logs, the network tools, Files, the editor, a project's logs, the terminal, a Remote
Desktop session and the databases map; since 0.9.0 also the server map (Systems, Map, Inspector),
a deployment run (Logs, Steps, Step details, plus Summary on short touch screens) and a database's
Logs (its readings). A backup job shows its
runs as rows, and a run picked in their place with `PaneBack`. The assistant's page puts Settings
in its switch, so one control picks what is shown.

**Enforced by** `phone-panes.test.js`, the page specs at 390 and `phone-actions.spec.ts` for the
press feedback and the space left for the tab bar and a dock.

## ResizeHandle

**Purpose.** The grab strip between a side column and the work. Pointer capture rather than a
window listener, so a drag over the terminal or an iframe still ends; the page keeps the width and
decides its limits; arrows nudge it and Home resets (it is a `separator` with a value); a
double-click resets. `side` says which side of the handle the column is on.

## Workspace

**Purpose.** Page-owned keyboard commands and place memory for a list page: its read commands in the
palette's *This page* group, Ctrl/Cmd+F to the page's search, F5 and Ctrl/Cmd+R to refresh its
reads, arrows, Home/End and typing to move between rows, Enter to open, `?` for help
(`WorkspaceHelp`), and the row and scroll it returns to. Editors and portalled controls own their
own keys. `WorkspaceHelp` is the `?` cap. On a page with a way back it ends the back line
(`PageContext actions`, or `FlowHeader actions` on a flow); on a page with none it ends the
identity line, after the `⋯`, and never has a row to itself
([`page-header.md`](page-header.md#the-identity-lines-rules)). It is not drawn on a coarse pointer. Its sheet lists the keys
with `ShortcutList` and ends with the single-key switch (`SingleKeySwitch`). The rules are in [`../patterns/keyboard-and-place.md`](../patterns/keyboard-and-place.md).

## XtermPane and CodeEditor

`XtermPane` is an xterm.js terminal on a PTY over a socket: raw bytes both ways, resize as a control
message, the palette read from the theme's tokens through a probe (xterm understands neither
`oklch()` nor `var()`), and WebGL contexts rationed so a hidden pane falls back to the DOM renderer.
The [VM console](../features/vms.md) uses the same pane. It can supply a one-use login response
to a server challenge. Keep terminal input blocked until that handshake completes and discard the
response if the connection closes. Use `onReconnect` when a manual retry requires new connection
details or another credential prompt. Changing the query on a healthy connection reopens the socket.

`CodeEditor` is Monaco on the dashboard's palette, its ground the container's (`.monaco-host`), with
one schema-aware completion provider per language. Both the editor and the read-only file comparison
use `EditorLoading` while the browser loads the React component and then Monaco. The same spinner
and **Loading editor** status stay in place until the text is ready. Both measure the newly
visible pane at mount so wrapping and the first line reveal use the available width. Automatic
layout handles resizing and rotation from there.

Use `loadEditorModule` to import the React controls with the dashboard's versioned local
assets configured. For the editor API alone, `loadMonaco` shares a single initialization
across SQL completions and Markdown code blocks.

## Canvases

Both maps and the database diagram put `CanvasViewControls` at the top right by default.
On touch screens and when enlarged text moves the map columns into panes, the maps put
these controls at the bottom right to clear the frame buttons. The zoom bar can blur the canvas on
a desk. The view controls, selection, lock, notices and save state use solid glass. On phones both
maps offer **Fit**
and a **Zoom to node** action for the selected box. The inspector
and full-screen buttons each expose their pressed state. The shared `FLOAT` class gives each
button its own 44px square on touch so adjacent press areas stay separate.

Excalidraw keeps its own commands. `boards/board-touch.css` sizes its controls inside the
drawing canvas. Only the wide tool strip blurs the drawing. Zoom, undo and Move stay solid.
When the tools outgrow the pane they scroll horizontally with **More tools**
pinned at the end. The welcome actions can wrap and scroll in the space between the toolbars.
Menus scroll within the canvas height left below the workbench header. In short
landscape windows the library, lock and hand share the bottom edge with the canvas menu
and undo controls so the hand stays reachable.

Every canvas moves as a whiteboard (Excalidraw) does: two fingers on a trackpad slide it, a pinch
zooms about the fingers, a mouse drags it by open ground or its middle button, Ctrl or ⌘ with the
wheel zooms, Space held makes any drag a slide, and nothing on it changes size but by the zoom. Each
`<ReactFlow>` spreads `CANVAS_MOVE` and calls `useCanvasPinch`; `canvas-move.test.js` fails for one
that does neither. Arrow keys slide the map, the ER diagram and the boards, and move what Enter picked (T10; the
row in [`../patterns/keyboard-and-place.md`](../patterns/keyboard-and-place.md)).

Keys are not a single pointer (WCAG 2.5.7). Where a canvas lets something be moved, `MoveBar` moves
it by presses alone: four buttons, named for what they carry ("Move customers left"), each press the
keys' longer step (`MOVE_STEP.large`), kept as a drag is. Over a canvas it is a glass capsule; in a
pane it is `docked`, a plain line of the pane, because glass is for what floats. It stands where the
canvas already shows
the selection: the maps have it in the inspector's foot for the chosen box or the system it reads, a
database's Diagram there for the focused table, and a drawing in Excalidraw's own foot while
something is selected. A drawing's press is made of
Excalidraw's own arrows (`nudgeSelection` in `boards/board-workspace.tsx`), the one move of its that
carries a shape's text, a frame's contents and the arrows bound to it, none of which it exports. It is
left out on a phone and where nothing may move (a locked layout, a drawing that can only be read). With
`verb="Size"` the same four buttons size what is chosen from its far corner instead ("Make
monitoring wider"; left is narrower, down is taller): both maps' inspector has that bar too (the
server map and the databases map share the canvas, its frames, their head's menu and the save
word), under Move, for the system it reads, whose frame its edges otherwise size by a drag. Both
bars are one component, `data-slot="move-bar"`, told apart by `data-verb` (`move`, `size`). `can`
holds a way that would change nothing, a frame already as narrow as what is in it: the button is
`aria-disabled` rather than disabled, so the keyboard stays on it, and its tip says why ("It cannot
get any narrower"); unit `move-bar.test.js`.
Enter and Space on a Move button press it and go no further: the canvas round the bar hears its own
keys, and took them (the map's Enter opened the chosen box's page, Excalidraw's opened the shape's
text, and its Space was a held slide).
Specs: `server-map.spec.ts`, *a single pointer moves a box and a system* and *a Move button answers
Enter as a button*; `database-schema.spec.ts`, *a single pointer moves a table*; `boards-ui.spec.ts`,
*a single pointer moves a selection* and *a Move button under the drawing answers Enter and Space*.

## Related

[Surfaces](surfaces.md) (`Panel` against `Pane`), [Tabs, chips, segments](tabs-chips-segments.md)
(a pane's views), [Feedback](feedback.md) (consoles), [Rail](rail.md) (an input catalogue), [`../foundations/layout-phone.md`](../foundations/layout-phone.md).
