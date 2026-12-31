"use client"

import { ChevronDown, ChevronRight, Copy, MoreHorizontal, Route } from "@/components/icons"
import { IconAction, RowActions } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import { DANGER_AT_REST, VerbMenu, type Verb } from "@/components/verbs"
import { useMediaQuery } from "@/lib/breakpoints"
import { copyText } from "@/lib/clipboard"
import { cn } from "@/lib/utils"

/** Once per document, so a large tree doesn't register a listener or draw hidden menus per row. */
export function useTreeMenu() {
  return useMediaQuery("(pointer: coarse), (hover: none)")
}

/** A branch is a disclosure. Only BSON also has arrow keys and a roving tab stop. */
export function TreeDisclosure({
  label,
  expanded,
  onClick,
  tabIndex,
}: {
  label: string
  expanded: boolean
  onClick: () => void
  tabIndex?: number
}) {
  return (
    <IconAction
      type="button"
      size="icon-xs"
      data-slot="tree-disclosure"
      className="text-muted-foreground hover:text-foreground pointer-coarse:size-11"
      label={label}
      aria-expanded={expanded}
      tabIndex={tabIndex}
      onClick={onClick}
    >
      {expanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
    </IconAction>
  )
}

/** A row keeps its value readable on touch, with all its verbs behind one finger-wide target. */
export function TreeActions({
  label,
  menu,
  verbs,
  className,
  tabIndex,
  collapse,
}: {
  label: string
  menu: boolean
  verbs: Verb[]
  className?: string
  tabIndex?: number
  /** Only where the row itself takes focus and can reveal the actions to a keyboard. */
  collapse?: boolean
}) {
  if (menu) {
    // A selection runs before Radix closes the menu. Its focus trap would pull
    // focus back out of an inline field just opened by the same tap.
    return (
      <VerbMenu
        modal={false}
        verbs={verbs.map((verb) => ({ ...verb, label: verb.short ?? verb.label }))}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-slot="tree-actions"
            className={cn("ml-auto text-muted-foreground hover:text-foreground", className)}
            aria-label={label}
            tabIndex={tabIndex}
            onClick={(event) => event.stopPropagation()}
          >
            <MoreHorizontal />
          </Button>
        }
      />
    )
  }
  return (
    <RowActions
      data-slot="tree-actions"
      revealGroup="row"
      className={cn(
        "ml-auto",
        collapse && "hidden group-focus-within/row:flex group-hover/row:flex",
        className,
      )}
    >
      {verbs.map((verb) => (
        <IconAction
          key={verb.key}
          type="button"
          size="icon-xs"
          className={verb.danger ? DANGER_AT_REST : "text-muted-foreground hover:text-foreground"}
          label={verb.label}
          tooltip={verb.short}
          tabIndex={tabIndex}
          disabled={verb.disabled}
          onClick={verb.run}
        >
          <verb.icon className="size-3" />
        </IconAction>
      ))}
    </RowActions>
  )
}

/** Each engine supplies its own lossless spelling, only when the reader actually copies it. */
export function treeCopyVerbs(
  label: string | number,
  path: () => string,
  value: () => string,
): Verb[] {
  return [
    {
      key: "path",
      label: `Copy the path to ${label}`,
      short: "Copy path",
      icon: Route,
      run: () => void copyText(path(), "Path copied"),
    },
    {
      key: "value",
      label: `Copy the value of ${label}`,
      short: "Copy value",
      icon: Copy,
      run: () => void copyText(value(), "Value copied"),
    },
  ]
}
