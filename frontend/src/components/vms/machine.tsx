"use client"

import dynamic from "next/dynamic"
import { useParams, useRouter, useSearchParams } from "next/navigation"
import { DetailFrame, DetailHead, READING, READING_SCROLL } from "@/components/detail-frame"
import { useDetailTab } from "@/components/detail-page"
import { DOCKER_TOOL } from "@/components/docker/detail-views"
import { Fact } from "@/components/fact-line"
import { Layers, RefreshClockwise } from "@/components/icons"
import { IdentityHeader, IdentityVerbs } from "@/components/identity-header"
import { LoadingRows } from "@/components/loading"
import { MissingThing } from "@/components/missing-thing"
import { PageViewsWaiting } from "@/components/page-views"
import { Stale } from "@/components/stale"
import { ErrorState } from "@/components/state"
import { ViewTabs } from "@/components/tabs"
import { TabsContent } from "@/components/ui/tabs"
import { VerbMenu } from "@/components/verbs"
import { Workspace } from "@/components/workspace/workspace"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { ApiError, get } from "@/lib/api"
import { decodeSegment } from "@/lib/route-params"
import type { VMMachine } from "@/lib/types"
import { cn } from "@/lib/utils"
import { machinePath, providerHref, providerName, validMachineRoute } from "@/lib/vms"
import { useVMControls } from "./actions"
import { MachineOverview, MachineSnapshots } from "./overview"
import { machineLogo, VMState } from "./shared"

const VMConsole = dynamic(() => import("./console").then((module) => module.VMConsole), {
  ssr: false,
  loading: () => <LoadingRows rows={4} />,
})
const TABS = ["overview", "snapshots", "console"] as const

export function MachinePage() {
  const params = useParams<{ provider: string; id: string }>()
  const provider = decodeSegment(params.provider)
  const id = decodeSegment(params.id)
  return <MachineDetail key={machinePath(provider, id)} provider={provider} id={id} />
}

function MachineDetail({ provider, id }: { provider: string; id: string }) {
  const router = useRouter()
  const { can } = useAuth()
  const [requested, setTab, visited] = useDetailTab(TABS, { keepMounted: true })
  const valid = validMachineRoute(provider, id)
  const path = machinePath(provider, id)
  const fromProvider = useSearchParams().get("from") === "provider"
  const back =
    fromProvider && valid
      ? { href: providerHref(provider), label: providerName(provider) }
      : { href: "/vms", label: "Virtual machines" }
  const { data, error, refresh } = usePoll(
    async (signal) => {
      const vm = await get<VMMachine>(path, undefined, signal)
      if (vm?.provider !== provider || vm.id !== id)
        throw new ApiError(
          409,
          "vm_conflict",
          "The server did not return the requested virtual machine.",
        )
      // A provider may know the VM's readings without a stable identity.
      // Keep those details readable while withholding all active access.
      if (provider !== "standalone" && !vm.targetToken) {
        vm.actions = []
        vm.console = undefined
        vm.ssh = undefined
        vm.keySSH = undefined
        vm.note ||= "The provider could not verify this machine’s identity. It is read-only."
      }
      return vm
    },
    15000,
    [path],
    { enabled: valid },
  )
  const missing = !valid || (error instanceof ApiError && error.status === 404)
  // An identity conflict invalidates the previous answer, including a
  // console still mounted while the operator reads a different tab.
  const machine =
    missing || (error instanceof ApiError && [401, 403, 409].includes(error.status))
      ? undefined
      : data
  const controls = useVMControls(refresh, () => router.replace(back.href))
  const title = machine?.name ?? "Virtual machine"
  const observation = provider === "standalone"
  const terminal = !observation && can("terminal") && (!machine?.cloud || can("system.admin"))
  const tab = observation || (requested === "console" && !terminal) ? "overview" : requested
  const verbs = machine
    ? controls.verbs(machine, () => setTab("console")).filter((verb) => verb.key !== tab)
    : []
  verbs.unshift({ key: "refresh", label: "Refresh", icon: RefreshClockwise, run: refresh })
  return (
    <Workspace name={title} stateKey={path} refresh={refresh} search={false} rows={false}>
      <DetailFrame>
        <DetailHead back={back} title={title}>
          {machine ? (
            <IdentityHeader
              mark={machineLogo(machine)}
              fallback={Layers}
              label={`About ${machine.name}`}
              title={
                <span className="truncate" title={machine.name}>
                  {machine.name}
                </span>
              }
              state={<VMState machine={machine} announce />}
              oneLine
              facts={
                <>
                  <Fact>{providerName(provider)}</Fact>
                  {machine.project && <Fact mono>{machine.project}</Fact>}
                  {provider === "proxmox" && <Fact mono>VM {machine.id}</Fact>}
                  {machine.os && <Fact>{machine.os}</Fact>}
                  {machine.addresses?.[0] && <Fact mono>{machine.addresses[0]}</Fact>}
                </>
              }
              {...(verbs.some((verb) => verb.inline)
                ? IdentityVerbs({ verbs, name: title })
                : { menu: <VerbMenu verbs={verbs} label={`More actions for ${title}`} /> })}
            />
          ) : !error && !missing ? (
            <IdentityHeader loading state command={can("service.control") || terminal} />
          ) : null}
          {machine && (
            <Stale form="strip" subject="virtual machine details" error={error} onRetry={refresh} />
          )}
          {controls.error}
        </DetailHead>
        {missing ? (
          <div className="min-h-0 overflow-y-auto">
            <MissingThing icon={Layers} title="Virtual machine not found">
              Check the provider and machine ID, or return to the list to see what is available.
            </MissingThing>
          </div>
        ) : machine && observation ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <MachineOverview machine={machine} controls={controls} />
          </div>
        ) : machine ? (
          <ViewTabs
            pageViews="focus"
            label={`Views of ${title}`}
            value={tab}
            onValueChange={setTab}
            rootClassName="min-h-0 flex-1"
            views={[
              { key: "overview", label: "Overview" },
              { key: "snapshots", label: "Snapshots", count: machine.snapshots?.length },
              ...(terminal ? [{ key: "console", label: "Console" }] : []),
            ]}
          >
            <TabsContent value="overview" className={READING_SCROLL}>
              <div className={READING}>
                <MachineOverview machine={machine} controls={controls} />
              </div>
            </TabsContent>
            <TabsContent value="snapshots" className={READING_SCROLL}>
              <div className={READING}>
                <MachineSnapshots machine={machine} controls={controls} />
              </div>
            </TabsContent>
            {terminal && visited.has("console") && (
              <TabsContent
                value="console"
                forceMount
                hidden={tab !== "console"}
                // The form that opens a session is a reading, on the page's own ground.
                className={cn(
                  DOCKER_TOOL,
                  "has-data-[slot=console-setup]:bg-transparent",
                  tab !== "console" && "hidden",
                )}
              >
                <VMConsole machine={machine} active={tab === "console"} />
              </TabsContent>
            )}
          </ViewTabs>
        ) : error ? (
          <div className="min-h-0 overflow-y-auto">
            <ErrorState error={error} retryable onRetry={refresh} />
          </div>
        ) : (
          <PageViewsWaiting className="min-h-0 flex-1 overflow-hidden">
            <LoadingRows rows={6} />
          </PageViewsWaiting>
        )}
        {controls.dialogs}
      </DetailFrame>
    </Workspace>
  )
}
