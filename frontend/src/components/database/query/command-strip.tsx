"use client"

import { MenuItemText } from "@/components/ui/menu-item-text"

import { ChevronDown, Play, Route } from "@/components/icons"
import { cn } from "@/lib/utils"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { TextShimmer } from "@/components/ui/text-shimmer"
import type { Standing } from "@/components/database/query/editor"
import { riskWord, type Gate } from "@/components/database/query/gate"
import { useKeyNames } from "@/components/database/query/keys"
import { ROW_LIMITS } from "@/components/database/query/results"
import { elapsedText, type Run } from "@/components/database/query/run-model"
import type { Risk } from "@/components/database/query/types"
import { useElapsed } from "@/hooks/use-elapsed"
import { RunningCommand } from "@/components/database/kit/running-command"

const LIMITS = ROW_LIMITS.map((limit) => ({
  value: String(limit),
  label: limit.toLocaleString("en-US"),
}))

// Compact faces share a 44px line on touch. Each chevron needs that much
// width of its own too, so opening the menu cannot take a press on Run.
const COMMAND_GROUP = "flex shrink-0 items-center pointer-coarse:min-h-11"
const MENU_TRIGGER =
  "h-7 rounded-l-none px-1 max-sm:h-8 pointer-coarse:min-w-11 pointer-coarse:after:inset-x-0"

/** What Run would send, in a few words: "Selection", "Statement 2 of 5, lines 4–14". */
export function standingWords(standing: Standing): string {
  if (!standing.target) return ""
  if (standing.target.scope === "selection") return "Selection"
  const [first, last] = standing.lines ?? [0, 0]
  if (standing.of > 1) {
    return `Statement ${standing.at} of ${standing.of}${last > first ? `, lines ${first}–${last}` : ""}`
  }
  // A body that runs on is worth its reach even when it is the only statement.
  return standing.runsOn && last > first ? `Lines ${first}–${last}` : ""
}

/**
 * A body that runs on past where it looks as if it ends, said where Run is:
 * what its engine ends one at, for the reader who did not mean it to.
 */
export const RUNS_ON = {
  plsql: {
    words: "Runs to the end: no / after it",
    why: "A PL/SQL block, or a CREATE PROCEDURE, FUNCTION, PACKAGE, TRIGGER or TYPE, ends at a line holding only /. Nothing ends this one, so the rest of the text is part of it.",
  },
  routine: {
    words: "Runs on past its END",
    why: "SQL Server takes everything up to the next GO into the body of a procedure, function or trigger. End it with ; after its END, or with GO on a line of its own.",
  },
} as const

/**
 * The editor's commands, between the statement and what it returns.
 *
 * Run is the one brand-faced command of the page, and Explain the one verb
 * beside it: how many rows come back is chosen in Run's own menu, and Format
 * and Save are words in the frame head's menu (and keys in the editor). While a statement is out it
 * gives its place to Cancel and a clock, so the control under the reader's
 * hand is always the one that applies. Beside it the strip says what Run
 * would send and what the server makes of it — and, for a statement the role
 * or the connection will not take, why not, before the press rather than
 * after it.
 */
