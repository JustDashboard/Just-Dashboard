# Selected, hover and focus

Three states with three marks, because they answer three questions. *Selected* is a property of the
data. *Hover* is a property of the pointer. *Focus* is a property of the keyboard.

| State | Mark | In the page | On glass |
| --- | --- | --- | --- |
| Selected | a filled ground | `bg-accent` for a row, rounded and inset. `bg-chosen` for a segment, a view tab, a chip | `glass-chosen` |
| Hover | a lighter ground | `bg-row-hover` for a row, `bg-fill-hover` for a grey button, `bg-fill` for a ghost one | `glass-hover` |
| Focus | a blue ring outside the control | `focus-ring`, `focus-ring-inset` where there is no room outside, `focus-ring-within` on a group drawn as one field, `focus-ring-card` on a card opened by the name inside it | the same |
| Pressed | a darker or a fainter ground | `bg-fill-active` | the same |

| Rule | Held by |
| --- | --- |
| The three never look alike, and a control in all three at once stays readable. | spec `design-system.spec.ts` (*hover, selection and focus are three different marks on a row*) |
| One focus ring. Nothing writes `focus-visible:ring` or an outline by hand. | lint `focus-ring` |
| A chosen thing is a fill. Never an outline, never an underline, never a bar on its edge. | unit `components/tabs.test.js`; convention |
| Selection never takes the ring's blue. | convention |
| Quiet text inside a chosen row is `--chosen-note`: the usual quiet ink falls under 4.5:1 on that fill. `rowChosen` sets it, so a row that paints `bg-chosen` by hand sets it too. | spec `axe-gate.spec.ts` |
| Colour is never the only sign. A chosen row says so to a screen reader (`aria-current`, `aria-selected`, `aria-pressed`). | spec `shell-phone.spec.ts` (*the current page is said …*) |
| A row's actions come through `RowActions`, `IconAction reveal` or `rowReveal()`. | lint `row-reveal`; spec `design-system.spec.ts` (*row actions … are visible without a pointer*) |

## 6. Three states, three mechanisms

### Selected

The fill is neutral. A row or a card you pick from a set of alternatives also gets a blue edge beside its
mark, because there the choice is the answer to the page's question. In a segmented control or a
strip of view tabs the chosen fill is one element that slides to the next choice.

A button that stays down (`aria-pressed`) takes the chosen fill over its own.

```tsx
<ToggleGroup type="single" value="list">
  <ToggleGroupItem value="list">List</ToggleGroupItem>
  <ToggleGroupItem value="project">By project</ToggleGroupItem>
</ToggleGroup>
```

### Hover

Hover changes a fill and nothing else. Nothing moves, grows or lights up. A hover never uses
`filter: brightness()`, which takes the blur from glass inside it. The blue and the red face get darker,
so their labels stay readable.

A group that is a destination steps its ground up. A menu's highlight lands at once, with no fade.

### Focus

The ring is an outline, not a shadow. It follows the corner, works on a `<tr>`, and no `shadow-*`
utility can replace it. At rest it is a transparent line, so nothing moves when it comes.
`outline-hidden` and `outline-none` in the same list remove it, and `components/ui/focus-ring.test.js`
fails on a list that has both. A thing with none of these utilities, such as a heading a link leads
to, gets the same blue ring from the base layer in place of the browser's white box.

A field shows focus with the ring and its full edge. The assistant's composer shows none, because it
is the one place to type on its page and the caret says it.

### Under forced colours

Fills disappear when a reader's system sets the colours. A chosen tab, segment, chip or row becomes
the system's selection colour. An outside ring leaves a gap. An inset ring on the selected face,
including the phone's current tab and pane, uses the system's selection text colour against the
selection fill. A group and a field draw the transparent border they already have. The focus
utilities draw no outline until there is focus, or every control would wear one.
`forced-colours.spec.ts` and `app/focus-ring.test.js` check it.

## A row's actions

An action has its own place in the row. It never lies over the row's words, and it never makes the
row taller.

- `RowActions` shows its glyphs with the pointer, with keyboard focus inside the row, while their menu
  is open, and always under a finger. A hand-written reveal misses one of the four.
- Where the actions have a column of their own, use `DimActions`. They are always there, and quiet
  until the pointer is on the row. A quiet word is in the faint ink, never at half opacity.
- A second action goes in the row's own slot (`ChoiceRow`'s `actions`) and stops the press from
  reaching the row.
