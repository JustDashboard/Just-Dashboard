"use client"

import { useState } from "react"
import Link from "@/components/link"
import { usePathname, useRouter } from "next/navigation"
import {
  ArrowCircleUp,
  ArrowRight,
  External,
  FolderClosed,
  LockClosed,
  LockOpen,
} from "@/components/icons"
import { del } from "@/lib/api"
import { relativeTime } from "@/lib/format"
import { promotionOrigin } from "@/lib/pull-requests"
import { cn } from "@/lib/utils"
import type {
  DeploymentDomainRoute,
  DeploymentEngineRun,
  DeploymentEnvironmentConfiguration,
  DeploymentPromotion,
  DeploymentSummary,
  DeployProject,
  BlueprintDetail,
} from "@/lib/types"
import { Page, PageContext } from "@/components/page"
import { Status } from "@/components/status-dot"
import { Button } from "@/components/ui/button"
import { VerbMenu } from "@/components/verbs"
import { useColumnWidth } from "@/hooks/use-column-width"
import { useAuth } from "@/hooks/use-auth"
import { useConfirm } from "@/components/confirm-dialog"
import { ProductGlyph, buildMethodProduct, hasProductLogo } from "@/components/product-logo"
import { BranchChip } from "@/components/git/marks"
import { useProject, type ProjectDetail } from "@/components/deploy/project-context"
import { useStackState, useTemplateStack } from "@/components/deploy/stack/use-stack"
import { projectCommand, useProjectVerbs } from "@/components/deploy/project-verbs"
import { PROJECT_NAV, PROJECT_SETTINGS_NAV } from "@/components/shell/nav"
import { useNavScope, type NavScope } from "@/components/shell/nav-scope"
import { DeployVersionDialog } from "@/components/deploy/deploy-version-dialog"
import { DuplicateProjectDialog } from "@/components/deploy/duplicate-dialog"
import { IdentityHeader } from "@/components/identity-header"
import { ProjectMark } from "@/components/project-mark"
import { PullRequestPicker } from "@/components/deploy/pull-request-picker"
import { INLINE_ENVIRONMENT_WIDTH } from "@/components/deploy/environment-choice"
import { EnvironmentSwitch } from "@/components/deploy/environment-switch"
import { AddStagingDialog } from "@/components/deploy/add-staging-dialog"
import { PromoteDialog } from "@/components/deploy/promote-dialog"
import {
  BUILD_METHOD_SHORT,
  CERTIFICATE_LABEL,
  PENDING_KIND_PAGE,
  ProjectStatus,
  RECIPE_SHORT,
  autoDeployReading,
  deploymentURL,
  frameworkLabel,
  hostOf,
  railpackProviderLabel,
  runPromotion,
  sourceProduct,
} from "@/components/deploy/vocabulary"

/**
 * The project's frame: its name, the one command, and what the project is.
 *
 * Its pages are not here. A project is a place with fourteen destinations, and
 * a strip of tabs across the top of each of them could hold eight before it
 * scrolled sideways — so the rail drills into the project instead, which is
 * where the section above it already goes. What this registers is that list,
 * with a mark on each settings page that holds a change not yet live; what it
 * draws is the project context over whichever of those pages you picked.
 *
 * Nothing here is framed. The whole context is one compact header at the top
 * of the page, because it repeats above all fourteen pages and every row it
 * takes is a row of logs or settings pushed under the fold: the project drawn
 * as itself on the tile — its site's icon, else the product it is — then where
 * it answers, with the certificate's state in the lock's colour, its state and
 * what needs attention on that same line, and the command at the far end. One
 * line of facts runs under the address: the source, branch and runtime, the
 * live release's age and whether it deploys itself. The way back is the rail's
 * own, the address is the way to the site, and commit and actor details belong
 * to the deployment history, where the run gives them context. On a phone the
 * state and the facts take the full width under the tile, address and command.
 *
 * The verbs are the projects grid's (`useProjectVerbs`): the command is the
 * first of View, Start, Deploy and Redeploy, and every other verb goes in the
 * menu beside it, grouped the way that hook declares them.
 */
