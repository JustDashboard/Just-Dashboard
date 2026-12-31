"use client"

import { createContext, useContext, useId, useLayoutEffect, useRef } from "react"
import Link from "@/components/link"
import { Check, type Icon } from "@/components/icons"
import { useChoicePress } from "@/components/choice-row"
import { useGrouped } from "@/components/panel"
import { ChoiceMark, PickSurface } from "@/components/pick-surface"
import { BlurFade } from "@/components/ui/blur-fade"
import { BorderBeam } from "@/components/ui/border-beam"
import { ProductLogo } from "@/components/product-logo"
import { cn } from "@/lib/utils"

/**
 * A block you pick one of: a deployment source, a repository, a container
 * template, a database engine, a credential kind.
 *
 * It is not a `Panel`: a panel is a block of content that happens to be
 * framed, and this is a button that happens to be large.
 *
 * **Two shapes, one look.** A choice that is *a name* is the whole card — the
 * card is the button and its contents are its accessible name, which is right
 * when those contents are two short lines. A choice that carries *a sentence*
 * puts the control on its title and takes `verb`: an ARIA button names itself
 * from everything inside it, so a card holding a title, a paragraph and three
 * tags announces all of it as the name of one control (§12). The press on the
 * card around it is then a convenience for the pointer, exactly as a row does.
 *
 * The chosen card has a blue edge and a tick, so it is told by more than a
 * colour. A card that carries `verb` draws the tick itself; a card that is only
 * a name lays its own contents out, and puts a `ChoiceMark` where they leave
 * room. The pointer steps the ground up and touches neither.
 *
 * A card with an `href` navigates from anywhere on it, the way `ChoiceRow`
 * does. It used to hand the press to the title's link alone and leave the
 * card's own `onClick` empty, so the whole surface took the pointer cursor
 * and only the two words of the title actually went anywhere — a press on
 * the logo, the readings or the space beside them did nothing, which read as
 * a click that had not registered. A press with a modifier held opens a new
 * tab, a press that ends a text selection is a selection, and a press on a
 * control inside the card is that control's — `useChoicePress`, the rule
 * `ChoiceRow` and `OpenCard` take too.
 *
 * In a `ChoiceGrid mode="single"` the card's control is a radio rather than
 * a toggle: `aria-checked` in a named radiogroup, so a screen reader hears
 * that picking one unpicks the rest. Anywhere else `aria-pressed` says what a
 * pick of several is.
 *
 * A card that cannot be taken is set in the faint ink, not faded: an opacity
 * took its words under 4.5:1 (§3, *three inks*).
 */
