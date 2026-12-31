import { cn } from "@/lib/utils"
import type { SignalEffect, SignalSpec } from "@/components/procs/process-facts"
import { Button } from "@/components/ui/button"

/**
 * One signal a process or a service can be sent: its name, what sending it
 * does to this one, and the press. The sentence is what the reader decides
 * by, so it is said whole and the row grows to it. The list around it is a
 * `@container/signals`: at twice the text on a phone the press goes under.
 */
export function SignalRow({
  spec,
  effect,
  target,
  disabled,
  sending,
  onSend,
}: {
  spec: SignalSpec
  effect: SignalEffect
  /** What it is sent to, for the press's name. */
  target: string
  disabled: boolean
  sending?: boolean
  onSend: () => void
}) {
  return (
    <li className="flex min-h-14 min-w-0 items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-row-hover @max-sm/signals:items-start @max-3xs/signals:compact-toolbar @max-3xs/signals:flex-col">
      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-body font-medium">{spec.label}</span>
          <span className="shrink-0 font-id text-hint text-muted-foreground">{spec.signal}</span>
          <span
            className={cn(
              "text-hint font-medium",
              effect.tone === "success" && "text-success",
              effect.tone === "warning" && "text-warning",
              effect.tone === "danger" && "text-destructive",
              effect.tone === "muted" && "text-muted-foreground",
            )}
          >
            {effect.word}
          </span>
        </p>
        {/* What programs do with it, where this one handles it or cannot be
            asked: the word above says which, and a sentence on why it cannot
            would be the same one ten times. */}
        <p
          className="text-hint text-pretty wrap-anywhere text-muted-foreground"
          title={effect.sentence}
        >
          {effect.tone === "success" || effect.assumed ? spec.usual : effect.sentence}
        </p>
      </div>
      <Button
        size="xs"
        variant="outline"
        disabled={disabled}
        className={cn(spec.danger && "text-destructive")}
        aria-label={`Send ${spec.signal} to ${target}`}
        onClick={onSend}
      >
        {sending ? "Sending…" : "Send"}
      </Button>
    </li>
  )
}
