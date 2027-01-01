"use client"

import { readersByProject } from "@/components/deploy/readers-by-project"
import { Fragment, useEffect, useRef, useState } from "react"
import { Lightning, LockClosed, Pencil, Plus, Trash } from "@/components/icons"
import { ApiError, del, get, post, put } from "@/lib/api"
import { asListed, currentRow, editCurrent } from "@/lib/current-row"
import { plural, relativeTime } from "@/lib/format"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type {
  SecretStore,
  SecretStoreKind,
  SecretStoreSettings,
  SecretStoreTest,
} from "@/lib/types"
import { Page, PageContext } from "@/components/page"
import { Fact, FactLine } from "@/components/fact-line"
import { IdentityHeader } from "@/components/identity-header"
import { TextLink } from "@/components/inline-link"
import { Panel, PanelBody } from "@/components/panel"
import { Stale } from "@/components/stale"
import { EmptyNote, ErrorState } from "@/components/state"
import { SidePanel } from "@/components/side-panel"
import { Status } from "@/components/status-dot"
import { useConfirm } from "@/components/confirm-dialog"
import {
  ChoiceCard,
  ChoiceCardHint,
  ChoiceCardTitle,
  ChoiceGrid,
  ChoiceMark,
} from "@/components/choice-card"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow } from "@/components/choice-row"
import {
  Disclosure,
  Field,
  FieldRow,
  FormFact,
  FormFacts,
  FormNote,
  FormSection,
  OptionList,
  OptionRow,
} from "@/components/form"
import { ProductLogo } from "@/components/product-logo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Textarea } from "@/components/ui/textarea"
import { Segments } from "@/components/segments"
import { VerbActions, type Verb } from "@/components/verbs"
import {
  storeLatest,
  storeReaders,
  storeStateWord,
  storesState,
} from "@/components/deploy/secret-store-state"
import {
  AZURE_CLOUDS,
  STORE_KINDS,
  credentialFields,
  storeAddressProblem,
  storeHealth,
  storeKind,
  storeReference,
  storeSettingsProblem,
  validStoreName,
} from "@/components/deploy/secret-stores"
import { useColumnWidth } from "@/hooks/use-column-width"
import { MonoValue } from "@/components/wire/mono-value"

type Draft = {
  id?: number
  kind: SecretStoreKind
  name: string
  address: string
  settings: SecretStoreSettings
  allowPreviews: boolean
  /** Undefined keeps the sealed credentials on an edit. */
  credentials?: Record<string, string>
}

function emptyDraft(kind: SecretStoreKind): Draft {
  return {
    kind,
    name: "",
    address: "",
    settings:
      kind === "vault" || kind === "openbao"
        ? { auth: "token", mount: "secret" }
        : kind === "azure"
          ? { cloud: "public" }
          : {},
    allowPreviews: false,
    credentials: {},
  }
}

function draftOf(store: SecretStore): Draft {
  return {
    id: store.id,
    kind: store.kind,
    name: store.name,
    address: store.address,
    settings: { ...store.settings },
    allowPreviews: store.allowPreviews,
  }
}

/**
 * What a store reads, in a phrase: the mount, the project and environment,
 * the region, or the tenant — and how it signs in.
 */
function storeWhere(store: Pick<SecretStore, "kind" | "settings">) {
  const { settings } = store
  if (store.kind === "vault" || store.kind === "openbao") {
    const parts = [`mount ${settings.mount ?? "secret"}`]
    if (settings.namespace) parts.push(`namespace ${settings.namespace}`)
    parts.push(settings.auth === "approle" ? "AppRole" : "token")
    return parts.join(" · ")
  }
  if (store.kind === "infisical") return `${settings.environment ?? ""} · machine identity`
  if (store.kind === "aws") return `${settings.region ?? ""} · access key`
  if (store.kind === "azure") {
    const parts = [`tenant ${settings.tenantId ?? ""}`]
    const cloud = AZURE_CLOUDS.find((option) => option.value === settings.cloud)
    if (cloud && cloud.value !== "public") parts.push(cloud.label)
    parts.push("client secret")
    return parts.join(" · ")
  }
  return "service token"
}

/**
 * A store's product on a tile, as a row and an empty card lead with it.
 * OpenBao's only published file is a wordmark that does not read at this
 * size (`SecretStoreMark`), so its tile holds the lock.
 */
function StoreLogo({
  kind,
  size = "sm",
  className,
}: {
  kind: SecretStoreKind
  size?: "sm" | "md"
  className?: string
}) {
  return (
    <ProductLogo
      id={kind === "openbao" ? undefined : kind}
      size={size}
      fallback={LockClosed}
      className={className}
    />
  )
}