export function ProjectShell({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  // The assistant's page is a conversation, which is the window under the header
  // rather than a page that scrolls: it fills what is left, down to the foot.
  const pathname = usePathname()
  const fill = pathname.endsWith("/assistant")
  // The console is the window under the header from `xl`, the way Logs fills
  // its page: a fixed offset left ground under the terminal at 1440x900.
  const held = pathname.endsWith("/console")
  // Logs is a workbench: the window's height, the sheet's edges, and no
  // header over it. The reader came to read requests and lines, and the
  // header's two rows of facts and verbs were two rows of logs pushed under
  // the fold on every visit; the page draws one strip of its own instead
  // (`components/deploy/logs-strip.tsx`) with the way back to everything
  // this header says.
  const workbench = pathname.endsWith("/logs")
  const { confirm, dialog } = useConfirm()
  const [versionOpen, setVersionOpen] = useState(false)
  const [testPullOpen, setTestPullOpen] = useState(false)
  const [duplicateOpen, setDuplicateOpen] = useState(false)
  const [addStagingOpen, setAddStagingOpen] = useState(false)
  const [promote, setPromote] = useState<{ open: boolean; releaseId?: number }>({ open: false })
  const { can } = useAuth()
  const project = useProject()
  const [column, width] = useColumnWidth("rem")
  const inlineEnvironment = width >= INLINE_ENVIRONMENT_WIDTH
  const { deployment, project: record, runtime } = project.detail
  const url = deploymentURL(deployment.endpoint)
  const activeRun = deployment.activeRun
  const base = `/deploy/${project.projectId}`
  const onStaging = project.environment === "staging"
  // Promoting needs both ends, and what deploying production needs.
  const canPromote =
    Boolean(project.staging && project.production) && can("service.control") && !project.archived

  const verbs = useProjectVerbs(deployment, {
    confirm,
    refresh: project.refresh,
    start: project.start,
    starting: project.starting,
    runtime,
    archived: project.archived,
    onVersion: () => setVersionOpen(true),
    onTestPull: () => setTestPullOpen(true),
    onDuplicate: () => setDuplicateOpen(true),
    onArchived: () => router.push("/deploy"),
    hasStaging: Boolean(project.staging),
    promotionOnly: !onStaging && Boolean(project.production?.promotionOnly),
    onPromote: canPromote
      ? () =>
          setPromote({ open: true, releaseId: onStaging ? deployment.liveReleaseId : undefined })
      : undefined,
    onAddStaging: () => setAddStagingOpen(true),
    onRemoveStaging: () =>
      confirm({
        title: `Remove ${record.name}'s staging`,
        confirmLabel: "Remove staging",
        subject: {
          mark: <ProjectMark deployment={deployment} size="sm" />,
          name: `${record.name} · staging`,
          facts: url ? hostOf(url) : undefined,
        },
        description: (
          <>
            <p>
              Staging&apos;s containers, its route and the volumes adding staging created are
              removed. Production is not touched, and neither is an image production was promoted
              from.
            </p>
            <p>Staging can be added again; it starts from production&apos;s settings then.</p>
          </>
        ),
        action: async () => {
          await del(`${base}/environments/${deployment.environmentId}`, {
            body: { volumes: true },
          })
        },
        onDone: () => {
          project.selectEnvironment("production")
          project.refresh()
          router.push(base)
        },
      }),
  })
  // These pages have their own command. The deployment is still available
  // from the project menu, including a link to a run in progress.
  const pageCommand =
    pathname.endsWith("/stack/sources") ||
    pathname.endsWith("/assistant") ||
    pathname.includes("/settings/domains/record/")
  const command = pageCommand ? undefined : projectCommand(verbs)
  const menu = verbs.filter((verb) => verb !== command)

  // The template's definition is already read here, so the stack is asked
  // for only where the template names one.
  const stack = useStackState(project.projectId, Boolean(project.blueprint?.stack))
  useProjectNavScope({
    deployment,
    name: record.name,
    archived: project.archived,
    pendingKinds: project.configuration?.pending.changes.map((change) => change.kind),
    stack: Boolean(stack.data),
  })

  const domain = project.operations?.domains.domains.find((route) => route.hostname === hostOf(url))

  if (workbench) {
    // No `PageContext` here: the page's strip (`WorkbenchHeader`) says the
    // `h1`, the project's name as every page of the project says it, and a
    // second one here named the page twice to a screen reader.
    return (
      <Page ref={column} fill="workspace">
        {children}
        {dialog}
      </Page>
    )
  }

  return (
    <Page
      ref={column}
      fill={fill || (held ? "xl" : undefined)}
      className={cn(fill && "gap-0 pb-0 md:gap-0 md:pb-0")}
    >
      {/* No back link: the rail leads back to the fleet and the header is
          the page's first line (deploy-header.spec). MOB-14 asks for one;
          that is the operator's call, since this is the reference header. */}
      <PageContext title={record.name} />

      <IdentityHeader
        label={`About ${record.name}`}
        slot="project-header"
        logo={<ProjectMark deployment={deployment} product={project.product} />}
        title={<Address deployment={deployment} url={url} domain={domain} />}
        state={
          <ProjectStatus
            summary={deployment}
            runtime={runtime}
            archived={project.archived}
            live={Boolean(activeRun)}
          />
        }
        command={
          <>
            {inlineEnvironment && <EnvironmentSwitch />}
            {/* Staging's way to production is its own button: it is the step
                staging exists for, not one more item in the menu. On a phone
                the row is the address's and the command's, and the menu
                carries Promote instead. */}
            {inlineEnvironment &&
              onStaging &&
              canPromote &&
              deployment.liveReleaseId &&
              !activeRun && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setPromote({ open: true, releaseId: deployment.liveReleaseId })}
                >
                  <ArrowCircleUp className="size-3.5" />
                  Promote
                </Button>
              )}
            {command &&
              (command.key === "view" && activeRun ? (
                <Button size="sm" asChild>
                  <Link href={`${base}/runs/${activeRun.id}`}>
                    {command.label} <ArrowRight className="size-3.5" />
                  </Link>
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={command.disabled}
                  pending={project.starting === command.key}
                  onClick={command.run}
                >
                  <command.icon className="size-3.5" />
                  {project.starting === command.key ? command.progressive : command.label}
                </Button>
              ))}
          </>
        }
        menu={menu.length > 0 && <VerbMenu verbs={menu} label="Deployment actions" />}
        facts={
          <>
            <SourceFact
              deployment={deployment}
              record={record}
              configuration={project.configuration}
              blueprint={project.blueprint}
            />
            <BranchFact deployment={deployment} record={record} />
            <RuntimeFact deployment={deployment} configuration={project.configuration} />
            {project.liveRelease && (
              <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
                <span className="numeric shrink-0 text-foreground">
                  Release #{project.liveRelease.number}
                </span>
                <ReleaseLine
                  run={project.liveRun}
                  activatedAt={project.liveRelease.activatedAt}
                  promotion={project.liveRelease.promotion}
                />
              </span>
            )}
            <AutoDeployFact
              reading={project.gitWatch && autoDeployReading(project.gitWatch)}
              href={`${base}/settings/general#automatic-deployment`}
            />
          </>
        }
      />

      {/* On a phone the header's row has no room for the switch beside the
          command, so it takes a row of its own under the facts. */}
      {!inlineEnvironment && project.staging && (
        <EnvironmentSwitch className={fill ? "mt-3 mb-1" : "-mt-2"} />
      )}
      {children}
      {dialog}
      <DeployVersionDialog open={versionOpen} onOpenChange={setVersionOpen} />
      <AddStagingDialog open={addStagingOpen} onOpenChange={setAddStagingOpen} />
      {project.staging && project.production && (
        <PromoteDialog
          open={promote.open}
          onOpenChange={(open) => setPromote((current) => ({ ...current, open }))}
          projectId={project.projectId}
          projectName={record.name}
          productionId={project.production.id}
          stagingId={project.staging.id}
          remote={deployment.sourceRemote}
          initialReleaseId={promote.releaseId}
        />
      )}
      <PullRequestPicker
        open={testPullOpen}
        onOpenChange={setTestPullOpen}
        projectId={project.projectId}
        projectName={record.name}
      />
      <DuplicateProjectDialog open={duplicateOpen} onOpenChange={setDuplicateOpen} />
    </Page>
  )
}

