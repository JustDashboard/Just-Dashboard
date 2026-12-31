"use client"

import { createContext, useContext } from "react"
import { cn } from "@/lib/utils"
import { SectionLink } from "@/components/section-link"

/**
 * The face of a group: what belongs together, on one opaque ground.
 *
 * The ground and the corner say where it ends, so it has no edge and no
 * shadow. The border is transparent: it is what a reader in forced colours
 * gets, where no ground is painted. `--panel-ground` is that ground by name,
 * for what has to be opaque inside it: a table's sticky head, the ring that
 * parts two overlapping logos.
 */
export const GROUP =
  "rounded-group border border-transparent bg-card text-card-foreground [--panel-ground:var(--card)]"

const Grouped = createContext(false)

/** Whether this stands in a group already, so it draws no second one. */
export function useGrouped() {
  return useContext(Grouped)
}

/** Says that what is inside stands in a group. Wrap the children of anything that draws `GROUP`. */
export function InGroup({ children }: { children: React.ReactNode }) {
  return <Grouped.Provider value={true}>{children}</Grouped.Provider>
}

/**
 * The one content block in the dashboard.
 *
 * Every page is a stack of these, with an optional frame and header, an
 * optional toolbar under it, and a body. A panel has exactly one look, and the
 * props decide what it contains rather than how it is drawn.
 *
 * A title and spacing identify a section (D6). Neither a plain nor a framed
 * panel draws a line between its title and its content. Both keep the same
 * header, toolbar, body and footer when the frame changes.
 *
 * A framed panel is a group. Inside another group it is plain, because a box
 * in a box says the same thing twice. `interactive` is the one hover a panel
 * takes, for a panel that is also a link: the ground steps up, and nothing
 * moves.
 */
