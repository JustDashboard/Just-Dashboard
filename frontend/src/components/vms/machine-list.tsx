"use client"

import Link from "@/components/link"
import { ChipStrip } from "@/components/chips"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import { Fact, FactLine } from "@/components/fact-line"
import { FilterChoices } from "@/components/filter-choices"
import { Layers, MagnifyingGlass, Plus } from "@/components/icons"
import { SearchInput } from "@/components/search-input"
import { EmptyState } from "@/components/state"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import { Select, SelectItem } from "@/components/ui/select"
import { VerbMenu } from "@/components/verbs"
import { plural } from "@/lib/format"
import type { VMMachine, VMProvider } from "@/lib/types"
import {
  createHref,
  displayID,
  filterVMs,
  machineHref,
  memorySize,
  providerName,
  VM_FILTERS,
  VM_SORTS,
  VM_STATES,
} from "@/lib/vms"
import type { VMControls } from "./actions"
import { VMMark, VMState } from "./shared"

export function NewVMButton({ provider }: { provider?: VMProvider }) {
  return (
    <Button size="sm" asChild>
      <Link href={createHref(provider?.id)}>
        <Plus />
        New VM
      </Link>
    </Button>
  )
}

export function MachineList({
  machines,
  provider,
  filters,
  change,
  controls,
  create,
  onProviders,
}: {
  machines?: VMMachine[]
  provider?: VMProvider
  filters: typeof VM_FILTERS
  change: (next: typeof VM_FILTERS, immediate?: boolean) => void
  controls: VMControls
  create: boolean
  onProviders?: () => void
}) {
  const observations = !!provider?.observations
  const { state, sort, counts, shown, total } = filterVMs(
    machines ?? [],
    observations ? { ...VM_FILTERS, q: filters.q } : filters,
  )
  if (machines?.length === 0) {
    const needsSource = provider?.create === "clone" && provider.id !== "libvirt"
    return (
      <EmptyState
        icon={Layers}
        title={
          observations
            ? "No hypervisor processes detected"
            : provider
              ? `No machines on ${provider.name}`
              : "No virtual machines"
        }
        description={
          needsSource
            ? "Add a machine or template in the provider before making a clone."
            : provider?.id === "libvirt" && create
              ? "Choose a Linux installer to create your first machine."
              : provider?.scope
        }
        action={
          create && !needsSource ? (
            <NewVMButton provider={provider} />
          ) : (
            onProviders && (
              <Button size="sm" variant="outline" onClick={onProviders}>
                View providers
              </Button>
            )
          )
        }
      />
    )
  }
  const toolbar = !provider || machines?.length !== 1 || !!filters.q || state !== "all"
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {toolbar && (
        <ListToolbar
          // On a phone the chips are one menu, which stands beside the sort.
          className="max-sm:*:last:basis-auto max-sm:*:last:pt-0"
          search={
            <SearchInput
              aria-label={observations ? "Search processes" : "Search virtual machines"}
              placeholder={provider ? "Name, project or address" : "Name, provider or address"}
              value={filters.q}
              onChange={(e) => change({ ...filters, q: e.target.value })}
              onBlur={() => change(filters, true)}
              clearable
            />
          }
          sort={
            !observations && (
              <Select
                size="sm"
                value={provider && sort === "provider" ? "name" : sort}
                aria-label={observations ? "Sort processes" : "Sort virtual machines"}
                onValueChange={(next) => change({ ...filters, sort: next }, true)}
              >
                {Object.entries(VM_SORTS).map(([value, label]) =>
                  provider && value === "provider" ? null : (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ),
                )}
              </Select>
            )
          }
          chips={
            !observations && (
              <ChipStrip bleed={false} role="group" aria-label="Filter machines by state">
                <FilterChoices
                  all={{ value: "all", label: "All", count: machines && total }}
                  showAll
                  options={Object.entries(counts)
                    .filter(([key, count]) => key === state || count)
                    .map(([key, count]) => ({
                      value: key,
                      label: VM_STATES[key as VMMachine["state"]],
                      count: machines && count,
                    }))}
                  value={state}
                  onChange={(next) => change({ ...filters, state: next }, true)}
                />
              </ChipStrip>
            )
          }
        />
      )}
      {!machines ? (
        <ChoiceListSkeleton rows={6} lines={2} />
      ) : !shown.length ? (
        <EmptyState
          className="py-6"
          icon={MagnifyingGlass}
          title={observations ? "No processes match" : "No machines match"}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() => change({ ...VM_FILTERS, sort }, true)}
            >
              Clear filters
            </Button>
          }
        />
      ) : (
        <ChoiceList aria-label={observations ? "Detected processes" : "Virtual machines"}>
          {shown.map((vm) => {
            const key = machineHref(vm, false)
            const verbs = controls.verbs(vm, undefined, !!provider)
            return (
              <ChoiceRow
                key={key}
                workspaceItem={{ id: key, name: vm.name }}
                title={
                  <span className="font-id" title={vm.name}>
                    {vm.name}
                  </span>
                }
                verb={`Open ${vm.name} on ${providerName(vm.provider)}${vm.project ? " in " + vm.project : ""}`}
                href={machineHref(vm, !!provider)}
                busy={controls.busy(vm)}
                leading={<VMMark machine={vm} />}
                description={
                  // A narrow row keeps the first complete facts. Shrinking all of
                  // them together turned a project and an address into four ellipses.
                  <FactLine className="h-4 [&_[data-slot=fact]]:truncate">
                    {!provider && <Fact>{providerName(vm.provider)}</Fact>}
                    {vm.project && <Fact mono>{vm.project}</Fact>}
                    {vm.provider === "proxmox" && <Fact mono>VM {vm.id}</Fact>}
                    {vm.os && <Fact>{vm.os}</Fact>}
                    {vm.addresses?.[0] && <Fact mono>{vm.addresses[0]}</Fact>}
                    {provider &&
                      !vm.project &&
                      !vm.os &&
                      !vm.addresses?.length &&
                      vm.provider !== "proxmox" &&
                      displayID(vm) && <Fact mono>{displayID(vm)}</Fact>}
                  </FactLine>
                }
                trailing={
                  <>
                    <span className="flex @lg/choice:w-24">
                      <VMState machine={vm} />
                    </span>
                    <span className="numeric hidden w-20 text-right text-hint text-muted-foreground @2xl/choice:block">
                      {vm.cpus ? plural(vm.cpus, "vCPU") : "—"}
                    </span>
                    <span className="numeric mr-2 hidden w-20 text-right text-hint text-muted-foreground @2xl/choice:block">
                      {vm.memoryMiB ? memorySize(vm.memoryMiB) : "—"}
                    </span>
                  </>
                }
                actions={
                  verbs.length > 0 && (
                    <VerbMenu label={`More actions for ${vm.name}`} verbs={verbs} />
                  )
                }
              />
            )
          })}
        </ChoiceList>
      )}
    </div>
  )
}
