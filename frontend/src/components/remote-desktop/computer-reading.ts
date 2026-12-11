import {
  defaultSessionMode,
  latency,
  protocolLabel,
  type RdComputerView,
  type Reachability,
} from "@/lib/remote-desktop"

/**
 * What a computer's card on the Remote Desktop page says in words, apart
 * from any drawing: its state in a word or two and the line under it, the
 * round trip and its path, the ways the card opens it, and where the
 * dashboard signs in.
 */

/**
 * The state as the card's own column says it. The protocol is on the line
 * beside it, so a port that does not answer is "Not answering" here and the
 * full sentence (`reach.label`, with the probe's reason) is the tooltip.
 */
export function stateWord(reach: Reachability) {
  return reach.kind === "closed" ? "Not answering" : reach.label
}

/** The tailnet's path in a lower-case word, for under a round trip. */
export function pathWord(computer: Pick<RdComputerView, "peer">) {
  if (!computer.peer) return "network"
  if (computer.peer.direct) return "direct"
  return computer.peer.relay ? `relay ${computer.peer.relay}` : "tailnet"
}

/** Seconds since `unix`, to the largest unit only: "11m", "3h", "4d". */
function span(unix: number, now: number) {
  const seconds = Math.max(0, Math.round(now / 1000 - unix))
  if (seconds < 60) return undefined
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/**
 * How long ago, to the largest unit only: a card is read for "minutes or
 * days", and a figure that counts seconds changes under the eye at every
 * poll.
 */
export function agoWord(unix: number, now = Date.now()) {
  const ago = span(unix, now)
  return ago ? `${ago} ago` : "just now"
}

/**
 * The line under the state: how long the session has run, when the
 * computer was last used, or, for one the tailnet calls offline, when the
 * tailnet last saw it, which is what says whether it is asleep or gone.
 */
export function stateDetail(
  computer: Pick<RdComputerView, "peer" | "lastSessionAt">,
  reach: Reachability,
  now = Date.now(),
) {
  if (reach.kind === "live" && computer.lastSessionAt)
    return `for ${span(computer.lastSessionAt, now) ?? "a moment"}`
  if (reach.kind === "offline" && computer.peer?.lastSeen)
    return `seen ${agoWord(computer.peer.lastSeen, now)}`
  return computer.lastSessionAt ? `used ${agoWord(computer.lastSessionAt, now)}` : "never used"
}

/**
 * The round trip and the path it took, while the computer answers: "43 ms"
 * over "direct". A computer that is off or not answering has none to say.
 */
export function roundTrip(computer: Pick<RdComputerView, "peer" | "reach">, reach: Reachability) {
  if (reach.kind === "offline" || reach.kind === "closed") return undefined
  const trip = latency(computer.reach.latencyMs)
  return trip ? { trip, path: pathWord(computer) } : undefined
}

/**
 * The ways the card opens the computer, the one a press takes first:
 * "Remote Desktop", or, paired with Sunshine, "Remote Desktop and Stream"
 * on a PC and "Stream and Screen Sharing" on a Mac, which opens in Stream.
 */
export function waysIn(computer: Pick<RdComputerView, "os" | "protocol" | "streamPaired">) {
  const server = protocolLabel(computer.protocol, computer.os)
  if (!computer.streamPaired) return server
  return defaultSessionMode(computer) === "stream" ? `Stream and ${server}` : `${server} and Stream`
}

/**
 * Where the dashboard signs in, the way a shell writes it: `wayy@office-pc:3389`.
 * Without a saved account it is the address alone.
 */
export function signInAddress(computer: Pick<RdComputerView, "username" | "host" | "port">) {
  const at = `${computer.host}:${computer.port}`
  return computer.username ? `${computer.username}@${at}` : at
}

/**
 * What a session to this computer will have to ask for, because nothing is
 * saved. A Mac signs in with one of its accounts as RDP does, so its name is
 * asked for too; plain VNC takes a password alone.
 */
export function signInGap(
  computer: Pick<RdComputerView, "username" | "hasPassword" | "protocol" | "os">,
) {
  const account = computer.protocol === "rdp" || computer.os === "macos"
  const gaps = [
    !computer.username && account ? "no account saved" : undefined,
    !computer.hasPassword ? "no password saved" : undefined,
  ].filter(Boolean)
  return gaps.length ? gaps.join(", ") : undefined
}
