import type { ForwardRefExoticComponent, ReactNode, RefAttributes, SVGProps } from "react"
import {
  AdjustmentsHorizontalIcon,
  ArchiveBoxArrowDownIcon,
  ArchiveBoxIcon,
  ArrowDownIcon,
  ArrowDownTrayIcon,
  ArrowLeftIcon,
  ArrowLeftStartOnRectangleIcon,
  ArrowPathIcon,
  ArrowRightEndOnRectangleIcon,
  ArrowRightIcon,
  ArrowTopRightOnSquareIcon,
  ArrowTrendingUpIcon,
  ArrowTurnDownLeftIcon,
  ArrowTurnUpLeftIcon,
  ArrowTurnUpRightIcon,
  ArrowUpCircleIcon,
  ArrowUpIcon,
  ArrowUpRightIcon,
  ArrowUturnDownIcon,
  ArrowsPointingInIcon,
  ArrowsPointingOutIcon,
  ArrowsRightLeftIcon,
  ArrowsUpDownIcon,
  BackspaceIcon,
  BackwardIcon,
  Bars3BottomLeftIcon,
  BellIcon,
  BoldIcon,
  BookmarkIcon,
  BoltIcon,
  BugAntIcon,
  CalculatorIcon,
  ChartBarIcon,
  ChatBubbleLeftIcon,
  ChatBubbleLeftRightIcon,
  CheckCircleIcon,
  CheckIcon,
  ChevronDoubleDownIcon,
  ChevronDoubleUpIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleStackIcon,
  ClipboardDocumentListIcon,
  ClipboardIcon,
  ClockIcon,
  CloudArrowDownIcon,
  CloudArrowUpIcon,
  CodeBracketIcon,
  CodeBracketSquareIcon,
  Cog6ToothIcon,
  CommandLineIcon,
  ComputerDesktopIcon,
  CpuChipIcon,
  CubeIcon,
  DevicePhoneMobileIcon,
  DeviceTabletIcon,
  DocumentArrowDownIcon,
  DocumentDuplicateIcon,
  DocumentIcon,
  DocumentMagnifyingGlassIcon,
  DocumentPlusIcon,
  DocumentTextIcon,
  EllipsisHorizontalIcon,
  EnvelopeIcon,
  ExclamationCircleIcon,
  ExclamationTriangleIcon,
  EyeIcon,
  EyeSlashIcon,
  FilmIcon,
  FingerPrintIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  ForwardIcon,
  FunnelIcon,
  GlobeAltIcon,
  HashtagIcon,
  HeartIcon,
  HomeIcon,
  InboxIcon,
  InformationCircleIcon,
  KeyIcon,
  LifebuoyIcon,
  LinkIcon,
  ListBulletIcon,
  LockClosedIcon,
  LockOpenIcon,
  MagnifyingGlassCircleIcon,
  MagnifyingGlassIcon,
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
  MapIcon,
  MapPinIcon,
  MinusIcon,
  MinusSmallIcon,
  MusicalNoteIcon,
  NoSymbolIcon,
  NumberedListIcon,
  PaperAirplaneIcon,
  PauseIcon,
  PencilSquareIcon,
  PhotoIcon,
  PlayIcon,
  PlusIcon,
  PresentationChartLineIcon,
  PuzzlePieceIcon,
  QuestionMarkCircleIcon,
  QueueListIcon,
  RadioIcon,
  RectangleGroupIcon,
  RectangleStackIcon,
  RssIcon,
  ScissorsIcon,
  ServerStackIcon,
  ShareIcon,
  ShieldCheckIcon,
  ShieldExclamationIcon,
  SignalIcon,
  SlashIcon,
  SparklesIcon,
  Square2StackIcon,
  Square3Stack3DIcon,
  Squares2X2Icon,
  SquaresPlusIcon,
  StarIcon,
  StopCircleIcon,
  SwatchIcon,
  TagIcon,
  TableCellsIcon,
  TrashIcon,
  UnderlineIcon,
  UserCircleIcon,
  UserMinusIcon,
  UserPlusIcon,
  UsersIcon,
  ViewfinderCircleIcon,
  WifiIcon,
  WindowIcon,
  WrenchIcon,
  XCircleIcon,
  XMarkIcon,
  BookOpenIcon,
  BuildingOffice2Icon,
  RocketLaunchIcon,
} from "@heroicons/react/24/solid"
import { cn } from "@/lib/utils"

