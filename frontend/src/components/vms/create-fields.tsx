"use client"

import Link from "next/link"
import { useState } from "react"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { ChoiceList, ChoiceRow, GroupRule } from "@/components/choice-row"
import { Field, FormFact, FormFacts } from "@/components/form"
import { Layers, MagnifyingGlass } from "@/components/icons"
import { ProductLogo } from "@/components/product-logo"
import { SearchInput } from "@/components/search-input"
import { EmptyState, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { plural } from "@/lib/format"
import type {
  VMCloudChoices,
  VMCreateRequest,
  VMInstallMedium,
  VMMachine,
  VMProvider,
} from "@/lib/types"
import { canCreateVM, diskSize, filterVMs, memorySize, providerHref, VM_FILTERS } from "@/lib/vms"
import { cloneSources, type VMDraft } from "@/lib/vms-create"
import { ResourceInputs } from "./resources"
import { providerLogo, VMMark, VMState } from "./shared"

export function ProviderChoices({
  providers,
  pick,
}: {
  providers: VMProvider[]
  pick: (id: string) => void
}) {
  const available = providers.filter(canCreateVM)
  if (!available.length)
    return (
      <EmptyState
        icon={Layers}
        title="No provider can create a machine"
        description="Set up a local hypervisor or connect a cloud account to create a VM."
        action={
          <Button asChild>
            <Link href="/vms?tab=providers">View providers</Link>
          </Button>
        }
      />
    )
  const groups = [
    { label: "On this server", items: available.filter((item) => !item.cloud) },
    { label: "Cloud", items: available.filter((item) => item.cloud) },
  ]
  return groups.map(({ label, items }) =>
    items.length ? (
      <div key={label} className="@container/providers flex min-w-0 flex-col gap-3">
        <GroupRule label={label} />
        <ChoiceGrid columns="fill">
          {items.map((provider, index) => (
            <ChoiceCard
              key={provider.id}
              index={index}
              className="@max-3xs/providers:flex-col @max-3xs/providers:[&_.line-clamp-2]:line-clamp-none @max-3xs/providers:[&_button]:wrap-anywhere @max-3xs/providers:[&_button]:whitespace-normal"
              title={provider.name}
              verb={`Use ${provider.name}`}
              logo={<ProductLogo id={providerLogo(provider.id)} fallback={Layers} size="sm" />}
              description={
                provider.cloud
                  ? "Create a billable VM"
                  : provider.id === "libvirt"
                    ? "Install from an ISO or clone a machine"
                    : provider.create === "clone"
                      ? "Clone a stopped machine or template"
                      : "Launch from an image"
              }
              onClick={() => pick(provider.id)}
            />
          ))}
        </ChoiceGrid>
      </div>
    ) : null,
  )
}

function mediaConsole(media: VMInstallMedium) {
  return media.display === "vnc" ? "Graphical display" : "Serial console"
}

function mediaNetwork(media: VMInstallMedium) {
  return media.network === "default" ? "Default network (NAT)" : "Offline"
}

function InstallerChoices({
  provider,
  pick,
}: {
  provider: VMProvider
  pick: (id: string) => void
}) {
  return (
    <>
      <GroupRule label="Linux installers" />
      {provider.consoleDisabled && !!provider.installMedia?.length && (
        <Notice tone="warning" title="A host console is required">
          Dashboard consoles are disabled. Check that you can reach the guest through Libvirt on the
          server before starting an installation.
        </Notice>
      )}
      {!!provider.installMedia?.length && (
        <ChoiceList aria-label="Linux installers">
          {provider.installMedia.map((media) => (
            <ChoiceRow
              key={media.id}
              workspaceItem={{ id: media.id, name: media.name }}
              wrapTitle
              title={<span className="font-mono">{media.name}</span>}
              verb={
                media.display === "vnc"
                  ? `Boot ${media.name} with a graphical display`
                  : `Install from ${media.name}`
              }
              description={`${mediaConsole(media)} · ${mediaNetwork(media)}`}
              onSelect={() => pick(media.id)}
            />
          ))}
        </ChoiceList>
      )}
      {provider.mediaMessage && <Notice title={provider.mediaMessage} />}
    </>
  )
}

export function CloneChoices({
  provider,
  machines,
  pick,
  refresh,
  missing,
}: {
  provider: VMProvider
  machines: VMMachine[]
  pick: (id: string) => void
  refresh: () => void
  missing: boolean
}) {
  const [query, setQuery] = useState("")
  const sources = cloneSources(provider, machines)
  const { shown } = filterVMs(sources, { ...VM_FILTERS, q: query })
  const libvirt = provider.id === "libvirt"
  return (
    <>
      {missing && <Notice tone="warning" title="The selected source is no longer available." />}
      {libvirt && <InstallerChoices provider={provider} pick={pick} />}
      {libvirt && !!sources.length && <GroupRule label="Clone a machine" />}
      {!sources.length ? (
        !provider.installMedia?.length && (
          <EmptyState
            icon={Layers}
            title="No machine is ready to clone"
            description={`Check the source machine or template in ${provider.name}. A running machine must be shut down before cloning.`}
            action={
              <Button variant="outline" onClick={refresh}>
                Check again
              </Button>
            }
          />
        )
      ) : (
        <>
          <SearchInput
            value={query}
            aria-label="Search clone sources"
            placeholder="Name, ID or operating system"
            clearable
            onChange={(event) => setQuery(event.target.value)}
          />
          {shown.length ? (
            <ChoiceList aria-label="Clone sources">
              {shown.map((machine) => (
                <ChoiceRow
                  key={machine.id}
                  workspaceItem={{ id: machine.id, name: machine.name }}
                  title={<span className="font-mono">{machine.name}</span>}
                  verb={`Clone ${machine.name}`}
                  description={[
                    machine.id,
                    machine.os,
                    machine.cpus && plural(machine.cpus, "vCPU"),
                    machine.memoryMiB && memorySize(machine.memoryMiB),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  leading={<VMMark machine={machine} />}
                  trailing={<VMState machine={machine} />}
                  onSelect={() => pick(machine.id)}
                />
              ))}
            </ChoiceList>
          ) : (
            <EmptyState
              icon={MagnifyingGlass}
              title="No sources match"
              action={
                <Button size="sm" variant="outline" onClick={() => setQuery("")}>
                  Clear search
                </Button>
              }
            />
          )}
        </>
      )}
    </>
  )
}

type Fields = {
  provider: VMProvider
  draft: VMDraft
  patch: (next: Partial<VMDraft>) => void
  errors?: Partial<Record<keyof VMDraft, string>>
}

export function ImageSource({ provider, draft, patch, errors }: Fields) {
  const hint =
    provider.id === "incus"
      ? "Use an images: alias such as debian/12 or ubuntu/24.04/cloud. Leave out the remote name."
      : provider.id === "lxd"
        ? "Use an Ubuntu release or codename, such as 24.04 or noble."
        : "Use lts for the latest Ubuntu LTS, or enter a release such as 24.04."
  return (
    <Field label="Image alias" hint={hint} error={errors?.source}>
      <Input
        className="font-mono"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="none"
        required
        name="source"
        value={draft.source}
        onChange={(event) => patch({ source: event.target.value })}
      />
    </Field>
  )
}

export function VMSettings({
  provider,
  draft,
  patch,
  errors,
  source,
  media,
}: Fields & { source?: VMMachine; media?: VMInstallMedium }) {
  return (
    <>
      {media && (
        <FormFacts>
          <FormFact label="Installer" mono>
            {media.name}
          </FormFact>
          <FormFact label="Console">{mediaConsole(media)}</FormFact>
          <FormFact label="Network">{mediaNetwork(media)}</FormFact>
        </FormFacts>
      )}
      {source && (
        <FormFacts>
          <FormFact label="Clone of" mono>
            {source.name}
          </FormFact>
          <FormFact label="ID" mono>
            {source.id}
          </FormFact>
        </FormFacts>
      )}
      <Field
        label="Name"
        hint="Use lowercase letters, digits and hyphens. Start with a letter."
        error={errors?.name}
      >
        <Input
          required
          name="name"
          autoComplete="off"
          className="font-mono"
          autoCapitalize="none"
          spellCheck={false}
          value={draft.name}
          onChange={(event) => patch({ name: event.target.value })}
        />
      </Field>
      {provider.id === "proxmox" && (
        <Field
          label="VM ID"
          hint="Choose an unused number from 100 to 999,999,999."
          error={errors?.vmid}
        >
          <Input
            required
            name="vmid"
            inputMode="numeric"
            autoComplete="off"
            value={draft.vmid}
            onChange={(event) => patch({ vmid: event.target.value })}
          />
        </Field>
      )}
      {(provider.create === "image" || media) && (
        <>
          <ResourceInputs fields={draft} patch={patch} errors={errors} />
          <Field label="Disk (GiB)" error={errors?.diskGiB}>
            <Input
              required
              name="diskGiB"
              inputMode="numeric"
              autoComplete="off"
              value={draft.diskGiB}
              onChange={(event) => patch({ diskGiB: event.target.value })}
            />
          </Field>
        </>
      )}
    </>
  )
}

export function VMReview({
  provider,
  request,
  source,
  media,
  choices,
}: {
  provider: VMProvider
  request: VMCreateRequest
  source?: VMMachine
  media?: VMInstallMedium
  choices?: VMCloudChoices
}) {
  const facts: [string, string][] = [["Name", request.name]]
  if (request.vmid) facts.push(["VM ID", String(request.vmid)])
  if (source) {
    facts.push(["Clone of", source.name], ["Source ID", source.id])
  } else if (media) {
    facts.push(
      ["Installer", media.name],
      ["Console", mediaConsole(media)],
      ["Network", mediaNetwork(media)],
    )
  } else if (provider.cloud) {
    if (provider.scope) facts.push(["Scope", provider.scope])
    for (const field of choices?.fields ?? []) {
      const value = request.options?.[field.key]
      if (!value) continue
      const label = field.options?.find((item) => item.value === value)?.label
      facts.push([field.label, field.secret ? "Provided" : (label ?? value)])
    }
  } else {
    facts.push(["Image", request.source])
    if (provider.id === "incus" || provider.id === "lxd") facts.push(["Project", "default"])
  }
  const cpus = request.cpus ?? source?.cpus
  const memory = request.memoryMiB ?? source?.memoryMiB
  const disk = request.diskGiB ?? source?.diskGiB
  if (cpus) facts.push(["CPUs", String(cpus)])
  if (memory) facts.push(["Memory", memorySize(memory)])
  if (disk) facts.push(["Disk", diskSize(disk)])
  return (
    <>
      <dl className="min-w-0 divide-y divide-hairline">
        {facts.map(([label, value], index) => (
          <div
            className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-body wrap-anywhere"
            key={index}
          >
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      {provider.cloud ? (
        <Notice tone="warning" title="This creates billable cloud resources">
          {provider.name} may charge your connected account for the machine, attached storage,
          public addresses and network use. Check the provider’s rates before creating it.
        </Notice>
      ) : media ? (
        <Notice title="The Linux installer starts immediately">
          {provider.consoleDisabled
            ? media.display === "vnc"
              ? "Dashboard consoles are disabled. Finish installing through a Libvirt graphics client on the server. The display has no VNC listener."
              : "Dashboard consoles are disabled. Use virsh console on the server to finish installing Linux."
            : media.display === "vnc"
              ? "Choose Display in the machine’s Console to finish installing Linux. The display uses Libvirt without opening a network port."
              : "Open the serial console to finish installing Linux."}{" "}
          If the installer powers off the VM, start it again to boot from its new disk.
        </Notice>
      ) : source ? (
        <Notice tone="warning" title="The clone starts powered off">
          It inherits the source disks and configuration. Check copied credentials and static
          addresses before starting it.
        </Notice>
      ) : (
        <Notice title="The machine starts immediately">
          {provider.id === "multipass"
            ? "Multipass downloads the Ubuntu image if needed."
            : "The provider uses the default project and profile. It downloads the image if needed."}
        </Notice>
      )}
    </>
  )
}

export function ProviderLink({ provider }: { provider: VMProvider }) {
  return (
    <Button variant="outline" size="sm" asChild>
      <Link href={providerHref(provider.id)}>Open provider</Link>
    </Button>
  )
}
