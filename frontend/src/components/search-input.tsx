"use client"

import { useCallback, useRef, useState } from "react"
import { heldForSearch, isComposingKey, keepFormUnsent } from "@/lib/keys"
import { cn } from "@/lib/utils"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Cross, MagnifyingGlass } from "@/components/icons"
import { useDeferredSearch } from "@/hooks/use-deferred-search"

/*
 * The box's own sizes, shared with its skeleton so the bone is the box: a
 * hand copy of the proxy's bone stood 8px short of the phone field it held
 * the place of, and the page moved when the field arrived.
 *
 * On a phone the page's filter is a field like any other, 44px at 16px, and
 * takes the first line of a wrapping toolbar to itself. From `sm` under a
 * mouse it is the 32px box it always was. The dense one is a pane's own
 * chrome at 28px, and under a finger it is the full box too: 28px with 12px
 * text was too small to press, and iOS zoomed the page when it took focus.
 */
const BOX = "w-full min-w-0 sm:w-72"
const BOX_PAGE = "max-sm:basis-full"
const FIELD_PAGE = "h-11 sm:h-8 pointer-coarse:h-11"
const FIELD_DENSE = "h-7 sm:h-7 pointer-coarse:h-11"

/**
 * The filter box, which appeared in six pages as the same three elements
 * assembled slightly differently each time — a different width, a different
 * icon offset, sometimes no icon at all. It is a capsule, which is how a box
 * that searches is told from a field that is filled in.
 *
 * A box that runs a scan per value takes `onApply`: its `value` is then the
 * value in force, the box keeps what is being typed, and applies it after a
 * pause (`debounceMs`), at once on Enter, and empty on Escape or the clear
 * button (`useDeferredSearch`). Without `onApply` it is a plain controlled
 * field, and `clearable` empties it through its own `onChange`.
 *
 * While an input method composes (a candidate list for Japanese, Chinese,
 * Korean), nothing is applied: the pause waits for the composition to end,
 * and the Enter and Escape that choose and dismiss a candidate are the input
 * method's, not the box's.
 *
 * Inside a form, Enter here does not send it, unless the form is the search
 * (`role="search"`).
 */
export function SearchInput({
  dense,
  trailing,
  onApply,
  debounceMs = 400,
  clearable,
  stopEscape,
  clearLabel = "Clear the search",
  className,
  containerClassName,
  ref,
  ...props
}: React.ComponentProps<typeof Input> & {
  /** Keep the name available while the operator is typing. */
  "aria-label": string
  /** The filter box inside a pane's own chrome, where 32px is too tall. */
  dense?: boolean
  /** Controls pinned inside the box — a regex toggle. */
  trailing?: React.ReactNode
  /** Applies the typed value after a pause; `value` is then the value in force. */
  onApply?: (value: string) => void
  debounceMs?: number
  /** Show a clear button. Use "button" when the page owns Escape. */
  clearable?: boolean | "button"
  /** Also clear the applied query on the button or Escape, independently of ordinary editing. */
  onClear?: () => void
  /**
   * Escape empties the box and goes no further, so the sheet or dialog
   * around it stays open. Escape on an empty box still closes it.
   */
  stopEscape?: boolean
  clearLabel?: string
  containerClassName?: string
}) {
  if (onApply) {
    return (
      <DeferredSearchInput
        {...props}
        ref={ref}
        dense={dense}
        trailing={trailing}
        onApply={onApply}
        debounceMs={debounceMs}
        clearable={clearable ?? true}
        stopEscape={stopEscape}
        clearLabel={clearLabel}
        className={className}
        containerClassName={containerClassName}
      />
    )
  }
  return (
    <SearchBox
      {...props}
      ref={ref}
      dense={dense}
      trailing={trailing}
      clearable={clearable}
      stopEscape={stopEscape}
      clearLabel={clearLabel}
      className={className}
      containerClassName={containerClassName}
    />
  )
}

type BoxProps = Omit<React.ComponentProps<typeof Input>, "onApply"> & {
  dense?: boolean
  trailing?: React.ReactNode
  clearable?: boolean | "button"
  stopEscape?: boolean
  clearLabel: string
  containerClassName?: string
  onClear?: () => void
  /** Empties a deferred draft. A controlled field clears through its own `onChange`. */
  clearDraft?: () => void
}