export function ChoiceCard({
  selected,
  disabled,
  onClick,
  className,
  children,
  verb,
  title,
  description,
  trailing,
  mark,
  logo,
  href,
  index = 0,
  ...props
}: Omit<React.ComponentProps<"button">, "title" | "onClick"> & {
  selected?: boolean
  onClick?: () => void
  /**
   * The accessible name of the control, for a card carrying more than a name.
   * Supplying it moves the control onto the title.
   */
  verb?: string
  title?: React.ReactNode
  description?: React.ReactNode
  /** A reading about this option — what it costs, what it is built from. */
  trailing?: React.ReactNode
  /** Wayfinding: the glyph the reader is choosing a *kind* by (§14). */
  mark?: React.ComponentType<{ className?: string }>
  /**
   * The product's own logo — a `ProductLogo` — beside the whole card rather
   * than in front of its title. `mark` is a glyph for a kind of thing; this is
   * the thing itself, and a grid of sixty of them is scanned by it (§14).
   */
  logo?: React.ReactNode
  href?: string
  /** Position in a grid, for the arrival stagger. */
  index?: number
}) {
  const single = useContext(SingleChoice)
  const choice = single
    ? { role: "radio" as const, "aria-checked": Boolean(selected), "data-choice-control": "" }
    : { "aria-pressed": selected }
  const press = useChoicePress({ href, onSelect: onClick, disabled })
  const shape = cn(
    "flex min-h-20 min-w-0 flex-col items-start gap-1.5 rounded-inherit p-3 text-left transition-colors",
    // The chosen card is never faded, disabled or not: to a reader who may
    // not change it, or on a choice that can no longer be taken again, it is
    // still the fact the grid is there to show.
    disabled && !selected && "text-faint [&_*]:text-faint!",
    className,
  )
  const inert = disabled || (!onClick && !href)

  // A group with one selection is one surface on a phone. Keep the hint
  // attached to the radio, including when the title is its accessible name.
  if (typeof single === "string") {
    return (
      <JoinedChoice
        {...props}
        {...choice}
        aria-label={verb ?? props["aria-label"]}
        selected={selected}
        disabled={disabled}
        onClick={onClick}
        className={className}
        split={single === "narrow"}
        label={title}
        hint={description}
        mark={mark}
        logo={logo}
      />
    )
  }

  // The compact shape: the card is the control, and its contents are its name.
  if (!verb) {
    return (
      <PickSurface chosen={selected} inert={inert} className="h-full">
        <button
          type="button"
          data-slot="choice-card"
          {...choice}
          data-selected={selected || undefined}
          disabled={disabled}
          onClick={onClick}
          className={cn(shape, "h-full w-full focus-ring")}
          {...props}
        >
          {children}
        </button>
      </PickSurface>
    )
  }

  const Mark = mark
  return (
    <BlurFade delay={index * 0.03} className="h-full">
      <PickSurface chosen={selected} inert={inert} className="h-full">
        {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the pointer's larger target: the card's name is the link or button a keyboard opens it by */}
        <div
          data-slot="choice-card"
          data-selected={selected || undefined}
          onClick={press.onClick}
          className={cn(shape, "h-full", logo && "flex-row gap-3", !disabled && "cursor-pointer")}
        >
          {logo}
          {/* Beside a logo the words are one column, so every card's title
              starts on the same line whatever its logo's shape. */}
          <span className={cn("contents", logo && "flex min-w-0 flex-1 flex-col gap-1")}>
            <span className="flex w-full min-w-0 items-center gap-2">
              {Mark && (
                <Mark
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0",
                    selected ? "text-brand" : "text-muted-foreground",
                  )}
                />
              )}
              {disabled ? (
                // An option that cannot be taken carries no control at all — not
                // a disabled one. A disabled button still answers `getByRole`,
                // still announces itself as the way to use the thing, and makes
                // the card say no twice. The card stays drawn and keeps its
                // sentence, because the reader needs to know it exists and why
                // they cannot have it.
                <span className="line-clamp-2 min-w-0 flex-1 text-body font-medium wrap-break-word">
                  {title}
                </span>
              ) : href ? (
                <Link
                  data-slot="choice-press"
                  href={href}
                  aria-label={verb}
                  // The card around it already navigates on the pointer; the
                  // link is the keyboard's way in and must not go twice.
                  onClick={(event) => event.stopPropagation()}
                  className="line-clamp-2 min-w-0 flex-1 text-body font-medium wrap-break-word"
                >
                  {title}
                </Link>
              ) : (
                <button
                  data-slot="choice-press"
                  type="button"
                  aria-label={verb}
                  {...choice}
                  // The card's own handler already fires on the pointer; this one
                  // is for the keyboard and must not choose twice.
                  onClick={(event) => {
                    event.stopPropagation()
                    press.go()
                  }}
                  className="line-clamp-2 min-w-0 flex-1 text-left text-body font-medium wrap-break-word"
                >
                  {title}
                </button>
              )}
              {selected && <ChoiceMark />}
            </span>
            {description && (
              // Clamped beside a logo: a grid of these is compared card against
              // card, and one description running to five lines made its row
              // twice the height of every other.
              <ChoiceCardHint className={cn(logo && "line-clamp-2")}>{description}</ChoiceCardHint>
            )}
            {trailing}
            {children}
          </span>
        </div>
      </PickSurface>
    </BlurFade>
  )
}

