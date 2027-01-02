"use client"

import Link from "@/components/link"
import { useCallback, useEffect, useId, useRef, useState } from "react"
import type * as Guac from "guacamole-common-js"
import {
  ArrowLeft,
  DesktopDevice,
  Fullscreen,
  FullscreenClose,
  Layers,
  Plus,
  RefreshClockwise,
  SettingsSliders,
  SidebarLeftClose,
  SidebarLeftOpen,
  SidebarRightClose,
  SidebarRightOpen,
} from "@/components/icons"
import { IconAction } from "@/components/icon-action"
import { Page } from "@/components/page"
import { ProductGlyph, ProductLogos } from "@/components/product-logo"
import { PaneHeader } from "@/components/panel"
import { Field } from "@/components/form"
import { PaneBar, paneShown, type PaneStop } from "@/components/phone-panes"
import { rowChosen } from "@/components/row-list"
import { SidePanel } from "@/components/side-panel"
import { WholeScreen } from "@/components/shell/whole-screen"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingPanel } from "@/components/loading"
import { Status, StatusDot } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { VerbMenu } from "@/components/verbs"
import { put, wsUrl } from "@/lib/api"
import { currentRow } from "@/lib/current-row"
import {
  combosFor,
  defaultSessionMode,
  settledMode,
  displaySize,
  latency,
  pathLabel,
  protocolLabel,
  reachability,
  REMOTE_DESKTOP_HREF,
  sessionHref,
  sessionProblem,
  streamStage,
  type ControlDensity,
  type ControlStats,
  type KeyCombo,
  type RdComputerView,
  type RdStream,
  type SessionMode,
  type StreamQuality,
  type StreamStats,
} from "@/lib/remote-desktop"
import { meterTunnel } from "@/lib/remote-desktop-stats"
import { copyTextQuietly } from "@/lib/clipboard"
import { notify } from "@/lib/toast"
import { useViewState } from "@/lib/view-state"
import { cn } from "@/lib/utils"
import { ComputerMark, reachTone } from "@/components/remote-desktop/marks"
import { draftOf, inputOf } from "@/components/remote-desktop/computer-form"
import { useRemoteDesktop } from "@/components/remote-desktop/use-remote-desktop"
import { PinCard, StreamPane, useStream } from "@/components/remote-desktop/stream"
import {
  ControlSections,
  SessionPanel,
  StreamSections,
  type Transfer,
} from "@/components/remote-desktop/session-panel"
import type { HeldState } from "@/components/remote-desktop/held-sessions"
import { useColumnRoom } from "@/hooks/use-column-width"
import { useLatePart } from "@/hooks/use-late-part"
import { useBelow } from "@/lib/breakpoints"

type Phase =
  | { kind: "connecting" }
  | { kind: "sign-in"; fields: string[] }
  | { kind: "connected" }
  | { kind: "ended" }
  | { kind: "failed"; code: number; message: string }

/** How the session stands for the reader: its phase, or that Guacamole's client did not come. */
type Standing = Phase | { kind: "without-client" }

type GuacModule = typeof Guac

// guacamole-common-js is published as one default export, which its typings
// describe as named ones; this is the bridge between the two.
async function loadGuacamole(): Promise<GuacModule> {
  const mod = await import("guacamole-common-js")
  return (mod as unknown as { default?: GuacModule }).default ?? mod
}

/** What a phone shows one of (`phone-panes.tsx`). */
type SessionPane = "screen" | "tools" | "computers"

const SESSION_STOPS: PaneStop<SessionPane>[] = [
  { key: "screen", label: "Screen", icon: <DesktopDevice /> },
  { key: "tools", label: "Tools", icon: <SettingsSliders /> },
  { key: "computers", label: "Computers", icon: <Layers /> },
]

/** Guacamole.Client.State, which the typings leave as an enum the bundle does not export. */
const CONNECTED = 3
const DISCONNECTED = 5
const SCREEN_PANE = "@container/remote flex min-h-0 min-w-0 flex-1 flex-col"

/**
 * A computer opened without a mode named opens in its own: Stream for a Mac
 * paired with Sunshine, Control for everything else. It is decided on the
 * first reading only (`settledMode`).
 */
function useOwnMode(
  computer: RdComputerView | undefined,
  mode: SessionMode,
  chosen: boolean,
  onMode: (mode: SessionMode) => void,
) {
  const preferred = computer ? defaultSessionMode(computer) : undefined
  const settled = useRef(false)
  useEffect(() => {
    const next = settledMode({ chosen, settled: settled.current, preferred, mode })
    settled.current = next.settled
    if (next.to) onMode(next.to)
  }, [chosen, preferred, mode, onMode])
}

/** Keeps what was typed to sign in with the computer, which is saved whole. */
const saveSignIn = (computer: RdComputerView, typed: Record<string, string>) =>
  put(
    `/remote-desktop/computers/${computer.id}`,
    inputOf(
      {
        ...draftOf(computer),
        username: typed.username ?? computer.username,
        domain: typed.domain ?? computer.domain,
        password: typed.password ?? "",
      },
      true,
    ),
  )

