"use client"

import { useMemo } from "react"
import Link from "next/link"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { ArrowCircleUp, ChevronDown, ShieldCheck } from "@/components/icons"
import { packageHref } from "@/components/packages/inventory"
import { OriginFact, PackageMark, VersionTo } from "@/components/packages/marks"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Stale } from "@/components/stale"
import { EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { useAuth } from "@/hooks/use-auth"
import type { PollState } from "@/hooks/use-poll"
import { relativeTime } from "@/lib/format"
import type { InstalledPackage, UpdateReport } from "@/lib/types"

/** The verdict itself opens the explanation. A long list of kernels never
 * pushes the inventory down or hides the other views. */
export function RebootStatus({ packages = [] }: { packages?: string[] }) {
  const { can } = useAuth()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="hit-area inline-flex items-center gap-1 rounded-sm text-warning focus-ring hover:underline"
        >
          <Status verdict="warning" label="Reboot required" className="text-body" />
          <ChevronDown aria-hidden className="size-3" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Reboot required"
        collisionPadding={12}
        className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col gap-3 overflow-y-auto"
      >
        <PopoverHeader>
          <PopoverTitle>Reboot required</PopoverTitle>
          <PopoverDescription>
            Restart the server manually to finish applying these updates.
          </PopoverDescription>
        </PopoverHeader>
        {packages.length > 0 && (
          <ul
            aria-label="Packages awaiting reboot"
            className="divide-y divide-hairline border-y border-hairline"
          >
            {packages.map((name) => (
              <li key={name}>
                <Link
                  href={packageHref(name)}
                  className="block rounded-sm py-2 font-mono text-hint break-all focus-ring hover:underline pointer-coarse:py-3.5"
                >
                  {name}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {can("terminal") && (
          <Button size="sm" variant="outline" asChild>
            <Link href="/terminal">Open terminal</Link>
          </Button>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function UpdatesView({
  updates,
  installed,
  onUpgrade,
  applying,
}: {
  updates: PollState<UpdateReport>
  installed: InstalledPackage[]
  onUpgrade?: (securityOnly: boolean) => void
  applying: boolean
}) {
  const { data: report, error, refresh } = updates
  const sections = useMemo(() => new Map(installed.map((p) => [p.name, p.section])), [installed])
  if (!report)
    return error ? (
      <ErrorState what="available updates" error={error} onRetry={refresh} />
    ) : (
      <ChoiceListSkeleton rows={3} />
    )
  if (!report.available)
    return <EmptyState icon={ShieldCheck} title="Update checks are unavailable" />
  const count = report.packages.length
  const security = report.securityFiltering && report.securityCount > 0
  // Put fixes first without reordering the manager's list within either group.
  const rows = security
    ? [...report.packages].sort((a, b) => Number(b.security) - Number(a.security))
    : report.packages
  return (
    <Panel plain>
      <PanelHeader
        title="Available updates"
        count={
          report.lastChecked && (
            <span className="max-sm:hidden">Checked {relativeTime(report.lastChecked)}</span>
          )
        }
        actions={
          onUpgrade && (
            <>
              {security && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={applying}
                  onClick={() => onUpgrade(true)}
                >
                  <ShieldCheck className="size-4" /> Install security updates
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                disabled={applying}
                onClick={() => onUpgrade(false)}
              >
                <ArrowCircleUp className="size-4" /> Upgrade all {count}
              </Button>
            </>
          )
        }
      />
      <PanelBody flush className="space-y-3">
        <Stale form="strip" subject="updates" error={error} onRetry={refresh} />
        {!report.securityFiltering && (
          <p className="text-hint text-muted-foreground">
            This package manager does not identify security updates.
          </p>
        )}
        {count === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title={error ? "No updates at the last check" : "Everything is up to date"}
          />
        ) : (
          <ChoiceList aria-label="Packages behind">
            {rows.map((p) => (
              <ChoiceRow
                key={p.name}
                workspaceItem={{ id: p.name, name: p.name }}
                href={packageHref(p.name)}
                leading={<PackageMark name={p.name} section={sections.get(p.name)} />}
                title={<span className="font-mono">{p.name}</span>}
                verb={p.name}
                description={
                  <>
                    {p.current && (
                      <span className="mr-1.5 hidden font-mono sm:inline">{p.current} →</span>
                    )}
                    <VersionTo from={p.current} to={p.candidate} security={p.security} />
                  </>
                }
                trailing={
                  <>
                    {p.security && <Status verdict="warning" label="Security" />}
                    <span className="hidden w-60 pl-4 text-hint text-muted-foreground md:block">
                      <OriginFact origin={p.origin} className="max-w-full align-middle" />
                    </span>
                  </>
                }
              />
            ))}
          </ChoiceList>
        )}
      </PanelBody>
    </Panel>
  )
}
