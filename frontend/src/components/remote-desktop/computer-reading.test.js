import { describe, expect, test } from "bun:test"
import { reachability } from "@/lib/remote-desktop"
import {
  agoWord,
  pathWord,
  roundTrip,
  signInAddress,
  signInGap,
  stateDetail,
  stateWord,
  waysIn,
} from "./computer-reading"

const NOW = Date.UTC(2026, 10, 14, 12, 0, 0)
const at = (secondsAgo) => NOW / 1000 - secondsAgo

const computer = (extra = {}) => ({
  id: "0a",
  name: "office-pc",
  os: "windows",
  host: "office-pc",
  protocol: "rdp",
  port: 3389,
  username: "alex",
  hasPassword: true,
  live: 0,
  lastSessionAt: at(11 * 60 + 36),
  streamPaired: false,
  peer: { direct: true, relay: "", lastSeen: 0 },
  reach: { state: "open", latencyMs: 43.4, checkedAt: 0 },
  ...extra,
})

describe("a computer's card in words", () => {
  test("the state's line says when it was last used, and the round trip is its path's", () => {
    const pc = computer()
    expect(stateDetail(pc, reachability(pc), NOW)).toBe("used 11m ago")
    expect(roundTrip(pc, reachability(pc))).toEqual({ trip: "43 ms", path: "direct" })
  })

  test("a session says how long it has run", () => {
    const live = computer({ live: 1, lastSessionAt: at(25 * 60) })
    expect(stateDetail(live, reachability(live), NOW)).toBe("for 25m")
    const fresh = computer({ live: 1, lastSessionAt: at(10) })
    expect(stateDetail(fresh, reachability(fresh), NOW)).toBe("for a moment")
  })

  test("an offline computer says when the tailnet last saw it", () => {
    const off = computer({
      reach: { state: "offline", checkedAt: 0 },
      peer: { direct: false, relay: "", lastSeen: at(3 * 3600) },
    })
    expect(stateDetail(off, reachability(off), NOW)).toBe("seen 3h ago")
    const unseen = computer({ reach: { state: "offline", checkedAt: 0 }, peer: undefined })
    expect(stateDetail(unseen, reachability(unseen), NOW)).toBe("used 11m ago")
  })

  test("a relayed path names its relay, and a computer off the tailnet is on the network", () => {
    expect(pathWord(computer({ peer: { direct: false, relay: "fra" } }))).toBe("relay fra")
    expect(pathWord(computer({ peer: { direct: false, relay: "" } }))).toBe("tailnet")
    expect(pathWord(computer({ peer: undefined }))).toBe("network")
  })

  test("a computer that is off or not answering has no round trip to say", () => {
    const off = computer({
      reach: { state: "offline", checkedAt: 0 },
      lastSessionAt: 0,
      peer: undefined,
    })
    expect(stateDetail(off, reachability(off), NOW)).toBe("never used")
    expect(roundTrip(off, reachability(off))).toBeUndefined()
    const closed = computer({
      reach: { state: "closed", error: "refused", checkedAt: 0 },
      lastSessionAt: at(4 * 86_400),
    })
    expect(stateDetail(closed, reachability(closed), NOW)).toBe("used 4d ago")
    expect(roundTrip(closed, reachability(closed))).toBeUndefined()
  })

  test("the ways in name Stream once paired, first on a Mac, which opens in it", () => {
    expect(waysIn(computer())).toBe("Remote Desktop")
    expect(waysIn(computer({ streamPaired: true }))).toBe("Remote Desktop and Stream")
    const mac = { os: "macos", protocol: "vnc" }
    expect(waysIn(computer(mac))).toBe("Screen Sharing")
    expect(waysIn(computer({ ...mac, streamPaired: true }))).toBe("Stream and Screen Sharing")
    // A host the bridge was given and never paired with is not Stream yet.
    expect(waysIn(computer({ ...mac, streamHostId: 41 }))).toBe("Screen Sharing")
  })

  test("the time is said to its largest unit, so it does not tick at every poll", () => {
    expect(agoWord(at(20), NOW)).toBe("just now")
    expect(agoWord(at(59 * 60 + 59), NOW)).toBe("59m ago")
    expect(agoWord(at(3 * 3600 + 120), NOW)).toBe("3h ago")
    expect(agoWord(at(23 * 3600), NOW)).toBe("23h ago")
    expect(agoWord(at(24 * 3600), NOW)).toBe("1d ago")
    expect(agoWord(at(49 * 3600), NOW)).toBe("2d ago")
  })

  test("the state is a word or two, with the protocol left to the line beside it", () => {
    expect(stateWord(reachability(computer()))).toBe("Ready")
    expect(stateWord(reachability(computer({ live: 1 })))).toBe("In a session")
    expect(
      stateWord(reachability(computer({ reach: { state: "closed", error: "timeout" } }))),
    ).toBe("Not answering")
    expect(stateWord(reachability(computer({ reach: { state: "offline" } })))).toBe("Offline")
  })

  test("the sign-in is written as a shell writes it, and what is not saved is said", () => {
    expect(signInAddress(computer())).toBe("alex@office-pc:3389")
    expect(signInAddress(computer({ username: "", port: 5900 }))).toBe("office-pc:5900")
    expect(signInGap(computer())).toBeUndefined()
    expect(signInGap(computer({ username: "", hasPassword: false }))).toBe(
      "no account saved, no password saved",
    )
    // VNC signs in with a password alone; a Mac's Screen Sharing with an account.
    expect(signInGap(computer({ username: "", protocol: "vnc", os: "linux" }))).toBeUndefined()
    expect(signInGap(computer({ username: "", protocol: "vnc", os: "macos" }))).toBe(
      "no account saved",
    )
  })
})
