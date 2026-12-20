"use client"

import { useMemo, useState } from "react"
import { Eye, EyeOff, Layers } from "@/components/icons"
import { bytes, plural, relativeTime, timestamp } from "@/lib/format"
import type { ImageDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ShellWords } from "@/components/code"
import { Detail, DetailList } from "@/components/detail-list"
import { PaneHeader, Well } from "@/components/panel"
import { PaneBack, paneShown } from "@/components/phone-panes"
import { SearchInput } from "@/components/search-input"
import { Segments } from "@/components/segments"
import { EmptyNote, EmptyState } from "@/components/state"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  ROW_NAME,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  stickyTableHeader,
} from "@/components/ui/table"
import { MASK } from "@/components/docker/inspect"
import {
  maskSteps,
  openingStep,
  readSteps,
  shownSteps,
  verbHue,
  type ReadStep,
  type StepsView,
} from "@/components/docker/image-page-model"

/** A size with one decimal from a megabyte up, where the decimal tells two layers apart. */
const size = (n: number) => bytes(n, n >= 1024 * 1024 ? 1 : 0)

/**
 * How the image was built and where its size went, in one workbench.
 *
 * Layers and History were two views of the same steps: Layers a strip of the
 * image coloured by layer over a ranked list of the steps that hold bytes,
 * History every step as a table, each instruction opening whole in a
 * popover. They are one list now with a switch between the layers and every
 * step, and the step picked is read beside it in full (its instruction
 * coloured as a command, its build arguments, what it added and when), so a
 * row stays one line and nothing opens over the list.
 *
 * It is a workbench box (`flex min-h-0 flex-1 flex-col`, no frame): the page
 * gives it the space beside the view controls. On a phone
 * it is one pane: the list, and a step opens as a page with the way back.
 */
export function ImageLayersView({
  detail,
  initialView = "layers",
  initialStep,
  onRetry,
}: {
  detail: ImageDetail
  /** Where it opens: every step for the old `?tab=history` address. */
  initialView?: StepsView
  /** The step to open on, when the Overview named one. */
  initialStep?: number
  /** Reads the image again, for a history Docker could not read. */
  onRetry: () => void
}) {
  const read = useMemo(() => readSteps(detail.layers), [detail.layers])
  // A credential an instruction carries is masked until revealed, as it is
  // in Configuration; the filter reads what is drawn.
  const masking = useMemo(() => maskSteps(read.steps, MASK), [read.steps])
  const [revealed, setRevealed] = useState(false)
  const steps = revealed ? read.steps : masking.steps
  // An image whose steps hold no bytes at all has nothing for Layers to list.
  const [view, setView] = useState<StepsView>(read.sized === 0 ? "steps" : initialView)
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState<number | undefined>(initialStep)
  // On a phone the picked step is a page of its own over the list.
  const [opened, setOpened] = useState(initialStep !== undefined)
  const rows = useMemo(() => shownSteps(steps, view, query), [steps, view, query])
  const current =
    steps.find((step) => step.step === picked) ??
    steps.find((step) => step.step === openingStep(rows))

  if (steps.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
        {detail.historyError ? (
          <EmptyState
            icon={Layers}
            title="Docker could not read its history"
            description={<span className="font-mono text-hint">{detail.historyError}</span>}
            action={
              <Button size="sm" variant="outline" onClick={onRetry}>
                Retry
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={Layers}
            title="No build history"
            description="Docker kept no record of the steps that made this image."
          />
        )}
      </div>
    )
  }

  const pick = (step: number) => {
    setPicked(step)
    setOpened(true)
  }

  return (
    <div data-slot="image-layers" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PaneHeader className="min-h-11 flex-wrap gap-x-2 gap-y-1.5 px-3">
        <Segments
          size="inline"
          label="Steps listed"
          value={view}
          options={[
            ...(read.sized > 0 ? [{ value: "layers" as const, label: "Layers" }] : []),
            { value: "steps", label: "Every step" },
          ]}
          onChange={setView}
        />
        <SearchInput
          dense
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter instructions"
          aria-label="Filter the steps"
          containerClassName="max-sm:order-last max-sm:basis-full sm:w-60"
        />
        <span className="numeric ml-auto shrink-0 text-hint text-muted-foreground">
          {view === "layers"
            ? `${plural(read.sized, "layer")} · ${bytes(read.total)}`
            : plural(steps.length, "step")}
        </span>
        {(masking.masked > 0 || revealed) && (
          <Button
            size="xs"
            variant="ghost"
            title={
              revealed
                ? "Hide the values that look like credentials"
                : `${masking.masked} ${masking.masked === 1 ? "value looks" : "values look"} like a credential`
            }
            onClick={() => setRevealed((on) => !on)}
          >
            {revealed ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
            {revealed ? "Hide" : `Reveal ${masking.masked}`}
          </Button>
        )}
      </PaneHeader>

      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            "@container/steps min-h-0 min-w-0 flex-1 overflow-auto",
            paneShown(!opened, "tool"),
          )}
          data-slot="image-steps"
        >
          {rows.length === 0 ? (
            <EmptyNote className="px-4 py-6">
              No step matches &ldquo;{query.trim()}&rdquo;.
            </EmptyNote>
          ) : (
            <StepTable rows={rows} of={steps.length} current={current?.step} onPick={pick} />
          )}
        </div>
        {current && (
          <aside
            aria-label={`Step ${current.step}`}
            data-slot="image-step"
            className={cn(
              "flex min-h-0 w-full shrink-0 flex-col border-hairline @split/tool:w-[min(32rem,45cqw)] @split/tool:border-l",
              paneShown(opened, "tool"),
            )}
          >
            <StepDetail
              step={current}
              of={steps.length}
              back={
                <PaneBack until="tool" label="Back to the steps" onClick={() => setOpened(false)} />
              }
            />
          </aside>
        )}
      </div>
    </div>
  )
}