/**
 * The icon vocabulary.
 *
 * Every glyph in the product comes from here, and here is the only file that
 * names the icon library. That is the same argument `logo.tsx` makes about the
 * wordmark: an icon set is a visual language, and one imported directly by a
 * hundred and forty feature files is one nobody can change, audit or keep
 * consistent. A page that wants "the delete glyph" should not be choosing
 * between `Trash`, `Trash2` and `Delete` — it asks for `Trash` and gets
 * whatever this file has decided that means.
 *
 * The set is **Heroicons** (the 24px solid family), and every name below is
 * this product's own word for the glyph — `Trash`, not `TrashIcon` — so the
 * hundred-plus files importing this module never name Heroicons themselves.
 * Where Heroicons draws one thing for several of our words — `Clock` and
 * `Stopwatch`, `Link` and `Linked`, `Shield` and `ShieldCheck` — they share
 * the glyph, because that is what they always were. Where Heroicons has no
 * drawing at all — there is no floppy disk, no git branch — the mapping picks
 * the nearest true thing (`DocumentArrowDown` for save, `Share` for a branch)
 * and says so next to it. The toggles, API key, secure shell, traffic,
 * circular arrows and loading ring have their own drawings here.
 *
 * **Both themes come free, and that is a property to protect.** Every glyph
 * here uses `currentColor` for its fill or stroke — no hard-coded hex,
 * no gradient, no light-mode assumption. An icon is therefore whatever the text
 * colour around it is, which means it inherits `text-muted-foreground` on a
 * near-white card and on a near-black one without either being a special case.
 *
 * File-type drawings do not live here. The file browser draws its own folders
 * and pages in `files/file-icon.tsx`, with a format's logo on the page and a
 * few of the glyphs below pressed into a folder's face. The `File`, `Folder*`
 * and `Acronym*` names below are only the generic chrome (a new folder button,
 * an empty-state sheet, a JSON badge outside the file browser).
 */

export type IconProps = SVGProps<SVGSVGElement> & {
  size?: string | number
  title?: string
}

/**
 * What every icon in this file is, for anything that takes one as a value: a
 * plain function component. React 19 hands `ref` to a function component as
 * a prop, so `IconProps` carries it straight to the `<svg>` and no icon needs
 * `forwardRef`. `displayName` is the glyph's name, which tells two drawings
 * apart where the inner function's name is the adapter's.
 */
export type Icon = ((props: IconProps) => ReactNode) & { displayName?: string }

type HeroIcon = ForwardRefExoticComponent<
  Omit<SVGProps<SVGSVGElement>, "ref"> & {
    title?: string
    titleId?: string
  } & RefAttributes<SVGSVGElement>
>

/**
 * One product icon out of one Heroicon.
 *
 * Heroicons size themselves purely from the class around them, so a bare
 * `<Pin />` with no `size-*` class would render at the SVG default of
 * 300×150. The adapter defaults an unsized glyph to 16, the size the old set
 * was drawn at and the size most rows render at; any `size-*` class still wins,
 * because CSS beats the width/height attributes below.
 */
function adapt(Hero: HeroIcon, name: string): Icon {
  function Adapted({ size = 16, title, ...props }: IconProps) {
    return <Hero width={size} height={size} title={title} {...props} />
  }
  Adapted.displayName = name
  return Adapted
}

export const Check: Icon = adapt(CheckIcon, "Check")

