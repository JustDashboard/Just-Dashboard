import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { breakpointQuery } from "@/lib/breakpoints"
import { useIsPhone } from "@/hooks/use-mobile"
import type { HostInfo } from "@/lib/types"
import { ProductLogo } from "@/components/product-logo"
import { Servers, type Icon } from "@/components/icons"
import { Bone } from "@/components/bone"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { VerbMenu, type Verb } from "@/components/verbs"
import { FactLine, hasFacts } from "@/components/fact-line"
import { NAMES_PAGE } from "@/components/names-page"

const PLATFORM_NAME: Record<string, string> = {
  ubuntu: "Ubuntu",
  debian: "Debian",
  raspbian: "Raspberry Pi OS",
  fedora: "Fedora",
  arch: "Arch Linux",
  archarm: "Arch Linux ARM",
  alpine: "Alpine",
  centos: "CentOS",
  rocky: "Rocky Linux",
  almalinux: "AlmaLinux",
  linuxmint: "Linux Mint",
  opensuse: "openSUSE",
  "opensuse-leap": "openSUSE Leap",
  "opensuse-tumbleweed": "openSUSE Tumbleweed",
}

/** The distribution as its own name spells it: "Ubuntu 24.04", not "ubuntu 24.04". */
export function platformName(host: HostInfo) {
  const id = host.platform.toLowerCase()
  const name = PLATFORM_NAME[id] ?? (id ? id[0].toUpperCase() + id.slice(1) : host.os)
  return [name, host.platformVersion].filter(Boolean).join(" ")
}

type IdentityHeaderProps = {
  /** A `product-logo` id; nothing names the host when it is undefined. */
  mark?: string
  /** A picture that is no product — an account's own — in place of the tile. */
  logo?: React.ReactNode
  /** Use the section symbol when the product is unknown or its artwork fails. Defaults to a host. */
  fallback?: Icon
  /** What the thing is called. Left out only while `loading`, where a bone holds its place. */
  title?: React.ReactNode
  /**
   * The facts under the title. Written as `Fact`s they are drawn as a
   * `FactLine`, so no dot is left at the end of a wrapped line. Left out only
   * while `loading`.
   */
  facts?: React.ReactNode
  /** The right end of the line: the health verdict. */
  aside?: React.ReactNode
  /**
   * The thing's state, beside its title: a `Status` dot and its word. With
   * `state`, `command` or `menu` the line is laid out as a project's header.
   * While `loading`, `true` holds the state's place with a bone.
   */
  state?: React.ReactNode
  /**
   * The one brand-faced command at the far end, and anything that sits before
   * it (`IdentityVerbs` gives it). While `loading`, `true` holds its place.
   */
  command?: React.ReactNode
  /** The `⋯` menu after the command, holding the rest of the verbs. While `loading`, `true` holds its place. */
  menu?: React.ReactNode
  /**
   * In a project's layout, the command on a row of its own at the line's
   * foot wherever the line itself is narrower than 42rem, not only on a
   * phone (where it always has a row of its own). For a line beside a rail,
   * whose title is a name that must be read whole: sharing a narrow row, the
   * controls kept theirs and the name and its facts were left a column a
   * word wide.
   */
  foot?: boolean
  /**
   * In a project's layout, the facts one line at every width, as on a phone:
   * a fact the line has no room for is left off whole, from the end, rather
   * than wrapping the line onto a second row. For a line whose facts land at
   * different moments (an engine's version and driver after its list), where
   * a wrap that came with the last of them moved the page under the reader.
   * The facts are then written in the order they matter.
   */
  oneLine?: boolean
  /** The line's landmark name ("About api"): set, the line is a `section`. */
  label?: string
  /** The `data-slot`, for a page whose specs know its header by another name. */
  slot?: string
  /**
   * The line before its thing has been read: every part not given is a bone
   * in the box the words will take, so the page has its final shape while it
   * loads and nothing under the line moves when they land (D11). A title or a
   * mark that is already known is drawn as itself.
   */
  loading?: boolean
  className?: string
}

