"use client"

import { useEffect, useState } from "react"
import Link from "@/components/link"
import { INLINE_LINK } from "@/components/inline-link"
import { CheckCircle, Copy, External, GitHubMark, Plus, Trash, Warning } from "@/components/icons"
import { del, errorMessage, post } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { calendarDate, plural } from "@/lib/format"
import { notify } from "@/lib/toast"
import { githubAppStage, useGitHubApp, type GitHubAppStage } from "@/hooks/use-github"
import type {
  DeploymentCredential,
  GitHubAppInstallation,
  GitHubAppManifestStart,
  GitHubAppStatus,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { Field, FormFact } from "@/components/form"
import { CopyValue } from "@/components/copy"
import { ProductLogo } from "@/components/product-logo"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { TILE } from "@/components/tile"
import { ErrorState, Notice } from "@/components/state"
import { Stale } from "@/components/stale"
import { LoadingRows } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { ForgeFace } from "@/components/git/marks"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { useConfirm } from "@/components/confirm-dialog"
import { VerbActions, type Verb } from "@/components/verbs"
import { Segment } from "@/components/deploy/run-pipeline"
import { StepMark } from "@/components/deploy/vocabulary"
import { Detail, DetailList } from "@/components/detail-list"
import { Row, RowList } from "@/components/row-list"

/**
 * The dashboard's own identity on GitHub. Created once through GitHub's
 * manifest flow — the page posts a form to GitHub from the operator's
 * browser, GitHub creates the App and sends the browser back — and installed
 * on whichever accounts own the repositories that deploy here.
 *
 * Once it exists, three manual steps disappear: no webhook and secret per
 * repository, no personal token for private clones and statuses, and the
 * preview address arrives on the pull request itself.
 *
 * The header gives its state. The path below the facts leads to installation,
 * then gives way to the accounts and their project counts.
 */
/** Posts the manifest to GitHub the way GitHub requires: a form, from the browser. */
function submitManifest(start: GitHubAppManifestStart) {
  const form = document.createElement("form")
  form.method = "post"
  form.action = start.action
  const field = document.createElement("input")
  field.type = "hidden"
  field.name = "manifest"
  field.value = JSON.stringify(start.manifest)
  form.appendChild(field)
  document.body.appendChild(form)
  form.submit()
}

type CallbackOutcome = { tone: "success" | "warning"; text: string }

/**
 * GitHub sends the browser back to this page with a one-time code and the
 * state the dashboard issued. Both come off the address before anything
 * else happens, so a reload or a shared link cannot replay them, and the
 * exchange is finished under the page's own session — the redirect itself is
 * a cross-site navigation, on which the browser withholds the session cookie.
 */
function takeCallback(): { code: string; state: string } | undefined {
  if (typeof window === "undefined") return undefined
  const query = new URLSearchParams(window.location.search)
  const code = query.get("code")
  const state = query.get("state")
  if (!code || !state) return undefined
  query.delete("code")
  query.delete("state")
  const rest = query.toString()
  window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""))
  return { code, state }
}

/** The redirect's answer belongs above the list, even when setup is below it. */
export function GitHubAppCallback({
  refresh,
  onChange,
}: {
  refresh: () => void
  onChange: () => void
}) {
  const [outcome, setOutcome] = useState<CallbackOutcome>()

  // The first pass takes both parameters off the address. StrictMode's
  // second mount has nothing to exchange.
  useEffect(() => {
    const pending = takeCallback()
    if (!pending) return
    post<{ slug: string }>("/deploy/github-app/callback", pending)
      .then((app) => {
        setOutcome({ tone: "success", text: `${app.slug} is connected.` })
        refresh()
        onChange()
      })
      .catch((error) => {
        setOutcome({
          tone: "warning",
          text: `GitHub created the App, but the dashboard could not connect it. ${errorMessage(error)}`,
        })
      })
  }, [refresh, onChange])

  if (!outcome) return null
  const success = outcome.tone === "success"
  return (
    <Notice
      live={success ? "status" : "alert"}
      tone={outcome.tone}
      icon={success ? CheckCircle : Warning}
      title={success ? "Connected" : "Not connected"}
      className="wrap-anywhere"
    >
      {outcome.text}{" "}
      {success && (
        <a href="#github-app" className={cn(INLINE_LINK, "hover:text-foreground")}>
          Install it on the account that owns your repositories.
        </a>
      )}
    </Notice>
  )
}

/**
 * How many projects read their source through a credential. `usedBy` counts
 * environments, so a project deploying two of them through one token is one
 * project; the ids say which, where the server sent them.
 */