/* Arrows, chevrons and movement. `ChevronDouble*` is the "jump to the end"
   family; the single chevrons are navigation and disclosure. `ArrowMove` is a
   drag handle — Heroicons draws expand, not move, and outward arrows are the
   nearest true thing. */
export const ArrowDown: Icon = adapt(ArrowDownIcon, "ArrowDown")
export const ArrowLeft: Icon = adapt(ArrowLeftIcon, "ArrowLeft")
export const ArrowRight: Icon = adapt(ArrowRightIcon, "ArrowRight")
export const ArrowUp: Icon = adapt(ArrowUpIcon, "ArrowUp")
export const ArrowCircleUp: Icon = adapt(ArrowUpCircleIcon, "ArrowCircleUp")
export const ArrowUpRight: Icon = adapt(ArrowUpRightIcon, "ArrowUpRight")
export const ArrowLeftRight: Icon = adapt(ArrowsRightLeftIcon, "ArrowLeftRight")
export const ArrowUpDown: Icon = adapt(ArrowsUpDownIcon, "ArrowUpDown")
export const ArrowMove: Icon = adapt(ArrowsPointingOutIcon, "ArrowMove")
export const ChevronDown: Icon = adapt(ChevronDownIcon, "ChevronDown")
export const ChevronLeft: Icon = adapt(ChevronLeftIcon, "ChevronLeft")
export const ChevronRight: Icon = adapt(ChevronRightIcon, "ChevronRight")
export const ChevronUp: Icon = adapt(ChevronUpIcon, "ChevronUp")
export const ChevronDoubleDown: Icon = adapt(ChevronDoubleDownIcon, "ChevronDoubleDown")
export const ChevronDoubleUp: Icon = adapt(ChevronDoubleUpIcon, "ChevronDoubleUp")
export const CornerDownLeft: Icon = adapt(ArrowTurnDownLeftIcon, "CornerDownLeft")
export const CornerUpLeft: Icon = adapt(ArrowTurnUpLeftIcon, "CornerUpLeft")
export const CornerUpRight: Icon = adapt(ArrowTurnUpRightIcon, "CornerUpRight")
export const External: Icon = adapt(ArrowTopRightOnSquareIcon, "External")
export const Fullscreen: Icon = adapt(ArrowsPointingOutIcon, "Fullscreen")
export const FullscreenClose: Icon = adapt(ArrowsPointingInIcon, "FullscreenClose")

/* The verbs. Heroicons has no floppy disk — `DocumentArrowDown` (a sheet being
   kept) is the save glyph. `Pencil` is the squared edit pencil; `Filter` is
   the funnel. Restart has one arrow so it stays distinct from Refresh. */
