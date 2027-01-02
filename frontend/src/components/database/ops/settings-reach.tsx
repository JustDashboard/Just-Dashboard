"use client"

import { useState } from "react"
import { INLINE_LINK, TextLink } from "@/components/inline-link"
import { Cross, Router, Warning } from "@/components/icons"
import { errorMessage, get, post, put } from "@/lib/api"
import { notify } from "@/lib/toast"
import type {
  DbAccess,
  DbAccessChange,
  DbAccessPreview,
  DbAccessRequest,
  DbHostAddress,
  DbPooler,
} from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import { cn } from "@/lib/utils"
import { ChoiceCard, ChoiceCardHint, ChoiceCardTitle, ChoiceGrid } from "@/components/choice-card"
import { CidrText, cidrKind } from "@/components/config/allowlist"
import { Segments } from "@/components/segments"
import { SettingForm, SettingSection, settingStatus } from "@/components/settings/setting-card"
import { Detail, DetailList } from "@/components/detail-list"
import { SETTING_FACTS } from "@/components/database/ops/fact-columns"
import { Field, FormFact, FormNote, Statement } from "@/components/form"
import { IconAction } from "@/components/icon-action"
import { ProductLogo } from "@/components/product-logo"
import { Row, RowList } from "@/components/row-list"
import { ErrorState, Notice } from "@/components/state"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { read, record } from "@/components/database/home/read"
import { EngineMark } from "@/components/database/kit"
import {
  EXPOSURE,
  REACH_CHOICES,
  addressWords,
  firewallOutcome,
  gatewayOutcome,
  joinWords,
  reachDraft,
  reachRefusal,
  sourceProblem,
  wallWords,
  type ReachEdit,
} from "@/components/database/ops/settings-model"
import { plaintextWarning } from "@/components/database/kit/transport"
import { useAsk } from "@/components/database/ops/settings-ask"
import { usePendingReport } from "@/components/database/ops/settings-pending"
import { useDatabase } from "@/components/database/shell/database-context"

/**
 * Where the server can be reached from, and the four answers this page can
 * give it for a container the dashboard owns: this machine only, one of its
 * own addresses, a list of addresses, or anywhere.
 *
 * The answer is a field of the page: four segments under its facts, the
 * chosen one's value under them (the address, picked from the ones this
 * machine has, or the list), held as a draft and saved by the page's bar.
 * They were four cards with a paragraph each, and a press on one began the
 * change at once, on a page whose other fields wait for Save.
 *
 * None of them is a switch. A new binding recreates the container (every
 * session is dropped while it is replaced) and each answer writes or removes
 * firewall rules, so Save asks first, with what it does: the two plain
 * answers in the page's own words, the two that take a value in the server's,
 * rules and all, because the list is enforced by the gateway table the
 * network module keeps and not by a rule the reader could look for on the
 * Firewall page alone. Nothing is sent until that is confirmed, and a change
 * that is cancelled or refused leaves the draft as it was chosen.
 *
 * The facts carry what a longer list and three notices said: the
 * machine's own addresses, the container and its binding, where the server
 * listens, what the firewall does about the port, what the gateway has
 * refused, and in amber the port that only a password guards.
 *
 * Where the binding is not the dashboard's to change, the page says whose it
 * is instead of offering a control the server would refuse. Any role reads
 * the summary's word. The addresses, the list and the firewall are an
 * administrator's read, and only an administrator asks for them.
 */
