"use client"

import { Explain } from "@/components/explain"
import { useId } from "react"
import { surfacePress } from "@/lib/choice-press"
import { cn } from "@/lib/utils"
import { FormSections } from "@/components/form"
import { Status, type DotTone } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Switch } from "@/components/ui/switch"

/**
 * The column every settings page is drawn in: one centred run of
 * `SettingSection`s at the fields' width, what is pending at its head, and
 * room at its foot for the floating save bar (`SaveBarProvider`, which the
 * page puts around it), so the bar never lies over the last field.
 *
 * The dashboard's own Configuration and the account's Profile, Security and
 * Workspace put their sections in it directly; a deployment's settings come
 * through `SettingsPage` (`settings-page.tsx`), which reads the configuration
 * first, and a database's through its `SettingsFrame`. One column, so their
 * widths and the save bar's room cannot drift apart.
 */
export function SettingsColumn({
  strip,
  sectioned = true,
  className,
  children,
}: {
  /** A `PendingStrip`, or nothing: what is saved or typed and not in force yet. */
  strip?: React.ReactNode
  /**
   * False when the children are the column's whole content already — a
   * strip and a `FormSections` drawn by one wrapper that has to hold both, as
   * a database's `SettingsPending` does: the pages under it report to the
   * strip above them through it.
   */
  sectioned?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <div
      data-slot="settings-column"
      className={cn("settings-column space-y-6 pb-(--form-foot)", className)}
    >
      {strip}
      {sectioned ? <FormSections>{children}</FormSections> : children}
    </div>
  )
}

/**
 * A run of `SwitchRow`s, a hairline between each. Every row keeps the same
 * room above and below it and the same edge over it, the first too, where the
 * edge is not drawn: so a list of one is exactly as tall as a row of a longer
 * one, and the first row of a list as the rest.
 */
export function SwitchRows({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "min-w-0 [&>*]:border-t [&>*]:border-transparent [&>*]:py-1 [&>*+*]:border-hairline",
        className,
      )}
      {...props}
    />
  )
}

/**
 * A switch as a full-width row: what it switches at the left, the switch at
 * the far end, and nothing under it. An `OptionRow` carries a sentence under
 * its title; here the sentence is behind the ⓘ beside the name, so every row
 * has the same height until the name needs to wrap at enlarged text sizes.
 *
 * The name is the switch's label, and a press anywhere else on the row throws
 * the switch too, so the whole row is the pointer's target. The ⓘ stands
 * beside the label rather than inside it: a label may hold one control, and
 * that one is the switch.
 */
export function SwitchRow({
  leading,
  title,
  info,
  trailing,
  checked,
  onCheckedChange,
  disabled,
  pending,
  className,
}: {
  /** The glyph or product the switch is about, before its name. */
  leading?: React.ReactNode
  title: React.ReactNode
  /** Why the switch exists and what it costs, behind the ⓘ. */
  info?: React.ReactNode
  /** A word before the switch: what the row is while it is off. */
  trailing?: React.ReactNode
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  /** An immediate setting keeps focus while the server answers the first press. */
  pending?: boolean
  className?: string
}) {
  const id = useId()
  const name = `${id}-name`
  const blocked = disabled || pending
  return (
    // Keep Radix's absolute form checkbox inside its row. Otherwise offscreen
    // rows can extend the shell and let it scroll the floating Save bar away.
    <div data-slot="switch-row" className={cn("@container/switch relative min-w-0", className)}>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the pointer's larger target: the name is the label a keyboard and a reader reach the switch by */}
      <div
        onClick={(event) => {
          // The label and Radix's hidden form checkbox each carry their own click.
          surfacePress(event, () => onCheckedChange(!checked), { disabled: blocked })
        }}
        className={cn(
          "-mx-3 flex min-h-11 min-w-0 items-center gap-2 rounded-md px-3 transition-colors hover:bg-row-hover sm:min-h-10",
          !blocked && "cursor-pointer",
        )}
      >
        <label
          htmlFor={id}
          id={name}
          className={cn(
            "flex min-w-0 items-center gap-2 text-sm leading-snug font-medium @max-3xs/switch:flex-1",
            !blocked && "cursor-pointer",
          )}
        >
          {leading && <span className="contents @max-3xs/switch:hidden">{leading}</span>}
          <span className="min-w-0 wrap-anywhere">{title}</span>
        </label>
        {info && (
          <Explain label="What this setting does" layout="control">
            {info}
          </Explain>
        )}
        <span className="min-w-2 flex-1 @max-3xs/switch:hidden" />
        {trailing && <span className="shrink-0 text-hint text-muted-foreground">{trailing}</span>}
        <Switch
          id={id}
          className="shrink-0 aria-busy:cursor-progress"
          aria-labelledby={name}
          aria-busy={pending || undefined}
          aria-disabled={pending || undefined}
          checked={checked}
          onCheckedChange={pending ? undefined : onCheckedChange}
          disabled={disabled}
        />
      </div>
    </div>
  )
}

/** A section holding a change that is not applied yet, in git's colour for a modified file. */
export function EditedTag() {
  return <Tag style={{ color: "var(--git-modified)" }}>Edited</Tag>
}

/**
 * A run of one-line notices under a page's identity line, a hairline between
 * each: a `Status` in the colour of what it means, what it is about in a few
 * muted words, and the verb that answers it at the far end. Where a framed
 * `Notice` with a paragraph stood between the header and the page.
 */
export function NoticeLines({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="notice-lines"
      className={cn("-mt-3 min-w-0 divide-y divide-hairline md:-mt-5", className)}
      {...props}
    />
  )
}

export function NoticeLine({
  tone,
  title,
  detail,
  children,
}: {
  tone: DotTone
  title: React.ReactNode
  detail?: React.ReactNode
  /** The verb: a small outline button, or a link. */
  children?: React.ReactNode
}) {
  return (
    <li className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <Status
        tone={tone}
        label={title}
        className="max-w-full min-w-0 font-medium wrap-anywhere whitespace-normal"
      />
      {detail && <span className="min-w-0 flex-1 text-hint text-muted-foreground">{detail}</span>}
      {children && (
        <span className="ml-auto flex max-w-full flex-wrap items-center gap-2">{children}</span>
      )}
    </li>
  )
}
