"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { ChevronDown, ChevronRight, Eye, EyeOff } from "@/components/icons"
import { useAuth } from "@/hooks/use-auth"
import type { ContainerDetail } from "@/lib/types"
import { cn } from "@/lib/utils"
import { CopyAction, CopyButton } from "@/components/copy"
import { IconAction } from "@/components/icon-action"
import { SearchInput } from "@/components/search-input"
import { Section } from "@/components/section"
import { EmptyNote } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table"
import { CODE } from "@/components/code"
import { envKind, type EnvKind } from "@/components/docker/container"
import {
  dotenv,
  ENV_MASK,
  envGroups,
  envMatches,
  type EnvRow,
} from "@/components/docker/container-env"
import { Definition } from "@/components/docker/explain"

/** Each kind's value in the hue the product already gives it in code (`CODE`). */
const KIND_HUE: Record<EnvKind, string> = {
  credential: "text-muted-foreground",
  address: CODE.path,
  path: CODE.path,
  flag: CODE.literal,
  number: CODE.number,
  text: CODE.string,
}

/**
 * A container's environment: what it was given first, since that is what a
 * reader opens the tab to check, and what its image already set (PATH, LANG,
 * the runtime's version) folded into one line under it that opens on demand.
 *
 * Where to change them is the title line's verb: a compose service's
 * environment lives in its stack's compose file, a standalone container's in
 * its own configuration (`onConfigure`, the page's Configuration tab). Both are
 * an administrator's (editing the compose file, replacing the container), so
 * below one the verb is not offered.
 *
 * It was a framed table of every variable with kind chips over it and a
 * sentence about credentials, the image's twenty defaults mixed in among the
 * three the container was given.
 */
export function ContainerEnvironmentTab({
  detail,
  onConfigure,
}: {
  detail: Pick<ContainerDetail, "id" | "env" | "imageEnv" | "composeStack">
  /** Opens the page's Configuration tab; without it the verb links there. */
  onConfigure?: () => void
}) {
  const { can } = useAuth()
  return (
    <EnvironmentSection
      // Docker sends no list for a container whose image set none.
      env={detail.env ?? []}
      imageEnv={detail.imageEnv}
      label="Set for this container"
      empty="No environment variables."
      explained
      verb={can("system.admin") && <EditVerb detail={detail} onConfigure={onConfigure} />}
    />
  )
}

/**
 * An environment as every page with one reads it — a container's, a
 * process's, a service unit's: a section with the count, Copy as a `.env`
 * and the page's own verb on its title line, a filter, then the variables.
 * With `imageEnv` (a container's), what the image already set is folded into
 * one line under the rest.
 *
 * Every row is one line at every width and in every state: a credential's
 * value is masked, and its reveal puts the value in the mask's place, cut to
 * the line, rather than wrapping it under the name. The filter never searches
 * a masked value, and Copy hands over a `.env` with the masks still in it.
 */
export function EnvironmentSection({
  env,
  imageEnv,
  label,
  empty,
  explained,
  scope,
  verb,
}: {
  env: string[]
  /** The names the image already set to the same value; a container's only. */
  imageEnv?: string[]
  /** The table's name: what the variables are, "Set for this container". */
  label: string
  /** The one line said when there are none. */
  empty: string
  /** Docker's definition of a container's variables beside the title; a container's only. */
  explained?: boolean
  /**
   * Whose environment it is, after the title in the quiet ink, where the
   * page reads one of several ("worker #0"); the reasoning goes in its title.
   */
  scope?: React.ReactNode
  /** The page's verb on the title line: where the variables are changed. */
  verb?: React.ReactNode
}) {
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState("")
  const [opened, setOpened] = useState(false)
  const { own, image } = useMemo(() => envGroups(env, imageEnv), [env, imageEnv])
  const needle = query.trim()
  const shows = (row: EnvRow) => envMatches(row, needle, revealed.has(row.name))
  const ownShown = own.filter(shows)
  const imageShown = image.filter(shows)
  const toggle = (name: string) =>
    setRevealed((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      return next
    })

  return (
    <Section
      title={
        <span className="inline-flex items-center gap-1.5">
          Environment
          {scope && <span className="font-normal text-muted-foreground">{scope}</span>}
          {explained && <Definition name="env" />}
        </span>
      }
      count={
        needle && ownShown.length !== own.length
          ? `${ownShown.length} of ${own.length}`
          : own.length
      }
      actions={
        <div className="flex items-center gap-2 pointer-coarse:min-h-11">
          {own.length > 0 && (
            <CopyButton text={dotenv(own, (name) => revealed.has(name))} label="Copy as .env" />
          )}
          {verb}
        </div>
      }
    >
      {env.length === 0 ? (
        <EmptyNote>{empty}</EmptyNote>
      ) : (
        <div data-testid="container-env" className="flex min-w-0 flex-col gap-3">
          <SearchInput
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter by name or value"
            aria-label="Filter the environment"
            className="sm:max-w-sm"
            // A page's box takes a phone toolbar's whole row (`basis-full`);
            // in this column that basis is the height, and on a process,
            // service or PM2 page, whose column has one, the box swallowed
            // it and cut the variables under it to two rows.
            containerClassName="max-sm:basis-auto"
          />
          {own.length === 0 ? (
            <EmptyNote>Nothing set beyond the image&rsquo;s defaults.</EmptyNote>
          ) : ownShown.length > 0 ? (
            <EnvTable label={label} rows={ownShown} revealed={revealed} onToggle={toggle} />
          ) : null}
          {image.length > 0 && (
            <ImageDefaults
              rows={imageShown}
              total={image.length}
              opened={opened}
              onOpen={() => setOpened(!opened)}
              revealed={revealed}
              onToggle={toggle}
            />
          )}
          {needle && ownShown.length === 0 && imageShown.length === 0 && (
            <EmptyNote>Nothing in the environment matches.</EmptyNote>
          )}
        </div>
      )}
    </Section>
  )
}

