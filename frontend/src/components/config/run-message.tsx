import { Information } from "@/components/icons"
import { cn } from "@/lib/utils"

export function RunNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="min-w-0 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
      <Information aria-hidden className="message-mark" />
      {children}
    </p>
  )
}

/** The runner's own sentence about an outcome, coloured by it — text, not a box. */
export function RunDetail({
  tone,
  children,
}: {
  tone: "warning" | "danger"
  children: React.ReactNode
}) {
  return (
    <p
      className={cn(
        "font-mono text-hint leading-relaxed wrap-anywhere whitespace-pre-wrap",
        tone === "danger" ? "text-destructive" : "text-warning",
      )}
    >
      {children}
    </p>
  )
}
