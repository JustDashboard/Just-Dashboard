"use client"

import { useEffect, useRef, useState } from "react"
import { INLINE_LINK, TextLink } from "@/components/inline-link"
import { External, LockClosed, RefreshClockwise, Terminal } from "@/components/icons"
import { get } from "@/lib/api"
import { plural, relativeTime } from "@/lib/format"
import { scrollIntoViewRespectingMotion } from "@/lib/motion"
import { cn } from "@/lib/utils"
import { usePoll } from "@/hooks/use-poll"
import { githubAppStage, useGitHubAccount, useGitHubApp } from "@/hooks/use-github"
import { useMemoryState, useSessionState } from "@/lib/view-state"
import { CredentialSelect } from "@/components/deploy/credentials-page"
import type { DeploymentDraftSource, GitHubAppRepository, GitHubRepoSummary } from "@/lib/types"
import { Disclosure, Field, OptionList, OptionRow } from "@/components/form"
import { FlowPanel, FlowPanelBody, FlowPanelHeader, StickyFlowFooter } from "@/components/flow"
import { ChoiceList, ChoiceListSkeleton, ChoiceRow, GroupRule } from "@/components/choice-row"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { Row, RowList, RowsSkeleton } from "@/components/row-list"
import { SearchInput } from "@/components/search-input"
import { EmptyNote, EmptyState, ErrorState } from "@/components/state"
import { Status } from "@/components/status-dot"
import { IconAction } from "@/components/icon-action"
import { Tag } from "@/components/tag"
import { LanguageMark } from "@/components/language-icon"
import { BranchChip, ForgeFace } from "@/components/git/marks"
import { BadgedLogo } from "@/components/client-mark"
import { ProductGlyph, ProductLogo, hostProduct } from "@/components/product-logo"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group"
import { Select, SelectItem } from "@/components/ui/select"
import Link from "@/components/link"
import { deploymentName } from "@/components/deploy/vocabulary"
import { useSourceInspection } from "./use-source-inspection"
import {
  inspectAndPrepare,
  repositoryName,
  type ConfigureFlow,
} from "@/components/deploy/new-project/draft"

function asError(error: unknown) {
  return error instanceof Error ? error : new Error(String(error))
}

/** Only a clone URL is prefilled from a link: anything else stays out of the field. */
function cloneURL(value?: string) {
  const trimmed = value?.trim() ?? ""
  return /^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(trimmed) ? trimmed : ""
}

/** A repository the picker can import, from either GitHub identity. */
type PickableRepo = {
  nameWithOwner: string
  name: string
  owner: string
  description?: string
  language?: string
  private: boolean
  fork?: boolean
  archived?: boolean
  pushedAt?: string
  htmlUrl?: string
  cloneUrl: string
  defaultBranch: string
  credentialId?: number
  viaApp: boolean
}

/**
 * One of the two ways this dashboard reaches GitHub, as what it is.
 *
 * Connected, it is the account's own face — whose repositories these are is
 * the question the identities answer, and a face answers it before a name is
 * read. Not connected there is no face to draw, and the two grey glyphs that
 * stood in read as two empty slots: the App is GitHub's own mark on the
 * product tile, and the CLI is a terminal with GitHub in its corner — the
 * shape the account pages give a program over the system it runs on — so the
 * two say which is which before either title is read. Face and tile are the
 * same 32px square, so the titles start at the same place either way.
 */
function IdentityMark({ account, kind }: { account?: string; kind: "app" | "cli" }) {
  if (account) return <ForgeFace login={account} provider="github" />
  if (kind === "app") return <ProductLogo id="github" size="sm" />
  return <BadgedLogo id="terminal" badge="github" fallback={Terminal} />
}

/** How many repositories a phone's screen shows with their options still under them. */
const SHORT_LIST = 6

// Move the count and status below the identity before they squeeze its name away.
const CONNECTION_ROW = cn(
  "@max-2xs/connections:-mx-2! @max-2xs/connections:flex-wrap @max-2xs/connections:gap-y-1 @max-2xs/connections:px-2!",
  "@max-2xs/connections:[&>span:last-child]:basis-full @max-2xs/connections:[&>span:last-child]:flex-wrap",
)

