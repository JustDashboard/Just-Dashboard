"use client"

import { StaleNotice } from "@/components/stale"
import Link from "@/components/link"
import { useParams, useSearchParams } from "next/navigation"
import { ApiError, get } from "@/lib/api"
import { bytes, plural, relativeTime } from "@/lib/format"
import type { EBPFProgramDetail } from "@/lib/network/traffic"
import { usePoll, type PollState } from "@/hooks/use-poll"
import { CopyValue } from "@/components/copy"
import { Code } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { Detail, DetailList } from "@/components/detail-list"
import { Explain } from "@/components/explain"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { GroupSection } from "@/components/network/group-section"
import { Row, RowList } from "@/components/row-list"
import { EmptyNote, EmptyState, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { TextShimmer } from "@/components/ui/text-shimmer"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

import { programId, trafficHref } from "./address"
import { spanFromParams } from "./span"
import { facts } from "@/components/fact-line"
import { DetailPage } from "@/components/detail-page"

const num = (value: number) => value.toLocaleString()

/** On a phone what it is attached as goes under the place, whichever kind the place is. */
const ATTACHED_ROW = "@max-md/rows:grid @max-md/rows:grid-cols-1 @max-md/rows:gap-1"

/**
 * One loaded eBPF program, as a place of its own and read-only like the
 * inventory: what bpftool says of it, every place it is attached — devices,
 * cgroups and bpf links — the maps it holds and, where the kernel keeps run
 * statistics, how long one run takes on average. The dashboard's own observer is
 * named as such.
 *
 * The program type belongs to the list. Carry it back in the address so
 * the list can check it against its current inventory.
 */
export function EBPFProgramPage() {
  const params = useParams<{ id: string }>()
  const search = useSearchParams()
  const id = programId(params.id)
  const type = search.get("type") ?? undefined
  const detail = usePoll<EBPFProgramDetail>(
    (signal) => get(`/network/ebpf/${id}`, undefined, signal),
    30_000,
    [id],
    { enabled: id !== null },
  )
  const back = trafficHref({ tab: "ebpf", type, span: spanFromParams(search) })

  return (
    <DetailPage
      name="eBPF program"
      stateKey="network.traffic.program"
      refresh={detail.refresh}
      back={{ href: back, label: "eBPF programs" }}
      title={
        detail.data?.name ? `${detail.data.name}, eBPF program ${id}` : `eBPF program ${id ?? ""}`
      }
      identity={
        <ProgramHeader
          id={id}
          detail={detail.data}
          missing={detail.error instanceof ApiError && detail.error.status === 404}
        />
      }
    >
      {id === null ? (
        <EmptyState
          icon={Code}
          title="That is not a program ID"
          action={
            <Link
              href={back}
              className="rounded-sm text-body font-medium underline-offset-2 focus-ring hover:underline"
            >
              Back to the programs
            </Link>
          }
        />
      ) : (
        <ProgramBody key={id} id={id} back={back} detail={detail} />
      )}
    </DetailPage>
  )
}

function ProgramHeader({
  id,
  detail: d,
  missing,
}: {
  id: number | null
  detail: EBPFProgramDetail | undefined
  missing: boolean
}) {
  const places = d ? d.devices.length + d.cgroups.length + d.links.length : 0
  return (
    <>
      {id !== null && (
        <IdentityHeader
          label={`About program ${id}`}
          mark="linux"
          fallback={Code}
          title={
            <span className="-ml-0.5 truncate pl-0.5 font-id">{d?.name || `program ${id}`}</span>
          }
          state={
            d ? (
              places > 0 ? (
                <Status state="running" label={`attached in ${plural(places, "place")}`} />
              ) : (
                <Status tone="unknown" label="attached nowhere" />
              )
            ) : missing ? (
              <Status tone="unknown" label="not loaded" />
            ) : (
              <Status tone="unknown" label="reading" />
            )
          }
          facts={
            d ? (
              facts([
                <span key="type">
                  <span className="font-id">{d.type}</span>
                </span>,
                <span key="id" className="numeric">
                  ID {d.id}
                </span>,

                <span key="loaded">
                  {d.loadedAt ? `loaded ${relativeTime(d.loadedAt)}` : "load time unknown"}
                </span>,
                d.owners && d.owners.length > 0 && (
                  <span key="owners">held by {d.owners.join(", ")}</span>
                ),
                d.observer && <Tag key="observer">this dashboard&rsquo;s observer</Tag>,
              ])
            ) : missing ? (
              <span>The kernel no longer lists it</span>
            ) : (
              <TextShimmer>Reading the program…</TextShimmer>
            )
          }
        />
      )}
    </>
  )
}

function ProgramBody({
  id,
  back,
  detail,
}: {
  id: number
  back: string
  detail: PollState<EBPFProgramDetail>
}) {
  const d = detail.data
  if (!d) {
    if (!detail.error) return <LoadingRows rows={6} />
    return detail.error instanceof ApiError && detail.error.status === 404 ? (
      <EmptyState
        icon={Code}
        title={`No program with ID ${id} is loaded`}
        description="A program is unloaded when what loaded it lets go: a service that stopped, a tracer that exited."
        action={
          <Link
            href={back}
            className="rounded-sm text-body font-medium underline-offset-2 focus-ring hover:underline"
          >
            Back to the programs
          </Link>
        }
      />
    ) : (
      <ErrorState error={detail.error} onRetry={detail.refresh} retryable />
    )
  }
  const places = d.devices.length + d.cgroups.length + d.links.length
  return (
    <>
      <StaleNotice
        error={detail.error}
        refresh={detail.refresh}
        lastSuccess={detail.lastSuccess}
        reading="program"
      />
      {d.errors.length > 0 && (
        <Notice tone="warning" title="Part of the detail could not be read">
          {d.errors.join("; ")}
        </Notice>
      )}
      {/* A group cuts what passes its corners, so the page's column could
          squeeze it to nothing once the page is taller than the window. */}
      <Panel framed className="shrink-0">
        <PanelBody>
          <DetailList aria-label={`Program ${id} in the kernel`} stackOnNarrow>
            <Detail label="Code" className="numeric font-id">
              {num(d.bytesXlated)} B{d.jited ? `, ${num(d.bytesJited)} B native` : ", interpreted"}
              {d.verifiedInsns ? ` · ${num(d.verifiedInsns)} instructions verified` : ""}
            </Detail>
            <Detail
              label={
                <span className="inline-flex items-center gap-1">
                  Time per run
                  <Explain label="How the kernel times eBPF programs">
                    The kernel records run times when <code>kernel.bpf_stats_enabled</code> is on.
                    Timing adds a little overhead to every run. The average needs at least one timed
                    run.
                  </Explain>
                </span>
              }
              className="numeric font-id"
            >
              {d.avgRunNs !== undefined &&
              d.avgRunNs > 0 &&
              d.runCount !== undefined &&
              d.runCount > 0 ? (
                `${num(d.avgRunNs)} ns over ${plural(d.runCount, "run")}`
              ) : (
                <span className="font-sans text-muted-foreground">Timing unavailable</span>
              )}
            </Detail>
            <Detail label="Locked memory" className="numeric font-id">
              {bytes(d.memlock)}
            </Detail>
            <Detail label="Tag" className="font-id">
              {d.tag ?? "—"}
              {d.btfId ? ` · BTF ${d.btfId}` : ""}
            </Detail>
            <Detail label="Loaded by" className="font-id">
              uid {d.uid} · {d.gplCompatible ? "GPL-compatible" : "not GPL-compatible"}
            </Detail>
            {d.pinned && d.pinned.length > 0 && (
              <Detail label="Pinned at" className="font-id wrap-anywhere">
                {d.pinned.join(", ")}
              </Detail>
            )}
          </DetailList>
        </PanelBody>
      </Panel>

      <GroupSection
        aria-label={`Where program ${id} is attached`}
        title="Attached to"
        actions={
          <span className="numeric text-hint text-muted-foreground">{plural(places, "place")}</span>
        }
        flush
      >
        {places === 0 ? (
          <EmptyNote>Loaded and attached nowhere bpftool can see.</EmptyNote>
        ) : (
          <RowList className="@container/rows">
            {d.devices.map((a) => (
              <Row
                className={ATTACHED_ROW}
                key={`dev-${a.device}-${a.kind}`}
                title={<span className="font-id">{a.device}</span>}
                subtitle={a.mode ? `${a.mode} mode` : "network device"}
                trailing={<Tag>{a.kind}</Tag>}
              />
            ))}
            {d.cgroups.map((c) => (
              <Row
                className={ATTACHED_ROW}
                key={`cg-${c.cgroup}-${c.attachType}`}
                title={
                  <CopyValue
                    value={c.cgroup}
                    wrap="anywhere"
                    label={`Copy cgroup path ${c.cgroup}`}
                    // The copy control's press box reaches past the line, not
                    // into the row's height.
                    className="whitespace-normal select-text pointer-coarse:-my-3"
                  />
                }
                subtitle={c.flags ? `cgroup · ${c.flags}` : "cgroup"}
                trailing={<Tag>{c.attachType}</Tag>}
              />
            ))}
            {d.links.map((l) => (
              <Row
                className={ATTACHED_ROW}
                key={`link-${l.id}`}
                title={<span className="font-id">link {l.id}</span>}
                subtitle={[
                  l.type,
                  l.cgroupId ? `cgroup ${l.cgroupId}` : "",
                  l.ifindex ? `ifindex ${l.ifindex}` : "",
                  l.netnsIno ? `netns ${l.netnsIno}` : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
                trailing={l.attachType ? <Tag>{l.attachType}</Tag> : undefined}
              />
            ))}
          </RowList>
        )}
      </GroupSection>

      <Panel aria-label={`Maps of program ${id}`}>
        <PanelHeader
          title="Maps"
          actions={
            <span className="numeric text-hint text-muted-foreground">
              {plural(d.maps.length, "map")}
            </span>
          }
        />
        <PanelBody>
          {d.maps.length === 0 ? (
            <EmptyNote>The program holds no maps.</EmptyNote>
          ) : (
            <Panel framed>
              <PanelBody flush>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-right">ID</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead className="text-right max-sm:hidden">Entries</TableHead>
                      <TableHead className="text-right">Memory</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {d.maps.map((m) => (
                      <TableRow key={m.id}>
                        <TableCell className="numeric text-right font-id">{m.id}</TableCell>
                        <TableCell className="font-id">{m.error ? "—" : m.type}</TableCell>
                        <TableCell>
                          {m.error ? (
                            <span className="text-hint text-muted-foreground">{m.error}</span>
                          ) : (
                            <span className="font-id">
                              {m.name || "unnamed"}
                              {m.frozen && " · frozen"}
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="numeric text-right max-sm:hidden">
                          {m.error ? "—" : `${num(m.maxEntries)} × ${m.keyBytes}+${m.valueBytes} B`}
                        </TableCell>
                        <TableCell className="numeric text-right">
                          {m.error ? "—" : bytes(m.memlock)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </PanelBody>
            </Panel>
          )}
        </PanelBody>
      </Panel>
    </>
  )
}
