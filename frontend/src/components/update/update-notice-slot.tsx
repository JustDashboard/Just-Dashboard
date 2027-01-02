"use client"

import { ArrowCircleUp } from "@/components/icons"
import { RailNotice } from "@/components/rail-notice"
import { Button } from "@/components/ui/button"
import { useLatePart } from "@/hooks/use-late-part"
import { updateHasNews, useSelfUpdate } from "@/hooks/use-self-update"

/**
 * The notice's place in the rail, without the notice.
 *
 * The notice says nothing on almost every page view, and when it does speak it
 * draws with the deployment pipeline's segments, the run transcript and motion.
 * Imported outright by the sidebar, all of that (the 1,680-line
 * deployment vocabulary among it) rode in the shell's chunks on every route
 * and after every release, to draw nothing. So the rail holds this instead:
 * it reads the one poll the shell already runs, and fetches the notice only
 * once there is something for it to say. It arrives with `animate-rise`, so a
 * moment's delay reads as the notice arriving.
 *
 * While the notice cannot be had, a line in its place says so and asks again.
 */
const loadNotice = () =>
  import("@/components/update/update-notice").then((notice) => notice.UpdateNotice)

export function UpdateNoticeSlot({ collapsed }: { collapsed: boolean }) {
  const { report, outcome } = useSelfUpdate()
  const news = updateHasNews(report, outcome)
  const { part: UpdateNotice, failed, again } = useLatePart(loadNotice, news)
  if (!news) return null
  if (UpdateNotice) return <UpdateNotice collapsed={collapsed} />
  if (!failed) return null
  return (
    <RailNotice
      tone="brand"
      collapsed={collapsed}
      label="There is news about the dashboard’s version"
      href="/dashboard"
      glyph={<ArrowCircleUp className="size-4" />}
      section="Dashboard update"
      head={(mark) => (
        <p role="status" className="text-xs leading-4">
          {mark}
          The dashboard’s update notice could not be loaded.
        </p>
      )}
    >
      <Button type="button" size="xs" variant="outline" onClick={again}>
        Try again
      </Button>
    </RailNotice>
  )
}
