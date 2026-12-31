// The root toaster shares the close button. Keep the styles separate so it
// can load without pulling the dialog implementation into every page.
// Centre the 44px touch target or 32px pointer target on the title strip.
export const OVERLAY_CLOSE =
  "absolute top-0 right-1 flex size-11 items-center @max-2xs/overlay:[--spacing:4px] justify-center rounded-md text-muted-foreground focus-ring transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none sm:pointer-fine:top-1.5 sm:pointer-fine:right-2 sm:pointer-fine:size-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

// When a keyboard leaves too little space for a field between the two
// strips, usePhoneOverlay makes the frame the sole scroll container.
export const OVERLAY_FORM =
  "@container/overlay group/overlay data-[scroll-form]:overflow-y-auto data-[scroll-form]:overscroll-contain"
export const OVERLAY_BODY =
  // Programmatic focus on the body should not frame its contents.
  "min-h-0 flex-1 scroll-py-1 overflow-y-auto overscroll-contain outline-none group-data-[scroll-form]/overlay:flex-none group-data-[scroll-form]/overlay:overflow-visible"
export const OVERLAY_FOOTER =
  "flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-hairline bg-surface-header px-4 py-3 @max-2xs/overlay:compact-toolbar"

// Dialogs and sheets use the same dim ground and fade duration.
export const OVERLAY_GROUND =
  "fixed inset-0 z-overlay bg-black/50 duration-base data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"
