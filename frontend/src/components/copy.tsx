"use client"

import { Check, Copy } from "@/components/icons"
import { IconAction, rowReveal } from "@/components/icon-action"
import { Button } from "@/components/ui/button"
import { MonoValue } from "@/components/wire/mono-value"
import { useCopy } from "@/hooks/use-copy"
import { cn } from "@/lib/utils"

/*
 * The copy controls. Each answers where it stands (`useCopy`),
 * which is what a value about to be pasted into a terminal wants: the reader's
 * eye stays on it. A bulk copy ("340 rows as SQL") calls `copyText` from
 * lib/clipboard and says in a toast what was copied; that is a different job
 * and stays there.
 *
 * A label is "Copy" and the thing, with no article: "Copy command", "Copy
 * fingerprint".
 */

/**
 * The word Copy on an outline button, which turns into Copied with a tick: a
 * command, a code or a URL a dialog hands the reader, where the button is the
 * next thing to press.
 */
export function CopyButton({
  text,
  label,
  size = "xs",
  className,
  onRefusalChange,
}: {
  text: string
  /** What the button copies, for a screen reader: "Copy command". */
  label: string
  size?: "xs" | "sm"
  className?: string
  onRefusalChange?: (message: string | null) => void
}) {
  const { copy, copied } = useCopy({ onRefusalChange })
  return (
    <Button
      type="button"
      size={size}
      variant="outline"
      onClick={() => void copy(text)}
      aria-label={label}
      className={className}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : "Copy"}
    </Button>
  )
}

/**
 * The value itself is the button. The full identifier stays in the name
 * even when the row only has room for a suffix or a short revision.
 */
export function CopyIdentifier({
  value,
  display = value,
  label = `Copy ${value}`,
  title,
  announce,
  reveal,
  framed,
  className,
}: {
  value: string
  /** A shorter reading, or a mark like a commit's that owns its feedback. */
  display?: string | ((copied: boolean) => React.ReactNode)
  label?: string
  title?: string
  /** Keep the toast when it says which value went to the clipboard. */
  announce?: string
  reveal?: boolean
  framed?: boolean
  className?: string
}) {
  const { copy, copied } = useCopy()
  const Icon = copied ? Check : Copy
  return (
    <button
      type="button"
      data-slot="copy-identifier"
      aria-label={copied ? `${label}, copied` : label}
      title={copied ? "Copied" : title}
      onClick={(event) => {
        event.stopPropagation()
        // Dragging out part of the value is a manual copy, including after
        // a refusal. A keyboard press still copies the whole identifier.
        const selection = window.getSelection()
        if (
          event.detail &&
          selection?.containsNode(event.currentTarget, true) &&
          !selection.isCollapsed
        )
          return
        void copy(value, announce)
      }}
      className={cn(
        "group relative font-id focus-ring select-text",
        framed
          ? "w-full rounded-md border border-transparent bg-surface-sunken p-2 text-left text-micro wrap-anywhere transition-colors hover:bg-muted pointer-coarse:min-h-[44px]"
          : // A drag has to start on the text, above the enlarged press box.
            "hit-area isolate inline-flex shrink-0 items-center gap-1 rounded-sm hover:text-foreground [&>span]:z-raised",
        className,
      )}
    >
      {typeof display === "function" ? (
        display(copied)
      ) : (
        <>
          <span className="relative">{display}</span>
          <Icon aria-hidden className={cn("size-3 shrink-0", reveal && !copied && rowReveal())} />
        </>
      )}
    </button>
  )
}

/** The copy icon as a row's or a value's action, whose icon becomes a tick once copied. */
export function CopyAction({
  text,
  label,
  reveal,
  className,
}: {
  text: string
  label: string
  /** Shown on the row's hover and focus, as `IconAction`'s `reveal`. */
  reveal?: boolean
  className?: string
}) {
  const { copy, copied } = useCopy()
  return (
    <IconAction
      label={copied ? "Copied" : label}
      reveal={reveal}
      onClick={() => void copy(text)}
      className={className}
    >
      {copied ? <Check /> : <Copy />}
    </IconAction>
  )
}

/**
 * A literal value with its copy action beside it: a fingerprint in mono, a
 * path or an address in the interface's face. An inline action stays beside its value even on a wide
 * screen. `framed` is the recessed ground a value stands on
 * when it is the block's subject rather than one fact of a list. `wrap` is
 * how a long value breaks: `all` for a command, a hash or a fingerprint, `anywhere` for
 * a name, a path or a URL, which break after a separator (`MonoValue`).
 */
export function CopyValue({
  value,
  label,
  framed,
  wrap = "all",
  className,
}: {
  value: string
  label: string
  framed?: boolean
  wrap?: "all" | "anywhere"
  className?: string
}) {
  return (
    <span
      className={cn(
        "flex min-w-0 gap-1",
        framed
          ? "items-start rounded-md border border-transparent bg-surface-sunken px-3 py-2"
          : "w-fit max-w-full items-center",
        className,
      )}
    >
      <code
        className={cn(
          "min-w-0 flex-1",
          // A path or an address is a name, in the interface's face and at
          // the size of the words beside it: the detail list's own, or body.
          wrap === "all"
            ? "font-mono text-hint wrap-anywhere"
            : "font-id text-body wrap-anywhere in-[dd]:text-[length:inherit] in-[dd]:leading-[inherit]",
        )}
      >
        {wrap === "anywhere" ? (
          <MonoValue value={value} />
        ) : /\s/.test(value) ? (
          // A command breaks at its spaces.
          value
        ) : (
          <MonoValue value={value} className="font-mono" />
        )}
      </code>
      <CopyAction
        text={value}
        label={label}
        className="-my-1 shrink-0 pointer-coarse:my-0 pointer-coarse:min-h-11"
      />
    </span>
  )
}
