# Workbench

A workbench gives a tool a fixed amount of space and lets each pane manage its own scrolling.
A standalone tool such as `/databases/[id]/data` or `/terminal` fills the sheet. A tool inside a
resource page fills the active view.

**Reference:** `components/database/workbench/chrome.tsx` (`WorkbenchFrame`, the head every
database workbench shares) and `app/(dashboard)/terminal/page.tsx`. The shot is
[`docs/readme/terminal.png`](../../../readme/terminal.png). Its siblings are a database's Query,
Schema and Diagram, Files and its editor, a Git repository, Logs, a deployment's Logs
(`components/deploy/project-logs.tsx`, its strip `logs-strip.tsx`), a board, the two maps, a Remote
Desktop session and the assistant.

**Components:** `Page fill="workspace"` (`components/page.tsx`); `WorkbenchHeader`; `Pane`,
`PaneHeader`, `PaneFooter`, `PaneSection`; `PaneBar`, `PaneBack`, `paneShown`; `ResizeHandle`;
`Workspace`; `XtermPane`, `CodeEditor`, `CanvasZoom`. All of them are in
[`../components/workbench.md`](../components/workbench.md).

## Standalone workbenches

1. **The top strip**: the way back (always an arrow), the mark, what is open with its state beside
   it, the workbench's own tools, one command and a `⋯`. A workbench that opens one thing (a board,
   a repository, a file) draws it with `WorkbenchHeader`. A database's workbenches draw the
   database's line and the open thing's verbs in `WorkbenchFrame`'s bar. A workbench that is a
   whole section (the terminal, Files, Logs) has no strip above its panes and says its name in a
   screen-reader `h1` (`PageContext`).
2. **One surface, no frame of its own**: the working surface runs to the sheet's edges at every
   width, `bg-card` with no border or radius. The sheet the shell lays the page on is its frame
   ([`../foundations/surfaces.md`](../foundations/surfaces.md)); a border drawn inside it, as the
   workbenches drew one from `lg` until 0.9.1, is a frame in a frame. Inside the surface the panes
   are `Pane flush` with a hairline between them, and their top strips are one height so the
   hairlines meet as one rule. A notice above the surface stands in from the sheet's edges.
3. **The side column** (a rail, a tree, a list of sessions): beside the work while the work keeps
   its room, over it otherwise. The reader can widen it (`ResizeHandle`), and the page keeps the
   width.
4. **The work**: the grid, the editor, the terminal, the canvas. It owns its scrolling and its
   keys.
5. **The inspector**, where a picked thing has details: a second side column, its groups
   `PaneSection`s.
6. **The pane bar**, below the break only: one stop a pane, at the foot.

A workbench has no picture, no readings and no sections. Of the standard it is judged on D3, D5,
D11, D12, D13 and D14 ([`../standard.md`](../standard.md)).

## Embedded workbenches

Docker details, the GitHub repository page and individual virtual machines combine reading
views and full-height tools. Keep the resource header and the active view in one
`DetailFrame` from `components/detail-frame.tsx`. It renders `Page fill="workspace"`,
centred, at most 1640px including 20px side insets (32px from `md`). Pass the identity
as children of `DetailHead` with `back` and `title`. The views begin 24px below the header.
On short touch screens the back link becomes a 44px arrow beside the identity. At `sm`
and above, 10px above the 24px title line keeps the status button clear of the top bar.
The picker has 16px above it and 8px below. Check the visible height of the reading before
scrolling and the same panel after rotating back (`tests/browser/detail-frame.spec.ts`).

For a resource with standard workspace shortcuts, `DetailWorkspace` supplies the frame.
Register the keyed resource’s refresh with `useDetailRefresh` so switching resources also
switches the target of F5.

- Put `ViewTabList` first in `Tabs pageViews="focus"`. From `xl` with 1024px of inner width, the list
  takes 176px and leaves 24px before the panel. In less space the 44px picker sits 16px
  above the panel. When the available views are still loading, `PageViewsWaiting` reserves
  the same space.