/** The App before an account reads through it: not set up yet, or not installed. */
function UnconnectedApp({ stage }: { stage: "create" | "install" }) {
  const install = stage === "install"
  return (
    <Row
      className={CONNECTION_ROW}
      leading={<IdentityMark kind="app" />}
      title="GitHub App"
      subtitle={install ? "Waiting for an account to install it" : "Not set up on this server"}
      trailing={
        <Status
          tone={install ? "warning" : "unknown"}
          label={install ? "Uninstalled" : "Disconnected"}
        />
      }
    />
  )
}

/**
 * Newest push first, and anything that never reported one last. The repository
 * somebody wants to deploy is almost always the one they touched this week,
 * and the list arrived in the order the API happened to answer in.
 */
function byRecency(a: PickableRepo, b: PickableRepo) {
  if (a.pushedAt && b.pushedAt) return b.pushedAt.localeCompare(a.pushedAt)
  if (a.pushedAt) return -1
  if (b.pushedAt) return 1
  return a.nameWithOwner.localeCompare(b.nameWithOwner)
}

export function SourceGit({
  onInspected,
  initialUrl,
  initialRef,
}: {
  onInspected: (flow: ConfigureFlow) => void
  initialUrl?: string
  initialRef?: string
}) {
  const status = useGitHubAccount()
  const signedIn = Boolean(status.data?.available && status.data.account?.loggedIn)
  const repos = usePoll(
    (signal) => get<GitHubRepoSummary[]>("/git/github/repos", undefined, signal),
    0,
    [signedIn],
    { enabled: signedIn },
  )
  // Repositories the dashboard's GitHub App is installed on: cloned with the
  // installation's own token, so nothing has to be signed in or pasted.
  const appRepos = usePoll(
    (signal) => get<GitHubAppRepository[]>("/deploy/github-app/repositories", undefined, signal),
    0,
  )
  // The App is *asked about*, not inferred from how many repositories came
  // back. An App installed on an account that has granted it nothing is
  // configured and correct, and counting rows reported it as absent — which
  // is how the page came to tell an operator to connect an App they had
  // already connected.
  const app = useGitHubApp()
  const stage = githubAppStage(app.data)
  // Every field is remembered for the tab, so a look at another page — the
  // credential this repository needs, say — never means finding it again.
  const [filter, setFilter] = useSessionState("deploy.new.git.filter", "")
  const [owner, setOwner] = useSessionState("deploy.new.git.owner", "all")
  // A deploy link sets the field, and a link that is not a clone URL clears
  // it: what arrives in the address bar is the whole answer, never a mix of
  // the link and what was typed last time.
  const linked = initialUrl !== undefined
  const [manualUrl, setManualUrl] = useMemoryState(
    "deploy.new.git.url",
    "",
    linked ? cloneURL(initialUrl) : undefined,
  )
  const [manualRef, setManualRef] = useSessionState(
    "deploy.new.git.ref",
    "main",
    linked ? initialRef?.trim() || "main" : undefined,
  )
  const [credentialId, setCredentialId] = useSessionState<number | undefined>(
    "deploy.new.git.credential",
    undefined,
  )
  // Apply to whichever import fires — the picked-repo rows and the pasted
  // URL both become the same `DeploymentDraftSource` the fields already are.
  const [includeSubmodules, setIncludeSubmodules] = useSessionState(
    "deploy.new.git.submodules",
    false,
  )
  const [includeLfs, setIncludeLfs] = useSessionState("deploy.new.git.lfs", false)
  const [busy, setBusy] = useState("")
  const [failure, setFailure] = useState<{ manual: boolean; error: Error }>()
  const errorRef = useRef<HTMLDivElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const inspection = useSourceInspection(onInspected)

  useEffect(() => {
    if (failure) scrollIntoViewRespectingMotion(errorRef.current, { block: "nearest" })
  }, [failure])

  const focusUrl = () => {
    urlRef.current?.focus({ preventScroll: true })
    scrollIntoViewRespectingMotion(urlRef.current, { block: "center" })
  }

  const doImport = async (
    source: DeploymentDraftSource,
    name: string,
    sourceLabel: string,
    githubRepo: string | undefined,
    key: string,
  ) => {
    if (busy) return
    setBusy(key)
    setFailure(undefined)
    try {
      await inspection.inspect(() =>
        inspectAndPrepare(name, "web", source, { sourceLabel, githubRepo }),
      )
    } catch (error) {
      setFailure({ manual: key === "manual", error: asError(error) })
    } finally {
      setBusy("")
    }
  }

  const importRepo = (repo: PickableRepo) =>
    void doImport(
      {
        kind: "git",
        mode: "git_url",
        url: repo.cloneUrl,
        ref: repo.defaultBranch || "main",
        credentialId: repo.credentialId,
        includeSubmodules,
        includeLfs,
      },
      deploymentName(repo.name),
      repo.nameWithOwner,
      repo.nameWithOwner,
      repo.nameWithOwner,
    )

  const importUrl = () => {
    const url = manualUrl.trim()
    if (!url) return
    void doImport(
      {
        kind: "git",
        mode: "git_url",
        url,
        ref: manualRef.trim() || "main",
        credentialId,
        includeSubmodules,
        includeLfs,
      },
      deploymentName(repositoryName(url)),
      url,
      undefined,
      "manual",
    )
  }

  const needle = filter.trim().toLowerCase()
  // One list: what the App grants first, then what the signed-in account can
  // reach and the App cannot. A repository both can reach imports through the
  // App, whose token never expires under the operator's feet.
  const appNames = new Set((appRepos.data ?? []).map((repo) => repo.nameWithOwner))
  const fromApp: PickableRepo[] = (appRepos.data ?? []).map((repo) => ({
    nameWithOwner: repo.nameWithOwner,
    name: repo.name,
    owner: repo.account || repo.nameWithOwner.split("/")[0],
    description: repo.description,
    language: repo.language,
    private: repo.private,
    fork: repo.fork,
    archived: repo.archived,
    pushedAt: repo.pushedAt,
    htmlUrl: repo.htmlUrl,
    cloneUrl: repo.cloneUrl,
    defaultBranch: repo.defaultBranch,
    credentialId: repo.credentialId,
    viaApp: true,
  }))
  const fromCli: PickableRepo[] = (repos.data ?? [])
    .filter((repo) => !appNames.has(repo.nameWithOwner))
    .map((repo) => ({
      nameWithOwner: repo.nameWithOwner,
      name: repo.name,
      owner: repo.owner || repo.nameWithOwner.split("/")[0],
      description: repo.description,
      language: repo.language,
      private: repo.private,
      fork: repo.fork,
      archived: repo.archived,
      pushedAt: repo.pushedAt,
      htmlUrl: repo.url,
      cloneUrl: repo.cloneUrl,
      defaultBranch: repo.defaultBranch || "main",
      viaApp: false,
    }))
  const pickable = [...fromApp, ...fromCli]
  const owners = [...new Set(pickable.map((repo) => repo.owner))].sort((a, b) => a.localeCompare(b))
  const matches = (repo: PickableRepo) =>
    (owner === "all" || repo.owner === owner) &&
    (!needle ||
      repo.nameWithOwner.toLowerCase().includes(needle) ||
      (repo.description ?? "").toLowerCase().includes(needle))

  // The group says which identity will clone each repository.
  const groups = [
    { key: "app", label: "From the GitHub App", repos: fromApp.filter(matches).sort(byRecency) },
    { key: "cli", label: "From the GitHub CLI", repos: fromCli.filter(matches).sort(byRecency) },
  ].filter((group) => group.repos.length > 0)
  const CloneOptions = pickable.length > SHORT_LIST ? StickyFlowFooter : "div"
  const visibleCount = groups.reduce((total, group) => total + group.repos.length, 0)
  // The list is drawn once, when every identity that can add to it has
  // answered. The App's rows arrive first and the CLI's a `gh` round trip
  // later, and drawing the first batch under placeholders for the second —
  // then dropping the placeholders and remounting the list when it landed —
  // is a list that visibly loaded twice. Only the first answer counts: a
  // refresh keeps the rows on screen while it asks again.
  const listing = status.loading || (signedIn && repos.loading) || appRepos.loading || app.loading
  const canBrowse = listing || signedIn || stage === "import" || pickable.length > 0

  const showOwner = owners.length > 1 || owner !== "all"
  const filtered = needle || owner !== "all"
  const refresh = () => {
    status.refresh()
    repos.refresh()
    appRepos.refresh()
    app.refresh()
  }
  const refreshAction = (
    <IconAction label="Refresh repositories" onClick={refresh}>
      <RefreshClockwise />
    </IconAction>
  )
  const inspectionError = failure && (
    <div ref={errorRef} className="scroll-my-4">
      <ErrorState error={failure.error} />
    </div>
  )
  const count = filtered
    ? `${visibleCount} of ${pickable.length} repositories`
    : plural(pickable.length, "repository", "repositories")

  return (
    <div className="grid min-w-0 grid-cols-1 gap-6 xl:@4xl/setup:h-full xl:@4xl/setup:min-h-0 xl:@4xl/setup:grid-cols-[minmax(0,1fr)_22rem] xl:@4xl/setup:grid-rows-fill">
      <FlowPanel className="@container/git xl:@4xl/setup:max-h-full xl:@4xl/setup:min-h-0 xl:@4xl/setup:self-start">
        <FlowPanelHeader
          title="Import Git repository"
          actions={
            <>
              <span
                role="status"
                className="numeric text-hint text-muted-foreground max-xl:sr-only @max-4xl/setup:sr-only"
              >
                {busy
                  ? "Importing…"
                  : listing
                    ? "Loading repositories…"
                    : pickable.length > 0
                      ? count
                      : null}
              </span>
              {/* With enlarged text the clear button needs the filter's entire line. */}
              <div className="flex flex-wrap items-center gap-1 xl:@4xl/setup:hidden">
                {canBrowse && <span className="@3xs/git:hidden">{refreshAction}</span>}
                <Button variant="outline" size="xs" onClick={focusUrl}>
                  Use URL
                </Button>
              </div>
            </>
          }
        />
        {canBrowse && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-4">
            {showOwner && (
              <Select
                value={owner}
                onValueChange={setOwner}
                aria-label="Repository owner"
                className="w-44 max-sm:flex-1 @max-lg/git:flex-1 @max-3xs/git:px-1.5!"
                displayValue={owner === "all" ? "All owners" : owner}
              >
                <SelectItem value="all">All owners</SelectItem>
                {owners.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </Select>
            )}
            <SearchInput
              ref={filterRef}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              clearable
              clearLabel="Clear filter"
              placeholder="Filter repositories"
              aria-label="Filter repositories"
              className="sm:h-9"
              containerClassName={cn(
                "min-w-0 flex-1 sm:w-auto",
                showOwner
                  ? "max-sm:order-last @max-lg/git:order-last @max-lg/git:basis-full"
                  : "max-sm:basis-0",
              )}
            />
            <span className="@max-3xs/git:hidden">{refreshAction}</span>
          </div>
        )}
        {/* Confine the sticky options to the list. In landscape the header
            and filter can already reach the bottom of the screen. */}
        <FlowPanelBody flush className="flex min-h-0 flex-1 flex-col">
          <div
            aria-busy={listing}
            className="mx-1 my-4 space-y-4 px-3 xl:@4xl/setup:min-h-0 xl:@4xl/setup:flex-1 xl:@4xl/setup:overflow-y-auto"
          >
            {!failure?.manual && inspectionError}
            {status.error && (
              <ErrorState
                error={status.error}
                what="the GitHub CLI account"
                onRetry={status.refresh}
              />
            )}
            {repos.error && (
              <ErrorState
                error={repos.error}
                what="GitHub CLI repositories"
                onRetry={repos.refresh}
              />
            )}
            {listing && <ChoiceListSkeleton rows={6} lines={2} />}
            {!canBrowse && !status.error && !app.error && !appRepos.error && (
              <EmptyState
                mark={<ProductLogo id="github" />}
                title="No GitHub account connected"
                description={
                  status.data?.available === false
                    ? "Connect the GitHub App or paste a clone URL."
                    : "Connect the GitHub App, sign in with the CLI or paste a clone URL."
                }
              />
            )}
            {!listing &&
              !status.error &&
              !repos.error &&
              !pickable.length &&
              (app.error || appRepos.error ? (
                <EmptyNote action={{ label: "Try again", onClick: refresh }}>
                  Nothing can be listed until the GitHub App answers. You can still use a clone URL.
                </EmptyNote>
              ) : (
                canBrowse && (
                  <EmptyNote>
                    No repositories available.{" "}
                    {app.data?.installUrl && (
                      <a
                        href={app.data.installUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                        className={INLINE_LINK}
                      >
                        Adjust repository access
                      </a>
                    )}
                  </EmptyNote>
                )
              ))}
            {!listing && pickable.length > 0 && visibleCount === 0 && (
              <EmptyNote
                action={{
                  label: "Clear filters",
                  onClick: () => {
                    setFilter("")
                    setOwner("all")
                    filterRef.current?.focus()
                  },
                }}
              >
                No repository matches that filter.
              </EmptyNote>
            )}
            {!listing &&
              groups.map((group) => (
                <div
                  key={group.key}
                  className="animate-rise space-y-2 @max-3xs/git:[&_.eyebrow]:whitespace-normal"
                >
                  <GroupRule label={group.label} count={group.repos.length} />
                  <ChoiceList className="@container" aria-label={group.label}>
                    {group.repos.map((repo) => (
                      <RepoRow
                        key={repo.nameWithOwner}
                        repo={repo}
                        pending={busy === repo.nameWithOwner}
                        onImport={() => importRepo(repo)}
                      />
                    ))}
                  </ChoiceList>
                </div>
              ))}
          </div>
          {/* They float in reach of a long list. A short one ends beside them,
              and a short phone keeps its first Import clear before any scroll. */}
          <CloneOptions className="px-4 py-2 [@media(height<40rem)]:static!">
            <Disclosure
              quiet
              className="pointer-coarse:[&>summary]:min-h-11"
              summary="Clone options · all imports"
              facts={[includeSubmodules && "Submodules", includeLfs && "Git LFS"]
                .filter(Boolean)
                .join(" · ")}
            >
              <OptionList>
                <OptionRow
                  title="Clone submodules"
                  checked={includeSubmodules}
                  onCheckedChange={setIncludeSubmodules}
                />
                <OptionRow
                  title="Download Git LFS objects"
                  checked={includeLfs}
                  onCheckedChange={setIncludeLfs}
                />
              </OptionList>
            </Disclosure>
          </CloneOptions>
        </FlowPanelBody>
      </FlowPanel>

      {/* Leave room for the fields' focus rings in the scrolling column. */}
      <div className="flex min-w-0 flex-col gap-6 xl:@4xl/setup:-mx-3 xl:@4xl/setup:-my-1 xl:@4xl/setup:min-h-0 xl:@4xl/setup:overflow-y-auto xl:@4xl/setup:px-3 xl:@4xl/setup:py-1">
        <GitHubConnections
          app={app}
          status={status}
          signedIn={signedIn}
          appCount={listing || appRepos.error ? undefined : fromApp.length}
          cliCount={listing || repos.error ? undefined : fromCli.length}
          partial={pickable.length > 0 && Boolean(appRepos.error || app.error)}
        />
        <Panel>
          <PanelHeader title="Or paste a Git URL" />
          <PanelBody>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault()
                importUrl()
              }}
            >
              <Field label="Clone URL" htmlFor="manual-url">
                <InputGroup>
                  <InputGroupAddon aria-hidden className="px-3">
                    <ProductGlyph id={hostProduct(manualUrl) ?? "git"} />
                  </InputGroupAddon>
                  <InputGroupInput
                    ref={urlRef}
                    id="manual-url"
                    inputMode="url"
                    autoCapitalize="none"
                    autoCorrect="off"
                    autoComplete="off"
                    spellCheck={false}
                    value={manualUrl}
                    onChange={(event) => setManualUrl(event.target.value)}
                    placeholder="https://git.test/app"
                    className="font-id"
                  />
                </InputGroup>
              </Field>
              <Disclosure
                quiet
                summary="Branch & authentication"
                facts={
                  <span className="font-id">
                    {manualRef.trim() || "main"}
                    {credentialId ? " · Credential set" : ""}
                  </span>
                }
              >
                <div className="grid gap-3">
                  <Field label="Branch or tag" htmlFor="manual-ref">
                    <Input
                      id="manual-ref"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={manualRef}
                      onChange={(event) => setManualRef(event.target.value)}
                      className="font-id"
                    />
                  </Field>
                  <Field label="Credential" htmlFor="manual-credential">
                    <CredentialSelect
                      id="manual-credential"
                      kind="git"
                      value={credentialId}
                      onChange={setCredentialId}
                    />
                  </Field>
                </div>
              </Disclosure>

              {failure?.manual && inspectionError}
              <Button
                type="submit"
                className="w-full"
                variant={listing || pickable.length > 0 ? "outline" : "default"}
                pending={busy === "manual"}
                disabled={!manualUrl.trim() || Boolean(busy)}
              >
                Import
              </Button>
            </form>
          </PanelBody>
        </Panel>
      </div>
    </div>
  )
}

