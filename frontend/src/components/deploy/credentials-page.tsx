"use client"

import { useRef, useState } from "react"
import { useMemoryDraft, useMemoryState } from "@/lib/view-state"
import { asListed, currentRow, editCurrent } from "@/lib/current-row"
import Link from "@/components/link"
import { INLINE_LINK } from "@/components/inline-link"
import {
  Box,
  CheckCircle,
  CodeBracket,
  CrossCircle,
  Eye,
  EyeOff,
  GitHubMark,
  Key,
  Lightning,
  Pencil,
  Plus,
  Rocket,
  Trash,
  type Icon,
} from "@/components/icons"
import { ApiError, del, get, post, put } from "@/lib/api"
import { calendarDate, plural, relativeTime } from "@/lib/format"
import { sshKeyShape, tokenProduct, type SshKeyShape } from "@/lib/secrets"
import { notify } from "@/lib/toast"
import { cn } from "@/lib/utils"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import type {
  DeploymentCredential,
  DeploymentCredentialKind,
  DeploymentFleet,
  DeploymentSummary,
  GitHubAppInstallation,
} from "@/lib/types"
import { Page, PageContext } from "@/components/page"
import { IdentityHeader } from "@/components/identity-header"
import { Fact, FactLine } from "@/components/fact-line"
import { Stale } from "@/components/stale"
import { EmptyNote, ErrorState, Notice } from "@/components/state"
import { Hold, Sweep } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Modal } from "@/components/modal"
import { SidePanel } from "@/components/side-panel"
import { TILE } from "@/components/tile"
import { Tag } from "@/components/tag"
import { useConfirm } from "@/components/confirm-dialog"
import {
  ChoiceCard,
  ChoiceField,
  ChoiceCardHint,
  ChoiceCardTitle,
  ChoiceGrid,
} from "@/components/choice-card"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow, GroupRule } from "@/components/choice-row"
import {
  Field,
  FieldCheck,
  FieldChecks,
  FieldRow,
  FormFact,
  FormFacts,
  FormNote,
  FormSection,
} from "@/components/form"
import { ProductGlyph, ProductLogo, hostProduct } from "@/components/product-logo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
  InputGroupToggle,
} from "@/components/ui/input-group"
import { Select, SelectItem } from "@/components/ui/select"
import { TextShimmer } from "@/components/ui/text-shimmer"
import { Textarea } from "@/components/ui/textarea"
import { VerbActions, VerbMenu, type Verb } from "@/components/verbs"
import {
  AccountFace,
  GitHubAppCallback,
  GitHubAppPanel,
  projectsUsing,
} from "@/components/deploy/github-app-card"
import { MENU_ROW, rowVerbs } from "@/components/deploy/vocabulary"
import { SourceBranch } from "@/components/git/glyphs"
import { ProjectMark } from "@/components/project-mark"
import { useGitHubApp } from "@/hooks/use-github"
import { useColumnWidth } from "@/hooks/use-column-width"

/**
 * Fleet-level secrets: the tokens and keys the server uses on behalf of every
 * project, rather than one held per project. A project references one of
 * these by id instead of carrying its own copy, so rotating a token happens
 * once here rather than once per project that used it.
 *
 * The identity line counts credentials and hosts and flags those never
 * used. The group rules count those in use, and each card names the
 * projects and the last use (§15 pass 2). The GitHub App has its own status
 * beside the list, or below it on a phone, with a way straight to setup.
 */

/**
 * `short` is the line on the sheet's compact cards, which hold two lines at a
 * phone's width; `hint` is the whole sentence the empty page has room for.
 */
const KIND_OPTIONS: {
  kind: DeploymentCredentialKind
  title: string
  short: string
  hint: string
}[] = [
  {
    kind: "git_bearer",
    title: "Git token",
    short: "Clone over HTTPS",
    hint: "Clone and pull over HTTPS with a personal access token.",
  },
  {
    kind: "git_ssh",
    title: "SSH key",
    short: "Clone over SSH",
    hint: "Clone and pull over SSH with a private key.",
  },
  {
    kind: "registry",
    title: "Registry login",
    short: "Pull images",
    hint: "Pull private images with a password or token.",
  },
  {
    kind: "provider_token",
    title: "Provider token",
    short: "Report status",
    hint: "Post statuses and preview comments to GitLab, Gitea or Forgejo.",
  },
]

const KIND_LABEL: Record<DeploymentCredentialKind, string> = {
  git_bearer: "Git token",
  git_ssh: "SSH key",
  registry: "Registry",
  provider_token: "Provider token",
  github_app: "GitHub App",
}

/**
 * The glyph a kind is chosen by. These are kinds, not products, so they stay
 * glyphs in the pickers — muted, and the chosen one in the brand (§14) — and
 * stand in on a credential's tile only where its host names no product.
 */
const KIND_GLYPH: Record<DeploymentCredentialKind, Icon> = {
  git_bearer: SourceBranch,
  git_ssh: Key,
  registry: Box,
  provider_token: CodeBracket,
  github_app: GitHubMark,
}

/**
 * What a credential is when its host names no product: any Git token or key
 * is git's, any registry login Docker's (the argument `imageProduct` makes
 * for an unknown image), and a provider token keeps its glyph.
 */
const KIND_PRODUCT: Partial<Record<DeploymentCredentialKind, string>> = {
  git_bearer: "git",
  git_ssh: "git",
  registry: "docker",
  github_app: "github",
}

/** The second half of a suggested name: `ghcr-registry`, `gitlab-ssh`. */
const KIND_WORD: Record<DeploymentCredentialKind, string> = {
  git_bearer: "token",
  git_ssh: "ssh",
  registry: "registry",
  provider_token: "api",
  github_app: "app",
}

const TARGET_HINT: Partial<Record<DeploymentCredentialKind, string>> = {
  registry: "Include the port if the registry uses one.",
  provider_token: "Match the host and port in the repository URL.",
}

const TARGET_PLACEHOLDER: Record<DeploymentCredentialKind, string> = {
  git_bearer: "github.com",
  git_ssh: "github.com",
  registry: "ghcr.io",
  provider_token: "gitlab.example.com",
  github_app: "github.com",
}

