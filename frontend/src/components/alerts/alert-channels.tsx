"use client"

import Link from "next/link"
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
  const missing = selected.some((id) => !channels.some((channel) => channel.id === id))
  return (
    <Field label="Tell" group>
      {missing && (
        <FormNote tone="warning">
          Some selected channels aren’t listed. Saving keeps them selected.
        </FormNote>
      )}
      {channels.length === 0 ? (
        <FormNote>
          {!missing &&
            "No notification channels yet — the rule reaches every channel you add later. "}
          <Link
            href="/deploy/notifications"
            className="text-foreground underline-offset-2 hover:underline"
          >
            Add a channel
          </Link>
        </FormNote>
      ) : (
        <div data-slot="alert-channels" className="space-y-1.5">
          <OptionList>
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
                onCheckedChange={(on) =>
                  onSelected(
                    on ? [...selected, channel.id] : selected.filter((id) => id !== channel.id),
                  )
                }
              />
            ))}
          </OptionList>
          {(selected.length === 0 || detail === "count") && (
            <FormNote className={detail === "service" ? "animate-rise" : undefined}>
              {selected.length === 0
                ? "None chosen: every enabled channel is told."
                : `${selected.length} chosen.`}
            </FormNote>
          )}
        </div>
      )}
    </Field>
  )
}
