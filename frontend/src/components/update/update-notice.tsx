"use client"

import Link from "@/components/link"
import { usePathname } from "next/navigation"
import { ArrowCircleUp, ArrowRight, CheckCircle, CrossCircle } from "@/components/icons"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { phaseLabel, updateHasNews, useSelfUpdate } from "@/hooks/use-self-update"
import { LogoGlyph } from "@/components/logo"
import { Segment } from "@/components/deploy/run-pipeline"
import { KindBand } from "@/components/update/update-art"
import { useUpdateDialog } from "@/components/update/update-dialog"
import { updatePhases } from "@/components/update/update-progress"
import { RAIL_NOTICE_LINK, RailNotice } from "@/components/rail-notice"
import { BlurFade } from "@/components/ui/blur-fade"
import { Button } from "@/components/ui/button"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Spinner } from "@/components/loading"

/**
 * "There is a newer version", where the operator will see it.
 *
 * Above the account card at the foot of the rail, because that is the one
 * region of the shell that is on every page and is not a place you can
 * navigate to — the same argument the account card itself makes. A page for
 * this would be a page nobody visits, which is exactly how self-hosted panels
 * end up running eighteen months behind.
 *
 * It renders **nothing at all** when there is nothing to say. A permanent
 * "you're up to date" row is the sort of chrome that gets tuned out, and it
 * would take the tuning-out with it on the day the row says something else.
 * The version an operator wants to know casually is already beside the
 * wordmark at the top of the same rail — or, on a server linked to a Just
 * Hub, on this server's row of the switcher that takes the wordmark's place.
 *
 * Only an available update needs a preview. Once installed, the run itself
 * tells us the version, so the rail can leave release history to the Version page.
 *
 * The notes are the Version page's (`/dashboard`), not a panel of their own:
 * that page already is the history, searchable, with the update in its
 * header, and a second rendering of it over whatever the operator was doing
 * was a second place for the two to disagree.
 */
