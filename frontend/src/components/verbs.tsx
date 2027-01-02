"use client"

import { Fragment, useContext } from "react"
import Link from "@/components/link"
import { Check, MoreHorizontal } from "@/components/icons"
import { cn } from "@/lib/utils"
import { DimActions, IconAction, PlainActions, RowActions } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import { MenuItemText } from "@/components/ui/menu-item-text"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "@/components/ui/context-menu"
import {
  DestinationPath,
  DropdownMenu,
  DropdownMenuBranch,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

/**
 * A verb is a word.
 *
 * The rule that fell out of the Docker pass, made available to every row in
 * the product: a thing's verbs are declared once as data — label, capability
 * already applied, confirmation already attached — and a surface decides only
 * how many of them it has room to draw. Two or three go inline as icons, the
 * ones pressed daily whose glyphs are conventional; everything else goes
 * behind one menu where each verb is its word, one to a line. A verb that
 * needs a sentence to be understood needs a better word, or a confirmation
 * that carries the sentence.
 *
 * A verb that opens something rather than doing it has an `href` and is drawn
 * as a link; a choice among several is `checked`; a verb with more under it
 * has a `submenu`. `VerbItems` draws a list of them into either kind of menu.
 */
export type MenuVerb = {
  key: string
  /** The word on the button and in the menu. */
  label: string
  /** A second line where the choice depends on a literal command or expression. */
  hint?: React.ReactNode
  /** What pressing it does. A verb with `href` or `submenu` leaves it out. */
  run?: () => void
  /**
   * Where it goes, for a verb that opens something rather than doing it: drawn
   * as a link, so it can be opened in a new tab or copied, and a middle click
   * works. `internal` sends it through the router; `download` saves it.
   */
  href?: string
  /** The link is a route in this app, and goes through the router. */
  internal?: boolean
  /** Keep the list's place only when following an internal link in this tab. */
  onNavigate?: () => void
  /** The link is a file to save, under this name when one is given. */
  download?: boolean | string
  danger?: boolean
  disabled?: boolean
  /**
   * Why a disabled verb is off, on its row icon and in the menu. A
   * held verb with a reason stays focusable (it is `aria-disabled` rather
   * than taken out of the menu), so the keyboard reaches the reason too.
   */
  reason?: string
  /**
   * The part of a long menu this verb belongs to — "Run", "Project". A menu
   * of eleven words in a row is a wall; the same eleven under two names are
   * two short lists. Verbs of one group are declared next to each other.
   */
  group?: string
  /** The key at the end of the item, or a reading such as the age beside Refresh. */
  shortcut?: React.ReactNode
  /** The current one of a set of choices — a folder's colour, a sort. */
  checked?: boolean
  /**
   * A drawing in front of the word in a menu, which otherwise draws none: a
   * colour's own swatch. Only for what the item is, never for the verb.
   */
  mark?: React.ReactNode
  /** Verbs one level down, behind this one. */
  submenu?: MenuVerb[]
}

/** Only verbs a row or a bar can draw as controls need a glyph. */
export type VerbSpec = MenuVerb & {
  icon: React.ComponentType<{ className?: string }>
  /** A narrow bar can say "Logs" for "Open logs". The menu always says `label`. */
  short?: string
  /** Drawn inline in a row. The rest go behind the overflow menu. */
  inline?: boolean
  /** The present participle a row reports while this is in flight. */
  progressive?: string
}

/**
 * A verb that does something when pressed: the form every row declared
 * before verbs could be links, and the one a caller that presses a verb
 * itself (`verb.run()`) holds.
 */
export type Verb = VerbSpec & { run: () => void }

/**
 * A danger verb drawn as an icon of its own, in a row or a bar: the muted
 * ink at rest at every width, the destructive ink only under the pointer or
 * the keyboard. A phone has no hover to keep a row's reveal grey, so a list
 * of dumps showed a red bin on every card, and the danger hue was the
 * loudest colour on the page; the red is for the moment of pressing, and for
 * the confirmation that follows. One drawn with its word is a button's
 * `danger` variant instead.
 */
export const DANGER_AT_REST =
  "text-muted-foreground hover:text-destructive focus-visible:text-destructive"

/**
 * How a row's controls are drawn: `reveal` for a row whose last column is
 * shared with something else (they appear with the pointer); `dim` for a row
 * whose controls own their column (always drawn, quiet until the pointer is
 * on the row); `plain` for controls that are always simply there.
 */
export type VerbActionsMode = "plain" | "reveal" | "dim"

const WRAPPERS = { plain: PlainActions, reveal: RowActions, dim: DimActions } as const

/** The inline verbs as icons, everything else behind one menu. */
export function VerbActions({
  verbs,
  mode,
  reveal,
  dim,
  menuLabel,
  className,
}: {
  verbs: VerbSpec[]
  mode?: VerbActionsMode
  /** @deprecated use `mode="reveal"` */
  reveal?: boolean
  /** @deprecated use `mode="dim"` */
  dim?: boolean
  /** Names the menu button after its row, where a surface draws more than one. */
  menuLabel?: string
  className?: string
}) {
  const inline = verbs.filter((v) => v.inline)
  const rest = verbs.filter((v) => !v.inline)
  const Wrapper = WRAPPERS[mode ?? (reveal ? "reveal" : dim ? "dim" : "plain")]

  return (
    <Wrapper className={className}>
      {inline.map((verb) =>
        verb.href ? (
          <IconAction
            key={verb.key}
            asChild
            label={verb.label}
            className={cn(verb.danger && DANGER_AT_REST)}
          >
            <VerbLink verb={verb} onClick={(event) => event.stopPropagation()}>
              <verb.icon />
            </VerbLink>
          </IconAction>
        ) : (
          <IconAction
            key={verb.key}
            label={verb.label}
            disabled={verb.disabled}
            aria-description={verb.disabled ? verb.reason : undefined}
            tooltip={verb.disabled && verb.reason ? `${verb.label}. ${verb.reason}` : undefined}
            className={cn(
              verb.danger && DANGER_AT_REST,
              verb.disabled &&
                verb.reason &&
                "disabled:pointer-events-auto disabled:hover:bg-transparent",
              verb.danger && verb.disabled && verb.reason && "disabled:hover:text-muted-foreground",
            )}
            onClick={(event) => {
              event.stopPropagation()
              verb.run?.()
            }}
          >
            <verb.icon />
          </IconAction>
        ),
      )}
      {rest.length > 0 && <VerbMenu verbs={rest} label={menuLabel} />}
    </Wrapper>
  )
}

/**
 * A verb with an address, as the element its kind of address wants. Every
 * other prop is passed on: as a menu item's or a button's child (`asChild`)
 * it is handed the item's role, keys and focus, and a link that dropped them
 * would be a menu item the arrow keys skip.
 */
function VerbLink({ verb, children, ...props }: { verb: MenuVerb } & React.ComponentProps<"a">) {
  if (verb.internal && !verb.download)
    return (
      <Link href={verb.href!} onNavigate={verb.onNavigate} {...props}>
        {children}
      </Link>
    )
  return (
    <a
      href={verb.href}
      download={verb.download === true ? "" : verb.download || undefined}
      {...props}
    >
      {children}
    </a>
  )
}

/**
 * A detail surface's controls: the inline verbs as named buttons, because a
 * sheet has the width for a word (`short`, where the verb has one), and the
 * rest behind the same menu.
 */
export function VerbBar({
  verbs,
  menuLabel,
  className,
}: {
  verbs: VerbSpec[]
  menuLabel?: string
  className?: string
}) {
  const inline = verbs.filter((v) => v.inline)
  const rest = verbs.filter((v) => !v.inline)
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {inline.map((verb) => {
        const face = (
          <>
            <verb.icon className="size-3" />
            {verb.short ?? verb.label}
          </>
        )
        return verb.href ? (
          <Button key={verb.key} asChild size="xs" variant={verb.danger ? "danger" : "outline"}>
            <VerbLink verb={verb}>{face}</VerbLink>
          </Button>
        ) : (
          <Button
            key={verb.key}
            size="xs"
            variant={verb.danger ? "danger" : "outline"}
            disabled={verb.disabled}
            aria-label={verb.short ? verb.label : undefined}
            onClick={verb.run}
          >
            {face}
          </Button>
        )
      })}
      {rest.length > 0 && <VerbMenu verbs={rest} label={menuLabel} />}
    </div>
  )
}

