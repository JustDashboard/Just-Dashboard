import { cn } from "@/lib/utils"

/**
 * The server's own words behind a failed read or notice. Callers decide which
 * text is safe and useful to show. Keep each disclosure independent and a
 * long transcript scrollable without taking the retry action with it.
 */
export function ServerEvidence({
  raw,
  summary = "What the server said",
  className,
  "data-slot": slot = "server-evidence",
}: {
  raw: string
  summary?: string
  className?: string
  "data-slot"?: string
}) {
  return (
    <details data-slot={slot} className={cn("min-w-0", className)}>
      <summary className="min-h-6 cursor-pointer rounded-sm text-muted-foreground focus-ring hover:text-foreground pointer-coarse:min-h-11 pointer-coarse:py-3">
        {summary}
      </summary>
      <pre
        role="group"
        aria-label={summary}
        tabIndex={0}
        className="mt-1 max-h-[min(16rem,40svh)] overflow-auto rounded-sm border border-hairline bg-surface-header/40 p-2 font-mono text-micro wrap-anywhere whitespace-pre-wrap focus-ring-inset"
      >
        {raw}
      </pre>
    </details>
  )
}
