import { CheckCircle, CrossCircle, LoaderCircle, Warning } from "@/components/icons"
import type { Tone } from "@/components/tone"

// A failure always has the same shape, even when a caller supplies a
// product icon for the ordinary case. Colour alone cannot tell the three apart.
const marks = {
  success: [CheckCircle, "text-success"],
  warning: [Warning, "text-warning"],
  danger: [CrossCircle, "text-destructive"],
  loading: [LoaderCircle, "animate-spin text-muted-foreground"],
} as const

/** Part of the first line. The rest of the message gets the whole width. */
export function MessageMark({
  tone,
  icon,
}: {
  tone: Tone | "loading"
  icon?: React.ComponentType<{ className?: string }>
}) {
  const [Icon, ink] = tone === "default" ? ([icon, "text-muted-foreground"] as const) : marks[tone]
  return Icon ? <Icon aria-hidden className={`message-mark ${ink}`} /> : null
}