/**
 * Guacamole's client, which comes with the first screen it draws and may not come. A session
 * without it was never connected, so one the reader has left is let go: no panel calls it open,
 * and it does not connect behind another page once the client can be had.
 */
function useGuacamole(wanted: boolean, visible: boolean, letGo: () => void) {
  const client = useLatePart(loadGuacamole, wanted)
  const over = client.failed && !visible
  useEffect(() => {
    if (over) letGo()
  }, [over, letGo])
  return client
}

/**
 * A computer's screen, live, in the page.
 *
 * Laid out as the terminal is: the computers down the left, the session in
 * the middle under a strip of its commands, and its tools — the clipboard,
 * files and the keys a browser keeps for itself — on the right. Unlike the
 * terminal it takes the shell's whole content area, edge to edge: the
 * page's measure and gutter were space taken from the screen, which is the
 * one thing here worth every pixel. It is the one workbench that does, and
 * `design-system.md` says so. On a phone the strip is the head of the page
 * and the three are one pane at a time under a bar that picks it, as the
 * terminal's are; the screen keeps its connection and its size while
 * another pane is up, because a frame that is not drawn has no size to
 * follow. The screen is drawn by Guacamole's own browser client from the
 * protocol the backend relays; the backend did the connection's handshake,
 * so the password never reached this page. The remote screen is asked to
 * be the size of the frame and follows it as the window changes, and the
 * pointer is the computer's own cursor drawn by the browser, so it moves
 * without waiting for the network.
 *
 * Keys go to the computer while the screen has focus; fullscreen also asks
 * the browser for the keyboard, so Alt+Tab and the Windows key reach the
 * computer instead of this one.
 *
 * Stream mode puts Sunshine's video in the screen's place, through the
 * bridge, and the Control session is closed while it is up. Pairing is
 * typed into Sunshine on the computer, usually through Control, so a PIN
 * that is waiting stays over the Control screen until Sunshine takes it.
 */
