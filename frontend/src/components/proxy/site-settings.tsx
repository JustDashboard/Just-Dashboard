"use client"

import { useLayoutEffect, useRef, useState } from "react"
import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { Select, SelectItem } from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { useRouteGuard, useUnloadGuard } from "@/hooks/use-route-guard"
import { plural } from "@/lib/format"
import { Status, StatusDot } from "@/components/status-dot"
import { ChipCount, ChipStrip } from "@/components/chips"
import { Button } from "@/components/ui/button"
import { FloatingBar, SaveKey } from "@/components/floating-bar"
import { PendingStrip } from "@/components/settings/pending-strip"
import {
  SETTINGS_VIEWS,
  SETTINGS_VIEW_LABEL,
  leavesSettings,
  siteSettingsHref,
  type SettingsView,
} from "@/components/proxy/site-tabs"

/**
 * The chrome of a site's Settings: what the form's sheet was — a header, a
 * footer holding two Saves and a pane beside the fields — drawn as a
 * deployment's settings are. The fields and everything they do stay in
 * `site-form.tsx` and its parts in `site-form/`; this file is only where
 * they stand.
 *
 *   `SettingsParts` — the parts of the form (`?view=`), each a link, with a
 *   mark on the ones holding an unsaved change or a failed check.
 *   `UnsavedStrip`  — the strip at the head of the column that says what is
 *   unsaved, each part a way back to it.
 *   `SiteSaveBar`   — the one floating bar, which carries the form's own two
 *   saves rather than the single Save a deployment's forms share: a site is
 *   saved and reloaded, or saved for a reload later, and a disabled one is
 *   saved as it is or enabled on purpose.
 *   `useLeaveGuard` and the shared `DiscardDialog` — the question the sheet asked on
 *   closing, asked on leaving.
 */

/** A mark beside a part's name: how many, and how bad. */
export type PartMark = { count: number; tone: "danger" | "warning" | "muted" }

const MARK_TONE: Record<PartMark["tone"], string> = {
  danger: "text-destructive opacity-100",
  warning: "text-warning opacity-100",
  muted: "",
}

// Forced colours (Windows High Contrast) repaint every fill as the page and
// every ink as the text's, so the part you are on read as any other. There it
// takes the system's selection, Highlight under HighlightText, kept from that
// repaint, as a chosen `FilterChip` does (`components/chips.tsx`); its count
// takes the same ink, since its tone is a colour forced colours have taken
// from every other part too. The ring is outside it, on the page, so it is
// Highlight. Normal colours keep the face with no outline. Whole class names,
// for Tailwind.
const CHOSEN_FORCED =
  "forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none forced-colors:[--ring:Highlight] forced-colors:[&_[data-slot=chip-count]]:text-[HighlightText]"

/**
 * Each part has an address. The compact picker and full row of links both
 * replace the current entry, so Back steps out of Settings. A field repair
 * from Checks is a separate visit with a way back to its review.
 */