/** Runs and comparisons open outside the project layout but keep its navigation. */
export function useStandaloneProjectNav(projectId: number, project?: ProjectDetail) {
  const stackOf = useTemplateStack(project?.deployment.sourceTemplate)
  const stack = useStackState(projectId, Boolean(stackOf))
  useProjectNavScope(
    project && {
      deployment: project.deployment,
      name: project.project.name,
      archived: Boolean(project.project.archivedAt),
      stack: Boolean(stack.data),
    },
  )
}

/**
 * The rail's third level: inside Deployments, inside this project. It is
 * registered by the page because the three things the rail cannot read off
 * the URL are in the page's hands — what the project is called, that a game
 * server has two pages nothing else has, and that its configuration has moved
 * on from what is live. The project's own pages register it from the shell,
 * and a run's page — outside the project layout, but one of its Deployments —
 * registers the same panel, so opening a run keeps the rail the reader came
 * from.
 *
 * Each settings page that holds a saved change not yet live carries the mark
 * the group label has always had, so the reader lands on the page with the
 * change rather than on the group; `pendingKinds` are the kinds of those
 * changes, where the caller has read them. `stack` is whether the server
 * answered for this project's stack, which is what earns the Stack page its
 * row.
 */
function useProjectNavScope(
  project:
    | {
        deployment: DeploymentSummary
        name: string
        archived: boolean
        pendingKinds?: string[]
        stack?: boolean
      }
    | undefined,
) {
  let scope: NavScope | null = null
  if (project) {
    const { deployment, name, archived, pendingKinds = [], stack = false } = project
    const base = `/deploy/${deployment.id}`
    const pending = Boolean(deployment.pendingChanges) && !archived
    const pendingPages = new Set(
      pending
        ? pendingKinds.flatMap((kind) => {
            const page = PENDING_KIND_PAGE[kind]
            return page ? [page.split("#")[0]] : []
          })
        : [],
    )
    scope = {
      path: base,
      title: name,
      mark: <ProjectMark deployment={deployment} size="xs" />,
      groups: [
        {
          items: PROJECT_NAV.filter(
            (entry) => (!entry.game || deployment.profile === "game") && (!entry.stack || stack),
          ).map((entry) => ({
            title: entry.title,
            href: `${base}${entry.path}`,
            icon: entry.icon,
          })),
        },
        {
          label: "Settings",
          pending,
          items: PROJECT_SETTINGS_NAV.map((entry) => ({
            title: entry.title,
            href: `${base}${entry.path}`,
            icon: entry.icon,
            pending: pendingPages.has(entry.path),
          })),
        },
      ],
    }
  }
  useNavScope(scope)
}

