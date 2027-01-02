# Feedback

What says an action is happening or happened: toasts, progress in a dialog, the stages of a run,
and the consoles that show its lines.

**Members:** `notify` (`lib/toast.ts`) and `Toaster` (`ui/sonner.tsx`), `OperationProgress`
(`operation-progress.tsx`), `RunPhases`, `phaseStates` (`run-phases.tsx`), `RunTranscript`
(`run-transcript.tsx`), `TranscriptRow`, `useTranscriptDrip`, `jobLineToTranscript`, `streamKind`
(`transcript-line.tsx`), `ConsoleView` (`console-view.tsx`), `JobConsole`, `useJobConsole`,
`RecentJobs` (`job-console.tsx`), `EmbeddedLog` and `LogSection` (`components/logs/`), and the copy
tick `useCopy` ([Values](values.md)).

## Which one

| What happened | Use | Not |
| --- | --- | --- |
| An action finished or failed, away from where the reader is looking | `notify.success` / `notify.error(title, cause)` | `sonner` called directly (lint refuses it) |
| A copy worked, where a toast would cover what was copied | `useCopy`'s inline tick | a toast |
| A dialog's action is in flight | `OperationProgress` in the `Modal`'s footer | a spinner box in the body |
| A run is passing through stages | `RunPhases` | a spinner and a sentence |
| A run's or a job's lines | `RunTranscript` (a restart, an upgrade), `JobConsole` (a job that outlives the page), `ConsoleView` for a new console | a `<pre>` of the tail, a `Pane` of `<div>`s |
| A service's log at a page's foot | `EmbeddedLog` in a `LogSection` | a console inside a scrolling page on a phone |
| A wait with no count | `Sweep` ([States](states.md)) | a percentage the interface invented |

## notify and the Toaster

**Purpose.** One way to say that something finished, and one place it is drawn. `notify.error`
takes the error itself and unwraps it (`failureReason`), so a toast never reads "ApiError: …" or
"Could not save" with no reason.

