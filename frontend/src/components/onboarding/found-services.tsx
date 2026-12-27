"use client"

import { useState } from "react"
import { webBindings } from "@/lib/server-discovery"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import {
  FlowActions,
  FlowHeader,
  FlowPanel,
  FlowPanelBody,
  FlowPanelHeader,
  FlowSteps,
} from "@/components/flow"
import {
  ArrowLeftRight,
  Box,
  Check,
  Database,
  Globe,
  GridMasonry,
  Home,
  Router,
} from "@/components/icons"
import { EmptyState } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import type { useServerDiscovery } from "@/hooks/use-server-discovery"

type Discovery = ReturnType<typeof useServerDiscovery>

function sample(values: string[]) {
  return values.slice(0, 3).join(", ") + (values.length > 3 ? ` +${values.length - 3}` : "")
}

function PortGuidance({ found }: { found: Discovery["found"] }) {
  const web = [80, 443].filter((port) => found.ports.has(`${port}/tcp`))
  const occupied = webBindings(found)
  const otherProxies = found.proxies.filter(
    (product) => !web.some((port) => found.ports.get(`${port}/tcp`)?.has(product)),
  )
  return (
    <div className="space-y-1 text-body text-muted-foreground">
      <p>
        Keep the dashboard private over Tailscale or SSH.{" "}
        {found.dashboardPort ? (
          <>
            Its listener uses port{" "}
            <strong className="font-mono text-foreground">{found.dashboardPort}</strong>.
          </>
        ) : (
          <>Use the installer’s address. The default port is 8443.</>
        )}
      </p>
      <p>
        {otherProxies.length > 0 && (
          <>
            Proxy software detected ·{" "}
            <strong className="text-foreground">{otherProxies.join(", ")}</strong>.{" "}
          </>
        )}
        {web.length > 0 && (
          <>
            TCP {occupied.join(" and ")} {web.length === 1 ? "is" : "are"} in use.{" "}
          </>
        )}
        {web.length > 0
          ? "Keep existing routes in place until you plan a switch for public apps."
          : "Check TCP 80 and 443 before routing public apps. Setup leaves existing routes alone."}
      </p>
    </div>
  )
}

export function FoundServices({
  discovery,
  saving,
  back,
  commit,
}: {
  discovery: Discovery
  saving: boolean
  back: () => void
  commit: (href: string) => void
}) {
  const { found, loading, incomplete, retry } = discovery
  const { containers, projects, databases, ports } = found
  const [destination, setDestination] = useState("/")
  const choices = [
    { href: "/", title: "Overview", mark: Home, detail: "Monitor the server" },
    {
      href: "/dashboard/migration",
      title: "Server migration",
      mark: ArrowLeftRight,
      detail: "Review one service at a time",
    },
    {
      href: "/docker/containers",
      title: "Containers",
      mark: Box,
      detail: sample(containers.map((c) => c.name)),
      count: containers.length,
    },
    {
      href: "/docker/stacks",
      title: "Compose projects",
      mark: GridMasonry,
      detail: sample(projects),
      count: projects.length,
    },
    {
      href: "/databases",
      title: "Databases",
      mark: Database,
      detail: sample([
        ...new Set(databases.map((db) => (db.possible ? `Possible ${db.label}` : db.label))),
      ]),
      count: databases.length,
    },
    ...(discovery.hasProxy
      ? [
          {
            href: "/proxy",
            title: "Proxy & TLS",
            mark: Globe,
            detail: "Inspect sites and certificates",
          },
        ]
      : []),
    {
      href: "/proxy/ports",
      title: "Occupied ports",
      mark: Router,
      detail: sample([...ports.keys()].sort((a, b) => parseInt(a) - parseInt(b))),
      count: ports.size,
    },
  ].filter((choice) => choice.count !== 0)
  const hasServices = choices.some(
    (choice) => choice.href !== "/" && choice.href !== "/dashboard/migration",
  )
  const selected = choices.find(({ href }) => href === destination) ?? choices[0]
  return (
    <>
      <FlowHeader
        question="Where would you like to start?"
        steps={
          <FlowSteps
            steps={[
              { key: "workspace", label: "Workspace" },
              { key: "found", label: "Existing services" },
            ]}
            current={1}
          />
        }
      />
      <FlowPanel className="min-h-0 xl:max-h-144 xl:flex-1">
        <FlowPanelHeader title="Found on this server" className="@max-3xs/welcome:px-2" />
        <FlowPanelBody className="space-y-4 xl:min-h-0 xl:flex-1 xl:overflow-y-auto @max-3xs/welcome:px-2">
          <PortGuidance found={found} />
          {loading.length > 0 && (
            <div role="status" className="space-y-2 text-hint text-muted-foreground">
              Checking {loading.join(", ")}…{!hasServices && <Skeleton className="h-20" />}
            </div>
          )}
          {incomplete.length > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 text-body text-muted-foreground"
            >
              Incomplete results for {incomplete.join(", ")}.
              <Button variant="outline" size="sm" disabled={saving} onClick={retry}>
                Try again
              </Button>
            </div>
          )}
          {hasServices ? (
            <ChoiceGrid mode="single" columns={2} label="Open after setup">
              {choices.map(({ href, title, mark: Mark, detail, count }) => (
                <ChoiceCard
                  key={href}
                  className="flex-row items-center gap-3 @max-3xs/welcome:grid @max-3xs/welcome:grid-cols-main-end @max-3xs/welcome:gap-1 @max-3xs/welcome:p-2"
                  selected={selected.href === href}
                  onClick={() => setDestination(href)}
                  disabled={saving}
                >
                  <Mark aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                  <span className="grid min-w-0 flex-1 gap-1 @max-3xs/welcome:col-span-full @max-3xs/welcome:row-start-2">
                    <span className="text-body font-semibold">
                      {title}
                      {count !== undefined && ` · ${count}`}
                    </span>
                    <span
                      className="truncate text-hint text-muted-foreground @max-3xs/welcome:whitespace-normal"
                      title={detail}
                    >
                      {detail}
                    </span>
                  </span>
                  {selected.href === href && (
                    <Check aria-hidden className="size-4 shrink-0 text-brand" />
                  )}
                </ChoiceCard>
              ))}
            </ChoiceGrid>
          ) : !loading.length && !incomplete.length ? (
            <EmptyState
              title="No other services found"
              description="You can start from Overview."
            />
          ) : null}
        </FlowPanelBody>
        <FlowActions
          className="@max-3xs/welcome:px-2"
          note="Only your workspace is saved. Nothing is imported, restarted or reconfigured."
          secondary={
            <Button variant="ghost" onClick={back} disabled={saving}>
              Back
            </Button>
          }
        >
          <Button
            className="h-auto min-h-(--control-h) max-w-full py-1 text-balance wrap-anywhere whitespace-normal"
            pending={saving}
            onClick={() => commit(selected.href)}
          >
            Open {selected.title}
          </Button>
        </FlowActions>
      </FlowPanel>
    </>
  )
}
