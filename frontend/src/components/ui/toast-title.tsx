import { CheckCircle, CrossCircle, Information, LoaderCircle, Warning } from "@/components/icons"

const marks = {
  success: [CheckCircle, "text-success"],
  info: [Information, "text-muted-foreground"],
  warning: [Warning, "text-warning"],
  error: [CrossCircle, "text-destructive"],
  loading: [LoaderCircle, "animate-spin text-muted-foreground"],
} as const

// Sonner's icon slot sits outside the scrollable message. Put the mark in
// the first line so it scrolls away with the title and never covers a reason.
export function toastTitle(kind: keyof typeof marks, title: string) {
  const [Icon, ink] = marks[kind]
  return (
    <>
      <Icon aria-hidden className={`message-mark ${ink}`} />
      {title}
    </>
  )
}