/**
 * The steps as a table read down its columns: which step, what it ran, when,
 * how much it added and what share of the image that is. One line a row in
 * every state; the picked row is the accent fill.
 */
function StepTable({
  rows,
  of,
  current,
  onPick,
}: {
  rows: ReadStep[]
  of: number
  current?: number
  onPick: (step: number) => void
}) {
  return (
    <Table className="table-fixed">
      <TableHeader className={stickyTableHeader}>
        <TableRow>
          <TableHead className="w-14 pl-4">Step</TableHead>
          <TableHead>Instruction</TableHead>
          <TableHead className="w-28 @max-lg/steps:hidden">Built</TableHead>
          <TableHead className="w-24 text-right">Adds</TableHead>
          <TableHead className="w-16 pr-4 text-right @max-sm/steps:hidden">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((step) => (
          <TableRow
            key={step.step}
            data-state={step.step === current ? "selected" : undefined}
            onActivate={() => onPick(step.step)}
          >
            <TableCell className="numeric py-2 pl-4 text-muted-foreground">{step.step}</TableCell>
            <TableCell className="py-2">
              <button
                type="button"
                {...ROW_NAME}
                aria-label={`Step ${step.step} of ${of}: ${instructionWords(step)}`}
                aria-current={step.step === current ? "true" : undefined}
                onClick={() => onPick(step.step)}
                className="block max-w-full min-w-0 truncate rounded-sm text-left font-mono text-xs focus-ring"
              >
                <Instruction step={step} />
              </button>
            </TableCell>
            <TableCell
              className="py-2 text-muted-foreground @max-lg/steps:hidden"
              title={stamp(step.created)}
            >
              {Date.parse(step.created) > 0 ? relativeTime(step.created) : "—"}
            </TableCell>
            <TableCell
              className={cn("numeric py-2 text-right", step.size <= 0 && "text-muted-foreground")}
            >
              {step.size > 0 ? size(step.size) : "—"}
            </TableCell>
            <TableCell className="numeric py-2 pr-4 text-right text-muted-foreground @max-sm/steps:hidden">
              {step.share === undefined ? "" : sharePercent(step.share)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

/**
 * A step's instruction on one line: its verb in its hue, then what it was
 * given. The two are parted by a space, not a margin, so the words a reader
 * copies and the name a screen reader compares read "RUN apk", not "RUNapk".
 */
function Instruction({ step }: { step: ReadStep }) {
  if (!step.verb && !step.rest) {
    return <span className="text-muted-foreground">no instruction recorded</span>
  }
  return (
    <>
      {step.verb && (
        <>
          <span className="font-medium" style={{ color: verbHue(step.verb) }}>
            {step.verb}
          </span>{" "}
        </>
      )}
      {step.rest}
    </>
  )
}

/** The picked step read in full, in the pane beside the list. */
function StepDetail({
  step,
  of,
  back,
}: {
  step: ReadStep
  of: number
  /** The way back to the list, drawn on a phone only. */
  back: React.ReactNode
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex min-w-0 flex-col gap-4 px-4 py-4 md:px-5">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-1">
            {back}
            <h2 className="flex min-w-0 items-baseline gap-2 text-title font-semibold">
              Step {step.step}
              <span className="numeric text-hint font-normal text-muted-foreground">of {of}</span>
            </h2>
          </div>
          <p className="numeric text-body text-muted-foreground">
            {step.size > 0 ? (
              <>
                <span className="font-medium text-foreground">adds {size(step.size)}</span>
                {step.share !== undefined && ` · ${sharePercent(step.share)} of the layers`}
              </>
            ) : (
              "adds nothing to the size"
            )}
            {Date.parse(step.created) > 0 && (
              <span title={stamp(step.created)}> · built {relativeTime(step.created)}</span>
            )}
          </p>
        </div>
        <Well
          aria-label="Instruction"
          className="max-h-none font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
        >
          {step.verb && (
            <>
              <span className="font-medium" style={{ color: verbHue(step.verb) }}>
                {step.verb}
              </span>{" "}
            </>
          )}
          {step.verb === "RUN" ? (
            <ShellWords command={step.rest} className="inline" />
          ) : (
            step.rest || instructionWords(step)
          )}
        </Well>
        {step.args && step.args.length > 0 && (
          <section aria-label="Build arguments" className="flex min-w-0 flex-col gap-2">
            <h3 className="text-body font-medium">Build arguments</h3>
            <DetailList ruled size="body">
              {step.args.map((arg) => {
                const eq = arg.indexOf("=")
                return (
                  <Detail key={arg} label={eq > 0 ? arg.slice(0, eq) : arg} mono>
                    <span className="break-all">{eq > 0 ? arg.slice(eq + 1) : ""}</span>
                  </Detail>
                )
              })}
            </DetailList>
          </section>
        )}
        {step.comment && step.comment !== step.rest && (
          <p className="font-mono text-hint break-all text-muted-foreground">{step.comment}</p>
        )}
        {step.tags && step.tags.length > 0 && (
          <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-body text-muted-foreground">
            Ends
            {step.tags.map((tag) => (
              <Tag key={tag} mono>
                {tag}
              </Tag>
            ))}
          </p>
        )}
      </div>
    </div>
  )
}

function instructionWords(step: ReadStep) {
  return [step.verb, step.rest].filter(Boolean).join(" ") || "no instruction recorded"
}

function stamp(created: string) {
  return Date.parse(created) > 0 ? timestamp(created) : undefined
}

function sharePercent(share: number) {
  const percent = share * 100
  return percent > 0 && percent < 1 ? "<1%" : `${Math.round(percent)}%`
}
