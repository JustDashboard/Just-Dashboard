"use client"

import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { useAuth } from "@/hooks/use-auth"
import { errorMessage, post } from "@/lib/api"
import { dayMinuteAt } from "@/lib/format"
import {
  DNS_SERVICE_BASE,
  readDNSChange,
  readDNSChangeRequest,
  type DNSChangeRequest,
  type DNSNativeGroup,
  type DNSNativeReading,
  type DNSServiceChange,
  type DNSServiceView,
} from "@/lib/network/dns-services"
import { CopyValue } from "@/components/copy"
import { Explain } from "@/components/explain"
import { Field, OptionRow } from "@/components/form"
import { ChoiceCard, ChoiceGrid } from "@/components/choice-card"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { EmptyNote, Notice } from "@/components/state"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { dnsDraftLines, dnsStageProblem } from "./service-form"
import { DNSServicePolicyForm, type DNSPolicyAction } from "./service-policy-form"

/**
 * A section of the inventory: a title, its count at the far
 * end where it counts rows (design-system §5).
 */
function InventorySection({
  title,
  count,
  children,
}: {
  title: string
  count?: number
  children: ReactNode
}) {
  return (
    <Panel plain aria-label={title}>
      <PanelHeader
        title={title}
        actions={
          count !== undefined && (
            <span
              className="numeric text-hint text-muted-foreground"
              aria-label={`${count} ${title.toLowerCase()}`}
            >
              {count}
            </span>
          )
        }
      />
      <PanelBody className="space-y-4">{children}</PanelBody>
    </Panel>
  )
}

function Reading({ label, value }: { label: string; value: DNSNativeReading }) {
  return (
    <div className="min-w-0 text-body">
      <p className="font-medium">
        {label} · {value.state}
      </p>
      <p className="text-hint break-words text-muted-foreground">Basis: {value.basis}</p>
      <p className="break-words text-muted-foreground">{value.summary}</p>
    </div>
  )
}

/**
 * One fact of the Overview: what it is on the left, what it says on the
 * right, as a line of words rather than "Label: value".
 */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-0.5 py-2 text-body sm:grid-cols-[10rem_minmax(0,1fr)]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

/** A native reading as a line: its state, what it says, and what it rests on behind a tip. */
function ReadingFact({ label, value }: { label: string; value: DNSNativeReading }) {
  return (
    <Line label={label}>
      <span className="inline-flex items-center gap-1.5">
        <span className="font-medium">
          {value.state === "verified_https"
            ? "Verified HTTPS"
            : value.state === "loopback_http"
              ? "Loopback HTTP"
              : value.state.replaceAll("_", " ")}
        </span>
        <Explain label={`What the ${label.toLowerCase()} reading rests on`}>{value.basis}</Explain>
      </span>
      <span className="block text-hint text-muted-foreground">{value.summary}</span>
    </Line>
  )
}

function Values({ values, empty }: { values: string[]; empty: string }) {
  return values.length ? (
    <ul className="min-w-0 space-y-1 text-body">
      {values.map((value, index) => (
        <li key={`${index}-${value}`} className="font-mono break-all">
          {value}
        </li>
      ))}
    </ul>
  ) : (
    <p className="text-body text-muted-foreground">{empty}</p>
  )
}