const SECRET_LABEL: Record<DeploymentCredentialKind, string> = {
  git_bearer: "Token",
  git_ssh: "Private key",
  registry: "Password or token",
  provider_token: "Token",
  github_app: "Token",
}

const SECRET_HINT: Record<DeploymentCredentialKind, string> = {
  git_bearer: "The token needs read access to the repositories.",
  git_ssh: "A private key in PEM form; the public half goes in the provider's deploy keys.",
  registry: "",
  provider_token:
    "GitLab: the api scope, Developer or above. Gitea and Forgejo: write:repository, and write:issue with read:user for preview comments.",
  github_app: "",
}

/** The server's rule for a credential's name (credentials_store.go). */
const NAME_RULE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** What a pasted key's first line says it is, in the words its format uses. */
const KEY_WORD: Record<Exclude<SshKeyShape, "public">, string> = {
  openssh: "OpenSSH private key",
  rsa: "RSA private key",
  ec: "EC private key",
  dsa: "DSA private key",
  pkcs8: "PKCS #8 private key",
}

type Draft = {
  id?: number
  kind: DeploymentCredentialKind
  name: string
  target: string
  username: string
  secret: string
}

function emptyDraft(kind: DeploymentCredentialKind): Draft {
  return { kind, name: "", target: "", username: "", secret: "" }
}

/**
 * The server wants a bare host and refuses anything else, but what an
 * operator has on the clipboard is usually a whole URL or an SSH remote.
 * Cutting the scheme, the user and the path off here means a paste works
 * rather than bouncing off "target must be a bare host".
 */
function bareHost(value: string) {
  const host = value
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .replace(/^[^@/]+@/, "")
    .split("/")[0]
  // `host:5000` is a registry with a port; `host:owner/repo` is an SSH remote.
  return host.replace(/:(?!\d+$).*$/, "")
}

function usageLabel(projects: number, reports: number) {
  if (projects > 0) return `used by ${plural(projects, "project")}`
  return reports > 0 ? `writes statuses for ${plural(reports, "project")}` : "not in use"
}

/** Projects whose commit statuses a provider token writes; none deploy through it. */
function reportsFor(credential: Pick<DeploymentCredential, "reportsForProjectIds">) {
  return credential.reportsForProjectIds?.length ?? 0
}

function lastUsedLabel(lastUsedAt: string | undefined) {
  return lastUsedAt ? `last used ${relativeTime(lastUsedAt)}` : "never used"
}

function credentialProduct(credential: Pick<DeploymentCredential, "kind" | "target">) {
  return hostProduct(credential.target) ?? KIND_PRODUCT[credential.kind]
}

// The words a host is named by that say nothing about whose it is.
const GENERIC_LABELS = new Set(["api", "www", "registry", "git", "hub", "index"])

/** A name for the credential being made, from its host and kind: `ghcr-registry`. */
function suggestedName(draft: Draft) {
  // A registry's port is not part of whose it is, and a name may not hold a colon.
  const labels = (bareHost(draft.target) || TARGET_PLACEHOLDER[draft.kind])
    .replace(/:\d+$/, "")
    .split(".")
  const stem = labels.find((label) => !GENERIC_LABELS.has(label)) ?? labels[0]
  return `${stem}-${KIND_WORD[draft.kind]}`
}

/**
 * The name that is saved: what was typed, or the suggestion the empty field
 * shows — so the grey name in the field is the one the press would save.
 */
function effectiveName(draft: Draft) {
  return draft.name.trim() || suggestedName(draft)
}

/**
 * A credential drawn as what it signs in to: the host's own product on
 * ProductLogo's tile, git's or Docker's where the host names none. An SSH key
 * carries a key in the tile's corner — the sessions list's browser-over-system
 * badge — so "SSH key on Codeberg" reads Codeberg first and key second. A
 * GitHub App credential is the account whose installation mints it, as that
 * account's face with GitHub's mark in the corner.
 *
 * A credential nothing reads is not dimmed: that is a reading, and its card
 * says it in words.
 */
function CredentialMark({
  credential,
  installation,
}: {
  credential: Pick<DeploymentCredential, "kind" | "target">
  installation?: GitHubAppInstallation
}) {
  const badge =
    credential.kind === "github_app" && installation ? (
      <ProductGlyph id="github" className="size-2.5" />
    ) : credential.kind === "git_ssh" ? (
      <Key className="size-2.5 text-muted-foreground" />
    ) : undefined
  return (
    <span className="relative flex shrink-0">
      {credential.kind === "github_app" && installation ? (
        <AccountFace account={installation.account} className={TILE.sm} />
      ) : (
        <ProductLogo
          id={credentialProduct(credential)}
          size="sm"
          fallback={KIND_GLYPH[credential.kind]}
        />
      )}
      {badge && (
        <span
          aria-hidden
          className="absolute -right-1 -bottom-1 flex size-4 items-center justify-center rounded-sm bg-[var(--panel-ground,var(--background))]"
        >
          {badge}
        </span>
      )}
    </span>
  )
}

/** The same mark bare, at a line's height, for a select option or a fact. */
function CredentialGlyph({
  credential,
}: {
  credential: Pick<DeploymentCredential, "kind" | "target">
}) {
  const product = credentialProduct(credential)
  if (product) return <ProductGlyph id={product} />
  const Glyph = KIND_GLYPH[credential.kind]
  return <Glyph aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
}