export function Panel({
  framed = false,
  interactive,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"section"> & {
  /** A group of its own: a table, a danger zone, a destination. */
  framed?: boolean
  /** The panel is a destination. Its ground answers the pointer. */
  interactive?: boolean
}) {
  const grouped = useGrouped()
  const group = framed && !grouped
  return (
    <section
      data-slot="panel"
      data-plain={group ? undefined : ""}
      data-framed={group ? "" : undefined}
      className={cn(
        "group/panel flex min-w-0 flex-col",
        group && [GROUP, "overflow-hidden"],
        interactive && group && "transition-colors hover:bg-muted",
        className,
      )}
      // A plain panel says its ground is the page's (globals.css). In a group it is the group's.
      style={
        grouped ? ({ "--panel-ground": "var(--card)", ...style } as React.CSSProperties) : style
      }
      {...props}
    >
      {group ? <InGroup>{children}</InGroup> : children}
    </section>
  )
}

const Sectioned = createContext(false)

/** Says that what is inside stands under a section's title. `Section` wraps its body in it. */
export function InSection({ children }: { children: React.ReactNode }) {
  return <Sectioned.Provider value={true}>{children}</Sectioned.Provider>
}

/**
 * A section head's title: the surface title at 600, the weight every other
 * surface title (a dialog's, a sheet's, a form section's) has. A head under
 * another head is one step smaller, or "Sessions" would rank with the
 * "Activity" it is a part of.
 */
const HEAD_TITLE = "flex min-w-0 items-center gap-1.5 font-semibold"

/**
 * A panel's header: what this block is, and what you can do to it.
 *
 * Section and FormSection share this head. Its weight and spacing separate
 * the title from the body without an icon or divider (D6), and it stands
 * closer to what it names than to what is above it.
 */
export function PanelHeader({
  title,
  eyebrow,
  level,
  quiet,
  count,
  link,
  actions,
  advanced,
  hint,
  plain,
  className,
  children,
}: {
  title?: React.ReactNode
  eyebrow?: React.ReactNode
  /**
   * The rank. A head under another section head is an h3, and is drawn one
   * step smaller, so the outline reads the same to the eye and to a screen
   * reader. Inside a `Section` it is 3 without being asked.
   */
  level?: 2 | 3
  /** Whether it is drawn as the smaller rank. Follows `level`. */
  quiet?: boolean
  /**
   * How many there are: tabular, the hint size, muted, at the far end of the
   * title line before the actions. It stays outside the heading, so the
   * heading's name is the name alone.
   */
  count?: React.ReactNode
  /** The way on to the page this block stands for, last at the head's end. */
  link?: { href: string; label: string }
  actions?: React.ReactNode
  /**
   * Marks a panel that assumes the reader already knows the thing it operates
   * on — an sshd_config editor, the host's raw systemd units.
   *
   * The dashboard explains Docker to somebody who has never met it, and two
   * clicks from that explanation are controls where a wrong answer locks you
   * out of the server. Presenting both with identical confidence leaves a
   * newcomer no way to tell which is which. This is the smallest honest
   * signal: not a lock, not a warning — a note that skipping this panel is a
   * valid thing to do.
   */
  advanced?: boolean
  /**
   * @deprecated A line under the title, in the title's own column, for
   * `FormSection`'s deprecated `hint` until its callers move. In the title's
   * column the line holds still when the actions land: as a wrapped line of
   * its own it sat under the actions' 32px row, and a section read while its
   * actions were unknown moved 13px when they arrived. WP-39 deletes it with
   * `FormSection hint`.
   */
  hint?: React.ReactNode
  /**
   * A head drawn outside a `Panel` (a `Section`, a `FormSection`), which has
   * no panel around it to say it is plain. Inside a panel, the panel decides.
   */
  plain?: boolean
  className?: string
  children?: React.ReactNode
}) {
  const sectioned = useContext(Sectioned)
  const under = level === 3 || (level === undefined && sectioned)
  const Heading = under ? "h3" : "h2"
  const counted = count !== undefined && count !== null && count !== false
  return (
    <header
      data-slot="panel-header"
      className={cn(
        "flex min-h-12 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-5 pt-4 pb-2",
        // A strip between the title and actions can wrap above a compact control.
        Boolean(children) && "pointer-coarse:gap-y-4",
        plain
          ? "min-h-0 px-0 pt-0 pb-3"
          : "group-data-[plain]/panel:min-h-0 group-data-[plain]/panel:px-0 group-data-[plain]/panel:pt-0 group-data-[plain]/panel:pb-3",
        className,
      )}
    >
      <div className="min-w-0">
        {eyebrow && <p className="eyebrow mb-0.5">{eyebrow}</p>}
        {title && (
          <Heading className={cn(HEAD_TITLE, (quiet ?? under) ? "text-sm" : "text-title")}>
            {/* A form heading names the fields below it. Let the words wrap
                without clipping an adjacent help button's press box. */}
            <span
              className={cn(
                "min-w-0",
                plain && typeof title === "string"
                  ? "wrap-anywhere"
                  : "truncate has-[[data-slot=explain]]:overflow-visible",
              )}
            >
              {title}
            </span>
            {advanced && (
              <span
                className="caps shrink-0"
                title="Assumes you already administer this directly. Nothing here needs your attention unless you came looking for it."
              >
                Advanced
              </span>
            )}
          </Heading>
        )}
        {hint}
      </div>
      {children}
      {/* Never wider than the header: a phone's 16px field grew the history's
          filter past the header, and a row that cannot shrink scrolled the
          page sideways instead of wrapping its own controls. */}
      {(counted || actions || link) && (
        <div className="flex max-w-full shrink-0 flex-wrap items-center gap-1.5 pointer-coarse:gap-y-4">
          {counted && (
            <span
              data-slot="panel-count"
              className="numeric mr-1 text-hint text-muted-foreground last:mr-0"
            >
              {count}
            </span>
          )}
          {actions}
          {link && <SectionLink href={link.href}>{link.label}</SectionLink>}
        </div>
      )}
    </header>
  )
}

/**
 * A strip of filters directly under a panel header.
 *
 * On the panel's own ground, with space rather than a line under it, so the
 * filters read as part of the group and the body below is only the data. Also
 * the reason a filter row never scrolls away with the rows it filters.
 */
export function PanelToolbar({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="panel-toolbar"
      className={cn(
        "flex flex-wrap items-center gap-2 px-5 py-2.5 pointer-coarse:gap-y-4",
        "group-data-[plain]/panel:px-0",
        className,
      )}
      {...props}
    />
  )
}

/**
 * `flush` drops the padding for a body that is one full-bleed table or list,
 * and is also what the alignment rule in globals.css keys off so those tables
 * still line their outer columns up with the header's text.
 *
 * Plain, the head's own space is all there is above the body, so every
 * heading of a page stands the same distance from what it names.
 */
export function PanelBody({
  className,
  flush,
  scroll,
  ...props
}: React.ComponentProps<"div"> & { flush?: boolean; scroll?: boolean }) {
  return (
    <div
      data-slot="panel-body"
      data-flush={flush ? "" : undefined}
      className={cn(
        "min-w-0",
        "group-data-[plain]/panel:pt-0",
        !flush &&
          "p-5 group-data-[plain]/panel:px-0 group-data-[plain]/panel:pb-4 group-data-[framed]/panel:[[data-slot=panel-header]+&]:pt-2",
        scroll && "min-h-0 flex-1 overflow-auto",
        className,
      )}
      {...props}
    />
  )
}

export function PanelFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="panel-footer"
      className={cn(
        // mt-auto so a row of panels stretched to a common height still ends
        // with their footers on the same line rather than mid-card.
        "mt-auto flex flex-wrap items-center gap-2 px-5 pt-2 pb-4",
        "group-data-[plain]/panel:px-0",
        className,
      )}
      {...props}
    />
  )
}

