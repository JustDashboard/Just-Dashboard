# States

Empty, absent, failed, stale, notice and loading: each one designed, and each at the loaded shape
(D11, D13).

**Members:** `EmptyState`, `EmptyNote`, `NeedsAdmin`, `ErrorState`, `Notice`
(`components/state.tsx`), `MessageMark` (`components/message-mark.tsx`),
`Stale`, `StaleNotice` (`components/stale.tsx`), `MissingThing`,
`MissingScreen`, `MissingOrError`, `MissingLine` (`components/missing-thing.tsx`, words in
`missing-thing-model.ts`); `InstallHandoff` (`components/install-handoff.tsx`); `Spinner`,
`LoadingRows`, `LoadingPanel`, `SkeletonOf`, `Hold`, `Sweep` (`components/loading.tsx`); `Bone`;
`MissingPage`, `StandaloneState` and `RenderFailure` for a whole route, and `DatabaseMissingPage`
(`database/shell/missing-page.tsx`) under a database, whose rail is the nearest pages.

Database reads use `ErrorState` with `retryable` to offer another attempt. Network polls use
`StaleNotice` with a named reading when an earlier answer is still on screen.

## Which one

| The place shows | Use | Not |
|---|---|---|
| A list, page or section with nothing in it yet | `EmptyState`: bare glyph (or `mark`), title, a sentence, the verb that fills it | A hand-typed grey sentence |
| Nothing, inside a group that is about something else: a rail, a picker, a panel under a filter | `EmptyNote`; `dense` in a rail; `action` for the way out ("Clear the search"); `as="li"` inside a `<ul>` | `EmptyState`, whose glyph, title and verb say more than the place is about |
| A section this account may not open | `NeedsAdmin({ what })`: "<What> needs an administrator", the lock, under the page's own identity header | A page-specific phrase or glyph |
| The thing the page reads is not there: Docker, systemd, a program, a module | `MissingThing` / `MissingScreen` (`size="block"` in a section), or `InstallHandoff` where the package manager installs it in place | `EmptyState` (that says the list is empty), `ErrorState` (that says it broke) |
| A read that failed, with nothing to show | `ErrorState`, with `what` for a read | An amber `Notice`, or a second Try again under it |
| A read that failed over data already shown | `Stale` (a header's mark or a pane's strip) or `StaleNotice` (a page's banner) | Taking the data away for a red box |
| A fact the reader needs before acting | `Notice` | `ErrorState` for something that did not fail |
| A wait | The skeleton of what is coming (`LoadingRows`, `LoadingPanel`, `SkeletonOf` for a form, a block's own); `Sweep` for work of unknown length; `Spinner` only inside a control or beside its own words | A spinner in the middle of an empty panel |

## A thing that is not there has one screen

`MissingThing` is the proxy's `EngineSetup` made general, for any page whose subject is absent
rather than empty or broken: the thing drawn as itself (`thing`, a `ProductLogo` id, at the 48px
tile; `icon` on the same tile for a module with no mark; `mark` for a stack of products), a
headline in `text-page` that says what is missing in plain words, one or two sentences on why
and where it is fixed, the next step as one blue button with further steps after it, the
subsystem's own words folded behind *What the server said* (`raw`, never the headline), and
optionally a rail of what the page draws once the thing is there (`gains`). `size="block"` is the
same words inside a section of a page that has other things on it (Timers on Scheduled): the mark
beside the words, no frame. `MissingLine` is the same fact as one line with the thing's glyph and
a link, for a rail's group or an inspector.

The words live in `missing-thing-model.ts` so they are the same everywhere: `noSystemd(reader)`
(the steps are **Open Processes** and the mount to copy), `moduleOff(module, canConfigure)`
(**Open Configuration** for an administrator, a sentence naming who can for anybody else),
`missingFromError(error)` for `docker_unavailable`, `systemd_not_running`, `not_installed` for
systemd and `terminal_disabled`, and `absentFromError(error)`, which adds a program that is not
installed (**Open Packages**, searched for it) and a host with no proxy (**Open Proxy**).

**`ErrorState` draws every absence by itself.** A failed read whose answer `absentFromError`
recognises is drawn as `MissingScreen size="block"`, with Try again after its steps where the
retry is offered. There is no "Not available on this host" box any more. `MissingOrError` stays for
a page that knows what it reads from systemd or whether the account may change Configuration, and
for a page-sized screen.

**`InstallHandoff` is the same screen with an install in it.** `pkg`, `products`, `title` and the
sentences as `children`; the step is **Install <pkg>** for an administrator and a sentence naming
the package for anybody else; the job's console and, after a success, the phases the server reads
(`HandoffPhases`) come in `after`. `size="page"` for a page whose whole subject is the tool.
`usePackageKnown` says whether the package manager has the package at all, so a button that would
end in "Unable to locate package" is never offered.

The step is always real: a route that already exists, a link to the page that helps, or a line to
copy.

## When a page is missing or cannot render

`MissingPage` keeps the shell and shows *Page not found*, the full path, wrapping, and
links to the nearest permitted page when there is one and to the Overview. Within a database,
`DatabaseMissingPage` keeps its rail and links to its Home. Outside the shell,
`StandaloneState({ title, children?, actions })` draws the logo, title, optional content and
ways out without relying on a provider.

Use `RenderFailure` for a render boundary above the shell. Pass `error` and `reset` for a
diagnostic (message and digest when supplied), Try again and a full navigation back to the
Overview, in a `StandaloneState`. The dashboard's own boundary keeps the shell, so it is a page:
its name (`RENDER_FAILURE_TITLE`), `RenderDiagnostic` and `RenderRetry`.

## ErrorState

```tsx
<ErrorState what="the busiest statements" error={poll.error} onRetry={poll.refresh} every="30 seconds" />
```

| Prop | Says |
|---|---|
| `error` | The failure. An `ApiError`'s `operation` and `resource` make the headline "Could not <operation> <resource>" |
| `what` | What the block would have shown. The headline is "Could not read <what>" where the server named no operation, the server's words go under it as a sentence, and Try again is offered |
| `onRetry` | The read again. Offered when the server marked the failure retryable, when `what` is given, when `retryable` says so, and always for a 429 |
| `retryable` | Forces the offer on (or off) |
| `every` | “Retries every <every>.” beside Try again, where a regular poll will retry the read |

Try again stays pending until the read it started settles. A 404 and a 429 use `role="status"`.
Give the server’s reason for a 404 once. Use “It may have been removed or renamed.” only
when no reason was supplied. On a 429, a supplied `onRetry` runs
automatically after the server's `Retry-After`. An early press waits for that same deadline.
**Only pass a read to `onRetry`.** When a form submission, probe or configuration test fails,
keep its own button as the single way to try again. Pass just `error` so the component explains
the pause without repeating the action. A failed read uses the cross and `role="alert"`. Other
props reach the root (`data-slot="error-state"`, `data-kind` missing, throttled or failed).

## ServerEvidence

For the original output behind an explanation, use `<ServerEvidence raw={detail} />` as
`ErrorState` does. Only pass distinct text the current reader may see, after any filtering.
The caller owns the explanation, actions and retry policy. Keep form disclosures,
Markdown and dedicated log viewers in their own controls.

Each native disclosure starts closed. `summary` defaults to “What the server said”.
The hub link names the source of its message and keeps its own `data-slot`. `className`
sets the spacing in the surrounding notice. On touch the summary has at least 44px
of height. Enter or Space toggles it. Tab into an open transcript to scroll with the
keyboard. Long lines wrap, and long output scrolls inside the disclosure so the
recovery controls follow it within reach. See `state.test.js`, `server-map.spec.ts`,
`hub-link.spec.ts` and `proxy-sites-list.spec.ts`.

## Stale and StaleNotice

When a poll fails over data already drawn, the data stays and says it is old. One word for it:
**Not updating**.

- `<Stale error={staleOf(poll)} />` is the mark at a header's end, with the reason as its title.
  `Block` draws it from its `stale` prop.
- `<Stale form="strip" error={…} subject="orders" onRetry={…} />` is a strip in the warning tint
  across the top of a pane: the word, "last reading of orders", and a ghost Try again. It is `role="status"`.
- `<StaleNotice error={…} refresh={…} lastSuccess={…} reading="packet captures" />` is a page's
  banner: "Showing the last known <reading>", how long ago the last good read was (advancing, with
  the date in its `title`), the server's words as a sentence and one verb (`verb`, default
  Refresh). It is a warning `Notice` with `live="alert"`. Give assistive technology the
  full timestamp once. Only the visible age changes as the clock ticks.

Each draws nothing without an `error`.

## Notice

Use `Notice` for a fact that changes the next decision. Give it a short title. Add a body
only to explain the consequence or next step. A single `action` can sit beside the title.
Longer actions follow the explanation. In a list of simple conditions use `NoticeLines`
with an action to review each one, as on Sites. Keep server output behind a disclosure.

`Notice` also draws `ErrorState`. It is a small group of its own, tinted in what it says, with no edge
and no stripe. The tint is `bg-wash-danger`, `bg-wash-warning` or `bg-wash-success`, and a neutral
message stands on the ground of a group. Inside a group it is a part of that group, with a 12px corner.
Its words keep the first ink and the mark carries the colour.

Use the same `MessageMark` as Sonner. The mark sits inside the first line, so the next line,
details and actions get the full width. A success has a check, a warning a triangle and a
failure a crossed circle. The tone determines the shape, even if the caller passes `icon`
for the neutral case. Keep the result clear in words. A toast says the same thing on a small sheet of
glass, because it floats.

Use `live="status"` or `live="alert"` for a new result that needs announcing. A static
`Notice` has no live role by default, including a danger message. Keep a single live region
per message. Other props reach the root (`data-slot="notice"`, `data-tone`). A compact strip
inside a pane uses `MessageMark` on the first line and the same tint across its width.

## EmptyState, EmptyNote and NeedsAdmin

`EmptyState` is text in the place the list would take. It has no box and no dashed line, because a
dashed line is what a drop zone has. It draws a bare glyph with the title or takes a `mark` for what
the list would hold. Use [`EngineMark`](values.md#product-marks) for a known database engine, as in Queries,
or `ProductLogos` for several products. It takes the root's props.

`EmptyNote` is one centred sentence. `dense` is the hint step at a third of the padding, for rails
and pickers. `action={{ label, onClick }}` puts a ghost button under it. `as` is `p` (the default),
`li` or `div`.

`NeedsAdmin({ what, why?, icon?, action? })` is an `EmptyState` with the lock and the one phrase
("Packet captures need an administrator"; `need` after a plural subject). Draw it under the page's
identity header so the page keeps its shape.

## Loading

- **A skeleton is for `loading && !data`.** A poll's `loading` is true until the server has answered
  this visit, and `data` may be there before that: what the page was told the last time. `loading`
  alone draws a skeleton over it. `Hold` lets go for either: `until={!read.loading || read.data !==
  undefined}`.
- Every skeleton and `Bone` stays unseen for its page's first 200 ms (`animate-bone`), in its place.
- The page holds still: a skeleton is the silhouette of what arrives (`LoadingPanel`, `LoadingRows`,
  a block's own rows) on the same ground and with the same corners, and `hold` keeps what is under it off the page until the first answer
  (`Hold`).
- `LinePlaceholder` (`components/network/identity-facts.tsx`) is a bone for one line of words. It keeps
  the line box the words will have. `IdentityFacts` in the same file keeps room for two lines of facts
  on a phone, where four facts wrap.
- `label` on `LoadingRows` and `LoadingPanel` says what is being read to a screen reader, once, in
  an sr-only `role="status"`, and marks the skeleton `aria-busy`. `Spinner` takes the same `label`
  when it stands alone; inside a pending `Button` it needs none, because the button is `aria-busy`.
- `Sweep` is the one indeterminate bar: a third of the track crossing it. The caller places it with
  `className`; `track` draws the channel; `tone="quiet"` is the foreground fill over a reading that
  is already coloured; `label` makes it a `progressbar` of that name, otherwise it is `aria-hidden`.
  Under reduced motion, from the system or from `data-motion="paused"`, the bar stops and fills the
  track in `--faint`. `OperationProgress`, the shell's splash and the deployment build console
  all draw through it. The console keeps its own thin blue channel while it waits for the first
  line. Only `Sweep` applies `animate-sweep`.

## The phone

Nothing here changes shape on a phone. `MissingThing size="page"` puts its rail under the words,
and every button in these states takes the coarse-pointer control height.

## What enforces it

`components/state.test.js` holds ErrorState's headlines, kinds, retry offer and absences, EmptyNote's
props, NeedsAdmin's phrase, Spinner's label, the skeletons' labels and holds, and Sweep's
reduced-motion rule. `missing-thing-model.test.js` holds the words. `app-states`, `missing-states`,
`module-missing` and `operation-progress` hold them in a browser.

## Related

[`surfaces.md`](surfaces.md) (where `MissingThing` sits among the page shells),
[`feedback.md`](feedback.md) (`OperationProgress`, `JobConsole`),
[`../foundations/states.md`](../foundations/states.md) (selected, hover and focus),
[`../foundations/motion.md`](../foundations/motion.md) (sweep among the four animations).