/**
 * What a thing is, as the line a page opens on (D1): a mark on a tile, a line
 * naming it, and a line of facts after it — the shape the dashboard's own
 * Version page gives the install, so every page that describes a thing
 * describes it the same way.
 *
 * The mark is the thing itself (§14): the distribution on the Overview, the
 * processor on Metrics. Inside the facts the hypervisor and the processor are
 * drawn bare at the line's height. A page without an identifiable product
 * gets a distinct symbol in the same space as a logo.
 *
 * An account's profile opens on the same line, with its own picture where the
 * tile would be.
 *
 * The name is the loudest thing on the page and nothing is ruled off under it:
 * the space before the first group is what parts them.
 *
 * With a `state`, a `command` or a `menu`, the line is a project's header
 * (`ProjectLine` below). Its verbs come from `IdentityVerbs`: one brand-faced
 * command and the rest behind `⋯`, never a row of equal buttons over the name.
 */
export function IdentityHeader({
  mark,
  logo,
  fallback = Servers,
  title,
  facts,
  aside,
  state,
  command,
  menu,
  foot,
  oneLine,
  label,
  slot = "host-identity",
  loading,
  className,
}: IdentityHeaderProps) {
  const lineFacts = loading && facts === undefined ? <FactsBone /> : factRun(facts)
  const lineTitle = loading && title === undefined ? <Bone className="w-28" /> : title
  const compact = state !== undefined || command !== undefined || menu !== undefined
  // Only the artwork changes. A missing or failed logo keeps exactly the
  // same space as a loaded one, including under the phone's 0.8 scale.
  const tile =
    logo ??
    (loading && mark === undefined ? (
      <Skeleton
        className={cn("shrink-0", compact ? "size-10 rounded-tile-md" : "size-12 rounded-tile-lg")}
      />
    ) : (
      <ProductLogo
        id={mark}
        fallback={fallback}
        size={compact ? "md" : "lg"}
        className={compact ? "[&>svg]:size-5.5" : "[&>svg]:size-6.5"}
      />
    ))
  // Adding a region name replaces the div with a section. The footer
  // wrapper also changes the root. Rebind the size observers to the new
  // elements so a font change needn't wait for the next data sample.
  if (compact)
    return (
      <ProjectLine
        key={`${label ? "section" : "div"}${foot ? "-foot" : ""}`}
        tile={tile}
        title={lineTitle}
        facts={lineFacts}
        state={loading && state === true ? <Bone className="w-24 text-xs" /> : state}
        command={
          loading && command === true ? (
            <Skeleton className="h-(--control-compact) w-28 rounded-full max-sm:size-[32px]" />
          ) : (
            command
          )
        }
        menu={
          loading && menu === true ? (
            <Skeleton className="size-(--control-compact) rounded-full max-sm:size-[32px]" />
          ) : (
            menu
          )
        }
        aside={aside}
        foot={foot}
        oneLine={oneLine}
        label={label}
        slot={slot}
        loading={loading}
        className={className}
      />
    )
  return (
    <div
      data-slot={slot}
      {...NAMES_PAGE}
      aria-label={label}
      aria-busy={loading || undefined}
      role={label ? "region" : undefined}
      className={cn(
        "flex min-w-0 flex-wrap items-center justify-between gap-x-10 gap-y-3 pb-1",
        className,
      )}
    >
      {/* On a phone the tile and the title share a row and the facts run the
          full width under both, rather than down a column beside the tile;
          from `sm` the text stands beside the tile as one block that takes
          the width the aside leaves — measured at its content, a long line
          of facts pushed the aside under the line instead of wrapping the
          facts, and a run's verbs at the line's end were the first aside
          wide enough to make that happen on a laptop. It keeps 18rem of its
          own, though: with none, a wide aside on a tablet left the facts a
          word wide, one fact to a line, where the aside should go under. */}
      <div className="grid min-w-0 grid-cols-start-main items-center gap-x-4 gap-y-3 sm:flex sm:flex-[1_1_18rem]">
        {tile}
        <div className="contents sm:block sm:min-w-0 sm:space-y-1">
          {/* A title that takes the focus (`data-ring-room`, the exposure
              grade after a Retry) is clipped 4px out, so its ring has room
              round the words while the line is still cut at its end. */}
          <p className="min-w-0 truncate text-page font-bold has-[[data-ring-room]]:overflow-clip has-[[data-ring-room]]:[overflow-clip-margin:4px]">
            {lineTitle}
          </p>
          <p className="col-span-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            {lineFacts}
          </p>
        </div>
      </div>
      {/* A flex box, so a bare status set here sits on the line's centre
          rather than on the baseline of a 16px line box it never asked for;
          never wider than the line, so a verdict with commands beside it
          wraps them on a phone rather than pushing the last one off it. */}
      {aside && <div className="flex max-w-full shrink-0">{aside}</div>}
    </div>
  )
}

