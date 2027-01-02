"use client"

import { useLayoutEffect, useRef } from "react"
import { useComparisonTable } from "@/hooks/use-comparison-table"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useBreakpoint } from "@/lib/breakpoints"
import { bytes, plural } from "@/lib/format"
import type { InstalledPackage, PackageInventory } from "@/lib/types"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { ArrowUpDown, Puzzle } from "@/components/icons"
import { packageHref } from "@/components/packages/inventory"
import { PackageMark, PackageVersions, VersionTo } from "@/components/packages/marks"
import { SoftwareMenu } from "@/components/packages/software-menu"
import type { usePackageFilter } from "@/components/packages/use-package-filter"
import { Panel } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { EmptyState } from "@/components/state"
import { StatusDot } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"
import {
  ROW_NAME,
  stickyTableHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

// A host can have thousands of packages. Search and scope still cover all of them.
const MAX_ROWS = 400

export function InstalledView({
  data,
  list,
}: {
  data: PackageInventory
  list: ReturnType<typeof usePackageFilter>
}) {
  const router = useRouter()
  const [measure, fits] = useComparisonTable(46)
  const wide = useBreakpoint("lg") && fits
  const scopes = useRef<HTMLDivElement>(null)
  const {
    query,
    setQuery,
    scope,
    setScope,
    knowsExplicit,
    bySize,
    setBySize,
    software,
    setSoftware,
    rows,
  } = list
  // A return from the package restores the query and the selected scope.
  // Move only the strip, leaving the list's saved vertical position alone.
  useLayoutEffect(() => {
    const strip = scopes.current
    const chip = strip?.querySelector<HTMLElement>("[data-selected]")
    if (!strip || !chip) return
    const reveal = () => {
      const bounds = strip.getBoundingClientRect()
      const item = chip.getBoundingClientRect()
      if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left
      else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    observer.observe(chip)
    return () => observer.disconnect()
  }, [scope, knowsExplicit, data.securityCount])
  const showAll = (key = "") => {
    setSoftware(key)
    setScope("all")
    setQuery("")
  }
  const packages = rows.slice(0, MAX_ROWS)
  const filtered = Boolean(query || software || scope !== "all")
  return (
    <Panel ref={measure} aria-label="Installed software" className="gap-4">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-3">
          <SearchInput
            clearable
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Name, description or section"
            aria-label="Find installed packages"
            containerClassName="sm:w-80"
          />
          <SoftwareMenu
            packages={data.packages}
            software={software}
            onSoftware={(key) => {
              // A software group includes its dependencies, even with a search in place.
              if (key) showAll(key)
              else setSoftware("")
            }}
          />
          <span className="ml-auto flex min-w-0 items-center gap-3">
            <span role="status" className="numeric text-hint text-muted-foreground max-sm:hidden">
              {(query || software) && plural(rows.length, "match", "matches")}
            </span>
            <Button
              variant="outline"
              size="sm"
              aria-pressed={bySize}
              onClick={() => setBySize((v) => !v)}
            >
              <ArrowUpDown className="size-3.5" />
              {bySize ? "Largest first" : "By name"}
            </Button>
          </span>
        </div>
        <ChipStrip ref={scopes} aria-label="Installed package filters">
          {(data.securityCount > 0 || scope === "security") && (
            <FilterChip selected={scope === "security"} onClick={() => setScope("security")}>
              Security <ChipCount className="text-warning">{data.securityCount}</ChipCount>
            </FilterChip>
          )}
          {knowsExplicit && (
            <FilterChip selected={scope === "explicit"} onClick={() => setScope("explicit")}>
              Installed by hand <ChipCount>{data.explicitCount}</ChipCount>
            </FilterChip>
          )}
          <FilterChip selected={scope === "all"} onClick={() => setScope("all")}>
            Everything <ChipCount>{data.packages.length}</ChipCount>
          </FilterChip>
          {knowsExplicit && (
            <FilterChip
              selected={scope === "dependencies"}
              onClick={() => setScope("dependencies")}
            >
              Dependencies <ChipCount>{data.packages.length - data.explicitCount}</ChipCount>
            </FilterChip>
          )}
          <FilterChip selected={scope === "upgradable"} onClick={() => setScope("upgradable")}>
            Behind <ChipCount>{data.upgradeCount}</ChipCount>
          </FilterChip>
        </ChipStrip>
      </div>
      {packages.length === 0 ? (
        <EmptyState
          icon={Puzzle}
          title={filtered ? "No matching packages" : "No installed packages"}
          action={
            filtered ? (
              <Button size="sm" variant="outline" onClick={() => showAll()}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : wide ? (
        <PackageTable packages={packages} onOpen={(name) => router.push(packageHref(name))} />
      ) : (
        <PackageCards packages={packages} />
      )}
      {rows.length > MAX_ROWS && (
        <p className="text-center text-hint text-muted-foreground">
          Showing the first {MAX_ROWS} of {rows.length.toLocaleString()}. Narrow the search to see
          the rest.
        </p>
      )}
    </Panel>
  )
}

/** A package as the software it is, then its name: the way into its page. */
function PackageName({
  name,
  section,
  summary,
}: {
  name: string
  section?: string
  summary?: string
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5" title={summary}>
      <PackageMark name={name} section={section} />
      <Link
        href={packageHref(name)}
        prefetch={false}
        {...ROW_NAME}
        className="max-w-full min-w-0 truncate rounded-sm font-mono text-body font-medium focus-ring hover:underline"
      >
        {name}
      </Link>
    </div>
  )
}

/**
 * The installed packages as a table read down its columns: which are behind,
 * which are large. One line a row. The description a row used to carry under
 * its name is the row's title and the first fact on the package's page, and
 * the size is a figure in its column: a bar under each, scaled to the largest
 * package on screen, re-drew every row when a filter changed.
 */
function PackageTable({
  packages,
  onOpen,
}: {
  packages: InstalledPackage[]
  onOpen: (name: string) => void
}) {
  return (
    <Table
      className="table-fixed [&_tr>:first-child]:pl-0 [&_tr>:last-child]:pr-0"
      containerClassName="overflow-visible"
      aria-label="Installed packages"
    >
      <TableHeader className={stickyTableHeader}>
        <TableRow>
          <TableHead>Package</TableHead>
          <TableHead className="w-[22%]">Installed</TableHead>
          <TableHead className="w-[22%]">Available</TableHead>
          <TableHead className="w-24 text-right max-xl:pr-0">Size</TableHead>
          <TableHead className="hidden w-36 text-right xl:table-cell">Properties</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {packages.map((p) => (
          <TableRow
            key={p.name}
            data-workspace-item={p.name}
            data-workspace-name={p.name}
            onActivate={() => onOpen(p.name)}
          >
            <TableCell>
              <PackageName name={p.name} section={p.section} summary={p.summary} />
            </TableCell>
            <TableCell className="truncate font-mono text-muted-foreground" title={p.version}>
              {p.version}
            </TableCell>
            {/* The pending version beside the installed one, its changed part
                in ink and amber only where it is a security fix: a column that
                is amber for every behind package says nothing about which
                ones matter. */}
            <TableCell title={p.upgradable}>
              {p.upgradable ? (
                <VersionTo
                  from={p.version}
                  to={p.upgradable}
                  security={p.security}
                  className="block truncate"
                />
              ) : (
                <span className="text-faint">—</span>
              )}
            </TableCell>
            <TableCell className="numeric text-right text-muted-foreground max-xl:pr-0">
              {p.size ? bytes(p.size) : "—"}
            </TableCell>
            {/* The row's fixed properties at its edge, side by side on the
                row's one line. */}
            <TableCell className="hidden text-right xl:table-cell">
              <PackageProperties item={p} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

function PackageProperties({ item }: { item: InstalledPackage }) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-center justify-end gap-1">
      {item.security && <Tag tone="warning">security</Tag>}
      {item.essential && <Tag>essential</Tag>}
    </span>
  )
}

/** A version pair needs its own line. With just one version, keep the
 * essential mark there so long kernel package names can use the title. */
function PackageCards({ packages }: { packages: InstalledPackage[] }) {
  return (
    <ChoiceList aria-label="Installed packages">
      {packages.map((p) => {
        const besideVersion = p.essential && !p.security && !p.upgradable
        const versions = (
          <PackageVersions from={p.version} to={p.upgradable} security={p.security} />
        )
        return (
          <ChoiceRow
            key={p.name}
            workspaceItem={{ id: p.name, name: p.name }}
            leading={
              <span className="relative flex">
                <PackageMark name={p.name} section={p.section} />
                {p.upgradable && <StatusDot tone={p.security ? "warning" : "notice"} corner />}
              </span>
            }
            title={
              <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span
                  className="min-w-0 font-mono wrap-anywhere whitespace-normal"
                  title={p.summary}
                >
                  {p.name}
                </span>
                {besideVersion ? null : p.security || p.essential ? (
                  <PackageProperties item={p} />
                ) : p.size ? (
                  <span className="numeric shrink-0 text-hint font-normal text-muted-foreground">
                    {bytes(p.size)}
                  </span>
                ) : null}
              </span>
            }
            verb={p.name}
            description={
              besideVersion ? (
                <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  {versions}
                  <PackageProperties item={p} />
                </span>
              ) : (
                versions
              )
            }
            href={packageHref(p.name)}
          />
        )
      })}
    </ChoiceList>
  )
}
