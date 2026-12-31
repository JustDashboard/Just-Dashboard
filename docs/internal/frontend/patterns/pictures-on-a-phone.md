# Pictures on a phone

How a wiring picture read at 390, until the pictures went, and the one rule from it that still
applies: a path or an address wraps only at its separators.

No page draws a picture (the standard's *No illustrations*, settled 13 Dec 2026, issue #721): a page
opens on its identity and its facts ([`facts-first.md`](facts-first.md)). The project Overview's
chain, one of the two diagrams that stay, is laid by hand in `deploy/project-wiring.tsx`.

## What the rule was

From 0.9.0 until 0.9.22 one rule drew every picture below `lg`, in place of six hand-laid ones: each
lane shrank to a centred row of small marks, the hub kept its words between the rows, the lines ran
down from centre to centre, and a `+N` tile (`MoreTile` (removed)) stood for what did not fit. A
picture whose nodes no list on the page named kept its words instead, as stacked lanes with no
lines. `WireFlow` (removed) drew both forms and `WireMarks` (removed) drew the marks form for a
hand-laid picture. They were deleted in 0.9.22, when nothing drew a picture any more.

## Paths and addresses wrap at their separators

A path, an address or a unit's name breaks only at its separators, never mid-word. `MonoValue`
(`components/wire/mono-value.tsx`) puts a `<wbr>` after each `/`, `.` and `:`; the browser breaks
after a hyphen on its own; `break-words` is the last resort for one word longer than the line.
Never `break-all`: it cut `links.batch` as `link|s.batch` and an IPv6 address mid-group. Where a
second line would push what stands beside it out of place, the value is one line, truncated, with
the whole value as its `title`.

## Related

[`../components/wiring.md`](../components/wiring.md) (the parts that remain),
[`facts-first.md`](facts-first.md), [`../foundations/layout-phone.md`](../foundations/layout-phone.md),
[`accessibility.md`](accessibility.md).