export function SettingsParts({
  name,
  view,
  unsaved,
  marks,
  warnings,
  failures,
  onReview,
}: {
  onReview: () => void
  warnings: number
  failures: number
  name: string
  view: SettingsView
  /** The parts holding an unsaved change: each carries a dot. */
  unsaved: SettingsView[]
  marks: Partial<Record<SettingsView, PartMark>>
}) {
  const router = useRouter()
  const problems = [
    failures > 0 && plural(failures, "failed check"),
    warnings > 0 && plural(warnings, "warning"),
  ]
    .filter(Boolean)
    .join(" · ")
  return (
    <nav
      aria-label="Parts of the settings"
      className="@container/parts flow-root min-w-0 pointer-coarse:pt-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2 @2xl/parts:hidden phone-screen:flex!">
        <Select
          phoneTitle="Settings section"
          aria-label="Settings section"
          value={view}
          onValueChange={(key) =>
            router.replace(siteSettingsHref(name, key as SettingsView), { scroll: false })
          }
          className="min-w-0 flex-[1_1_12rem]"
          displayValue={SETTINGS_VIEW_LABEL[view]}
        >
          {SETTINGS_VIEWS.map((key) => (
            <SelectItem key={key} value={key}>
              {SETTINGS_VIEW_LABEL[key]}
              {marks[key] && ` · ${marks[key].count}`}
              {unsaved.includes(key) && " · unsaved"}
            </SelectItem>
          ))}
        </Select>
        {problems && (
          <Link
            href={siteSettingsHref(name, "file")}
            replace
            scroll={false}
            onClick={onReview}
            className={cn(
              "inline-flex min-h-11 items-center gap-1 rounded-sm text-hint font-medium underline focus-ring",
              failures > 0 ? "text-destructive" : "text-warning",
            )}
          >
            File · {problems}
          </Link>
        )}
      </div>
      <ChipStrip className="hidden @2xl/parts:flex pointer-coarse:gap-y-4 phone-screen:hidden!">
        {SETTINGS_VIEWS.map((key) => {
          const here = key === view
          const mark = marks[key]
          const dirty = unsaved.includes(key)
          return (
            <Link
              key={key}
              href={siteSettingsHref(name, key)}
              replace
              scroll={false}
              aria-current={here ? "page" : undefined}
              aria-label={
                dirty
                  ? `${SETTINGS_VIEW_LABEL[key]}, unsaved changes`
                  : mark
                    ? `${SETTINGS_VIEW_LABEL[key]}, ${mark.count}`
                    : undefined
              }
              className={cn(
                "hit-area inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-transparent px-2.5 text-hint font-medium whitespace-nowrap focus-ring transition-colors contrast-more:border-border pointer-coarse:min-w-11 pointer-coarse:justify-center",
                here
                  ? cn("bg-chosen text-foreground contrast-more:border-foreground", CHOSEN_FORCED)
                  : "bg-fill text-secondary-foreground hover:bg-fill-hover hover:text-foreground",
              )}
            >
              {SETTINGS_VIEW_LABEL[key]}
              {mark && mark.count > 0 && (
                <ChipCount className={MARK_TONE[mark.tone]}>{mark.count}</ChipCount>
              )}
              {dirty && <StatusDot tone="warning" className="size-1.5" />}
            </Link>
          )
        })}
      </ChipStrip>
    </nav>
  )
}

/**
 * What is unsaved, at the head of the column: how many fields, how many
 * lines of the file a save would change, and the parts they are in.
 */
export function UnsavedStrip({
  name,
  view,
  fields,
  lines,
  parts,
}: {
  name: string
  view: SettingsView
  /** How many fields differ from the file. */
  fields: number
  /** How many lines of the file a save adds and removes, once the preview says. */
  lines: number
  parts: SettingsView[]
}) {
  return (
    <PendingStrip
      label="Unsaved changes"
      className="pointer-coarse:[&_summary]:min-h-11 pointer-coarse:[&>p]:basis-full"
      fold="Where they are"
      headline={
        <Status
          tone="warning"
          label={fields === 1 ? "1 unsaved change" : `${fields} unsaved changes`}
        />
      }
      detail={
        lines > 0 ? (
          <>
            <Link
              href={siteSettingsHref(name, "file")}
              replace
              scroll={false}
              className="inline-flex items-center rounded-sm focus-ring hover:underline pointer-coarse:min-h-11"
            >
              {plural(lines, "line")} of the file
            </Link>{" "}
            would change
          </>
        ) : undefined
      }
      items={parts.map((part) => ({
        name: SETTINGS_VIEW_LABEL[part],
        state: "changed",
        href: siteSettingsHref(name, part),
        current: part === view,
      }))}
    />
  )
}

/** One of the bar's saves: its word, and whether it is the one in flight. */
export type SaveCommand = {
  label: string
  run: () => void
  pending: boolean
}