function GitHubConnections({
  app,
  status,
  signedIn,
  appCount,
  cliCount,
  partial,
}: {
  app: ReturnType<typeof useGitHubApp>
  status: ReturnType<typeof useGitHubAccount>
  signedIn: boolean
  appCount?: number
  cliCount?: number
  partial: boolean
}) {
  const stage = githubAppStage(app.data)
  const cliLogin = status.data?.account?.login
  const installations = app.data?.installations ?? []
  const appAccount = installations.map((one) => one.account).join(", ")
  // One account reached two ways is still one account. GitHub login names
  // are case-insensitive, even across the App and CLI responses.
  const merged =
    signedIn &&
    stage === "import" &&
    installations.some((one) => one.account.toLowerCase() === cliLogin?.toLowerCase())
  const unconnected = stage === "create" || stage === "install" ? stage : undefined
  return (
    <Panel className="animate-rise">
      <PanelHeader
        title="GitHub"
        className="xl:@4xl/setup:mt-2.5"
        actions={
          app.data?.installUrl ? (
            <Button variant="outline" size="xs" asChild>
              <a href={app.data.installUrl} target="_blank" rel="noreferrer noopener">
                <External className="size-3" />
                Adjust access
              </a>
            </Button>
          ) : (
            !status.loading &&
            !app.loading &&
            stage === "create" && (
              <Button variant="outline" size="xs" asChild>
                <Link href="/deploy/credentials">Connect</Link>
              </Button>
            )
          )
        }
      />
      <PanelBody flush>
        {/* Wait for both answers so a single account never appears as two. */}
        {status.loading || app.loading ? (
          <RowsSkeleton rows={2} />
        ) : (
          <>
            <RowList aria-label="GitHub connections" className="@container/connections">
              {merged ? (
                <Row
                  className={CONNECTION_ROW}
                  leading={<IdentityMark account={cliLogin} kind="app" />}
                  title={appAccount}
                  subtitle="GitHub App · GitHub CLI"
                  trailing={
                    <>
                      {appCount !== undefined && cliCount !== undefined && (
                        <span className="numeric text-hint text-muted-foreground">
                          {plural(appCount + cliCount, "repository", "repositories")}
                        </span>
                      )}
                      <Status tone="running" label="Connected" />
                    </>
                  }
                />
              ) : (
                <>
                  {unconnected ? (
                    <UnconnectedApp stage={unconnected} />
                  ) : (
                    <Row
                      className={CONNECTION_ROW}
                      leading={<IdentityMark account={installations[0]?.account} kind="app" />}
                      // The account, not the App's generated name: "Just
                      // Dashboard e4e5" is this dashboard's own label for
                      // itself, and what the reader is checking is whose
                      // repositories these are.
                      title={installations.length > 0 ? appAccount : "GitHub App"}
                      subtitle={
                        stage === "import"
                          ? "GitHub App"
                          : // The rows wait for both answers, so no stage
                            // here is a read that failed, not one pending.
                            "Could not be read just now"
                      }
                      trailing={
                        <>
                          {stage === "import" && appCount !== undefined && (
                            <span className="numeric text-hint text-muted-foreground">
                              {plural(appCount, "repository", "repositories")}
                            </span>
                          )}
                          <Status
                            tone={stage === "import" ? "running" : "unknown"}
                            label={stage === "import" ? "Installed" : "Unknown"}
                          />
                        </>
                      }
                    />
                  )}
                  <Row
                    className={CONNECTION_ROW}
                    leading={<IdentityMark account={signedIn ? cliLogin : undefined} kind="cli" />}
                    title={signedIn ? cliLogin : "GitHub CLI"}
                    subtitle={
                      signedIn
                        ? "GitHub CLI"
                        : !status.data
                          ? "Could not be read just now"
                          : status.data.available === false
                            ? "gh is not installed"
                            : "Installed on this server"
                    }
                    trailing={
                      <>
                        {signedIn && cliCount !== undefined && (
                          <span className="numeric text-hint text-muted-foreground">
                            {plural(cliCount, "repository", "repositories")}
                          </span>
                        )}
                        <Status
                          tone={signedIn ? "running" : "unknown"}
                          label={
                            signedIn
                              ? "Signed in"
                              : !status.data
                                ? "Unknown"
                                : status.data.available === false
                                  ? "Unavailable"
                                  : "Signed out"
                          }
                        />
                        {!signedIn && status.data && status.data.available !== false && (
                          <TextLink href="/git" className="hit-area text-hint">
                            Sign in
                          </TextLink>
                        )}
                      </>
                    }
                  />
                </>
              )}
            </RowList>
          </>
        )}
        {/* Keep an optional App failure beside the account when the CLI can still list repositories. */}
        {partial && (
          <p className="pt-3 text-hint text-muted-foreground">
            GitHub App data is unavailable. Refresh to try again.
          </p>
        )}
      </PanelBody>
    </Panel>
  )
}