export function UpdateNotice({ collapsed }: { collapsed: boolean }) {
  const onVersion = usePathname() === "/dashboard"
  const { can } = useAuth()
  const { report, restarting, dismiss, outcome } = useSelfUpdate()
  const { openUpdate, dialog } = useUpdateDialog()
  const run = report?.run
  const running = run?.status === "running" || run?.status === "pending"

  // Nothing to say: no update, nothing running, and no outcome left unread.
  if (!updateHasNews(report, outcome)) return null

  if (!running && outcome?.status === "success") {
    const label = `Updated to ${outcome.toVersion}`
    return (
      <RailNotice
        tone="success"
        collapsed={collapsed}
        label={label}
        href="/dashboard"
        glyph={<CheckCircle className="size-4" />}
        section="Dashboard update"
        onDismiss={() => dismiss().catch(() => {})}
        dismissLabel="Dismiss dashboard update"
        head={(mark) => (
          <p className="numeric text-xs leading-4 font-medium">
            {mark}
            {label}
          </p>
        )}
      >
        <Link href="/dashboard" className={RAIL_NOTICE_LINK}>
          {"See what's new"}
          <ArrowRight aria-hidden />
        </Link>
      </RailNotice>
    )
  }

  const mode = running ? "running" : outcome?.status === "failed" ? "failed" : "available"
  const tone = mode === "failed" ? "danger" : "brand"
  const target = report.latest
  const canInstall = can("system.admin") && report.install.supported && !running

  const label =
    mode === "running"
      ? restarting
        ? "Restarting the dashboard"
        : phaseLabel(run!)
      : mode === "failed"
        ? `Update to ${outcome!.toVersion} failed`
        : `Version ${target} is available`

  const glyph =
    mode === "running" ? (
      <Spinner className="size-4" />
    ) : mode === "failed" ? (
      <CrossCircle className="size-4" />
    ) : (
      <ArrowCircleUp className="size-4" />
    )

  if (collapsed) {
    return (
      <RailNotice
        tone={tone}
        collapsed
        label={label}
        href="/dashboard"
        glyph={glyph}
        section="Dashboard update"
        beam={mode === "running"}
      />
    )
  }

  const headline = report.releases[0]

  return (
    <>
      <RailNotice
        tone={tone}
        collapsed={false}
        label={label}
        href="/dashboard"
        glyph={glyph}
        section="Dashboard update"
        beam={mode === "running"}
        // Keyed on the mode so a notice that turns from "available" into
        // "updating" into "updated" arrives again each time it says
        // something new, rather than swapping its words in place.
        contentKey={mode}
        mark={<Mark mode={mode} />}
        // Dismissal is for a run that has finished and been read. An update
        // that is merely available has nothing to dismiss — it is still
        // available tomorrow, and a notice that can be silenced is one an
        // install is silently three versions behind on.
        onDismiss={mode === "failed" ? () => dismiss().catch(() => {}) : undefined}
        head={(mark) => (
          <BlurFade>
            <p
              className={cn(
                "eyebrow leading-none",
                tone === "brand" && "text-signal",
                tone === "danger" && "text-destructive",
              )}
            >
              {mark}
              {mode === "running"
                ? "Updating"
                : mode === "failed"
                  ? "Update failed"
                  : "New version"}
            </p>
          </BlurFade>
        )}
      >
        <BlurFade delay={0.06} className="space-y-2.5">
          {/* The two versions said, "0.9.21 to 0.9.22": no line joins them
                (no diagrams, #721). The stage of a run is said below. */}
          <p className="min-w-0 text-xs text-muted-foreground" data-slot="update-versions">
            <span className="numeric">
              {run && mode !== "available" ? run.fromVersion : report.version}
            </span>{" "}
            to{" "}
            <span className="numeric text-sm leading-tight font-semibold text-foreground">
              {run && mode !== "available" ? run.toVersion : target}
            </span>
          </p>
          {mode === "running" ? (
            <>
              <p className="text-xs font-medium">
                <TextShimmer>{label}</TextShimmer>
              </p>
              <span aria-hidden className="grid grid-cols-3 gap-1">
                {updatePhases(run!, report.log).map((phase) => (
                  <Segment key={phase.label} state={phase.state} />
                ))}
              </span>
              <p className="text-hint leading-snug text-muted-foreground">
                Keep this tab open — it picks back up after the restart.
              </p>
            </>
          ) : mode === "failed" ? (
            <p className="line-clamp-3 font-mono text-hint leading-snug break-words text-destructive">
              {run?.error || "The updater stopped before the new version answered."}
            </p>
          ) : (
            headline && (
              <p className="line-clamp-2 text-xs leading-snug font-medium">{headline.title}</p>
            )
          )}
          {mode === "available" && <KindBand releases={report.releases} />}
        </BlurFade>

        <BlurFade delay={0.12} className="flex flex-col gap-2">
          {mode === "available" && canInstall && !onVersion && (
            <Button
              size="sm"
              className="h-auto min-h-8 w-full py-1 whitespace-normal has-[>svg]:px-1.5 pointer-coarse:min-h-10"
              onClick={openUpdate}
            >
              <ArrowCircleUp />
              Update now
            </Button>
          )}
          {/* An update that exists but cannot be installed from here still
                gets said out loud, with the reason: a dashboard running from
                a binary or an unrecognised directory is a fine install, and
                hiding the notice would leave its operator never finding out. */}
          {mode === "available" && !report.install.supported && (
            <p className="text-hint leading-snug text-muted-foreground">
              This install updates by hand — {report.install.reason}
            </p>
          )}
          <Link href="/dashboard" className={RAIL_NOTICE_LINK}>
            {mode === "running"
              ? "View progress"
              : mode === "failed"
                ? "See what went wrong"
                : "View patch notes"}
            <ArrowRight aria-hidden />
          </Link>
        </BlurFade>
      </RailNotice>
      {dialog}
    </>
  )
}

/** The notice's mark: the dashboard's own J while it is on its way, the outcome once it lands. */
function Mark({ mode }: { mode: "available" | "running" | "failed" }) {
  if (mode === "failed") return <CrossCircle />
  return <LogoGlyph small />
}