export { ChoiceMark }

/** Whether the cards inside are one choice out of the set, read by `ChoiceCard`. */
type Join = "always" | "narrow"
const SingleChoice = createContext<boolean | Join>(false)

function JoinedChoice({
  selected,
  label,
  hint,
  logo,
  mark: Mark,
  split,
  className,
  ...props
}: React.ComponentProps<"button"> & {
  selected?: boolean
  label: React.ReactNode
  hint?: React.ReactNode
  logo?: React.ReactNode
  mark?: React.ComponentType<{ className?: string }>
  split: boolean
}) {
  const detail = useId()
  const grouped = useGrouped()
  return (
    <button
      type="button"
      data-slot="choice-card"
      data-selected={selected || undefined}
      aria-describedby={hint ? detail : undefined}
      className={cn(
        "flex min-h-14 min-w-0 items-center gap-3 px-3 py-2 text-left focus-ring transition-colors focus-visible:rounded-choice focus-visible:-outline-offset-2",
        // The whole group measures the available line. Keep the name with
        // the radio, and let its explanation run beneath both at large type.
        "@max-3xs/choice-grid:grid @max-3xs/choice-grid:gap-1 @max-3xs/choice-grid:px-1",
        logo || Mark
          ? "@max-3xs/choice-grid:grid-cols-start-main-end"
          : "@max-3xs/choice-grid:grid-cols-main-end",
        logo &&
          "@max-3xs/choice-grid:[&>:first-child]:size-4 @max-3xs/choice-grid:[&>:first-child>*]:size-2.5",
        split && "xl:rounded-choice xl:border xl:border-transparent",
        split && (grouped ? "xl:bg-muted" : "xl:bg-card"),
        selected
          ? "bg-accent"
          : "enabled:hover:bg-row-hover disabled:text-faint disabled:[&_*]:text-faint!",
        split &&
          !selected &&
          (grouped ? "xl:enabled:hover:bg-accent" : "xl:enabled:hover:bg-muted"),
        split && selected && "xl:border-brand xl:bg-accent",
        className,
      )}
      {...props}
    >
      {logo}
      {Mark && (
        <Mark
          aria-hidden
          className={cn("size-4 shrink-0", selected ? "text-brand" : "text-muted-foreground")}
        />
      )}
      <span className="flex min-w-0 flex-1 flex-col wrap-anywhere @max-3xs/choice-grid:contents">
        <ChoiceCardTitle className="min-w-0">{label}</ChoiceCardTitle>
        {hint && (
          <ChoiceCardHint
            id={detail}
            className="leading-4 @max-3xs/choice-grid:col-span-full @max-3xs/choice-grid:row-start-2"
          >
            {hint}
          </ChoiceCardHint>
        )}
      </span>
      <span
        aria-hidden
        className={cn(
          "grid size-4 shrink-0 place-items-center rounded-full border",
          selected ? "border-command bg-command text-brand-foreground" : "border-field-edge-hover",
          "forced-colors:border-[ButtonText]",
          selected && "forced-colors:bg-[Highlight] forced-colors:text-[HighlightText]",
        )}
      >
        {selected && <Check className="size-3" />}
      </span>
    </button>
  )
}

const NEXT_KEYS: Record<string, 1 | -1 | "first" | "last"> = {
  ArrowRight: 1,
  ArrowDown: 1,
  ArrowLeft: -1,
  ArrowUp: -1,
  Home: "first",
  End: "last",
}

/**
 * Where a key moves the pick in a single-choice grid, or undefined when the
 * key is not the grid's. Only a bare key is: Alt+← is the browser's Back,
 * Ctrl/⌘+Home a page's top, Shift+an arrow a selection, and a radio group
 * that took them pressed a card the reader never meant to choose.
 */
export function choiceStep(
  event: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
): 1 | -1 | "first" | "last" | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return undefined
  return NEXT_KEYS[event.key]
}

