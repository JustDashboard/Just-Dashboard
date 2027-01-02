"use client"

import { useCallback, useMemo, useRef, useState } from "react"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { get, post } from "@/lib/api"
import { driverReading, isDriverCatalogue } from "@/lib/docker-networks"
import { notify } from "@/lib/toast"
import { Modal } from "@/components/modal"
import { Group } from "@/components/panel"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Field, FormNote } from "@/components/form"
import {
  EMPTY_NETWORK,
  NetworkFieldError,
  networkCreation,
  type NetworkDraft,
} from "./network-create-reading"
import { IPAMReservationPicker } from "@/components/network/ipam-reservation-picker"
import type { IPAMReservation } from "@/lib/network/ipam"

export function NewNetworkDialog({
  open,
  onOpenChange,
  onCreated,
  networks,
  inventoryError,
  refreshInventory,
  initialReservationId,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: () => void
  networks: { name: string; subnets: string[] }[]
  inventoryError?: Error
  refreshInventory: () => void
  initialReservationId?: string
}) {
  const { can } = useAuth()
  const admin = can("system.admin")
  const [draft, setDraft] = useState<NetworkDraft>(EMPTY_NETWORK)
  const [advanced, setAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reservations, setReservations] = useState<IPAMReservation[]>([])
  // A consumed or detached link must not initialize this retained draft again.
  const [detachedSeeds, setDetachedSeeds] = useState<string[]>([])
  const activeSeed =
    initialReservationId && !detachedSeeds.includes(initialReservationId)
      ? initialReservationId
      : ""
  const detachSeed = useCallback(() => {
    if (initialReservationId)
      setDetachedSeeds((ids) =>
        ids.includes(initialReservationId) ? ids : [...ids, initialReservationId],
      )
  }, [initialReservationId])
  // What this Engine can create a network with, read when an administrator
  // opens the advanced settings: a plugin can be disabled or removed at any
  // time, so the list is never cached past the dialog.
  const drivers = usePoll<unknown>(
    (signal) => get("/docker/networks/drivers", undefined, signal),
    0,
    [open, advanced],
    { enabled: open && advanced && admin, remember: false },
  )
  const catalogue = isDriverCatalogue(drivers.data) ? drivers.data : undefined
  const driver = driverReading(catalogue, draft.driver, draft.options)
  const driverRefused =
    admin && driver.name !== "bridge" && (!driver.known || !driver.driver?.creatable)
  const [ipamUnavailable, setIPAMUnavailable] = useState(Boolean(initialReservationId))
  const [ipamRefreshKey, setIPAMRefreshKey] = useState(0)
  const reading = useMemo(() => {
    try {
      return { spec: networkCreation(draft, networks) }
    } catch (error) {
      return {
        spec: undefined,
        error: (error as Error).message,
        field: error instanceof NetworkFieldError ? error.field : undefined,
      }
    }
  }, [draft, networks])
  const update = <K extends keyof NetworkDraft>(key: K, value: NetworkDraft[K]) => {
    if (key === "name" || key === "subnet" || key === "ipv6Subnet" || (key === "ipv6" && !value))
      detachSeed()
    if (key === "name") setReservations([])
    if (key === "subnet") setReservations((rows) => rows.filter((row) => row.family !== "inet"))
    if (key === "ipv6Subnet" || (key === "ipv6" && !value))
      setReservations((rows) => rows.filter((row) => row.family !== "inet6"))
    setDraft((previous) => ({ ...previous, [key]: value }))
  }
  const selectReservation = useCallback(
    (row: IPAMReservation | undefined, family: "inet" | "inet6") => {
      detachSeed()
      setReservations((rows) => [
        ...rows.filter(
          (existing) => existing.family !== family && (!row || existing.resource === row.resource),
        ),
        ...(row ? [row] : []),
      ])
      if (!row) return
      setDraft((previous) => ({
        ...previous,
        ...(previous.name !== row.resource
          ? {
              subnet: "",
              gateway: "",
              ipRange: "",
              ipv6: false,
              ipv6Subnet: "",
              ipv6Gateway: "",
              ipv6Range: "",
            }
          : {}),
        name: row.resource,
        ...(family === "inet"
          ? { subnet: row.prefix, gateway: "", ipRange: "" }
          : { ipv6: true, ipv6Subnet: row.prefix, ipv6Gateway: "", ipv6Range: "" }),
      }))
      if (family === "inet6") setAdvanced(true)
    },
    [detachSeed],
  )

  const create = async () => {
    if (
      !reading.spec ||
      busy ||
      inventoryError ||
      activeSeed ||
      ipamUnavailable ||
      driverRefused ||
      !can("service.control")
    )
      return
    setBusy(true)
    try {
      const created = await post<{ ipamWarning?: string }>("/docker/networks/", {
        ...reading.spec,
        ...(reservations.length ? { ipamReservationIds: reservations.map((row) => row.id) } : {}),
      })
      notify.success(`${reading.spec.name} created`)
      if (created.ipamWarning)
        notify.error("Review the planning handoff", new Error(created.ipamWarning))
      onCreated()
      onOpenChange(false)
      setDraft(EMPTY_NETWORK)
      setAdvanced(false)
      setReservations([])
      setDetachedSeeds([])
    } catch (error) {
      if (reservations.length) setIPAMRefreshKey((value) => value + 1)
      notify.error("Could not create the network", error)
    } finally {
      setBusy(false)
    }
  }
  const name = useRef<HTMLInputElement>(null)
  const invalid = draft.name.trim() ? reading.field : undefined
  const hiddenError = !advanced && invalid !== "name" && invalid !== "subnet"
  const field = (key: keyof NetworkDraft, label: string, placeholder = "", hint?: string) => (
    <Field
      label={label}
      htmlFor={`network-${key}`}
      hint={hint}
      error={invalid === key ? reading.error : undefined}
    >
      <Input
        ref={key === "name" ? name : undefined}
        id={`network-${key}`}
        list={key === "driver" && catalogue ? "network-driver-choices" : undefined}
        value={String(draft[key])}
        spellCheck={false}
        className="font-id text-xs"
        placeholder={placeholder}
        disabled={busy}
        onChange={(event) => update(key, event.target.value)}
      />
    </Field>
  )
  const toggle = (key: "internal" | "attachable" | "ipv6", label: string, hint: string) => (
    <Group className="flex items-start gap-3">
      <Switch
        id={`network-${key}`}
        checked={draft[key]}
        onCheckedChange={(checked) => update(key, checked)}
        disabled={busy}
        className="mt-0.5"
      />
      <label htmlFor={`network-${key}`} className="cursor-pointer">
        <span className="block text-xs font-medium">{label}</span>
        <FormNote>{hint}</FormNote>
      </label>
    </Group>
  )

  return (
    <Modal
      open={open}
      onOpenChange={(value) => !busy && onOpenChange(value)}
      size="md"
      title="Create network"
      initialFocus={name}
      description="Choose how these containers connect. Docker owns the network and checks driver availability and address allocation when creating it."
      footer={
        <>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            onClick={create}
            disabled={
              busy ||
              !reading.spec ||
              Boolean(inventoryError) ||
              Boolean(activeSeed) ||
              ipamUnavailable ||
              driverRefused ||
              !can("service.control")
            }
            pending={busy}
          >
            Create
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <IPAMReservationPicker
          open={open}
          owner="docker_network"
          selected={reservations}
          onSelect={selectReservation}
          onUnavailable={setIPAMUnavailable}
          initialId={activeSeed}
          disabled={busy}
          refreshKey={ipamRefreshKey}
        />
        {field("name", "Name", "app-internal")}
        {toggle(
          "internal",
          "Cut it off from the internet",
          "Containers on an internal network can reach its other members. Containers attached to additional networks may still use those paths.",
        )}
        {field(
          "subnet",
          "Subnet (optional)",
          "Docker picks an IPv4 range",
          "Choose an unused range. The preview checks the listed Docker networks. Check host, VPN and provider ranges too.",
        )}
        <Button
          variant="ghost"
          size="sm"
          // Its word starts where the fields do.
          className="-ml-3"
          aria-expanded={advanced}
          aria-controls="network-advanced"
          onClick={() => setAdvanced((shown) => !shown)}
        >
          {advanced ? "Hide advanced settings" : "Advanced settings"}
        </Button>
        {advanced && (
          <div id="network-advanced" className="space-y-4">
            {admin ? (
              <>
                {field("driver", "Network driver", "bridge")}
                {catalogue && (
                  <datalist id="network-driver-choices">
                    {catalogue.drivers
                      .filter((d) => d.creatable)
                      .map((d) => (
                        <option key={d.name} value={d.name} />
                      ))}
                  </datalist>
                )}
                <DriverReading
                  reading={driver}
                  loading={drivers.loading && !drivers.data}
                  unread={Boolean(drivers.error) || (drivers.data !== undefined && !catalogue)}
                  onRetry={drivers.refresh}
                />
              </>
            ) : (
              <FormNote>
                This account creates bridge networks. Other drivers and driver options need
                administrator permission.
              </FormNote>
            )}
            <div className="grid gap-3 @md/overlay:grid-cols-2">
              {field("gateway", "IPv4 gateway (optional)", "192.0.2.1")}
              {field("ipRange", "IPv4 allocation range (optional)", "192.0.2.128/25")}
            </div>
            {toggle(
              "attachable",
              "Allow standalone containers to join",
              "Overlay networks need this to accept ordinary containers. Bridge networks already allow attachment.",
            )}
            {toggle(
              "ipv6",
              "Enable IPv6",
              "Set an explicit IPv6 pool or let Docker allocate one if the daemon supports automatic IPv6 pools.",
            )}
            {draft.ipv6 && (
              <>
                {field("ipv6Subnet", "IPv6 subnet (optional)", "fd00:1::/64")}
                <div className="grid gap-3 @md/overlay:grid-cols-2">
                  {field("ipv6Gateway", "IPv6 gateway (optional)", "fd00:1::1")}
                  {field("ipv6Range", "IPv6 allocation range (optional)", "fd00:1::1000/116")}
                </div>
              </>
            )}
            {(["labels", "options"] as const)
              .filter((key) => key === "labels" || admin)
              .map((key) => (
                <Field
                  key={key}
                  htmlFor={`network-${key}`}
                  label={key === "labels" ? "Labels" : "Driver options"}
                  error={invalid === key ? reading.error : undefined}
                  hint={
                    key === "labels"
                      ? "One key=value per line. Compose and dashboard ownership labels are reserved."
                      : "One key=value per line. Use options supported by the selected driver."
                  }
                >
                  <Textarea
                    id={`network-${key}`}
                    value={draft[key]}
                    disabled={busy}
                    spellCheck={false}
                    className="font-mono text-xs"
                    placeholder={
                      key === "labels"
                        ? "purpose=application"
                        : "com.docker.network.driver.mtu=1400"
                    }
                    onChange={(event) => update(key, event.target.value)}
                  />
                </Field>
              ))}
          </div>
        )}
        {draft.name.trim() && reading.error && (!invalid || hiddenError) && (
          <p role="alert" className="text-hint wrap-anywhere text-destructive">
            {invalid && "Check Advanced settings. "}
            {reading.error}
          </p>
        )}
        {inventoryError && (
          <div role="alert" className="space-y-2 text-xs text-muted-foreground">
            <p>
              The network inventory could not be refreshed. Your draft is retained. Refresh before
              creating to check the known allocations.
            </p>
            <Button size="xs" variant="outline" onClick={refreshInventory}>
              Refresh network inventory
            </Button>
          </div>
        )}
      </div>
    </Modal>
  )
}

/**
 * What the Engine says about the driver being typed: whether it has it, why
 * it would refuse it, and which option keys a built-in driver would ignore.
 * The backend checks the same catalogue before asking the Engine.
 */
function DriverReading({
  reading,
  loading,
  unread,
  onRetry,
}: {
  reading: ReturnType<typeof driverReading>
  loading: boolean
  unread: boolean
  onRetry: () => void
}) {
  if (loading) return <FormNote>Reading this Engine&apos;s network drivers…</FormNote>
  if (unread || !reading.known) {
    return (
      <div className="space-y-1.5">
        <FormNote>
          This Engine&apos;s network drivers could not be read. A bridge network is created as
          usual; any other driver is refused until they can be.
        </FormNote>
        <Button size="xs" variant="outline" onClick={onRetry}>
          Read drivers again
        </Button>
      </div>
    )
  }
  const found = reading.driver
  return (
    <div className="space-y-1.5">
      {!found ? (
        <p role="alert" className="text-xs text-destructive">
          This Engine has no {reading.name} network driver. Install and enable its plugin first.
        </p>
      ) : !found.creatable ? (
        <p role="alert" className="text-xs text-destructive">
          {reading.name} cannot create a network here: {found.reason}
        </p>
      ) : found.source === "plugin" ? (
        <FormNote>
          {reading.name} is an installed plugin&apos;s driver. Its options are the plugin&apos;s own
          and are passed through unchecked; the plugin decides what they do.
        </FormNote>
      ) : (
        <FormNote>
          {reading.name} is built into Docker
          {found.options.length > 0 &&
            `; it documents ${found.options.map((option) => option.key).join(", ")}`}
          .
        </FormNote>
      )}
      {reading.ignored.length > 0 && (
        <p role="alert" className="text-xs text-warning">
          Docker ignores options {reading.name} does not document, so these would silently not
          apply: <span className="font-id">{reading.ignored.join(", ")}</span>
        </p>
      )}
    </div>
  )
}