/** Facts written as facts go through a `FactLine`; anything else is drawn as it was given. */
function factRun(facts: React.ReactNode) {
  if (!hasFacts(facts)) return facts
  // The rows a wrap makes are the line's own 4px apart, the gap its bones
  // wait at, so a line whose facts wrap is as tall loaded as loading. On a
  // phone it takes what the line leaves, so a state leading it keeps its place.
  // Clip only the leading dot, leaving 44px of vertical reach for links
  // and buttons in a 16px line (PGP-19).
  return (
    <FactLine className="w-full overflow-visible overflow-x-clip max-sm:w-auto max-sm:flex-1 [&_a]:hit-area [&_button]:hit-area [&>span]:gap-y-1">
      {facts}
    </FactLine>
  )
}

/** The facts' place while they are read: one bone in the line's own height. */
function FactsBone() {
  return <Bone className="w-64 max-w-full" />
}

/**
 * The identity line laid out as a project's header (`deploy/project-shell`),
 * which the operator named the opening every page should reach: the tile
 * beside two rows, the title with its state after it on the first and the
 * facts on the second, the command and its `⋯` menu at the far end across
 * both.
 *
 * On a phone it is one row and one line of facts, and nothing else. The row
 * is the tile a step smaller (32px), the name, and the verbs at the far end
 * as icon buttons: the command drawn as its icon alone, its words kept as its
 * name and said in a tooltip, then `⋯`. Every verb keeps its 44px press box
 * (`hit-area`) without growing the row. The state stands after the name when
 * both fit; when they do not, it leads the facts line, so the name is the
 * last thing to give way. A name too long for the row steps down to a title's
 * size and takes a second line rather than being cut. The facts are one line
 * that never wraps: what does
 * not fit is left off whole, at a fact's edge, never cut inside a word.
 *
 * The row has a control's height and the facts a line's whatever is in
 * them, so a loading line is as tall as the line it becomes, and props that
 * once reserved a row for the verbs (`menu={false}`, `command` while
 * `loading`, `foot`) leave the height alone (D11). With `oneLine` the facts
 * are the phone's one line at every width.
 */
