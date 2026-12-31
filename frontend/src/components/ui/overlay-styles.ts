import { GLASS_TRACK } from "@/components/ui/menu-styles"

// The root toaster shares the close button. Keep the styles separate so it
// can load without pulling the dialog implementation into every page.
// Centre the 44px touch target or 32px pointer target on the title strip.
export const OVERLAY_CLOSE =
  "absolute top-0 right-1 flex size-11 items-center @max-2xs/overlay:[--spacing:4px] justify-center rounded-full text-muted-foreground focus-ring transition-colors hover:bg-fill hover:text-foreground active:bg-fill-active disabled:pointer-events-none sm:pointer-fine:top-1.5 sm:pointer-fine:right-2 sm:pointer-fine:size-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"

// When a keyboard leaves too little space for a field between the two
// strips, usePhoneOverlay makes the frame the sole scroll container.
export const OVERLAY_FORM =
  "@container/overlay group/overlay data-[scroll-form]:overflow-y-auto data-[scroll-form]:overscroll-contain"
export const OVERLAY_BODY =
  // Programmatic focus on the body should not frame its contents.
  "min-h-0 flex-1 scroll-py-1 text-body overflow-y-auto overscroll-contain outline-none group-data-[scroll-form]/overlay:flex-none group-data-[scroll-form]/overlay:overflow-visible"
// The title and the commands stand on the sheet itself, with no strip of their
// own and no rule: the space round them does it.
export const OVERLAY_HEADER =
  "shrink-0 gap-1 px-4 py-3 pr-12 text-left @max-2xs/overlay:compact-toolbar"
// On a phone the buttons share the whole line, as an alert's do on iOS, and one
// whose words do not fit beside the others takes a line of its own.
export const OVERLAY_FOOTER =
  "flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 pt-3 pb-4 @max-2xs/overlay:compact-toolbar max-sm:[&>[data-slot=button]:not([data-size^=icon])]:flex-auto max-sm:[&>[data-slot=side-panel-footer]>[data-slot=button]:not([data-size^=icon])]:flex-auto"

// Dialogs and sheets use the same dim ground. It is what lets their glass be
// clearer than a menu's, so the two go together, and both leave faster than
// they come.
export const OVERLAY_GROUND =
  "fixed inset-0 z-overlay bg-black/42 duration-slow data-[state=closed]:duration-fast data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"

/**
 * What an overlay is made of: glass over its scrim, and on a phone, where it
 * has the whole screen and nothing is behind it, the page's own opaque ground.
 */
export function overlaySurface(screen: boolean) {
  return screen ? "bg-ground" : `glass-sheet ${GLASS_TRACK}`
}
