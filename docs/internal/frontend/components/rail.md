# Detail pages and catalogues

## The selected item

[DetailPage](../recipes/detail-page.md) in `components/detail-page.tsx` gives one item the
available width (D9). It provides the workspace, Back and help, a place for the identity and
one body. From `xl` the body scrolls under the identity. At smaller widths the two move together.
Use `rememberScroll` for the desktop body only when `stateKey` identifies one resource and view.
The VPN tunnel page uses both the tunnel name and the active view so Back restores the device
list without carrying its scroll position to another tunnel.
Use `head` for a context line that provides its own navigation. A list keeps its search and
place so the reader can choose another item on return.

`useDetailTab` reads the requested view, falls back to the first valid view and replaces the
query on a change. It can remember a view and return the set already visited for a page keeping
panes mounted. It preserves other query parameters. Back and Forward follow the requested
view even if the router never drew the intervening tab. Test incoming links and rapid history
changes as well as clicks.

## A catalogue inside a task

`Rail` in `components/rail.tsx` is for the [media source chooser](../features/deploy.md).
A person configuring a source can refer to the available definitions beside the form. The
catalogue comes after the form in document order. The current entry is brought into view for
a deep link. This is the one shared catalogue beside a form. Ordinary item pages have no copy
of the parent list, stepping keys or arrows.

- `RailColumn` draws the labelled navigation, search, optional filters, caption and scrolling
  list. `RailAction` is an action in its head. The column uses `w-rail` (18rem).
- `RailGhosts` reserves 48px per row during loading. `RailNote` gives an empty result words.
  A failed read offers a retry. A filtered list can pin the selected entry.
- `RailRow` uses `railRowClass` for the row's box. Use a link for an address and a button for
  an action. The selected link carries `aria-current="page"`. `RailName` and `RailLine` hold
  its two lines. `railInk` maps a reading to its tone. File history also uses these rows.
- A short accessible name must leave extra information available to a screen reader. Supply
  `shows` when a component draws the name or truncates it. See [accessibility](../patterns/accessibility.md)
  and `rail.test.js`.

The shell sidebar and specialised tools such as the database explorer own their navigation.
