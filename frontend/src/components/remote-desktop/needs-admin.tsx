"use client"

import { Page, PageContext } from "@/components/page"
import { NeedsAdmin } from "@/components/state"

/**
 * What every Remote Desktop page says to an account that may not administer
 * the server. Every read the pages make is the administrator's, so such an
 * account is told why, and nothing is asked, rather than shown the server's
 * refusal as an error. The session's own socket takes only the terminal's
 * capability, but a session cannot start without reading its computer.
 */
export function RemoteDesktopNeedsAdmin() {
  return (
    <Page rise>
      <PageContext title="Remote Desktop" />
      <NeedsAdmin
        what="Remote Desktop"
        why="A session is a keyboard and a mouse on another computer, and the computers' sign-ins are kept on this server."
      />
    </Page>
  )
}