export function RemoteSession({
  id,
  mode,
  modeChosen,
  visible,
  onMode,
  onDisconnect,
  onState,
}: {
  id: string
  mode: SessionMode
  /** Whether the address or the reader chose the mode; unchosen, the computer's own default stands. */
  modeChosen: boolean
  /** A held session on another page stays connected and stops reading the computers. */
  visible: boolean
  onMode: (mode: SessionMode) => void
  onDisconnect: () => void
  /** What the shell shows of a session kept connected while another page is up. */
  onState: (state: HeldState) => void
}) {
  const overview = useRemoteDesktop(visible ? 15_000 : 0)
  const { data, error, refresh } = overview
  const computer = data?.computers.find((candidate) => candidate.id === id)
  useOwnMode(computer, mode, modeChosen, onMode)
  const { rowRef, width, rem, element: workspace } = useColumnRoom()
  const viewport = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const client = useRef<Guac.Client | null>(null)
  const guac = useRef<GuacModule | null>(null)
  const [phase, setPhase] = useState<Phase>({ kind: "connecting" })
  const [attempt, setAttempt] = useState(0)
  const [immersive, setImmersive] = useState(false)
  // Keep 25rem for the screen after the computers (15rem) and tools (20rem).
  // A larger font or a wider shell can take as much room as a smaller window.
  const phone = useBelow("lg")
  const narrow = useBelow("xl") || (width > 0 && width < 60 * rem)
  const railFits = !width || width >= 40 * rem
  const [pane, setPane] = useState<SessionPane>("screen")
  const [mobileTools, setMobileTools] = useState(false)
  const toolsTrigger = useRef<HTMLButtonElement>(null)
  const [playing, setPlaying] = useState(false)
  const [tools, setTools] = useViewState("remote-desktop.tools", true)
  const [rail, setRail] = useViewState("remote-desktop.rail", true)
  const showRail = rail && railFits
  const [remoteClip, setRemoteClip] = useState("")
  const [localClip, setLocalClip] = useState("")
  const [drive, setDrive] = useState(false)
  const [transfers, setTransfers] = useState<Transfer[]>([])
  const [quality, setQuality] = useViewState<StreamQuality>(
    "remote-desktop.stream-quality",
    "smooth",
  )
  const [streamAttempt, setStreamAttempt] = useState(0)
  // The screen's shape belongs to the computer, and is learned from its stream.
  // Not under `screen-shape`, where streams asked for at that shape, stretched
  // by Sunshine, left shapes that were never the screen's.
  const [screenShape, setScreenShape] = useViewState<number | null>(
    `remote-desktop.screen.${id}`,
    null,
  )
  const [pointer, setPointer] = useViewState("remote-desktop.stream-pointer", false)
  const [density, setDensity] = useViewState<ControlDensity>(
    "remote-desktop.control-density",
    "smooth",
  )
  const sharp = density === "sharp"
  const sharpRef = useRef(sharp)
  // Sends the screen's size again when the density changes, once a session is up.
  const refit = useRef<() => void>(() => {})
  const [controlStats, setControlStats] = useState<ControlStats>()
  const [streamStats, setStreamStats] = useState<StreamStats>()
  const toolsOpen = narrow ? mobileTools : tools
  const streamFrame = useRef<HTMLIFrameElement>(null)
  const streamPoll = useStream(id, visible && mode === "stream")
  const stream = streamPoll.data
  const pin = stream?.pairing ? stream.pin : undefined
  const known = computer !== undefined
  const control = mode === "control"
  const guacamole = useGuacamole(known && control, visible, onDisconnect)
  const G = guacamole.part
  const standing: Standing = guacamole.failed ? { kind: "without-client" } : phase
  const live = control ? phase.kind === "connected" : playing
  const latencyMs = control ? computer?.reach.latencyMs : stream?.sunshine.latencyMs
  const drawn = computer
    ? control
      ? protocolLabel(computer.protocol, computer.os)
      : "Stream"
    : undefined
  const name = computer?.name
  const os = computer?.os
  const path = pathLabel(computer?.peer)
  useEffect(() => {
    if (name && os && drawn) onState({ name, os, live, drawn, latency: latency(latencyMs), path })
  }, [name, os, live, drawn, latencyMs, path, onState])

  useEffect(() => {
    sharpRef.current = sharp
    refit.current()
  }, [sharp])

  const track = useCallback((key: string, change: Partial<Transfer>) => {
    setTransfers((held) =>
      held.map((transfer) => (transfer.key === key ? { ...transfer, ...change } : transfer)),
    )
  }, [])

  useEffect(() => {
    const frame = viewport.current
    const holder = stage.current
    if (!known || !control || !G || !frame || !holder) return
    guac.current = G
    const size = displaySize(
      frame.clientWidth,
      frame.clientHeight,
      window.devicePixelRatio,
      sharpRef.current,
    )
    const tunnel = new G.WebSocketTunnel(wsUrl(`/remote-desktop/computers/${id}/session`))
    const session = new G.Client(tunnel)
    client.current = session
    // Read after the client has taken the tunnel, so its handlers are the
    // ones wrapped.
    const meter = meterTunnel(tunnel)
    const meterTimer = window.setInterval(() => setControlStats(meter.read()), 1000)
    const display = session.getDisplay()
    const node = display.getElement()
    holder.appendChild(node)

    const fit = () => {
      const width = display.getWidth()
      const height = display.getHeight()
      if (!width || !height || !frame.clientWidth) return
      display.scale(Math.min(frame.clientWidth / width, frame.clientHeight / height))
    }
    display.onresize = fit

    const mouse = new G.Mouse(node)
    const touch = new G.Mouse.Touchscreen(node)
    const pointer = (event: Guac.Mouse.Event) => session.sendMouseState(event.state, true)
    mouse.onEach(["mousedown", "mousemove", "mouseup"], pointer as never)
    touch.onEach(["mousedown", "mousemove", "mouseup"], pointer as never)
    // The computer's own cursor, drawn by the browser: it moves at the
    // pointer's speed rather than the network's.
    display.oncursor = (canvas, x, y) => display.showCursor(!mouse.setCursor(canvas, x, y))

    const keyboard = new G.Keyboard(frame)
    keyboard.onkeydown = (keysym) => {
      session.sendKeyEvent(1, keysym)
    }
    keyboard.onkeyup = (keysym) => session.sendKeyEvent(0, keysym)

    // libvncclient crashes on a size update that arrives while it is still
    // signing in, and Apple's sign-in is slow enough for the first resize
    // to land in it: the screen's size follows the frame only once it is up.
    let connected = false
    const followFrame = () => {
      // A session held while another page is up has no frame to follow;
      // the computer keeps the size it had until the session is shown.
      if (!connected || !frame.clientWidth || !frame.clientHeight) return
      const next = displaySize(
        frame.clientWidth,
        frame.clientHeight,
        window.devicePixelRatio,
        sharpRef.current,
      )
      session.sendSize(next.width, next.height)
      fit()
    }
    refit.current = followFrame

    session.onstatechange = (state) => {
      if (state === CONNECTED) {
        connected = true
        followFrame()
        setPhase({ kind: "connected" })
        // A connection can finish after the reader moved to a different pane.
        if (frame.clientWidth && frame.clientHeight && !document.querySelector('[role="dialog"]'))
          frame.focus()
        fit()
      }
      if (state === DISCONNECTED) {
        connected = false
        setControlStats(undefined)
        setPhase((held) => (held.kind === "failed" ? held : { kind: "ended" }))
      }
    }
    // A Mac signs in with its account, and a computer asks for what the
    // dashboard does not hold: the page asks in its place and answers. The
    // tunnel reuses the array it hands over, so the names are copied out.
    session.onrequired = (fields) => setPhase({ kind: "sign-in", fields: [...fields] })
    session.onerror = (status) =>
      setPhase({ kind: "failed", code: status.code, message: status.message ?? "" })
    session.onclipboard = (stream, mimetype) => {
      if (!mimetype.startsWith("text/")) return
      const reader = new G.StringReader(stream)
      let text = ""
      reader.ontext = (chunk) => (text += chunk)
      reader.onend = () => {
        setRemoteClip(text)
        void copyTextQuietly(text)
      }
    }
    session.onfilesystem = () => setDrive(true)
    // A file the computer drops into the drive's Download folder arrives
    // here as a stream, and is saved the way any download is.
    session.onfile = (stream, mimetype, filename) => {
      const key = `down:${filename}:${Date.now()}`
      setTransfers((held) => [
        { key, name: filename, size: 0, sent: 0, direction: "down", state: "moving" },
        ...held,
      ])
      const reader = new G.BlobReader(stream, mimetype)
      reader.onprogress = (length) => track(key, { sent: length })
      reader.onend = () => {
        const blob = reader.getBlob()
        const url = URL.createObjectURL(blob)
        const link = document.createElement("a")
        link.href = url
        link.download = filename
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 30_000)
        track(key, { state: "done", size: blob.size, sent: blob.size })
      }
      stream.sendAck("Ready", G.Status.Code.SUCCESS)
    }

    const observer = new ResizeObserver(() => {
      if (!connected) return
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(followFrame, 250)
    })
    let resizeTimer = 0
    observer.observe(frame)

    session.connect(
      new URLSearchParams({
        width: String(size.width),
        height: String(size.height),
        dpi: String(size.dpi),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }).toString(),
    )

    return () => {
      observer.disconnect()
      window.clearTimeout(resizeTimer)
      window.clearInterval(meterTimer)
      refit.current = () => {}
      setControlStats(undefined)
      keyboard.onkeydown = null
      keyboard.onkeyup = null
      keyboard.reset()
      session.onstatechange = null
      session.onerror = null
      session.disconnect()
      node.remove()
      client.current = null
    }
  }, [id, known, control, G, attempt, track])

  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setImmersive(false)
    }
    document.addEventListener("fullscreenchange", onChange)
    return () => document.removeEventListener("fullscreenchange", onChange)
  }, [])

  const toggleImmersive = async () => {
    const keyboard = (
      navigator as Navigator & { keyboard?: { lock?: () => Promise<void>; unlock?: () => void } }
    ).keyboard
    if (document.fullscreenElement) {
      keyboard?.unlock?.()
      await document.exitFullscreen()
      return
    }
    await workspace.current?.requestFullscreen?.()
    setImmersive(true)
    // In fullscreen a browser will hand over the keys it otherwise keeps,
    // so Alt+Tab and the Windows key switch windows on the computer.
    await keyboard?.lock?.().catch(() => {})
    if (control) {
      viewport.current?.focus()
      return
    }
    // The stream takes keys in its own page, on its input element.
    const frame = streamFrame.current
    frame?.focus()
    frame?.contentDocument?.getElementById("input")?.focus()
  }

  const switchMode = (next: SessionMode) => {
    // The other way of drawing the screen is picked to be looked at.
    setMobileTools(false)
    setPane("screen")
    if (next === mode) return
    setPlaying(false)
    // The Control session is closed in Stream and opened afresh on the way back.
    if (next === "control") setPhase({ kind: "connecting" })
    onMode(next)
  }

  const signIn = async (values: Record<string, string>, remember: boolean) => {
    const session = client.current
    const G = guac.current
    if (!session || !G || !computer) return
    for (const [name, value] of Object.entries(values)) {
      const writer = new G.StringWriter(session.createArgumentValueStream("text/plain", name))
      writer.sendText(value)
      writer.sendEnd()
    }
    setPhase({ kind: "connecting" })
    if (!remember) return
    try {
      await saveSignIn(await currentRow(overview, (now) => now.computers)(computer), values)
      refresh()
    } catch (err) {
      notify.error(`Could not save the sign-in for ${computer.name}`, err)
    }
  }

  const send = (combo: KeyCombo) => {
    const session = client.current
    if (!session) return
    for (const key of combo.keys) session.sendKeyEvent(1, key)
    for (const key of [...combo.keys].reverse()) session.sendKeyEvent(0, key)
    viewport.current?.focus()
  }

  const paste = () => {
    const session = client.current
    const G = guac.current
    if (!session || !G || localClip === "") return
    const writer = new G.StringWriter(session.createClipboardStream("text/plain"))
    writer.sendText(localClip)
    writer.sendEnd()
    notify.success(`Sent to ${computer?.name ?? "the computer"}'s clipboard`)
    viewport.current?.focus()
  }

  const upload = (files: FileList | File[]) => {
    const session = client.current
    const G = guac.current
    if (!session || !G) return
    for (const file of Array.from(files)) {
      const key = `up:${file.name}:${Date.now()}`
      setTransfers((held) => [
        { key, name: file.name, size: file.size, sent: 0, direction: "up", state: "moving" },
        ...held,
      ])
      const writer = new G.BlobWriter(
        session.createFileStream(file.type || "application/octet-stream", file.name),
      )
      writer.onprogress = (_blob, offset) => track(key, { sent: offset })
      writer.oncomplete = () => {
        writer.sendEnd()
        track(key, { state: "done", sent: file.size })
      }
      writer.onerror = () => track(key, { state: "failed" })
      writer.sendBlob(file)
    }
  }

  // A browser starts its audio only after a press, and the session's sound
  // arrives before one: the first press on the screen lets it play.
  const wake = () => {
    const factory = (
      guac.current as unknown as {
        AudioContextFactory?: { getAudioContext(): AudioContext | null }
      }
    )?.AudioContextFactory
    void factory?.getAudioContext()?.resume()
  }

  if (!data) {
    return (
      <Page fill="workspace" className="p-6">
        {error ? <ErrorState error={error} onRetry={refresh} retryable /> : <LoadingPanel />}
      </Page>
    )
  }

  if (!computer) {
    return (
      <Page rise>
        <EmptyState
          mark={<ProductLogos ids={["windows", "apple", "linux"]} size="md" />}
          title="This computer is not in Remote Desktop"
          description="It may have been removed. The computers that are still there are on the Remote Desktop page."
          action={
            <Button size="sm" variant="outline" asChild>
              <Link href={REMOTE_DESKTOP_HREF}>Back to the computers</Link>
            </Button>
          }
        />
      </Page>
    )
  }

  const disconnect = (
    <Button size="sm" variant="outline" asChild>
      <Link href={REMOTE_DESKTOP_HREF} onClick={onDisconnect}>
        Disconnect
      </Link>
    </Button>
  )

  // Fullscreen is the screen and nothing else, whichever pane asked for it.
  const shown: SessionPane = immersive ? "screen" : pane

  // Around a screen whose shape is not the window's: the workspace's own
  // ground in the page, and black in fullscreen, where the window is the monitor.
  const screenGround = immersive ? "bg-black" : "bg-surface-sunken"

  const sessionPanel = computer ? (
    <SessionPanel
      computer={computer}
      mode={mode}
      docked={!narrow}
      latencyMs={live ? latencyMs : undefined}
      onMode={switchMode}
    >
      {control ? (
        <ControlSections
          computer={computer}
          connected={phase.kind === "connected"}
          density={density}
          onDensity={setDensity}
          stats={controlStats}
          remoteClip={remoteClip}
          localClip={localClip}
          onLocalClip={setLocalClip}
          onPaste={paste}
          drive={drive}
          transfers={transfers}
          onUpload={upload}
          onKeys={send}
          onFullscreen={() => void toggleImmersive()}
        />
      ) : (
        <StreamSections
          computer={computer}
          stream={stream}
          stats={streamStats}
          quality={quality}
          onQuality={setQuality}
          pointer={pointer}
          onPointer={setPointer}
          onFullscreen={() => void toggleImmersive()}
          onUnpaired={streamPoll.refresh}
        />
      )}
    </SessionPanel>
  ) : null

  // The session's own bar: over its screen beside the other columns, and over the
  // switcher where one pane is the whole page, so the name comes first on every pane.
  // Only enlarged type in a narrow pane moves the commands under the name.
  // A phone's strip is at most 44px: its commands and 4px between them and the edge.
  const strip = (
    <PaneHeader className="@container min-h-10 shrink-0 gap-1 py-0.5 max-sm:pt-1 max-sm:pb-0 @max-2xs/remote:compact-toolbar @max-2xs/remote:flex-wrap">
      {!immersive && railFits && (
        <IconAction
          label={rail ? "Hide the computers" : "Show the computers"}
          onClick={() => setRail((held) => !held)}
          className="max-lg:hidden"
        >
          {rail ? <SidebarLeftClose /> : <SidebarLeftOpen />}
        </IconAction>
      )}
      <IconAction
        asChild
        label="Back to the computers"
        className={cn("text-muted-foreground hover:text-foreground", showRail && "lg:hidden")}
      >
        <Link href={REMOTE_DESKTOP_HREF}>
          <ArrowLeft className="size-4" />
        </Link>
      </IconAction>
      {/* On a phone or in a narrow pane, stack the name and state so
          they can share the room left by the commands. */}
      <span className="flex min-w-0 flex-1 flex-col justify-center @max-2xs:basis-3/4 lg:@md/remote:contents">
        {computer && (
          <span className="flex min-w-0 items-center gap-2.5 px-1 lg:@md/remote:flex-1">
            <ComputerMark
              os={computer.os}
              size="sm"
              className="scale-75 max-lg:hidden @max-md/remote:hidden"
            />
            <span className="flex min-w-0 items-baseline gap-2">
              <span className="truncate text-body font-semibold">{computer.name}</span>
              <span className="hidden shrink-0 items-center gap-1 self-center text-hint text-muted-foreground @2xl:flex">
                {!control && <ProductGlyph id="sunshine" className="size-3" />}
                {drawn}
              </span>
            </span>
          </span>
        )}
        {!computer && <span className="flex-1" />}
        <span className="flex min-w-0 items-center gap-1 max-lg:-ml-1 @max-md/remote:-ml-1 max-lg:[&>*]:truncate @max-md/remote:[&>*]:truncate">
          {!control ? (
            <StreamStatus
              stream={stream}
              failed={!!streamPoll.error}
              playing={playing}
              stats={streamStats}
              path={path}
            />
          ) : (
            <ControlState
              phase={standing}
              latencyMs={computer?.reach.latencyMs}
              fps={controlStats?.clientFps}
              path={path}
            />
          )}
        </span>
      </span>
      {computer && control && phase.kind === "connected" && (
        <VerbMenu
          label="Send keys"
          trigger={
            // On a phone the keys are in the Tools pane, and the strip
            // keeps its room for the computer's name.
            <Button size="sm" variant="ghost" className="max-lg:hidden @max-md/remote:hidden">
              Keys
            </Button>
          }
          verbs={combosFor(computer.os).map((combo) => ({
            key: combo.key,
            label: combo.label,
            icon: Plus,
            run: () => send(combo),
          }))}
        />
      )}
      {!control && stream && streamStage(stream) === "ready" && (
        <IconAction label="Reload the stream" onClick={() => setStreamAttempt((n) => n + 1)}>
          <RefreshClockwise />
        </IconAction>
      )}
      {/* A phone's bar has a stop for the tools. */}
      <IconAction
        ref={toolsTrigger}
        label={toolsOpen ? "Hide the session tools" : "Show the session tools"}
        onClick={() => (narrow ? setMobileTools((held) => !held) : setTools((held) => !held))}
        className="max-lg:hidden"
      >
        {toolsOpen ? <SidebarRightClose /> : <SidebarRightOpen />}
      </IconAction>
      <IconAction
        label={
          immersive
            ? "Leave fullscreen"
            : `Fullscreen, with every key going to ${computer?.name ?? "the computer"}`
        }
        onClick={() => void toggleImmersive()}
      >
        {immersive ? <FullscreenClose /> : <Fullscreen />}
      </IconAction>
      {disconnect}
    </PaneHeader>
  )

  return (
    <Page fill="workspace">
      {/* Only the session showing its own Back can take the phone's tabs away. */}
      {visible && <WholeScreen />}
      <h1 className="sr-only">Remote Desktop: {computer.name}</h1>
      <div
        ref={rowRef}
        data-slot="remote-workspace"
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card",
          immersive && "fixed inset-0 z-immersive bg-background",
        )}
      >
        {phone && <div className="@container/remote shrink-0">{strip}</div>}
        <div className="flex min-h-0 min-w-0 flex-1">
          {!immersive && data && (showRail || phone) && (
            <Rail
              computers={data.computers}
              current={id}
              className={cn(paneShown(shown === "computers"), !showRail && "lg:hidden")}
            />
          )}

          <div
            data-slot="remote-screen-pane"
            className={cn(SCREEN_PANE, paneShown(shown === "screen"))}
          >
            {!phone && strip}

            {!control && computer ? (
              <div className={cn("relative min-h-0 flex-1", screenGround)}>
                <StreamPane
                  computer={computer}
                  stream={stream}
                  readyStream={streamPoll.readyStream}
                  error={streamPoll.error}
                  onPlayback={setPlaying}
                  onStats={setStreamStats}
                  quality={quality}
                  shape={screenShape ?? undefined}
                  onShape={setScreenShape}
                  attempt={streamAttempt}
                  pointer={pointer}
                  onFrame={(node) => {
                    streamFrame.current = node
                  }}
                  onRefresh={streamPoll.refresh}
                  onControl={() => switchMode("control")}
                />
              </div>
            ) : (
              <div
                className={cn("relative min-h-0 flex-1", screenGround)}
                onDragOver={(event) => {
                  if (drive) event.preventDefault()
                }}
                onDrop={(event) => {
                  if (!drive) return
                  event.preventDefault()
                  upload(event.dataTransfer.files)
                }}
              >
                <div
                  ref={viewport}
                  tabIndex={0}
                  role="application"
                  aria-label={computer ? `The screen of ${computer.name}` : "The remote screen"}
                  onPointerDown={() => {
                    wake()
                    viewport.current?.focus()
                  }}
                  className={cn(
                    // eslint-disable-next-line design-system/tokens -- the screen takes every key while in use; a ring would frame the whole session
                    "absolute inset-0 flex items-center justify-center overflow-hidden outline-none",
                    phase.kind !== "connected" && "invisible",
                  )}
                >
                  <div ref={stage} data-slot="remote-screen" className="relative" />
                </div>
                {computer && pin && (
                  <PinCard computer={computer} pin={pin} onStream={() => switchMode("stream")} />
                )}
                {computer && standing.kind !== "connected" && (
                  <ControlStatus
                    computer={computer}
                    phase={standing}
                    onSignIn={signIn}
                    onRetry={() => {
                      guacamole.again()
                      setPhase({ kind: "connecting" })
                      setAttempt((held) => held + 1)
                      refresh()
                    }}
                  />
                )}
              </div>
            )}
          </div>

          {!immersive &&
            computer &&
            (phone ? (
              // Kept drawn while it is put away, so text typed for the
              // computer's clipboard is still there after a look at the screen.
              <div className={cn("flex min-h-0 min-w-0 flex-1", paneShown(shown === "tools"))}>
                {sessionPanel}
              </div>
            ) : narrow ? (
              <SidePanel
                open={mobileTools}
                onOpenChange={setMobileTools}
                onCloseAutoFocus={(event) => {
                  event.preventDefault()
                  toolsTrigger.current?.focus({ preventScroll: true })
                }}
                title="Session tools"
                actions={disconnect}
                initialFocus="body"
                size="sm"
                bodyClassName="p-0"
              >
                {sessionPanel}
              </SidePanel>
            ) : tools ? (
              sessionPanel
            ) : null)}
        </div>
        {!immersive && computer && (
          <PaneBar label="Remote session" stops={SESSION_STOPS} active={pane} onPick={setPane} />
        )}
      </div>
    </Page>
  )
}

