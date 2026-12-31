# An item's page

Use this recipe for a process, a package, a backup job or another item opened from a list.
The operator came to inspect or act on one item. Apply the [reading passes](reading-page.md)
and [D9](../standard.md). The references are a Docker container and
`/processes/[pid]` (`procs/process-page.tsx`).

## Shape

1. Give the item a stable route. Redirect old links to the same item and view. A copied link must
   work without a previous visit to the list. Keep the parent list's search, filters, order and
   place available for the return journey.
2. Use [DetailPage](../components/rail.md) for a reading page. Give it a workspace name, a stable
   state key and a Back destination. Supply refresh and Escape handlers where the view needs them.
   A custom head owns its own way back. A database or project keeps its section navigation.
3. Put the item's name, state, identifying facts and primary command on the
   [identity line](../patterns/identity-line.md). Hold that line in place where the page has room.
   Let the whole page scroll on a narrow screen. The shared `PAGE_FOOT` keeps the final action
   clear of a dock or home indicator on `DetailPage` and the reading views inside `DetailFrame`.
   From `xl` the body scrolls to the window's edge, with that foot inside it. A view that scrolls
   by itself inside the body takes the foot over with `DETAIL_VIEW_SCROLL`.
   A full-height tool owns its own bottom edge. For a long transcript such as a backup run,
   use `Workspace`, `Page` and `PageContext` so the shell scrolls the identity and the output
   together at every width.
4. Put each view in the address. Keep edits protected when leaving and keep a live session mounted
   where switching away would lose work. Resolve unknown views to a usable default.
5. Give the open item the available width. To pick another, return to the list. Remove any duplicate
   column of neighbours, step arrows, keyboard commands for stepping and reads used only to feed
   that column. Retain reads needed for the item's own state, actions, dependencies or permissions.

A control inside a workbench can still need a list of inputs, such as the files in a tree, the
history of one file, the runs of one job or sources available to a stack. Test whether choosing a
row changes the work inside this item or simply opens another item from the parent list. The latter
belongs on the parent page.

## Local navigation

Use [page views](../components/tabs-chips-segments.md#page-views) below the identity for an
item with two or more durable views. Their list belongs to this item. Keep both sides of the
24px gap aligned when a table is replaced by a shorter settings form. Keep controls that
choose a log source, a document or a filter with the tool. In a narrow window, check the
picker and its dismissal before changing views. Focus on a mixed workspace must keep its
active panel mounted.

## Checks

- Open a deep link, switch views, reload, then use Back. Return from a filtered and ordered list
  and check the row, scroll and search. Exercise any unsaved changes before leaving.
- At 390px and from 1280px, check the identity and actions, keyboard order, page width, long names
  and the scroll owner. Check loading, a failed read and an item that disappeared.
- Verify that Alt+↑ and Alt+↓ cannot switch the item and that no previous or next buttons remain.
  Keep local controls such as paging a log or choosing a revision.
- Keep the relevant feature spec and the full-width checks in `design-system.spec.ts` passing.