/**
 * One repository, as a target rather than a row with a button bolted to it.
 *
 * The shape is §12's: the title is a real `<button>` carrying the verb in its
 * accessible name, and the press on the surrounding row is a convenience for
 * the pointer. A single button wrapping the whole row would have been simpler
 * and wrong — an ARIA button takes its name from its contents, so the
 * description, the language and the last push would be read out as part of the
 * control's name, or silenced by an `aria-label` that overrides them.
 *
 * While its import is in flight a light runs round the row's edge (§17 pass
 * 7): inspection takes seconds, and the press is answered on the thing that
 * was pressed rather than by a word in its corner alone.
 */
function RepoRow({
  repo,
  pending,
  onImport,
}: {
  repo: PickableRepo
  pending: boolean
  onImport: () => void
}) {
  return (
    <ChoiceRow
      verb={`Import ${repo.nameWithOwner}`}
      wrapTitle
      onSelect={onImport}
      busy={pending}
      // A long organisation name must leave room for the part that
      // distinguishes two repositories, even in the narrow desktop column.
      title={
        <span className="flex items-center @max-3xs/choice:inline pointer-coarse:min-h-[44px]">
          <span className="max-w-1/3 truncate text-muted-foreground @max-3xs/choice:whitespace-normal">
            {repo.owner}
          </span>
          <span className="text-muted-foreground">/</span>
          <wbr />
          <span className="truncate @max-3xs/choice:whitespace-normal">{repo.name}</span>
        </span>
      }
      description={
        <span className="flex h-4 items-center gap-1.5 @max-3xs/choice:h-auto @max-3xs/choice:flex-wrap">
          {pending ? (
            <span className="text-foreground">Importing…</span>
          ) : (
            <>
              {repo.archived && <Tag>archived</Tag>}
              {repo.fork && <Tag>fork</Tag>}
              <BranchChip
                branch={repo.defaultBranch || "main"}
                title={repo.defaultBranch}
                className="max-w-24 shrink py-0 @max-3xs/choice:max-w-full @lg/choice:hidden"
              />
              {repo.description && <span className="min-w-0 truncate">{repo.description}</span>}
            </>
          )}
        </span>
      }
      leading={<ForgeFace login={repo.owner} provider="github" />}
      trailing={
        <>
          {repo.private && (
            <LockClosed
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-label="Private repository"
            />
          )}
          <BranchChip
            branch={repo.defaultBranch || "main"}
            title={repo.defaultBranch}
            className="hidden max-w-28 @lg/choice:inline-flex"
          />
          {/* A known language keeps its mark when the list is narrow.
              Unmarked languages keep their name, bounded like a branch. */}
          {repo.language && (
            <Tag
              title={repo.language}
              className="max-w-28 @max-stack:max-w-16 @max-3xs/choice:max-w-12 @max-stack:[&_img+span]:sr-only"
            >
              <LanguageMark language={repo.language} />
            </Tag>
          )}
          {repo.pushedAt && (
            <span className="numeric hidden w-20 shrink-0 text-right text-hint text-muted-foreground @lg/choice:inline">
              {relativeTime(repo.pushedAt)}
            </span>
          )}
        </>
      }
    />
  )
}
