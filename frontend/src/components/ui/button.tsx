import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"
import { LoaderCircle } from "@/components/icons"

/**
 * The press box of a control smaller than a finger: 24px under a mouse and
 * 44px under a finger, centred on the control, drawn by an `::after` so the
 * row it sits in does not grow. The `min(0px, …)` keeps a control that is
 * already big enough from reaching past its own edge.
 *
 * It is `@utility hit-area` in globals.css. The utility is emitted before the
 * position utilities, so a caller's `absolute` or `sticky` still places the
 * control.
 */
const hitAreaClasses = "hit-area"

// A pressed command already says so to assistive technology. Use the same
// state to hold its face down, including IconAction and toolbar buttons: the
// chosen fill laid over whatever face it has, as a chosen segment lies on its
// track, so a pressed grey button is lighter than a grey button at rest.
// Forced colours drop every fill, so there it takes the system's selection.
const pressed =
  "aria-pressed:bg-[linear-gradient(var(--chosen)_0_0)] aria-pressed:text-foreground aria-pressed:forced-colors:bg-[Highlight] aria-pressed:forced-colors:text-[HighlightText] aria-pressed:forced-colors:forced-color-adjust-none"

// Grey, for everything that is not the command. The line is there and clear, so
// forced colours draw an edge; a reader who asks for more contrast gets it in
// ink. The rim is the thin light edge of a control in a bar or a page's command
// row, whose parent sets `--control-rim`.
const grey =
  "border border-transparent bg-fill shadow-rim hover:bg-fill-hover active:bg-fill-active contrast-more:border-border"