/**
 * Secret stores: the Vault, OpenBao, Infisical, Doppler, AWS Secrets Manager
 * and Azure Key Vault connections that deployment variables read as
 * `${{store.NAME/path#KEY}}`. The identity line counts stores, refusals,
 * projects and variables. Each card says how its store last answered and
 * how many variables use it. The projects affected by a refusal link to
 * their variables above the list.
 */
export function SecretStoresPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  const stores = usePoll(
    (signal) => get<SecretStore[]>("/deploy/secret-stores", undefined, signal),
    10000,
    [],
  )
  // Beside the name where a row has the room, under it on a phone.
  const [column, width] = useColumnWidth("rem")
  const wide = width >= 40
  const [draft, setDraft] = useState<Draft>()
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<number[]>([])
  const [formError, setFormError] = useState<string>()
  const { confirm, dialog } = useConfirm(stores, stores.data)
  const list = stores.data
  const problem = draft && saveProblem(draft)

  const open = (next: Draft) => {
    setFormError(undefined)
    setDraft(next)
  }
  const edit = (store: SecretStore) =>
    void editCurrent(
      currentRow(stores, (now) => now),
      store,
      (now) => open(draftOf(now)),
    )
  const close = () => {
    setDraft(undefined)
    setFormError(undefined)
  }

  const save = async () => {
    if (!draft || saving || problem) return
    setSaving(true)
    setFormError(undefined)
    const body = {
      name: draft.name.trim(),
      kind: draft.kind,
      address: draft.address.trim(),
      settings: draft.settings,
      allowPreviews: draft.allowPreviews,
      // Omitted on an edit that did not touch them, so the sealed ones stay.
      credentials: draft.credentials,
    }
    try {
      const saved = draft.id
        ? await put<SecretStore>(`/deploy/secret-stores/${draft.id}`, body)
        : await post<SecretStore>("/deploy/secret-stores", body)
      notify.success(draft.id ? `${body.name} saved` : `${body.name} added`, {
        description: draft.id ? undefined : "Test the saved connection to check access.",
      })
      stores.refresh()
      // A new store stays open on its edit sheet, where Test is.
      if (draft.id) close()
      else open(draftOf(saved))
    } catch (err) {
      // Keep a refusal beside Save even when the form has scrolled.
      if (err instanceof ApiError && err.status < 500) setFormError(err.message)
      else notify.error("Could not save the store", err)
    } finally {
      setSaving(false)
    }
  }

  const test = async (store: SecretStore) => {
    setTesting((ids) => [...ids, store.id])
    try {
      const result = await post<SecretStoreTest>(`/deploy/secret-stores/${store.id}/test`)
      if (result.ok) notify.success(`${store.name} answered`, { description: result.message })
      else notify.error(`${store.name} refused`, result.message)
    } catch (err) {
      notify.error(`Could not test ${store.name}`, err)
    } finally {
      setTesting((ids) => ids.filter((id) => id !== store.id))
      stores.refresh()
    }
  }

  const remove = (row: SecretStore) =>
    confirm((listed) => {
      const store = asListed(listed, row)
      return {
        title: `Remove ${store.name}`,
        confirmLabel: "Remove store",
        description: (
          <p>
            This deletes the connection and its sealed credentials. Secrets in the store stay
            intact.
            {store.usedBy.length > 0 &&
              ` The server will refuse removal until you change the references in ${plural(store.usedBy.length, "variable")}.`}
          </p>
        ),
        action: async () => {
          await del(`/deploy/secret-stores/${store.id}`)
        },
        onDone: () => stores.refresh(),
      }
    })

  const verbsFor = (store: SecretStore): Verb[] => {
    if (!admin) return []
    return [
      {
        key: "test",
        label: testing.includes(store.id) ? "Testing…" : "Test",
        icon: Lightning,
        inline: wide,
        disabled: testing.includes(store.id),
        run: () => void test(store),
      },
      { key: "edit", label: "Edit store", icon: Pencil, run: () => edit(store) },
      { key: "remove", label: "Remove store", icon: Trash, danger: true, run: () => remove(store) },
    ]
  }

  const editing = draft?.id ? list?.find((store) => store.id === draft.id) : undefined
  // A first read that failed is settled, not still on its way: the list says
  // so with a way to try again.
  const failed = Boolean(stores.error && !list)
  const readers = list ? storeReaders(list) : []
  const heldBack = readers.filter((reader) => reader.refused)
  const variables = readers.reduce((sum, reader) => sum + reader.variables, 0)
  const state = list?.length ? storesState(list) : undefined

  return (
    <Page>
      <PageContext title="Secret stores" />
      <Panel aria-busy={stores.loading}>
        <header data-slot="panel-header" className="space-y-1">
          <IdentityHeader
            slot="stores-identity"
            label="About secret stores"
            title="Secret stores"
            fallback={LockClosed}
            loading={stores.loading && !stores.data}
            oneLine
            state={
              state ? <Status tone={state.tone} label={state.label} /> : stores.loading && !list
            }
            facts={
              list ? (
                <>
                  <Fact>{plural(list.length, "store")}</Fact>
                  {list.length > 0 && <Fact>{plural(readers.length, "project")}</Fact>}
                  {variables > 0 && <Fact>{plural(variables, "variable")}</Fact>}
                </>
              ) : failed ? (
                <Fact className="text-warning">Secret stores unavailable</Fact>
              ) : undefined
            }
            command={
              admin &&
              list?.length !== 0 && (
                <Button size="sm" onClick={() => open(emptyDraft("vault"))}>
                  <Plus className="size-3.5" />
                  Add store
                </Button>
              )
            }
          />
          {/* The line keeps its place while the stores load and while none
              refuses, so the list under it never moves. It is not one of the
              facts: their one line leaves off its last ones, and a project
              whose next run fails must stay named. */}
          <div className="min-h-lh text-hint">
            {heldBack.length > 0 && (
              <p data-testid="stores-held-back" className="wrap-anywhere text-warning">
                Next run cannot read a key:{" "}
                {heldBack.map((reader, index) => (
                  <Fragment key={reader.projectId}>
                    {index > 0 && ", "}
                    <TextLink
                      href={`/deploy/${reader.projectId}/settings/variables`}
                      className="font-medium"
                    >
                      {reader.projectName}
                    </TextLink>
                  </Fragment>
                ))}
              </p>
            )}
          </div>
        </header>
        <PanelBody ref={column} className="group-data-[plain]/panel:pt-4">
          {list && (
            <Stale
              form="strip"
              error={stores.error}
              subject="secret stores"
              onRetry={stores.refresh}
              className="mb-3"
            />
          )}
          {failed && stores.error ? (
            // Named, so a plain network failure offers Try again too.
            <ErrorState error={stores.error} what="the secret stores" onRetry={stores.refresh} />
          ) : !list ? (
            // On a phone the connection details and the two popovers have
            // one line each below the host.
            <ChoiceListSkeleton rows={2} lines={2} band={2} />
          ) : list.length === 0 ? (
            admin ? (
              // The empty page is the sheet's first question: which store.
              <ChoiceGrid
                role="group"
                aria-label="Add a secret store"
                columns={3}
                className="animate-rise"
              >
                {STORE_KINDS.map((option, index) => (
                  <ChoiceCard
                    key={option.kind}
                    verb={`Add ${option.title}`}
                    logo={<StoreLogo kind={option.kind} size="md" />}
                    title={option.title}
                    description={option.short}
                    index={index}
                    onClick={() => open(emptyDraft(option.kind))}
                  />
                ))}
              </ChoiceGrid>
            ) : (
              <EmptyNote>No secret stores. An administrator can add one.</EmptyNote>
            )
          ) : (
            <ChoiceList aria-label="Secret stores" className="animate-rise">
              {list.map((store) => (
                <StoreRow
                  key={store.id}
                  store={store}
                  wide={wide}
                  testing={testing.includes(store.id)}
                  verbs={verbsFor(store)}
                  onEdit={admin ? () => edit(store) : undefined}
                />
              ))}
            </ChoiceList>
          )}
        </PanelBody>
      </Panel>

      <SidePanel
        open={Boolean(draft)}
        onOpenChange={(next) => !next && close()}
        title={
          draft?.id ? (
            <>
              <StoreLogo kind={draft.kind} />
              <span className="min-w-0 flex-1 wrap-anywhere">Edit {draft.name}</span>
            </>
          ) : (
            "Add store"
          )
        }
        description="Deployment variables read secrets from the store on each run. The dashboard never saves their values."
        initialFocus={draft?.id ? "body" : "first"}
        size="md"
        footer={
          <>
            {(formError || problem) && (
              <FormNote
                id="store-save-problem"
                role={formError ? "alert" : "status"}
                tone={formError ? "danger" : "default"}
                className="mr-auto max-h-24 min-w-0 overflow-y-auto wrap-anywhere max-sm:w-full sm:flex-1"
              >
                {formError || problem}
              </FormNote>
            )}
            <Button variant="outline" onClick={close} disabled={saving}>
              Cancel
            </Button>
            <Button
              pending={saving}
              disabled={!draft || Boolean(problem)}
              aria-describedby={formError || problem ? "store-save-problem" : undefined}
              onClick={save}
            >
              {draft?.id ? "Save store" : "Add store"}
            </Button>
          </>
        }
      >
        {draft && (
          <StoreForm draft={draft} onChange={open} saved={editing} onTested={stores.refresh} />
        )}
      </SidePanel>
      {dialog}
    </Page>
  )
}

