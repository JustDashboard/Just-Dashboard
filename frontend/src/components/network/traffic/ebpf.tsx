"use client"

import { TextLink } from "@/components/inline-link"
import { StaleNotice } from "@/components/stale"
import Link from "@/components/link"
import { useSearchParams } from "next/navigation"
import { get } from "@/lib/api"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { EBPFView } from "@/lib/types"
import type { EBPFPlatform } from "@/lib/network/traffic"
import { useSessionState } from "@/lib/view-state"

import { usePoll } from "@/hooks/use-poll"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { RowList, Row } from "@/components/row-list"
import { SearchInput, SearchInputSkeleton } from "@/components/search-input"
import { ErrorState, Notice } from "@/components/state"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { Tag } from "@/components/tag"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { InstallHandoff, InstallFollowUp } from "@/components/install-handoff"
import { LinkGlyph } from "@/components/network/marks"
import { programHref } from "./address"
import { spanFromParams } from "./span"
import { ebpfWords } from "./words"

const num = (value: number) => value.toLocaleString()

/**
 * The eBPF programs loaded into this kernel, read with `bpftool` and drawn as
 * an inventory: each program with its type, when it was loaded and what it
 * holds, and what is attached to which device. Everything here is what the
 * kernel reports at the moment — systemd's cgroup filters, an XDP program on
 * the uplink, whatever Cilium or a tracer loaded — and nothing is a probe
 * this dashboard runs. Without `bpftool` the view says what it would read and
 * offers the package, as every absent tool here does.
 *
 * It opened on four tiles. The program count is the table's own and its
 * chips'; the locked memory, the device attachments and the cgroup
 * attachments are one line of words over the table, with what the kernel
 * offers eBPF — JIT, unprivileged loading, BTF, the bpf filesystem — under
 * it. The table stays a table: an inventory of what may be hundreds of
 * programs is read down its columns, one line each, the name the way in.
 *
 * The type chips are filters and the type is in the address (`?type=`), so a
 * program's page knows which list it was opened from. Run counts are drawn
 * only where the kernel keeps them (`bpf_stats_enabled`): a column of zeros
 * would read as programs that never ran. A program opens its own page — its
 * maps, every place it is attached and its cost per run — and the programs of
 * the dashboard's own kernel observer are marked as such.
 */
