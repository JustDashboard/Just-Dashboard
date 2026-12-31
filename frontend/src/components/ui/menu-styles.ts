// Selects, action menus, context menus and popovers share Just Hub's Spoke
// floating sheet: a raised `--popover` ground, 12px corners (`rounded-xl`),
// a hairline border and `shadow-float`. Items sit inside `p-1` (4px) padding
// with concentric 8px corners (`rounded-lg`), calm secondary text at rest,
// and crisp foreground text on a 6% white hover wash (`bg-menu-hover`).
export const menuSurfaceClasses =
  "z-overlay menu-width overflow-x-hidden overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-float outline-hidden duration-base ease-arrive data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-1 data-[side=top]:slide-in-from-bottom-1 data-[side=left]:slide-in-from-right-1 data-[side=right]:slide-in-from-left-1 motion-reduce:animate-none!"

// A popover can open above its trigger. Let the same surface scroll within
// the space on that side, including when the keyboard has taken the rest.
export const popoverSurfaceClasses = `${menuSurfaceClasses} max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) origin-(--radix-popover-content-transform-origin) p-4`

// Adjacent choices need the full touch height even on a landscape phone.
export const menuItemClasses =
  "relative flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-body wrap-anywhere text-secondary-foreground outline-hidden select-none transition-colors duration-fast focus:bg-menu-hover focus:text-foreground data-[highlighted]:bg-menu-hover data-[highlighted]:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-45 sm:pointer-fine:min-h-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground"

export const menuDangerClasses =
  "data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-wash-danger data-[variant=destructive]:focus:text-destructive data-[variant=destructive]:data-[highlighted]:bg-wash-danger data-[variant=destructive]:data-[highlighted]:text-destructive data-[variant=destructive]:*:[svg]:text-destructive!"

export const menuLabelClasses =
  "eyebrow px-2.5 pt-2 pb-1 data-[inset]:pl-8 [&.font-mono]:tracking-normal [&.font-mono]:normal-case"

export const menuShortcutClasses =
  "numeric ml-auto max-w-1/2 shrink-0 text-hint text-muted-foreground"

export const menuIndicatorClasses =
  "pointer-events-none absolute right-2.5 flex size-4 items-center justify-center"

/** Quiet divider between menu groups, matching Just Hub's subtle hairline. */
export const menuSeparatorClasses = "pointer-events-none -mx-1 my-1 h-px bg-hairline"
