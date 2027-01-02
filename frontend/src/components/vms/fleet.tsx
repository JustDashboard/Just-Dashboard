"use client"

import Link from "@/components/link"
import { useParams } from "next/navigation"
import { ChoiceListSkeleton } from "@/components/choice-row"
import { useDetailTab } from "@/components/detail-page"
import { Fact } from "@/components/fact-line"
import { Layers } from "@/components/icons"
import { IdentityHeader } from "@/components/identity-header"
import { MissingThing } from "@/components/missing-thing"
import { Page, PageContext } from "@/components/page"
import { Stale } from "@/components/stale"
import { ErrorState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { ViewTabs } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { TabsContent } from "@/components/ui/tabs"
import { VerbMenu } from "@/components/verbs"
import { useFilterHistory } from "@/components/workspace/history"
import { Workspace, WorkspaceHelp } from "@/components/workspace/workspace"
import { sharedPoll } from "@/hooks/poll-share"
import { useAuth } from "@/hooks/use-auth"
import { plural } from "@/lib/format"
import { decodeSegment } from "@/lib/route-params"
import {
  canCreateVM,
  creationJobs,
  fleetInventory,
  PROVIDER_FILTERS,
  providerHref,
  providerName,
  VM_FILTERS,
} from "@/lib/vms"
import { useVMControls } from "./actions"
import { CreationHistory, CreationInProgress } from "./creation-jobs"
import { MachineList, NewVMButton } from "./machine-list"
import { ProviderDirectory } from "./provider-directory"
import { ProviderSetup } from "./provider-setup"
import { providerLogo, ProviderState, useVMInventory, useVMJobs } from "./shared"

const VIEWS = ["machines", "providers"] as const

export function ProviderPage() {
  const id = decodeSegment(useParams<{ provider: string }>().provider)
  return <FleetPage key={id} scope={id} />
}

// The fleet and a provider read the same inventory. Counts stay on the
// identity line while search and state chips narrow only the visible rows.
export function FleetPage({ scope }: { scope?: string }) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const inventory = useVMInventory(true, { provider: scope })
  const operations = useVMJobs(admin)
  const [view, setView] = useDetailTab(VIEWS)
  const stateKey = scope ? `vms.provider.${scope}` : "vms.fleet"
  const [filters, change] = useFilterHistory(stateKey, VM_FILTERS)
  const [directory, filterDirectory] = useFilterHistory(`${stateKey}.directory`, PROVIDER_FILTERS)
  // Provider pages poll only their manager. Drop an older fleet answer
  // after changing a guest or replacing a cloud connection on this page.
  const refreshInventory = () => {
    if (scope) sharedPoll("/vms").invalidate("change")
    inventory.refresh()
  }
  const controls = useVMControls(refreshInventory)
  const data = inventory.data
  const providers = data?.providers ?? []
  const provider = providers.find((item) => item.id === scope)
  const fleet = fleetInventory(data ?? { machines: [], providers: [] })
  const { ready, unavailable, observations, other } = fleet
  const machines = scope
    ? data?.machines.filter((vm) => vm.provider === scope)
    : data && fleet.machines
  const jobs = admin ? creationJobs(operations.data, scope) : []
  const creating = jobs.some((job) => job.status === "running")
  const create =
    admin && (scope ? !!provider && canCreateVM(provider) && !creating : ready.some(canCreateVM))
  const title = provider?.name ?? (scope ? providerName(scope) : "Virtual machines")
  const back = scope ? { href: "/vms?tab=providers", label: "Providers" } : undefined
  const refresh = () => {
    refreshInventory()
    if (admin) operations.refresh()
  }
  const escape = () => {
    if (scope || view === "machines") {
      if (filters.q) change({ ...filters, q: "" }, true)
      else if (filters.state !== "all") change({ ...filters, state: "all" }, true)
      else return false
      return true
    }
    if (directory.providers) filterDirectory({ ...directory, providers: "" }, true)
    else if (directory.availability !== "all")
      filterDirectory({ ...directory, availability: "all" }, true)
    else return false
    return true
  }
  const identity = {
    label: scope ? `About ${title}` : "About virtual machines",
    title: <span className="truncate">{title}</span>,
    fallback: Layers,
    mark: providerLogo(scope ?? ""),
    oneLine: true,
  }
  // The page keeps its name and its place when nothing could be read.
  if (inventory.error && !data)
    return (
      <Page>
        <PageContext title={title} back={back} />
        <IdentityHeader {...identity} state={<Status tone="warning" label="Not read" />} />
        <ErrorState
          error={inventory.error}
          what={scope ? title : "the virtual machines"}
          onRetry={refresh}
        />
      </Page>
    )
  if (scope && data && !provider) {
    return (
      <Page rise>
        <PageContext title="Provider" back={back} />
        <MissingThing icon={Layers} title="Unknown VM provider">
          Choose a provider listed on this server.
        </MissingThing>
      </Page>
    )
  }
  const list = (
    <MachineList
      machines={machines}
      filters={filters}
      change={change}
      controls={controls}
      create={create}
      provider={provider}
      onProviders={scope ? undefined : () => setView("providers")}
    />
  )
  const count = machines?.length ?? 0
  const running = machines?.filter((vm) => vm.state === "running").length ?? 0
  const providersOpen = !scope && view === "providers"
  return (
    <Workspace name={title} stateKey={stateKey} refresh={refresh} escape={escape}>
      <Page rise>
        <PageContext title={title} back={back} actions={scope && <WorkspaceHelp />} />
        <IdentityHeader
          {...identity}
          loading={!data}
          state={scope ? provider ? <ProviderState provider={provider} /> : true : undefined}
          command={
            !data
              ? admin
              : create && (count > 0 || providersOpen) && <NewVMButton provider={provider} />
          }
          menu={
            <>
              <VerbMenu
                label={`More actions for ${title}`}
                verbs={[
                  ...(!scope && !providersOpen
                    ? [
                        {
                          key: "providers",
                          label: "View providers",
                          run: () => setView("providers"),
                        },
                      ]
                    : []),
                  { key: "refresh", label: "Refresh", run: refresh },
                ]}
              />
              {!scope && <WorkspaceHelp />}
            </>
          }
          facts={
            data && (
              <>
                {!scope && unavailable.length > 0 && (
                  <Fact className="text-warning">{unavailable.length} unavailable</Fact>
                )}
                {(!provider || provider.status === "ready") && (
                  <Fact>
                    {provider?.observations
                      ? plural(count, "process", "processes")
                      : plural(count, "machine")}
                  </Fact>
                )}
                {!provider?.observations && count > 0 && <Fact>{running} running</Fact>}
                {!provider && <Fact>{plural(ready.length, "provider")} ready</Fact>}
                {provider?.tool && !provider.cloud && <Fact mono>{provider.tool}</Fact>}
                {provider?.cloud && <Fact>Cloud</Fact>}
                {provider && <Fact>{provider.scope}</Fact>}
              </>
            )
          }
        />
        {data && (
          <Stale
            form="strip"
            subject="virtual machines"
            error={inventory.error}
            onRetry={refresh}
          />
        )}
        {controls.error}
        {scope ? (
          <>
            {admin && operations.error && (
              <Stale
                form="strip"
                subject="creation jobs"
                error={operations.error}
                onRetry={operations.refresh}
              />
            )}
            {admin && operations.data && (
              <CreationHistory jobs={jobs} provider={scope} refresh={refreshInventory} />
            )}
            {provider && <ProviderSetup provider={provider} refresh={refresh} />}
            {provider?.id === "xen" && provider.status === "ready" && (
              <Notice title="Only active Xen guests appear here">
                Starting a guest after shutdown requires its original host configuration.
              </Notice>
            )}
            {(!provider || provider.status === "ready") && list}
          </>
        ) : (
          <ViewTabs
            pageViews
            label="Virtual machine views"
            value={view}
            onValueChange={setView}
            views={[
              { key: "machines", label: "Machines", count },
              { key: "providers", label: "Providers", count: fleet.providers.length },
            ]}
          >
            <TabsContent value="machines" className="flex min-w-0 flex-col gap-4">
              <CreationInProgress jobs={jobs} />
              {data && !ready.length ? (
                <MissingThing
                  icon={Layers}
                  title="No VM provider is ready"
                  step={<Button onClick={() => setView("providers")}>View providers</Button>}
                >
                  Check the available providers and their setup requirements.
                </MissingThing>
              ) : (
                <>
                  {unavailable.length > 0 && (
                    <Notice
                      tone="warning"
                      title="Some machines may be missing"
                      action={
                        <Button variant="outline" size="sm" onClick={() => setView("providers")}>
                          Check providers
                        </Button>
                      }
                    >
                      {unavailable.map((item) => item.name).join(", ")}
                    </Notice>
                  )}
                  {list}
                </>
              )}
              {observations && other > 0 && (
                <Notice
                  title={plural(other, "other hypervisor process", "other hypervisor processes")}
                  action={
                    <Button variant="outline" size="sm" asChild>
                      <Link href={providerHref(observations.id)}>View processes</Link>
                    </Button>
                  }
                >
                  These may include managed machines and are excluded from the totals.
                </Notice>
              )}
            </TabsContent>
            <TabsContent value="providers">
              {data ? (
                <ProviderDirectory inventory={data} filters={directory} change={filterDirectory} />
              ) : (
                <ChoiceListSkeleton rows={6} lines={2} />
              )}
            </TabsContent>
          </ViewTabs>
        )}
        {controls.dialogs}
      </Page>
    </Workspace>
  )
}
