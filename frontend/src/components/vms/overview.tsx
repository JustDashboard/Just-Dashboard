"use client"

import { useState } from "react"
import { CopyValue } from "@/components/copy"
import { Connection, Cpu, Database, Layers } from "@/components/icons"
import { HUE } from "@/components/live-figure"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { NoReading, ReadingLine, ReadingLines, ReadingMark } from "@/components/reading-line"
import { Row, RowList } from "@/components/row-list"
import { EmptyNote, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { VerbMenu, type MenuVerb } from "@/components/verbs"
import { plural } from "@/lib/format"
import type { VMMachine } from "@/lib/types"
import {
  diskSize,
  displayID,
  memorySize,
  providerHref,
  providerName,
  snapshotTime,
} from "@/lib/vms"
import type { VMControls } from "./actions"
import { ResizeVM } from "./resources"

type Details = { machine: VMMachine; controls: VMControls }

// Give the label its natural width. When a UUID or address and its copy button
// cannot fit beside it, the whole value moves to the next line.
const VALUE_ROW =
  "flex-wrap gap-y-1.5 [&>span:first-child]:flex-auto [&>span:last-child]:max-w-full [&>span:last-child]:text-body"
// A name or an address, in the size and face of the plain values round it.
const VALUE = "[&_code]:font-id [&_code]:text-body"

export function MachineOverview({ machine, controls }: Details) {
  const [editing, setEditing] = useState(false)
  const { cpus, memoryMiB, diskGiB, networks, disks } = machine
  const addresses = [
    ...new Set([
      ...(machine.addresses ?? []),
      ...(networks?.flatMap((item) => item.addresses ?? []) ?? []),
    ]),
  ]
  const provider = providerName(machine.provider)
  const machineID = displayID(machine)
  if (machine.provider === "standalone")
    return (
      <Panel>
        <PanelHeader
          title="Detected process"
          link={{ label: provider, href: providerHref(machine.provider) }}
        />
        <PanelBody flush>
          <Notice title="Read-only observation">
            {machine.note ?? "This process may already appear as a managed machine."}
          </Notice>
          {machineID && <CopyValue value={machineID} label="Copy process ID" />}
        </PanelBody>
      </Panel>
    )
  return (
    <div className="flex min-w-0 flex-col gap-6">
      {machine.note && <Notice tone="warning" title={machine.note} />}
      <Panel framed>
        <PanelHeader
          title="Resources"
          actions={
            controls.allowed(machine, "resize") && (
              <Button
                size="sm"
                variant="outline"
                disabled={controls.busy(machine)}
                onClick={() => setEditing(true)}
              >
                Edit resources
              </Button>
            )
          }
        />
        <PanelBody flush>
          <ReadingLines reflow>
            <ReadingLine name="CPUs" mark={<ReadingMark glyph={Cpu} hue={HUE.cpu} />}>
              {cpus ? plural(cpus, "virtual CPU") : <NoReading>Not reported</NoReading>}
            </ReadingLine>
            <ReadingLine name="Memory" mark={<ReadingMark glyph={Layers} hue={HUE.mem} />}>
              {memoryMiB ? memorySize(memoryMiB) : <NoReading>Not reported</NoReading>}
            </ReadingLine>
            <ReadingLine
              name="Storage"
              mark={<ReadingMark glyph={Database} hue={HUE.disk} />}
              hint={diskGiB && disks?.length ? plural(disks.length, "disk") : undefined}
            >
              {diskGiB ? (
                diskSize(diskGiB)
              ) : disks?.length ? (
                plural(disks.length, "disk")
              ) : (
                <NoReading>Not reported</NoReading>
              )}
            </ReadingLine>
            <ReadingLine
              name="Network"
              mark={<ReadingMark glyph={Connection} hue={HUE.net} />}
              hint={networks?.length ? plural(networks.length, "interface") : undefined}
            >
              {addresses.length ? (
                <span className="font-id">{addresses[0]}</span>
              ) : (
                <NoReading>No address reported</NoReading>
              )}
            </ReadingLine>
          </ReadingLines>
        </PanelBody>
      </Panel>
      <Panel framed>
        <PanelHeader
          title="Configuration"
          link={{ label: provider, href: providerHref(machine.provider) }}
        />
        <PanelBody flush>
          <RowList reflow>
            {machine.os && (
              <Row
                className={VALUE_ROW}
                title="Operating system"
                trailing={<span className="wrap-anywhere">{machine.os}</span>}
              />
            )}
            {machine.project && (
              <Row
                className={VALUE_ROW}
                title="Project"
                trailing={
                  <CopyValue value={machine.project} label="Copy project name" className={VALUE} />
                }
              />
            )}
            {machineID && (
              <Row
                className={VALUE_ROW}
                title="Machine ID"
                trailing={<CopyValue value={machineID} label="Copy machine ID" className={VALUE} />}
              />
            )}
            <BootPolicy machine={machine} controls={controls} />
          </RowList>
        </PanelBody>
      </Panel>
      {!!disks?.length && (
        <Panel framed>
          <PanelHeader title="Disks" count={disks.length} />
          <PanelBody flush>
            <RowList reflow>
              {disks.map((disk, index) => (
                <Row
                  key={index}
                  className={VALUE_ROW}
                  title={<span className="font-id">{disk.name}</span>}
                  subtitle={disk.format}
                  trailing={disk.sizeGiB ? diskSize(disk.sizeGiB) : undefined}
                />
              ))}
            </RowList>
          </PanelBody>
        </Panel>
      )}
      {(!!networks?.length || addresses.length > 0) && (
        <Panel framed>
          <PanelHeader title="Network" />
          <PanelBody flush>
            <RowList reflow>
              {networks?.map((network, index) => (
                <Row
                  key={index}
                  className={VALUE_ROW}
                  title={<span className="font-id">{network.name}</span>}
                  subtitle={network.network}
                  mono
                  trailing={
                    network.mac && (
                      <CopyValue
                        value={network.mac}
                        label={`Copy MAC address of ${network.name}`}
                        className={VALUE}
                      />
                    )
                  }
                />
              ))}
              {addresses.map((address) => {
                const network = networks?.find((item) => item.addresses?.includes(address))
                return (
                  <Row
                    key={address}
                    className={VALUE_ROW}
                    title={address.includes(":") ? "IPv6" : "IPv4"}
                    subtitle={network?.name}
                    mono
                    trailing={
                      <CopyValue value={address} label={`Copy ${address}`} className={VALUE} />
                    }
                  />
                )
              })}
            </RowList>
          </PanelBody>
        </Panel>
      )}
      {editing && (
        <ResizeVM machine={machine} controls={controls} close={() => setEditing(false)} />
      )}
    </div>
  )
}

function BootPolicy({ machine, controls }: Details) {
  const { autostart, actions } = machine
  if (
    autostart == null &&
    !actions?.includes("enable-autostart") &&
    !actions?.includes("disable-autostart")
  )
    return null
  const options: MenuVerb[] = []
  for (const action of ["enable-autostart", "disable-autostart"] as const) {
    if (!controls.allowed(machine, action)) continue
    const enable = action === "enable-autostart"
    options.push({
      key: action,
      label: enable ? "Enable autostart" : "Disable autostart",
      disabled: controls.busy(machine),
      run: () =>
        void controls.run(
          machine,
          action,
          `Autostart ${enable ? "enabled" : "disabled"} for ${machine.name}`,
        ),
    })
  }
  return (
    <Row
      className={VALUE_ROW}
      title="Autostart"
      subtitle="When the server starts"
      trailing={
        <>
          {autostart == null
            ? machine.provider === "incus" || machine.provider === "lxd"
              ? "Restore last state"
              : "Provider default"
            : autostart
              ? "On"
              : "Off"}
          {!!options.length && <VerbMenu label="Change autostart" verbs={options} />}
        </>
      }
    />
  )
}

export function MachineSnapshots({ machine, controls }: Details) {
  const snapshots = machine.snapshots ?? []
  const counts = new Map<string, number>()
  for (const { name } of snapshots) counts.set(name, (counts.get(name) ?? 0) + 1)
  const canCreate = controls.allowed(machine, "snapshot")
  return (
    <Panel framed={snapshots.length > 0}>
      <PanelHeader
        title="Snapshots"
        actions={
          canCreate && (
            <Button
              size="sm"
              variant="outline"
              disabled={controls.busy(machine)}
              onClick={() => controls.snapshot(machine)}
            >
              Create snapshot
            </Button>
          )
        }
      />
      <PanelBody flush>
        {machine.note && (
          <Notice tone="warning" title={machine.note} className="group-data-[framed]/panel:mx-5" />
        )}
        {snapshots.length ? (
          <RowList reflow>
            {snapshots.map((snapshot) => {
              const duplicate = (counts.get(snapshot.name) ?? 0) > 1
              const label = duplicate ? `${snapshot.name} (${snapshot.id})` : snapshot.name
              const verbs: MenuVerb[] = []
              for (const action of ["restore", "delete-snapshot"] as const) {
                if (snapshot.noRestore && action === "restore") continue
                if (snapshot.noDelete && action === "delete-snapshot") continue
                if (!controls.allowed(machine, action)) continue
                verbs.push({
                  key: action,
                  label: action === "restore" ? "Restore" : "Delete",
                  danger: true,
                  disabled: controls.busy(machine),
                  run: () => controls.applySnapshot(machine, snapshot, action),
                })
              }
              return (
                <Row
                  key={snapshot.id}
                  title={<span className="font-id">{snapshot.name}</span>}
                  subtitle={[snapshotTime(snapshot), duplicate && snapshot.id]
                    .filter(Boolean)
                    .join(" · ")}
                  trailing={
                    !!verbs.length && <VerbMenu verbs={verbs} label={`More actions for ${label}`} />
                  }
                />
              )
            })}
          </RowList>
        ) : (
          <EmptyNote>
            {machine.provider === "vultr"
              ? "No automatic backups are available. Manage manual snapshots in Vultr."
              : "The provider reported no snapshots for this machine."}
          </EmptyNote>
        )}
      </PanelBody>
    </Panel>
  )
}