**Anatomy.** A toast floats, so it is glass, the same sheet as a menu with the same 20px corner. Say
the result in the title.
`notify` uses `toastTitle` to place one decorative `message-mark` on the first line. Leave the
Sonner icon slot empty. Wrapped lines, the reason and the action start at the left edge under
the mark. A long message scrolls with its mark. The toast stands above the bottom stack
([overlays-confirm.md](overlays-confirm.md#the-bottom-stack-save-bar-and-docks)): its bottom edge
is `--bottom-stack` and a 12px gap, never under sonner's own 24px (16px on a phone) counted from
the top of a phone's home indicator (`safe-area-inset-bottom`), so a failure left standing never
covers a save bar's Save, a phone's tab bar, a dock or the indicator. When the stack's top
moves under a toast that is up (the save bar going after *Saved*), the toast slides with it over
`duration-base`, as the docks do.

It arrives unasked, and may arrive over the button a hand is on its way to. So it takes no press for its
first 600 ms (`--animate-arriving`): the press goes to what it covers. That is a delay and no movement, and
holds under reduced motion. A toast that is swiped away is without it, or Sonner's own animation would wait
as long and the toast be gone before it moved. A browser test that presses inside a toast waits for it, as Playwright's `click`
does by itself.

**The phone.** Keep the toast inside the safe edges, including in landscape. The first-line mark
sits beside the title. Title, reason and action use `text-body`. Only the message scrolls.
Close stays at the top right and a grey action has its own line. Both have a 44px minimum,
32px under a fine pointer from `sm` up. Sonner keeps the stack, live region and keyboard handling.

**Props.** `notify.success(title, options)`, `info`, `warning`, `error(title, cause, options)`,
`loading` and `dismiss(id)`. Pass the id returned by `loading` to the next `loading` call to
update progress without losing Cancel. Dismiss it before showing the result. `standing(kind, title,
{ id, description, action, onDismiss })` is for how the page is rather than for what happened: it stays until
it is dismissed, and given the `id` of the one that stands it changes its words in place. The one in the
product is the shell's `RememberedNotice`.

**How long.** A failure stays until it is dismissed; raised again with the same title and reason
it replaces its copy. Success, info and warning leave on the toaster's own timer (4 seconds). A
caller that knows better passes `duration`.

**Accessibility.** Toasts are announced politely; a failure the reader must act on is a `Notice` or
an `ErrorState` on the page, not only a toast.

**Enforced by** `no-restricted-imports` in `eslint.config.mjs` for the one entry point and
`tests/browser/phone-toasts.spec.ts` for type, safe edges, actions and room above Save.

## OperationProgress

**Purpose.** A dialog's action in flight, drawn at the foot of a `Modal`: the words take the free side
beside the buttons, and a thin track stands above them. A wait is
not a percentage: only a measured count fills the track; otherwise it sweeps.

**Use when** a dialog's verb runs for more than a moment (a restore, a bulk change). **Not** for a
run that outlives the dialog (a `JobConsole`), nor inside a page body.

## RunPhases

**Purpose.** Where a restart or an upgrade is, as the release path on a deployment draws it: one bar
per stage, coloured by what happened there, the stage at work sweeping and its name lit. The stages
are equal, because these runs record their phase and not how long each took.
Place the phase mark on the first line of its name. A long name can wrap under the mark
on a phone. Mark the current step with `aria-current="step"` and give each outcome in words.
`phaseStates(labels, at, outcome)` gives each stage its state: everything before `at` done, `at`
itself running or where the run failed, everything after waiting.

## RunTranscript, TranscriptRow and the drip

**Purpose.** A run's whole transcript in a console sized to be read: every line numbered, each of
`lib/transcript.ts`'s shapes drawn as itself, a step coloured by the service it builds, and a
failure washed where it happened rather than repeated in a banner. `TranscriptRow` is one line, the
same in `RunTranscript` and a deployment's `BuildConsole`.

**States.** Whole, not the tail: when the polled end says it was trimmed, the console reads the
whole file once and extends it from then on. While the run is live and the reader is at the end,
`useTranscriptDrip` lets a burst of lines out evenly over the frames that follow so the page does
not jump, each rising once (§11), and every line is on screen within `DRIP_LAG_MS` (300 ms) of the
batch that brought it, however fast the batches come; with reduced or paused motion they are simply
there. It used to let out a twenty-fourth of what it held a frame and, at its 400-line cap under a
steady build, stopped asking for frames and held the last 400 lines for as long as the reader
followed. `TranscriptRow gutter` takes `gutterCh` of the last number, so the number column is as
wide as the run needs.

**A deployment's build console** (`BuildConsole`) holds what its stream wrote in a
`TranscriptBuffer` (`components/deploy/transcript-buffer.ts`): events that follow the last are read
alone and appended, so a batch costs its own lines rather than the whole transcript, and a line
keeps its number when the oldest events go past the 5,000-event cap. The lines are memoised rows in
blocks of 100 (`ConsoleBlock`), each block `content-visibility: auto`, so a frame lays out the
blocks and the lines of the one growing rather than every line; the steps' running times tick on
their own clocks, so the page's second does not draw the console again. Find, a selection across
blocks, Copy, Download and the scroll position see one transcript.

The last block keeps its measured height, even when the reader pauses at the end. Estimating a
hundred lines for a batch of ten would send the scroll position past the end and back. While
*Follow* is on, a resize observer watches both the scroll area and its contents so the newest
line stays in view when output arrives, text wraps again or the reader returns from another pane.
A queued scroll event can arrive after the next batch. Pause only when the reader has moved at
least 32px up from the last position the console set and is also that far from the new end.
Returning to the end resumes *Follow*.

**Accessibility.** The lines are an `ol` of `li`, so a screen reader can count and step through
them. In the build console the blocks and their lists are `role="none"` and each line says
`role="listitem"`, so a step's list still holds only its lines.

## JobConsole

**Purpose.** Watching an operation that outlives the page (a certificate issuance, a package
upgrade): it attaches to a job by id and resumes from the last line it saw, so a dropped connection
costs nothing and a console opened late shows everything from the beginning. `RecentJobs` lists the
ones that ran recently, so a job started before lunch can be read after it.

`useJobs` shares one five-second read of `/jobs/`. While a write refreshes that list, an open
console keeps the previous reading and its Stop dialog. A running Compose or certbot job
continues to hold its controls until the replacement list reports that it finished.

**ConsoleView** (`components/console-view.tsx`) is the one console: `ConsoleView({ title, label?,
state: "running" | "ok" | "failed" | "cancelled", detail?, note?, lines: { key, line, prefix? }[],
dropped?, error?, empty?, onCancel?, onDismiss?, rise?, className? })`, each `line` a transcript
line. The header is the title, the state as a `Status` word spoken when it changes, and Stop or
Dismiss, whose words stand without a symbol on a phone so the title keeps the room. The well is one `max-h-80` `role="log"` region that follows the newest line, and its
lines are `TranscriptRow`s. `JobConsole` maps job lines with `jobLineToTranscript` (status becomes
a `note` heading, stderr a washed `warning`, the number is the job's `seq`). Compose uses `JobConsole` and
`RecentJobs`, with the action and service on each recent button. The console resumes by id after
the last sequence it saw. Docker's image build still uses `RunConsole` and `streamKind`. A running job carries
the Tag "Keeps running if you leave"; the recent list beside it is the way back. A new console
uses `ConsoleView`, not a `Pane` of `<div>`s.

## Log and request controls

Log lines and HTTP request rows use `ToolbarToggle` from `components/logs/toolbar-toggle.tsx`
for Pause, Colour, Copy and the other controls beside them. The label is always the accessible
name. The pane's width decides whether the words fit beside the icon. Use `grouped` for a
setting that stays selected. Its segment and the Time menu share `logSegment`. A command
keeps its own 44px press target on touch screens.

## EmbeddedLog

**Purpose.** A service's log at a page's foot (`components/logs/embedded-log.tsx`), under a
`LogSection` (the title, the hairline and the held skeleton). From `sm` it is the log read in
place through `service-logs.tsx`, at one of three heights (`LOG_PANE_SIZE`: section, sheet,
fill). On a phone it is a card per source that opens the Logs page on it (`logsPageHref`, with
`sourceSummary` as its line), because a console inside a scrolling page is the stacked box D12
rules out.

## The phone

A console is the pane's full height on a phone: one pane, never a short box inside a scrolling page
(see [Workbench](workbench.md)). Its head is one row there: the run's name, its state and Stop or
Dismiss. `ConsoleView`'s `note` (a job's "Keeps running if you leave") is drawn from `sm` up, so the
name has the room; a name still too long is cut at its end, whole on hover and in its accessible
name.

## Related

[States](states.md) (loading, `Sweep`, errors), [Overlays](overlays-confirm.md) (`Modal`'s footer),
[`../foundations/motion.md`](../foundations/motion.md) (a sweep means work; a rise means arrived),
[`../patterns/live-data.md`](../patterns/live-data.md).
