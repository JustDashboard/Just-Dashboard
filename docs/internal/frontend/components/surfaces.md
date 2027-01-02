# Surfaces

What a block of a page stands on: `Panel`, `Pane`, `Well` and `Group`, and which one to take.

**Members:** `Panel`, `PanelHeader`, `PanelToolbar`, `PanelBody`, `PanelFooter`, `Pane`,
`PaneHeader`, `PaneSection`, `PaneFooter`, `Well`, `Group` (all in `components/panel.tsx`). `Page`
is in [`page-header.md`](page-header.md). The head of a panel has its own page,
[`section-head.md`](section-head.md). Grounds, glass and radius are in
[`../foundations/surfaces.md`](../foundations/surfaces.md).

Everything here is content, so everything here is opaque. None of these parts blurs, casts a shadow or
draws a border.

## Panel

The one content block. A page is a stack of them: an optional head, an optional toolbar, a body and
an optional footer. The props say what a panel holds, not how it is drawn.

**Anatomy.**

```
Panel                            Panel framed
Title                  4  Verb   ╭──────────────────────────────╮
                                 │ Title               4  Verb  │
[toolbar]                        │ [toolbar]                    │
body                             │ body                         │
footer                           │ footer                       │
                                 ╰──────────────────────────────╯
lies on the window               a group: one step up, a radius, no edge
```

**On the window or in a group.** A framed panel is a **group**: what belongs together, on one opaque
ground (`--card`) with `rounded-group` corners. Take it for a table that stands beside other blocks, a list
of settings, a run of readings, a danger zone. A plain panel lies on the window. Take it for a sentence, a
chart, and a list or table that is the whole page.

Nothing parts the head, the toolbar, the body and the footer but space. None of them has a ground or a
line of its own. A hairline stands only between the rows of a list or table, from where the text starts.

**A group never stands in a group.** A framed panel inside another one draws itself plain. You do not
have to know where your component is used.

| Prop | What it does |
| --- | --- |
| `framed` | The panel is a group. Use a boolean when it depends on the layout or the data. `framed={false}` is the same as leaving it out. |
| `interactive` | The whole group is a destination (`framed interactive`). Its ground steps up under the pointer and nothing moves. |
| `…section props` | `aria-label`, `id`, `className` and the rest of a `<section>`'s props. |

The section carries exactly one of `data-plain` and `data-framed`, and `--panel-ground` names its ground.
Children read both: a table's sticky head is opaque with that ground, and a row's wash stops at the
group's sides. Keep the same body and the same scroller when a group comes and goes. `PanelHeader plain` is
for a head outside the section.

`PanelBody` takes `flush` for a body that is one table or list, and `scroll` for a body that owns its
scrolling. `PanelToolbar` is the row of filters under the head. A list's search, sort and chips in it are
a `ListToolbar` ([`search-toolbar.md`](search-toolbar.md)). `PanelFooter` holds a count, a retention
note or one verb.

```tsx
<Panel framed>
  <PanelHeader title="Services" count={installed.length} />
  <PanelToolbar>…</PanelToolbar>
  <PanelBody flush>
    <Table>…</Table>
  </PanelBody>
</Panel>
```

**The phone.** A group keeps its corners, 26px, and stands on the page's gutter, as in iOS. Its rows are
44px or more.

**States.** A panel is drawn with the page, its head first. Its body holds the loading, empty and error
states ([`states.md`](states.md)), in the box the content will fill.

**Accessibility.** A panel is a `<section>`. Give it an `aria-label` when it has no visible head.
Otherwise its head names it. The head's `level` keeps the outline in order where a panel sits under a
`Section` ([`section-head.md`](section-head.md)). Under forced colours no ground is painted, so a group
draws the border it otherwise keeps transparent.

## Pane

A sized region of a workspace that owns its own scrolling: the terminal's list of sessions, a file tree,
a log console, a diff. A panel is a block in a page's flow, and a pane is a part of a tool.

A pane alone on a page is a group. `flush` joins it to its neighbours: no corner, no gap, one hairline
between two of them. A workbench is all flush panes on one ground that runs to the window's edges
([`workbench.md`](workbench.md)). A pane inside a group is flush by itself.

`PaneHeader` is the pane's name and its two or three glyph buttons: `min-h-9`, `px-2.5 py-1.5`, tighter than
`PanelHeader` on purpose, so the heads of two joined panes line up. `PaneFooter` closes a pane at the
same height. Neither has a ground or a line of its own.

### PaneSection

A titled part of a pane beside the work: the files inspector's Details and Contents, the map
inspector's Ports, a remote session's Clipboard, the assistant's activity.

```
Ports  3                      [Copy]
rows…

Clipboard
…
```