export function projectsUsing(credential: DeploymentCredential) {
  return credential.usedByProjectIds?.length ?? credential.usedBy
}

/** The credential an installation mints its clone tokens through. */
function credentialOf(
  installation: GitHubAppInstallation,
  credentials: DeploymentCredential[] | undefined,
) {
  return credentials?.find((credential) => credential.id === installation.credentialId)
}

/**
 * A GitHub account, drawn as its own picture on a square — the face
 * `/deploy/new` draws the same account with (`ForgeFace`), because a filled
 * circle holding a letter is the pill §4 deleted. Until the picture arrives,
 * and wherever it cannot (a network that does not reach GitHub, the mocked
 * API), the account's initials stand in the hue its name is given everywhere
 * else, so `acme` keeps one colour on the Git tab, in its row here, on the
 * credential it mints and in the repository chooser.
 */
export function AccountFace({ account, className }: { account: string; className?: string }) {
  return (
    <span className={cn("relative flex shrink-0 overflow-hidden", className)}>
      <ForgeFace
        login={account}
        provider="github"
        size="sm"
        className="size-full rounded-inherit"
      />
    </span>
  )
}

/**
 * What the App is and who installed it, in words: the App and its owner, the
 * address GitHub delivers to, what travels each way, then one row per account
 * that installed it with how many projects deploy through it. Before an
 * account installs it, a line says which account to choose.
 */