/**
 * A choice among a form's fields: its name stands over the cards as any
 * field's label does.
 *
 * A group rather than a fieldset. Inside a form's fieldset, put the parts in
 * one box of their own: as the fieldset's own children, Chromium gives the
 * cards no height when a part beside them comes or goes.
 */
export function ChoiceField({
  label,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & { label: React.ReactNode }) {
  const name = useId()
  return (
    <div
      role="group"
      aria-labelledby={name}
      data-slot="choice-field"
      className={cn("min-w-0 space-y-1.5", className)}
      {...props}
    >
      <p id={name} className="text-body font-medium">
        {label}
      </p>
      {children}
    </div>
  )
}

/**
 * A run of choices. Layout lives beside the card it lays out.
 *
 * `mode="single"` is for a set where picking one unpicks the rest — a kind, a
 * source, a plan. It was a row of toggle buttons with no name: "GitHub,
 * toggle button, pressed" said nothing about the set or that it was one
 * choice. Here it is a radiogroup named by `label`, one tab stop (the picked
 * card, or the first), and the arrow keys move the pick the way a native
 * radio does, Home and End to either end.
 */
export function ChoiceGrid({
  className,
  columns = 3,
  mode = "multi",
  join,
  label,
  onKeyDown,
  ...props
}: React.ComponentProps<"div"> & {
  /**
   * `fill` fits as many columns as the grid's own width holds, for a grid
   * whose width depends on what is beside it rather than on the viewport — a
   * catalogue that narrows when a chosen template's settings open next to it.
   * Its rows are equal, so a card never outgrows its neighbours.
   *
   * `compact` is for a run of `ProductCard`s — ten builders, five package
   * managers — which are a logo and a word each: two to a row on a phone,
   * where one to a row made a picker of ten a screen and a half tall, and
   * five across at `xl`.
   */
  columns?: 2 | 3 | "fill" | "compact"
  /** `single`: one choice out of the set, a named radiogroup. */
  mode?: "single" | "multi"
  /** One surface for related radio options with a title and a hint. Narrow splits back into cards on desktop. */
  join?: Join
  /** The set's name, which a single-choice grid needs: "Alert kind". */
  label?: string
}) {
  const grid = useRef<HTMLDivElement>(null)
  const single = mode === "single"
  const grouped = useGrouped()
  const controls = () =>
    Array.from(
      grid.current?.querySelectorAll<HTMLElement>("[data-choice-control]:not(:disabled)") ?? [],
    )
  // One tab stop: the picked card, or the first. The cards carry no tabIndex
  // of their own, so React never writes over this.
  const rove = () => {
    const all = controls()
    const stop = all.find((el) => el.getAttribute("aria-checked") === "true") ?? all[0]
    for (const el of all) el.tabIndex = el === stop ? 0 : -1
  }
  useLayoutEffect(() => {
    if (single) rove()
  })
  return (
    <SingleChoice.Provider value={single && (join ?? true)}>
      <div
        ref={grid}
        data-slot="choice-grid"
        role={single ? "radiogroup" : undefined}
        aria-label={single ? label : undefined}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          const step = choiceStep(event)
          if (!single || step === undefined || event.defaultPrevented) return
          const all = controls()
          const at = all.indexOf(document.activeElement as HTMLElement)
          if (at < 0 || all.length === 0) return
          event.preventDefault()
          const next =
            step === "first"
              ? all[0]
              : step === "last"
                ? all[all.length - 1]
                : all[(at + step + all.length) % all.length]
          next.focus()
          // The pick follows the focus, as it does in a native radio group.
          next.click()
          rove()
        }}
        className={cn(
          "@container/choice-grid grid min-w-0 grid-cols-1 gap-3",
          single && join
            ? cn(
                "grid-cols-1 gap-0 divide-y divide-hairline overflow-hidden rounded-choice border border-transparent",
                grouped ? "bg-muted" : "bg-card",
                join === "narrow" &&
                  "xl:grid-cols-5 xl:gap-3 xl:divide-y-0 xl:overflow-visible xl:rounded-none xl:border-0 xl:bg-transparent",
              )
            : columns === "fill"
              ? "auto-rows-fr grid-cols-[repeat(auto-fill,minmax(min(16rem,100%),1fr))]"
              : columns === "compact"
                ? "grid-cols-2 sm:grid-cols-3 xl:grid-cols-5"
                : columns === 2
                  ? "sm:grid-cols-2"
                  : "sm:grid-cols-2 lg:grid-cols-3",
          className,
        )}
        {...props}
      />
    </SingleChoice.Provider>
  )
}