export const Plus: Icon = adapt(PlusIcon, "Plus")
export const Minus: Icon = adapt(MinusIcon, "Minus")
export const Cross: Icon = adapt(XMarkIcon, "Cross")
export const Copy: Icon = adapt(DocumentDuplicateIcon, "Copy")
export const Clipboard: Icon = adapt(ClipboardIcon, "Clipboard")
export const Trash: Icon = adapt(TrashIcon, "Trash")
export const Pencil: Icon = adapt(PencilSquareIcon, "Pencil")
export const FloppyDisk: Icon = adapt(DocumentArrowDownIcon, "FloppyDisk")
export const Download: Icon = adapt(ArrowDownTrayIcon, "Download")
export const CloudDownload: Icon = adapt(CloudArrowDownIcon, "CloudDownload")
export const Rocket: Icon = adapt(RocketLaunchIcon, "Rocket")
export const CloudUpload: Icon = adapt(CloudArrowUpIcon, "CloudUpload")
export const MagnifyingGlass: Icon = adapt(MagnifyingGlassIcon, "MagnifyingGlass")
export const MagnifyingGlassMinus: Icon = adapt(MagnifyingGlassMinusIcon, "MagnifyingGlassMinus")
export const MagnifyingGlassPlus: Icon = adapt(MagnifyingGlassPlusIcon, "MagnifyingGlassPlus")
export const Filter: Icon = adapt(FunnelIcon, "Filter")
export const RefreshClockwise: Icon = adapt(ArrowPathIcon, "RefreshClockwise")
function circularArrow(name: string, reverse = false): Icon {
  function CircularArrow({ size = 16, title, ...props }: IconProps) {
    return (
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={2.25}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        data-slot="icon"
        {...props}
      >
        {title && <title>{title}</title>}
        <path
          transform={reverse ? "translate(24 0) scale(-1 1)" : undefined}
          d="M21 3v6h-6M21 9l-2.64-3.36A9 9 0 1 0 20.5 15"
        />
      </svg>
    )
  }
  CircularArrow.displayName = name
  return CircularArrow
}
export const RotateClockwise: Icon = circularArrow("RotateClockwise")
export const RotateCounterClockwise: Icon = circularArrow("RotateCounterClockwise", true)
export const Backspace: Icon = adapt(BackspaceIcon, "Backspace")
export const Crop: Icon = adapt(ScissorsIcon, "Crop")
export const Sparkles: Icon = adapt(SparklesIcon, "Sparkles")
export const Wrench: Icon = adapt(WrenchIcon, "Wrench")
export const Calculator: Icon = adapt(CalculatorIcon, "Calculator")
export const Fingerprint: Icon = adapt(FingerPrintIcon, "Fingerprint")
export const Hash: Icon = adapt(HashtagIcon, "Hash")
export const Command: Icon = adapt(CommandLineIcon, "Command")
export const Play: Icon = adapt(PlayIcon, "Play")
export const Pause: Icon = adapt(PauseIcon, "Pause")
export const TrackPrevious: Icon = adapt(BackwardIcon, "TrackPrevious")
export const TrackNext: Icon = adapt(ForwardIcon, "TrackNext")
export const StopCircle: Icon = adapt(StopCircleIcon, "StopCircle")
export const PlusSquareSmall: Icon = adapt(DocumentPlusIcon, "PlusSquareSmall")

/* Text and matching affordances — the search bar's case/word/regex toggles and
   the editor's wrap switch. `SlashForward` is the regex toggle because `/…/` is
   how a regular expression is written. The case toggle is a bold B, the
   whole-word toggle an underlined word, the wrap toggle a line turning back on
   itself. */
export const TextFormat: Icon = adapt(Bars3BottomLeftIcon, "TextFormat")
export const TextTitle: Icon = adapt(UnderlineIcon, "TextTitle")
export const TextUppercase: Icon = adapt(BoldIcon, "TextUppercase")
export const SlashForward: Icon = adapt(SlashIcon, "SlashForward")
export const CodeWrap: Icon = adapt(ArrowUturnDownIcon, "CodeWrap")
export const CodeBracket: Icon = adapt(CodeBracketIcon, "CodeBracket")
export const Code: Icon = adapt(CodeBracketSquareIcon, "Code")

/* State and feedback.
 *
 * `Stop` is the alert-in-a-circle — the exclamation in a ring, not the media
 * control, and it is the app's warning glyph. The media stop is `StopCircle`,
 * the square in a ring. Getting these two the wrong way round puts a warning
 * triangle on the button that stops a container.
 *
 * `DotMark` is the radio/dot indicator, always rendered tiny with a fill — the
 * small dash reads as a dot at that size. It is not `Status` in
 * `components/status-dot.tsx`, which is the dot *and* its label; the two names
 * collided in every file that wanted both. `Slash` is prohibition, the
 * circle-with-a-line, for "not available on this host". */

/* The busy indicator, drawn inline rather than adapted from the set. Every
   other icon here is a static glyph; this is the one always in motion, and an
   arrow-path — two arrowheads chasing each other — turns into a pinwheel at
   14px rather than reading as a rotation. A third of the ring drawn bright
   over the faint whole stays one moving thing at the 14px most rows spin it
   at — a shorter head thins out and stops reading — and it leaves
   `RefreshClockwise` as the only two-arrow glyph, where the arrows mean the
   action rather than the wait. Callers supply the turn with `animate-spin`;
   the drawing is centred in its box so it spins on its own axis. */