function Groups({ groups }: { groups: DNSNativeGroup[] }) {
  return groups.length ? (
    <ul className="min-w-0 divide-y divide-hairline">
      {groups.map((group, index) => (
        <li key={`${index}-${group.id}-${group.name}`} className="min-w-0 space-y-1 py-3 text-body">
          <p className="font-medium break-words">
            {group.name}
            {group.id !== undefined && ` · ID ${group.id}`} ·{" "}
            {group.enabled === undefined
              ? "Native enabled state unspecified"
              : group.enabled
                ? "Enabled"
                : "Disabled"}
          </p>
          <p className="break-all">
            Client scopes: {group.clientScopes.join(", ") || "None declared"}
          </p>
          <p className="break-all">
            Listener scopes: {group.listenerScopes.join(", ") || "None declared"}
          </p>
          <p className="break-all">Domains: {group.domains.join(", ") || "None declared"}</p>
          {group.translations && (
            <dl className="min-w-0">
              {Object.entries(group.translations).map(([from, to]) => (
                <div key={from} className="grid min-w-0 gap-1 sm:grid-cols-2">
                  <dt className="font-mono break-all">{from}</dt>
                  <dd className="font-mono break-all">→ {to}</dd>
                </div>
              ))}
            </dl>
          )}
        </li>
      ))}
    </ul>
  ) : (
    <EmptyNote>No group rows in this native reading.</EmptyNote>
  )
}
/** The views of an engine's page that are read straight from its native snapshot. */
export type DNSEngineReadingTab = "overview" | "clients" | "records" | "queries"

/**
 * One view of what a connected engine reports about itself. It was one column
 * of twelve sections in a sheet; on the engine's page they are four views:
 * who owns it, where it listens and what it forwards to; who may ask it and
 * how each client is treated; the names it answers for itself; and the
 * queries it kept. Reading register: a count heads its own flat section, and
 * native provenance stays beside each reading, including empty, partial and
 * unsupported data.
 */