- Use `READING` inside each reading panel and `WORKBENCH_PANE` on each tool panel. Both start
  at the same left edge. Centre narrow forms inside that panel, up to 48rem (D8).
- Use `READING_SCROLL` on a scrolling tab that contains plain rows, including VM, container
  and stack details. It reserves the row margins. Check the tab panel's own scroll width
  in landscape and at 200% text as well as the page width.
- On Docker details use `DOCKER_TOOL` from `components/docker/detail-views.ts`. It keeps the
  layout of `WORKBENCH_PANE` and gives the tool, its header and sticky rows the page background.
  Use `CONFIGURATION_HEADER` for image layers, network members and a
  standalone container's specification editor.
  The controls use the full toolbar width and leave 12px before the hairline. In Focus they
  keep the page inset. Stack Compose shares `CONFIGURATION_SCROLL` and `CONFIGURATION_COLUMN`
  with Docker Configuration and places actions on section headings.
- **Focus** keeps the resource header and picker visible and lets the tool use the full
  width of the sheet. **Exit focus** restores the layout that fits. Keep the active panel
  mounted so a stream, draft or editor survives the change. Switching views never turns
  Focus on automatically.
- Measure each tool after page navigation has taken its share. Use `until="tool"` with
  `paneShown`, `PaneBar` and `PaneBack` for pairs that split at 696px (`@split/tool`).
  Embedded Files uses its own column limits and can open Details in a drawer. See
  [Space for the work](../components/workbench.md#space-for-the-work).
- Keep controls for one tool inside that tool. For example, Docker Logs uses a nested
  `Tabs` for Output and Events, independent of the page's vertical list.

## Skeleton

```tsx
type Stop = "list" | "work" | "details"

export function ThingWorkbench() {
  const [shown, setShown] = useState<Stop>("work")
  const side = useSideWidth("things.side") // the reader's width, kept
  return (
    <Workspace name="Things" stateKey="things.workbench" refresh={reload}>
      <Page fill="workspace">
        <WorkbenchHeader
          back={{ href: "/things", label: "Things" }}
          heading={`Thing: ${name}`}
          mark={<ProductLogo id="postgres" size="sm" />}
          name={name}
          state={<Status tone="success" label="Saved" />}
          command={<Button size="sm">Run</Button>}
          menu={<VerbMenu verbs={verbs} label={`More actions for ${name}`} />}
        />
        <div className="flex min-h-0 flex-1 overflow-hidden bg-card">
          <Pane flush className={paneShown(shown === "list")} style={{ width: side.width }}>
            <PaneHeader>Tables</PaneHeader>
            <ThingList onOpen={() => setShown("work")} />
          </Pane>
          <ResizeHandle side="left" label="Resize the list" {...side.handle} />
          <Pane flush className={cn("min-w-0 flex-1", paneShown(shown === "work"))}>
            <ThingWork />
          </Pane>
          <Pane flush className={paneShown(shown === "details")}>
            <ThingDetails />
          </Pane>
        </div>
        <PaneBar label="Thing" stops={STOPS} active={shown} onPick={setShown} />
      </Page>
    </Workspace>
  )
}
```

The width hook and the frame's classes are the page's own here; a database workbench takes both
from `WorkbenchFrame`, `WorkbenchSide` and `useSideColumn`, and a new one under a database uses
those rather than this skeleton.

## The four states

| State | What the page draws |
| --- | --- |
| Loading | The surface, the strip and every pane's head at once, at their final sizes; each pane waits as its own skeleton (the rail's rows, the grid's lines). The surface never changes size when a read lands. A page that waits before it can draw any of that shows `LoadingPanel plain className={WORKBENCH_WAITING}`: the surface's ground with rows, never a framed panel against the sheet's edge. |
| Empty | With nothing open, the work pane says what goes there and how to open one (`EmptyState`, or the landing a schema or a folder has). An empty rail says so in one line (`EmptyNote dense`). |
| Unavailable | The thing the workbench works on is not there (no terminal backend, a database that is unreachable, a file that is gone): `MissingThing` in the frame, with the next step and the way back. Protected or read-only: the work is shown and the write controls are not drawn. |
| Failed | A pane's failed read is its own `ErrorState`, or `Stale form="strip"` across its top when it still shows the last reading. The other panes keep working. |

## The phone

One pane at a time, the whole height, over a `PaneBar` at the foot: never a short box inside a
scrolling page. Each pane takes `paneShown`, the page keeps which one is shown, and a pane opened
from a row has `PaneBack` in its head. An embedded tool keeps the resource picker above the
pane. The standalone frame fills the screen. The top strip keeps
the back arrow, the name and the command as an icon; the tools move behind the `⋯`. A canvas pans
with one finger and pinches to zoom. The pages on the bar and their stops are listed in
[`../patterns/keyboard-and-place.md`](../patterns/keyboard-and-place.md).

For in-place detail on phones, [`usePhonePaneBack`](../components/overlays-confirm.md#the-phone)
connects device Back to the same return action while its control is visible.
With enlarged type the head and pane bar keep compact spacing, leaving more room for the
pane. Check the first and last commands and move between panes at 200% text size.

## Checklist

- [ ] `Page fill="workspace"`: the frame is the window's height and nothing scrolls but the panes.
- [ ] A standalone tool fills the sheet and an embedded tool fills its panel. Panes share
      hairlines and their headers line up. Keep the outside of the tool free of borders.
- [ ] The page is in `HELD_TO_THE_WINDOW` in `design-system.spec.ts` with a fixture that draws it
      loaded and the element it draws once its reads have landed, so the sheet rule is checked on
      the workbench rather than on its loading or error state.
- [ ] A standalone tool that opens an item uses `WorkbenchHeader` or the database head.
      An embedded tool keeps the resource header. The page has one `h1`.
- [ ] The side column resizes with a `ResizeHandle`, and its width is kept.
- [ ] The page's keys go through `Workspace` or `useShortcuts`; the editor, the terminal and the
      canvas own theirs; `?` opens the help.
- [ ] A canvas spreads `CANVAS_MOVE`, calls `useCanvasPinch` and has `CanvasZoom`.
- [ ] Each pane has its loading, empty and failed form. A failure in one pane leaves the rest.
- [ ] Below the break: one pane, a `PaneBar`, `PaneBack` where a row opened a pane. A dock or a
      save bar rises above the bar.
- [ ] Unsaved work is guarded: leaving asks, and the state beside the name says saved or not.

## The spec to add

1. At 1440 the shell does not scroll (`scrollHeight` equals `clientHeight`), and each pane does.
   Add the page to `HELD_TO_THE_WINDOW` in `design-system.spec.ts`, with its ready element, which
   holds it to the sheet rule (*nothing on … draws a frame inside the sheet*).
2. The strip is found by its name, its back control leads to the list, and its command is there.
3. A drag on the handle changes the column's width, arrows nudge it, and a reload keeps it.
4. A failed read in one pane shows its error or its strip while the others still answer.
5. At 390 one pane is shown; a stop on the bar (`getByRole("navigation", { name })`) shows another
   and takes `aria-current="page"`; the document is no wider than the window.
6. For an embedded tool, `expectToolFrame` in `tests/browser/detail-frame.ts` checks the list
   width, gap and panel edges, then enters and exits Focus with the same panel mounted.
   Compare the waiting and loaded panel positions at 390px and 1440px.

`tests/browser/database-data.spec.ts`, `terminal-ui.spec.ts`, `git-ui.spec.ts` and `files-ui.spec.ts`
are the models. `phone-panes.test.js` fails a foot bar drawn by hand.