export const LoaderCircle: Icon = function LoaderCircle({ size = 16, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.25}
      strokeLinecap="round"
      aria-hidden
      {...props}
    >
      <circle cx="12" cy="12" r="9" opacity={0.3} />
      <path d="M21 12A9 9 0 0 0 7.5 4.2" />
    </svg>
  )
}

/* The side-panel toggles, drawn inline. They were Heroicons' `ViewColumns`,
   three equal columns: the same glyph for a left panel and a right one, shown
   or hidden, so a toggle at either end of a strip said nothing about which
   panel it moved. Each of these is a window with a bar inset on the panel's
   side: solid while the panel shows, an empty outline of the same bar while
   it is hidden. A caller picks `Close` (showing) or `Open` (hidden) from its
   panel's state.

   A filled strip running the window's full height read as a heavy block, and
   a chevron beside it as clutter, so the bar sits inside the frame and the
   state is the fill alone. They are one pixel wide on a 16px grid and render
   at 16px unless a caller says otherwise: shrunk from a 24-unit grid to 14px,
   every line fell between two pixels. */
function sidebarGlyph(side: "left" | "right", showing: boolean, name: string): Icon {
  function SidebarGlyph({ size = 16, title, className, ...props }: IconProps) {
    return (
      <svg
        viewBox="0 0 16 16"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={1}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className={cn("size-4", className)}
        {...props}
      >
        {title ? <title>{title}</title> : null}
        {/* Drawn for the left and mirrored for the right, so the pair cannot
            drift apart. */}
        <g transform={side === "right" ? "matrix(-1 0 0 1 16 0)" : undefined}>
          <rect x="1.5" y="2.5" width="13" height="11" rx="2.5" />
          {showing ? (
            <rect x="3" y="4" width="3" height="8" rx="1" fill="currentColor" stroke="none" />
          ) : (
            <rect x="3.5" y="4.5" width="2" height="7" rx="0.5" />
          )}
        </g>
      </svg>
    )
  }
  SidebarGlyph.displayName = name
  return SidebarGlyph
}

export const SidebarLeftOpen: Icon = sidebarGlyph("left", false, "SidebarLeftOpen")
export const SidebarLeftClose: Icon = sidebarGlyph("left", true, "SidebarLeftClose")
export const SidebarRightOpen: Icon = sidebarGlyph("right", false, "SidebarRightOpen")
export const SidebarRightClose: Icon = sidebarGlyph("right", true, "SidebarRightClose")

export const CheckCircle: Icon = adapt(CheckCircleIcon, "CheckCircle")
export const CrossCircle: Icon = adapt(XCircleIcon, "CrossCircle")
export const DotMark: Icon = adapt(MinusSmallIcon, "DotMark")
export const Slash: Icon = adapt(NoSymbolIcon, "Slash")
export const Question: Icon = adapt(QuestionMarkCircleIcon, "Question")
export const Information: Icon = adapt(InformationCircleIcon, "Information")
export const Stop: Icon = adapt(ExclamationCircleIcon, "Stop")
export const Warning: Icon = adapt(ExclamationTriangleIcon, "Warning")
export const WarningFill: Icon = adapt(ExclamationTriangleIcon, "WarningFill")
export const Stopwatch: Icon = adapt(ClockIcon, "Stopwatch")
export const Clock: Icon = adapt(ClockIcon, "Clock")
export const ClockRewind: Icon = circularArrow("ClockRewind", true)
export const Bell: Icon = adapt(BellIcon, "Bell")
export const Bug: Icon = adapt(BugAntIcon, "Bug")
export const Lightning: Icon = adapt(BoltIcon, "Lightning")
export const Inbox: Icon = adapt(InboxIcon, "Inbox")
export const Heart: Icon = adapt(HeartIcon, "Heart")
export const Lifebuoy: Icon = adapt(LifebuoyIcon, "Lifebuoy")