export function DNSEngineReadings({
  view,
  tab,
}: {
  view: DNSServiceView
  tab: DNSEngineReadingTab
}) {
  const snapshot = view.snapshot
  if (!snapshot)
    return (
      <div className="space-y-3">
        <p className="text-body text-muted-foreground">
          No authenticated native inventory is available. Refresh the connection to inspect its
          current owner.
        </p>
        {tab === "overview" && (
          <CopyValue
            value={view.connection.endpoint}
            label="Copy management origin"
            wrap="anywhere"
          />
        )}
      </div>
    )
  return (
    <div className="flex min-w-0 flex-col gap-8" aria-label="Native DNS service inventory">
      {tab === "overview" && (
        <>
          <InventorySection title="Owner and transport">
            <dl className="min-w-0 divide-y divide-hairline">
              <Line label="Last read">
                <time dateTime={snapshot.observedAt}>
                  {dayMinuteAt(new Date(snapshot.observedAt))}
                </time>{" "}
                · generation {view.connection.generation}
              </Line>
              <Line label="Management origin">
                <CopyValue
                  value={view.connection.endpoint}
                  label="Copy management origin"
                  wrap="anywhere"
                />
              </Line>
              <Line label="Ownership">{view.connection.ownership}</Line>
              <Line label="Roles">{snapshot.roles.join(", ") || "none declared"}</Line>
              <ReadingFact label="Runtime" value={snapshot.runtime} />
              <ReadingFact label="Management transport" value={snapshot.transport} />
              {(snapshot.transport.state === "verified_https" ||
                snapshot.transport.state === "loopback_http") && (
                <Line label="Client DNS transport">Unmeasured</Line>
              )}
              {snapshot.process && (
                <Line label="Process">
                  PID {snapshot.process.pid}, started between{" "}
                  {dayMinuteAt(new Date(snapshot.process.startedAt))} and{" "}
                  {dayMinuteAt(new Date(snapshot.process.startedBefore))}
                </Line>
              )}
            </dl>
          </InventorySection>
          <InventorySection title="Listeners" count={snapshot.listeners.length}>
            <ul className="min-w-0 divide-y divide-hairline">
              {snapshot.listeners.map((listener, index) => (
                <li key={index} className="min-w-0 py-3 text-body">
                  <p className="font-mono break-all">
                    {listener.address.includes(":") && !listener.address.startsWith("[")
                      ? `[${listener.address}]`
                      : listener.address}
                    :{listener.port} · {listener.protocol}
                  </p>
                  <p className="break-words text-muted-foreground">Scope: {listener.scope}</p>
                </li>
              ))}
            </ul>
            {!snapshot.listeners.length && (
              <p className="text-body text-muted-foreground">
                No configured listener rows were returned. Runtime evidence remains separate.
              </p>
            )}
          </InventorySection>
          <InventorySection title="Upstreams" count={snapshot.upstreams.length}>
            <dl className="min-w-0 divide-y divide-hairline">
              <Line label="Protocol">{snapshot.upstreamProtocol?.toUpperCase() || "not said"}</Line>
              <Line label="Protection">
                {snapshot.protection ? "on" : "off"}
                {snapshot.protectionTemporary && ", for now"}
              </Line>
            </dl>
            <Values
              values={snapshot.upstreams}
              empty="No upstream entries in this native reading."
            />
          </InventorySection>
          {snapshot.limitations.length > 0 && (
            <InventorySection title="Limitations" count={snapshot.limitations.length}>
              <ul className="min-w-0 divide-y divide-hairline text-body text-muted-foreground">
                {snapshot.limitations.map((limitation, index) => (
                  <li key={index} className="py-2 break-words">
                    {limitation}
                  </li>
                ))}
              </ul>
            </InventorySection>
          )}
        </>
      )}
      {tab === "clients" && (
        <>
          <InventorySection
            title="Client access policy"
            count={snapshot.allowedClients.length + snapshot.deniedClients.length}
          >
            <Reading label="Native access" value={snapshot.access} />
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <p className="text-body font-medium">
                  Allowed clients · {snapshot.allowedClients.length}
                </p>
                <Values
                  values={snapshot.allowedClients}
                  empty="No explicit allowed-client entries; consult the native access reading."
                />
              </div>
              <div className="space-y-2">
                <p className="text-body font-medium">
                  Denied clients · {snapshot.deniedClients.length}
                </p>
                <Values
                  values={snapshot.deniedClients}
                  empty="No explicit denied-client entries."
                />
              </div>
            </div>
          </InventorySection>
          <InventorySection
            title="Native client settings"
            count={
              snapshot.clientEvidence.state === "configured" ? snapshot.clients.length : undefined
            }
          >
            <Reading label="Client evidence" value={snapshot.clientEvidence} />
            <ul className="min-w-0 divide-y divide-hairline">
              {snapshot.clients.map((client, index) => (
                <li key={`${index}-${client.id}`} className="min-w-0 space-y-1 py-3 text-body">
                  <p className="font-medium break-words">
                    {client.name || client.id} ·{" "}
                    {client.inherited ? "Inherited settings" : "Client-specific settings"}
                  </p>
                  <p className="font-mono break-all">
                    ID {client.id} · {client.addresses.join(", ") || "No declared addresses"}
                  </p>
                  <p>
                    Filtering:{" "}
                    {client.filtering === undefined
                      ? "Unspecified"
                      : client.filtering
                        ? "Enabled"
                        : "Disabled"}
                    ; group IDs: {client.groups?.join(", ") || "None declared"}
                  </p>
                </li>
              ))}
            </ul>
          </InventorySection>
          <InventorySection title="Native views" count={snapshot.viewGroups.length}>
            <Reading label="View evidence" value={snapshot.views} />
            <Groups groups={snapshot.viewGroups} />
          </InventorySection>
          <InventorySection
            title="Named networks"
            count={Object.keys(snapshot.namedNetworks).length}
          >
            <dl className="min-w-0 divide-y divide-hairline">
              {Object.entries(snapshot.namedNetworks).map(([name, scopes]) => (
                <div
                  key={name}
                  className="grid min-w-0 gap-1 py-3 text-body sm:grid-cols-[12rem_minmax(0,1fr)]"
                >
                  <dt className="font-medium break-words">{name}</dt>
                  <dd className="font-mono break-all">
                    {scopes.join(", ") || "No declared scopes"}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-body">
              Native translations:{" "}
              {snapshot.translationEnabled === undefined
                ? "Unspecified"
                : snapshot.translationEnabled
                  ? "Enabled"
                  : "Disabled"}
              . Mappings are listed with their native view groups.
            </p>
          </InventorySection>
          <InventorySection
            title="Native filtering groups"
            count={
              snapshot.appClientEvidence.state === "configured"
                ? snapshot.filterGroups.length
                : undefined
            }
          >
            <p className="text-body">
              Installed-app protection:{" "}
              {snapshot.appProtection === undefined
                ? "Unspecified"
                : snapshot.appProtection
                  ? "Enabled"
                  : "Disabled"}
            </p>
            <Reading label="App client evidence" value={snapshot.appClientEvidence} />
            <Groups groups={snapshot.filterGroups} />
          </InventorySection>
        </>
      )}
      {tab === "records" && (
        <>
          <InventorySection title="Authoritative zones" count={snapshot.zones.length}>
            <Reading label="Zone evidence" value={snapshot.zoneEvidence} />
            <ul className="min-w-0 divide-y divide-hairline">
              {snapshot.zones.map((zone, index) => (
                <li key={`${index}-${zone.name}`} className="min-w-0 py-3 text-body">
                  <p className="font-mono break-all">
                    {zone.name} · {zone.type} · {zone.disabled ? "Disabled" : "Enabled"}
                  </p>
                  <p className="text-muted-foreground">
                    Configured DNSSEC: {zone.dnssec || "Unspecified"}; no cryptographic verification
                    was measured here.
                  </p>
                </li>
              ))}
            </ul>
          </InventorySection>
          <InventorySection title="Local overrides" count={snapshot.localOverrides.length}>
            <Reading label="Override evidence" value={snapshot.overrideEvidence} />
            <ul className="min-w-0 divide-y divide-hairline">
              {snapshot.localOverrides.map((override, index) => (
                <li
                  key={`${index}-${override.name}`}
                  className="min-w-0 py-3 font-mono text-body break-all"
                >
                  {override.name} · {override.type} → {override.value}
                  {override.enabled === undefined
                    ? " · Native enabled state unspecified"
                    : override.enabled
                      ? " · Enabled"
                      : " · Disabled"}
                </li>
              ))}
            </ul>
          </InventorySection>
        </>
      )}
      {tab === "queries" && (
        <>
          <InventorySection title="Native query history" count={snapshot.queries.length}>
            <Reading label="Query evidence" value={snapshot.queryEvidence} />
            <ol className="min-w-0 divide-y divide-hairline">
              {snapshot.queries.map((query, index) => (
                <li key={`${index}-${query.at}`} className="min-w-0 space-y-1 py-3 text-body">
                  <p className="font-mono break-all">
                    {query.name} · {query.type} · {query.status}
                  </p>
                  <p className="break-all text-muted-foreground">
                    {query.at} · client {query.client} · protocol {query.protocol || "Unspecified"}
                  </p>
                </li>
              ))}
            </ol>
            <p className="text-hint text-muted-foreground">
              These bounded rows are the native engine&apos;s query history; they do not establish
              an independent client reachability test.
            </p>
          </InventorySection>
        </>
      )}
    </div>
  )
}

export function DNSServiceChangeForm(props: {
  view: DNSServiceView
  stale: boolean
  onReview: (change: DNSServiceChange) => void
}) {
  return <ChangeForm key={props.view.connection.id} {...props} />
}

/**
 * A change to the engine's own policy, staged as a retained review before
 * anything is applied: the kind of change, its draft, and the review the
 * server keeps of it. The draft outlives a look at another view.
 */
function ChangeForm({
  view,
  stale,
  onReview,
}: {
  view: DNSServiceView
  stale: boolean
  onReview: (change: DNSServiceChange) => void
}) {
  const { can } = useAuth()
  const id = useId()
  const snapshot = view.snapshot
  const [action, setAction] = useState<DNSChangeRequest["action"]>("protection")
  const [protection, setProtection] = useState(snapshot?.protection ?? false)
  const [upstreams, setUpstreams] = useState("")
  const [allowedClients, setAllowedClients] = useState(snapshot?.allowedClients.join("\n") ?? "")
  const [deniedClients, setDeniedClients] = useState(snapshot?.deniedClients.join("\n") ?? "")
  const [zone, setZone] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [fieldError, setFieldError] = useState<string>()
  const errorRef = useRef<HTMLDivElement>(null)
  const inFlight = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const admin = can("system.admin")
  const problem = dnsStageProblem(view, stale, admin)
  const stage = async (prepared?: DNSChangeRequest) => {
    if (inFlight.current || problem) return
    setError(undefined)
    setFieldError(undefined)
    let request: DNSChangeRequest
    try {
      if (prepared) {
        if (prepared.action !== action) throw new Error("The selected native action changed.")
        request = readDNSChangeRequest(prepared, view.connection.engine)
      } else {
        switch (action) {
          case "protection":
            request = { action, protection }
            break
          case "upstreams":
            request = { action, upstreams: dnsDraftLines(upstreams, 16, true) }
            break
          case "access":
            if (view.connection.engine !== "adguard")
              throw new Error("Allowed-client changes require AdGuard Home.")
            request = {
              action,
              allowedClients: dnsDraftLines(allowedClients, 128, true),
              deniedClients: dnsDraftLines(deniedClients, 128),
            }
            if (
              new Set([...request.allowedClients, ...request.deniedClients]).size !==
              request.allowedClients.length + request.deniedClients.length
            )
              throw new Error("Allowed and denied client scopes must be unique across both lists.")
            break
          case "zone_create":
            if (view.connection.engine !== "technitium")
              throw new Error("Primary-zone creation requires Technitium.")
            if (
              !zone.includes(".") ||
              zone.length > 253 ||
              !zone.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
            )
              throw new Error("Enter a lower-case primary-zone DNS name with complete labels.")
            request = { action, zone }
            break
          default:
            throw new Error(
              "Complete the selected native record, client or filter form before reviewing.",
            )
        }
      }
    } catch (err) {
      setFieldError(errorMessage(err))
      requestAnimationFrame(() => errorRef.current?.focus())
      return
    }
    inFlight.current = true
    setBusy(true)
    try {
      const change = readDNSChange(
        await post<unknown>(
          `${DNS_SERVICE_BASE}/${encodeURIComponent(view.connection.id)}/changes`,
          request,
        ),
      )
      if (
        change.connectionId !== view.connection.id ||
        change.generation !== view.connection.generation ||
        change.before?.engine !== view.connection.engine ||
        change.state !== "planned"
      )
        throw new Error(
          "The retained review does not match this connection and native baseline. Refresh before continuing.",
        )
      if (JSON.stringify(change.request) !== JSON.stringify(request))
        throw new Error(
          "The retained review changed your requested intent. Refresh before continuing.",
        )
      if (mounted.current) onReview(change)
    } catch (err) {
      if (mounted.current) {
        setError(errorMessage(err))
        requestAnimationFrame(() => errorRef.current?.focus())
      }
    } finally {
      inFlight.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const choices: { action: DNSChangeRequest["action"]; label: string }[] = [
    { action: "protection", label: "Protection" },
    { action: "upstreams", label: "Upstreams" },
    ...(view.connection.engine === "adguard"
      ? [{ action: "access" as const, label: "Client access" }]
      : []),
    ...(view.connection.engine === "technitium"
      ? [
          { action: "zone_create" as const, label: "Primary zone" },
          { action: "record_add" as const, label: "Add zone record" },
          { action: "record_remove" as const, label: "Remove zone record" },
        ]
      : [
          { action: "override_add" as const, label: "Add local override" },
          { action: "override_remove" as const, label: "Remove local override" },
          { action: "filter_add" as const, label: "Add domain filter" },
          { action: "filter_remove" as const, label: "Remove domain filter" },
        ]),
    ...(view.connection.engine === "pihole"
      ? [{ action: "client_groups" as const, label: "Client groups" }]
      : []),
  ]
  const policyAction = [
    "override_add",
    "override_remove",
    "record_add",
    "record_remove",
    "client_groups",
    "filter_add",
    "filter_remove",
  ].includes(action)
  return (
    <InventorySection title="Review a native change">
      <ChoiceGrid columns={2} aria-label="Native DNS change kinds">
        {choices.map((choice) => (
          <ChoiceCard
            key={choice.action}
            selected={action === choice.action}
            title={choice.label}
            verb={`Review ${choice.label.toLowerCase()}`}
            disabled={busy}
            onClick={() => {
              setAction(choice.action)
              setFieldError(undefined)
            }}
          />
        ))}
      </ChoiceGrid>
      {policyAction ? (
        <DNSServicePolicyForm
          action={action as DNSPolicyAction}
          view={view}
          problem={problem}
          stale={stale}
          busy={busy}
          onStage={stage}
        />
      ) : (
        <form
          className="flex min-w-0 flex-col gap-4"
          aria-label="Review native DNS change"
          aria-busy={busy}
          onSubmit={(event) => {
            event.preventDefault()
            void stage()
          }}
        >
          {action === "protection" && (
            <OptionRow
              title="Native protection"
              checked={protection}
              disabled={Boolean(problem) || busy}
              onCheckedChange={setProtection}
              hint="The review sets persistent native protection; installed-app protection remains a separate reading."
            />
          )}
          {action === "upstreams" && (
            <Field
              label="Classic DNS upstream endpoints"
              htmlFor={`${id}-upstreams`}
              error={fieldError}
              hint="1–16 literal IP:port endpoints, one per line; bracket IPv6. This review replaces the native upstream list with classic DNS."
            >
              <Textarea
                id={`${id}-upstreams`}
                className="font-mono"
                value={upstreams}
                onChange={(event) => setUpstreams(event.target.value)}
                disabled={Boolean(problem) || busy}
                maxLength={8192}
                spellCheck={false}
                aria-invalid={Boolean(fieldError)}
              />
            </Field>
          )}
          {action === "access" && (
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <Field
                label="Allowed client prefixes"
                htmlFor={`${id}-allowed`}
                error={fieldError}
                hint="1–128 canonical IP prefixes, one per line. This is an explicit allow scope."
              >
                <Textarea
                  id={`${id}-allowed`}
                  className="font-mono"
                  value={allowedClients}
                  onChange={(event) => setAllowedClients(event.target.value)}
                  disabled={Boolean(problem) || busy}
                  maxLength={8192}
                  spellCheck={false}
                  aria-invalid={Boolean(fieldError)}
                />
              </Field>
              <Field
                label="Denied client prefixes"
                htmlFor={`${id}-denied`}
                hint="Up to 128 canonical prefixes; none may overlap an identical allowed entry."
              >
                <Textarea
                  id={`${id}-denied`}
                  className="font-mono"
                  value={deniedClients}
                  onChange={(event) => setDeniedClients(event.target.value)}
                  disabled={Boolean(problem) || busy}
                  maxLength={8192}
                  spellCheck={false}
                />
              </Field>
            </div>
          )}
          {action === "zone_create" && (
            <Field
              label="Primary zone name"
              htmlFor={`${id}-zone`}
              error={fieldError}
              hint="A lower-case Technitium primary zone, separate from local overrides."
            >
              <Input
                id={`${id}-zone`}
                className="font-mono"
                value={zone}
                onChange={(event) => setZone(event.target.value)}
                disabled={Boolean(problem) || busy}
                maxLength={253}
                spellCheck={false}
                aria-invalid={Boolean(fieldError)}
              />
            </Field>
          )}
          {problem && <p className="text-body text-muted-foreground">{problem}</p>}
          <div>
            <Button type="submit" disabled={Boolean(problem) || busy} pending={busy}>
              Create retained review
            </Button>
          </div>
        </form>
      )}
      {(error || fieldError) && (
        <div ref={errorRef} role="alert" tabIndex={-1} className="rounded-sm focus-ring">
          <Notice tone="warning" title="Native review unavailable">
            <p>{error || fieldError}</p>
            <p>
              Your draft is retained. Refresh the native reading before retrying if its owner or
              baseline changed.
            </p>
          </Notice>
        </div>
      )}
    </InventorySection>
  )
}
