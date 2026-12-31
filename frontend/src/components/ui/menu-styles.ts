// Selects, action menus, context menus and popovers are one floating surface:
// a leaf of glass 6px round its rows, whose corners are what is left of its own
// (`rounded-concentric`). It grows out of the control that opened it and leaves
// in half the time. Radix keeps a closing menu for an animation, not for a
// transition, so both ways are keyframes.
//
// A phone gives the same rows a page of their own. A page is opaque, so the
// frame and the glass are two names: `menuSurfaceClasses` is both.
export const menuFrameClasses =
  "z-overlay menu-width origin-(--radix-popper-transform-origin) overflow-x-hidden overflow-y-auto p-1.5 concentric-1.5 outline-none duration-slow ease-snappy data-[state=closed]:duration-fast data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-90 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 motion-reduce:animate-none!"

// On glass a switcher's track is darker than what it stands on rather than
// lighter: a lighter one took the grey labels in it under 4.5:1 over a bright page.
export const GLASS_TRACK = "[--track:oklch(0_0_0/0.3)]"

export const menuSurfaceClasses = `${menuFrameClasses} glass-menu ${GLASS_TRACK}`

// A popover can open above its trigger. Let the same surface scroll within
// the space on that side, including when the keyboard has taken the rest.
export const popoverSurfaceClasses = `${menuSurfaceClasses} max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) p-4`

// Adjacent choices need the full touch height even on a landscape phone. The
// highlight lands with the pointer, with no fade behind it, and a row whose
// submenu is open keeps it. Forced colours paint that row as the system's
// selection, so no row needs the clear outline that would ring them all there.
export const menuItemClasses =
  "relative flex min-h-11 items-center gap-2.5 rounded-concentric px-2.5 py-1.5 text-body wrap-anywhere outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[highlighted]:glass-hover data-[state=open]:glass-hover data-[highlighted]:forced-colors:**:text-[HighlightText]! sm:pointer-fine:min-h-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground"

// The verb keeps its red on the highlight, which is dense enough to carry it.
// Forced colours paint that row as the system's selection, words and all.
export const menuDangerClasses =
  "data-[variant=destructive]:text-destructive data-[variant=destructive]:data-[highlighted]:forced-colors:text-[HighlightText] data-[variant=destructive]:*:[svg]:text-current!"

export const menuLabelClasses = "eyebrow px-2.5 pt-2 pb-1 data-[inset]:pl-8"

export const menuShortcutClasses =
  "numeric ml-auto max-w-1/2 shrink-0 text-hint text-muted-foreground"

export const menuIndicatorClasses =
  "pointer-events-none absolute right-2.5 flex size-4 items-center justify-center"

/** A faint line between two groups of rows, inset to their words. */
export const menuSeparatorClasses =
  "pointer-events-none mx-2.5 my-1.5 h-px bg-hairline forced-colors:bg-[CanvasText]"

/**
 * A tip: a word or two about one control, small, solid and quiet. Not glass,
 * because it lies on glass as often as on the page, and with no beak: it stands
 * where it points.
 */
export const tipClasses =
  "w-fit origin-(--radix-popper-transform-origin) rounded-sm border border-border-strong bg-popover px-2.5 py-1.5 text-xs text-balance text-foreground shadow-md data-[state=closed]:animate-out data-[state=closed]:fade-out-0"