/**
 * Where the project answers, as the identity line's title: the address with
 * its certificate's state in the lock's colour — the one reading a visitor's
 * browser would show before anything else — or, with no address, what it is
 * instead.
 */
function Address({
  deployment,
  url,
  domain,
}: {
  deployment: DeploymentSummary
  url?: string
  domain?: DeploymentDomainRoute
}) {
  if (!url) {
    if (!deployment.liveReleaseId)
      return <span className="truncate text-muted-foreground">Not deployed yet</span>
    return (
      <span className="truncate">
        Private service
        {deployment.internalPort && (
          <span className="font-id text-body leading-none font-normal text-muted-foreground">
            {" "}
            :{deployment.internalPort}
          </span>
        )}
      </span>
    )
  }
  const https = url.startsWith("https:")
  const Lock = https ? LockClosed : LockOpen
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      // A block of its own on a phone, where the title is one: inline, it sat on
      // the baseline of a taller line and off the centre of its row.
      className="inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-sm focus-ring hover:underline max-sm:flex max-sm:w-fit"
    >
      <span title={domain ? CERTIFICATE_LABEL[domain.certificate] : undefined} className="flex">
        <Lock
          aria-hidden
          className={cn(
            "size-3.5 shrink-0",
            !https || !domain
              ? "text-muted-foreground"
              : domain.certificate === "valid"
                ? "text-success"
                : domain.certificate === "expiring"
                  ? "text-warning"
                  : domain.certificate === "expired" || domain.certificate === "missing"
                    ? "text-destructive"
                    : "text-muted-foreground",
          )}
        />
      </span>
      <span className="truncate">{hostOf(url)}</span>
      {/* The lock's colour is the certificate's state; this is it in words. */}
      <span className="sr-only">
        {domain ? `, ${CERTIFICATE_LABEL[domain.certificate]}` : https ? "" : ", not encrypted"}
      </span>
      {/* On a phone the command shares this row, and the address needs the width. */}
      <External aria-hidden className="size-3.5 shrink-0 text-muted-foreground max-sm:hidden" />
    </a>
  )
}