/* The machine, and the things running on it.
 *
 * `Servers` is the whole rack; `Connection` is the radio glyph, because a link
 * already means `Link` in this vocabulary; `Route` is the map. `ChartActivity`
 * is the rising trend and `LineChart` the chart with axes; the sidebar's
 * `Monitoring` is a screen, and so is `DesktopDevice` below. `Hub` is the
 * rack as well: a Just Hub is the servers it holds, and Settings → Hub and the
 * palette's Servers draw it so. */
export const Servers: Icon = adapt(ServerStackIcon, "Servers")
export const Hub: Icon = adapt(ServerStackIcon, "Hub")
export const Cpu: Icon = adapt(CpuChipIcon, "Cpu")
export const GridSquare: Icon = adapt(Squares2X2Icon, "GridSquare")
export const Gauge: Icon = adapt(ChartBarIcon, "Gauge")
export const ChartActivity: Icon = adapt(ArrowTrendingUpIcon, "ChartActivity")
export const LineChart: Icon = adapt(PresentationChartLineIcon, "LineChart")
export const Monitoring: Icon = adapt(ComputerDesktopIcon, "Monitoring")
export const NetworkDevice: Icon = adapt(SignalIcon, "NetworkDevice")
export const Connection: Icon = adapt(RadioIcon, "Connection")
export const Router: Icon = adapt(WifiIcon, "Router")
// The Network section's own mark: nodes joined by lines, which is what the
// section draws on every page — a topology, not one device or one route.
export const Topology: Icon = adapt(ShareIcon, "Topology")

// Both marks also appear at 16px in the rail. There they inherit the
// row's ink. At the head of a page the second ink picks out the code
// brackets or follows the two colours of the in/out chart.
export function ApiKey({ size = 16, title, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-slot="icon"
      data-icon="api-key"
      {...props}
    >
      {title && <title>{title}</title>}
      <path
        className="in-[.identity-rows]:text-chart-2"
        d="m5.2 8.5-3.5 3.5 3.5 3.5m13.6-7 3.5 3.5-3.5 3.5"
      />
      <circle cx="14" cy="5.9" r="3.4" />
      <path d="m12.85 9.2-4.2 11.6m1-2.7 2.2.8" />
    </svg>
  )
}

export function Traffic({ size = 16, title, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-slot="icon"
      data-icon="traffic"
      {...props}
    >
      {title && <title>{title}</title>}
      <path
        className="in-[.identity-rows]:text-chart-5"
        d="M6.6 3.8V20m-4.3-4.45L6.6 20l4.3-4.45"
      />
      <path
        className="in-[.identity-rows]:text-chart-2"
        d="M17.4 20.2V4m-4.3 4.45L17.4 4l4.3 4.45"
      />
    </svg>
  )
}

export const ServerMap: Icon = adapt(MapIcon, "ServerMap")
// A bridge is several ports made one network: a group, not a stack.
export const Bridge: Icon = adapt(RectangleGroupIcon, "Bridge")
export const Route: Icon = adapt(MapIcon, "Route")
export const Globe: Icon = adapt(GlobeAltIcon, "Globe")
export const Database: Icon = adapt(CircleStackIcon, "Database")
export const Layout: Icon = adapt(RectangleGroupIcon, "Layout")
export const Table: Icon = adapt(TableCellsIcon, "Table")
export const ListOrdered: Icon = adapt(NumberedListIcon, "ListOrdered")
export const ListUnordered: Icon = adapt(ListBulletIcon, "ListUnordered")
export const Monorepo: Icon = adapt(Square3Stack3DIcon, "Monorepo")
export const GridMasonry: Icon = adapt(RectangleStackIcon, "GridMasonry")
export const Box: Icon = adapt(CubeIcon, "Box")
export const Layers: Icon = adapt(Square2StackIcon, "Layers")
export const Puzzle: Icon = adapt(PuzzlePieceIcon, "Puzzle")
export const Archive: Icon = adapt(ArchiveBoxIcon, "Archive")
export const Terminal: Icon = adapt(CommandLineIcon, "Terminal")
export const TerminalWindow: Icon = adapt(WindowIcon, "TerminalWindow")
export const Logs: Icon = adapt(QueueListIcon, "Logs")
export const Rss: Icon = adapt(RssIcon, "Rss")
export const Notes: Icon = adapt(ClipboardDocumentListIcon, "Notes")