function DeferredSearchInput({
  value,
  onApply,
  debounceMs,
  onChange,
  onKeyDown,
  onCompositionStart,
  onCompositionEnd,
  ...props
}: BoxProps & { onApply: (value: string) => void; debounceMs: number }) {
  // The draft still follows the composition, so the box shows it; only the
  // applying waits, and starts its pause again when the word is chosen.
  const [composing, setComposing] = useState(false)
  const search = useDeferredSearch(String(value ?? ""), onApply, debounceMs, composing)
  return (
    <SearchBox
      {...props}
      value={search.draft}
      onChange={(event) => {
        onChange?.(event)
        search.setDraft(event.target.value)
      }}
      onCompositionStart={(event) => {
        onCompositionStart?.(event)
        setComposing(true)
      }}
      onCompositionEnd={(event) => {
        onCompositionEnd?.(event)
        setComposing(false)
        search.setDraft(event.currentTarget.value)
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (event.defaultPrevented || event.key !== "Enter") return
        if (!isComposingKey(event.nativeEvent)) search.apply()
      }}
      clearDraft={search.clear}
    />
  )
}

function SearchBox({
  dense,
  trailing,
  clearable,
  stopEscape,
  clearLabel,
  onClear,
  clearDraft,
  className,
  containerClassName,
  ref,
  onKeyDown,
  ...props
}: BoxProps) {
  const own = useRef<HTMLInputElement | null>(null)
  // One callback for the life of the caller's ref, so a callback ref is not
  // called with null and the node again on every render.
  const attach = useCallback(
    (node: HTMLInputElement | null) => {
      own.current = node
      if (typeof ref === "function") return ref(node)
      if (ref) ref.current = node
    },
    [ref],
  )
  const filled = String(props.value ?? "") !== ""
  const clear = () => {
    if (clearDraft) clearDraft()
    else if (own.current) emptyInput(own.current)
    onClear?.()
    own.current?.focus()
  }
  const editable = !props.disabled && !props.readOnly
  const showClear = clearable && filled && editable
  const clearOnEscape = clearable !== "button" && (clearable || !!clearDraft)
  const holdEscape = stopEscape && editable && clearOnEscape
  return (
    <div className={cn("relative flex items-center", BOX, !dense && BOX_PAGE, containerClassName)}>
      <MagnifyingGlass
        className={cn(
          "pointer-events-none absolute top-1/2 size-3.5 -translate-y-1/2 text-faint",
          dense ? "left-2.5 pointer-coarse:left-3" : "left-3",
        )}
      />
      <Input
        ref={attach}
        // A page's own filter, not one inside a pane's chrome, is what `/` focuses.
        data-page-search={dense ? undefined : ""}
        data-search-escape={holdEscape ? "" : undefined}
        className={cn(
          "rounded-full",
          dense ? `${FIELD_DENSE} pl-7.5 text-xs pointer-coarse:pl-8.5` : `${FIELD_PAGE} pl-8.5`,
          showClear && "pr-8 pointer-coarse:pr-11",
          showClear && !dense && "max-sm:pr-11",
          className,
        )}
        onKeyDown={(event) => {
          onKeyDown?.(event)
          keepFormUnsent(event, event.currentTarget.form)
          if (event.key !== "Escape") return
          if (event.defaultPrevented && !heldForSearch(event.nativeEvent)) return
          // Escape while composing dismisses the input method's candidates.
          if (isComposingKey(event.nativeEvent)) return
          if (editable && clearOnEscape && filled) {
            if (stopEscape) {
              event.preventDefault()
              event.stopPropagation()
            }
            clear()
          }
        }}
        {...props}
      />
      {(showClear || trailing) && (
        <div
          className={cn(
            "absolute right-1 flex items-center gap-0.5",
            showClear && "pointer-coarse:right-0",
            showClear && !dense && "max-sm:right-0",
          )}
        >
          {showClear && (
            <button
              type="button"
              aria-label={clearLabel}
              onClick={clear}
              className={cn(
                "hit-area flex size-6 items-center justify-center rounded-full text-muted-foreground focus-ring hover:text-foreground pointer-coarse:size-11",
                !dense && "max-sm:size-11",
              )}
            >
              <Cross className="size-3" />
            </button>
          )}
          {trailing}
        </div>
      )}
    </div>
  )
}

/**
 * Empties a controlled field the way typing would, so the caller's own
 * `onChange` hears it: React listens for the native input event, and a value
 * set through the element's prototype setter is one it has not seen yet.
 */
function emptyInput(input: HTMLInputElement) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
  setter?.call(input, "")
  input.dispatchEvent(new Event("input", { bubbles: true }))
}

/** The search box's place while its page loads, at the box's own size. */
export function SearchInputSkeleton({ dense, className }: { dense?: boolean; className?: string }) {
  return (
    <Skeleton
      aria-hidden
      className={cn("rounded-full", BOX, dense ? FIELD_DENSE : [BOX_PAGE, FIELD_PAGE], className)}
    />
  )
}
