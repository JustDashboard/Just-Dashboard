"use client"

import { DeploymentChoice, EXPIRY, useApiKeys, useApiOrigin } from "@/components/account/api-keys"
import { usableKeys } from "@/components/account/access"
import {
  MCP_CLIENTS,
  MCP_PATH,
  chosenDeployments,
  clientConfig,
  grantList,
  grantsOf,
  grantSummary,
  sameGrants,
  type Grants,
  type McpClient,
} from "@/components/database/fleet/mcp-server"
import { EngineGlyph, EnvironmentTag } from "@/components/database/kit"
import { useDatabases } from "@/components/database/shell/databases-context"
import { useConfirm } from "@/components/confirm-dialog"
import { Segments } from "@/components/segments"
import { useNow } from "@/hooks/use-now"
import { Field, FormNote, FormSection } from "@/components/form"
import { Key, Pencil, Plus, Slash } from "@/components/icons"
import { Modal } from "@/components/modal"
import { Well } from "@/components/panel"
import { ProductLogo } from "@/components/product-logo"
import { Row, RowList } from "@/components/row-list"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { LoadingRows } from "@/components/loading"
import { CopyButton, CopyValue } from "@/components/copy"
import { CredentialValue } from "@/components/credential-value"
import { DIALOG_ACTION, useDiscardGuard } from "@/components/discard-guard"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { VerbActions } from "@/components/verbs"
import { useAuth } from "@/hooks/use-auth"
import { del, post, put } from "@/lib/api"
import { currentRow, editCurrent } from "@/lib/current-row"
import { keyProduct } from "@/lib/clients"
import { calendarDate, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import type { ApiToken, ApiTokenDeployments, DbConnection } from "@/lib/types"
import { useEffect, useRef, useState } from "react"

/**
 * Where an AI client reaches the databases and the deployments: the MCP
 * endpoint, the keys made for it, and what each key was given. A key here
 * opens the MCP endpoint and nothing else, and reaches only what it was given:
 * each database to read or to change, and the deployments to read or to
 * deploy. The server holds every call to that and to its owner's role,
 * refuses protected databases outright, and audits each call. It opens from
 * the control center's menu, under Metrics export, because a key spans
 * databases.
 */
export function McpServer({
  onClose,
  opener,
}: {
  onClose: () => void
  /** What opened it: the dialog is opened by state, so Radix has no trigger to return to. */
  opener: React.RefObject<HTMLElement | null>
}) {
  return (
    <McpServerDialog
      onClose={onClose}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        opener.current?.focus()
      }}
    />
  )
}

type View =
  | { kind: "keys" }
  | { kind: "new"; draft: Draft }
  | { kind: "edit"; token: ApiToken; draft: Draft }
  | { kind: "made"; token: ApiToken; secret: string }

/**
 * A key being made or re-pointed. The name and expiry are a new key's alone;
 * every and chosen are which deployments its deployment grant reaches, and
 * operations whether it is offered the tools generated from the deployment API.
 */
type Draft = {
  name: string
  ttl: string
  grants: Grants
  deployments: ApiTokenDeployments
  every: boolean
  chosen: ReadonlySet<number>
  operations: boolean
}

/**
 * Whether a draft reaches anything at all, which the server asks of every key,
 * and names at least one deployment when it is narrowed to some.
 */
const reachesSomething = (draft: Draft) =>
  (grantList(draft.grants).length > 0 || draft.deployments !== "") &&
  (draft.deployments === "" || draft.every || draft.chosen.size > 0)

const deploymentIdsOf = (draft: Draft) =>
  chosenDeployments(draft.deployments, draft.every, draft.chosen)

/** The generated tools mean nothing to a key given no deployments, so it has them off. */
const operationsOf = (draft: Draft) => draft.deployments !== "" && draft.operations

/** Whether a re-pointed key's deployments differ from what it reaches now. */
const sameDeployments = (draft: Draft, token: ApiToken) =>
  draft.deployments === (token.deployments ?? "") &&
  operationsOf(draft) === (token.operations ?? false) &&
  deploymentIdsOf(draft).join(",") ===
    [...(token.deployments ? (token.deploymentIds ?? []) : [])].sort((a, b) => a - b).join(",")

