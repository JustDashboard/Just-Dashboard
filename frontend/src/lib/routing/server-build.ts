/**
 * Whether the dashboard was replaced under this tab.
 *
 * A page's code is kept for an hour (`next.config.ts`), so a tab left open over an update went on
 * opening the old pages against the new server. The update report every tab reads says which build
 * answers; a tab's own is the one that answered it first. Compared that way rather than with the
 * version this code was written with, a frontend that was not replaced with its server is not
 * loaded anew on every press.
 */

let own: string | undefined
let answering: string | undefined

/** The build that answered a read of the update report. */
export function serverBuildRead({ version, commit = "" }: { version: string; commit?: string }) {
  answering = `${version}+${commit}`
  own ??= answering
}

/** The pages and the code this tab holds belong to a build that is gone. */
export const tabOutlivedUpdate = () => answering !== own
