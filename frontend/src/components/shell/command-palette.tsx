"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { useMemoryState } from "@/lib/view-state"
import { useAuth } from "@/hooks/use-auth"
import { navLocation } from "@/components/shell/nav"
import { PaletteModal } from "@/components/modal"
import { Input } from "@/components/ui/input"
import {
  recentDestinations,
  rememberDestination,
  type RecentDestination,
} from "@/components/command-search/model"

type SearchPanel = typeof import("@/components/command-search/palette").default

// Keep a failed first download inside the dialog. Closing and reopening it
// retries the import without replacing the page or any drafts beneath it.
function Palette(props: React.ComponentProps<SearchPanel>) {
  const [Panel, setPanel] = useState<SearchPanel>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let current = true
    import("@/components/command-search/palette").then(
      (module) => {
        if (current) setPanel(() => module.default)
      },
      () => {
        if (current) setFailed(true)
      },
    )
    return () => {
      current = false
    }
  }, [])
  if (Panel) return <Panel {...props} />
  return (
    <div data-command-search="">
      <Input
        aria-label="Search dashboard"
        placeholder="Search pages, domains, containers…"
        className="h-14 border-0 px-4 sm:h-14"
        value={props.query}
        onChange={(event) => props.setQuery(event.target.value)}
      />
      {failed && (
        <p role="alert" className="px-4 pb-4 text-body">
          Search could not load. Close and reopen it to try again.
        </p>
      )}
    </div>
  )
}

type PaletteValue = { open: () => void; close: () => void; toggle: () => void }
const PaletteContext = createContext<PaletteValue | null>(null)

function locationName(pathname: string, search: URLSearchParams): RecentDestination {
  const location = navLocation(pathname)
  const selection = ["site", "repo", "unit", "app"].map((key) => search.get(key)).find(Boolean)
  const title = selection ? selection.split("/").at(-1) || selection : location?.title || "Overview"
  return {
    href: `${pathname}${search.size ? `?${search}` : ""}`,
    title,
    detail: location?.parents.join(" · ") || location?.group,
  }
}

export function CommandPaletteProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const pathname = usePathname()
  const search = useSearchParams()
  const { status } = useAuth()
  const [history, setHistory] = useMemoryState<RecentDestination[]>(
    `command-search.${status?.user?.id}.recent`,
    [],
  )
  const pending = useRef<RecentDestination | null>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const captureFocus = useCallback(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && !active.closest("[data-command-search]")) {
      returnFocus.current = active
    }
  }, [])
  const href = `${pathname}${search.size ? `?${search}` : ""}`

  useEffect(() => {
    const destination =
      pending.current?.href === href
        ? pending.current
        : locationName(pathname, new URLSearchParams(search.toString()))
    pending.current = null
    setHistory((previous) => rememberDestination(previous, { ...destination, at: Date.now() }))
  }, [href, pathname, search, setHistory])

  const value = useMemo<PaletteValue>(
    () => ({
      open: () => {
        captureFocus()
        setQuery("")
        setOpen(true)
      },
      close: () => {
        setQuery("")
        setOpen(false)
      },
      toggle: () => {
        captureFocus()
        setQuery("")
        setOpen((o) => !o)
      },
    }),
    [captureFocus],
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "k" ||
        !(event.metaKey || event.ctrlKey)
      )
        return
      event.preventDefault()
      event.stopPropagation()
      if (event.repeat) return
      captureFocus()
      setQuery("")
      setOpen((o) => !o)
    }
    // The published launcher shortcut must reach us before Monaco's chord or a PTY keystroke.
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [captureFocus])

  return (
    <PaletteContext.Provider value={value}>
      {children}
      <PaletteModal
        className="flex min-h-0 flex-col lg:max-w-4xl"
        open={open}
        onOpenChange={(value) => {
          setQuery("")
          setOpen(value)
        }}
        onEscapeKeyDown={(event) => {
          if (query) {
            event.preventDefault()
            setQuery("")
          }
        }}
        onCloseAutoFocus={(event) => {
          // There is no Radix DialogTrigger for a global keyboard shortcut.
          event.preventDefault()
          if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
        }}
        label="Command palette"
        description="Search dashboard pages and resources. Use arrows to choose, Enter to open and Escape to close."
      >
        {open && (
          <Palette
            query={query}
            setQuery={setQuery}
            currentHref={href}
            recent={recentDestinations(history, href)}
            close={(restore = true) => {
              if (!restore) returnFocus.current = null
              setQuery("")
              setOpen(false)
            }}
            onNavigate={(destination) => {
              returnFocus.current = null
              pending.current = destination
            }}
          />
        )}
      </PaletteModal>
    </PaletteContext.Provider>
  )
}

export function useCommandPalette() {
  const ctx = useContext(PaletteContext)
  if (!ctx) throw new Error("useCommandPalette must be used inside CommandPaletteProvider")
  return ctx
}