/** One fact of the identity line, opening on the mark of what it names. */
function Fact({
  mark,
  mono,
  className,
  children,
}: {
  mark?: React.ReactNode
  mono?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <span className={cn("inline-flex max-w-full min-w-0 items-center gap-1.5", className)}>
      {mark}
      <span className={cn("truncate", mono && "font-id")}>{children}</span>
    </span>
  )
}

/**
 * Where the project comes from: the repository on its forge's mark, the image
 * as the product it is, the stack, the template by its own name, a checkout
 * on this server as a folder.
 */
function SourceFact({
  deployment,
  record,
  configuration,
  blueprint,
}: {
  deployment: DeploymentSummary
  record: DeployProject
  configuration?: DeploymentEnvironmentConfiguration
  blueprint?: BlueprintDetail
}) {
  const product = sourceProduct(deployment, configuration?.source)
  const glyph = hasProductLogo(product) ? <ProductGlyph id={product} /> : undefined
  switch (deployment.sourceKind) {
    case "git":
      return (
        <Fact mark={glyph} mono className="text-foreground">
          {deployment.sourceRepository ||
            configuration?.identity?.repository ||
            configuration?.source?.url ||
            record.repoPath}
        </Fact>
      )
    case "local":
      return (
        <Fact mark={<FolderClosed aria-hidden className="size-3.5 shrink-0" />} mono>
          {configuration?.source?.localPath || record.repoPath}
        </Fact>
      )
    case "image":
      return (
        <Fact mark={glyph} mono className="text-foreground">
          {deployment.sourceRepository || deployment.sourceRef}
        </Fact>
      )
    case "compose":
      return (
        <Fact mark={glyph}>
          Compose
          {deployment.serviceCount ? ` · ${deployment.serviceCount} services` : " stack"}
        </Fact>
      )
    case "blueprint":
      return (
        <Fact mark={glyph}>
          {blueprint?.name ?? deployment.sourceRepository?.split("@")[0] ?? "Template"} template
        </Fact>
      )
    default:
      return null
  }
}

/**
 * The tracked branch belongs beside its repository. The exact live commit is
 * read in the Overview's wiring and deployment history rather than repeated
 * in the shared header on every settings page.
 */
function BranchFact({
  deployment,
  record,
}: {
  deployment: DeploymentSummary
  record: DeployProject
}) {
  if (deployment.sourceKind !== "git" && deployment.sourceKind !== "local") return null
  return (
    <BranchChip
      branch={deployment.sourceRef || record.branch || "main"}
      className="max-w-40 py-0 leading-4"
    />
  )
}

