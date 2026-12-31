"use client"

import { Dock, DockRow } from "@/components/dock-panel"
import { DesktopDevice } from "@/components/icons"
import { ProductGlyph } from "@/components/product-logo"
import { heldHref, type Held } from "@/components/remote-desktop/held-sessions"
import { ComputerMark } from "@/components/remote-desktop/marks"
import { StatusDot } from "@/components/status-dot"

/**
 * The sessions still connected while another page is up: each one as its
 * computer, how it is drawn and whether it is live, one press back to it and
 * one to end it. Without it a stream would play on unseen. It has the corner
 * first: the lowest dock in the bottom stack (`components/dock.tsx`).
 */
export function HeldSessionsDock({
  open,
  held,
  onRelease,
}: {
  open: boolean
  held: Held[]
  onRelease: (id: string) => void
}) {
  return (
    <Dock
      open={open}
      label="Remote sessions"
      icon={<DesktopDevice className="size-4" />}
      slot="held-sessions-dock"
      order={0}
    >
      {held.map((session) => {
        const name = session.name ?? "Remote session"
        return (
          <DockRow
            key={session.id}
            href={heldHref(session)}
            name={name}
            label={`Open ${name}`}
            mark={
              session.os ? (
                <ComputerMark os={session.os} size="sm" />
              ) : (
                <span className="size-9 rounded-xl bg-control" />
              )
            }
            status={
              <span className="flex min-w-0 items-center gap-1.5">
                <StatusDot
                  tone={session.live ? "running" : "stopped"}
                  live={session.live}
                  className="size-1.5"
                />
                {session.mode === "stream" && <ProductGlyph id="sunshine" />}
                <span className="line-clamp-2 wrap-anywhere">
                  {session.live
                    ? [
                        session.mode === "stream" ? "Streaming" : (session.drawn ?? "Connected"),
                        session.latency,
                        session.path,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "Not connected"}
                </span>
              </span>
            }
            close={{ label: `Disconnect ${name}`, run: () => onRelease(session.id) }}
          />
        )
      })}
    </Dock>
  )
}