export function CredentialsPage() {
  const { can } = useAuth()
  const admin = can("system.admin")
  // The list is an administrator's read (the server answers anyone else with
  // a 403), so it is not asked for without the capability.
  const credentials = usePoll(
    (signal) => get<DeploymentCredential[]>("/deploy/credentials", undefined, signal),
    15000,
    [],
    { enabled: admin },
  )
  const githubApp = useGitHubApp()
  const denied =
    credentials.error instanceof ApiError && [401, 403].includes(credentials.error.status)
  const list = admin && !denied ? credentials.data : undefined
  // The projects behind a credential are drawn as themselves on its card, so
  // the fleet is read once — and only when some credential names one.
  const fleet = usePoll(
    (signal) => get<DeploymentFleet>("/deploy/", { view: "fleet" }, signal),
    60000,
    [],
    {
      enabled: Boolean(
        list?.some(
          (credential) =>
            credential.usedByProjectIds?.length || credential.reportsForProjectIds?.length,
        ),
      ),
    },
  )
  const projects = new Map(
    (fleet.data?.deployments ?? []).map((deployment) => [deployment.id, deployment]),
  )
  // The open form is kept in memory for the tab — memory, because the secret
  // is typed into it — so a look at the provider for the token does not
  // mean starting the credential again.
  const [draft, setDraft] = useMemoryDraft<Draft | undefined>("deploy.credentials.draft", undefined)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState("")
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState<DeploymentCredential>()
  const [probing, setProbing] = useState<number>()
  const { confirm, dialog } = useConfirm(credentials, credentials.data)
  // On a phone the kind goes under the name, which otherwise had the width the
  // kind and the verbs left it — none. Chosen once, so it is in the page once.
  const [column, width] = useColumnWidth("rem")
  const wide = width >= 35

  const installations = githubApp.data?.installations ?? []
  const installationOf = (credential: DeploymentCredential) =>
    installations.find((installation) => installation.credentialId === credential.id)

  const closeDraft = () => {
    setDraft(undefined)
    setFieldErrors({})
    setFormError("")
  }

  const open = (next: Draft) => {
    setFieldErrors({})
    setFormError("")
    setDraft(next)
  }

  // What the server will refuse without reading the secret. The button waits
  // for these rather than letting a press bounce off a 400.
  const incomplete =
    !draft ||
    !NAME_RULE.test(effectiveName(draft)) ||
    (!draft.id && !draft.secret.trim()) ||
    (draft.kind === "registry" && (!bareHost(draft.target) || !draft.username.trim()))

  const save = async () => {
    if (!draft || incomplete) return
    setSaving(true)
    setFieldErrors({})
    setFormError("")
    const body = {
      name: effectiveName(draft),
      ...(draft.id ? {} : { kind: draft.kind }),
      target: bareHost(draft.target) || undefined,
      username: draft.kind === "registry" ? draft.username.trim() || undefined : undefined,
      // An edit's blank secret means "keep the sealed one"; a create requires it.
      secret: draft.id ? draft.secret || undefined : draft.secret,
    }
    try {
      if (draft.id) {
        await put(`/deploy/credentials/${draft.id}`, body)
        notify.success("Credential saved")
      } else {
        await post("/deploy/credentials", body)
        notify.success("Credential added")
      }
      closeDraft()
      credentials.refresh()
    } catch (caught) {
      if (caught instanceof ApiError && caught.field) {
        setFieldErrors({ [caught.field]: caught.message })
      } else if (
        caught instanceof ApiError &&
        caught.status === 409 &&
        caught.code === "name_taken"
      ) {
        setFieldErrors({ name: "That name is already used." })
      } else if (caught instanceof ApiError && caught.status === 400) {
        // A shape refusal names what is wrong in its message, and belongs
        // under the form rather than in a toast that closes over it.
        setFormError(caught.message)
      } else {
        notify.error(draft.id ? "Could not save credential" : "Could not add credential", caught)
      }
    } finally {
      setSaving(false)
    }
  }

  const current = currentRow(credentials, (now) => now)
  const edit = (credential: DeploymentCredential) =>
    void editCurrent(current, credential, ({ id, kind, name, target, username = "" }) =>
      open({ id, kind, name, target, username, secret: "" }),
    )

  const remove = (row: DeploymentCredential) =>
    confirm((listed) => {
      const credential = asListed(listed, row)
      const projects = projectsUsing(credential)
      return {
        title: `Remove ${credential.name}`,
        confirmLabel: "Remove credential",
        subject: {
          mark: (
            <CredentialMark credential={credential} installation={installationOf(credential)} />
          ),
          name: credential.name,
          facts: (
            <>
              {credential.target && (
                <FormFact label="Host" mono>
                  {credential.target}
                </FormFact>
              )}
              <FormFact label="Kind">{KIND_LABEL[credential.kind]}</FormFact>
            </>
          ),
        },
        // The server stays the authority: the verb is not withheld while a
        // project reads through it, because its refusal names those projects and
        // the confirm dialog's own failure toast carries that message.
        description:
          projects > 0 ? (
            <p>
              It signs in for {plural(projects, "project")}. The server refuses to remove it while
              their sources point at it — move them to another credential first.
            </p>
          ) : reportsFor(credential) > 0 ? (
            <p>
              It writes commit statuses for {plural(reportsFor(credential), "project")}. They stop
              until another token for {credential.target} is saved; how they deploy does not change.
            </p>
          ) : (
            <p>Nothing deploys through it; removing it cannot change a running project.</p>
          ),
        action: async () => {
          await del(`/deploy/credentials/${credential.id}`)
        },
        onDone: () => credentials.refresh(),
      }
    })

  // Only an administrator reads the list, so every card is an administrator's.
  const verbsFor = (credential: DeploymentCredential): Verb[] => {
    const verbs: Verb[] = [
      {
        key: "test",
        label: "Test",
        icon: Lightning,
        inline: true,
        progressive: "Testing…",
        run: () => setTesting(credential),
      },
    ]
    // An App credential follows its installation; there is nothing on it to
    // edit, and the account that owns it is where it is changed.
    const installation = installationOf(credential)
    if (credential.kind === "github_app" && installation) {
      verbs.push({
        key: "installation",
        label: "Show its installation",
        icon: GitHubMark,
        run: () => window.open(installation.htmlUrl, "_blank", "noreferrer"),
      })
    } else if (credential.kind !== "github_app") {
      verbs.push({
        key: "edit",
        label: "Edit credential",
        icon: Pencil,
        run: () => edit(credential),
      })
    }
    if (can("destructive")) {
      verbs.push({
        key: "remove",
        label: "Remove credential",
        icon: Trash,
        danger: true,
        run: () => remove(credential),
      })
    }
    return verbs
  }

  const card = (credential: DeploymentCredential) => (
    <CredentialCard
      key={credential.id}
      credential={credential}
      installation={installationOf(credential)}
      projects={(credential.usedBy > 0
        ? (credential.usedByProjectIds ?? [])
        : (credential.reportsForProjectIds ?? [])
      ).flatMap((id) => projects.get(id) ?? [])}
      verbs={verbsFor(credential)}
      onEdit={credential.kind !== "github_app" ? () => edit(credential) : undefined}
      probing={probing === credential.id}
      wide={wide}
    />
  )

  // What a project's source reads through first; the rest under it.
  const groups = [
    {
      key: "in-use",
      label: "In use",
      rows: (list ?? []).filter((c) => c.usedBy > 0 || reportsFor(c) > 0),
    },
    {
      key: "idle",
      label: "Not in use",
      rows: (list ?? []).filter((c) => c.usedBy === 0 && reportsFor(c) === 0),
    },
  ].filter((group) => group.rows.length > 0)
  const hosts = new Set((list ?? []).map((credential) => credential.target).filter(Boolean))
  const neverUsed = list?.filter((credential) => !credential.lastUsedAt).length ?? 0
  const editing = draft?.id ? list?.find((credential) => credential.id === draft.id) : undefined

  return (
    <Page className="@container">
      <PageContext title="Credentials" />

      <IdentityHeader
        slot="panel-header"
        label="About credentials"
        title="Saved credentials"
        fallback={Key}
        oneLine
        loading={credentials.loading && !credentials.data}
        state={
          list?.length ? (
            <Status
              tone={neverUsed > 0 ? "warning" : "running"}
              label={neverUsed > 0 ? `${neverUsed} never used` : "All used"}
            />
          ) : (
            credentials.loading && !credentials.data
          )
        }
        facts={
          !credentials.loading || credentials.data ? (
            <>
              {!admin ? (
                <Fact>Read only</Fact>
              ) : credentials.error && !list ? (
                <Fact className="text-warning">Credentials unavailable</Fact>
              ) : list?.length ? (
                <>
                  <Fact>{plural(list.length, "credential")}</Fact>
                  {hosts.size > 0 && <Fact>{plural(hosts.size, "host")}</Fact>}
                </>
              ) : (
                <Fact>None saved</Fact>
              )}
              <Fact product="github" className="@5xl:hidden">
                <a href="#github-app" className={cn(INLINE_LINK, "hover:text-foreground")}>
                  GitHub App
                </a>
              </Fact>
            </>
          ) : undefined
        }
        command={
          admin && (
            <Button size="sm" onClick={() => open(emptyDraft("git_bearer"))}>
              <Plus className="size-3.5" />
              Add credential
            </Button>
          )
        }
      />
      <GitHubAppCallback refresh={githubApp.refresh} onChange={credentials.refresh} />

      <div className="grid min-w-0 items-start gap-6 @5xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] @5xl:gap-8">
        <div className="@container min-w-0" ref={column}>
          {list && (
            <Stale
              form="strip"
              subject="credentials"
              error={credentials.error}
              onRetry={credentials.refresh}
              className="mb-3"
            />
          )}
          {!admin ? (
            <EmptyNote>An administrator manages the saved credentials.</EmptyNote>
          ) : credentials.error && !list ? (
            <ErrorState
              what="the saved credentials"
              error={credentials.error}
              onRetry={credentials.refresh}
            />
          ) : credentials.loading && !list ? (
            <ChoiceListSkeleton rows={3} lines={2} band={2} />
          ) : (list?.length ?? 0) === 0 ? (
            // The empty list is the same picker the sheet opens on: the four
            // kinds, each pressed straight into its form.
            <ChoiceGrid
              columns={2}
              role="group"
              aria-label="Add a credential"
              className="animate-rise"
            >
              {KIND_OPTIONS.map((option, index) => (
                <ChoiceCard
                  key={option.kind}
                  verb={`Add ${option.title}`}
                  mark={KIND_GLYPH[option.kind]}
                  title={option.title}
                  description={option.hint}
                  index={index}
                  onClick={() => open(emptyDraft(option.kind))}
                />
              ))}
            </ChoiceGrid>
          ) : groups.length > 1 ? (
            <ul aria-label="Credentials" className="animate-rise space-y-5">
              {groups.map((group) => (
                <li key={group.key} className="flex min-w-0 flex-col gap-2">
                  <GroupRule label={group.label} count={group.rows.length} />
                  <ChoiceList aria-label={group.label}>{group.rows.map(card)}</ChoiceList>
                </li>
              ))}
            </ul>
          ) : (
            <ChoiceList aria-label="Credentials" className="animate-rise">
              {list?.map(card)}
            </ChoiceList>
          )}
        </div>
        {/* The number of cards above the App on a phone is unknown on first load. */}
        <Hold until={!credentials.loading || credentials.data !== undefined} />
        <GitHubAppPanel
          admin={admin}
          status={githubApp}
          credentials={list}
          onChange={credentials.refresh}
        />
      </div>

      <SidePanel
        open={Boolean(draft)}
        onOpenChange={(open) => !open && closeDraft()}
        title={
          draft?.id ? (
            <span className="min-w-0 wrap-anywhere">Edit {editing?.name ?? "credential"}</span>
          ) : (
            "Add credential"
          )
        }
        description="A deployment token, SSH key or registry login."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={closeDraft} disabled={saving}>
              Cancel
            </Button>
            <Button
              aria-label={draft?.id ? "Save credential" : "Add credential"}
              pending={saving}
              disabled={incomplete}
              onClick={save}
            >
              {draft?.id ? "Save" : "Add"}
            </Button>
          </>
        }
      >
        {draft && (
          <CredentialForm
            draft={draft}
            onChange={setDraft}
            onKind={(kind) => open({ ...emptyDraft(kind), name: draft.name })}
            saved={editing}
            installation={editing && installationOf(editing)}
            fieldErrors={fieldErrors}
            formError={formError}
            saving={saving}
          />
        )}
      </SidePanel>

      {/* A probe marks the credential used, so the card's "last used" is
          stale the moment the dialog closes unless the list re-reads. */}
      <TestCredentialDialog
        credential={testing}
        installation={testing && installationOf(testing)}
        onProbe={setProbing}
        onClose={() => {
          setTesting(undefined)
          credentials.refresh()
        }}
      />
      {dialog}
    </Page>
  )
}