export function EBPFPrograms() {
  const ebpf = usePoll<EBPFView>((signal) => get("/network/ebpf", undefined, signal), 30_000)
  const params = useSearchParams()
  const span = spanFromParams(params)
  const [query, setQuery] = useSessionState("network.traffic.programs.query", "")
  const type = params.get("type") ?? undefined
  const setType = (next: string | undefined) => {
    const url = new URL(window.location.href)
    if (next) url.searchParams.set("type", next)
    else url.searchParams.delete("type")
    window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  }

  if (!ebpf.data) {
    return ebpf.error ? (
      <ErrorState error={ebpf.error} onRetry={ebpf.refresh} retryable />
    ) : (
      <Panel aria-label="eBPF programs">
        <PanelHeader title="Programs" />
        <PanelBody className="flex flex-col gap-4">
          <span aria-hidden className="flex flex-col gap-2">
            <Skeleton className="my-0.5 h-3.5 w-2/3" />
            <Skeleton className="my-0.5 h-3 w-1/2" />
          </span>
          <span aria-hidden>
            <SearchInputSkeleton />
          </span>
          <Panel framed aria-hidden>
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="flex h-10 items-center gap-6 px-5">
                <Skeleton className="h-3 w-10" />
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-3 w-40" />
              </div>
            ))}
          </Panel>
        </PanelBody>
      </Panel>
    )
  }
  const view = ebpf.data
  const warning = (
    <StaleNotice
      error={ebpf.error}
      refresh={ebpf.refresh}
      lastSuccess={ebpf.lastSuccess}
      reading="eBPF inventory"
    />
  )
  if (!view.installed) {
    return (
      <div className="flex min-w-0 flex-col gap-4">
        {warning}
        <InstallHandoff
          pkg={view.package ?? "bpftool"}
          products={["linux"]}
          title="bpftool is not installed"
          description="The kernel runs eBPF programs for its firewalls, tracers and packet filters; bpftool is the tool that lists them. Once it is in, what is loaded and where it is attached appears here."
          onInstalled={ebpf.refresh}
        />
      </div>
    )
  }
  const known = view.byType.some((t) => t.type === type) ? type : undefined
  const needle = query.trim().toLowerCase()
  const programs = view.programs.filter(
    (p) =>
      (!known || p.type === known) &&
      (!needle ||
        (p.name ?? "").toLowerCase().includes(needle) ||
        p.type.toLowerCase().includes(needle) ||
        String(p.id).includes(needle)),
  )
  const stats = view.bpfStatsEnabled
  const observer = new Set(view.observerProgramIds ?? [])

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Panel aria-label="eBPF programs">
        <PanelHeader
          title="Programs"
          actions={
            <span className="numeric text-hint text-muted-foreground">
              {known || needle
                ? `${programs.length} of ${view.total}`
                : plural(view.total, "program")}
            </span>
          }
        />
        <PanelBody className="flex flex-col gap-4">
          {warning}
          <InstallFollowUp pkg={view.package ?? "bpftool"} />
          {view.error && <Notice title="bpftool reported a problem">{view.error}</Notice>}
          <div className="flex min-w-0 flex-col gap-1">
            <p className="numeric text-body" aria-label="eBPF inventory">
              {ebpfWords(view)}
            </p>
            {view.platform && <PlatformFacts platform={view.platform} />}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <SearchInput
              clearable
              aria-label="Search eBPF programs"
              placeholder="Name, type or ID"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {view.byType.length > 1 && (
              <ChipStrip bleed={false}>
                <FilterChip selected={known === undefined} onClick={() => setType(undefined)}>
                  All <ChipCount>{view.total}</ChipCount>
                </FilterChip>
                {view.byType.map((t) => (
                  <FilterChip
                    key={t.type}
                    selected={known === t.type}
                    onClick={() => setType(known === t.type ? undefined : t.type)}
                  >
                    <span className="font-id">{t.type}</span> <ChipCount>{t.count}</ChipCount>
                  </FilterChip>
                ))}
              </ChipStrip>
            )}
          </div>
          <Panel framed>
            <PanelBody flush>
              <Table containerClassName="max-h-[32rem]" aria-label="Loaded eBPF programs">
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-right">ID</TableHead>
                    <TableHead className="max-sm:hidden">Type</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead className="max-md:hidden">Loaded</TableHead>
                    <TableHead className="text-right">Memory</TableHead>
                    {stats && <TableHead className="text-right">Runs</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {needle && programs.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={stats ? 6 : 5} className="text-muted-foreground">
                        No program matches.
                      </TableCell>
                    </TableRow>
                  )}
                  {programs.map((p) => (
                    <TableRow key={p.id}>
                      <TableCell className="numeric text-right font-id text-muted-foreground">
                        {p.id}
                      </TableCell>
                      <TableCell className="font-id whitespace-nowrap max-sm:hidden">
                        {p.type}
                      </TableCell>
                      <TableCell className="w-full max-w-0">
                        <span className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
                          <Link
                            href={programHref(p.id, known, span)}
                            data-workspace-item={`program:${p.id}`}
                            aria-label={`${p.name || "unnamed"}, program ${p.id}`}
                            // The tail of a j reaches left of its line, where the ellipsis's own
                            // clip would cut it.
                            className="-ml-0.5 min-w-0 truncate rounded-sm pl-0.5 underline-offset-4 focus-ring hover:underline"
                          >
                            {p.name ? (
                              <span className="font-id">{p.name}</span>
                            ) : (
                              <span className="text-muted-foreground">unnamed</span>
                            )}
                          </Link>
                          {observer.has(p.id) && (
                            <Tag className="shrink-0 max-sm:hidden">
                              this dashboard&rsquo;s observer
                            </Tag>
                          )}
                          {p.owners && p.owners.length > 0 && (
                            <span className="min-w-0 truncate text-hint text-muted-foreground max-sm:hidden">
                              {p.owners.join(", ")}
                            </span>
                          )}
                        </span>
                        {/* A phone has the name's column and little else: the
                          type and whose it is are the line under the name. */}
                        <span className="block truncate text-hint text-muted-foreground sm:hidden">
                          <span className="font-id">{p.type}</span>
                          {observer.has(p.id) && " · this dashboard’s observer"}
                          {p.owners && p.owners.length > 0 && ` · ${p.owners.join(", ")}`}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground max-md:hidden">
                        {p.loadedAt ? relativeTime(p.loadedAt) : "—"}
                      </TableCell>
                      <TableCell className="numeric text-right whitespace-nowrap">
                        {bytes(p.memlock)}
                      </TableCell>
                      {stats && (
                        <TableCell className="numeric text-right">
                          {p.runCount === undefined ? "—" : num(p.runCount)}
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </PanelBody>
          </Panel>
          <p className="max-w-3xl text-hint text-pretty text-muted-foreground">
            Read with bpftool. The dashboard loads programs only when its kernel observer is on in{" "}
            <TextLink href="/network/flows">Socket history</TextLink>.
            {!stats && " Run counts are off: kernel.bpf_stats_enabled is 0."}
          </p>
        </PanelBody>
      </Panel>

      {view.attachments.length > 0 && (
        <GroupSection
          aria-label="Attached to devices"
          title="Attached to devices"
          actions={
            <span className="numeric text-hint text-muted-foreground">
              {plural(view.attachments.length, "attachment")}
            </span>
          }
          flush
        >
          <RowList>
            {view.attachments.map((a) => (
              <Row
                key={`${a.device}:${a.kind}:${a.programId}`}
                leading={<LinkGlyph kind="physical" className="size-4 text-muted-foreground" />}
                title={<span className="font-id">{a.device}</span>}
                subtitle={
                  <>
                    <Link
                      href={programHref(a.programId, known, span)}
                      data-workspace-item={`attachment:${a.device}:${a.kind}:${a.programId}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {a.name ?? "unnamed"} · program <span className="numeric">{a.programId}</span>
                    </Link>
                    {a.mode && ` · ${a.mode} mode`}
                  </>
                }
                trailing={<span className="font-id text-hint">{a.kind}</span>}
              />
            ))}
          </RowList>
        </GroupSection>
      )}
    </div>
  )
}

const JIT_WORD: Record<string, string> = { "0": "off", "1": "on", "2": "on, with debug output" }
const UNPRIVILEGED_WORD: Record<string, string> = {
  "0": "allowed",
  "1": "refused until reboot",
  "2": "refused",
}

/** What the kernel offers eBPF, from its own files. */
function PlatformFacts({ platform }: { platform: EBPFPlatform }) {
  const facts = [
    platform.kernel && `Kernel ${platform.kernel}`,
    platform.jit &&
      `JIT ${JIT_WORD[platform.jit] ?? platform.jit}${platform.jitHarden && platform.jitHarden !== "0" ? ", hardened" : ""}`,
    platform.unprivilegedDisabled &&
      `unprivileged loading ${UNPRIVILEGED_WORD[platform.unprivilegedDisabled] ?? platform.unprivilegedDisabled}`,
    platform.btf ? "BTF type information present" : "no BTF type information",
    platform.bpffs ? "bpf filesystem mounted" : "bpf filesystem not mounted",
    platform.statsEnabled ? "run statistics on" : "run statistics off",
  ].filter(Boolean)
  return (
    <p className="text-hint text-muted-foreground" aria-label="eBPF platform">
      {facts.join(" · ")}
    </p>
  )
}
