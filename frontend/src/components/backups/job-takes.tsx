"use client"

import { Database, FolderOpen } from "@/components/icons"
import type { BackupJob, BackupResource, Container } from "@/lib/types"
import { cn } from "@/lib/utils"
import { ProductLogo } from "@/components/product-logo"
import { ResourceMark, resourceProducts } from "@/components/backups/marks"
import { RESOURCE_KIND_LABEL } from "@/components/backups/shared"

/** One thing a job takes. */
type Source = {
  key: string
  /** What kind of capture it is: a volume, a native dump, a SQLite snapshot. */
  kind: string
  name: string
  detail: string
  mono: boolean
  mark: React.ReactNode
}

/**
 * What a job takes, one source per row: each path as the thing on the server it
 * is, each native dump as its database's engine, each SQLite snapshot as
 * SQLite — its mark, its name, what kind of capture it is and where it is.
 *
 * It was drawn as a picture wired into this server and out to where the job
 * writes until 13 Dec 2026, when the operator took every such diagram out.
 * Where it writes is the identity line's; when it runs is there too.
 *
 * Drawn from the job alone first, and named from the resources report once it
 * lands. Paths get a line of their own so the last component is readable
 * even beside storage or on a narrow phone.
 */
export function JobTakes({
  job,
  resources,
  containers,
}: {
  job: BackupJob
  resources: BackupResource[]
  containers: Container[]
}) {
  const sources = jobSources(job, resources, containers)
  return (
    <ul aria-label={`What ${job.name} takes`} className="min-w-0 space-y-1.5">
      {sources.map((source) => (
        <li key={source.key} className="flex min-w-0 items-center gap-2.5">
          <span className="flex shrink-0">{source.mark}</span>
          <span className="min-w-0 text-body">
            <span className="block truncate font-medium">
              {source.name}
              <span className="font-normal text-muted-foreground"> · {source.kind}</span>
            </span>
            <span
              className={cn(
                "block text-hint wrap-anywhere text-muted-foreground",
                source.mono && "font-mono",
              )}
            >
              {source.detail}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

function jobSources(
  job: BackupJob,
  resources: BackupResource[],
  containers: Container[],
): Source[] {
  const mark = (resource: BackupResource) => (
    <ResourceMark
      kind={resource.kind}
      ids={resourceProducts(resource, containers, resources)}
      project={resource.projectId}
    />
  )
  const paths: Source[] = job.sources.map((path) => {
    // The thing on the server whose directory this is, or that it is inside.
    const resource = resources.find(
      (r) =>
        r.kind !== "database" &&
        r.paths?.some((root) => path === root || path.startsWith(`${root.replace(/\/$/, "")}/`)),
    )
    return {
      key: `path:${path}`,
      kind: resource ? RESOURCE_KIND_LABEL[resource.kind].toLowerCase() : "directory",
      name: resource?.name ?? basename(path),
      detail: path,
      mono: true,
      mark: resource ? mark(resource) : <ProductLogo size="sm" fallback={FolderOpen} />,
    }
  })
  const dumps: Source[] = (job.databaseDumps ?? []).map((id) => {
    const resource = resources.find((r) => r.kind === "database" && r.connectionId === id)
    return {
      key: `dump:${id}`,
      kind: "native dump",
      name: resource?.name ?? `Connection ${id}`,
      detail: resource?.detail ?? "a saved connection",
      mono: false,
      mark: resource ? mark(resource) : <ProductLogo size="sm" fallback={Database} />,
    }
  })
  const snapshots: Source[] = (job.sqlitePaths ?? []).map((path) => ({
    key: `sqlite:${path}`,
    kind: "SQLite snapshot",
    name: basename(path),
    detail: path,
    mono: true,
    mark: <ProductLogo id="sqlite" size="sm" />,
  }))
  return [...dumps, ...paths, ...snapshots]
}

function basename(path: string) {
  return path.replace(/\/+$/, "").split("/").pop() || path
}