function ProjectLine({
  tile,
  title,
  facts,
  state,
  command,
  menu,
  aside,
  foot,
  oneLine,
  label,
  slot,
  loading,
  className,
}: {
  tile: React.ReactNode
  title: React.ReactNode
  facts: React.ReactNode
  state?: React.ReactNode
  command?: React.ReactNode
  menu?: React.ReactNode
  aside?: React.ReactNode
  foot?: boolean
  oneLine?: boolean
  label?: string
  slot: string
  loading?: boolean
  className?: string
}) {
  const Line = label ? "section" : "div"
  const nameRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLParagraphElement>(null)
  const stateRef = useRef<HTMLDivElement>(null)
  const factsRef = useRef<HTMLDivElement>(null)
  const { stateLeadsFacts, long, ownRow } = usePhoneName(
    nameRef,
    titleRef,
    stateRef,
    factsRef,
    state !== undefined,
  )
  useFactsLeftOff(factsRef, oneLine)
  const stateBox = state !== undefined && (
    <div
      ref={stateRef}
      data-slot="identity-state"
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 max-sm:shrink-0 max-sm:flex-nowrap max-sm:empty:hidden [&_a]:hit-area [&_button]:hit-area",
        // In the facts' muted line, the state keeps the ink it has beside the name.
        stateLeadsFacts && "max-w-full text-foreground @max-3xs/identity:gap-x-1",
      )}
    >
      {state}
    </div>
  )
  const line = (
    <Line
      aria-label={label}
      aria-busy={loading || undefined}
      data-slot={slot}
      {...NAMES_PAGE}
      data-layout="project"
      className={cn(
        "identity-rows grid min-w-0 grid-cols-start-main-end items-center gap-x-3 pb-1 max-sm:@container/identity max-sm:gap-x-[12px]",
        className,
      )}
    >
      {/* A step smaller on a phone, whatever picture the tile holds. */}
      <div className="flex max-sm:[zoom:0.8] sm:row-span-2 @max-3xs/identity:[--spacing:4px] @max-3xs/identity:[&_*]:max-h-[40px] @max-3xs/identity:[&_*]:max-w-[40px] @max-3xs/identity:[&_:is(svg,img)]:max-h-[24px] @max-3xs/identity:[&_:is(svg,img)]:max-w-[24px]">
        {tile}
      </div>
      <div
        ref={nameRef}
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 max-sm:flex-nowrap max-sm:gap-x-[12px] @max-3xs/identity:min-h-10",
          ownRow && "max-sm:col-span-3 max-sm:row-start-2 max-sm:pt-1",
          foot && "sm:@max-2xl:col-span-2",
        )}
      >
        {/* A flex box, so a title that is a link or an address sits on the
            row's centre rather than on the baseline of a taller line box; on
            a phone keep the verbs clear. Large type gets two lines for a plain
            name and reserves both before the data arrives (§D11). */}
        <p
          ref={titleRef}
          data-long={long || undefined}
          className={cn(
            "flex max-w-full min-w-0 text-page font-bold max-sm:block max-sm:truncate max-sm:has-[:is(a,button)]:overflow-x-clip max-sm:has-[:is(a,button)]:overflow-y-visible max-sm:has-[:is(a,button)]:[overflow-clip-margin:4px]",
            long &&
              "max-sm:text-name max-sm:wrap-break-word max-sm:text-clip max-sm:whitespace-normal max-sm:not-has-[:is(a,button)]:line-clamp-2 @max-3xs/identity:text-sm @max-3xs/identity:wrap-anywhere max-sm:[&_.truncate]:whitespace-normal",
          )}
        >
          {title}
        </p>
        {!stateLeadsFacts && stateBox}
      </div>
      <div
        className={cn(
          // On a phone the name's own 34px even with no verb in it, so the row
          // is one height whatever the line holds: a loading line has no
          // verbs yet, a tile smaller than that (an account's mark) left its
          // row short of the loaded one's, and a long name that steps down a
          // size moved the page by two.
          "flex shrink-0 items-center gap-2 max-sm:min-h-[34px] sm:row-span-2",
          COMMAND_ROW,
          PHONE_VERBS,
          ownRow && "max-sm:col-start-3 max-sm:row-start-1",
          // Important, so the row of its own wins over the line's place for it
          // whichever of the two rules the sheet happens to write last. From
          // `sm` only: on a phone the verbs keep the name's row.
          foot &&
            "sm:@max-2xl:order-last! sm:@max-2xl:col-span-3 sm:@max-2xl:row-span-1! sm:@max-2xl:mt-1.5 sm:@max-2xl:flex-wrap",
        )}
      >
        {aside}
        {command ? <CommandTip>{command}</CommandTip> : command}
        {menu}
      </div>
      {/* Hide whole wrapped facts via useFactsLeftOff. Clipping vertically
          here would also cut off the press boxes on the visible row. Keep facts
          at natural width here so a feature-supplied FactLine is measured
          whole too, even when the state leaves only a few pixels. */}
      <div
        ref={factsRef}
        data-slot="identity-facts"
        data-one-line={oneLine || undefined}
        className={cn(
          "col-span-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground max-sm:gap-x-[12px] sm:col-span-1 sm:col-start-2 max-sm:[&_[data-slot=fact]]:min-w-max max-sm:[&_[data-slot=fact]]:whitespace-nowrap [&_[inert]]:invisible [&>a]:hit-area [&>button]:hit-area",
          // A fact wider than the line is cut at its end, as on a phone,
          // rather than wrapping its own words under the clip.
          oneLine
            ? "h-lh overflow-x-clip [&_[data-slot=fact]]:whitespace-nowrap [&>[data-slot=fact-line]]:h-lh"
            : "max-sm:h-lh max-sm:overflow-x-clip max-sm:[&>[data-slot=fact-line]]:h-lh",
        )}
      >
        {stateLeadsFacts && stateBox}
        {facts}
      </div>
    </Line>
  )
  // The line measures itself, not the window (§12): a rail beside it takes a
  // column of its own, so a laptop's worth of window is a tablet's of line.
  return foot ? <div className="@container min-w-0">{line}</div> : line
}

