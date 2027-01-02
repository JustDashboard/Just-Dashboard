import { BREAKPOINTS, PHONE_SCREEN, useBelow, useMediaQuery } from "@/lib/breakpoints"

/**
 * `useMediaQuery` lives with the breakpoints now (`lib/breakpoints.ts`); it is
 * re-exported here for the call sites that import it from this module.
 */
export { useMediaQuery } from "@/lib/breakpoints"

/**
 * A phone: narrower than `sm`, the same width every `max-sm:` class means.
 * This is the one definition of a phone in script.
 */
export function useIsPhone() {
  return useBelow("sm")
}

/** A task remains a screen after rotation. Matches phone-screen in globals.css. */
export function usePhoneScreen() {
  return useMediaQuery(PHONE_SCREEN)
}

/**
 * The drawer follows xl and the shell's actual width in rem. Text-only
 * magnification can double the rail without changing a viewport media query.
 * A layout that means "phone" asks useIsPhone.
 */
export function useIsMobile(shellRem = 0) {
  return useBelow("xl") || (shellRem > 0 && shellRem < BREAKPOINTS.xl / 16)
}