/** The same condition that holds Save back tells the reader what it needs. */
function saveProblem(draft: Draft) {
  const name = draft.name.trim()
  if (!name) return "Enter a store name."
  if (!validStoreName(name))
    return "Use up to 40 lowercase letters, digits or dashes. Start and end with a letter or digit."
  const info = storeKind(draft.kind)
  if (!draft.address.trim() && !info.defaultAddress && !info.addressOptional)
    return "Enter the store address."
  if (storeAddressProblem(draft.address)) return "Use HTTPS or a loopback address."
  const settingsProblem = storeSettingsProblem(draft.kind, draft.settings)
  if (settingsProblem) return settingsProblem
  if (draft.credentials) {
    const missing = credentialFields(draft.kind, draft.settings.auth).find(
      (field) => !field.optional && !draft.credentials?.[field.name]?.trim(),
    )
    if (missing) return `Enter the ${missing.label.toLowerCase()}.`
  }
}

/**
 * One store on one line: its product's mark, its name over where it is and
 * how it signs in, then how it last answered as a dot and a word, and how
 * many variables read it. Every state is the same height: the store's own
 * words and the variables that read it, which were a second and a third line
 * under the name, open from the state word and from the count.
 *
 * A phone has no room for the two beside the name, and keeps them on a second
 * line under it, on every row alike.
 */
