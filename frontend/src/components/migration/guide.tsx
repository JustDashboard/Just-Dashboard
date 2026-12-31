"use client"

import Link from "@/components/link"
import { useEffect, useRef, useState } from "react"
import { ChipCount, ChipStrip, FilterChip } from "@/components/chips"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import {
  FlowActions,
  FlowHeader,
  FlowPanel,
  FlowPanelBody,
  FlowPanelHeader,
  FlowSteps,
} from "@/components/flow"
import { Box, Database, Globe, GridMasonry, LockClosed } from "@/components/icons"
import { Page } from "@/components/page"
import { SearchInput } from "@/components/search-input"
import { EmptyState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { useAddress } from "@/components/database/fleet/use-address"
import { useAuth } from "@/hooks/use-auth"
import { useServerDiscovery } from "@/hooks/use-server-discovery"
import { useMemoryState, useSessionState } from "@/lib/view-state"
import { webBindings } from "@/lib/server-discovery"
import {
  checkProblem,
  groups,
  migrationTargets,
  simpleIdentifier,
  type Kind,
  type Target,
} from "./plan"

const steps = [
  { key: "choose", label: "Select", question: "Which service do you want to manage?" },
  { key: "review", label: "Review", question: "How will you roll back?" },
  { key: "manage", label: "Manage", question: "Where will you manage it?" },
  { key: "verify", label: "Verify", question: "Does the service still work?" },
]
const marks = { container: Box, stack: GridMasonry, database: Database, site: Globe }
const back = { href: "/", label: "Overview" }

const recovery = {
  container:
    "Keep the image version and run settings. Back up mounts and volumes consistently. To roll back, use the previous settings and restore data only if needed.",
  stack:
    "Keep the original project name, Compose and environment files. Back up each volume. To roll back, use the previous files with the same project and volumes.",
  database:
    "Take a consistent database backup and test a restore into a separate instance. Keep the original connection until the application passes its checks.",
  site: "Save the working configuration, DNS records and certificate material securely. Keep the old route available. If a test fails, restore the old route and check TLS again.",
}
const manual = {
  container: "I checked the mounts, logs and application response.",
  stack: "I checked the expected services, persistent data and application response.",
  database: "I opened the saved connection and read the expected data.",
  site: "I tested the intended hostname, TLS policy and response from a client.",
}

type Selection = Pick<Target, "kind" | "id"> & { prepared: boolean }
type Discovery = ReturnType<typeof useServerDiscovery>

export function MigrationGuide() {
  const { can, status } = useAuth()
  if (!can("read") || !can("service.control") || !status?.user) {
    return (
      <Page register="flow">
        <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-6 md:gap-8">
          <FlowHeader back={back} question={steps[0].question} />
          <EmptyState
            icon={LockClosed}
            title="Server migration is unavailable"
            description="Ask an operator with service control to review existing services."
          />
        </div>
      </Page>
    )
  }
  return <Guide key={status.user.id} account={status.user.id} admin={can("system.admin")} />
}

function Guide({ account, admin }: { account: number; admin: boolean }) {
  const address = useAddress()
  const key = `migration.${account}`
  const [saved, save] = useSessionState<Selection | null>(key, null)
  const [temporary, remember] = useMemoryState<Selection | null>(key, null)
  const selected = temporary ?? saved
  const [revision, setRevision] = useState(0)
  const [finished, setFinished] = useState(false)
  const asked = address.read("step")
  const step =
    !selected || asked === "choose"
      ? 0
      : !selected.prepared || asked === "review"
        ? 1
        : asked === "verify"
          ? 3
          : 2

  useEffect(() => {
    if (selected && !asked) address.set({ step: steps[step].key }, "replace")
  }, [selected, asked, address, step])

  function select(next: Selection | null) {
    // File and socket keys may include paths. Keep those in memory, even
    // across a detour to Databases. Never store a row, URL or reading.
    const simple = next && simpleIdentifier(next.id)
    remember(simple ? null : next)
    save(simple ? next : null)
  }
  function go(index: number) {
    if (!asked && step === 0) address.set({ step: "choose" }, "replace")
    address.set({ step: steps[index].key })
  }
  function finish() {
    select(null)
    setFinished(true)
    go(0)
  }

  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    const heading = panel.current?.closest('[data-register="flow"]')?.querySelector("h1")
    if (heading) {
      heading.tabIndex = -1
      // Focus moves so a screen reader reads the step's question; a heading
      // takes no key, so it draws no ring.
      heading.style.outline = "none"
      heading.focus()
    }
  }, [step])

  return (
    <Page register="flow" fill="xl">
      <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-6 md:gap-8 xl:min-h-0 xl:flex-1">
        <FlowHeader
          back={back}
          eyebrow="Server migration"
          question={steps[step].question}
          steps={<FlowSteps steps={steps} current={step} />}
        />
        <FlowPanel ref={panel} className="min-h-0">
          {/* Verify always starts with new reads. Remounting also drops the
            manual confirmation on any retry, including a failed one. */}
          <Review
            key={`${revision}:${step === 3}`}
            {...{ admin, step, selected, finished, go, finish }}
            refresh={() => setRevision((n) => n + 1)}
            choose={({ kind, id }) => {
              setFinished(false)
              select({ kind, id, prepared: false })
              go(1)
            }}
            prepare={(prepared) => {
              if (selected) select({ ...selected, prepared })
            }}
          />
        </FlowPanel>
      </div>
    </Page>
  )
}