/** The choice's name. Always the first line, so a row of them scans. */
export function ChoiceCardTitle({ className, ...props }: React.ComponentProps<"span">) {
  return <span className={cn("text-body font-medium", className)} {...props} />
}

/** One line on what picking it means. Two at most — this is not a panel body. */
export function ChoiceCardHint({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span className={cn("text-hint leading-relaxed text-muted-foreground", className)} {...props} />
  )
}

/**
 * One product, as a picker of products draws it: its own logo, its name, and
 * one line of what exactly would be used — the image an engine would run, the
 * versions a builder covers, the lockfile a package manager reads.
 *
 * This is the compact shape of `ChoiceCard` — the card is the button and its
 * two short lines are its name — with the logo in front, because a run of
 * builders or engines is scanned by their marks before their words (§14). It
 * began as the database engine picker's card and the build settings needed
 * the same card for ten builders and five package managers; §4's rule about a
 * name that already exists applies to a shape too.
 *
 * `working` runs a light around the card while the thing picked is being
 * made — a database being provisioned (§11 *live*). The selection stays drawn
 * under it: the beam says it is happening, the edge still says which one.
 */
export function ProductCard({
  product,
  label,
  detail,
  mono,
  fallback,
  selected,
  disabled,
  working,
  onClick,
  children,
}: {
  /** The key `ProductLogo` looks the logo up by. */
  product?: string
  label: string
  /** One line under the name. */
  detail?: React.ReactNode
  /** The detail is a literal from the host — an image reference, a path. */
  mono?: boolean
  /** The glyph on the tile when the product has no logo of its own. */
  fallback?: Icon
  selected?: boolean
  disabled?: boolean
  working?: boolean
  onClick?: () => void
  /** A reading between the name and the detail: the kind of store it is. */
  children?: React.ReactNode
}) {
  return (
    <ChoiceCard
      selected={selected}
      disabled={disabled}
      onClick={onClick}
      className="min-h-0 flex-row items-center gap-3 px-2.5 py-2 @max-3xs/choice-grid:flex-col @max-3xs/choice-grid:items-start @max-3xs/choice-grid:gap-1"
    >
      <ProductLogo id={product} size="sm" fallback={fallback} />
      {/* The rest of the card's width, not its title's: sized to its own
          content, a detail wider than the name ("1.25–1.27" under "Go")
          was clipped mid-glyph rather than given the room beside it. */}
      <span className="flex max-w-full min-w-0 flex-1 flex-col @max-3xs/choice-grid:wrap-anywhere">
        <ChoiceCardTitle className="truncate @max-3xs/choice-grid:whitespace-normal">
          {label}
        </ChoiceCardTitle>
        {children}
        {detail && (
          <span
            className={cn(
              "truncate text-micro text-muted-foreground @max-3xs/choice-grid:whitespace-normal",
              mono && "font-id",
            )}
          >
            {detail}
          </span>
        )}
      </span>
      {selected && <ChoiceMark className="-ml-2 @max-3xs/choice-grid:hidden" />}
      {working && (
        <span aria-hidden className="pointer-events-none absolute -inset-px rounded-inherit">
          <BorderBeam size={60} duration={4} />
        </span>
      )}
    </ChoiceCard>
  )
}