/* Messages. E-mail is a protocol a dozen providers speak rather than a
   product, so an e-mail channel keeps a glyph where a Discord or a Slack one
   draws its own logo — the argument §14 makes for S3. `PaperAirplane` is a
   message leaving: the verb that sends a test delivery, not a kind of thing. */
export const Envelope: Icon = adapt(EnvelopeIcon, "Envelope")
export const PaperAirplane: Icon = adapt(PaperAirplaneIcon, "PaperAirplane")

/* git and deployment. Heroicons draws no git glyphs, so these are the nearest
   true things: a branch is connected nodes coming apart (`Share`), a merge the
   same nodes coming together, a commit the short hash it is shown as, a pull
   request the review conversation, a new branch a plus. */
export const GitBranch: Icon = adapt(ShareIcon, "GitBranch")
export const GitCommit: Icon = adapt(HashtagIcon, "GitCommit")
export const GitMerge: Icon = adapt(ArrowsPointingInIcon, "GitMerge")
export const GitPullRequest: Icon = adapt(ChatBubbleLeftRightIcon, "GitPullRequest")
export const ChatBubble: Icon = adapt(ChatBubbleLeftIcon, "ChatBubble")
export const BranchPlus: Icon = adapt(SquaresPlusIcon, "BranchPlus")
export const GitTag: Icon = adapt(TagIcon, "GitTag")

/* GitHub's own brand mark, drawn inline — no icon set ships brand logos, and
   a generic glyph beside the word "GitHub" reads as a different product. */
export const GitHubMark: Icon = function GitHubMark({ size = 16, ...props }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden {...props}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.4 7.4 0 0 1 2-.27c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  )
}

/* Security. There is one shield drawing with a check and one with an
   exclamation — `Shield`, `ShieldCheck` and `FirewallCheck` are the former,
   `ShieldOff` the latter. A prompt in a padlock identifies SSH. The key belongs
   to its Add a key action. */
export const Shield: Icon = adapt(ShieldCheckIcon, "Shield")
export const ShieldCheck: Icon = adapt(ShieldCheckIcon, "ShieldCheck")
export const ShieldOff: Icon = adapt(ShieldExclamationIcon, "ShieldOff")
export const FirewallCheck: Icon = adapt(ShieldCheckIcon, "FirewallCheck")
export function SecureConnection({ size = 16, title, ...props }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-slot="icon"
      data-icon="secure-connection"
      {...props}
    >
      {title && <title>{title}</title>}
      <path d="M7 9V7a5 5 0 0 1 10 0v2" />
      <rect x="2.6" y="9" width="18.8" height="12.6" rx="2.8" />
      <path className="in-[.identity-rows]:text-chart-2" d="m7.3 12.8 2.8 2.5-2.8 2.5m6 0h3.3" />
    </svg>
  )
}

export const LockClosed: Icon = adapt(LockClosedIcon, "LockClosed")
export const LockOpen: Icon = adapt(LockOpenIcon, "LockOpen")
export const Key: Icon = adapt(KeyIcon, "Key")
export const Inspect: Icon = adapt(MagnifyingGlassCircleIcon, "Inspect")
export const Crosshair: Icon = adapt(ViewfinderCircleIcon, "Crosshair")
export const SignIn: Icon = adapt(ArrowRightEndOnRectangleIcon, "SignIn")