const buttonVariants = cva(
  // The label is the body size, the size of the field and the menu item beside
  // it: a 14px word next to a 13px field read as two type scales in one row.
  //
  // The height is a custom property rather than an `h-*` per pointer so that a
  // caller's own height still wins at every pointer: a `pointer-coarse:h-10`
  // would survive a caller's `h-auto` and stand an inline text button 40px tall
  // on a phone. Each size sets `--control-h` and its coarse step; `h-*`,
  // `size-*` or `h-auto` from a caller replaces the one height class.
  //
  // What you press is a capsule at 32px and up, a rounded rectangle under
  // that, and round when it holds one glyph. Buttons that are one control
  // stand in a `JoinedBar`, which squares the corners between them.
  //
  // A press dims the face. Under a finger, which covers the face, the button
  // also settles by 3%; the reduced-motion reader gets the dimming alone, and
  // so does a part of a joined control, which would shrink away from its
  // neighbour.
  "inline-flex h-(--control-h) shrink-0 items-center justify-center gap-2 rounded-full text-body font-medium whitespace-nowrap focus-ring transition-[background-color,border-color,color,box-shadow,scale] duration-fast ease-snappy disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive motion-safe:pointer-coarse:active:scale-97 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [:is([data-slot=joined-bar],[data-slot^=input-group])>&]:active:scale-100!",
  {
    variants: {
      // A button is a flat face: no line, no lift and no glass. Hover steps
      // the face up and a press takes it under rest. Ghost and link have no
      // face at rest, so ghost borrows the wash and link its underline.
      variant: {
        // The page's one command, and the only blue face on it. The utility
        // carries its own hover and press steps, which go deeper rather than
        // lighter, so the white label keeps its contrast.
        default: "command-face [--count-ink:currentColor]",
        // The same three steps in red, for the button that confirms: the last
        // step of a dialog or a sheet that asked. White on the red ink itself
        // is under 3:1, so the face starts from a deeper red and only goes
        // deeper.
        destructive:
          "bg-destructive-face text-destructive-foreground hover:bg-[color-mix(in_oklab,var(--destructive-face),var(--destructive-active))] active:bg-destructive-active",
        // The ink is its own: a notice hands its muted ink down, and that is
        // 4.35:1 on this grey over the notice's red.
        outline: `${grey} text-foreground ${pressed}`,
        // A destructive command where it stands, in a row or on a page: the
        // face of the commands beside it with its words in red. It opens the
        // question; the red face is for the answer, so a page at rest is never
        // louder than its one blue command.
        danger: `${grey} text-destructive-on-fill`,
        ghost: `hover:bg-fill active:bg-fill-active ${pressed}`,
        // Press steps the ink down to the muted one rather than fading it:
        // text never takes an opacity.
        link: "text-foreground underline-offset-4 hover:underline active:text-muted-foreground",
      },
      // One step per density, fine pointer then coarse (the control-size
      // table in the foundations). Dense and compact stay short under a finger
      // too, 32 and 40, so a toolbar keeps its proportions; the hit area makes
      // up the rest of the 44 without growing the row they sit in.
      //
      // Icons follow the density: 12 dense, 14 compact, 16 regular and large.
      size: {
        default:
          "px-4 py-2 [--control-h:2.25rem] has-[>svg]:px-3 pointer-coarse:[--control-h:2.75rem]",
        xs: `gap-1 rounded-sm px-2 text-xs [--control-h:1.5rem] has-[>svg]:px-1.5 pointer-coarse:rounded-full pointer-coarse:[--control-h:2rem] [&_svg:not([class*='size-'])]:size-3 ${hitAreaClasses}`,
        sm: `gap-1.5 px-3 [--control-h:2rem] has-[>svg]:px-2.5 pointer-coarse:[--control-h:2.5rem] [&_svg:not([class*='size-'])]:size-3.5 ${hitAreaClasses}`,
        lg: "px-6 [--control-h:2.5rem] has-[>svg]:px-4 pointer-coarse:[--control-h:3rem]",
        icon: "size-(--control-h) [--control-h:2.25rem] pointer-coarse:[--control-h:2.75rem]",
        "icon-xs": `size-(--control-h) [--control-h:1.5rem] pointer-coarse:[--control-h:2rem] [&_svg:not([class*='size-'])]:size-3 ${hitAreaClasses}`,
        "icon-sm": `size-(--control-h) [--control-h:2rem] pointer-coarse:[--control-h:2.5rem] [&_svg:not([class*='size-'])]:size-3.5 ${hitAreaClasses}`,
        "icon-lg": "size-(--control-h) [--control-h:2.5rem] pointer-coarse:[--control-h:3rem]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  pending = false,
  // The browser's own default is `submit`: inside a form, a press on any button sends the form
  // with it, and Enter in a field presses the first of them. So one submits where it says so.
  type = asChild ? undefined : "button",
  disabled,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /**
     * The request this button started has not come back yet.
     *
     * Sixty-two call sites wrote this out: `disabled={busy}` next to
     * `{busy && <Spinner className="size-4" />}`, at four different spinner
     * sizes, and a handful that disabled without showing anything — a button
     * that goes inert and says nothing reads as broken rather than as busy.
     *
     * The spinner replaces the button's own icon rather than sitting beside it,
     * so the button does not change width mid-request and shift the row it is
     * in. `aria-busy` is what says the same thing to a screen reader; the
     * `disabled` attribute alone only says "you cannot press this", not why.
     */
    pending?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  // `Slot` takes exactly one child, so the spinner is only ever wrapped in when
  // there is actually one to add: returning `[false, children]` from the
  // not-pending path would break every `asChild` button in the app.
  const spinning = pending && !asChild

  return (
    <Comp
      type={type}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-pending={pending ? "" : undefined}
      aria-busy={pending || undefined}
      disabled={disabled || pending}
      className={cn(
        buttonVariants({ variant, size }),
        // The button's own glyph steps aside for the spinner rather than making
        // room beside it, so the button does not change width mid-request and
        // shift the row it sits in. Keyed on the spin class so a caller passing
        // several icons loses all of them rather than an arbitrary one.
        spinning && "[&>svg:not(.animate-spin)]:hidden",
        className,
      )}
      {...props}
    >
      {spinning ? (
        <>
          <LoaderCircle className="animate-spin" aria-hidden />
          {children}
        </>
      ) : (
        children
      )}
    </Comp>
  )
}

export { Button, buttonVariants, hitAreaClasses }