function StoreRow({
  store,
  wide,
  testing,
  verbs,
  onEdit,
}: {
  store: SecretStore
  wide: boolean
  testing: boolean
  verbs: Verb[]
  onEdit?: () => void
}) {
  const endpoint = store.endpoint || store.address
  let host = endpoint
  try {
    host = new URL(endpoint).host
  } catch {
    // Shown as typed.
  }
  const where = storeWhere(store)
  const state = <StoreStatus store={store} />
  return (
    <ChoiceRow
      busy={testing}
      // A touch menu is 40px beside a 36px name and host. Keep the row at
      // its skeleton's height by taking those four pixels out of the inset.
      className={verbs.length > 0 ? "pointer-coarse:py-2" : undefined}
      leading={<StoreLogo kind={store.kind} />}
      title={<span className="font-id">{store.name}</span>}
      verb={`Edit ${store.name}`}
      onSelect={onEdit}
      disabled={!onEdit}
      description={
        <>
          <span
            // One line on a phone, so the rows are one height: the address is
            // whole in the status beside it, and at large type it wraps here.
            className="font-id @max-3xs/choice:wrap-anywhere @max-3xs/choice:whitespace-normal"
            title={endpoint}
          >
            {host}
          </span>
          {wide && ` · ${where}${store.allowPreviews ? " · previews too" : ""}`}
        </>
      }
      trailing={
        wide && (
          // Fixed widths, so down a list the states are one column and the
          // counts end on one edge.
          <span className="flex items-center gap-3 text-muted-foreground">
            <span className="flex w-32">{state}</span>
            <StoreReaders store={store} className="w-20 text-right" />
          </span>
        )
      }
      actions={
        verbs.length > 0 && (
          <VerbActions mode="dim" verbs={verbs} menuLabel={`Actions for ${store.name}`} />
        )
      }
    >
      {!wide && (
        <div className="flex min-w-0 flex-col gap-2 text-hint text-muted-foreground">
          <FactLine>
            <Fact>{where}</Fact>
            {store.allowPreviews && <Fact>previews too</Fact>}
          </FactLine>
          {/* Leave both press boxes clear of the menu when the count wraps. */}
          <div className="flex items-center justify-between gap-3 @max-3xs/choice:flex-wrap">
            {state}
            <StoreReaders store={store} />
          </div>
        </div>
      )}
    </ChoiceRow>
  )
}

/**
 * How a store last answered, as a dot and a word that open on the rest: the
 * newest test or read in the store's own words, the one before it, how it
 * signs in and where it is in full. It was a second line under the name,
 * which made a refusing store a taller card than an answering one.
 */