export function ReachabilitySection() {
  const { id, conn, engine, summary, status } = useDatabase()
  const { can } = useAuth()
  const admin = can("system.admin")
  const [changing, setChanging] = useState<DbAccess["exposure"]>()
  const [reviewing, setReviewing] = useState(false)
  const [edits, setEdits] = useState<ReachEdit>({})
  // Why the server turned the last change down, in its words.
  const [turnedDown, setTurnedDown] = useState<string>()
  const { ask, dialog, asking } = useAsk()
  const edit = edits
  const setEdit = (next: (held: ReachEdit) => ReachEdit) => {
    setEdits(next)
    setTurnedDown(undefined)
  }
  const access = usePoll(
    (signal) =>
      read<DbAccess>(
        `/databases/${id}/access`,
        (answer) => record(answer.firewall) && Array.isArray(answer.publicAddresses),
        undefined,
        signal,
      ),
    0,
    [id],
    { enabled: admin },
  )

  // A connection pooler is published where the database is told to be, by this
  // same switch, so the confirmation says so.
  const pooler = usePoll(
    (signal) => get<DbPooler>(`/databases/${id}/pooler`, undefined, signal),
    0,
    [id],
    { enabled: admin && engine.can("pooler") },
  )
  const pooled = pooler.data?.enabled ? pooler.data : undefined

  const data = access.data
  const exposure = data?.exposure ?? summary?.exposure ?? "unknown"
  const words = EXPOSURE[exposure] ?? EXPOSURE.unknown
  const refusal = data ? reachRefusal(data) : undefined
  const mayChange = admin && can("destructive") && data !== undefined && !refusal
  const port = data?.port ?? (Number(conn.port) || undefined)
  const firewall = data?.firewall
  const rule = firewall?.backend ?? "the firewall"
  const container = data?.container ?? "its container"
  const draft = data ? reachDraft(data, edit) : undefined
  const dirty = Boolean(mayChange && draft?.dirty)
  // Nothing is chosen over a binding or a list that was only remembered.
  const busy = Boolean(changing) || reviewing || (access.loading && access.data !== undefined)
  const subject = {
    mark: <EngineMark engine={engine} size="sm" />,
    name: conn.name,
    facts: (
      <>
        <FormFact label="Container" mono>
          {container}
        </FormFact>
        <FormFact label="Port" mono>
          {port ?? "—"}
        </FormFact>
      </>
    ),
  }

  /** Sends the change, and says how it ended. The recreate can take a minute: the bar says it is being saved. */
  const send = async (request: DbAccessRequest, done: string) => {
    setChanging(request.exposure)
    try {
      const answer = await put<DbAccessChange>(`/databases/${id}/access`, request)
      const said = [
        gatewayOutcome(answer.gateway, answer.access.port),
        firewallOutcome(answer.firewall, answer.access.port, answer.access.exposure),
      ]
        .filter(Boolean)
        .join(" ")
      if (answer.pooler?.error) {
        notify.warning(
          answer.pooler.removed
            ? `The connection pooler could not follow ${conn.name} and was removed`
            : `The connection pooler did not follow ${conn.name}`,
          { description: answer.pooler.error },
        )
      }
      if (answer.gatewayError || answer.firewallError) {
        notify.warning(`${conn.name} changed, and not everything followed`, {
          description: [answer.gatewayError, answer.firewallError].filter(Boolean).join(" "),
        })
      } else {
        notify.success(done, { description: said || undefined })
      }
      setEdits({})
      return true
    } catch (err) {
      // Under the form, not over it: the bar is still up with the answer to save again.
      setTurnedDown(errorMessage(err))
      return false
    } finally {
      setChanging(undefined)
      access.refresh()
      status.refresh()
    }
  }

  const plain = (to: "local" | "public", from: DbAccess) => {
    const data = from
    // A list on every interface is already the binding Anywhere needs.
    const recreates = to === "public" ? data.exposure !== "allowlist" : true
    const listed = data.exposure === "allowlist"
    return ask(
      {
        title: to === "public" ? `Publish ${conn.name} to anywhere` : `Restrict ${conn.name}`,
        confirmLabel: to === "public" ? "Publish" : "Restrict",
        subject,
        description:
          to === "public" ? (
            <>
              <p>
                {recreates
                  ? `Recreates ${container} with port ${port} bound to every interface of this machine${
                      firewall?.active && firewall.editable
                        ? `, and adds a rule to ${rule} that allows port ${port} from anywhere.`
                        : "."
                    }`
                  : `The gateway stops refusing the addresses that are not on the list${
                      firewall?.active && firewall.editable
                        ? `, and ${rule}'s rules for the listed addresses give way to one that allows port ${port} from anywhere.`
                        : "."
                    }`}{" "}
                Anything that can reach this machine can then try the password.
              </p>
              {plaintextWarning(data, "public") && <p>{plaintextWarning(data, "public")}</p>}
              {pooled &&
                (data.encryption === "required" ? (
                  <p>
                    {pooled.container} (PgBouncer) stays on this server: it does not encrypt, and
                    this database refuses unencrypted connections.
                  </p>
                ) : (
                  <p>
                    {pooled.container} (PgBouncer) is published with it, on port{" "}
                    {pooled.port ?? "its own"}
                    {firewall?.active && firewall.editable ? ", with a rule of its own" : ""}. The
                    pooler does not encrypt.
                  </p>
                ))}
              <p>
                {recreates
                  ? "The data is kept. Every open session is dropped while the container is replaced."
                  : "Nothing restarts, and open sessions carry on."}
              </p>
            </>
          ) : (
            <>
              <p>
                Recreates {container} with port {port} bound to this machine only, and removes the
                firewall rules this dashboard wrote for it
                {listed ? " and the gateway's list" : ""}. Anything that reaches it from another
                machine stops reaching it.
              </p>
              {pooled && pooled.exposure !== "local" && (
                <p>{pooled.container} (PgBouncer) is brought back to this machine with it.</p>
              )}
              <p>
                The data is kept. Every open session is dropped while the container is replaced.
              </p>
            </>
          ),
      },
      () =>
        send(
          { exposure: to },
          to === "public"
            ? `${conn.name} is reachable from anywhere`
            : `${conn.name} is reachable from this server only`,
        ),
    )
  }

  /**
   * Asks the server what the change would run, then confirms with that: the
   * gateway's rules, the recreate, and the firewall's plan in its own words.
   */
  const reviewed = async (
    request: Extract<DbAccessRequest, { exposure: "private" | "allowlist" }>,
  ) => {
    setReviewing(true)
    let preview: DbAccessPreview
    try {
      preview = await post<DbAccessPreview>(`/databases/${id}/access/preview`, request)
    } catch (err) {
      setTurnedDown(`Could not work out what the change would do. ${errorMessage(err)}`)
      return false
    } finally {
      setReviewing(false)
    }
    const listed = request.exposure === "allowlist"
    const rules = preview.steps.flatMap((step) => step.lines ?? [])
    const unencrypted =
      data &&
      plaintextWarning(
        data,
        request.exposure,
        request.exposure === "private" ? request.address : undefined,
      )
    return ask(
      {
        title: listed
          ? `Allow only listed addresses to reach ${conn.name}`
          : `Publish ${conn.name} on one address`,
        confirmLabel: listed ? "Allow these addresses" : "Publish on this address",
        subject,
        description: (
          <>
            <ol className="list-inside list-decimal space-y-1" aria-label="What runs">
              {preview.steps.map((step, index) => (
                <li key={`${step.kind}:${index}`}>{step.description}</li>
              ))}
            </ol>
            {rules.length > 0 && (
              <Statement label="The gateway's rules" sql={rules.join("\n")} placeholder="" />
            )}
            {unencrypted && <p>{unencrypted}</p>}
            {preview.firewallError && (
              <Notice tone="warning" icon={Warning} title="The firewall will not follow">
                {preview.firewallError}
              </Notice>
            )}
            <p>
              {preview.recreate
                ? "The data is kept. Every open session is dropped while the container is replaced."
                : "Nothing restarts. Sessions already open from other addresses carry on until they close."}
            </p>
          </>
        ),
      },
      () =>
        send(
          request,
          listed
            ? `${conn.name} is reachable from the listed addresses`
            : `${conn.name} is reachable on ${request.address}`,
        ),
    )
  }

  /** The bar's Save: every answer is asked for before it is sent. */
  const save = async () => {
    if (!data || !draft?.dirty || busy || asking) return false
    setTurnedDown(undefined)
    if (draft.choice === "local" || draft.choice === "public") return plain(draft.choice, data)
    if (draft.choice === "private") {
      return draft.address ? reviewed({ exposure: "private", address: draft.address }) : false
    }
    return reviewed({ exposure: "allowlist", allow: draft.allow })
  }

  usePendingReport("reach", {
    edits: dirty ? [{ name: "Reachable from", state: "changed" }] : [],
  })

  // What each answer does, behind the label: the cards said it in a paragraph each.
  const what = (
    <ul className="space-y-1">
      <li>
        This server: port {port} on loopback, for programs here and the deployments linked to it.
      </li>
      <li>
        {data?.addresses.length === 0
          ? "One address is unavailable because this machine has no tailnet, VPN or local-network address to publish on."
          : `One address publishes port ${port} on a single tailnet, VPN or local-network address.`}
      </li>
      <li>
        Allowed: port {port} on every interface, and the gateway refuses every address not on your
        list.
      </li>
      <li>Anywhere: port {port} on every interface. Only the password is in the way.</li>
      <li>Save asks first: a new binding replaces the container and drops its sessions.</li>
    </ul>
  )

  const section = (
    <SettingSection
      id="reachability"
      title="Where it can be reached from"
      state={
        <span className="flex">
          {exposure === "public" ? (
            <Status verdict="warning" label={words.word} />
          ) : (
            <Status tone="unknown" label={words.word} />
          )}
        </span>
      }
      status={
        changing ? (
          <Status
            key="changing"
            tone="running"
            label={<TextShimmer>Changing where it is reachable from…</TextShimmer>}
          />
        ) : (
          settingStatus({ dirty, refused: dirty && Boolean(turnedDown) })
        )
      }
    >
      <ReachFacts access={data} exposure={exposure} loading={admin && !data && !access.error} />

      {mayChange && data && draft && (
        <>
          <Field label="Reachable from" info={what}>
            <Segments
              scrollable
              // Four answers fit a phone's group once their sides are drawn in.
              className="max-sm:[&>[role=radio]]:px-1"
              label="Where it is reachable from"
              value={draft.choice}
              disabled={busy}
              onChange={(choice) => setEdit((held) => ({ ...held, choice }))}
              options={REACH_CHOICES.map((choice) => ({
                value: choice.value,
                label: choice.label,
                disabled:
                  (choice.value === "private" && data.addresses.length === 0) ||
                  (choice.value === "allowlist" && !data.gateway.available),
              }))}
            />
          </Field>
          {!data.gateway.available && (
            <FormNote data-slot="reach-unavailable">Allowed: {data.gateway.reason}</FormNote>
          )}

          {draft.choice === "private" && (
            <OneAddress
              access={data}
              picked={draft.address}
              busy={busy}
              onPick={(address) => setEdit((held) => ({ ...held, address }))}
            />
          )}
          {draft.choice === "allowlist" && (
            <AllowedAddresses
              access={data}
              list={draft.allow}
              busy={busy}
              onChange={(allow) => setEdit((held) => ({ ...held, allow }))}
            />
          )}
        </>
      )}
      {/* The place the answers take, kept while they are read. */}
      {admin && can("destructive") && !data && !access.error && (
        <div data-slot="reach-loading">
          <Field label="Reachable from" info={what}>
            <Skeleton className="h-8 w-full pointer-coarse:h-11" />
          </Field>
        </div>
      )}

      {data && plaintextWarning(data, data.exposure) && (
        <FormNote tone="warning" data-slot="reach-plaintext">
          {plaintextWarning(data, data.exposure)}
        </FormNote>
      )}

      {data && data.exposure !== "allowlist" && data.allow.length > 0 && (
        <Notice
          tone="warning"
          icon={Warning}
          title="A list from an unfinished change is still kept"
        >
          The gateway still refuses every address but {joinWords(data.allow)} on port {port}. Choose
          where it can be reached from again to clear it.
        </Notice>
      )}

      {admin && !data && access.error && (
        <ErrorState
          what="where it is reachable from"
          error={access.error}
          onRetry={access.refresh}
        />
      )}

      {admin && refusal && (
        <FormNote data-slot="reach-refusal">
          <span className="font-medium text-foreground">Not changed from here.</span> {refusal}
        </FormNote>
      )}
      {admin && data && !refusal && !can("destructive") && (
        <FormNote>Changing it recreates the container, which your role may not do.</FormNote>
      )}
      {!admin && (
        <FormNote>
          The addresses and the firewall are an administrator&rsquo;s to read and to change.
        </FormNote>
      )}
    </SettingSection>
  )

  return (
    <>
      {/* One form in every state, so the section is not drawn again when the
          binding lands and with it the right to change it. It is on the bar
          only for the role and the container that can be changed. */}
      <SettingForm
        name="Where it is reachable from"
        onSave={save}
        dirty={dirty}
        changes={dirty ? 1 : 0}
        saving={Boolean(changing) || reviewing}
        invalid={dirty && Boolean(draft?.problem)}
        canEdit={mayChange}
        applies="immediately"
        onDiscard={() => setEdit(() => ({}))}
        error={turnedDown && `It was not changed. ${turnedDown}`}
      >
        {section}
      </SettingForm>
      {dialog}
    </>
  )
}

/**
 * Which of this machine's addresses the port is published on: a tailnet's,
 * a VPN's, a local network's, each said by who it faces.
 */
function OneAddress({
  access,
  picked,
  busy,
  onPick,
}: {
  access: DbAccess
  picked: string | undefined
  busy: boolean
  onPick: (address: string) => void
}) {
  const current = access.exposure === "private" ? access.address : undefined
  const chosen = access.addresses.find((one) => one.address === picked)
  return (
    <div className="animate-rise space-y-3" data-slot="reach-address">
      <ChoiceGrid columns={2} role="group" aria-label="This machine's addresses">
        {access.addresses.map((one) => (
          <AddressCard
            key={one.address}
            address={one}
            selected={one.address === picked}
            current={one.address === current}
            disabled={busy}
            onClick={() => onPick(one.address)}
          />
        ))}
      </ChoiceGrid>
      {chosen?.network === "uplink" ? (
        <FormNote tone="warning">
          A cloud provider often maps a public address onto this one, which would make it as
          reachable as Anywhere. Pick a tailnet or a VPN address if one is listed.
        </FormNote>
      ) : chosen?.network === "tailnet" || chosen?.network === "vpn" ? (
        <FormNote>
          {addressWords(chosen).hint} Docker publishes only on an address the machine holds: if{" "}
          {chosen.interface ?? "the tunnel"} is down when the container starts, it does not start
          until it is restarted.
        </FormNote>
      ) : (
        chosen && <FormNote>{addressWords(chosen).hint}</FormNote>
      )}
    </div>
  )
}

function AddressCard({
  address,
  selected,
  current,
  disabled,
  onClick,
}: {
  address: DbHostAddress
  selected: boolean
  current: boolean
  disabled: boolean
  onClick: () => void
}) {
  const words = addressWords(address)
  return (
    <ChoiceCard selected={selected} disabled={disabled} onClick={onClick} className="min-h-0">
      <span className="flex min-w-0 items-center gap-2">
        <ProductLogo
          id={address.network === "tailnet" ? "tailscale" : undefined}
          fallback={Router}
          size="sm"
        />
        <ChoiceCardTitle>
          <span className="font-id">{address.address}</span>
        </ChoiceCardTitle>
      </span>
      <ChoiceCardHint>
        {words.label}
        {address.interface ? ` · ${address.interface}` : ""}
        {current ? " · published here now" : ""}
      </ChoiceCardHint>
    </ChoiceCard>
  )
}

/**
 * The list the gateway keeps the port to, one row per address or network,
 * drawn the way the dashboard's own allowlist is: where those addresses are,
 * the tailnet as Tailscale and the rest as what they are.
 *
 * It is a draft until the page is saved, so a list can be built up and taken
 * apart without the gateway being loaded at every step. The address this
 * request came from is offered by name, since it is the one most often meant
 * and the one most often mistyped.
 */
function AllowedAddresses({
  access,
  list,
  busy,
  onChange,
}: {
  access: DbAccess
  list: string[]
  busy: boolean
  onChange: (list: string[]) => void
}) {
  const [adding, setAdding] = useState("")
  const candidate = adding.trim()
  const problem = sourceProblem(candidate, list)
  const client = access.client
  const offerClient =
    client && !list.includes(client) && !sourceProblem(client, list) && client !== candidate
  const port = access.port

  const add = (entry: string) => {
    if (!entry || sourceProblem(entry, list)) return
    onChange([...list, entry])
    setAdding("")
  }

  return (
    <div className="animate-rise space-y-3" data-slot="reach-allowlist">
      {list.length > 0 ? (
        <RowList aria-label="Allowed addresses">
          {list.map((entry) => {
            const kind = cidrKind(entry)
            return (
              <Row
                key={entry}
                className="px-0 py-2"
                leading={<ProductLogo id={kind.product} fallback={kind.glyph} size="sm" />}
                title={<CidrText cidr={entry} />}
                subtitle={entry === client ? `${kind.label} · the address you are on` : kind.label}
                trailing={
                  <IconAction
                    label={`Remove ${entry}`}
                    disabled={busy}
                    onClick={() => onChange(list.filter((other) => other !== entry))}
                  >
                    <Cross />
                  </IconAction>
                }
              />
            )
          })}
        </RowList>
      ) : (
        <FormNote>
          {`No address is on the list yet. Add the ones that connect to ${port ? `port ${port}` : "it"}: an office, an application server, your own.`}
        </FormNote>
      )}
      {/* Not a form of its own: the page's form is around it, and Enter here adds the entry. */}
      <Field label="Add an address or a network" htmlFor="reach-allow-add" error={problem}>
        <div className="flex min-w-0 gap-2">
          <Input
            id="reach-allow-add"
            value={adding}
            placeholder="203.0.113.7 or 198.51.100.0/24"
            data-fault={list.length === 0 || undefined}
            onChange={(event) => setAdding(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return
              event.preventDefault()
              add(candidate)
            }}
            className="min-w-0 font-id text-body"
          />
          <Button
            type="button"
            variant="outline"
            disabled={!candidate || Boolean(problem) || busy}
            onClick={() => add(candidate)}
          >
            Add
          </Button>
        </div>
      </Field>
      {access.gateway.alsoAdmitted.length > 0 && (
        <FormNote>
          Also let in, whatever the list says: {joinWords(access.gateway.alsoAdmitted)}, the
          networks this dashboard is reached from.
        </FormNote>
      )}
      {offerClient && (
        <FormNote>
          You are connected from <span className="font-id text-foreground">{client}</span>.{" "}
          <button
            type="button"
            className={cn(INLINE_LINK, "font-medium text-foreground")}
            onClick={() => add(client)}
            disabled={busy}
          >
            Add it
          </button>
        </FormNote>
      )}
    </div>
  )
}

/** A list as long as most are: a network and an address. */
const LIKELY_LIST = ["203.0.113.0/24", "203.0.113.10"]

/**
 * The place of words that are still being read: the ones they most often turn
 * out to be, laid out and not shown, so a row breaks where they will at every
 * width and text size. They are generated, not text of the page, since nothing
 * has said them yet.
 */
function Unread({ words }: { words: string }) {
  return (
    <Skeleton
      aria-hidden
      data-words={words}
      className="inline box-decoration-clone before:invisible before:content-[attr(data-words)]"
    />
  )
}

/**
 * Who can reach the server's port, as facts read down the way in: this
 * machine's own programs, the outside (the answer to the page's question:
 * nothing, one network, a list, or anywhere, in amber), everyone a list
 * refuses, what the firewall does about the port, the container that
 * publishes it, and where the server listens. A server on another machine is
 * the dashboard dialling it, since where it listens is that machine's to say.
 *
 * Its rows stand from the first paint: the container the summary names is
 * said while the binding is read, and what only the read can say is kept grey
 * at the size of its usual words, so the read landing moves nothing.
 */
function ReachFacts({
  access,
  exposure,
  loading,
}: {
  access?: DbAccess
  exposure: string
  /** The binding is being read: what it will say has its place kept. */
  loading: boolean
}) {
  const { conn, engine, summary } = useDatabase()
  const remote = exposure === "remote"
  const listed = exposure === "allowlist"
  const one = exposure === "private"
  const anywhere = exposure === "public"
  const port = access?.port ?? (Number(conn.port) || undefined)
  const name = access ? access.container : summary?.container?.name
  const boxed = Boolean(name) && !remote
  const bind =
    anywhere || listed ? "0.0.0.0" : one ? (access?.address ?? "one address") : "127.0.0.1"
  const firewall = access?.firewall
  const wall = access && !remote ? wallWords(access) : undefined
  const network = access?.addresses.find((a) => a.address === access.address)
  const allow = access?.allow ?? []
  const unguarded = listed && access !== undefined && !access.gateway.enforced
  const kept = !remote && !anywhere
  const machine = access && kept ? access.publicAddresses : []
  const quiet = (words: React.ReactNode) => <span className="text-muted-foreground">{words}</span>

  return (
    <DetailList
      stackOnNarrow
      aria-label="Who can reach it"
      data-slot="reach-facts"
      className={SETTING_FACTS}
    >
      {/* The machine's addresses are the value's, not the label's: a label
          that grew as the read landed pushed every value across. */}
      <Detail label="This server">
        Programs and linked deployments
        {quiet(remote ? " · the dashboard dials it" : " · over loopback")}
        {machine.length > 0 &&
          quiet(
            <>
              {" · "}
              <span className="font-id">{machine.join(", ")}</span>
            </>,
          )}
        {loading && kept && (
          <>
            {" "}
            <Unread words={"·\u00a0203.0.113.10"} />
          </>
        )}
      </Detail>
      {!remote &&
        (listed ? (
          <Detail label="Allowed addresses" className="wrap-anywhere">
            {loading ? (
              <Unread words={`${LIKELY_LIST.join(", ")} · 2 on the list`} />
            ) : (
              <>
                <span className="font-id">
                  {allow.slice(0, 2).join(", ")}
                  {allow.length > 2 ? ` +${allow.length - 2}` : ""}
                </span>
                {quiet(` · ${allow.length} on the list`)}
              </>
            )}
          </Detail>
        ) : one ? (
          <Detail label={network ? addressWords(network).label : "One network"}>
            {loading ? (
              // A tailnet's, the usual one and the longest name an interface has.
              <Unread words="100.100.10.10 · published on tailscale0" />
            ) : (
              <>
                <span className="font-id wrap-anywhere">{access?.address}</span>
                {quiet(
                  ` · ${network?.interface ? `published on ${network.interface}` : "one address of this machine"}`,
                )}
              </>
            )}
          </Detail>
        ) : (
          <Detail label="Anywhere" className="wrap-anywhere">
            {anywhere && (
              <span className="font-id">
                {loading ? (
                  <Unread words="203.0.113.10" />
                ) : access?.publicAddresses.length ? (
                  access.publicAddresses.join(", ")
                ) : (
                  "every interface"
                )}{" "}
                ·{" "}
              </span>
            )}
            <span
              className={cn(anywhere ? "text-warning" : "text-muted-foreground")}
              data-slot="reach-warning"
            >
              {!anywhere
                ? "cannot reach it"
                : firewall?.active && !firewall.open
                  ? "only this machine's networks get through, for now"
                  : "only the password is in the way"}
            </span>
          </Detail>
        ))}
      {listed && (
        <Detail label="Everyone else">
          {unguarded ? (
            <span className="text-warning" data-slot="reach-warning">
              not refused: the gateway&rsquo;s table is not loaded.{" "}
              <TextLink href="/network/protection">Protection</TextLink> says why
            </span>
          ) : (
            <>
              refused by the gateway
              {loading && (
                <>
                  {" "}
                  <Unread words={"·\u00a01,000 attempts so far"} />
                </>
              )}
              {access &&
                access.gateway.refused > 0 &&
                quiet(
                  <span className="numeric">
                    {" "}
                    · {access.gateway.refused.toLocaleString()} attempts so far
                  </span>,
                )}
            </>
          )}
        </Detail>
      )}
      {(wall || (loading && !remote)) && (
        <Detail label="Firewall">
          {wall ?? (
            <Unread
              words={wallWords({
                port,
                container: name,
                exposure: one ? "private" : undefined,
                firewall: {
                  backend: "ufw",
                  active: true,
                  open: anywhere,
                  allowed: listed ? LIKELY_LIST : [],
                  editable: true,
                },
              })}
            />
          )}
        </Detail>
      )}
      {boxed && (
        <Detail label="Container" className="wrap-anywhere">
          <TextLink
            href={`/docker/containers/${encodeURIComponent(name ?? "")}`}
            className="font-id"
          >
            {name}
          </TextLink>
          {quiet(
            <>
              {" · "}
              <span className="font-id">
                {bind}:{port ?? "?"}
              </span>
              {access?.composeProject && ` · compose project ${access.composeProject}`}
            </>,
          )}
        </Detail>
      )}
      <Detail label={`${engine.label}${summary?.versionNumber ? ` ${summary.versionNumber}` : ""}`}>
        <span className="font-id wrap-anywhere">
          {conn.port ? `${conn.host}:${conn.port}` : `:${port ?? "?"}`}
        </span>
        {quiet(remote ? " · on its own machine" : " · listens")}
      </Detail>
    </DetailList>
  )
}
