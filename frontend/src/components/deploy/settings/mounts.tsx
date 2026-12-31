"use client"

import { useId } from "react"
import { ArrowRight, LockClosed, LockOpen, Servers, Trash } from "@/components/icons"
import { ownershipTip } from "@/components/deploy/settings/domain-rows"
import { Explain } from "@/components/explain"
import { cn } from "@/lib/utils"
import type { DeploymentConfiguration } from "@/lib/types"
import { Field } from "@/components/form"
import { EmptyState } from "@/components/state"
import { IconAction } from "@/components/icon-action"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
  InputGroupToggle,
} from "@/components/ui/input-group"
import { Select, SelectItem } from "@/components/ui/select"
import { MountMark } from "@/components/deploy/vocabulary"

/**
 * The runtime mount editor: a mount is the same three fields and a Remove
 * wherever a plan asks for one, so it is named once rather than redrawn per
 * caller.
 *
 * It was a framed box per mount inside a framed card — four labelled fields,
 * a lone "Read only" label over a switch on a baseline of its own, and a red
 * bin — and nothing on it said whether a source was a named volume or a
 * directory on this server, which is the one thing that decides what the
 * data is and where it lives. Each mount is one row now: drawn as what it
 * is (the folder in the colour Files gave it, or the volume as the product
 * whose data it keeps), the source with what kind of thing it names at its
 * end — live as it is typed, by the engine's own rule — an arrow into the
 * container, and the container path with read-only as the binary inside
 * its edge (§7). Who owns it is its second line; what the live release found
 * there is the Storage page's own list under the editor, said once.
 */
export type MountValue = NonNullable<DeploymentConfiguration["runtime"]["mounts"]>[number]

export function emptyMount(): MountValue {
  return { source: "", target: "", ownership: "linked" }
}

type Ownership = MountValue["ownership"]

/** What ownership means for a mount, a volume or a name when the project is removed — from the removal plan. */
export const OWNERSHIP: Record<Ownership, { word: string; hint: string }> = {
  managed: { word: "Managed", hint: "removed with the project" },
  linked: { word: "Linked", hint: "never removed" },
  observed: { word: "Observed", hint: "watched only; never removed" },
}

/**
 * Ownership uses the shared select; removal consequences stay beside the chosen
 * value, or with `quiet`, where the select shares a line with other controls,
 * in its tooltip and accessible description.
 */
export function OwnershipSelect<T extends Ownership>({
  value,
  onChange,
  label,
  options = Object.keys(OWNERSHIP) as T[],
  disabled,
  quiet,
  className,
}: {
  value: T
  onChange: (value: T) => void
  /** The trigger's accessible name, naming what is owned. */
  label: string
  options?: T[]
  disabled?: boolean
  quiet?: boolean
  className?: string
}) {
  const descriptionId = useId()
  const picker = (
    <Select
      value={value}
      onValueChange={(next) => onChange(next as T)}
      disabled={disabled}
      aria-label={label}
      aria-describedby={descriptionId}
      // Wide enough for the longest word, so the rows' selects line up.
      className={cn(quiet && "w-28")}
    >
      {options.map((ownership) => (
        <SelectItem key={ownership} value={ownership}>
          {OWNERSHIP[ownership].word}
        </SelectItem>
      ))}
    </Select>
  )
  return (
    <div className={cn("flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1", className)}>
      {quiet ? (
        // Leave the trigger's open state to the select.
        <Explain face="wrap" tip={ownershipTip(options.map((option) => OWNERSHIP[option]))}>
          <span className="inline-flex">{picker}</span>
        </Explain>
      ) : (
        picker
      )}
      <span id={descriptionId} className={quiet ? "sr-only" : "text-hint text-muted-foreground"}>
        {OWNERSHIP[value].hint}
      </span>
    </div>
  )
}

/** The engine's rule: an absolute source is a path on this server, anything else a volume. */
export function mountKind(source: string) {
  return source.startsWith("/") ? "host path" : "volume"
}

