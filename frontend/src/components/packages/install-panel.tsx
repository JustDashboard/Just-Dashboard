"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useSessionState } from "@/lib/view-state"
import { Check, Download, MagnifyingGlass } from "@/components/icons"
import { errorMessage, get, post } from "@/lib/api"
import { notify } from "@/lib/toast"
import type { Job, PackageSearchResult } from "@/lib/types"
import { useAuth } from "@/hooks/use-auth"
import { usePoll } from "@/hooks/use-poll"
import {
  reconcileInstall,
  type InstallJob,
  type InstallJobs,
} from "@/components/packages/install-jobs"
import { packageHref } from "@/components/packages/inventory"
import { PackageMark } from "@/components/packages/marks"
import { ProductLogo } from "@/components/product-logo"
import { ChoiceList, ChoiceRow } from "@/components/choice-row"
import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { SearchInput } from "@/components/search-input"
import { EmptyState, ErrorState } from "@/components/state"
import { Spinner } from "@/components/loading"
import { Status } from "@/components/status-dot"
import { Tag } from "@/components/tag"
import { Button } from "@/components/ui/button"

/**
 * Finding software, which is the half of a package manager a panel like this
 * usually skips.
 *
 * The list updates as you type. That is not decoration: the reason people open
 * a terminal instead of a package page is that they do not know the name — it
 * is `postgresql-client`, not `psql`; `build-essential`, not `gcc` — and a form
 * where you type a guess and press a button to find out you were wrong is a
 * form you use once. The debounce is what keeps that honest, and the ranking
 * is on the server so the exact name somebody typed is row one rather than row
 * four hundred.
 *
 * Install is one press, on the row. There was a tray here — pick several,
 * install them in one transaction — and the argument for it was real: three
 * separate runs is three chances to be interrupted halfway. It cost a click
 * and a concept on every single-package install, which is almost all of them,
 * and the run it protects against is a job that survives the tab anyway.
 *
 * Suggestions search by product. A result opens its package, and only its
 * separate Install button can start a job.
 */

/** Long enough that a word is typed before anything is asked; short enough to feel live. */
const DEBOUNCE_MS = 220

/**
 * What an empty search offers to look for, drawn as the software it finds:
 * words rather than package names, because `docker` is `docker.io` on apt
 * and `docker` on the rest, and the search reads names and descriptions.
 */
const SUGGESTIONS = [
  {
    title: "Server software",
    items: [
      { query: "nginx", product: "nginx", name: "NGINX", use: "Web server and reverse proxy" },
      {
        query: "postgresql",
        product: "postgresql",
        name: "PostgreSQL",
        use: "Relational database",
      },
      { query: "redis", product: "redis", name: "Redis", use: "In-memory data store" },
      {
        query: "fail2ban",
        product: "fail2ban",
        name: "Fail2ban",
        use: "Block repeated login attempts",
      },
    ],
  },
  {
    title: "Development tools",
    items: [
      { query: "docker", product: "docker", name: "Docker", use: "Container engine" },
      { query: "nodejs", product: "nodejs", name: "Node.js", use: "JavaScript runtime" },
      { query: "python3", product: "python", name: "Python 3", use: "Python runtime" },
      { query: "git", product: "git", name: "Git", use: "Version control" },
    ],
  },
]

