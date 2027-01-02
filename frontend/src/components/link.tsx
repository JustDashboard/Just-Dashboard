"use client"

import NextLink from "next/link"
import type { ComponentProps } from "react"
import { tabIsHeld } from "@/lib/routing/full-load"
import { tabOutlivedUpdate } from "@/lib/routing/server-build"

/**
 * The app's link: Next's own, which fetches nothing for merely being in view.
 *
 * Every page here is rendered per request, because its scripts carry the document's nonce, and
 * for such a page Next's default asks the server twice per visible link and is told nothing the
 * click could use: forty requests on the Docker page, and each click waited for its own answer
 * all the same. A page is fetched whole when its link is about to be pressed instead
 * (`lib/routing/link-intent.ts`), which is one request that saves the click a wait.
 *
 * In a tab that outlived an update the press loads the page anew: what the tab kept is the old
 * build's. Unless the tab holds something a full load would end (`lib/routing/full-load.ts`).
 */
export default function Link({
  prefetch = false,
  onNavigate,
  ...rest
}: ComponentProps<typeof NextLink>) {
  return (
    <NextLink
      prefetch={prefetch}
      onNavigate={(event) => {
        let stays = false
        onNavigate?.({
          preventDefault: () => {
            stays = true
            event.preventDefault()
          },
        })
        const { href, replace } = rest
        if (stays || typeof href !== "string" || !tabOutlivedUpdate() || tabIsHeld()) return
        event.preventDefault()
        if (replace) window.location.replace(href)
        else window.location.assign(href)
      }}
      {...rest}
    />
  )
}