/**
 * What a repository runs as: the framework detection found on the language's
 * own mark, else the language and its version, a Dockerfile as Docker, a static
 * site on nginx. Railpack names the provider only when the build specifies one.
 * The version and package manager are read where they are set, in Settings → Build.
 * An image, a stack and a template already said what they are in the source
 * fact.
 */
function RuntimeFact({
  deployment,
  configuration,
}: {
  deployment: DeploymentSummary
  configuration?: DeploymentEnvironmentConfiguration
}) {
  if (deployment.sourceKind !== "git" && deployment.sourceKind !== "local") return null
  const build = configuration?.build
  const method = build?.method ?? deployment.buildMethod
  const recipe = build?.recipe ?? deployment.recipe
  const framework = build?.framework ?? deployment.framework
  const product = buildMethodProduct(method, {
    recipe,
    packageManager: build?.packageManager,
    railpackProvider: build?.railpackProvider,
  })
  const mark = hasProductLogo(product) ? <ProductGlyph id={product} /> : undefined
  if (method === "recipe" && recipe) {
    const version =
      recipe === "python"
        ? build?.pythonVersion
        : recipe === "go"
          ? build?.goVersion
          : recipe === "node"
            ? build?.nodeVersion
            : recipe === "php"
              ? build?.phpVersion
              : recipe === "java"
                ? build?.javaVersion
                : recipe === "dotnet"
                  ? build?.dotnetVersion
                  : undefined
    return (
      <Fact mark={mark}>
        {framework
          ? frameworkLabel(framework)
          : [RECIPE_SHORT[recipe], version].filter(Boolean).join(" ")}
      </Fact>
    )
  }
  if (method === "railpack" && build?.railpackProvider) {
    return (
      <Fact mark={mark}>
        {BUILD_METHOD_SHORT.railpack} ({railpackProviderLabel(build.railpackProvider)})
      </Fact>
    )
  }
  if (method === "static") return <Fact mark={mark}>Static on nginx</Fact>
  if (method === "dockerfile") return <Fact mark={mark}>{BUILD_METHOD_SHORT.dockerfile}</Fact>
  return null
}

/**
 * The live release's age stays visible, and says so only when it got there by
 * a rollback or a promotion; who shipped it is read with that deployment's
 * full provenance in the history. A staging release promoted from a pull
 * request's preview names the pull request and its commit, since that is
 * the code staging is running.
 */
function ReleaseLine({
  run,
  activatedAt,
  promotion,
}: {
  run?: DeploymentEngineRun
  activatedAt?: string
  promotion?: DeploymentPromotion
}) {
  // On the single line of phone facts, keep the release number ahead
  // of the timestamp. The overview carries the full release history.
  if (!run)
    return activatedAt ? (
      <span className="truncate max-sm:hidden">{relativeTime(activatedAt)}</span>
    ) : null
  const origin =
    run.operation === "promote" ? promotionOrigin(promotion ?? runPromotion(run)) : undefined
  return (
    <span className="truncate max-sm:hidden" data-slot="release-line">
      {run.operation === "rollback" && "rolled back "}
      {run.operation === "promote" &&
        (origin?.kind === "preview" ? (
          <>
            promoted from {origin.from}
            {origin.sha && <span className="font-mono"> ({origin.sha})</span>}{" "}
          </>
        ) : (
          "promoted "
        ))}
      {relativeTime(run.endedAt ?? run.requestedAt)}
    </span>
  )
}

/** Whether the branch deploys itself, as a way to the setting that decides it. */
function AutoDeployFact({
  reading,
  href,
}: {
  reading?: ReturnType<typeof autoDeployReading>
  href: string
}) {
  if (!reading) return null
  return (
    <Link
      href={href}
      // Auto-deploy on is the answer a project is expected to give: a phone's
      // one line of facts leaves it out and keeps the ones that differ.
      className={cn("flex rounded-sm focus-ring", reading.tone === "running" && "max-sm:hidden")}
      aria-label={`${reading.label} · automatic deployment settings`}
    >
      <Status tone={reading.tone} label={reading.label} />
    </Link>
  )
}
