"use client"

import { useRef, useState } from "react"
import { Clipboard, CloudUpload, Copy, Fullscreen } from "@/components/icons"
import {
  ChoiceCard,
  ChoiceCardHint,
  ChoiceCardTitle,
  ChoiceGrid,
  ChoiceMark,
} from "@/components/choice-card"
import { Detail, DetailList } from "@/components/detail-list"
import { IconAction } from "@/components/icon-action"
import { Explain } from "@/components/explain"
import { InGroup, PaneSection } from "@/components/panel"
import { KEYCAP } from "@/components/keycaps"
import { ProductGlyph } from "@/components/product-logo"
import { ComputerMark } from "@/components/remote-desktop/marks"
import { Notice } from "@/components/state"
import { StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { del } from "@/lib/api"
import { bytes } from "@/lib/format"
import {
  combosFor,
  latency,
  osLabel,
  osProduct,
  protocolLabel,
  STREAM_QUALITIES,
  type ControlDensity,
  type ControlStats,
  type KeyCombo,
  type RdComputerView,
  type RdStream,
  type SessionMode,
  type StreamQuality,
  type StreamStats,
} from "@/lib/remote-desktop"
import { notify } from "@/lib/toast"
import { copyText } from "@/lib/clipboard"
import { cn } from "@/lib/utils"

export type Transfer = {
  key: string
  name: string
  size: number
  sent: number
  direction: "up" | "down"
  state: "moving" | "done" | "failed"
}

// Keyboard Lock is Chrome's and Edge's; other browsers keep their own keys
// even in fullscreen.
const keyboardLock = Boolean(
  (navigator as Navigator & { keyboard?: { lock?: unknown } }).keyboard?.lock,
)

/** The active computer, its round trip, and the controls for the selected mode. */
export function SessionPanel({
  computer,
  mode,
  docked,
  latencyMs,
  onMode,
  children,
}: {
  computer: RdComputerView
  mode: SessionMode
  docked: boolean
  latencyMs?: number
  onMode: (mode: SessionMode) => void
  children: React.ReactNode
}) {
  return (
    <aside
      aria-label="Session"
      data-slot="session-panel"
      className={cn(
        "flex min-w-0 shrink-0 flex-col overflow-y-auto border-hairline",
        docked ? "w-80 border-l" : "w-full",
      )}
    >
      <div className="flex items-center gap-3 px-4 py-3.5">
        <ComputerMark os={computer.os} size="sm" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-title leading-tight font-semibold">{computer.name}</p>
          <p className="truncate text-hint text-muted-foreground">
            {osLabel(computer.os)} ·{" "}
            <span className="font-id">{computer.peer?.address || computer.host}</span>
          </p>
        </div>
        {latencyMs !== undefined && <RoundTrip ms={latencyMs} />}
      </div>

      {/* The workspace this stands on is the ground a group has, so a choice takes the step
          above it, as it does inside one. */}
      <InGroup>
        <ChoiceGrid
          mode="single"
          columns={2}
          label="How the screen is drawn"
          className="grid-cols-2 gap-2 px-4 pt-1 pb-3.5"
        >
          <ChoiceCard selected={mode === "control"} onClick={() => onMode("control")}>
            <span className="flex w-full items-center justify-between gap-2">
              <ProductGlyph id={osProduct(computer.os)} className="size-5" />
              {mode === "control" && <ChoiceMark />}
            </span>
            <ChoiceCardTitle>{protocolLabel(computer.protocol, computer.os)}</ChoiceCardTitle>
            <ChoiceCardHint>No extra app</ChoiceCardHint>
          </ChoiceCard>
          <ChoiceCard selected={mode === "stream"} onClick={() => onMode("stream")}>
            <span className="flex w-full items-center justify-between gap-2">
              <ProductGlyph id="sunshine" className="size-5" />
              {mode === "stream" && <ChoiceMark />}
            </span>
            <ChoiceCardTitle>Stream</ChoiceCardTitle>
            <ChoiceCardHint>Sunshine</ChoiceCardHint>
          </ChoiceCard>
        </ChoiceGrid>

        {mode === "control" && computer.os === "macos" && (
          <div data-slot="mac-control-note" className="flex flex-col gap-2.5 px-4 pb-3.5">
            <Notice tone="warning" title="Screen Sharing is slow outside Apple's app.">
              Use Stream for smoother video, or set the Mac to 1920 × 1080.
            </Notice>
            <Button
              size="xs"
              variant="outline"
              className="self-start"
              onClick={() => onMode("stream")}
            >
              <ProductGlyph id="sunshine" className="size-3" />
              {computer.streamPaired ? "Switch to Stream" : "Set up Stream"}
            </Button>
          </div>
        )}

        {children}
      </InGroup>
    </aside>
  )
}

/** A growing count should keep its last digits and leave the labels in place. */
function Readout({ items }: { items: { label: string; value: string }[] }) {
  return (
    <DetailList
      data-slot="session-readout"
      className="grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-y-1 wrap-anywhere"
    >
      {items.map(({ label, value }) => (
        <Detail key={label} label={label} className="numeric text-end">
          {value}
        </Detail>
      ))}
    </DetailList>
  )
}

/** The round trip, coloured by how it will feel: green is not felt, amber is, red is in the way. */
function RoundTrip({ ms }: { ms: number }) {
  const tone = ms < 60 ? "good" : ms < 120 ? "fair" : "slow"
  return (
    <span
      data-tone={tone}
      className={cn(
        "numeric flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-hint font-semibold",
        tone === "good" && "bg-wash-success text-success",
        tone === "fair" && "bg-wash-warning text-warning",
        tone === "slow" && "bg-wash-danger text-destructive",
      )}
    >
      <StatusDot
        tone={tone === "good" ? "running" : tone === "fair" ? "warning" : "danger"}
        live
        className="size-1.5"
      />
      {latency(ms)}
    </span>
  )
}

/** Like the Files inspector, each group belongs to the pane. */
export function PanelSection({
  title,
  aside,
  children,
}: {
  title: string
  aside?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <PaneSection title={title} aside={aside} level={2} className="flex flex-col gap-3 space-y-0">
      {children}
    </PaneSection>
  )
}

/** The server-to-computer leg is independent of this browser's transport. */
function connectionPath(computer: RdComputerView) {
  if (!computer.peer) return "the server network"
  if (computer.peer.direct) return "a direct Tailscale connection"
  if (computer.peer.relay) return `Tailscale relay ${computer.peer.relay}`
  return "Tailscale"
}

/**
 * Where the keys go, drawn as the keys themselves: with the screen focused a
 * page gets every key it can, and the system's own reach the computer only
 * in fullscreen, which the button opens with the keyboard locked.
 */
export function KeyboardSection({
  name,
  onFullscreen,
}: {
  name: string
  onFullscreen: () => void
}) {
  return (
    <PanelSection
      title="Keyboard"
      aside={
        keyboardLock && (
          <Button size="xs" variant="outline" onClick={onFullscreen}>
            <Fullscreen className="size-3" />
            Fullscreen
          </Button>
        )
      }
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {["Alt", "Tab", "⊞ Win", "Ctrl", "W"].map((key) => (
          <kbd key={key} className={cn(KEYCAP, "h-6 px-1.5 text-hint text-foreground")}>
            {key}
          </kbd>
        ))}
      </div>
      <p className="text-hint text-muted-foreground">
        {keyboardLock
          ? `Stay with this computer until fullscreen, which sends every key to ${name}. Hold Esc to leave.`
          : `This browser keeps these even in fullscreen; Chrome and Edge send them to ${name}.`}
      </p>
    </PanelSection>
  )
}

/** Stream's controls: its route, how sharp it is, the pointer, the keys and the pairing. */
export function StreamSections({
  computer,
  stream,
  stats,
  quality,
  onQuality,
  pointer,
  onPointer,
  onFullscreen,
  onUnpaired,
}: {
  computer: RdComputerView
  stream: RdStream | undefined
  stats: StreamStats | undefined
  quality: StreamQuality
  onQuality: (quality: StreamQuality) => void
  pointer: boolean
  onPointer: (pointer: boolean) => void
  onFullscreen: () => void
  onUnpaired: () => void
}) {
  const [busy, setBusy] = useState(false)
  const webrtc = stream?.transport === "webrtc"
  const unpair = async () => {
    setBusy(true)
    try {
      await del(`/remote-desktop/computers/${computer.id}/stream`)
      onUnpaired()
    } catch (err) {
      notify.error(`Could not unpair ${computer.name}`, err)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <PanelSection
        title="Route"
        aside={
          <span className="flex items-center gap-1.5 font-id text-hint text-muted-foreground">
            H.264
            <span
              className={cn(
                "rounded-sm px-1.5 py-0.5 font-sans text-micro font-semibold",
                webrtc ? "bg-wash-success text-success" : "bg-fill text-muted-foreground",
              )}
            >
              {webrtc ? "WebRTC" : "WebSocket"}
            </span>
          </span>
        }
      >
        <p className="text-hint wrap-anywhere text-muted-foreground">
          Moonlight on this server reaches Sunshine over {connectionPath(computer)}.{" "}
          {webrtc
            ? "This browser receives video over UDP."
            : "Open the dashboard over Tailscale for lower latency."}
        </p>
      </PanelSection>

      {stats && (
        <PanelSection title="Live">
          <Readout
            items={[
              { label: "frames a second", value: String(stats.fps) },
              {
                label: "arrival to screen",
                value: stats.delayMs === undefined ? "—" : `${stats.delayMs} ms`,
              },
              { label: "dropped", value: String(stats.dropped) },
            ]}
          />
          <p className="text-hint text-muted-foreground">
            Delay measures the time from arrival in this browser to display.
          </p>
        </PanelSection>
      )}

      <PanelSection title="Quality">
        <ChoiceGrid mode="single" label="Stream quality" columns={2} className="grid-cols-2 gap-2">
          {STREAM_QUALITIES.map((preset) => (
            <ChoiceCard
              key={preset.key}
              selected={preset.key === quality}
              aria-label={preset.label}
              onClick={() => onQuality(preset.key)}
              className="gap-0.5"
            >
              <span className="flex w-full items-center justify-between gap-2">
                <ChoiceCardTitle className="min-w-0">{preset.label}</ChoiceCardTitle>
                {preset.key === quality && <ChoiceMark />}
              </span>
              <ChoiceCardHint className="numeric">
                {preset.size} · {preset.fps} fps
              </ChoiceCardHint>
              <ChoiceCardHint className="numeric">{preset.bitrate / 1000} Mb/s</ChoiceCardHint>
            </ChoiceCard>
          ))}
        </ChoiceGrid>
      </PanelSection>

      <PanelSection title="Pointer">
        <label className="flex items-center justify-between gap-3">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-body">Show my pointer too</span>
            <span className="text-hint text-muted-foreground">
              {computer.name} draws its own, a round trip behind.
            </span>
          </span>
          <Switch
            checked={pointer}
            onCheckedChange={onPointer}
            aria-label="Show this computer's pointer too"
          />
        </label>
      </PanelSection>

      <KeyboardSection name={computer.name} onFullscreen={onFullscreen} />

      {stream?.hostId ? (
        <div className="flex items-center gap-2 px-4 py-3.5 text-hint">
          <StatusDot tone={stream.paired ? "running" : "warning"} className="size-1.5" />
          <span className="min-w-0 flex-1 truncate text-muted-foreground">
            {stream.paired ? "Paired with Sunshine" : "Not paired yet"}
          </span>
          <Button size="xs" variant="ghost" pending={busy} onClick={() => void unpair()}>
            Unpair
          </Button>
        </div>
      ) : null}
    </>
  )
}

/** Control's controls: its route, the clipboard both ways, files, and keys a browser keeps. */
export function ControlSections({
  computer,
  connected,
  density,
  onDensity,
  stats,
  remoteClip,
  localClip,
  onLocalClip,
  onPaste,
  drive,
  transfers,
  onUpload,
  onKeys,
  onFullscreen,
}: {
  computer: RdComputerView
  connected: boolean
  density: ControlDensity
  onDensity: (density: ControlDensity) => void
  stats: ControlStats | undefined
  remoteClip: string
  localClip: string
  onLocalClip: (text: string) => void
  onPaste: () => void
  drive: boolean
  transfers: Transfer[]
  onUpload: (files: FileList) => void
  onKeys: (combo: KeyCombo) => void
  onFullscreen: () => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <>
      <PanelSection
        title="Route"
        aside={
          <span className="font-id text-hint text-muted-foreground">
            {computer.protocol.toUpperCase()}
          </span>
        }
      >
        <p className="text-hint wrap-anywhere text-muted-foreground">
          guacd on this server connects over {connectionPath(computer)}.
          {computer.username && ` Account ${computer.username}`}
        </p>
      </PanelSection>

      {connected && stats && (
        <PanelSection title="Live">
          <Readout
            items={[
              { label: "drawn a second", value: String(stats.clientFps) },
              { label: "sent a second", value: String(stats.serverFps) },
              { label: "to draw one", value: `${stats.lagMs} ms` },
            ]}
          />
          <p className="text-hint text-muted-foreground">
            {stats.lagMs > 50
              ? "Drawing each frame takes over 50 ms on this device."
              : "If drawing is fast but few frames arrive, check the computer and connection."}
          </p>
        </PanelSection>
      )}

      {computer.protocol === "rdp" && (
        <PanelSection
          title="Picture"
          aside={
            <Explain label="What Sharp costs" align="end">
              Sharp uses the full display resolution. On a 2× display this sends four times as many
              pixels per frame.
            </Explain>
          }
        >
          <ChoiceGrid
            mode="single"
            label="Picture density"
            columns={2}
            className="grid-cols-2 gap-2"
          >
            <ChoiceCard
              selected={density === "smooth"}
              aria-label="Smooth"
              onClick={() => onDensity("smooth")}
            >
              <ChoiceCardTitle>Smooth</ChoiceCardTitle>
              <ChoiceCardHint>Standard resolution</ChoiceCardHint>
            </ChoiceCard>
            <ChoiceCard
              selected={density === "sharp"}
              aria-label="Sharp"
              onClick={() => onDensity("sharp")}
            >
              <ChoiceCardTitle>Sharp</ChoiceCardTitle>
              <ChoiceCardHint>Full resolution</ChoiceCardHint>
            </ChoiceCard>
          </ChoiceGrid>
        </PanelSection>
      )}

      <PanelSection title="Clipboard">
        <Textarea
          id="remote-clip"
          aria-label={`Text to paste on ${computer.name}`}
          rows={3}
          value={localClip}
          onChange={(event) => onLocalClip(event.target.value)}
          placeholder={`Text to paste on ${computer.name}`}
          className="resize-none text-body"
        />
        <Button
          size="sm"
          variant="outline"
          className="self-start"
          disabled={!connected || localClip === ""}
          onClick={onPaste}
        >
          <Clipboard className="size-3.5" />
          Send to {computer.name}
        </Button>
        {remoteClip && (
          <div className="flex min-w-0 items-start gap-2 rounded-lg border border-transparent bg-row-hover p-2.5">
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-micro font-semibold text-muted-foreground">
                Copied on {computer.name}
              </p>
              <p className="line-clamp-3 font-id text-hint break-words">{remoteClip}</p>
            </div>
            <IconAction
              label="Copy what the computer copied"
              // Said as copied only once the browser took it: over plain HTTP
              // on a LAN address there is no clipboard, and copyText says so.
              onClick={() => void copyText(remoteClip, "Copied")}
            >
              <Copy />
            </IconAction>
          </div>
        )}
      </PanelSection>

      {computer.protocol === "rdp" && (
        <PanelSection title="Files">
          <button
            type="button"
            disabled={!drive}
            onClick={() => picker.current?.click()}
            className="flex flex-col items-center gap-2 rounded-lg bg-fill px-3 py-4 text-center text-hint text-muted-foreground focus-ring transition-colors hover:bg-fill-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            <CloudUpload className="size-5" />
            {drive
              ? `Drop files on the screen, or choose them, for the Just Dashboard drive on ${computer.name}`
              : "Files can be sent once the session is open"}
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            className="hidden"
            onChange={(event) => {
              if (event.target.files) onUpload(event.target.files)
              event.target.value = ""
            }}
          />
          <p className="text-hint text-muted-foreground">
            A file put in the drive&apos;s Download folder arrives here.
          </p>
          {transfers.length > 0 && (
            <ul className="flex flex-col gap-1.5">
              {transfers.slice(0, 6).map((transfer) => (
                <li key={transfer.key} className="flex min-w-0 items-center gap-2 text-hint">
                  <StatusDot
                    tone={
                      transfer.state === "done"
                        ? "running"
                        : transfer.state === "failed"
                          ? "danger"
                          : "notice"
                    }
                    live={transfer.state === "moving"}
                    className="size-1.5"
                  />
                  <span className="min-w-0 flex-1 truncate">{transfer.name}</span>
                  <span className="numeric shrink-0 text-muted-foreground">
                    {transfer.state === "failed"
                      ? "failed"
                      : transfer.direction === "up"
                        ? `${bytes(transfer.sent)} of ${bytes(transfer.size)}`
                        : bytes(transfer.sent)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </PanelSection>
      )}

      <PanelSection title="Send keys">
        <div className="grid grid-cols-2 gap-1.5">
          {combosFor(computer.os).map((combo) => (
            <Button
              key={combo.key}
              size="sm"
              variant="outline"
              className="justify-start font-id text-hint"
              disabled={!connected}
              onClick={() => onKeys(combo)}
            >
              {combo.label}
            </Button>
          ))}
        </div>
      </PanelSection>

      <KeyboardSection name={computer.name} onFullscreen={onFullscreen} />
    </>
  )
}