function Review({
  admin,
  step,
  selected,
  finished,
  refresh,
  go,
  finish,
  choose,
  prepare,
}: {
  admin: boolean
  step: number
  selected: Selection | null
  finished: boolean
  refresh: () => void
  go: (index: number) => void
  finish: () => void
  choose: (target: Target) => void
  prepare: (value: boolean) => void
}) {
  const discovery = useServerDiscovery("migration")
  const { inventory, found, loading, incomplete } = discovery
  const [confirmed, setConfirmed] = useState(false)
  const targets = inventory ? migrationTargets(inventory, found, admin) : []
  const target = targets.find((t) => t.kind === selected?.kind && t.id === selected.id)
  const checking = loading.length > 0
  const problem = target && checkProblem(target, discovery.unavailable)
  const verify = step === 3
  return (
    <>
      <FlowPanelHeader
        title={["Existing services", "Recovery plan", "Dashboard tools", "Current readings"][step]}
        actions={
          <Button size="sm" variant="outline" onClick={refresh}>
            {incomplete.length ? "Try again" : "Refresh"}
          </Button>
        }
      />
      <FlowPanelBody key={step} className="space-y-4 text-body xl:min-h-0 xl:overflow-y-auto">
        {finished && (
          <p role="status">
            Review finished. You confirmed the service works. Choose another service to continue.
          </p>
        )}
        {checking && (
          <p role="status" className="text-muted-foreground">
            Checking {loading.join(", ")}…
          </p>
        )}
        {incomplete.length > 0 && (
          <Notice tone="warning" live="status" title="Scan incomplete">
            Incomplete results for {incomplete.join(", ")}.
          </Notice>
        )}
        {step === 0 ? (
          (targets.length > 0 || checking || !incomplete.length) && (
            <SelectService targets={targets} choose={choose} checking={checking} />
          )
        ) : !target ? (
          checking ? (
            <ChoiceListSkeleton rows={2} />
          ) : (
            <EmptyState
              title="Service unavailable"
              description="The selected service could not be found. Refresh or select it again if its identity changed."
            />
          )
        ) : (
          <>
            <ServiceFacts target={target} discovery={discovery} />
            {problem && (
              <p role="status" className="text-warning">
                {problem}
              </p>
            )}
            {step === 1 && <p>{recovery[target.kind]}</p>}
            {step === 2 && <p>{target.guidance}</p>}
            {verify && (
              <p>
                Inventory cannot test the application for you. If a check fails, stop and use the
                recovery plan.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-3">
              {step === 1 && (
                <Button asChild variant="outline">
                  <Link href="/backups">Backups</Link>
                </Button>
              )}
              {(step !== 1 || target.blocked || target.kind !== "database") &&
                [target.action, target.related].map(
                  (link) =>
                    link && (
                      <Button key={link.href} asChild variant="outline">
                        <Link href={link.href}>{link.label}</Link>
                      </Button>
                    ),
                )}
              <Button asChild variant="outline">
                <Link href="/proxy/ports">Inspect ports</Link>
              </Button>
            </div>
            {step === 1 && !target.blocked && (
              <Confirmation checked={!!selected?.prepared} set={prepare}>
                I have a recovery plan and a tested backup for any changes.
              </Confirmation>
            )}
            {verify && !checking && !problem && (
              <Confirmation checked={confirmed} set={setConfirmed}>
                {manual[target.kind]}
              </Confirmation>
            )}
          </>
        )}
      </FlowPanelBody>
      {step > 0 && (
        <FlowActions
          note={
            step === 2
              ? "Return to Settings → Server migration in this tab to check again."
              : verify
                ? "Finish clears this review in the tab."
                : "The guide makes no server changes."
          }
          secondary={
            <Button variant="ghost" onClick={() => go(target ? step - 1 : 0)}>
              {target ? "Back" : "Choose again"}
            </Button>
          }
        >
          {step === 1 ? (
            <Button
              disabled={!target || !!target.blocked || !selected?.prepared}
              onClick={() => go(2)}
            >
              Continue
            </Button>
          ) : verify ? (
            <Button disabled={checking || !target || !!problem || !confirmed} onClick={finish}>
              Finish
            </Button>
          ) : (
            <Button onClick={() => go(3)}>Recheck</Button>
          )}
        </FlowActions>
      )}
    </>
  )
}

function Confirmation({
  checked,
  set,
  children,
}: {
  checked: boolean
  set: (checked: boolean) => void
  children: React.ReactNode
}) {
  return (
    <label className="flex min-h-11 items-center gap-3">
      <Checkbox checked={checked} onCheckedChange={(value) => set(value === true)} />
      {children}
    </label>
  )
}

function ServiceFacts({ target, discovery }: { target: Target; discovery: Discovery }) {
  const web = webBindings(discovery.found)
  return (
    <div className="space-y-2 wrap-anywhere">
      <h3 className="text-body font-semibold">{target.name}</h3>
      <p className="text-muted-foreground">
        {groups[target.kind]} · {target.detail}
      </p>
      {target.ports.length > 0 && <p className="font-id">Ports · {target.ports.join(", ")}</p>}
      {web.length > 0 ? (
        <p>
          TCP {web.join(" and ")} in use. A second proxy on the same bindings would conflict. Keep
          existing routes until the new path is tested.
        </p>
      ) : (
        <p>Check TCP 80 and 443 before switching routes. Keep the dashboard private.</p>
      )}
    </div>
  )
}

function SelectService({
  targets,
  choose,
  checking,
}: {
  targets: Target[]
  choose: (target: Target) => void
  checking: boolean
}) {
  const [filter, setFilter] = useState<Kind | "all">("all")
  const [search, setSearch] = useState("")
  const matching = targets.filter((t) =>
    `${t.name} ${t.detail} ${t.ports.join(" ")}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  )
  const visible = matching.filter((t) => filter === "all" || t.kind === filter)
  if (!targets.length)
    return checking ? (
      <ChoiceListSkeleton rows={4} lines={2} />
    ) : (
      <EmptyState
        title="No existing services found"
        description="Check the server in Docker, Databases or Proxy & TLS, then refresh."
      />
    )
  return (
    <>
      <SearchInput
        aria-label="Find a service"
        placeholder="Name, engine or port"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        clearable
        containerClassName="sm:w-full"
      />
      <ChipStrip bleed={false} role="group" aria-label="Service type">
        <FilterChip selected={filter === "all"} onClick={() => setFilter("all")}>
          All <ChipCount>{matching.length}</ChipCount>
        </FilterChip>
        {(Object.keys(groups) as Kind[]).map((kind) => (
          <FilterChip key={kind} selected={filter === kind} onClick={() => setFilter(kind)}>
            {groups[kind]} <ChipCount>{matching.filter((t) => t.kind === kind).length}</ChipCount>
          </FilterChip>
        ))}
      </ChipStrip>
      {!visible.length && (
        <EmptyState title="No matching services" description="Change the search or service type." />
      )}
      <ChoiceList aria-label="Existing services">
        {visible.map((t) => {
          const Mark = marks[t.kind]
          return (
            <ChoiceRow
              key={`${t.kind}:${t.id}`}
              leading={<Mark aria-hidden className="size-5 text-muted-foreground" />}
              title={t.name}
              verb={`${t.name}, ${groups[t.kind]}`}
              description={[t.detail, ...t.ports].join(" · ")}
              trailing={
                <Status
                  tone={t.blocked || t.pending ? "warning" : "notice"}
                  label={t.blocked ? "Inspect only" : t.pending ? "Needs work" : "Review"}
                />
              }
              onSelect={() => choose(t)}
            />
          )
        })}
      </ChoiceList>
    </>
  )
}
