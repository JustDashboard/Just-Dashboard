# Motion

Motion says that something happened or is happening. Nothing moves to decorate, nothing moves because a
page loaded, and nothing moves because a number changed.

## 11. Motion says one of four things

| It says | How | For |
| --- | --- | --- |
| **this came from there** | grows, slides or settles, 200 to 300ms, no bounce | a menu or a dialog growing out of the control that opened it, the chosen segment sliding, a switch, a sheet, the sidebar going into a section |
| **this is live** | `animate-breathe`, `BorderBeam`, `AnimatedBeam`, `TextShimmer` | a mark fed by an open socket, a frame round work in flight, the word for what is running |
| **this is working** | `animate-sweep`, drawn by `Sweep` | a wait that cannot say how far it has got |
| **your press landed** | a fill, and 97% of the size under a finger | every control |

```tsx
// A menu grows out of its button and leaves in half the time.
"origin-(--radix-popper-transform-origin) duration-slow ease-snappy data-[state=closed]:duration-fast"
```

| Rule | Held by |
| --- | --- |
| No motion as a page loads. A page appears when it can be read. | convention |
| No motion on data that updates. A figure, a meter or a row in a polled list changes in place. | convention |
| Hover changes a fill and never a place, a size or a shadow. | convention |
| A menu, a dialog and a sheet animate opacity, scale and place. Never the radius of a blur, and never the opacity of a wrapper around glass. | convention; [`surfaces.md`](surfaces.md#three-rules-of-the-browsers) |
| Everything stops under reduced motion and under **Pause animations**. | spec `design-system.spec.ts` (*reduced motion is honoured globally*), `shell-phone.spec.ts` (*Pause animations*) |
| A mark that runs as long as the page is open is the browser's own animation. A script never asks for frames for it. | spec `design-system.spec.ts` (*a wire pulses …*) |
| No curve and no length typed by hand. | convention |
| `animate-pulse` is a skeleton's and nothing else's. | lint `animate-pulse-status` |

Some pages still arrive with `Page rise`, `BlurFade`, `NumberTicker` or `useArrivals`. Add no more of
them. Take them out of a page when you work on it.

## Curves and lengths

| Token | Utility | For |
| --- | --- | --- |
| `--ease-snappy` | `ease-snappy` | what grows out of a control or slides to a new place. A spring that settles without a bounce |
| `--ease-arrive` | `ease-arrive` | what appears in place, such as a disclosure that opens |
| `--ease-standard` | `ease-standard` | a loop, a colour |
| `--duration-fast`, 150ms | `duration-fast` | a fill, a chevron's turn, a menu that closes |
| `--duration-base`, 200ms | `duration-base` | a chosen face sliding, a switch, a disclosure |
| `--duration-slow`, 300ms | `duration-slow` | a menu, a dialog or a sheet opening |
| `--duration-fill`, 500ms | `transition-fill` | a bar that shows progress |

## Live

`StatusDot`'s `live` and a `LiveFigure` belong to a reading fed by an open socket. A figure that is
polled is not live, and marking it so tells the reader something false. The dot keeps its size
and only the air around it breathes, so a column of twenty green dots still reads as calm.

Work in flight has one mark wherever it lands. `BorderBeam` runs round the row, the card or the console
that is busy (`ChoiceRow busy`, `ProductCard working`), and `TextShimmer` lights the word for the
stage it is at. Both end with the work.

`Confetti` fires once, when a release goes live in front of the reader. Never on arrival and never for a
stop.

## Working

`Sweep` is the one indeterminate bar. `OperationProgress` is the same reading inside a dialog: the name
of the action, the time and one thin track in the dialog's footer. The footer keeps its height and the
dialog its size. A total turns the track into a measured one. Elapsed time is not an estimate.

An action that takes under a second shows nothing. A button that waits keeps its width.

## Reduced motion and the pause

One rule at the root of `globals.css` ends every animation and transition at once under
`prefers-reduced-motion: reduce` and under `data-motion="paused"` on `<html>`. The second is **Pause
animations** in the account menu, kept per browser and put back before the first paint. Keyframe
animations run once to their final frame, so a dialog finishes opening. Transitions are disabled
including their delays. Giving every element a short transition makes a change in text size start
thousands of transitions on inherited properties.

| You write | It answers to both |
| --- | --- |
| a class | `motion-reduce:` and `motion-safe:` are variants in `globals.css`. Put an animation delay behind `motion-safe:`, because the root rule does not reach it |
| a component that draws something else | `useReducedMotion` from `components/shell/motion-pause.ts`. The library's hook of that name reads once and is refused by ESLint. Keep one element whichever the answer |
| a script that scrolls | `scrollIntoViewRespectingMotion` or `scrollBehavior()` from `lib/motion.ts`. Never `behavior: "smooth"` by hand |
| a canvas | `motionMs(ms)` from `lib/motion.ts` |
| something that moves with the motion library | `motion`, `AnimatePresence` and the rest from `lib/motion-library.ts`, which tells the library both answers. ESLint refuses `motion/react`. It is 35 KB packed, so a component of the shell does without it |

`lib/motion.test.js` reads every source file for a scroll or a media query written by hand.
`files-ui.spec.ts` checks that the switch reaches a page that is already open.

Reduced motion replaces a movement with a short fade or with nothing. The state it showed is still
shown: a sweep becomes a still track, and a working row keeps its word.