/** Files groups commands with separators alone. Named sections use a flat list and `group`. */
type MenuEntries = { verbs: (MenuVerb | VerbSpec)[] } | { groups: MenuVerb[][] }

/** An unheaded first section can sit above the named ones. Inspect only the
 * actions left after permissions and inline controls have taken their share.
 * A separator between short commands alone doesn't make a section. */
export function hasMenuSections(verbs: readonly MenuVerb[]) {
  const first = verbs[0]?.group
  return verbs.some((verb) => verb.group !== first)
}

/** An editor also has radio groups, checkboxes and commands that leave the menu open. */
type MenuControls = {
  children: React.ReactNode
  verbs?: never
  groups?: never
  onCloseAutoFocus: React.ComponentProps<typeof DropdownMenuContent>["onCloseAutoFocus"]
}

/** The overflow menu, where a verb is a word rather than a glyph. */
export function VerbMenu({
  align,
  side,
  label = "More actions",
  phoneTitle,
  modal,
  trigger,
  variant = "ghost",
  note,
  contentClassName,
  ...entries
}: (MenuEntries | MenuControls) & {
  align?: "start" | "end"
  /** A short toolbar can leave more room beside its trigger than above or below it. */
  side?: "top" | "right" | "bottom" | "left"
  label?: string
  /** Give destinations a screen even when there is only one section. */
  phoneTitle?: string
  /** Set false when a verb opens an inline field that takes focus during the press. */
  modal?: boolean
  /** A named trigger instead of the ellipsis, for a menu that stands alone in a header. */
  trigger?: React.ReactNode
  /** Match a strip of outlined controls. */
  variant?: "ghost" | "outline"
  /** One visible reason shared by the disabled commands above it. */
  note?: string
  contentClassName?: string
}) {
  return (
    <DropdownMenu modal={modal}>
      <DropdownMenuTrigger asChild>
        {trigger ?? (
          <Button
            size="icon-sm"
            variant={variant}
            aria-label={label}
            onClick={(event) => event.stopPropagation()}
            className="[&_svg:not([class*='size-'])]:size-3.5"
          >
            <MoreHorizontal />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        phoneTitle={
          phoneTitle ??
          ("verbs" in entries && hasMenuSections(entries.verbs ?? []) ? label : undefined)
        }
        align={align ?? "end"}
        side={side}
        className={cn("[--menu-min:--spacing(44)]", contentClassName)}
        onCloseAutoFocus={"children" in entries ? entries.onCloseAutoFocus : undefined}
      >
        {"children" in entries ? entries.children : <VerbItems {...entries} kind="dropdown" />}
        {note && (
          <DropdownMenuLabel className="max-w-64 text-hint leading-snug font-normal whitespace-normal text-muted-foreground">
            {note}
          </DropdownMenuLabel>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The menu parts a kind of menu is drawn with. */
const PARTS = {
  dropdown: {
    Item: DropdownMenuItem,
    Label: DropdownMenuLabel,
    Separator: DropdownMenuSeparator,
    Shortcut: DropdownMenuShortcut,
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
  },
  context: {
    Item: ContextMenuItem,
    Label: ContextMenuLabel,
    Separator: ContextMenuSeparator,
    Shortcut: ContextMenuShortcut,
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
  },
} as const

/**
 * The parts a list of verbs is drawn with: either kind of menu's, or — for a
 * test that reads the markup without opening a menu — stand-ins of the same
 * props.
 */
export type VerbMenuParts = {
  [K in keyof (typeof PARTS)["dropdown"]]: React.ComponentType<any> // eslint-disable-line @typescript-eslint/no-explicit-any -- two libraries' item props, read through one name
}

/**
 * A list of verbs as menu items, for either kind of menu: the overflow
 * menu's dropdown (`VerbMenu` draws it) and a right-click menu, whose root
 * and trigger stay the caller's — one root for a whole listing, say. A group
 * opens under its name, a danger verb under a hairline, a verb with `href` is
 * a link, a `checked` one carries a tick, and a `submenu` opens one level
 * down.
 */
export function VerbItems({ kind, ...entries }: MenuEntries & { kind: "dropdown" | "context" }) {
  const path = useContext(DestinationPath)
  if (kind === "dropdown" && path?.levels.length) {
    // Resolve against the live actions so a change of capability or selection
    // also applies while a submenu is open.
    let verbs = "groups" in entries ? entries.groups.flat() : entries.verbs
    for (const level of path.levels) {
      verbs = verbs.find((verb) => verb.key === level.key)?.submenu ?? []
    }
    return <VerbItemList verbs={verbs} parts={PARTS.dropdown} />
  }
  return <VerbItemList {...entries} parts={PARTS[kind]} />
}

/** `VerbItems` drawn with parts of the caller's. */
export function VerbItemList({
  parts,
  ...entries
}: MenuEntries & { parts: VerbMenuParts }): React.ReactNode {
  if ("groups" in entries) {
    // Capability checks can leave whole groups empty, including the first.
    return entries.groups
      .filter((group) => group.length > 0)
      .map((group, i) => (
        <Fragment key={group[0].key}>
          {i > 0 && <parts.Separator />}
          <VerbItemList verbs={group} parts={parts} />
        </Fragment>
      ))
  }
  return entries.verbs.map((verb, i, verbs) => {
    const previous = verbs[i - 1]
    const regroups = i > 0 && verb.group !== previous.group
    return (
      <Fragment key={verb.key}>
        {i > 0 && (regroups || (verb.danger && !previous.danger)) && <parts.Separator />}
        {verb.group && (i === 0 || regroups) && <parts.Label>{verb.group}</parts.Label>}
        <VerbItem verb={verb} parts={parts} />
      </Fragment>
    )
  })
}

/**
 * One verb as a menu item: its word, and no glyph in front of it. The operator
 * asked for menus without them, first on the Databases control center (24 Nov
 * 2026) and then everywhere (27 Nov 2026): a glyph beside every word was noise.
 * A `mark` is still drawn, being what the item says (a colour's swatch), and
 * so is the tick on the current choice.
 */
function VerbItem({ verb, parts }: { verb: MenuVerb; parts: VerbMenuParts }) {
  const { Item, Shortcut, Sub, SubTrigger, SubContent } = parts
  if (verb.submenu && parts === PARTS.dropdown) {
    return (
      <DropdownMenuBranch
        title={verb.label}
        branchKey={verb.key}
        disabled={verb.disabled}
        className="[--menu-min:--spacing(44)]"
        trigger={
          <>
            {verb.mark}
            <MenuItemText>{verb.label}</MenuItemText>
          </>
        }
      >
        <VerbItemList verbs={verb.submenu} parts={parts} />
      </DropdownMenuBranch>
    )
  }
  if (verb.submenu) {
    return (
      <Sub>
        <SubTrigger disabled={verb.disabled} className="gap-2 text-body">
          {verb.mark}
          <MenuItemText>{verb.label}</MenuItemText>
        </SubTrigger>
        <SubContent className="[--menu-min:--spacing(44)]">
          <VerbItemList verbs={verb.submenu} parts={parts} />
        </SubContent>
      </Sub>
    )
  }
  const face = (
    <>
      {verb.mark}
      <MenuItemText hint={verb.hint}>{verb.label}</MenuItemText>
      {verb.checked && <Check aria-hidden className="size-3.5" />}
      {verb.shortcut && <Shortcut>{verb.shortcut}</Shortcut>}
    </>
  )
  // One of a set of choices says which is current to a screen reader too,
  // not only with the tick.
  const choice =
    verb.checked !== undefined
      ? { role: "menuitemcheckbox" as const, "aria-checked": verb.checked }
      : {}
  if (verb.href) {
    return (
      <Item asChild variant={verb.danger ? "destructive" : "default"} disabled={verb.disabled}>
        <VerbLink verb={verb}>{face}</VerbLink>
      </Item>
    )
  }
  if (verb.disabled && verb.reason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Item
            aria-disabled
            aria-description={verb.reason}
            data-held=""
            className="text-muted-foreground focus:text-muted-foreground"
            onSelect={(event: Event) => event.preventDefault()}
          >
            {face}
          </Item>
        </TooltipTrigger>
        <TooltipContent side="left" className="max-w-xs">
          {verb.reason}
        </TooltipContent>
      </Tooltip>
    )
  }
  if (verb.disabled && verb.hint) {
    // The hint explains a refusal. Leave it in the menu's arrow-key order
    // even when every command is unavailable.
    return (
      <Item
        aria-disabled
        data-held=""
        className="text-muted-foreground focus:text-muted-foreground"
        onSelect={(event: Event) => event.preventDefault()}
      >
        {face}
      </Item>
    )
  }
  // Let the menu close and return focus after a choice.
  return (
    <Item
      {...choice}
      variant={verb.danger ? "destructive" : "default"}
      disabled={verb.disabled}
      onSelect={() => verb.run?.()}
    >
      {face}
    </Item>
  )
}
