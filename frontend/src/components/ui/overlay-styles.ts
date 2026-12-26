// The root toaster shares the close button. Keep the styles separate so it
// can load without pulling the dialog implementation into every page.
// Centre the 44px touch target or 32px pointer target on the title strip.
export const OVERLAY_CLOSE =
  "absolute top-0 right-1 flex size-11 items-center justify-center rounded-md text-muted-foreground focus-ring transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none sm:pointer-fine:top-1.5 sm:pointer-fine:right-2 sm:pointer-fine:size-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

// Dialogs and sheets use the same dim ground and fade duration.
export const OVERLAY_GROUND =
  "fixed inset-0 z-overlay bg-black/50 duration-base data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"