/**
 * The other group: a working region of the page rather than a block of content
 * on it — the terminal's session rail, a file tree, a log console, a diff
 * viewer, the git tools column.
 *
 * Structurally identical to a framed `Panel`; the distinction is semantic and
 * lives in how the two are composed — a panel is a block of content stacked in
 * a page's flow, a pane is a sized region of a workspace that owns its own
 * scrolling. Kept as two names because call sites read correctly that way and
 * because the two headers are deliberately different heights.
 *
 * `flush` drops the corner for a pane that is one column of a workbench: the
 * terminal's rail, emulator and tools column are one surface with a hairline
 * between them, not three boxes with a gutter. A pane inside a group is flush
 * for the same reason.
 */
export function Pane({
  flush,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { flush?: boolean }) {
  const joined = useGrouped() || flush
  return (
    <div
      data-slot="pane"
      data-flush={joined ? "" : undefined}
      className={cn(
        "flex min-h-0 min-w-0 flex-col overflow-hidden",
        joined ? "bg-card [--panel-ground:var(--card)]" : GROUP,
        className,
      )}
      {...props}
    >
      <InGroup>{children}</InGroup>
    </div>
  )
}

/** A `Pane` of output: a terminal, a transcript, a console, on the recessed ground from edge to edge. */
export const PANE_SUNKEN = "bg-surface-sunken [--panel-ground:var(--surface-sunken)]"

/**
 * A pane's chrome strip: its name and two icon buttons for one region of the
 * screen.
 *
 * One padding and one height, so the strips of a split view line up across it.
 * It is tighter than `PanelHeader` on purpose. It has no ground and no line of
 * its own: the pane's ground runs under it.
 */
export function PaneHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="pane-header"
      className={cn("flex min-h-9 shrink-0 items-center gap-1.5 px-2.5 py-1.5", className)}
      {...props}
    />
  )
}

/** A pane's closing strip: a line count, a retention note, an export button. */
export function PaneFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="pane-footer"
      className={cn(
        "mt-auto flex min-h-9 shrink-0 flex-wrap items-center gap-2 px-2.5 py-1.5",
        className,
      )}
      {...props}
    />
  )
}

/**
 * A titled group inside a pane beside the work: the files inspector's
 * Details and Contents, the map inspector's Ports, a remote session's
 * Clipboard.
 *
 * One title style, the eyebrow, because a pane's groups are labels over a
 * column of facts rather than sections of a page; one padding, and the space
 * it makes is what parts two groups.
 */
export function PaneSection({
  title,
  count,
  aside,
  level = 3,
  className,
  children,
}: {
  /** The group's name, which also names the region for a screen reader. */
  title: string
  /** How many the group holds, beside its name. */
  count?: number
  /** One control at the head's end: a copy, a toggle, a small verb. */
  aside?: React.ReactNode
  /** The heading element only; a pane whose own head is an h3 takes 4. */
  level?: 2 | 3 | 4
  className?: string
  children?: React.ReactNode
}) {
  const Heading = level === 2 ? "h2" : level === 4 ? "h4" : "h3"
  return (
    <section
      data-slot="pane-section"
      aria-label={title}
      className={cn("min-w-0 space-y-2.5 px-4 py-3.5", className)}
    >
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <Heading className="flex max-w-full min-w-0 items-center gap-2">
          <span className="eyebrow truncate">{title}</span>
          {count !== undefined && (
            <span className="numeric text-hint text-muted-foreground">{count}</span>
          )}
        </Heading>
        {aside}
      </div>
      {children}
    </section>
  )
}

/**
 * A recessed well: command output, a log tail, a diff, a stored secret.
 *
 * A darker fill without an edge, so inside a group it reads as a step down
 * from it rather than as a second box.
 */
export function Well({
  plain,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  /**
   * A recessed region that holds controls or prose rather than output: the
   * same ground, in the interface face.
   */
  plain?: boolean
}) {
  return (
    <div
      data-slot="well"
      className={cn(
        "overflow-auto rounded-lg border border-transparent bg-surface-sunken p-3",
        plain ? "min-w-0" : "font-mono text-xs leading-relaxed",
        className,
      )}
      {...props}
    />
  )
}

/**
 * A group of fields inside a body: a set of ports, one release task, a
 * schedule, a repeated row in a form.
 *
 * Not a `Panel` — it has no header, because it is not a block of content
 * sitting on the page; it holds part of one. Not a `Well` either: a well is
 * *recessed*, for output you read rather than controls you operate. So it is
 * one step up from what it stands on, by a fill and no edge. Put a warning or
 * error in the group rather than tinting its controls.
 *
 * A group that is a *set of related inputs* — and so wants the grouping said out
 * loud — takes `role="group"` with an `aria-labelledby`, which is what a
 * `fieldset` would have given it. It stays a `div` because a `fieldset` brings
 * its own layout quirks and cannot be flexed reliably across browsers.
 */
export function Group({
  tinted,
  className,
  ...props
}: React.ComponentProps<"div"> & {
  /** A group that should stand out from the ones around it. */
  tinted?: boolean
}) {
  return (
    <div
      data-slot="group"
      className={cn(
        "min-w-0 rounded-lg border border-transparent p-3",
        tinted ? "bg-track" : "bg-row-hover",
        className,
      )}
      {...props}
    />
  )
}