export function MountRows({
  mounts,
  onChange,
  readOnly,
  idPrefix = "mount",
  // The title already says there are none; this says what that costs.
  emptyLabel = "Whatever the container writes is gone on its next release.",
  rowError,
  product,
  headOnce,
}: {
  mounts: MountValue[]
  onChange: (next: MountValue[]) => void
  readOnly?: boolean
  idPrefix?: string
  emptyLabel?: string
  /** The message a save refused for this mount, when it named the mount but no sub-field. */
  rowError?: (index: number) => string | undefined
  /** The product whose data a named volume keeps — the container's image, when it names one. */
  product?: string
  /**
   * Name the two columns once, over the first row, where a row's fields stand
   * side by side; under that width, and for a caller that leaves this out,
   * every row carries its own labels.
   */
  headOnce?: boolean
}) {
  // A later row's label is still the field's name for a screen reader.
  const head = (label: string, index: number) =>
    headOnce && index > 0 ? <span className="@xl:sr-only">{label}</span> : label
  if (mounts.length === 0)
    return <EmptyState icon={Servers} title="No persistent mounts" description={emptyLabel} />
  const change = (index: number, next: Partial<MountValue>) =>
    onChange(mounts.map((item, i) => (i === index ? { ...item, ...next } : item)))
  return (
    <ul aria-label="Mounts" className="@container divide-y divide-hairline">
      {mounts.map((mount, index) => {
        const source = mount.source.trim()
        const kind = source ? mountKind(source) : undefined
        return (
          // A row rises as it is added (§11's *arrived*) rather than snapping
          // in under the button that added it.
          <li
            key={index}
            className="grid min-w-0 animate-rise grid-cols-[2rem_minmax(0,1fr)_auto] items-end gap-x-3 gap-y-3 py-4 first:pt-0 @xl:grid-cols-[2rem_minmax(0,1fr)_0.875rem_minmax(0,1fr)_auto]"
          >
            <span key={kind ?? "none"} className="row-start-1 mb-0.5 flex animate-rise">
              <MountMark source={source} product={source ? product : undefined} />
            </span>
            <Field
              label={head("Source", index)}
              htmlFor={`${idPrefix}-source-${index}`}
              className="row-start-1 @max-3xs:col-span-full @max-3xs:row-start-2"
            >
              <InputGroup className="@max-3xs:h-auto! @max-3xs:flex-wrap">
                <InputGroupInput
                  id={`${idPrefix}-source-${index}`}
                  value={mount.source}
                  readOnly={readOnly}
                  placeholder="api-data or /srv/uploads"
                  onChange={(event) => change(index, { source: event.target.value })}
                  className="font-mono @max-3xs:min-h-11 @max-3xs:basis-full"
                />
                {/* Keyed on the kind, so the word rises when "/" turns a
                    volume into a host path and not on every letter typed. */}
                {kind && (
                  <InputGroupAddon
                    align="inline-end"
                    className="@max-3xs:w-full @max-3xs:border-t @max-3xs:border-l-0 @max-3xs:py-1"
                  >
                    <InputGroupText key={kind} className="animate-rise">
                      {kind}
                    </InputGroupText>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </Field>
            <ArrowRight
              aria-hidden
              className="row-start-1 mb-3 hidden size-3.5 text-muted-foreground @xl:block"
            />
            <Field
              label={head("Container path", index)}
              htmlFor={`${idPrefix}-target-${index}`}
              // The toggle keeps only its mark on phones. Its state belongs
              // over the lock, leaving the path the full width of the field.
              trailing={
                <span className="text-hint text-muted-foreground sm:hidden">
                  {mount.readOnly ? "Read only" : "Writable"}
                </span>
              }
              className="col-[2/span_2] row-start-2 @max-3xs:col-span-full @max-3xs:row-start-3 @xl:col-[4] @xl:row-start-1"
            >
              <InputGroup>
                <InputGroupInput
                  id={`${idPrefix}-target-${index}`}
                  value={mount.target}
                  readOnly={readOnly}
                  placeholder="/data"
                  onChange={(event) => change(index, { target: event.target.value })}
                  className="font-mono"
                />
                <InputGroupAddon align="inline-end" className="gap-0 p-0">
                  <InputGroupToggle
                    icon={mount.readOnly ? LockClosed : LockOpen}
                    label="Read only"
                    aria-label="Read only"
                    pressed={Boolean(mount.readOnly)}
                    onPressedChange={(pressed) => change(index, { readOnly: pressed })}
                    disabled={readOnly}
                  />
                </InputGroupAddon>
              </InputGroup>
            </Field>
            <span className="col-start-3 row-start-1 flex @xl:col-start-5">
              {!readOnly && (
                <IconAction
                  label={`Remove mount ${mount.target || index + 1}`}
                  onClick={() => onChange(mounts.filter((_, i) => i !== index))}
                  className="size-9 text-muted-foreground hover:text-destructive"
                >
                  <Trash />
                </IconAction>
              )}
            </span>
            {/* One shorthand per width: a start and a span given as two
                utilities lose the start to the wider width's span, which sets
                the whole grid-column and put this line under the mark. */}
            <OwnershipSelect
              value={mount.ownership}
              onChange={(ownership) => change(index, { ownership })}
              label={`Ownership of ${mount.target || `mount ${index + 1}`}`}
              disabled={readOnly}
              className="col-[2/span_2] row-start-3 @max-3xs:col-span-full @max-3xs:row-start-4 @xl:col-[2/span_4] @xl:row-start-2"
            />
            {rowError?.(index) && (
              <p
                role="alert"
                className="col-span-full animate-rise pl-11 text-hint text-destructive @max-3xs:pl-0"
              >
                {rowError(index)}
              </p>
            )}
          </li>
        )
      })}
    </ul>
  )
}