function AppFacts({
  stage,
  data,
  credentials,
}: {
  stage: GitHubAppStage
  data: GitHubAppStatus
  credentials?: DeploymentCredential[]
}) {
  const app = data.app
  return (
    <div className="space-y-3">
      <DetailList size="body" stackOnNarrow>
        {app && (
          <Detail label="App" className="wrap-anywhere">
            <a
              href={app.htmlUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex max-w-full items-center gap-1 rounded-sm font-medium focus-ring hover:underline"
            >
              <span className="truncate @max-3xs/details:wrap-anywhere @max-3xs/details:whitespace-normal">
                {app.name}
              </span>
              <External className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            </a>
            {/* A creation date is a date, not an age: "53d 23h ago" asked the
                reader to do the subtraction back to the day it was. */}
            <span className="block text-hint text-muted-foreground">
              Owned by {app.owner || "you"} · created {calendarDate(app.createdAt)}
            </span>
          </Detail>
        )}
        {data.webhookUrl && (
          <Detail label="Webhook">
            <CopyValue
              value={data.webhookUrl}
              label="Copy webhook address"
              wrap="anywhere"
              className="[&_code]:font-id"
            />
          </Detail>
        )}
        <Detail label="Carries">
          push, pull request and clone in · commit status and preview comment out
        </Detail>
      </DetailList>
      {data.installations.length > 0 && (
        <RowList reflow aria-label="GitHub App installations">
          {data.installations.map((installation) => (
            <InstallationRow
              key={installation.id}
              installation={installation}
              credential={credentialOf(installation, credentials)}
            />
          ))}
        </RowList>
      )}
      {stage === "install" && !data.error && (
        <p className="text-hint text-muted-foreground">
          Choose the account and repositories on GitHub.
        </p>
      )}
    </div>
  )
}

/** One account that installed the App, and how many projects deploy through it. */
function InstallationRow({
  installation,
  credential,
}: {
  installation: GitHubAppInstallation
  credential?: DeploymentCredential
}) {
  const projects = credential ? projectsUsing(credential) : 0
  return (
    <Row
      leading={<AccountFace account={installation.account} className={TILE.sm} />}
      title={
        <a
          href={installation.htmlUrl}
          target="_blank"
          rel="noreferrer"
          className="hit-area rounded-sm font-id focus-ring hover:underline"
        >
          {installation.account}
        </a>
      }
      subtitle={`${installation.accountType.toLowerCase()} · ${
        installation.repositorySelection === "all" ? "all repositories" : "selected repositories"
      }`}
      trailing={
        credential && (
          <span className="numeric text-hint whitespace-nowrap text-muted-foreground">
            {plural(projects, "project")}
          </span>
        )
      }
    />
  )
}

type PathState = "passed" | "warning" | "current" | "pending"

const PATH_WORD: Record<PathState, string> = {
  passed: "Done",
  warning: "Waiting on you",
  current: "Next",
  pending: "Not yet",
}

/**
 * The three steps from nothing to deploying, drawn the way the release path
 * and the dashboard's own restarts draw a run of stages: a segment of rule per
 * step, coloured by where the App is, its name under it. The step that waits
 * on GitHub's install screen is amber — the header says "Connected, not
 * installed" in the same colour — and the one that is simply next is the
 * brand's location mark.
 *
 * It replaced numbered filled circles, which is the pill §4 deleted and §16
 * names for exactly this shape.
 */
function SetupPath({ stage }: { stage: "create" | "install" }) {
  const steps = [
    { key: "create", label: "Create" },
    { key: "install", label: "Install" },
    { key: "import", label: "Import" },
  ]
  const at = steps.findIndex((step) => step.key === stage)
  return (
    <ol aria-label="GitHub App setup" className="grid min-w-0 grid-cols-3 gap-x-3">
      {steps.map((step, index) => {
        const state: PathState =
          index < at
            ? "passed"
            : index > at
              ? "pending"
              : stage === "install"
                ? "warning"
                : "current"
        return (
          <li
            key={step.key}
            aria-current={state === "current" || state === "warning" ? "step" : undefined}
            className="flex min-w-0 flex-col gap-2"
          >
            {state === "current" ? (
              <span className="relative block h-1.5 w-full rounded-full bg-brand" />
            ) : (
              <Segment state={state} />
            )}
            <span className="flex min-w-0 items-start gap-1.5">
              {state === "current" ? (
                <span
                  aria-hidden
                  className="mt-px flex size-3.5 shrink-0 items-center justify-center"
                >
                  {/* eslint-disable-next-line retired-apis/retired -- the step being done, in the brand hue a step list draws: not a state */}
                  <span className="size-1.5 rounded-full bg-brand" />
                </span>
              ) : (
                <StepMark state={state} className="mt-px" />
              )}
              <span
                className={cn(
                  "min-w-0 text-xs leading-snug font-medium",
                  state === "pending" && "text-muted-foreground",
                  state === "warning" && "text-warning",
                )}
              >
                {step.label}
              </span>
              <span className="sr-only">{PATH_WORD[state]}</span>
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function GitHubAppPanel({
  admin,
  status,
  credentials,
  onChange,
}: {
  admin: boolean
  /** The page polls the App once and shares the reading with its credential marks. */
  status: ReturnType<typeof useGitHubApp>
  /**
   * The page's saved credentials: an installation's own credential says how
   * many projects deploy through that account, which is what its line draws.
   */
  credentials?: DeploymentCredential[]
  /** Disconnecting removes the App's own credentials; the list beside it re-reads. */
  onChange?: () => void
}) {
  const [organization, setOrganization] = useState("")
  const [starting, setStarting] = useState(false)
  const { confirm, dialog } = useConfirm()

  const create = async () => {
    setStarting(true)
    try {
      const start = await post<GitHubAppManifestStart>("/deploy/github-app/manifest", {
        organization: organization.trim() || undefined,
      })
      submitManifest(start)
    } catch (error) {
      notify.error("Could not start the GitHub App setup", error)
      setStarting(false)
    }
  }

  const disconnect = () =>
    confirm({
      title: "Disconnect the GitHub App",
      confirmLabel: "Disconnect",
      subject: status.data?.app && {
        mark: <ProductLogo id="github" size="sm" />,
        name: status.data.app.name,
        facts: (
          <FormFact label="Installed on">
            {status.data.error ? "Unknown" : plural(status.data.installations.length, "account")}
          </FormFact>
        ),
      },
      description: (
        <p>
          Deliveries through the App stop, and repositories imported through it can no longer be
          cloned until it is connected again. The App itself stays on GitHub until its owner deletes
          it there.
        </p>
      ),
      action: async () => {
        await del("/deploy/github-app/")
      },
      onDone: () => {
        status.refresh()
        onChange?.()
      },
    })

  const data = status.data
  const stage = githubAppStage(data)
  const installations = data?.installations ?? []

  // Declared once, and drawn by the header's menu (§13). The copy button
  // beside the server's address stays, because that is where the address is
  // read.
  const verbs: Verb[] = []
  if (data?.app) {
    const htmlUrl = data.app.htmlUrl
    verbs.push({
      key: "open",
      label: "Open on GitHub",
      icon: External,
      run: () => window.open(htmlUrl, "_blank", "noreferrer"),
    })
  }
  if (admin && data?.installUrl && stage !== "create") {
    const installUrl = data.installUrl
    verbs.push({
      key: "install",
      label: "Install on another account",
      icon: Plus,
      run: () => window.open(installUrl, "_blank", "noreferrer"),
    })
  }
  if (data?.webhookUrl) {
    const webhookUrl = data.webhookUrl
    verbs.push({
      key: "copy",
      label: "Copy webhook address",
      icon: Copy,
      run: () => void copyText(webhookUrl, "Webhook address copied"),
    })
  }
  if (admin) {
    verbs.push({
      key: "disconnect",
      label: "Disconnect",
      icon: Trash,
      danger: true,
      run: disconnect,
    })
  }

  return (
    <Panel
      id="github-app"
      data-section-pending={status.loading || undefined}
      className="@container scroll-mt-6"
    >
      <PanelHeader
        title="GitHub App"
        actions={
          <>
            {stage && (
              <Status
                tone={stage === "create" ? "stopped" : stage === "install" ? "warning" : "running"}
                label={
                  data?.error
                    ? "Installations unknown"
                    : stage === "create"
                      ? "Not connected"
                      : stage === "install"
                        ? "Connected, not installed"
                        : `Installed on ${plural(installations.length, "account")}`
                }
              />
            )}
            {data?.configured && verbs.length > 0 && (
              <VerbActions verbs={verbs} menuLabel="Actions for the GitHub App" />
            )}
          </>
        }
      />
      <PanelBody className="space-y-4">
        {data ? (
          <Stale
            form="strip"
            subject="the GitHub App"
            error={status.error}
            onRetry={status.refresh}
          />
        ) : status.error ? (
          <ErrorState what="the GitHub App" error={status.error} onRetry={status.refresh} />
        ) : (
          <LoadingRows label="Loading the GitHub App" rows={2} />
        )}
        {data?.error && (
          <Notice tone="warning" icon={Warning} title="Could not read GitHub installations">
            <p className="wrap-anywhere">{data.error}</p>
            <Button size="xs" variant="outline" className="mt-2" onClick={status.refresh}>
              Try again
            </Button>
          </Notice>
        )}

        {stage && data && (
          <div className="animate-rise space-y-4">
            <AppFacts stage={stage} data={data} credentials={credentials} />

            <div
              className={cn(
                "grid min-w-0 items-center gap-4 empty:hidden",
                stage !== "import" && "@3xl:grid-cols-2 @3xl:gap-8",
              )}
            >
              {/* A failed GitHub read also returns an empty installations list.
                  It cannot tell us which setup step is next. */}
              {!data.error && stage !== "import" && <SetupPath stage={stage} />}

              {stage === "create" &&
                (admin ? (
                  <Field
                    label="Organisation"
                    htmlFor="github-app-organization"
                    hint="Leave blank to use your personal account."
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {/* The slug is an account's path on GitHub, so the field
                            says so: the prefix and the name read as one address. */}
                      <InputGroup className="flex-1">
                        <InputGroupAddon className="gap-0 border-r-0 pr-0">
                          {/* At the field's own size, so the two read as one path. */}
                          <InputGroupText className="text-body max-sm:text-base pointer-coarse:text-base">
                            github.com/
                          </InputGroupText>
                        </InputGroupAddon>
                        <InputGroupInput
                          id="github-app-organization"
                          value={organization}
                          onChange={(event) => setOrganization(event.target.value)}
                          placeholder="acme"
                          autoComplete="off"
                          spellCheck={false}
                          className="pl-0"
                        />
                      </InputGroup>
                      <Button
                        pending={starting}
                        aria-label="Create GitHub App"
                        variant="outline"
                        onClick={() => void create()}
                        className="max-sm:h-11"
                      >
                        <GitHubMark className="size-4" />
                        Create
                      </Button>
                    </div>
                  </Field>
                ) : (
                  <p className="text-body text-muted-foreground">
                    An administrator can create the App.
                  </p>
                ))}

              {stage === "install" && data.installUrl && (
                <Button
                  asChild
                  variant="outline"
                  size="sm"
                  className="justify-self-start @3xl:justify-self-end"
                >
                  <a href={data.installUrl} target="_blank" rel="noreferrer">
                    Install on GitHub
                    <External className="size-3.5" aria-hidden />
                  </a>
                </Button>
              )}

              {/* Installing and importing are an administrator's. */}
              {stage === "import" && admin && (
                <div className="flex flex-wrap items-center gap-2 @3xl:justify-end">
                  {data.installUrl && (
                    <Button asChild size="sm" variant="outline">
                      <a href={data.installUrl} target="_blank" rel="noreferrer">
                        <Plus className="size-3.5" />
                        Add account
                      </a>
                    </Button>
                  )}
                  <Button asChild size="sm" variant="outline">
                    <Link href="/deploy/new" aria-label="Import a repository">
                      Import
                    </Link>
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}
      </PanelBody>
      {dialog}
    </Panel>
  )
}
