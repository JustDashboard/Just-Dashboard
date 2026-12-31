"use client"

import Link from "@/components/link"
import { Sparkles } from "@/components/icons"
import { Switch } from "@/components/ui/switch"
import { AssistantMark } from "@/components/assistant/mark"
import { assistantProduct, useAssistantSettings } from "@/components/assistant/settings"

/**
 * The choice before there is anything to configure: "I do not want to bother with
 * the config." Pick a source and the assistant takes it from there, with Deploy the
 * one press left. With the assistant off, a word on how to have it.
 */
export function AssistSwitch({
  checked,
  onCheckedChange,
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const settings = useAssistantSettings(true)
  const view = settings.data
  if (!view) return null
  if (!view.configured || !view.tools) {
    return (
      <Link
        href="/assistant"
        className="inline-flex w-fit shrink-0 items-center gap-1.5 rounded-sm py-1 text-hint text-muted-foreground underline-offset-4 focus-ring hover:text-foreground hover:underline pointer-coarse:min-h-11"
      >
        <Sparkles aria-hidden className="size-3.5" />
        Set up the assistant
      </Link>
    )
  }
  return (
    <label
      data-slot="assist-switch"
      className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2.5 text-body font-medium"
    >
      <AssistantMark product={assistantProduct(view)} size="sm" />
      <span className="min-w-0 flex-1">Configure it with the assistant</span>
      <Switch
        aria-label="Configure it with the assistant"
        checked={checked}
        onCheckedChange={onCheckedChange}
      />
    </label>
  )
}