/**
 * The page's own command row: the one place in a page where a control's face
 * carries a thin light edge, so its two or three buttons read as the page's
 * rather than as one more pair in the content. A glyph alone here, the `⋯`
 * among them, has a face like the button beside it. In a row or a section's
 * head it has none until the pointer is on it.
 */
export const COMMAND_ROW = cn(
  "[--control-rim:inset_0_0.5px_0_var(--line-strong),inset_0_0_0_0.5px_var(--line-strong)]",
  "[&_[data-variant=ghost]:is([data-size=icon],[data-size=icon-sm])]:shadow-rim [&_[data-variant=ghost]:is([data-size=icon],[data-size=icon-sm]):not(:hover,:active,[aria-expanded=true])]:bg-fill",
)

/**
 * The verbs on a phone: every button a 32px square on the name's row, its
 * press box still 44px under a finger (`hit-area`, 14px apart so no two
 * boxes overlap), and a button with an icon drawn as the icon alone. Its
 * words stay in the button at no size (`font-size: 0`, which is no step of
 * the type scale but the words taking no room), so they are still its
 * accessible name; `CommandTip` says them on hover and focus.
 */
const PHONE_VERBS = cn(
  "max-sm:gap-[14px] @max-3xs/identity:[&_:is(svg,img)]:max-h-[18px] @max-3xs/identity:[&_:is(svg,img)]:max-w-[18px]",
  // `data-size` is every `Button`'s, the menu's trigger among them, whose
  // `data-slot` is the dropdown's.
  "max-sm:[&_[data-size]]:hit-area max-sm:[&_[data-size]]:[--control-h:min(2rem,32px)]",
  "max-sm:[&_[data-size]:has(:is(svg,img))]:w-(--control-h) max-sm:[&_[data-size]:has(:is(svg,img))]:gap-0 max-sm:[&_[data-size]:has(:is(svg,img))]:px-0 max-sm:[&_[data-size]:has(:is(svg,img))]:[font-size:0]",
)

const widthOf = (element: Element | null | undefined) => element?.getBoundingClientRect().width ?? 0

/** The step the browser lays boxes out in, so equal widths are never told apart by it. */
const LAYOUT_UNIT = 1 / 64

/**
 * How a phone's row holds the name: whether the state leads the facts line
 * rather than following it (the name at its full size, the gap and the state
 * are together wider than the name's cell), and whether the name is too long
 * for the cell on its own and steps down. A name with a word that does not fit
 * beside the verbs even so (an address on a narrow phone) takes the row under
 * them, the whole width of it, rather than being broken inside the word.
 * Measured before paint, on every render and whenever the cell or the state
 * changes size. Off a phone the state is always beside a name at its full size.
 */