/**
 * One saved credential, as a card that opens its editor: drawn as its host,
 * named, with where it signs in as the literal the server holds and how much
 * it is used after it — "never used" in amber, since a credential nobody uses
 * is one nobody would notice being used. The kind is a property of the card,
 * so it sits at the card's edge (§4) — under the name on a phone. The projects
 * reading through it are drawn as themselves before the kind, so "used by 2
 * projects" says which two: marks alone until the card has the width for
 * their names.
 *
 * On a phone the kind and last use share a line and the projects sit beside
 * their count on the next. A narrow touch screen keeps a full press for each
 * mark and the overflow menu, letting the count wrap if needed.
 *
 * An App credential gets the card without its control: there is nothing on it
 * to edit. Its kind still lines up with the others'.
 */
function CredentialCard({
  credential,
  installation,
  projects,
  verbs,
  onEdit,
  probing,
  wide,
}: {
  credential: DeploymentCredential
  installation?: GitHubAppInstallation
  projects: DeploymentSummary[]
  verbs: Verb[]
  onEdit?: () => void
  probing: boolean
  wide: boolean
}) {
  const where = [credential.target, credential.username].filter(Boolean).join(" · ")
  // The participle is the Test verb's own, declared once with it (§13).
  const testing = verbs.find((verb) => verb.key === "test")?.progressive
  const tag =
    probing && testing ? (
      <TextShimmer className="text-xs font-medium">{testing}</TextShimmer>
    ) : (
      <Tag>{KIND_LABEL[credential.kind]}</Tag>
    )
  const shown = projects.slice(0, 3)
  const phoneMarks = !wide && shown.length > 1
  const usage = usageLabel(projectsUsing(credential), reportsFor(credential))
  const lastUsed = (
    <span className={cn("shrink-0", !credential.lastUsedAt && "text-warning")}>
      {lastUsedLabel(credential.lastUsedAt)}
    </span>
  )
  const readers = shown.length > 0 && (
    <span
      className={cn(
        "flex min-w-0 items-center gap-2 text-hint text-muted-foreground @max-3xs/choice:max-w-full @max-3xs/choice:flex-wrap @max-3xs/choice:gap-y-2 pointer-coarse:min-h-6 pointer-coarse:gap-1",
        wide && "max-w-48 @4xl:max-w-72 @max-3xl:pointer-coarse:gap-0",
        phoneMarks && "@max-md:pointer-coarse:shrink-0 @max-md:pointer-coarse:gap-0",
      )}
    >
      {shown.map((project) => (
        <Link
          key={project.id}
          href={`/deploy/${project.id}`}
          title={project.name}
          aria-label={project.name}
          className="hit-area inline-flex min-w-0 items-center gap-1.5 rounded-sm focus-ring hover:text-foreground hover:underline pointer-coarse:min-w-11 pointer-coarse:justify-center @max-3xs/choice:pointer-coarse:min-h-[44px]"
        >
          <ProjectMark deployment={project} size="xs" />
          <span
            className={cn(
              "truncate",
              wide && "@max-3xl:sr-only",
              phoneMarks && "@max-md:pointer-coarse:sr-only",
            )}
          >
            {project.name}
          </span>
        </Link>
      ))}
      {projects.length > shown.length && (
        <VerbMenu
          phoneTitle={`Projects using ${credential.name}`}
          trigger={
            <Button
              size="xs"
              variant="ghost"
              className="numeric shrink-0 pointer-coarse:h-6 pointer-coarse:min-w-11"
              aria-label={`More projects using ${credential.name}`}
            >
              +{projects.length - shown.length}
            </Button>
          }
          verbs={projects.slice(shown.length).map((project) => ({
            key: String(project.id),
            label: project.name,
            icon: Rocket,
            href: `/deploy/${project.id}`,
            internal: true,
          }))}
        />
      )}
    </span>
  )
  return (
    <ChoiceRow
      leading={<CredentialMark credential={credential} installation={installation} />}
      title={
        <span className="font-id" title={credential.name}>
          {credential.name}
        </span>
      }
      verb={`Edit ${credential.name}`}
      onSelect={onEdit}
      disabled={!onEdit}
      busy={probing}
      description={
        <FactLine>
          {where ? (
            <Fact mono title={where} className="wrap-anywhere whitespace-normal">
              {where}
            </Fact>
          ) : (
            !wide && <Fact>No host</Fact>
          )}
          {wide && shown.length === 0 && <Fact>{usage}</Fact>}
          {wide && (
            <Fact>
              {/* The marks at the row's end name who uses it; the count beside
                  them would only take the line from the last use. */}
              {shown.length > 0 && <span className="sr-only">{usage} · </span>}
              {lastUsed}
            </Fact>
          )}
        </FactLine>
      }
      trailing={
        wide && (
          // On a narrow touch column the kind and marks share their width.
          // Four 44px targets beside the kind would squeeze out the host.
          <span className="contents @max-3xl:pointer-coarse:flex @max-3xl:pointer-coarse:flex-col-reverse @max-3xl:pointer-coarse:items-end @max-3xl:pointer-coarse:gap-1">
            {readers}
            {/* The widest kind's width, so down a list the kinds end on one
                edge and the projects before them on another. */}
            <span className="flex w-24 justify-end">{tag}</span>
          </span>
        )
      }
      actions={
        <VerbActions
          dim
          verbs={rowVerbs(verbs, wide)}
          menuLabel={`Actions for ${credential.name}`}
        />
      }
      className={MENU_ROW}
    >
      {!wide && (
        <div className="space-y-2 text-hint text-muted-foreground">
          <div className="flex items-center justify-between gap-2 @max-3xs/choice:flex-wrap @max-3xs/choice:gap-y-1">
            {tag}
            {lastUsed}
          </div>
          <div className="flex items-center justify-between gap-3 @max-3xs/choice:flex-col @max-3xs/choice:items-start @max-3xs/choice:gap-1 pointer-coarse:min-h-6">
            <span className={cn("shrink-0", phoneMarks && "@max-md:pointer-coarse:shrink")}>
              {usage}
            </span>
            {readers}
          </div>
        </div>
      )}
    </ChoiceRow>
  )
}

