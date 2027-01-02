# Wiring pictures

A picture of what is connected to what.

Since 14 Dec 2026 (issue #721) the operator wants no diagrams. The only pictures left are a
project's Overview chain (`deploy/project-wiring.tsx`, drawn on `WireNode`, `WireMark` and
`AnimatedBeam`) and the sign-in art (`onboarding/product-orbit.tsx`). No new picture is added. What a
picture said is said in words, rows and facts; what stands on either side of a thing is two lists
(`Neighbours`, [List row](list-row.md)). `WireMark`, `WireHost` and `WireNode` stay as marks and
tiles in lines and rows, and `MonoValue` wherever a mono value wraps.

**Members:** `WireNode`, `WireMark`, `WireHost`, `WirePlaceholder` (`wire/wire.tsx`), `MonoValue` (`wire/mono-value.tsx`)
and `AnimatedBeam` (`ui/animated-beam.tsx`).

## What went

`WireFlow` (removed), the hub-shaped picture (things on the left, one hub, things on the right),
`WireLane` (removed) and `WireLaneTitle` (removed), a hand-laid picture's column, and
`WireMarks` (removed) and `MoreTile` (removed), a picture's phone form and its `+N` tile, were
deleted in 0.9.22, once the Network and Proxy pages had lost the last pictures drawn with them
(#721). `SettingPicture` (removed), a settings section's row of two or three marks, went on 14 Dec
2026: a section opens on its facts line. `WireLink` (removed), a mark that was a link, and
`WireLabel` (removed), a caption along a line, went in 0.9.22 with the last pictures that used them,
and so did the update notice's and dialog's `UpdateWire` (removed), two versions joined by a line:
they are said in words, "0.9.21 to 0.9.22" (#746). The hand-laid pictures went with them: the procs wiring picture and a project's
runtime lanes on 14 Dec 2026, the stack map, the routing decision's two columns and the ports
picture in 0.9.22.

## The parts

- `WireNode`: a mark with an eyebrow, a name and a line of detail; `align` puts the words before the
  mark (`end`), after it (`start`) or under it (`center`) wide, and to its right narrow. `aside` is a
  node's readings at the far end of a wide column from `xl`.
- `WireMark`: a filled tile with a rounded corner and no edge. `tone` is `neutral` (a thing that is off), `brand` (this
  product), `logo` (a thing's own mark or glyph), or a signal tone; `hue` a measurement's colour
  (§10). The only circle left in a picture is `WirePlaceholder`'s dashed ring, a thing not added yet.
- `WireHost`: this server, the rack on the brand's tint in the brand's ring; its outer edge is a
  `WireMark`'s of the same size, so a line meets it where it would meet any mark.
- `MonoValue({ value })`: a path, an address or a unit's name that wraps only at its separators
  (`monoBreaks`), never inside a word, and copies whole. It is not specific to pictures: use it
  wherever a mono value must wrap, in place of `break-all`.
- `AnimatedBeam`: the line between two marks, measured from their positions and redrawn when the
  container resizes (or `redrawOn` changes). `shape="s"` leaves and arrives level, as a node
  editor's wires do, and with `acrossRef` bends only across that element's width (`levelPath`); the
  arc is for a path down a phone. A still line is `--wire`, one opaque grey on the page's
  ground, so lines that lie on each other do not add up. `still`, `dashed`, `tone` and `once` say what the line carries. The pulse
  is a CSS animation, still under reduced motion and paused motion.

On the project Overview, **Manage** uses the onward face of `TextLink`. The release history
link keeps the strip's summary as its accessible name. Give the strip, the service count and
each address a full press area. Public domains, a fallback host and the tailnet use the same
address link. When several names appear together on a touch screen, leave at least 44px per
line so a tap cannot open the next domain.

## What enforces it

`frontend/scripts/no-diagrams.test.js` (run by `bun test scripts`) holds `AnimatedBeam`, the line
between two marks, to the two kept files: a third file importing it is a new diagram. A picture
drawn some other way is a review finding (issue #721, *No illustrations* in
[`../standard.md`](../standard.md)). The page specs' checks that no `[data-slot=wire-flow]` is
drawn date from before `WireFlow` was deleted and now pass on their own.

## Related

[`../patterns/facts-first.md`](../patterns/facts-first.md),
[`../patterns/pictures-on-a-phone.md`](../patterns/pictures-on-a-phone.md),
[`../foundations/motion.md`](../foundations/motion.md) (the beam is one of motion's four meanings),
[Readings](readings.md) (a node's detail is a reading in words), [Status and tags](status-tag.md).