function McpServerDialog({
  onClose,
  onCloseAutoFocus,
}: {
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const origin = useApiOrigin()
  const { status, can } = useAuth()
  const { connections } = useDatabases()
  const keys = useApiKeys()
  const now = useNow(30_000)
  const { confirm, dialog } = useConfirm()
  const [view, setView] = useState<View>({ kind: "keys" })
  const [busy, setBusy] = useState(false)
  const me = status?.user?.id
  // The query route's own question of its caller, which the endpoint asks too.
  const canRun = can("service.control")
  const mine = usableKeys(keys.data ?? [], now).filter(
    (token) => token.scope === "mcp" && token.userId === me,
  )
  const nameOf = (id: number) => connections.find((conn) => conn.id === id)?.name

  const revoke = (token: ApiToken) =>
    confirm({
      title: "Revoke MCP key",
      confirmLabel: "Revoke",
      subject: {
        name: token.name,
        mark: <ProductLogo id={keyProduct(token.name)} size="sm" fallback={Key} />,
        facts: <span className="font-mono">{token.prefix}…</span>,
      },
      description: (
        <p>
          Every client using this key loses its databases at its next call. The record stays under
          Account → API keys.
        </p>
      ),
      action: async () => {
        await del(`/tokens/${token.id}`)
        keys.refresh()
      },
    })

  const back = () => setView({ kind: "keys" })

  const save = async () => {
    if (busy || (view.kind !== "new" && view.kind !== "edit")) return
    const { draft } = view
    const connections = grantList(draft.grants)
    setBusy(true)
    try {
      if (view.kind === "edit") {
        const saved = await put<ApiToken>(`/tokens/${view.token.id}/connections`, {
          connections,
          deployments: draft.deployments,
          deploymentIds: deploymentIdsOf(draft),
          operations: operationsOf(draft),
        })
        notify.success(`${saved.name} ${grantSummary(saved, nameOf)}`)
        setView({ kind: "keys" })
      } else {
        const made = await post<{ token: ApiToken; secret: string }>("/tokens/mcp", {
          name: draft.name.trim(),
          ttlDays: Number(draft.ttl),
          connections,
          deployments: draft.deployments,
          deploymentIds: deploymentIdsOf(draft),
          operations: operationsOf(draft),
        })
        setView({ kind: "made", token: made.token, secret: made.secret })
      }
      keys.refresh()
    } catch (err) {
      notify.error(
        view.kind === "edit" ? "Could not change what the key reaches" : "Could not create the key",
        err,
      )
    } finally {
      setBusy(false)
    }
  }
  const changed =
    view.kind === "edit" &&
    (!sameGrants(view.draft.grants, grantsOf(view.token)) ||
      !sameDeployments(view.draft, view.token))
  const ready =
    (view.kind === "new" && view.draft.name.trim() !== "" && reachesSomething(view.draft)) ||
    (view.kind === "edit" && changed && reachesSomething(view.draft))
  const guard = useDiscardGuard({
    busy,
    dirty:
      changed ||
      (view.kind === "new" &&
        (view.draft.name !== "claude-code" ||
          view.draft.ttl !== "90" ||
          Object.keys(view.draft.grants).length > 0 ||
          view.draft.deployments !== "")),
    oneTimePending: busy && view.kind === "new",
    oneTime: view.kind === "made" ? "API key" : undefined,
    onClose: view.kind === "made" ? back : onClose,
  })

  return (
    <>
      <Modal
        open
        onOpenChange={guard.dismiss}
        size="lg"
        title={
          view.kind === "new"
            ? "New MCP key"
            : view.kind === "edit"
              ? `What ${view.token.name} reaches`
              : view.kind === "made"
                ? "Your new MCP key"
                : "MCP server"
        }
        description="Let an AI client such as Claude Code, Cursor or VS Code query the databases you choose, and read or deploy the deployments you choose."
        footer={
          guard.footer ??
          (view.kind === "new" || view.kind === "edit" ? (
            <>
              {reachesSomething(view.draft) && (
                <FormNote className="min-w-0 basis-full wrap-anywhere">
                  {view.kind === "edit" ? view.token.name : view.draft.name.trim() || "New key"} ·{" "}
                  {grantSummary(
                    {
                      connections: grantList(view.draft.grants),
                      deployments: view.draft.deployments,
                      deploymentIds: deploymentIdsOf(view.draft),
                    },
                    nameOf,
                  )}
                </FormNote>
              )}
              <Button className={DIALOG_ACTION} variant="outline" onClick={back} disabled={busy}>
                Cancel
              </Button>
              <Button
                className={DIALOG_ACTION}
                onClick={() => void save()}
                disabled={!ready || busy}
                pending={busy}
              >
                {view.kind === "edit" ? "Save" : "Create key"}
              </Button>
            </>
          ) : (
            <Button className={DIALOG_ACTION} onClick={onClose}>
              Done
            </Button>
          ))
        }
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {view.kind === "new" || view.kind === "edit" ? (
          <KeyFields
            editing={view.kind === "edit"}
            draft={view.draft}
            onChange={(draft) => setView({ ...view, draft })}
            connections={connections}
            canRun={canRun}
            // A key made to read only — a replacement keeps the role of the
            // key it replaced — is never given a database to change.
            canChange={canRun && !(view.kind === "edit" && view.token.role === "readonly")}
            busy={busy}
          />
        ) : view.kind === "made" ? (
          <MadeKey
            origin={origin}
            secret={view.secret}
            token={view.token}
            scope={grantSummary(view.token, (id) => nameOf(id) || `Database #${id}`)}
          />
        ) : (
          <div className="min-w-0 space-y-8">
            <FormSection title="Endpoint">
              <Field
                label="Server URL"
                hint="Streamable HTTP, with an MCP key as the bearer token. No other key and no browser session opens it."
                trailing={<CopyButton label="Copy URL" text={`${origin}${MCP_PATH}`} />}
              >
                <Well className="wrap-anywhere">{`${origin}${MCP_PATH}`}</Well>
              </Field>
            </FormSection>

            <FormSection
              title="Keys"
              actions={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setView({
                      kind: "new",
                      draft: {
                        name: "claude-code",
                        ttl: "90",
                        grants: {},
                        deployments: "",
                        every: true,
                        chosen: new Set(),
                        // A new key is offered the deployment API's tools
                        // unless they are turned off; a key made before them
                        // is not, until its owner turns them on.
                        operations: true,
                      },
                    })
                  }
                >
                  <Plus className="size-4" />
                  New key
                </Button>
              }
            >
              {keys.error && !keys.data ? (
                <ErrorState error={keys.error} onRetry={keys.refresh} retryable />
              ) : !keys.data ? (
                <LoadingRows rows={2} />
              ) : mine.length === 0 ? (
                <EmptyNote>
                  No MCP keys yet. A key reaches only the databases and deployments you give it.
                </EmptyNote>
              ) : (
                <RowList aria-label="MCP keys" className="rounded-lg bg-surface-sunken">
                  {mine.map((token) => (
                    <Row
                      key={token.id}
                      className="group px-3"
                      leading={<ProductLogo id={keyProduct(token.name)} size="sm" fallback={Key} />}
                      title={token.name}
                      subtitle={
                        <>
                          <span className="font-mono">{token.prefix}…</span> ·{" "}
                          {grantSummary(token, nameOf)}
                        </>
                      }
                      trailing={
                        <span
                          className="hidden text-xs text-muted-foreground sm:inline"
                          title={
                            token.expiresAt
                              ? `Expires ${calendarDate(token.expiresAt)}`
                              : "No expiry"
                          }
                        >
                          {token.lastUsedAt
                            ? `used ${relativeTime(token.lastUsedAt)}`
                            : "never used"}
                        </span>
                      }
                    >
                      <VerbActions
                        dim
                        menuLabel={`More actions for ${token.name}`}
                        verbs={[
                          {
                            key: "edit",
                            label: "Edit access",
                            icon: Pencil,
                            inline: true,
                            run: () =>
                              void editCurrent(
                                currentRow(keys, (all) => all),
                                token,
                                (now) =>
                                  setView({
                                    kind: "edit",
                                    token: now,
                                    draft: {
                                      name: now.name,
                                      ttl: "0",
                                      grants: grantsOf(now),
                                      deployments: now.deployments ?? "",
                                      every: (now.deploymentIds ?? []).length === 0,
                                      chosen: new Set(now.deploymentIds ?? []),
                                      operations: now.operations ?? false,
                                    },
                                  }),
                              ),
                          },
                          {
                            key: "revoke",
                            label: "Revoke key",
                            icon: Slash,
                            danger: true,
                            run: () => revoke(token),
                          },
                        ]}
                      />
                    </Row>
                  ))}
                </RowList>
              )}
            </FormSection>

            <FormNote>
              A client can list the databases its key was given, read their structure, sample rows
              and explain or run read-only queries. Where the key may change a database it can run
              one statement at a time, held to your role: a delete, an overwrite or a drop needs an
              administrator. Protected databases are never reachable, and every call is in the audit
              log as the shape of its statement, without its values. A key given the deployments —
              every one or the ones you choose — lists them and reads their runs and transcripts;
              one that may deploy also queues a deploy or a rollback of a production environment, as
              the deployment pages would. With the deployment API on, every deployment route its
              grant may call is a tool as well, held to what a deploy key may do and to your role.
              {!canRun &&
                " Your role runs no SQL and deploys nothing, so your keys can read structure, rows and the deployments only."}
            </FormNote>
          </div>
        )}
      </Modal>
      {dialog}
    </>
  )
}