/**
 * The page's one Save, floating at the foot of the window while there is
 * something to save. `headline` says what that is — the unsaved changes, or
 * a file the form would rewrite — and `note` what the save does, which was
 * the sheet's footer line. The primary command takes Ctrl or Cmd+S.
 *
 * Its own commands, not `SaveBarProvider`'s: that one is many forms and one
 * Save, and this is one draft with two saves whose difference matters. The
 * surface is the same one (`FloatingBar`), a step wider for the third button.
 */
export function SiteSaveBar({
  headline,
  note,
  primary,
  secondary,
  onDiscard,
  disabled,
  saving,
}: {
  headline: string
  note: React.ReactNode
  primary: SaveCommand
  secondary?: SaveCommand
  /** Puts the fields back as the file has them; absent where nothing was edited. */
  onDiscard?: () => void
  /** A save could not be sent as the draft stands. */
  disabled: boolean
  saving: boolean
}) {
  // The shared bar publishes its measured height to the page scrollers.
  // When it would cover a substantial part of the form, put those same
  // commands after the fields so neither zoom nor a keyboard hides a field.
  const measure = useRef<HTMLSpanElement>(null)
  const [inline, setInline] = useState(false)
  useLayoutEffect(() => {
    const ruler = measure.current
    if (!ruler) return
    const viewport = window.visualViewport
    const fit = () => {
      const rem = ruler.getBoundingClientRect().width
      setInline(
        (viewport?.width ?? window.innerWidth) < 22 * rem ||
          (viewport?.height ?? window.innerHeight) < 30 * rem,
      )
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(ruler)
    viewport?.addEventListener("resize", fit)
    window.addEventListener("resize", fit)
    return () => {
      observer.disconnect()
      viewport?.removeEventListener("resize", fit)
      window.removeEventListener("resize", fit)
    }
  }, [])
  const actions = (
    <>
      {onDiscard && (
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onDiscard}>
          Discard
        </Button>
      )}
      {secondary && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || saving}
          pending={secondary.pending}
          onClick={secondary.run}
        >
          {secondary.label}
        </Button>
      )}
      <Button
        type="button"
        size="sm"
        disabled={disabled || saving}
        pending={primary.pending}
        onClick={primary.run}
        aria-keyshortcuts="Control+S Meta+S"
      >
        {primary.label}
        <SaveKey hidden={primary.pending} />
      </Button>
    </>
  )
  return (
    <>
      <span ref={measure} aria-hidden className="pointer-events-none absolute h-0 w-4" />
      {inline ? (
        <section aria-label="Save changes" className="min-w-0 space-y-2 pt-3 pb-(--form-foot)">
          <p className="text-body font-medium wrap-anywhere">{saving ? "Saving…" : headline}</p>
          <p className="text-hint wrap-anywhere text-muted-foreground">{note}</p>
          <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>
        </section>
      ) : (
        <FloatingBar
          width="xl"
          state={saving ? "saving" : "dirty"}
          headline={saving ? "Saving…" : headline}
          note={note}
          actions={actions}
        />
      )}
    </>
  )
}

/**
 * Catches a press on a link that leads out of a site's Settings while they
 * hold unsaved changes, before the router acts on it, and hands the address
 * over so the reader can be asked first.
 *
 * The App Router cannot be told to wait: once a link's own handler has run
 * the page is gone. A capture listener on the document runs before it. A
 * link inside the form itself is a trip the form sends the reader on — to
 * issue the certificate it names. The site settings survive that trip. Hosted
 * responses belong to this mounted form, so only those need a decision there.
 */
export function useLeaveGuard(
  active: boolean,
  responses: boolean,
  onLeave: (go: () => void, keepSite?: boolean) => void,
) {
  const owned = (link?: HTMLAnchorElement) =>
    Boolean(link?.closest('[data-slot="site-settings"], [data-slot="site-routing"]'))
  useUnloadGuard(responses)
  useRouteGuard(
    active || responses,
    onLeave,
    (to, link) => !owned(link) && leavesSettings(new URL(window.location.href), to),
  )
  useRouteGuard(
    responses,
    (go) => onLeave(go, true),
    (to, link) => owned(link) && leavesSettings(new URL(window.location.href), to),
  )
}
