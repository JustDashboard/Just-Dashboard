"use client"

import { useState } from "react"
import Link from "@/components/link"
import type { NotificationChannel } from "@/lib/types"
import { ChannelGlyph } from "@/components/deploy/vocabulary"
import { Field, FormNote, OptionList, OptionRow } from "@/components/form"

const CHANNEL_KIND: Record<NotificationChannel["kind"], string> = {
  discord: "Discord",
  slack: "Slack",
  telegram: "Telegram",
  email: "E-mail",
  webhook: "Webhook",
  ntfy: "ntfy",
  gotify: "Gotify",
  pushover: "Pushover",
  mattermost: "Mattermost",
  teams: "Microsoft Teams",
}

/**
 * All four editors choose channel IDs, including paused ones. Never rebuild
 * the selection from the visible list: a missing ID must not turn a targeted
 * rule into one that tells every enabled channel.
 */
export function AlertChannels({
  channels,
  selected,
  onSelected,
  detail,
}: {
  channels: NotificationChannel[]
  selected: number[]
  onSelected: (next: number[]) => void
  /** Name the service beside each address, or count the selection below the list. */
  detail: "service" | "count"
}) {
  // A channel can disappear between polls. Keep its switch after a press
  // so the keyboard stays on it and the change can be undone before saving.
  const [kept, setKept] = useState<number[]>([])
  const unavailable = [...new Set([...kept, ...selected])].filter(
    (id) => !channels.some((channel) => channel.id === id),
  )
  const missing = unavailable.filter((id) => selected.includes(id))
  const toggle = (id: number, on: boolean) =>
    onSelected(on ? [...selected, id] : selected.filter((held) => held !== id))

  return (
    <Field label="Tell" group>
      <div data-slot="alert-channels" className="space-y-1.5">
        {missing.length > 0 && (
          <FormNote tone="warning">
            Some selected channels aren’t listed. If they were removed, turn them off before saving.
            {missing.length === selected.length && " Choosing none tells every enabled channel."}
          </FormNote>
        )}
        {(channels.length > 0 || unavailable.length > 0) && (
          <OptionList>
            {unavailable.map((id) => (
              <OptionRow
                key={id}
                title={`Unavailable channel #${id}`}
                checked={selected.includes(id)}
                onCheckedChange={(on) => {
                  setKept(unavailable)
                  toggle(id, on)
                }}
              />
            ))}
            {channels.map((channel) => (
              <OptionRow
                key={channel.id}
                title={
                  <span className="inline-flex max-w-full min-w-0 items-center gap-2">
                    <ChannelGlyph channel={channel} />
                    <span className="min-w-0 wrap-anywhere">{channel.name}</span>
                  </span>
                }
                hint={
                  <>
                    {detail === "service" && `${CHANNEL_KIND[channel.kind]} · `}
                    {channel.target || channel.url}
                    {!channel.enabled && " · paused"}
                  </>
                }
                checked={selected.includes(channel.id)}
                onCheckedChange={(on) => toggle(channel.id, on)}
              />
            ))}
          </OptionList>
        )}
        {channels.length === 0 ? (
          <FormNote>
            {selected.length === 0 &&
              "No notification channels yet — the rule reaches every channel you add later. "}
            <Link
              href="/deploy/notifications"
              className="text-foreground underline-offset-2 hover:underline"
            >
              Add a channel
            </Link>
          </FormNote>
        ) : (
          (selected.length === 0 || detail === "count") && (
            <FormNote className={detail === "service" ? "animate-rise" : undefined}>
              {selected.length === 0
                ? "None chosen: every enabled channel is told."
                : `${selected.length} chosen.`}
            </FormNote>
          )
        )}
      </div>
    </Field>
  )
}
