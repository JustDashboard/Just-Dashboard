"use client"

import { ChipStrip } from "@/components/chips"
import { ChoiceList, ChoiceRow, GroupRule } from "@/components/choice-row"
import { FilterChoices } from "@/components/filter-choices"
import { Layers, MagnifyingGlass } from "@/components/icons"
import { ProductLogo } from "@/components/product-logo"
import { SearchInput } from "@/components/search-input"
import { EmptyState } from "@/components/state"
import { ListToolbar } from "@/components/toolbar"
import { Button } from "@/components/ui/button"
import { plural } from "@/lib/format"
import type { VMInventory } from "@/lib/types"
import { filterProviders, PROVIDER_FILTERS, providerHref } from "@/lib/vms"
import { providerLogo, ProviderState } from "./shared"

const GROUPS = { ready: "Ready", setup: "Set up", unavailable: "Unavailable" }

export function ProviderDirectory({
  inventory,
  filters,
  change,
}: {
  inventory: VMInventory
  filters: typeof PROVIDER_FILTERS
  change: (next: typeof PROVIDER_FILTERS, immediate?: boolean) => void
}) {
  const { shown, status, counts } = filterProviders(inventory.providers, filters)
  const groups = [
    {
      name: "On this server",
      providers: shown.filter((item) => !item.cloud && !item.observations),
    },
    { name: "Cloud", providers: shown.filter((item) => item.cloud) },
    { name: "Detected processes", providers: shown.filter((item) => item.observations) },
  ]
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ListToolbar
        search={
          <SearchInput
            aria-label="Search VM providers"
            placeholder="Provider or tool"
            value={filters.providers}
            onChange={(event) => change({ ...filters, providers: event.target.value })}
            onBlur={() => change(filters, true)}
            clearable
          />
        }
        chips={
          <ChipStrip role="group" aria-label="Filter providers by availability">
            <FilterChoices<string>
              all={{ value: "all", label: "All", count: counts.all }}
              showAll
              options={Object.entries(GROUPS).map(([value, label]) => ({
                value,
                label,
                count: counts[value as keyof typeof GROUPS],
              }))}
              value={status}
              onChange={(availability) => change({ ...filters, availability }, true)}
            />
          </ChipStrip>
        }
      />
      {!shown.length && (
        <EmptyState
          className="py-6"
          icon={MagnifyingGlass}
          title="No providers match"
          action={
            <Button size="sm" variant="outline" onClick={() => change(PROVIDER_FILTERS, true)}>
              Clear filters
            </Button>
          }
        />
      )}
      {groups.map(({ name, providers }) =>
        providers.length ? (
          <div key={name} className="flex min-w-0 flex-col gap-3">
            <GroupRule label={name} count={providers.length} />
            <ChoiceList aria-label={name}>
              {providers.map((provider) => {
                const count = inventory.machines.filter((vm) => vm.provider === provider.id).length
                const reported = provider.observations
                  ? plural(count, "process", "processes")
                  : plural(count, "machine")
                return (
                  <ChoiceRow
                    workspaceItem={{ id: provider.id, name: provider.name }}
                    key={provider.id}
                    href={providerHref(provider.id)}
                    leading={
                      <ProductLogo size="sm" id={providerLogo(provider.id)} fallback={Layers} />
                    }
                    verb={`Open ${provider.name}`}
                    title={provider.name}
                    wrapTitle
                    description={
                      provider.status === "ready"
                        ? [reported, !provider.cloud && provider.tool, provider.scope]
                            .filter(Boolean)
                            .join(" · ")
                        : (provider.message ?? provider.scope)
                    }
                    trailing={
                      <span className="flex @lg/choice:w-32">
                        <ProviderState provider={provider} />
                      </span>
                    }
                  />
                )
              })}
            </ChoiceList>
          </div>
        ) : null,
      )}
    </div>
  )
}