/**
 * The add and edit form. Editing opens on the credential itself — its mark,
 * its name and what is known about it — because the kind is fixed once
 * created; adding opens on the four kinds as cards. Then the name, then where
 * it signs in and the secret, each a section (§7's sheet anatomy).
 *
 * Every field reads what is typed into it: the host draws the product it
 * names, a token its issuer from its prefix, a key its format from its first
 * line — so a GitLab token pasted for github.com, or the public half of a key
 * pair, is caught before it is sealed and never shown again.
 */
function CredentialForm({
  draft,
  onChange,
  onKind,
  saved,
  installation,
  fieldErrors,
  formError,
  saving,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  onKind: (kind: DeploymentCredentialKind) => void
  saved?: DeploymentCredential
  installation?: GitHubAppInstallation
  fieldErrors: Record<string, string>
  formError: string
  saving: boolean
}) {
  const host = bareHost(draft.target)
  const hostMark = hostProduct(host)
  const HostGlyph = KIND_GLYPH[draft.kind]
  const name = effectiveName(draft)
  const projects = saved ? projectsUsing(saved) : 0
  const reports = saved ? reportsFor(saved) : 0

  const hostField = (
    <Field
      label="Host"
      htmlFor="credential-target"
      trailing={
        draft.kind === "registry" && (
          <span className="text-hint text-muted-foreground">Required</span>
        )
      }
      // A long pasted URL took the entire field when the preview shared its line.
      hint={
        host && host !== draft.target.trim() ? (
          <span className="wrap-anywhere">
            saves as <span className="font-id text-foreground">{host}</span>
          </span>
        ) : (
          TARGET_HINT[draft.kind]
        )
      }
      error={fieldErrors.target}
    >
      <InputGroup>
        {/* The product the host names, drawn as it is typed — the way
            an API key's name field draws the service it will be for. */}
        <InputGroupAddon>
          {hostMark ? <ProductGlyph id={hostMark} /> : <HostGlyph aria-hidden />}
        </InputGroupAddon>
        <InputGroupInput
          id="credential-target"
          aria-required={draft.kind === "registry"}
          value={draft.target}
          onChange={(event) => onChange({ ...draft, target: event.target.value })}
          placeholder={TARGET_PLACEHOLDER[draft.kind]}
          className="font-id"
          autoComplete="off"
          spellCheck={false}
        />
      </InputGroup>
    </Field>
  )

  return (
    <div className="space-y-6" aria-busy={saving}>
      {saved ? (
        <div className="flex min-w-0 items-start gap-3">
          <CredentialMark credential={saved} installation={installation} />
          <div className="min-w-0 space-y-1">
            <p className="truncate font-id text-body font-medium">{saved.name}</p>
            <FormFacts>
              <FormFact label="Kind">
                <span className="inline-flex items-center gap-1 align-[-2px]">
                  <KindGlyph kind={saved.kind} />
                  {KIND_LABEL[saved.kind]}
                </span>
              </FormFact>
              {saved.target && (
                <FormFact label="Host" mono>
                  <span className="inline-flex items-center gap-1 align-[-2px]">
                    <CredentialGlyph credential={saved} />
                    {saved.target}
                  </span>
                </FormFact>
              )}
              <FormFact label={reports > 0 ? "Statuses for" : "Used by"}>
                {reports || projects ? plural(reports || projects, "project") : "nothing"}
              </FormFact>
              <FormFact label="Last used">
                {saved.lastUsedAt ? relativeTime(saved.lastUsedAt) : "never"}
              </FormFact>
              <FormFact label="Added">{calendarDate(saved.createdAt)}</FormFact>
            </FormFacts>
          </div>
        </div>
      ) : draft.id ? (
        // A draft kept from an earlier visit, before the list is back: the
        // kind is the draft's own.
        <FormFacts>
          <FormFact label="Kind">
            <span className="inline-flex items-center gap-1 align-[-2px]">
              <KindGlyph kind={draft.kind} />
              {KIND_LABEL[draft.kind]}
            </span>
          </FormFact>
        </FormFacts>
      ) : (
        <ChoiceField label="Kind">
          <ChoiceGrid columns={2} className="auto-rows-fr grid-cols-2 gap-2">
            {KIND_OPTIONS.map((option) => {
              const Glyph = KIND_GLYPH[option.kind]
              const selected = draft.kind === option.kind
              return (
                <ChoiceCard
                  key={option.kind}
                  selected={selected}
                  className="h-full min-h-0 flex-row items-start gap-2.5 px-3 py-2.5"
                  onClick={() => {
                    if (!selected) onKind(option.kind)
                  }}
                >
                  <Glyph
                    aria-hidden
                    className={cn(
                      "mt-px size-4 shrink-0",
                      selected ? "text-brand" : "text-muted-foreground",
                    )}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <ChoiceCardTitle>{option.title}</ChoiceCardTitle>
                    <ChoiceCardHint className="line-clamp-2">{option.short}</ChoiceCardHint>
                  </span>
                </ChoiceCard>
              )
            })}
          </ChoiceGrid>
        </ChoiceField>
      )}

      <FormSection title="Connection">
        <Field
          label="Name"
          htmlFor="credential-name"
          hint={
            !draft.name.trim() && NAME_RULE.test(name) ? (
              "Leave blank to use the suggested name."
            ) : (
              <FieldChecks>
                <FieldCheck met={/^[A-Za-z0-9]/.test(name)}>
                  starts with a letter or digit
                </FieldCheck>
                <FieldCheck met={/^[A-Za-z0-9._-]*$/.test(name)}>
                  letters, digits . - _ only
                </FieldCheck>
                <FieldCheck met={name.length <= 64}>64 at most</FieldCheck>
              </FieldChecks>
            )
          }
          error={fieldErrors.name}
        >
          <Input
            id="credential-name"
            className="font-id"
            value={draft.name}
            onChange={(event) => onChange({ ...draft, name: event.target.value })}
            placeholder={suggestedName(draft)}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        {draft.kind === "registry" ? (
          <FieldRow>
            {hostField}
            <Field
              label="Username"
              htmlFor="credential-username"
              trailing={<span className="text-hint text-muted-foreground">Required</span>}
              error={fieldErrors.username}
            >
              <Input
                id="credential-username"
                aria-required
                className="font-id"
                value={draft.username}
                onChange={(event) => onChange({ ...draft, username: event.target.value })}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </FieldRow>
        ) : (
          hostField
        )}
      </FormSection>

      <FormSection title="Secret">
        <CredentialSecretField
          draft={draft}
          onChange={onChange}
          host={host}
          error={fieldErrors.secret}
          projects={projects}
        />
        <FormNote>Encrypted on this server. You can’t view it after saving.</FormNote>
      </FormSection>

      {formError && (
        <FormNote tone="danger" role="alert" className="wrap-anywhere">
          {formError}
        </FormNote>
      )}
    </div>
  )
}

