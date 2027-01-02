"use client"

import { useState } from "react"
import Link from "@/components/link"
import { useRouter } from "next/navigation"
import { FolderOpen, Plus, Rocket, type Icon } from "@/components/icons"
import { post } from "@/lib/api"
import type { Board } from "@/lib/board/boards"
import { plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { PickSurface } from "@/components/pick-surface"
import { Section } from "@/components/section"
import { ProductLogo } from "@/components/product-logo"
import { BorderBeam } from "@/components/ui/border-beam"
import { cn } from "@/lib/utils"

/** One way to start something, and what it would add to. */
export type Shortcut = {
  key: string
  label: string
  /** What there is already, as a count where one is known: data, not a caption. */
  detail?: string
  product?: string
  fallback?: Icon
  /** Whether pressing it makes something new or goes to what is there. */
  verb: "new" | "open"
} & ({ href: string } | { create: "drawing" })

/**
 * The four things a visit most often starts, as one run of buttons, each
 * carrying what is already there. It is the only block on the page made of
 * things you press, so it is the only one of capsules; every other block reads.
 *
 * New drawing makes the thing in place rather than sending the reader to a
 * list to press New there: an empty drawing is what the list's own New makes,
 * and the editor is where it gets its name.
 */
export function Shortcuts({ shortcuts }: { shortcuts: Shortcut[] }) {
  const router = useRouter()
  const [making, setMaking] = useState<string>()

  if (shortcuts.length === 0) return null

  async function create(kind: "drawing") {
    if (making) return
    setMaking(kind)
    try {
      const drawing = await post<Board>("/boards/", { name: "Untitled drawing" })
      router.push(`/excalidraw/${drawing.id}`)
    } catch (cause) {
      notify.error("Could not create the drawing", cause)
      setMaking(undefined)
    }
  }

  return (
    <Section title="Shortcuts">
      {/* Measured against the content's own width, not the window's: the sidebar
          takes a different share at every breakpoint, and four across is right
          exactly when each one still holds its label on one line. Enlarged
          text can leave less than 16rem for the whole run on a phone. */}
      <div className="@container/shortcuts min-w-0">
        <div
          data-slot="shortcuts"
          className="grid grid-cols-2 gap-2 @max-3xs/shortcuts:grid-cols-1 @2xl:grid-cols-4 @2xl:gap-3"
        >
          {shortcuts.map((shortcut) => (
            <ShortcutCard
              key={shortcut.key}
              shortcut={shortcut}
              working={"create" in shortcut && making === shortcut.create}
              // A drawing being made is about to change the page, so nothing
              // else on this run can be taken until it has.
              idle={making !== undefined && !("create" in shortcut && making === shortcut.create)}
              onCreate={create}
            />
          ))}
        </div>
      </div>
    </Section>
  )
}

/**
 * Two short lines beside a mark, in a phone's half width and in a quarter of a
 * desktop's alike; only a wide run gives the mark and the label a step more.
 *
 * Not a `ProductCard`, which is a button you pick one of in a form. Three of
 * these go somewhere, so they are links the whole way across: a middle press or
 * a modified one opens a new tab, which a button pushing the route never could.
 * A plus marks creation where the label leaves room for it.
 */
function ShortcutCard({
  shortcut,
  working,
  idle,
  onCreate,
}: {
  shortcut: Shortcut
  working: boolean
  idle: boolean
  onCreate: (kind: "drawing") => void
}) {
  const face = (
    <>
      <ProductLogo
        id={shortcut.product}
        size="sm"
        fallback={shortcut.fallback}
        // The glyphs at the terminal mark's own weight: muted, as a tile's
        // fallback is, they read as the two that had not loaded yet.
        className="rounded-full text-foreground @4xl:size-10 [&>img]:@4xl:size-5.5 [&>svg]:size-4.5 [&>svg]:@4xl:size-5"
      />
      <span className="flex min-w-0 flex-1 flex-col @max-3xs/shortcuts:contents">
        {/* On the smallest phone the name steps down rather than being cut. */}
        <span className="text-body font-medium @3xs/shortcuts:truncate @3xs/shortcuts:@max-xs/shortcuts:text-xs @4xl:text-sm">
          {shortcut.label}
        </span>
        {/* Keep the count's place while it loads. With enlarged text it has
            the full width below the mark and name, as on a reading line. */}
        <span className="text-hint text-muted-foreground @max-3xs/shortcuts:col-span-full @3xs/shortcuts:truncate">
          {shortcut.detail ?? " "}
        </span>
      </span>
      {shortcut.verb === "new" && (
        <Plus
          aria-hidden
          className="hidden size-4 shrink-0 text-muted-foreground transition-colors group-hover/shortcut:text-foreground @md:block @2xl:hidden @4xl:block"
        />
      )}
      {working && (
        <span aria-hidden className="pointer-events-none absolute -inset-px rounded-inherit">
          <BorderBeam size={60} duration={4} />
        </span>
      )}
    </>
  )
  const shape = cn(
    "group/shortcut flex w-full min-w-0 items-center gap-2 rounded-inherit py-2.5 pr-2 pl-3 text-left focus-ring",
    "sm:gap-3 sm:pr-5 @max-xs/shortcuts:gap-x-1.5 @max-xs/shortcuts:px-1.5",
    "@max-3xs/shortcuts:grid @max-3xs/shortcuts:grid-cols-start-main @max-3xs/shortcuts:gap-y-0.5 @max-3xs/shortcuts:wrap-anywhere",
    "aria-disabled:pointer-events-none aria-disabled:opacity-50",
  )
  return (
    <PickSurface className="h-full rounded-full @max-3xs/shortcuts:rounded-choice">
      {"create" in shortcut ? (
        <button
          type="button"
          data-slot="shortcut"
          disabled={working}
          aria-disabled={idle || undefined}
          onClick={() => onCreate(shortcut.create)}
          className={shape}
        >
          {face}
        </button>
      ) : (
        <Link
          data-slot="shortcut"
          href={shortcut.href}
          aria-disabled={idle || undefined}
          onClick={idle ? (event) => event.preventDefault() : undefined}
          className={shape}
        >
          {face}
        </Link>
      )}
    </PickSurface>
  )
}

/** A count in a shortcut's line, or nothing while it is unknown. */
export function counted(n: number | undefined, singular: string, many?: string) {
  return n === undefined ? undefined : plural(n, singular, many)
}

export const SHORTCUT_GLYPH = {
  deploy: Rocket,
  files: FolderOpen,
} satisfies Record<string, Icon>