export function CommandStrip({
  standing,
  advice,
  verdict,
  run,
  checking,
  canRun,
  canAnalyze,
  canCancel,
  canTransact,
  transaction,
  onTransaction,
  limit,
  onLimit,
  onRun,
  onCancel,
  onExplain,
  empty,
  children,
}: {
  standing: Standing
  /** The server's reading of what Run would send, when it is of exactly that text. */
  advice: Risk | undefined
  /** What that reading means for this reader. */
  verdict: Gate | undefined
  /** This tab's run, while it is out. */
  run: Run | undefined
  checking: boolean
  canRun: boolean
  canAnalyze: boolean
  canCancel: boolean
  canTransact: boolean
  transaction: boolean
  onTransaction: (on: boolean) => void
  limit: number
  onLimit: (limit: number) => void
  onRun: (all: boolean) => void
  onCancel: () => void
  onExplain: (analyze: boolean) => void
  /** The editor holds nothing to run. */
  empty: boolean
  children?: React.ReactNode
}) {
  const keys = useKeyNames()
  const running = run?.phase === "running"
  const refused = verdict && !verdict.run ? verdict.why : undefined
  const words = standingWords(standing)
  const runsOn = standing.runsOn ? RUNS_ON[standing.runsOn] : undefined
  return (
    <div
      data-slot="query-commands"
      className="relative flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-y border-hairline bg-surface-header px-2 py-1 @max-xl/short-db:compact-toolbar @max-2xs/db:compact-toolbar pointer-coarse:py-0 @max-xl/short-db:[&_button]:min-h-11 @max-2xs/db:[&_button]:min-h-11"
    >
      {canRun &&
        (running ? (
          <RunningControls run={run} canCancel={canCancel} onCancel={onCancel} />
        ) : (
          <div className={COMMAND_GROUP}>
            <Button
              size="sm"
              className="h-7 rounded-r-none px-2.5 max-sm:h-8"
              disabled={empty || refused !== undefined}
              pending={checking}
              title={keys.run}
              onClick={() => onRun(false)}
            >
              <Play />
              Run
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  aria-label="More ways to run"
                  className={cn(MENU_TRIGGER, "border-l border-brand-foreground/20")}
                  // What refuses the statement refuses the text it is part of.
                  disabled={empty || refused !== undefined}
                >
                  <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent phoneTitle="Run options" align="start" className="w-72">
                <DropdownMenuItem onSelect={() => onRun(false)}>
                  <span className="flex-1">Run the selection or statement</span>
                  <span className="text-hint text-muted-foreground">{keys.run}</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onRun(true)}>
                  <span className="flex-1">Run everything</span>
                  <span className="text-hint text-muted-foreground">{keys.runAll}</span>
                </DropdownMenuItem>
                {canTransact && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuCheckboxItem
                      checked={transaction}
                      onSelect={(event) => event.preventDefault()}
                      onCheckedChange={(checked) => onTransaction(checked === true)}
                    >
                      Several statements as one transaction
                    </DropdownMenuCheckboxItem>
                  </>
                )}
                {/* How many rows a statement brings back is a way of running
                    it, so it is chosen here, not on a row of its own beside
                    the command. */}
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Rows per statement</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={String(limit)}
                  onValueChange={(value) => onLimit(Number(value))}
                >
                  {LIMITS.map((option) => (
                    <DropdownMenuRadioItem key={option.value} value={option.value}>
                      {option.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        ))}

      <div className={COMMAND_GROUP}>
        <Button
          size="xs"
          variant="outline"
          aria-label="Explain"
          className={cn("h-7 max-sm:h-8", canAnalyze && "rounded-r-none")}
          disabled={empty}
          onClick={() => onExplain(false)}
        >
          <Route />
          Explain
        </Button>
        {canAnalyze && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="xs"
                variant="outline"
                aria-label="More ways to explain"
                className={cn(MENU_TRIGGER, "border-l-0")}
                disabled={empty}
              >
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-72">
              <DropdownMenuItem onSelect={() => onExplain(false)}>
                <MenuItemText
                  hint={<span className="text-hint text-muted-foreground">runs nothing</span>}
                >
                  <span className="flex-1">Explain</span>
                </MenuItemText>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onExplain(true)}>
                <MenuItemText
                  hint={<span className="text-hint text-muted-foreground">runs the statement</span>}
                >
                  <span className="flex-1">Explain and measure</span>
                </MenuItemText>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <div
        aria-live="polite"
        className={cn(
          "ml-auto flex min-w-0 items-center justify-end gap-2 text-hint text-muted-foreground",
          // A sentence takes what is left of the line and is cut there, rather
          // than dropping to a line of its own under the commands.
          (!canRun || refused || runsOn) && "flex-1 basis-40",
        )}
      >
        {!canRun && (
          <span className="min-w-0 truncate">
            Your role reads this database and may not run statements.
          </span>
        )}
        {canRun && refused && (
          <span data-slot="run-refused" className="min-w-0 truncate text-warning" title={refused}>
            {refused}
          </span>
        )}
        {canRun && !refused && words && <span className="shrink-0 max-sm:hidden">{words}</span>}
        {canRun && !refused && runsOn && (
          <span data-slot="runs-on" className="min-w-0 truncate text-warning" title={runsOn.why}>
            {runsOn.words}
          </span>
        )}
        {canRun && !refused && advice && (
          <Tag
            tone={
              advice.level === "critical" ? "danger" : advice.destructive ? "warning" : "default"
            }
            title={advice.reasons.join("; ") || "It only reads"}
          >
            {riskWord(advice)}
          </Tag>
        )}
      </div>
      {children}
    </div>
  )
}

/** Stop in Run's place while the statement is out, with how long it has been. */
function RunningControls({
  run,
  canCancel,
  onCancel,
}: {
  run: Run
  canCancel: boolean
  onCancel: () => void
}) {
  const elapsed = useElapsed(run.startedAt)
  return (
    <div className={cn(COMMAND_GROUP, "gap-2")}>
      {canCancel && (
        <RunningCommand
          stopping={run.cancelling}
          onStop={onCancel}
          className="h-7 px-2.5 max-sm:h-8"
        />
      )}
      <span role="status" className="flex items-center gap-1.5 text-xs">
        <TextShimmer>
          {run.cancelling ? "Stopping…" : run.fetching ? "Fetching…" : "Running…"}
        </TextShimmer>
        <span className="numeric text-muted-foreground">{elapsedText(elapsed)}</span>
      </span>
    </div>
  )
}