/* People and the account menu. Signing out is leaving, so the arrow points at
   the door on the left; signing in points in from the right. */
export const Users: Icon = adapt(UsersIcon, "Users")
export const UserPlus: Icon = adapt(UserPlusIcon, "UserPlus")
export const UserMinus: Icon = adapt(UserMinusIcon, "UserMinus")
export const UserSettings: Icon = adapt(UserCircleIcon, "UserSettings")
export const Logout: Icon = adapt(ArrowLeftStartOnRectangleIcon, "Logout")
export const Home: Icon = adapt(HomeIcon, "Home")
export const DesktopDevice: Icon = adapt(ComputerDesktopIcon, "DesktopDevice")
export const PhoneDevice: Icon = adapt(DevicePhoneMobileIcon, "PhoneDevice")
export const TabletDevice: Icon = adapt(DeviceTabletIcon, "TabletDevice")

/* Appearance and view controls. `BlendMode` is the appearance page: the swatch
   is a light/dark drawing, where a painter's palette promises a colour picker
   this product does not have. A pinned session is a bookmark — the thing kept
   where you left it. */
export const BlendMode: Icon = adapt(SwatchIcon, "BlendMode")
export const Eye: Icon = adapt(EyeIcon, "Eye")
export const EyeOff: Icon = adapt(EyeSlashIcon, "EyeOff")
export const Star: Icon = adapt(StarIcon, "Star")
export const StarFill: Icon = adapt(StarIcon, "StarFill")
export const Pin: Icon = adapt(BookmarkIcon, "Pin")
export const MoreHorizontal: Icon = adapt(EllipsisHorizontalIcon, "MoreHorizontal")
export const SettingsGear: Icon = adapt(Cog6ToothIcon, "SettingsGear")
export const SettingsSliders: Icon = adapt(AdjustmentsHorizontalIcon, "SettingsSliders")
export const BookOpen: Icon = adapt(BookOpenIcon, "BookOpen")
export const Link: Icon = adapt(LinkIcon, "Link")
export const Linked: Icon = adapt(LinkIcon, "Linked")

/* Generic file and folder chrome — the new-folder button, the empty-state
   sheet, the archive actions. The per-extension vocabulary (what a `.json` or
   a `.jpg` draws in a listing) is Material Design Icons in
   `files/file-icon.tsx`, not here. The `Acronym*` badges survive only where
   they are spent outside the file browser: `AcronymJson` marks JSON in the
   database pages, where it draws structured braces rather than a badge. */
export const File: Icon = adapt(DocumentIcon, "File")
export const FileText: Icon = adapt(DocumentTextIcon, "FileText")
export const FileZip: Icon = adapt(ArchiveBoxArrowDownIcon, "FileZip")
export const FolderClosed: Icon = adapt(FolderIcon, "FolderClosed")
export const FolderOpen: Icon = adapt(FolderOpenIcon, "FolderOpen")
export const FolderPlus: Icon = adapt(FolderPlusIcon, "FolderPlus")
export const PreviewDocument: Icon = adapt(DocumentMagnifyingGlassIcon, "PreviewDocument")
export const Image: Icon = adapt(PhotoIcon, "Image")
export const Video: Icon = adapt(FilmIcon, "Video")
export const Music: Icon = adapt(MusicalNoteIcon, "Music")
export const Location: Icon = adapt(MapPinIcon, "Location")
/** An organisation a person works at, as a profile names it. */
export const Building: Icon = adapt(BuildingOffice2Icon, "Building")
export const AcronymCsv: Icon = adapt(TableCellsIcon, "AcronymCsv")
export const AcronymJson: Icon = adapt(CodeBracketIcon, "AcronymJson")
export const AcronymMarkdown: Icon = adapt(DocumentTextIcon, "AcronymMarkdown")