| Prop | What it does |
| --- | --- |
| `title` | The part's name, drawn as an `eyebrow`. It also names the `<section>` for a screen reader. |
| `count` | How many it holds, beside the name, in figures of one width. |
| `aside` | One control at the head's end: a copy, a toggle, a small verb. |
| `level` | The heading element: 3 by default. Use 4 under a pane whose own head is an h3, or 2 at the top of a page. |

A `PaneSection` is `px-4 py-3.5`, with 10px between its head and its body. Space parts two of them. It is
not for a page's sections: those have `PanelHeader` heads.

## Well and Group

`Well` is a recessed region for output you read: a command's answer, a log tail, a diff, a stored secret.
It is a darker fill with a 12px corner and no edge, so inside a group it reads as a step down. It is
monospaced, because it holds code. `plain` gives the same ground for prose or controls, in the interface
face.

`Group` holds part of a body: a set of ports, one release task, a repeated row of a form. It is one step up
from what it stands on, by a fill and no edge. `tinted` steps up once more. Put a warning or an error
inside the group, not in its colour. A `Group` of related inputs takes `role="group"` with an
`aria-labelledby`.

The word means two things. In [`../foundations/surfaces.md`](../foundations/surfaces.md#groups) a group is
the surface, which `Panel framed` and `Pane` draw. The component `Group` is a part inside it.

## What enforces it

- Lint `panel-plain` refuses the old `plain` prop on `Panel` and `ChartPanel`. Lint `glass-hand` refuses a
  blur on any of them.
- `src/components/panel.test.js` checks the default, `framed`, a panel in a panel, chart states and
  `PaneSection`'s anatomy.
- The `no-restricted-imports` rule keeps raw `Dialog` and `Sheet` imports out of feature pages.
- `tests/browser/design-system.spec.ts` walks every page at desktop and phone widths for the shared rules,
  and opens every workbench to see that no box stands along the window's edge.

## Related

[`section-head.md`](section-head.md), [`search-toolbar.md`](search-toolbar.md),
[`list-row.md`](list-row.md), [`table.md`](table.md), [`workbench.md`](workbench.md),
[`../foundations/surfaces.md`](../foundations/surfaces.md).

## 7. Which surface

| Surface | Is | Is not |
| --- | --- | --- |
| `Panel` | A block of the page: plain on the window, or `framed` as a group | Not a part of a tool |
| `RowList` / `Row` | Rows parted by hairlines. A row can hold a leading mark, a title, a second line and a trailing state. | Use a table for columns the reader compares and [filter chips](readings.md#daycounts-and-daycountswaiting) for the Security log counts. |
| `Pane` | A sized region of a workspace that owns its own scrolling. `flush` for one column of a workbench | Not a block in a page's flow |
| `Well` | Output you read: command output, a log tail, a diff, a stored secret | Not a ground for controls |
| `Group` | Part of a body: a set of ports, one release task, a repeated form row | Not a `Panel`: it has no head |
| `ChoiceCard` | One thing you pick out of several, in a `ChoiceGrid`: a source, a template, a database engine | Use a `Panel` for a block of content without a choice |
| `ChoiceRow` | One thing among many of one kind that you open or pick, in a `ChoiceList`: a repository, an image tag, an unfinished setup | Not a `Row`: a `Row` is read, a `ChoiceRow` is taken |
| `RankList` | A ranked list that is read: name, figure and share in columns, with `SplitBar` for one strip of a whole over it, and `RankSkeleton` (rows of its own height) while it loads. The share is of a real whole. A list of the top few of a whole nobody read has no share column | Not a bar per row: nothing grows from row to row |
| `BarList` | A ranked list with a bar behind each name. The Chart view of a query's result is its one place, because there the bars are what the reader asked for. Lint `design-system/primitives` refuses it elsewhere | Not a ranked list on a page: that is a `RankList` |
| `MissingThing` | A page whose subject is absent: the thing drawn as itself, one headline, the next step as a button ([`states.md`](states.md#a-thing-that-is-not-there-has-one-screen)) | Not an `EmptyState` (an empty list) or an `ErrorState` (a failed read) |
| `EmptyState` | A list with nothing in it: what it would hold (`mark`), one sentence, the step that fills it. It is text in the list's place, with no dashed box | Not for an absent subject (`MissingThing`) or a failed read (`ErrorState`) |
| `EmptyNote` | "Nothing here" inside something: a list beside the work, a picker, a panel under a filter. One line at the row's own size (`dense` in a narrow list), with `action` for the way out | Not an `EmptyState`, which has the room of a whole list |
| `Rail` | A catalogue of inputs for the current task, such as a stack's media sources ([`rail.md`](rail.md)) | Keep the parent list on its own page. `DetailPage` gives the selected item the full width (D9). |

**Reach for `Panel`, `Pane` and `Page`, and add a variant there rather than a box in a feature page.**

Use the [shared overlays](overlays-confirm.md) for short tasks (`Modal`, `SidePanel`), search
(`PaletteModal`) and a viewer (`StageModal`).

**A conversation is a column of the workbench, not a window over it.** The SQL editor's assistant
(`database/query/query-assistant.tsx`) is the editor's third column, on its right with a hairline and a
resize handle, and lies over the editor like the rail where the frame cannot hold three columns. It is
not a second assistant: it draws `AgentChat` compact on the connection's own session, so a chat begun
there is the one in front on the connection's Assistant page, and the dock stays off both. What the tab
holds goes with a question only by the reader's press, as toggles over the box — *Statement*, *Result ·
3 rows*, *Error*, *Plan* (`query/attachments.ts`, a result as a small text table) — and the question
carries them as `Tag`s (*statement*, *result · 20 rows*), never their values. A statement in an answer is
a sunken block with its verbs in words — *Open in a tab*, *Insert*, *Copy* — drawn only once the answer
has finished, because a statement still arriving may not be whole; `AgentChat`'s `codeBlock` is where a
place gives a fenced block its verbs, rather than forking the chat. The line under the box says who it
goes to and what of the database goes with it, and turns amber while rows are attached.

**The deployment's assistant is the same conversation given a page, because it works.**
(`components/assistant/agent/`, drawn from AI Elements' registry components, `elements/NOTICE`.) A database's
is the same page (`agent/subject-page.tsx`, `SubjectAssistant`): each subject passes only its scope, its words,
its suggestions and what refuses it — an archived project, a protected connection, which says *Nothing about
<name> is sent to the assistant while it is protected* in place of the chat. What it did stands
in the answer as steps, each the product it touched on a tile (§14's argument for a logo: Docker's whale is read
before its label), with a word lit while it runs (`TextShimmer`) and a badge that turns from a spinner to a tick or a
cross as it ends. A route it called itself (`api_request`) is drawn as the request log draws one, the method on a recessed chip, a read muted and a write in the
method hue, and the path in the ink of the words around it (`MethodWord`, `RequestPath`) — so `GET /databases/connections` reads as a request before it reads as words; looking routes up
(`find_routes`) is a muted line with no badge. A command it runs on the host (`run_command`) is drawn as the
command itself in mono, on the terminal's mark, with its exit beside it and what it printed in the step's well;
waiting on the person, the card shows it whole in a sunken mono block after a `$`, because the command, not a
sentence about it, is what a person reads to decide. A call into the chat's own terminal window — a terminal call, or a `run_command` the server typed into the window (a package change, a Docker restart, a `sudo`) — draws its command in mono like a shell line, and only the newest
one says what the window is doing under it when that is worth a line — *Still running in its terminal* or what it
is asking, with **Open Terminal**. A password prompt pairs the field with **Send** and explains
that the text goes straight to the window. A waiting dot stays until the prompt is answered.
A completed change takes a check, **Open Runtime** and a short diff in mono. An approval
keeps each call’s **Allow** and **Decline** together, with its values as `path value` lines.
Keep the surface neutral and put the severity mark on the first line. Full access is amber
on the toolbar for as long as it is on. The mode menu explains which actions run without
asking. Full access runs everything immediately. Asking before changes holds
every change. A question is right-aligned on a flat fill, the answer has the provider's real logo beside it,
and `BorderBeam` (§11: this is live) runs round the logo's tile and the composer while it works.

The chat is not in a group. On a deployment's page, a connection's and `/assistant` it lies on the window, from the
page's header to the window's foot (`ProjectShell` and the server page draw a `fill` page there, and a connection's
Assistant is a workbench section under its strip): the column of messages is
the one thing that scrolls, the composer sits at the foot with a small margin and nothing under it but the line that
says what is sent, and the list of chats is a column after a hairline, never a card. An empty chat centres its mark, title and
suggestions in the column. The composer draws no focus at all — no ring and no brighter edge — because it is the
page's one place to type and the blinking caret is the whole answer to "is it ready"; a press anywhere on its frame puts
the caret in it, and the buttons in its toolbar keep the ring for the keyboard. Its send is one round button
at the box's corner, as the chat apps people know draw it: an arrow up on the command's blue to ask, turning in
place into a square on the text's own colour to stop while it answers, its name the word since there is none.
While it answers the box still takes a question: Enter, or a second round arrow that joins Stop on its left
(*Ask when it finishes*; Stop keeps its corner), sends it to wait its turn (`AgentSession.queue` in
`agent/sessions.ts`, the same for every chat: a deployment's, a connection's, the server's and a draft's). Each one
waits under the answer as a dashed row of one height — *Waiting*, the question cut to the line, what goes with it in
words (*with 2 images, statement*), and **Edit**, which puts it back in the box with its images and what was pressed
for it or sent with it that the page still offers (a failed statement's *Ask the assistant* carries its error), and **Remove** — and nothing opens under a row. What decides when it goes: an answer that ends as an answer
(done, cut at its length, or declined by the model) asks the first one, and the next after that answer, in order.
An answer that waits on an Allow keeps them waiting (the box says *What waits is asked once you answer what it is
waiting on*), and the answer after the Allow or Decline asks the first; with nothing waiting, a question sent then
still declines what waits, as before. A password the chat's terminal asks for holds them too: typing it carries the
chat on first (*I've typed the password.*), and what waits goes after that answer. Stop, an answer that fails, and
one carried on in another tab (`taken_over`) send nothing more: every waiting question goes back into the box,
unsent, to send again or change. A question refused because another tab is answering the chat (`chat_busy`,
`conversation_busy`) is held for **Take over** as before, and the rest wait behind it; Take over sends the held
one, and what waits goes after its answer. Each one carries the images and attachments it was sent with. A page
can hold the next turn while it writes what the chat works on (`holdAgentTurns`; the new-deployment page does while
it saves the person's edits to the draft): what is sent then waits the same way, and the box says *What waits is
asked once the page has saved your changes*. **Take over**, and a password typed for the chat's terminal, are held the same way and go
once the page lets go, ahead of what waits (`AgentSession.owed`); the bar then says *Taking it over once the page has
saved your changes*. A Take over whose other tab has finished by then is let go, and what waits goes as it would. An image waiting in it, or asked with a
question, is a thumbnail that opens large on a press (`ImageLightbox`, `components/image-lightbox.tsx`, which README
and pull request pictures open in too): the picture as large as the window allows over a dark ground, room made for it
from its size with the thumbnail drawn there until it lands, so nothing jumps; arrows, keys or a swipe for the rest, a
click for pixel for pixel, Escape back to the thumbnail. A tile pops in when an image is pasted and out when removed.
In the draft, **Remove image** is a separate `IconAction` beside the thumbnail. Neither press area covers
the other. Removing an image with the keyboard returns focus to the draft. A tap leaves the phone keyboard
as it was. `assistant.spec.ts` checks all four attachments together at 320px.

The rail holds the chats and what the open one has done. **Chats** are the person's saved chats (`agent/chats.ts`,
`agent/chat-list.tsx`), newest first, each a row of one height in every state: its title, how long ago it moved, a
lit `signal` dot that breathes while a tab is answering it, and a warning `Tag` while calls in it wait on the person.
Rename turns the row's own line into the field; delete asks first through `useConfirm`; nothing unfolds under a row.
The deployment's page lists that deployment's chats and a connection's page that connection's; `/assistant` is a
chat about the whole server and lists every chat under what each is about, and a deployment's or a connection's chat
opens on its own page (`?chat=`). A server chat begun by the palette's *Ask the assistant about this page* carries that page
(`AgentTranscript.about`): a small square chip at the head of the column, *About shop · Logs*, is the way back to it,
the empty chat offers questions about the page rather than the server, and the server is told the page with the press
that begins the chat and never again. A chat opened
from the history is read back from the server and folded through the same reducer the stream feeds, so it looks
exactly as it did and can be carried on. One another tab is answering is followed and says so in a calm bar over the
box — a breathing dot, *This chat is running in another tab*, and **Take over** — and the tab it was taken from says
*Continued somewhere else* and stops. Below the chats, what it has read, once it has read something, and the
tokens it took; a change is not listed again there, since its shortcut stands under its call in the conversation.
On a phone the chat, the chats and what it read are one full-height pane at a time, with the switch between them under
the title (`phone-panes.tsx`, shared by every page that shows one pane at a time: `patterns/keyboard-and-place.md` lists
them). An open conversation takes the whole screen: the app's tab bar gives way, and the way back is at the top. The
switch has no *What it read* choice until the chat has read something or spent a token, since a fresh chat's pane
would be its status line alone. A step's well is named for what it holds: what a command printed, git's answer to a
push, the workspace it opened, or what it read.

A shortcut's arrival scrolls to the section and lights it with `data-arrived`, the focus ring's colour as a transition
on an outline. The Assistant dock uses the same `DockRow` as Remote Desktop. The subject and its
status link back to the chat. The conversation sits above Remote Desktop when both are open, or beside it in the [app strip](overlays-confirm.md#the-bottom-stack-save-bar-and-docks) when space is tight. On `/assistant`, the view list or picker
links Chat and Settings. On a phone, the switch under the title includes Settings. There the operator
chooses who answers, what a conversation starts on, and where it works.