function usePhoneName(
  nameRef: React.RefObject<HTMLDivElement | null>,
  titleRef: React.RefObject<HTMLParagraphElement | null>,
  stateRef: React.RefObject<HTMLDivElement | null>,
  factsRef: React.RefObject<HTMLDivElement | null>,
  /** A state that arrives after the name is a new element to watch. */
  hasState: boolean,
) {
  const phone = useIsPhone()
  const [stateLeadsFacts, setLeads] = useState(false)
  const [long, setLong] = useState(false)
  const [ownRow, setOwnRow] = useState(false)
  const measure = useCallback(() => {
    const cell = nameRef.current
    const words = titleRef.current
    if (!phone || !cell || !words) {
      setLong(false)
      setLeads(false)
      setOwnRow(false)
      return
    }
    // The facts are always the whole line, so what is left between the tile and
    // the verbs is the same answer whichever row the name is on now. A short
    // screen does not draw them, and there the row itself is the line.
    // Read to the fraction: a name a quarter of a pixel wider than its room is
    // cut with an ellipsis, three letters short, and has to count as too long.
    const line = widthOf(factsRef.current) || widthOf(cell.parentElement)
    const beside = [cell.previousElementSibling, cell.nextElementSibling].reduce(
      (room, side) => room - PHONE_GAP - widthOf(side),
      line,
    )
    const own = naturalWidth(words, "min-content", "var(--text-name)") > beside + LAYOUT_UNIT
    const room = (own ? line : beside) + LAYOUT_UNIT
    const name = naturalWidth(words)
    const state = widthOf(stateRef.current)
    setOwnRow(own)
    setLong(name > room)
    setLeads(name > 0 && state > 0 && name + PHONE_GAP + state > room)
  }, [phone, nameRef, titleRef, stateRef, factsRef])
  // Every render: a new title or state changes what is needed without
  // changing a size the observer sees.
  useLayoutEffect(measure)
  useEffect(() => {
    if (!phone) return
    const observer = new ResizeObserver(() => measure())
    if (nameRef.current) observer.observe(nameRef.current)
    if (stateRef.current) observer.observe(stateRef.current)
    // A title that draws itself (a database's switcher, which reads the
    // connection) gains its words in a render of its own, which is not this
    // one, and inside a cell that is already held to its width, so no size
    // the observer sees changes. Without the rise's animation to measure
    // again after it (reduced motion, the product's pause) the state kept
    // its place beside a name cut to nothing.
    const words = new MutationObserver(() => measure())
    if (titleRef.current)
      words.observe(titleRef.current, { childList: true, subtree: true, characterData: true })
    // A web font landing changes the name's width and nothing else.
    document.fonts?.ready.then(() => measure())
    return () => {
      observer.disconnect()
      words.disconnect()
    }
  }, [phone, measure, nameRef, stateRef, titleRef, stateLeadsFacts, hasState])
  return { stateLeadsFacts, long, ownRow }
}

/**
 * On a phone the facts are one line, and a fact the line has no room for is
 * left off whole when it would wrap past the line's foot. A
 * link or a button inside it was still a Tab stop, so the focus went where
 * nothing could be seen (Remote Desktop's "over Tailscale" after the count and
 * the ready computers, on a narrow phone). So a fact past the foot is `inert`:
 * left off for the keyboard and a screen reader as it is for the eye, and
 * back the moment the line has room for it. Off a phone nothing is clipped
 * and nothing is left off, unless the line is one line at every width
 * (`oneLine`).
 */
function useFactsLeftOff(boxRef: React.RefObject<HTMLDivElement | null>, always = false) {
  const phone = useIsPhone()
  const observer = useRef<ResizeObserver | null>(null)
  const watched = useRef(new WeakSet<Element>())
  const measure = useCallback(() => {
    const box = boxRef.current
    if (!box) return
    // A line that wraps leaves nothing off, so there is nothing to measure:
    // reading one rectangle has the browser lay out the page first, on every
    // render of every page's header.
    if (!phone && !always) {
      for (const fact of factsOf(box)) if (fact.inert) fact.inert = false
      return
    }
    const edge = box.getBoundingClientRect()
    for (const fact of factsOf(box)) {
      const rect = fact.getBoundingClientRect()
      // A first fact has no earlier neighbour to wrap behind. Even one
      // remaining pixel let its first letter show beside a wide status.
      const off =
        rect.top >= edge.bottom ||
        (phone && fact.dataset.slot === "fact" && rect.right > edge.right + 0.5)
      if (fact.inert !== off) fact.inert = off
      // A fact that grows or shrinks moves the ones after it across the
      // line's end without the line changing size. Each is watched once:
      // watching one again reports it again, and the report measures.
      if (observer.current && !watched.current.has(fact)) {
        watched.current.add(fact)
        observer.current.observe(fact)
      }
    }
  }, [boxRef, phone, always])
  // Every render: facts come and go without the line changing size.
  useLayoutEffect(measure)
  useEffect(() => {
    const box = boxRef.current
    if (!box) return
    const watch = new ResizeObserver(() => measure())
    observer.current = watch
    watched.current = new WeakSet()
    watch.observe(box)
    measure()
    // A web font landing changes the facts' widths and nothing else.
    document.fonts?.ready.then(() => measure())
    return () => {
      watch.disconnect()
      observer.current = null
    }
  }, [boxRef, measure])
}