/**
 * Making a key or re-pointing one: which databases, and for each whether the
 * key may change it. A database the server would refuse — a protected one,
 * an engine the tools do not speak — is listed with why, so the reader does
 * not go looking for it.
 */
function KeyFields({
  editing,
  draft,
  onChange,
  connections,
  canRun,
  canChange,
  busy,
}: {
  editing: boolean
  draft: Draft
  onChange: (draft: Draft) => void
  connections: DbConnection[]
  canRun: boolean
  canChange: boolean
  busy: boolean
}) {
  const { engineFor } = useDatabases()
  const now = useNow(30_000)
  const { name, ttl, grants, deployments, every, chosen, operations } = draft
  const setGrants = (next: Grants) => onChange({ ...draft, grants: next })

  const toggle = (id: number, on: boolean) => {
    const next = { ...grants }
    if (on) next[id] = "read"
    else delete next[id]
    setGrants(next)
  }

  return (
    <fieldset disabled={busy} className="min-w-0 space-y-6">
      {!editing && (
        <Field
          label="Name"
          htmlFor="mcp-key-name"
          hint="The client it is for, so it is recognisable here and in the audit log."
        >
          <div className="flex min-w-0 items-center gap-2">
            <ProductLogo id={keyProduct(name)} size="sm" fallback={Key} />
            <Input
              id="mcp-key-name"
              value={name}
              autoFocus
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
              placeholder="claude-code"
            />
          </div>
        </Field>
      )}

      <Field
        label="Databases"
        hint={
          !canRun
            ? "Your role runs no SQL, so a key you make reads structure and rows only."
            : !canChange
              ? "This key was made to read only, so it changes no database."
              : "Read runs queries that only read. Change also runs one statement at a time that changes data or structure."
        }
      >
        {connections.length === 0 ? (
          <EmptyNote>There are no saved databases to give a key.</EmptyNote>
        ) : (
          <ul
            aria-label="Databases"
            className="divide-y divide-hairline rounded-lg bg-surface-sunken"
          >
            {connections.map((conn) => {
              const engine = engineFor(conn)
              const refusal = conn.readOnly
                ? "protected, so no MCP key reaches it"
                : !engine.can("mcp")
                  ? `${engine.label} is not reachable over MCP`
                  : undefined
              const access = grants[conn.id]
              const id = `mcp-grant-${conn.id}`
              return (
                <li
                  key={conn.id}
                  className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5"
                >
                  {/* A database protected since the key was given it can still
                      be taken away, which is the one way to save the rest. */}
                  <Checkbox
                    id={id}
                    checked={access !== undefined}
                    disabled={refusal !== undefined && access === undefined}
                    onCheckedChange={(checked) => toggle(conn.id, checked === true)}
                  />
                  <label
                    htmlFor={id}
                    className="flex min-w-0 flex-[1_1_12rem] flex-wrap items-center gap-x-2 gap-y-1 text-body"
                  >
                    <EngineGlyph engine={engine} />
                    <span className="min-w-0 font-medium wrap-anywhere">{conn.name}</span>
                    {refusal ? (
                      <span
                        className={cn(
                          "min-w-0 text-hint wrap-anywhere",
                          access === undefined ? "text-muted-foreground" : "text-warning",
                        )}
                      >
                        {access === undefined ? refusal : `${refusal}; clear it to save`}
                      </span>
                    ) : (
                      conn.environment && <EnvironmentTag environment={conn.environment} />
                    )}
                  </label>
                  {access !== undefined && refusal === undefined && (
                    <Segments
                      label={`What the key may do in ${conn.name}`}
                      value={access}
                      disabled={!canChange}
                      onChange={(next) => setGrants({ ...grants, [conn.id]: next })}
                      options={[
                        { value: "read", label: "Read" },
                        { value: "write", label: "Change" },
                      ]}
                    />
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Field>

      <Field
        label="Deployments"
        hint={
          !canRun
            ? "Your role deploys nothing, so a key you make reads the deployments at most."
            : !canChange
              ? "This key was made to read only, so it deploys nothing."
              : DEPLOYMENT_HINTS[deployments]
        }
      >
        {/* A toggle group reads an empty value as nothing pressed, so None
            has a word of its own here and is sent as the empty grant. */}
        <Segments
          label="What the key may do with the deployments"
          value={deployments || "none"}
          onChange={(next) => onChange({ ...draft, deployments: next === "none" ? "" : next })}
          options={[
            { value: "none", label: "None" },
            { value: "read", label: "Read" },
            { value: "deploy", label: "Deploy", disabled: !canChange },
          ]}
        />
      </Field>

      {deployments !== "" && (
        <DeploymentChoice
          label="Which deployments"
          idPrefix="mcp-deployment"
          every={every}
          onEvery={(next) => onChange({ ...draft, every: next })}
          chosen={chosen}
          onChosen={(next) => onChange({ ...draft, chosen: next })}
        />
      )}

      {deployments !== "" && (
        <Field
          label="Deployment API"
          hint={
            operations
              ? "Every deployment route this key's grant may call becomes a tool: reads under Read; configuration, source, triggers, variables and drafts under Deploy, held to your role. A destructive one — the instant rollback, the maintenance switch, removing a shared variable — also needs a role that may take destructive actions."
              : "The key is offered the six deployment tools alone: list deployments, runs and releases, read a run's log, deploy and roll back."
          }
        >
          <div className="flex min-w-0 items-center gap-3">
            <Checkbox
              id="mcp-operations"
              checked={operations}
              onCheckedChange={(checked) => onChange({ ...draft, operations: checked === true })}
            />
            <label htmlFor="mcp-operations" className="min-w-0 text-body">
              Offer every deployment route as a tool
            </label>
          </div>
        </Field>
      )}

      {!editing && (
        <Field
          label="Expires"
          hint={
            ttl === "0"
              ? "The key works until you revoke it."
              : `The key expires ${calendarDate(new Date(now + Number(ttl) * 86_400_000).toISOString())}.`
          }
        >
          <Segments
            label="Expires"
            fill="auto"
            value={ttl}
            options={EXPIRY}
            disabled={busy}
            onChange={(ttl) => onChange({ ...draft, ttl })}
          />
        </Field>
      )}

      {editing && (
        <Notice title="The key keeps working">
          A client already set up with it sees the change at its next call; nothing needs pasting
          again.
        </Notice>
      )}
    </fieldset>
  )
}

/** What each deployment grant lets a client do, as the field's hint says it. */
const DEPLOYMENT_HINTS: Record<ApiTokenDeployments, string> = {
  "": "The key reaches no deployment.",
  read: "Lists the deployments and reads their runs, releases and transcripts.",
  deploy:
    "Also queues a deploy or a rollback of a production environment, held to your role. A rollback needs an administrator.",
}

/** The key, once, and what to paste where to use it. */
function MadeKey({
  origin,
  token,
  secret,
  scope,
}: {
  origin: string
  token: ApiToken
  secret: string
  scope: string
}) {
  const [client, setClient] = useState<McpClient>("claude-code")
  const intro = useRef<HTMLDivElement>(null)
  useEffect(() => {
    intro.current?.focus()
  }, [])
  return (
    <div className="min-w-0 space-y-6">
      <div
        ref={intro}
        tabIndex={-1}
        className="min-w-0 space-y-2 rounded-sm wrap-anywhere focus-ring"
      >
        <p className="text-body">
          <span className="font-medium">{token.name}</span> · {scope}
          {token.deployments &&
            (token.operations ? " · Deployment API tools" : " · Six deployment tools")}
        </p>
        <CopyValue value={`${origin}${MCP_PATH}`} label="Copy URL" wrap="anywhere" />
        <FormNote>Copy it now. It is stored hashed, so it cannot be shown again.</FormNote>
      </div>
      <CredentialValue label="Key" value={secret} />
      <div className="min-w-0 space-y-3">
        <Segments
          label="Client"
          size="field"
          fill="auto"
          value={client}
          onChange={setClient}
          options={MCP_CLIENTS.map((c) => ({ value: c.id, label: c.label }))}
        />
        <FormNote>{MCP_CLIENTS.find((c) => c.id === client)?.where}</FormNote>
        <CredentialValue
          key={client}
          label="Configuration"
          value={clientConfig(client, origin, secret)}
        />
      </div>
    </div>
  )
}
