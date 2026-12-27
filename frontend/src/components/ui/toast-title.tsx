import { Information } from "@/components/icons"
import { MessageMark } from "@/components/message-mark"

const tones = {
  success: "success",
  info: "default",
  warning: "warning",
  error: "danger",
  loading: "loading",
} as const

// Keep the mark in the first line so it scrolls with a long message.
export function toastTitle(kind: keyof typeof tones, title: string) {
  return (
    <>
      <MessageMark tone={tones[kind]} icon={Information} />
      {title}
    </>
  )
}