/** The facts in a line: a `FactLine`'s facts, or what the line was given, less the state leading it. */
function factsOf(box: HTMLElement): HTMLElement[] {
  const facts = box.querySelectorAll<HTMLElement>('[data-slot="fact"]')
  if (facts.length > 0) return [...facts]
  return [...box.children].filter(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.dataset.slot !== "identity-state",
  )
}

/** The fixed phone gap between the parts of the line, and the name and its state. */
const PHONE_GAP = 12

/**
 * The name's width at its full length and size, however its box is held now, or
 * with `min-content` the width of its longest word.
 * Read off a hidden copy laid beside it, out of the flow: the element
 * itself, asked for `max-content` in place, answered with the width its
 * content had already been squeezed to whenever that content held a
 * `max-w-full` (a database's switcher), so a name the state had cut to
 * nothing measured as nothing and the state never gave the row back
 * (reduced motion, where no animation measured again before the cut).
 * Every property the name's state changes and its width depends on is set
 * here, the letter spacing with the size: a copy that kept the spacing of the
 * size it is drawn at now gave each state a width that asked for the other,
 * and the two took turns until React stopped the page.
 */
function naturalWidth(
  element: HTMLElement,
  width: "max-content" | "min-content" = "max-content",
  fontSize = "var(--text-page)",
) {
  const parent = element.parentElement
  if (!parent) return element.getBoundingClientRect().width
  const copy = element.cloneNode(true) as HTMLElement
  copy.removeAttribute("id")
  copy.setAttribute("aria-hidden", "true")
  Object.assign(copy.style, {
    position: "absolute",
    visibility: "hidden",
    pointerEvents: "none",
    left: "0",
    top: "0",
    flex: "none",
    width,
    maxWidth: "none",
    fontSize,
    letterSpacing: "var(--track-page)",
    overflowWrap: "normal",
  })
  if (width === "min-content")
    for (const part of [copy, ...copy.querySelectorAll<HTMLElement>(".truncate")])
      part.style.whiteSpace = "normal"
  parent.appendChild(copy)
  const natural = copy.getBoundingClientRect().width
  copy.remove()
  return natural
}

/**
 * The command's words in a tooltip, on a phone where the command is drawn as
 * its icon alone; from `sm`, where the words are on the button, it never
 * opens. Its own box is `contents` from `sm`, so the line is laid out there
 * exactly as it was without it.
 *
 * The tooltip stands beside the command, never around it. A command is often
 * a popover (Connect), and React carries an event from a portal's content up
 * the tree it was rendered in, not the page's: wrapped in a `TooltipTrigger`
 * and its provider, every pointer move and press inside the open popover
 * reached this tip's trigger as if it were on the command, which put the
 * provider in its skip-delay state, so a tooltip inside the popover ("Show
 * the password") opened at once on a press and, as the topmost layer, took
 * the Escape meant for the popover, which stayed open. So the tip listens on
 * the command's own box in the page, where nothing in a portal reaches, and
 * its trigger is a box with nothing in it, an anchor that takes no pointer
 * and no focus.
 *
 * The tip names the one button the pointer is on or the keyboard landed on,
 * and its anchor is laid over that button. A split command is two icons on a
 * phone (Issue certificate, and the other ways beside it), and a tip that
 * read every icon in the box said both names over either half, so the icon
 * was not explained at all.
 */