function KindGlyph({ kind }: { kind: DeploymentCredentialKind }) {
  const Glyph = KIND_GLYPH[kind]
  return <Glyph aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
}

/**
 * The secret, and what it says about itself. A token names its issuer by its
 * prefix, so the field draws it and warns when the issuer is not the host's;
 * a key names its format on its first line, so the field names it and warns
 * on the public half. A key can also be read from its file.
 */
function CredentialSecretField({
  draft,
  onChange,
  host,
  error,
  projects,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  host: string
  error?: string
  projects: number
}) {
  const [shown, setShown] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const label = SECRET_LABEL[draft.kind]
  const hint = draft.id ? "Leave empty to keep the stored secret." : SECRET_HINT[draft.kind]
  const hostMark = hostProduct(host)
  const token = draft.kind === "git_ssh" ? undefined : tokenProduct(draft.secret)
  const shape = draft.kind === "git_ssh" ? sshKeyShape(draft.secret) : undefined
  const set = (secret: string) => onChange({ ...draft, secret })

  return (
    <>
      {draft.kind === "git_ssh" ? (
        <Field
          label={label}
          htmlFor="credential-secret"
          info={draft.id ? SECRET_HINT[draft.kind] : undefined}
          hint={hint}
          error={error}
          trailing={
            <>
              {shape && shape !== "public" && <FieldCheck met>{KEY_WORD[shape]}</FieldCheck>}
              <Button size="xs" variant="outline" onClick={() => file.current?.click()}>
                Choose file
              </Button>
              <input
                ref={file}
                type="file"
                className="hidden"
                onChange={(event) => {
                  const chosen = event.target.files?.[0]
                  event.target.value = ""
                  if (!chosen) return
                  // The server refuses a key over 64 KiB, and a file that size
                  // picked by mistake is megabytes of text in the field.
                  if (chosen.size > 64 * 1024) {
                    notify.error("That file is too large to be a private key")
                    return
                  }
                  chosen
                    .text()
                    .then(set, (caught) => notify.error("Could not read the key file", caught))
                }}
              />
            </>
          }
        >
          <Textarea
            id="credential-secret"
            aria-required={!draft.id}
            value={draft.secret}
            onChange={(event) => set(event.target.value)}
            placeholder={draft.id ? "New private key" : "Paste a PEM private key"}
            className="max-h-80 min-h-40 font-mono sm:text-xs"
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
      ) : (
        <Field
          label={label}
          htmlFor="credential-secret"
          info={draft.id ? SECRET_HINT[draft.kind] : undefined}
          hint={hint}
          error={error}
        >
          <InputGroup>
            <InputGroupInput
              id="credential-secret"
              aria-required={!draft.id}
              type={shown ? "text" : "password"}
              value={draft.secret}
              onChange={(event) => set(event.target.value)}
              autoComplete="new-password"
              spellCheck={false}
              className={cn(shown && "font-id")}
            />
            {token && (
              <InputGroupAddon align="inline-end">
                <InputGroupText>
                  <ProductGlyph id={token.product} />
                  <span className="max-sm:sr-only">{token.word}</span>
                </InputGroupText>
              </InputGroupAddon>
            )}
            <InputGroupAddon align="inline-end" className="gap-0 p-0">
              <InputGroupToggle
                icon={shown ? EyeOff : Eye}
                label="Show"
                aria-label={`Show ${label.toLowerCase()}`}
                pressed={shown}
                onPressedChange={setShown}
              />
            </InputGroupAddon>
          </InputGroup>
        </Field>
      )}
      {token && hostMark && token.product !== hostMark && (
        <FormNote tone="warning" role="status" className="wrap-anywhere">
          This looks like a {token.word}, but the host is {host}.
        </FormNote>
      )}
      {shape === "public" && (
        <FormNote tone="warning" role="status">
          That is the public half. Paste the private key here.
        </FormNote>
      )}
      {draft.id && draft.secret && projects > 0 && (
        <FormNote tone="warning">
          {projects === 1
            ? "1 project will use the new secret on its next run."
            : `${projects} projects will use the new secret on their next run.`}
        </FormNote>
      )}
    </>
  )
}