function StoreStatus({ store }: { store: SecretStore }) {
  const word = storeStateWord(store)
  const health = storeHealth(store)
  const latest = storeLatest(store)
  const previous = latest === store.test ? store.lastRead : store.test
  return (
    <Popover phoneTitle={`Connection status for ${store.name}`}>
      <PopoverTrigger
        aria-label={`${word.label}: how ${store.name} last answered`}
        className="hit-area flex rounded-sm underline-offset-4 focus-ring hover:underline data-[state=open]:underline"
      >
        <Status tone={word.tone} label={word.label} />
      </PopoverTrigger>
      {/* A press in here reaches the row through React even from a portal, and
          the row would open its editor. */}
      <PopoverContent
        aria-label={`Connection status for ${store.name}`}
        align="end"
        collisionPadding={12}
        className="w-80"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="space-y-3 text-hint">
          <p className="text-body font-medium wrap-anywhere">
            {storeKind(store.kind).title} · {store.name}
          </p>
          <p className={cn("wrap-anywhere", health.tone === "warning" && "text-warning")}>
            {health.line}
            {latest?.ok && latest === store.lastRead && latest.message && ` · ${latest.message}`}
          </p>
          {previous && (
            <p className="wrap-anywhere">
              <span className="block text-muted-foreground">
                {previous === store.test ? "Last test" : "Last read by a run"} ·{" "}
                {relativeTime(previous.at)}
              </span>
              {previous.message}
            </p>
          )}
          <div className="space-y-1 wrap-anywhere text-muted-foreground">
            <p className="font-id">{store.endpoint || store.address}</p>
            <p>{storeWhere(store)}</p>
            <p>{store.allowPreviews ? "Previews allowed" : "Previews blocked"}</p>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * How many variables read this store, opening on which: each project once,
 * a link to its variables, then the environment, the variable and the key it
 * reads. The readers were a sentence under the row, which named three and
 * counted the rest.
 */
function StoreReaders({ store, className }: { store: SecretStore; className?: string }) {
  const shape = cn("numeric shrink-0 text-hint whitespace-nowrap text-muted-foreground", className)
  if (store.usedBy.length === 0) return <span className={shape}>Not read</span>
  const count = `Read by ${store.usedBy.length}`
  return (
    <Popover phoneTitle={`Readers of ${store.name}`}>
      <PopoverTrigger
        aria-label={`${count} ${store.usedBy.length === 1 ? "variable" : "variables"} · ${store.name}`}
        className={cn(
          shape,
          "hit-area rounded-sm underline-offset-4 focus-ring hover:text-foreground hover:underline data-[state=open]:underline",
        )}
      >
        {count}
      </PopoverTrigger>
      <PopoverContent
        aria-label={`Readers of ${store.name}`}
        align="end"
        collisionPadding={12}
        className="w-80"
        onClick={(event) => event.stopPropagation()}
      >
        <ul
          aria-label={`Variables reading ${store.name}`}
          className="divide-y divide-hairline text-hint"
        >
          {readersByProject(store.usedBy).map((project) => (
            <li
              key={project.projectId}
              className="min-w-0 space-y-1 py-2 wrap-anywhere text-muted-foreground first:pt-0 last:pb-0"
            >
              <TextLink
                href={`/deploy/${project.projectId}/settings/variables`}
                className="inline-flex min-h-6 max-w-full items-center text-body font-medium text-foreground pointer-coarse:min-h-11"
              >
                {project.projectName}
              </TextLink>
              {project.uses.map((use) => (
                <span key={`${use.environmentId}-${use.variable}`} className="block break-words">
                  {use.environmentName} as <span className="font-id">{use.variable}</span>
                  <MonoValue value={use.reference} className="block text-faint" />
                </span>
              ))}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The sheet: which store (it decides the address and how one signs in), then
 * where it is and its settings, then the credential, then whether previews may
 * read it. An edit adds a test that reads a path and key.
 */
function StoreForm({
  draft,
  onChange,
  saved,
  onTested,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  saved?: SecretStore
  onTested: () => void
}) {
  const patch = (fields: Partial<Draft>) => onChange({ ...draft, ...fields })
  const setting = (fields: Partial<SecretStoreSettings>) =>
    patch({ settings: { ...draft.settings, ...fields } })
  const info = storeKind(draft.kind)
  const vaultLike = draft.kind === "vault" || draft.kind === "openbao"
  const fields = credentialFields(draft.kind, draft.settings.auth)
  const problem = storeAddressProblem(draft.address)
  const name = draft.name.trim()
  const editing = Boolean(draft.id)
  const sealed = fields
    .filter((field) => saved?.credentialNames.includes(field.name))
    .map((field) => field.label.toLowerCase())
    .join(" and ")
  // The two hosted kinds derive where they are from a region or a vault
  // name; the address only overrides it, so it is asked for after them.
  const derived = Boolean(info.addressOptional)
  return (
    <div className="flex flex-col gap-6">
      {editing ? (
        <FormFacts className="gap-y-3">
          <FormFact label="Provider">{info.title}</FormFact>
          {saved && (
            <>
              <StoreStatus store={saved} />
              <StoreReaders store={saved} />
            </>
          )}
        </FormFacts>
      ) : (
        <FormSection title="Provider">
          <ChoiceGrid
            mode="single"
            label="Store provider"
            columns={2}
            className="auto-rows-fr grid-cols-2 gap-2"
          >
            {STORE_KINDS.map((option) => {
              const selected = draft.kind === option.kind
              return (
                <ChoiceCard
                  key={option.kind}
                  selected={selected}
                  className="h-full min-h-14 flex-row items-center gap-2 p-2 sm:gap-3 sm:px-3"
                  onClick={() => {
                    // Pressing the selected provider again must not erase a draft.
                    if (selected) return
                    onChange({
                      ...emptyDraft(option.kind),
                      name: draft.name,
                      allowPreviews: draft.allowPreviews,
                    })
                  }}
                >
                  <StoreLogo kind={option.kind} />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <ChoiceCardTitle className="leading-tight wrap-anywhere">
                      {option.title}
                    </ChoiceCardTitle>
                    <ChoiceCardHint className="line-clamp-2 max-sm:hidden">
                      {option.short}
                    </ChoiceCardHint>
                  </span>
                  {selected && <ChoiceMark />}
                </ChoiceCard>
              )
            })}
          </ChoiceGrid>
          <FormNote>{info.hint}</FormNote>
        </FormSection>
      )}

      <FormSection title="Connection">
        <Field
          label="Name"
          htmlFor="store-name"
          hint={
            name && validStoreName(name) ? (
              <>
                Reference{" "}
                <MonoValue
                  value={storeReference({ store: name, ...info.sample })}
                  className="text-foreground"
                />
                {info.keyOptional &&
                  (info.sample.key
                    ? " (without #KEY, the whole secret)."
                    : " (select a field of a JSON value as #KEY).")}
              </>
            ) : (
              "Up to 40 lowercase letters, digits and dashes. Fixed once saved."
            )
          }
          trailing={editing && <span className="text-hint text-muted-foreground">Fixed</span>}
        >
          <Input
            id="store-name"
            required={!editing}
            autoCapitalize="none"
            autoCorrect="off"
            value={draft.name}
            disabled={editing}
            onChange={(event) => patch({ name: event.target.value.toLowerCase() })}
            placeholder={info.namePlaceholder}
            spellCheck={false}
            className="font-id text-body"
          />
        </Field>
        {draft.kind === "aws" && (
          <Field
            label="Region"
            htmlFor="store-region"
            hint="The AWS region that holds your secrets."
          >
            <Input
              id="store-region"
              required
              autoCapitalize="none"
              autoCorrect="off"
              value={draft.settings.region ?? ""}
              onChange={(event) => setting({ region: event.target.value.trim().toLowerCase() })}
              placeholder="us-east-1"
              spellCheck={false}
              className="font-id text-body"
            />
          </Field>
        )}
        {draft.kind === "azure" && (
          <>
            <FieldRow>
              <Field
                label="Vault name"
                htmlFor="store-vault-name"
                hint="3–24 letters, digits or dashes. Start with a letter."
              >
                <Input
                  id="store-vault-name"
                  required
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={draft.settings.vaultName ?? ""}
                  onChange={(event) => setting({ vaultName: event.target.value.trim() })}
                  placeholder="my-vault"
                  spellCheck={false}
                  className="font-id text-body"
                />
              </Field>
              <Field
                label="Tenant ID"
                htmlFor="store-tenant"
                hint="Entra ID → Overview → Tenant ID."
              >
                <Input
                  id="store-tenant"
                  required
                  value={draft.settings.tenantId ?? ""}
                  onChange={(event) => setting({ tenantId: event.target.value.trim() })}
                  spellCheck={false}
                  className="font-id text-body"
                />
              </Field>
            </FieldRow>
            <Field label="Cloud" htmlFor="store-cloud">
              <Segments
                id="store-cloud"
                label="Azure cloud"
                size="field"
                value={draft.settings.cloud ?? "public"}
                options={AZURE_CLOUDS.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
                onChange={(next) => setting({ cloud: next as SecretStoreSettings["cloud"] })}
              />
            </Field>
          </>
        )}
        <Field
          label={derived ? "Endpoint" : "Address"}
          htmlFor="store-address"
          hint={
            draft.kind === "azure"
              ? "Leave blank to use the vault endpoint for the selected cloud."
              : (info.addressHint ??
                (info.defaultAddress ? `Empty for ${info.defaultAddress}.` : undefined))
          }
          error={
            problem === "credential-over-http" &&
            "Protect the credential with HTTPS because this address would send it in the clear."
          }
        >
          <Input
            id="store-address"
            required={!derived && !info.defaultAddress}
            inputMode="url"
            autoCapitalize="none"
            autoCorrect="off"
            value={draft.address}
            onChange={(event) => patch({ address: event.target.value })}
            placeholder={info.placeholder}
            spellCheck={false}
            className="font-id text-body"
          />
        </Field>
        {vaultLike && (
          <>
            <FieldRow>
              <Field label="KV mount" htmlFor="store-mount" hint="The KV v2 engine path.">
                <Input
                  id="store-mount"
                  value={draft.settings.mount ?? ""}
                  onChange={(event) => setting({ mount: event.target.value })}
                  placeholder="secret"
                  spellCheck={false}
                  className="font-id text-body"
                />
              </Field>
              <Field label="Namespace" htmlFor="store-namespace" hint="Optional.">
                <Input
                  id="store-namespace"
                  value={draft.settings.namespace ?? ""}
                  onChange={(event) => setting({ namespace: event.target.value })}
                  spellCheck={false}
                  className="font-id text-body"
                />
              </Field>
            </FieldRow>
          </>
        )}
        {draft.kind === "infisical" && (
          <FieldRow>
            <Field label="Project ID" htmlFor="store-project" hint="Project settings → Project ID.">
              <Input
                id="store-project"
                required
                value={draft.settings.project ?? ""}
                onChange={(event) => setting({ project: event.target.value })}
                spellCheck={false}
                className="font-id text-body"
              />
            </Field>
            <Field label="Environment" htmlFor="store-environment" hint="Environment slug.">
              <Input
                id="store-environment"
                required
                autoCapitalize="none"
                autoCorrect="off"
                value={draft.settings.environment ?? ""}
                onChange={(event) => setting({ environment: event.target.value })}
                placeholder="prod"
                spellCheck={false}
                className="font-id text-body"
              />
            </Field>
          </FieldRow>
        )}
        {draft.kind !== "doppler" && !derived && (
          <Disclosure
            key={draft.kind}
            quiet
            summary="Custom certificate authority"
            open={Boolean(saved?.settings.caCert)}
          >
            <Field
              label="Certificate authority"
              htmlFor="store-ca"
              hint="Trust this PEM certificate alongside the system certificate authorities."
            >
              <Textarea
                id="store-ca"
                value={draft.settings.caCert ?? ""}
                onChange={(event) => setting({ caCert: event.target.value })}
                placeholder="-----BEGIN CERTIFICATE-----"
                spellCheck={false}
                rows={3}
                className="max-h-48 font-mono text-hint"
              />
            </Field>
          </Disclosure>
        )}
      </FormSection>

      <FormSection title="Sign-in">
        {vaultLike && (
          <Segments
            activation="manual"
            label="Sign in with"
            size="field"
            value={draft.settings.auth ?? "token"}
            options={[
              { value: "token", label: "Token" },
              { value: "approle", label: "AppRole" },
            ]}
            onChange={(next) =>
              // Signing in another way needs that way's credentials.
              onChange({
                ...draft,
                settings: { ...draft.settings, auth: next },
                credentials: next === saved?.settings.auth && editing ? undefined : {},
              })
            }
          />
        )}
        {vaultLike && draft.settings.auth === "approle" && (
          <Field label="AppRole mount" htmlFor="store-auth-mount">
            <Input
              id="store-auth-mount"
              value={draft.settings.authMount ?? ""}
              onChange={(event) => setting({ authMount: event.target.value })}
              placeholder="approle"
              spellCheck={false}
              className="font-id text-body"
            />
          </Field>
        )}
        {draft.credentials ? (
          <div className="flex flex-col gap-3">
            {fields.map((field) => (
              <Field
                key={field.name}
                label={field.label}
                htmlFor={`store-credential-${field.name}`}
                hint={field.optional ? "Optional." : undefined}
              >
                <Input
                  id={`store-credential-${field.name}`}
                  type={field.secret ? "password" : "text"}
                  autoComplete="off"
                  autoCapitalize="none"
                  autoCorrect="off"
                  required={!field.optional}
                  value={draft.credentials?.[field.name] ?? ""}
                  onChange={(event) =>
                    patch({
                      credentials: { ...draft.credentials, [field.name]: event.target.value },
                    })
                  }
                  placeholder={field.placeholder}
                  spellCheck={false}
                  className="font-id text-body"
                />
              </Field>
            ))}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <FormNote>
                Sealed with the dashboard&apos;s master key and never shown again.
              </FormNote>
              {saved && saved.settings.auth === draft.settings.auth && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => patch({ credentials: undefined })}
                >
                  Keep saved credentials
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FormNote>
              {sealed ? `Signs in with ${sealed}, sealed.` : "Saved credentials stay sealed."}
            </FormNote>
            <Button variant="outline" size="sm" onClick={() => patch({ credentials: {} })}>
              Replace
            </Button>
          </div>
        )}
      </FormSection>

      <FormSection title="Preview access">
        <OptionList>
          <OptionRow
            title="Pull request previews"
            hint="Previews run unmerged code. Allow access only if this store holds secrets dedicated to previews."
            checked={draft.allowPreviews}
            onCheckedChange={(allowPreviews) => patch({ allowPreviews })}
          />
        </OptionList>
      </FormSection>

      {saved && <StoreTest store={saved} kind={draft.kind} onTested={onTested} />}
    </div>
  )
}

/**
 * Test, on the saved connection: sign in, say who the store took it to be
 * and, given a path and key, read it — showing the version found, never the
 * value.
 */
function StoreTest({
  store,
  kind,
  onTested,
}: {
  store: SecretStore
  kind: SecretStoreKind
  onTested: () => void
}) {
  const [path, setPath] = useState("")
  const [key, setKey] = useState("")
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<SecretStoreTest>()
  const feedback = useRef<HTMLDivElement>(null)
  // A long response lands below the sheet's fixed footer on a phone.
  useEffect(() => {
    if (result) feedback.current?.scrollIntoView({ block: "nearest" })
  }, [result])
  const info = storeKind(kind)
  const run = async () => {
    setTesting(true)
    setResult(undefined)
    try {
      setResult(
        await post<SecretStoreTest>(`/deploy/secret-stores/${store.id}/test`, {
          path: path.trim(),
          key: key.trim(),
        }),
      )
      onTested()
    } catch (err) {
      setResult({ ok: false, message: err instanceof Error ? err.message : String(err) })
    } finally {
      setTesting(false)
    }
  }
  return (
    <FormSection title="Test saved connection">
      <FieldRow>
        {kind !== "doppler" && (
          <Field label={info.pathLabel} htmlFor="store-test-path" hint={info.pathHint}>
            <Input
              id="store-test-path"
              value={path}
              disabled={testing}
              autoCapitalize="none"
              autoCorrect="off"
              onChange={(event) => {
                setPath(event.target.value)
                setResult(undefined)
              }}
              placeholder={info.pathPlaceholder}
              spellCheck={false}
              className="font-id text-body"
            />
          </Field>
        )}
        <Field
          label="Key"
          htmlFor="store-test-key"
          className={kind === "doppler" ? "sm:col-span-2" : undefined}
          hint={
            info.keyOptional
              ? "Optional: a field of a JSON value. The value stays hidden."
              : "Optional. Test a specific key without showing its value."
          }
        >
          <Input
            id="store-test-key"
            value={key}
            disabled={testing}
            autoCapitalize="none"
            autoCorrect="off"
            onChange={(event) => {
              setKey(event.target.value)
              setResult(undefined)
            }}
            placeholder={info.keyOptional ? "whole secret" : "DATABASE_URL"}
            spellCheck={false}
            className="font-id text-body"
          />
        </Field>
      </FieldRow>
      <div className="flex items-start gap-3">
        <Button
          variant="outline"
          size="sm"
          pending={testing}
          onClick={run}
          aria-describedby="store-test-detail"
        >
          <Lightning className="size-3.5" />
          Test
        </Button>
        <div ref={feedback} className="min-w-0 space-y-1">
          <FormNote id="store-test-detail">
            Uses the saved address and credentials. Save changes before testing them.
          </FormNote>
          {result && (
            <FormNote
              role="status"
              tone={result.ok ? "success" : "warning"}
              className="animate-rise wrap-anywhere"
            >
              {result.message}
            </FormNote>
          )}
        </div>
      </div>
    </FormSection>
  )
}
