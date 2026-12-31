import NextLink from "next/link"
import type { ComponentProps } from "react"

/**
 * The app's link: Next's own, which fetches nothing for merely being in view.
 *
 * Every page here is rendered per request, because its scripts carry the document's nonce, and
 * for such a page Next's default asks the server twice per visible link and is told nothing the
 * click could use: forty requests on the Docker page, and each click waited for its own answer
 * all the same. A page is fetched whole when its link is about to be pressed instead
 * (`lib/routing/link-intent.ts`), which is one request that saves the click a wait.
 */
export default function Link({ prefetch = false, ...rest }: ComponentProps<typeof NextLink>) {
  return <NextLink prefetch={prefetch} {...rest} />
}