/**
 * The live probe. Every kind needs something concrete to try — a repository
 * to list, an image to resolve — because the server refuses a bare "does this
 * token work" with nothing to point it at, and a dialog that let the field
 * stay empty was a dialog whose Test button only ever produced an error.
 *
 * What was tried last is remembered per credential for the tab, so a retest
 * after fixing the token is one press. While the server works, a bar sweeps
 * across the top (§11: working, and cannot say how far); an answer the reader
 * has to act on is a notice, and a success is a line.
 */
function TestCredentialDialog({
  credential,
  installation,
  onProbe,
  onClose,
}: {
  credential?: DeploymentCredential
  installation?: GitHubAppInstallation
  /** Which credential a probe is out for, so its card can say so. */
  onProbe: (id: number | undefined) => void
  onClose: () => void
}) {
  const [subject, setSubject] = useMemoryState(`deploy.credentials.test.${credential?.id ?? 0}`, "")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [result, setResult] = useState<{ ok: boolean; message: string; at: string }>()

  // Reset on the way out rather than in an effect keyed on `credential`: the
  // dialog's own overlay blocks the row underneath, so the credential being
  // tested can only change between one close and the next open, never while
  // it is open — closing is the one moment a fresh attempt is guaranteed.
  const close = () => {
    onClose()
    setError("")
    setResult(undefined)
  }

  const registry = credential?.kind === "registry"
  const target = credential?.target

  const run = async () => {
    // Enter reaches here too, and the button's `pending` stops only a press.
    if (!credential || !subject.trim() || busy) return
    setBusy(true)
    onProbe(credential.id)
    setError("")
    setResult(undefined)
    try {
      const response = await post<{ ok: boolean; message: string }>(
        `/deploy/credentials/${credential.id}/test`,
        { repository: subject.trim() },
      )
      setResult({ ...response, at: new Date().toISOString() })
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 400) {
        setError(caught.message)
      } else {
        notify.error("Could not run the test", caught)
      }
    } finally {
      setBusy(false)
      onProbe(undefined)
    }
  }

  return (
    <Modal
      open={Boolean(credential)}
      onOpenChange={(open) => !busy && !open && close()}
      title={<span className="min-w-0 wrap-anywhere">Test {credential?.name ?? "credential"}</span>}
      description="Send a live check using this credential right now."
      size="sm"
      bodyClassName="scroll-fade relative p-4"
      footer={
        <>
          <Button variant="outline" onClick={close} disabled={busy}>
            Close
          </Button>
          <Button onClick={() => void run()} pending={busy} disabled={!subject.trim()}>
            Test
          </Button>
        </>
      }
    >
      {busy && <Sweep className="absolute inset-x-0 top-0 h-0.5" />}
      {credential && (
        <div className="space-y-4 wrap-anywhere">
          <div className="flex min-w-0 items-center gap-3">
            <CredentialMark credential={credential} installation={installation} />
            <FormFacts>
              {target && (
                <FormFact label="Host" mono>
                  {target}
                </FormFact>
              )}
              <FormFact label="Kind">{KIND_LABEL[credential.kind]}</FormFact>
              {credential.username && (
                <FormFact label="Username" mono>
                  {credential.username}
                </FormFact>
              )}
            </FormFacts>
          </div>
          <Field
            label={registry ? "Image" : "Repository"}
            htmlFor="credential-test-subject"
            hint={
              registry
                ? `An image on ${target} to resolve with this login.`
                : target
                  ? `owner/name on ${target}, or a full Git URL.`
                  : "A full Git URL — this credential has no saved host."
            }
            error={error}
          >
            <Input
              id="credential-test-subject"
              aria-required
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void run()
              }}
              placeholder={
                registry
                  ? `${target}/owner/app:latest`
                  : target
                    ? "owner/name"
                    : "https://git.example.org/owner/app.git"
              }
              className="font-id"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
          {result && (
            <div role="status" className="animate-rise">
              {result.ok ? (
                <div className="space-y-1">
                  <Status
                    tone="running"
                    icon={CheckCircle}
                    label={result.message}
                    className="items-start whitespace-normal [&>svg]:mt-px"
                  />
                  <p className="pl-5 text-hint text-muted-foreground">
                    tested {relativeTime(result.at)}
                  </p>
                </div>
              ) : (
                <Notice tone="danger" icon={CrossCircle} title="The server could not use it">
                  {result.message}
                </Notice>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  )
}

/**
 * The credential picker a source form hands its `credentialId` through —
 * shared here so the new-project Git/image steps and a project's own Source
 * settings draw the same control rather than three copies of it.
 *
 * Each option is drawn the way its card is on Credentials — the host's mark
 * before the name — with the host and kind below it, outside the part
 * the trigger repeats, so the closed control still reads the bare name. When
 * nothing of the right kind is saved, the line under it says so and where to
 * add one.
 */
export function CredentialSelect({
  id,
  kind,
  value,
  onChange,
  disabled,
}: {
  id?: string
  /** Which kinds are offered: a repository credential, or a registry login. */
  kind: "git" | "registry"
  value: number | undefined
  onChange: (value: number | undefined) => void
  disabled?: boolean
}) {
  // Fetched once per mount rather than polled: this is a form control, not a
  // reading, and a stale list for a few minutes costs nothing a reopen won't fix.
  const credentials = usePoll(
    (signal) => get<DeploymentCredential[]>("/deploy/credentials", undefined, signal),
    0,
  )
  const options = (credentials.data ?? []).filter((credential) =>
    kind === "git"
      ? credential.kind === "git_bearer" || credential.kind === "git_ssh"
      : credential.kind === "registry",
  )
  // A saved credential the list does not hold — deleted since, or of the
  // other kind — matches no item, and the trigger was drawn empty.
  const missing = Boolean(
    credentials.data && value && !options.some((credential) => credential.id === value),
  )
  const link =
    "inline-flex min-h-6 items-center rounded-sm text-hint text-muted-foreground underline underline-offset-2 focus-ring hover:text-foreground pointer-coarse:min-h-[44px]"
  return (
    <div className="space-y-1.5">
      <Select
        value={value ? String(value) : "none"}
        onValueChange={(next) => onChange(next === "none" ? undefined : Number(next))}
        disabled={disabled}
        id={id}
        className="w-full"
        displayValue={missing ? `Credential #${value} · not found` : undefined}
      >
        <SelectItem value="none">Server default</SelectItem>
        {options.map((credential) => (
          <SelectItem
            key={credential.id}
            value={String(credential.id)}
            hint={[credential.target, KIND_LABEL[credential.kind]].filter(Boolean).join(" · ")}
          >
            <CredentialGlyph credential={credential} />
            {credential.name}
          </SelectItem>
        ))}
      </Select>
      {credentials.data && options.length === 0 ? (
        <p className="text-hint text-muted-foreground">
          No saved {kind === "git" ? "Git credentials" : "registry logins"} —{" "}
          <Link href="/deploy/credentials" className={link}>
            Add one
          </Link>
        </p>
      ) : (
        <Link href="/deploy/credentials" className={link}>
          Manage credentials…
        </Link>
      )}
    </div>
  )
}