/** Where the variables are changed: the stack's compose file, or this container's configuration. */
function EditVerb({
  detail,
  onConfigure,
}: {
  detail: Pick<ContainerDetail, "id" | "composeStack">
  onConfigure?: () => void
}) {
  if (detail.composeStack)
    return (
      <Button asChild size="xs" variant="outline">
        <Link
          href={`/docker/stacks/${encodeURIComponent(detail.composeStack)}?tab=compose`}
          aria-label={`Edit in ${detail.composeStack}'s compose file`}
        >
          Edit
        </Link>
      </Button>
    )
  if (onConfigure)
    return (
      <Button size="xs" variant="outline" onClick={onConfigure} aria-label="Edit in Configuration">
        Edit
      </Button>
    )
  return (
    <Button asChild size="xs" variant="outline">
      <Link
        href={`/docker/containers/${detail.id}?tab=configure`}
        aria-label="Edit in Configuration"
      >
        Edit
      </Link>
    </Button>
  )
}

/**
 * The image's defaults as one quiet line that opens into their rows. A filter
 * says how many of them it matched while they are folded, so a name typed in
 * the box is never only behind the fold without a word.
 */
function ImageDefaults({
  rows,
  total,
  opened,
  onOpen,
  revealed,
  onToggle,
}: {
  rows: EnvRow[]
  total: number
  opened: boolean
  onOpen: () => void
  revealed: ReadonlySet<string>
  onToggle: (name: string) => void
}) {
  const Chevron = opened ? ChevronDown : ChevronRight
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <button
        type="button"
        aria-expanded={opened}
        onClick={onOpen}
        className="hit-area flex h-9 min-w-0 items-center gap-2 rounded-md px-2 text-left text-hint text-muted-foreground focus-ring transition-colors hover:bg-row-hover hover:text-foreground"
      >
        <Chevron aria-hidden className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium">
          {rows.length === total ? total : `${rows.length} of ${total}`} from the image
        </span>
        <span className="min-w-0 truncate font-mono text-faint">
          {rows.map((row) => row.name).join(" ")}
        </span>
      </button>
      {opened && rows.length > 0 && (
        <EnvTable
          label="The image's defaults"
          rows={rows}
          revealed={revealed}
          onToggle={onToggle}
          quiet
        />
      )}
    </div>
  )
}

/**
 * Name, value and the row's copy and reveal, one line per row from `sm`; on
 * a phone the value sits under the name in the same cell, so every row there
 * is two lines and the table never scrolls sideways.
 */
function EnvTable({
  label,
  rows,
  revealed,
  onToggle,
  quiet,
}: {
  label: string
  rows: EnvRow[]
  revealed: ReadonlySet<string>
  onToggle: (name: string) => void
  /** The image's defaults: names in the secondary ink. */
  quiet?: boolean
}) {
  return (
    <Table aria-label={label} className="table-fixed">
      <colgroup>
        <col className="sm:w-[36%]" />
        <col className="max-sm:hidden" />
        <col className="w-22 pointer-coarse:w-26" />
      </colgroup>
      <TableBody>
        {rows.map((row) => {
          const shown = !row.secret || (revealed.has(row.name) && !row.withheld)
          const value = <EnvValue row={row} shown={shown} />
          return (
            <TableRow key={row.line} data-slot="env-row" className="group">
              <TableCell className="py-2 pl-0 font-mono">
                <span
                  title={row.name}
                  className={cn(
                    "block truncate",
                    quiet ? "text-muted-foreground" : "text-foreground",
                  )}
                >
                  {row.name}
                </span>
                <span className="block truncate sm:hidden">{value}</span>
              </TableCell>
              <TableCell className="py-2 font-mono max-sm:hidden">
                <span className="block truncate">{value}</span>
              </TableCell>
              <TableCell className="py-0 pr-0 text-right">
                <RowActions row={row} shown={shown} onToggle={onToggle} />
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

function EnvValue({ row, shown }: { row: EnvRow; shown: boolean }) {
  if (row.withheld)
    return (
      <span className="text-muted-foreground" title="Only an administrator sees this value">
        hidden
      </span>
    )
  if (!shown)
    return (
      <span className="text-muted-foreground select-none" aria-label="masked">
        {ENV_MASK}
      </span>
    )
  if (!row.value) return <span className="text-muted-foreground">empty</span>
  return (
    <span title={row.value} className={KIND_HUE[envKind(row.value, false)]}>
      {row.value}
    </span>
  )
}

/**
 * Copy hands over the value without putting it on screen, the common case for
 * a credential pasted into a client; it goes to the clipboard and nowhere
 * else. Reveal puts it in the mask's place. A value the server withheld has
 * neither: there is nothing here to copy.
 */
function RowActions({
  row,
  shown,
  onToggle,
}: {
  row: EnvRow
  shown: boolean
  onToggle: (name: string) => void
}) {
  if (row.withheld) return null
  return (
    <span className="inline-flex h-8 items-center gap-0.5 pointer-coarse:gap-1 pointer-coarse:pr-0.5">
      <CopyAction text={row.value} label={`Copy ${row.name}`} reveal={!row.secret} />
      {row.secret && (
        <IconAction
          label={`${shown ? "Hide" : "Reveal"} ${row.name}`}
          onClick={() => onToggle(row.name)}
        >
          {shown ? <EyeOff /> : <Eye />}
        </IconAction>
      )}
    </span>
  )
}