export function InstallPanel({
  onJob,
  asked,
  available,
  observedJob,
  onSettled,
}: {
  onJob: (job: Job) => void
  /** A search the address handed over (`/packages?q=frr`): what the box opens on. */
  asked?: string | null
  available: boolean
  observedJob?: Job | null
  onSettled?: () => void
}) {
  const { can } = useAuth()
  const [query, setQuery] = useSessionState("packages.install.query", "", asked || null)
  const [answer, setAnswer] = useState<{
    query: string
    revision: number
    results: PackageSearchResult[]
    error?: string
  }>({ query: "", revision: 0, results: [] })
  /** The row whose install is being started, so only that button spins. */
  const [starting, setStarting] = useState("")
  const [installJobs, setInstallJobs] = useSessionState<InstallJobs>("packages.install.jobs", {})
  const [revision, setRevision] = useState(0)
  const settledRef = useRef(onSettled)
  const handled = useRef(new Set<string>())
  useEffect(() => {
    settledRef.current = onSettled
  })
  const completed = useCallback(
    (name: string, job: InstallJob) => {
      if (handled.current.has(job.id)) return
      handled.current.add(job.id)
      setInstallJobs((current) => reconcileInstall(current, name, job))
      setRevision((current) => current + 1)
      settledRef.current?.()
    },
    [setInstallJobs],
  )

  const needle = query.trim()
  // Nothing is *cleared* when the box empties, and nothing is set before the
  // timer fires: what a query shorter than the floor should show is derived
  // below instead. An effect that reset four pieces of state on every
  // keystroke is a cascade of renders to say something the render already
  // knows.
  useEffect(() => {
    if (needle.length < 2) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      get<PackageSearchResult[]>("/packages/search", { q: needle }, controller.signal)
        .then((found) => {
          if (!controller.signal.aborted) setAnswer({ query: needle, revision, results: found })
        })
        .catch((err) => {
          if (controller.signal.aborted) return
          setAnswer({ query: needle, revision, results: [], error: errorMessage(err) })
        })
    }, DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [needle, revision])

  // What the last request answered belongs to the query that asked for it, so
  // a half-typed box shows nothing rather than the results of two letters ago.
  const live = needle.length >= 2
  const settled = answer.query === needle && answer.revision === revision
  const shown = live && settled ? answer.results : []
  const shownError = live && settled ? answer.error : ""
  const searching = live && !settled

  const install = async (name: string) => {
    setStarting(name)
    try {
      const job = await post<Job>("/packages/install", { packages: [name] })
      setInstallJobs((prev) => ({ ...prev, [name]: { id: job.id, status: job.status } }))
      onJob(job)
      notify.success(`Installing ${name}`, {
        description: "The output is at the top of this page.",
      })
    } catch (err) {
      notify.error(`Could not install ${name}`, err)
    } finally {
      setStarting("")
    }
  }

  const canInstall = available && can("system.admin")
  const typing = needle.length > 0 && !live

  return (
    <div className="flex min-w-0 flex-col gap-6">
      <SearchInput
        containerClassName="sm:w-full"
        value={query}
        clearable
        autoFocus
        aria-label="Search available packages"
        className={searching ? "pr-14 max-sm:pr-17 pointer-coarse:pr-17" : undefined}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="What do you need?"
        trailing={searching ? <Spinner className="mr-1.5 size-3.5 text-muted-foreground" /> : null}
      />
      {shownError && (
        <ErrorState
          what="available packages"
          error={new Error(shownError)}
          onRetry={() => setRevision((n) => n + 1)}
        />
      )}
      {!needle && (
        <div className="grid min-w-0 gap-8 lg:grid-cols-2">
          {SUGGESTIONS.map((group) => (
            <Panel plain key={group.title}>
              <PanelHeader title={group.title} />
              <PanelBody flush>
                <ChoiceList aria-label={group.title}>
                  {group.items.map((item) => (
                    <ChoiceRow
                      key={item.query}
                      onSelect={() => setQuery(item.query)}
                      title={item.name}
                      verb={`Search for ${item.name}`}
                      leading={<ProductLogo id={item.product} size="sm" />}
                      description={item.use}
                    />
                  ))}
                </ChoiceList>
              </PanelBody>
            </Panel>
          ))}
        </div>
      )}
      {searching && (
        <p role="status" className="text-body text-muted-foreground">
          Searching the repositories…
        </p>
      )}
      {!shownError && needle && !searching && shown.length === 0 && (
        <EmptyState
          icon={MagnifyingGlass}
          title={typing ? "Keep typing" : "No matching software"}
          description={
            typing
              ? "Type at least two letters to search."
              : "Try a shorter name or describe what the software does."
          }
        />
      )}
      {shown.length > 0 && (
        <Panel plain>
          <PanelHeader
            title="Search results"
            count={
              <span role="status">
                {shown.length >= 60 ? "Closest " : ""}
                {shown.length} {shown.length === 1 ? "match" : "matches"}
              </span>
            }
          />
          <PanelBody flush>
            <ChoiceList aria-label="Search results">
              {shown.map((result) => (
                <InstallResult
                  key={result.name}
                  result={result}
                  job={installJobs[result.name]}
                  observedJob={observedJob}
                  completed={completed}
                  canInstall={canInstall}
                  starting={starting}
                  install={install}
                />
              ))}
            </ChoiceList>
          </PanelBody>
        </Panel>
      )}
    </div>
  )
}

function InstallResult({
  result,
  job,
  observedJob,
  completed,
  canInstall,
  starting,
  install,
}: {
  result: PackageSearchResult
  job?: InstallJob
  observedJob?: Job | null
  completed: (name: string, job: InstallJob) => void
  canInstall: boolean
  starting: string
  install: (name: string) => Promise<void>
}) {
  const reading = usePoll(
    (signal) => get<{ job: Job }>(`/jobs/${job?.id}`, undefined, signal),
    2000,
    [job?.id],
    { enabled: job?.status === "running" },
  )
  const live =
    observedJob?.id === job?.id && observedJob?.status !== "running"
      ? observedJob
      : (reading.data?.job ?? job)
  const finished = useRef("")
  useEffect(() => {
    if (!live || live.status === "running" || finished.current === live.id) return
    finished.current = live.id
    completed(result.name, live)
  }, [live, job?.status, completed, result.name])
  const running = live?.status === "running"
  const retry = live?.status === "failed" || live?.status === "cancelled"
  return (
    <ChoiceRow
      workspaceItem={{ id: result.name, name: result.name }}
      className="pointer-coarse:min-h-16"
      busy={running}
      leading={<PackageMark name={result.name} />}
      title={<span className="font-mono">{result.name}</span>}
      verb={result.name}
      description={result.summary || "No description published"}
      href={packageHref(result.name)}
      trailing={
        <span className="flex min-w-0 items-center gap-3">
          {result.version && (
            <span
              className="hidden max-w-40 truncate font-mono text-hint text-muted-foreground sm:block"
              title={result.version}
            >
              {result.version}
            </span>
          )}
          {result.repository && (
            <span className="hidden w-28 truncate md:block">
              <Tag>{result.repository}</Tag>
            </span>
          )}
          {result.installed && <Status verdict="ok" icon={Check} label="Installed" />}
        </span>
      }
      actions={
        canInstall && !result.installed ? (
          running ? (
            reading.error ? (
              <Button
                size="sm"
                variant="outline"
                onClick={reading.refresh}
                title={reading.error.message}
              >
                Recheck
              </Button>
            ) : (
              <Status state="running" label="Installing…" className="px-2" />
            )
          ) : (
            <div className="flex items-center gap-2">
              {retry && (
                <Status
                  className="max-sm:sr-only"
                  state={live?.status === "failed" ? "failed" : "stopped"}
                  label={live?.status === "failed" ? "Failed" : "Cancelled"}
                />
              )}
              <Button
                size="sm"
                variant="outline"
                pending={starting === result.name}
                disabled={Boolean(starting)}
                onClick={() => void install(result.name)}
              >
                <Download className="size-4" />
                {retry ? "Retry install" : "Install"}
              </Button>
            </div>
          )
        ) : undefined
      }
    />
  )
}
