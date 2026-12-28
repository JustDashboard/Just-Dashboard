"use client"

import { MoreHorizontal } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { VerbMenu, type MenuVerb } from "@/components/verbs"
import { useShortTouch } from "@/lib/breakpoints"

export type TerminalMenuActions = {
  copy: () => void
  save: () => void
  clear: () => void
  shortcuts: () => void
}

const LABEL = "Terminal actions"

export function TerminalActionsMenu({
  copy,
  save,
  clear,
  shortcuts,
  folder,
  launchers,
  disabled,
}: TerminalMenuActions & {
  folder?: { href: string; internal: true } | { run: () => void }
  launchers?: MenuVerb[]
  disabled?: boolean
}) {
  const short = useShortTouch()
  const output: MenuVerb[] = [
    { key: "copy", label: "Copy selection", group: LABEL, run: copy },
    { key: "save", label: "Save scrollback", group: LABEL, run: save },
  ]
  if (folder) output.push({ key: "folder", label: "Open working folder", group: LABEL, ...folder })

  return (
    <VerbMenu
      // Clear returns focus to the prompt during selection, before the menu closes.
      modal={false}
      side={short ? "left" : undefined}
      contentClassName="w-60"
      trigger={
        <Button variant="ghost" size="icon-sm" aria-label={LABEL} disabled={disabled}>
          <MoreHorizontal className="size-4" />
        </Button>
      }
      groups={[
        output,
        ...(launchers ? [launchers] : []),
        [
          { key: "shortcuts", label: "Keyboard shortcuts", run: shortcuts },
          { key: "clear", label: "Clear screen", run: clear },
        ],
      ]}
    />
  )
}
