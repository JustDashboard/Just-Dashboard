"use client"

import { Pencil, Play, Trash } from "@/components/icons"
import {
  defaultSessionMode,
  osLabel,
  reachability,
  sessionHref,
  sessionModeHref,
  type RdComputerView,
} from "@/lib/remote-desktop"
import { cn } from "@/lib/utils"
import { ChoiceRow } from "@/components/choice-row"
import { Status } from "@/components/status-dot"
import { VerbMenu, type VerbSpec } from "@/components/verbs"
import { ComputerMark, reachTone } from "@/components/remote-desktop/marks"
import {
  roundTrip,
  signInAddress,
  signInGap,
  stateDetail,
  stateWord,
  waysIn,
} from "@/components/remote-desktop/computer-reading"

/**
 * One computer on the Remote Desktop page, as a card you open: a press
 * anywhere on it opens the screen, in the computer's own mode.
 *
 * Left to right it answers what the reader asks before connecting, in the
 * columns the Docker overview's containers keep: which machine (its
 * system's mark, its name over the ways the card opens it and where the
 * dashboard signs in), whether it can be opened now (a dot and a word, over
 * how long its session has run, when it was last used or when the tailnet
 * last saw it), and how far it is (the round trip over its path).
 *
 * No arrow and no Connect button: the operator found both said what the card
 * already does (11 Dec 2026). The other way in, Control for a Mac that opens
 * in Stream and Stream for a PC that opens in Control, or setting Stream up,
 * is in the menu with Edit and Remove. A computer in a session runs a light
 * round its edge.
 *
 * Compact cards put the round trip after the name. Leave room below the
 * state for what the session will stop to ask for, even at large type.
 */
export function ComputerRow({
  computer,
  index,
  now,
  onEdit,
  onRemove,
}: {
  computer: RdComputerView
  index: number
  now: number
  onEdit: () => void
  onRemove: () => void
}) {
  const reach = reachability(computer)
  const state = stateWord(reach)
  const detail = stateDetail(computer, reach, now)
  const trip = roundTrip(computer, reach)
  const gap = signInGap(computer)
  const off = reach.kind === "offline"
  const status = (
    <Status
      tone={reachTone(reach)}
      live={reach.kind === "live"}
      label={state}
      className="shrink-0"
    />
  )
  return (
    <ChoiceRow
      index={index}
      href={sessionHref(computer.id)}
      verb={`Connect to ${computer.name}`}
      busy={reach.kind === "live"}
      leading={
        <span role="img" aria-label={osLabel(computer.os)} title={osLabel(computer.os)}>
          <ComputerMark os={computer.os} size="sm" className={cn(off && "opacity-60")} />
        </span>
      }
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span
            className="min-w-0 truncate @max-3xs/choice:wrap-anywhere @max-3xs/choice:whitespace-normal"
            title={computer.name}
          >
            {computer.name}
          </span>
          {trip && (
            <span className="numeric ml-auto shrink-0 pl-1 font-mono text-hint font-normal text-muted-foreground sm:@lg/choice:hidden">
              {trip.trip}
            </span>
          )}
        </span>
      }
      description={
        <>
          {/* What is not saved keeps its place at the line's end, and the
              ways in and the address give way: beside the sidebar on a
              tablet the line has half a screen, and the warning was the
              part cut off. */}
          <span
            data-slot="computer-ways"
            className="flex min-w-0 max-sm:hidden @max-lg/choice:hidden"
          >
            <span className="min-w-0 truncate">
              {waysIn(computer)} · <span className="font-mono">{signInAddress(computer)}</span>
            </span>
            {gap && (
              <span data-slot="computer-gap" className="shrink-0 whitespace-pre text-warning">
                {" · "}
                {gap}
              </span>
            )}
          </span>
          <span
            data-slot="computer-line"
            className="flex min-w-0 items-center gap-1.5 @max-xs/choice:flex-col @max-xs/choice:items-start @max-xs/choice:gap-y-0 sm:@lg/choice:hidden"
            title={reach.label}
          >
            {status}
            <span
              className={cn(
                "min-w-0 truncate @max-xs/choice:wrap-anywhere @max-xs/choice:whitespace-normal",
                gap && "text-warning",
              )}
            >
              <span className="@max-xs/choice:hidden">· </span>
              {gap ?? detail}
            </span>
          </span>
        </>
      }
      trailing={
        <span className="flex items-center gap-4 max-sm:hidden @max-lg/choice:hidden">
          <span
            data-slot="computer-state"
            data-state={reach.kind}
            className="w-36 min-w-0"
            title={reach.label}
          >
            {/* The word on a row of 20px and the line under it at 16, so the
                column is as tall as the name over its line and the card
                stands at its ghost's height. */}
            <span className="flex h-5 items-center">{status}</span>
            <span className="numeric block truncate text-hint leading-4 text-muted-foreground">
              {detail}
            </span>
          </span>
          <span data-slot="computer-trip" className="w-16 text-right">
            <span className="numeric block font-mono text-body leading-5">{trip?.trip ?? " "}</span>
            <span className="numeric block truncate text-hint leading-4 text-muted-foreground">
              {trip?.path ?? " "}
            </span>
          </span>
        </span>
      }
      actions={
        <VerbMenu
          label={`Actions for ${computer.name}`}
          verbs={computerVerbs(computer, onEdit, onRemove)}
        />
      }
    />
  )
}

/**
 * The card's menu: the way in the card does not take, then Edit and Remove.
 * A computer paired with Sunshine names both modes, so the one a press takes
 * is there by name too; one that is not offers to set Stream up, which is
 * where the session's Stream mode starts.
 */
export function computerVerbs(
  computer: RdComputerView,
  onEdit: () => void,
  onRemove: () => void,
): VerbSpec[] {
  const ways: VerbSpec[] = computer.streamPaired
    ? (defaultSessionMode(computer) === "stream"
        ? (["stream", "control"] as const)
        : (["control", "stream"] as const)
      ).map((mode) => ({
        key: mode,
        label: mode === "stream" ? "Open in Stream" : "Open in Control",
        icon: Play,
        href: sessionModeHref(computer.id, mode),
        internal: true,
      }))
    : [
        {
          key: "stream",
          label: "Set up Stream",
          icon: Play,
          href: sessionModeHref(computer.id, "stream"),
          internal: true,
        },
      ]
  return [
    ...ways,
    { key: "edit", label: "Edit", icon: Pencil, run: onEdit },
    { key: "remove", label: "Remove", icon: Trash, run: onRemove, danger: true },
  ]
}
