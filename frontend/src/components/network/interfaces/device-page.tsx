"use client"

import { PageViewsWaiting } from "@/components/page-views"
import { StaleNotice } from "@/components/stale"
import { useCallback } from "react"
import Link from "@/components/link"
import { useParams, useRouter } from "next/navigation"
import { useAuth } from "@/hooks/use-auth"
import type { PollState } from "@/hooks/use-poll"
import { holdNavigation } from "@/lib/link-guard"
import { Answered } from "@/components/answered"
import { NetworkDevice } from "@/components/icons"
import type { NetworkLink } from "@/lib/types"
import { DetailPage, useDetailTab } from "@/components/detail-page"
import { EmptyState, ErrorState } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { ViewTabList } from "@/components/tabs"
import { Tabs, TabsContent } from "@/components/ui/tabs"

import { DeviceAddresses } from "./device-addresses"
import { DEVICE_TABS, deviceViews, namespaceHref, type DeviceTab } from "./device-facts"
import { DeviceHistory, useDeviceHistory } from "./device-history"
import { DeviceIdentity, DeviceIdentityLoading } from "./device-identity"
import { DevicePorts } from "./device-ports"
import { DeviceSettings } from "./device-settings"
import { DeviceTraffic } from "./device-traffic"
import { useDevices } from "./use-devices"
import { decodeSegment } from "@/lib/route-params"

const LABEL: Record<DeviceTab, string> = {
  traffic: "Traffic",
  addresses: "Addresses",
  ports: "Ports",
  settings: "Settings",
  history: "History",
}

/**
 * One network device, as a place of its own.
 *
 * It was a `SidePanel` over the Interfaces list until 0.8.7: a chart, eight
 * blocks of facts and five forms in a sheet's width, over a list nobody could
 * read behind it, and with no address to send anybody. So a device is a
 * destination with a way back, on the shape a process has
 * (`procs/process-page`): the line it opens on, its views as the view
 * strip under that line with the view in the address.
 */
export function DevicePage() {
  const params = useParams<{ name: string }>()
  const router = useRouter()
  const { can } = useAuth()
  const admin = can("system.admin")
  const name = decodeSegment(params.name)
  const [tab, setTab, opened] = useDetailTab(DEVICE_TABS, { keepMounted: true })
  const { links, live, devices } = useDevices()
  const link = devices?.find((l) => l.name === name)
  // A namespace a device leads into is a page of its own (`namespace-page`).
  const openNamespace = useCallback(
    (kind: "named" | "container", target: string) => {
      const href = namespaceHref(kind, target)
      if (!holdNavigation(href)) router.push(href)
    },
    [router],
  )

  return (
    <DetailPage
      name="Device"
      stateKey="network.device.page"
      refresh={links.refresh}
      back={{ href: "/network/interfaces", label: "Interfaces" }}
      title={name || "Device"}
      identity={
        link ? (
          <DeviceIdentity
            link={link}
            onChanged={links.refresh}
            onDeleted={() => {
              links.refresh()
              router.push("/network/interfaces")
            }}
            onOpenNamespace={openNamespace}
          />
        ) : (
          !devices && !links.error && <DeviceIdentityLoading name={name} />
        )
      }
    >
      {devices && (
        <StaleNotice
          reading="network state"
          error={links.error}
          refresh={links.refresh}
          lastSuccess={links.lastSuccess}
        />
      )}
      {!devices ? (
        links.error ? (
          <ErrorState error={links.error} onRetry={links.refresh} />
        ) : (
          <PageViewsWaiting>
            <LoadingRows />
          </PageViewsWaiting>
        )
      ) : !link ? (
        <EmptyState
          icon={NetworkDevice}
          title={`No device named ${name}`}
          description="A device goes when its container stops, its tunnel is taken down or it is deleted. Pick another from the list."
          action={
            <Link
              href="/network/interfaces"
              className="rounded-sm text-body font-medium underline-offset-2 focus-ring hover:underline"
            >
              Back to the interfaces
            </Link>
          }
        />
      ) : (
        <DeviceViews
          // A device's drafts and readings are its own.
          key={link.name}
          link={link}
          links={devices}
          read={links}
          points={live.series[link.name]}
          admin={admin}
          tab={tab}
          settingsOpened={opened.has("settings")}
          setTab={setTab}
          onChanged={links.refresh}
          onOpenNamespace={openNamespace}
        />
      )}
    </DetailPage>
  )
}

/** The list of a device's views and the one on screen. */
function DeviceViews({
  link,
  links,
  read,
  points,
  admin,
  tab,
  settingsOpened,
  setTab,
  onChanged,
  onOpenNamespace,
}: {
  link: NetworkLink
  links: NetworkLink[]
  /** The read the device is from, which its settings are filled from. */
  read: Pick<PollState<NetworkLink[]>, "loading">
  points: React.ComponentProps<typeof DeviceTraffic>["points"]
  admin: boolean
  tab: DeviceTab
  settingsOpened: boolean
  setTab: (tab: string) => void
  onChanged: () => void
  onOpenNamespace: (kind: "named" | "container", name: string) => void
}) {
  const views = deviceViews(link, admin)
  const shown = views.includes(tab) ? tab : "traffic"
  const history = useDeviceHistory(link.name, admin)
  const counts: Partial<Record<DeviceTab, number>> = {
    ports: links.filter((l) => l.master === link.name).length,
    history: history.changes?.length,
  }
  return (
    <Tabs pageViews value={shown} onValueChange={setTab}>
      <ViewTabList
        label={`Views of ${link.name}`}
        views={views.map((view) => ({ key: view, label: LABEL[view], count: counts[view] }))}
        value={shown}
      />

      <TabsContent value="traffic">
        {shown === "traffic" && (
          <DeviceTraffic
            link={link}
            links={links}
            points={points}
            onOpenNamespace={onOpenNamespace}
            onTab={setTab}
          />
        )}
      </TabsContent>
      <TabsContent value="addresses">
        {shown === "addresses" && <DeviceAddresses link={link} onChanged={onChanged} />}
      </TabsContent>
      <TabsContent value="ports">
        {shown === "ports" && <DevicePorts link={link} links={links} />}
      </TabsContent>
      <TabsContent
        value="settings"
        forceMount
        hidden={shown !== "settings"}
        className="data-[state=inactive]:hidden"
      >
        {settingsOpened && (
          <Answered by={read}>
            <DeviceSettings
              active={shown === "settings"}
              link={link}
              links={links}
              onChanged={onChanged}
            />
          </Answered>
        )}
      </TabsContent>
      <TabsContent value="history">
        {shown === "history" && <DeviceHistory name={link.name} history={history} />}
      </TabsContent>
    </Tabs>
  )
}