function ControlStatus({
  computer,
  phase,
  onSignIn,
  onRetry,
}: {
  computer: RdComputerView
  phase: Exclude<Standing, { kind: "connected" }>
  onSignIn: (values: Record<string, string>, remember: boolean) => void
  onRetry: () => void
}) {
  const unread = phase.kind === "without-client"
  const problem = unread
    ? {
        title: "The remote session could not be loaded",
        detail: `The code that draws its screen did not arrive. Nothing was sent to ${computer.name}.`,
      }
    : phase.kind === "failed"
      ? sessionProblem(phase.code, phase.message, computer)
      : undefined
  return (
    <div className="absolute inset-0 overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-md min-w-0 flex-col items-center justify-center gap-4 p-4 text-center wrap-anywhere">
        <ComputerMark os={computer.os} size="lg" reach={reachability(computer)} />
        {phase.kind === "sign-in" ? (
          <SignIn computer={computer} fields={phase.fields} onSubmit={onSignIn} />
        ) : phase.kind === "connecting" ? (
          <>
            <TextShimmer className="text-title font-semibold">{`Connecting to ${computer.name}…`}</TextShimmer>
            <p className="text-hint text-muted-foreground max-lg:hidden">
              Through guacd on this server, to {computer.host}:{computer.port}
            </p>
          </>
        ) : (
          <>
            <div className="space-y-1.5">
              <p className="text-title font-semibold">
                {problem ? problem.title : "The session ended"}
              </p>
              <p className="text-body text-muted-foreground">
                {problem
                  ? problem.detail
                  : `${computer.name} is still there; connect again whenever you need it.`}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button size="sm" onClick={onRetry}>
                <RefreshClockwise className="size-3.5" />
                {unread ? "Try again" : "Connect again"}
              </Button>
              <Button size="sm" variant="outline" asChild>
                <Link href={REMOTE_DESKTOP_HREF}>Back to the computers</Link>
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/** The computers, to move between without going back to the page. */
function Rail({
  computers,
  current,
  className,
}: {
  computers: RdComputerView[]
  current: string
  className?: string
}) {
  return (
    <nav
      aria-label="Computers"
      className={cn(
        "flex min-w-0 shrink-0 flex-col border-hairline max-lg:flex-1 lg:w-60 lg:border-r",
        className,
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 pr-1.5 pl-3 pointer-coarse:h-12">
        <Link
          href={REMOTE_DESKTOP_HREF}
          className="flex min-h-6 min-w-0 flex-1 items-center gap-2 rounded-sm text-body font-medium focus-ring pointer-coarse:min-h-11"
        >
          {/* Over one pane the session's bar has the way back. */}
          <ArrowLeft aria-hidden className="size-3.5 text-muted-foreground max-lg:hidden" />
          Computers
        </Link>
        <Button size="icon-sm" variant="ghost" asChild>
          <Link href={`${REMOTE_DESKTOP_HREF}/new`} aria-label="Add a computer">
            <Plus />
          </Link>
        </Button>
      </div>
      <ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto p-1.5">
        {computers.map((computer) => {
          const reach = reachability(computer)
          const active = computer.id === current
          return (
            <li key={computer.id}>
              <Link
                href={sessionHref(computer.id)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-w-0 items-center gap-2.5 rounded-lg py-2 pr-2.5 pl-3 text-body focus-ring-inset transition-colors hover:bg-row-hover pointer-coarse:min-h-11",
                  active && [rowChosen, "font-medium"],
                )}
              >
                <StatusDot
                  tone={reachTone(reach)}
                  live={reach.kind === "live"}
                  className="size-1.5"
                />
                <span className="min-w-0 flex-1 truncate">{computer.name}</span>
                <span className="numeric shrink-0 text-hint font-normal text-muted-foreground">
                  {reach.kind === "open" || reach.kind === "live"
                    ? latency(computer.reach.latencyMs)
                    : reach.kind === "offline"
                      ? "offline"
                      : "closed"}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

/** The frames a second and the tailnet's path, beside the header's status, when known. */
function SessionFigures({ fps, path }: { fps: number | undefined; path: string | undefined }) {
  const parts = [fps ? `${fps} fps` : undefined, path].filter(Boolean)
  if (parts.length === 0) return null
  return (
    <span
      data-slot="session-figures"
      className="numeric hidden shrink-0 px-1 text-hint text-muted-foreground @xl:inline"
    >
      {parts.join(" · ")}
    </span>
  )
}

/** How a controlled session stands, in the strip beside the computer's name. */
function ControlState({
  phase,
  latencyMs,
  fps,
  path,
}: {
  phase: Standing
  latencyMs: number | undefined
  fps: number | undefined
  path: string | undefined
}) {
  if (phase.kind === "connected")
    return (
      <>
        <Status tone="running" live label={latency(latencyMs) ?? "connected"} className="px-2" />
        <SessionFigures fps={fps && fps > 0 ? fps : undefined} path={path} />
      </>
    )
  if (phase.kind === "connecting")
    return <TextShimmer className="px-2 text-xs font-medium">connecting…</TextShimmer>
  if (phase.kind === "sign-in")
    return <Status tone="notice" label="waiting for a sign-in" className="px-2" />
  return (
    <Status
      tone={phase.kind === "ended" ? "stopped" : "warning"}
      label={phase.kind === "ended" ? "ended" : "not connected"}
      className="px-2"
    />
  )
}

function StreamStatus({
  stream,
  failed,
  playing,
  stats,
  path,
}: {
  stream: RdStream | undefined
  failed: boolean
  playing: boolean
  stats: StreamStats | undefined
  path: string | undefined
}) {
  if (playing)
    return (
      <>
        <Status tone="running" live label="streaming" className="px-2" />
        <SessionFigures fps={stats?.fps || undefined} path={path} />
      </>
    )
  if (!stream && failed) return <Status tone="warning" label="unavailable" className="px-2" />
  if (!stream) return <TextShimmer className="px-2 text-xs font-medium">reading…</TextShimmer>
  const stage = streamStage(stream)
  if (stage === "ready") return <Status tone="notice" label="ready to stream" className="px-2" />
  if (stage === "pin") return <Status tone="notice" label="waiting for the PIN" className="px-2" />
  return (
    <Status
      tone="warning"
      label={
        stage === "bridge"
          ? "bridge not running"
          : stage === "sunshine"
            ? stream.sunshine.error === "stuck"
              ? "Sunshine stuck"
              : "Sunshine not answering"
            : "not paired"
      }
      className="px-2"
    />
  )
}

const FIELD_ORDER = ["username", "domain", "password"]

/**
 * What the computer asked for, asked of the reader: a Mac signs in with its
 * account name and login password, and a PC without a saved password asks
 * for one. The answer goes to guacd on this connection and, unless the box is
 * cleared, is saved for the next one.
 */
function SignIn({
  computer,
  fields,
  onSubmit,
}: {
  computer: RdComputerView
  fields: string[]
  onSubmit: (values: Record<string, string>, remember: boolean) => void
}) {
  const id = useId()
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      fields.map((field) => [field, field === "username" ? computer.username : ""]),
    ),
  )
  const [remember, setRemember] = useState(true)
  const mac = computer.os === "macos"
  const label = (field: string) =>
    field === "username"
      ? mac
        ? "Mac account name"
        : "Username"
      : field === "password"
        ? mac
          ? "Mac login password"
          : "Password"
        : "Domain"
  const asked = FIELD_ORDER.filter((field) => fields.includes(field))
  return (
    <form
      className="flex w-full max-w-sm flex-col gap-3 text-left"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(values, remember)
      }}
    >
      <div className="space-y-1 text-center">
        <p className="text-title font-semibold">Sign in to {computer.name}</p>
        <p className="text-body text-muted-foreground">
          {mac
            ? "The Mac signs in with one of its accounts: the short account name and the password you log in with."
            : `${computer.name} asks for a sign-in the dashboard does not have saved.`}
        </p>
      </div>
      {asked.map((field, index) => (
        <Field key={field} label={label(field)} htmlFor={`${id}-${field}`}>
          <Input
            id={`${id}-${field}`}
            type={field === "password" ? "password" : "text"}
            autoFocus={index === 0}
            autoComplete={field === "password" ? "current-password" : "off"}
            spellCheck={false}
            value={values[field] ?? ""}
            onChange={(event) => setValues((held) => ({ ...held, [field]: event.target.value }))}
          />
        </Field>
      ))}
      <label className="flex items-center gap-2 text-hint text-muted-foreground">
        <Checkbox checked={remember} onCheckedChange={(on) => setRemember(on === true)} />
        Save for {computer.name}
      </label>
      <Button type="submit" className="self-end">
        Sign in
      </Button>
    </form>
  )
}