function CommandTip({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [tip, setTip] = useState<IconTip | null>(null)
  useEffect(() => {
    const box = ref.current
    if (!box) return
    const hide = () => setTip(null)
    // A mouse resting on a button, or a keyboard landing on one; a finger
    // never opens a tooltip, since the tap that would is a press. `over`
    // rather than `enter`, so moving from one half to the other says the
    // other's name.
    const over = (event: PointerEvent) => {
      if (event.pointerType !== "touch") setTip(iconTip(box, event.target))
    }
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(":focus-visible"))
        setTip(iconTip(box, event.target))
    }
    const listeners = [
      ["pointerover", over],
      ["pointerleave", hide],
      ["pointerdown", hide],
      ["focusin", focus],
      ["focusout", hide],
    ] as const
    for (const [type, listener] of listeners) box.addEventListener(type, listener as EventListener)
    return () => {
      for (const [type, listener] of listeners)
        box.removeEventListener(type, listener as EventListener)
    }
  }, [])
  return (
    <span ref={ref} className="relative flex shrink-0 items-center gap-[14px] sm:contents">
      {children}
      {tip && (
        // Keyed on the button, so the tip opens again on the other half
        // rather than sliding from where the first one stood.
        <TooltipProvider key={tip.words}>
          <Tooltip open onOpenChange={(open) => !open && setTip(null)}>
            <TooltipTrigger asChild>
              <span
                aria-hidden
                data-slot="command-tip-anchor"
                className="pointer-events-none absolute sm:hidden"
                style={tip.at}
              />
            </TooltipTrigger>
            <TooltipContent>{tip.words}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
    </span>
  )
}

type IconTip = {
  words: string
  /** The button's box inside the command's, where the tip's anchor is laid. */
  at: { left: number; top: number; width: number; height: number }
}

/**
 * What the button an event reached says, and where it is in the command's
 * box, or nothing when that button is not drawn as an icon alone: its
 * accessible name, its `aria-label` where it has one (a command drawn with its
 * `short` word), else its words.
 */
function iconTip(box: HTMLElement, target: EventTarget | null): IconTip | null {
  if (!window.matchMedia(breakpointQuery("sm", "below")).matches) return null
  const button = target instanceof Element ? target.closest<HTMLElement>("[data-size]") : null
  if (!button || !box.contains(button) || button.getClientRects().length === 0) return null
  if (!button.querySelector("svg")) return null
  const words = buttonName(button)
  if (!words) return null
  const outer = box.getBoundingClientRect()
  const inner = button.getBoundingClientRect()
  return {
    words,
    at: {
      left: inner.left - outer.left,
      top: inner.top - outer.top,
      width: inner.width,
      height: inner.height,
    },
  }
}

/** A button's name as a screen reader hears it, for the tip that says it aloud on a phone. */
function buttonName(button: Pick<Element, "getAttribute" | "textContent">) {
  return (button.getAttribute("aria-label") ?? button.textContent ?? "").trim()
}

/**
 * A thing's verbs for its identity line: the first inline verb as the one
 * brand-faced command, and every other verb behind `⋯`, named "More actions
 * for <name>". Spread the result into `IdentityHeader`:
 *
 *     <IdentityHeader {...IdentityVerbs({ verbs, name: site.name })} … />
 *
 * One rule for every detail page, where there were four (the command on the
 * line, verbs on the back-link row, a local `HeaderVerbs`, a `VerbBar`), and
 * on a phone it is already the fold MOB-12 asks for: one button and a menu.
 *
 * The command says the verb's `short` word where it has one ("Logs" for "Open
 * logs"), as `VerbBar` does, and keeps `label` as its accessible name. On a
 * phone, where it is drawn as its icon alone, the tip says that name, so the
 * icon is never explained in fewer words than a screen reader hears. The
 * menu always says `label`.
 *
 * No destructive verb takes the command (the operator's rule of 16 Nov):
 * Terminate, Kill, Delete and the like stay behind `⋯` in the destructive
 * ink, and a thing whose only verbs are destructive draws no command.
 */
export function IdentityVerbs({ verbs, name }: { verbs: Verb[]; name: string }): {
  command?: React.ReactNode
  menu?: React.ReactNode
} {
  // The command is the thing's first inline verb, or its first verb when it
  // marks none inline. A destructive one is never promoted, and nothing takes
  // its place: a menu verb drawn in the brand face because the inline verb
  // was destructive would be a command the page never chose.
  const inline = verbs.filter((verb) => verb.inline)
  const lead = (inline.length > 0 ? inline : verbs.slice(0, 1)).find((verb) => !verb.danger)
  const rest = verbs.filter((verb) => verb !== lead)
  return {
    command: lead && (
      <Button
        size="sm"
        disabled={lead.disabled}
        aria-description={lead.disabled ? lead.reason : undefined}
        aria-label={lead.short ? lead.label : undefined}
        onClick={lead.run}
      >
        <lead.icon className="size-3.5" />
        {lead.short ?? lead.label}
      </Button>
    ),
    menu: rest.length > 0 && <VerbMenu verbs={rest} label={`More actions for ${name}`} />,
  }
}
