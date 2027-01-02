import { Archive, CloudUpload, Layers } from "@/components/icons"
import { cn } from "@/lib/utils"
import type { BackupJob, BackupResource, Container } from "@/lib/types"
import { useProjects } from "@/hooks/use-projects"
import { DashboardMark } from "@/components/logo"
import { ProjectMark, ProjectMarkOf } from "@/components/project-mark"
import {
  ProductLogo,
  ProductLogos,
  containerProduct,
  containerProducts,
} from "@/components/product-logo"
import { rcloneProduct, rcloneService, sftpPlace } from "@/components/backups/shared"

/**
 * What a backup protects and where it goes, drawn as the products they are
 * (§14): a database as its engine, a proxy's configuration as nginx or Caddy,
 * a repository as git, a volume as the product of the container that keeps
 * its data there, a stack as its services' products overlapping, the
 * dashboard as its own mark — and a job's destination as the service it
 * writes to.
 *
 * The coverage report names things rather than images, so volumes and stacks
 * are joined to the container list: a volume's detail says which containers
 * mount it, a stack's containers carry its name. A container whose image
 * names no product is none, and neither is the volume it mounts — those keep
 * the kind's glyph on the same tile rather than a guessed logo. A deployment
 * is its project (`ProjectMark`), its website's icon first.
 */

const ENGINE: Record<string, string> = { postgres: "postgresql" }

/** A saved connection's driver, the first word of its coverage detail. */
function engineOf(resource: BackupResource) {
  return engineProduct((resource.detail ?? "").split(" · ")[0])
}

/** A database driver as the engine's product: a dump in a run's manifest names its driver. */
export function engineProduct(driver: string) {
  const key = driver.trim().toLowerCase()
  return ENGINE[key] ?? key
}

export function resourceProducts(
  resource: BackupResource,
  containers: Container[],
  resources: BackupResource[],
): string[] {
  switch (resource.kind) {
    case "proxy":
      return [resource.id === "caddy" ? "caddy" : "nginx-static"]
    case "database":
      return [engineOf(resource)]
    case "repository":
      return ["git"]
    case "stack": {
      const members = containers.filter((c) => c.composeStack === resource.name)
      const named = containerProducts(members).filter((id) => id !== "docker")
      return named.length > 0 ? named : ["docker-compose"]
    }
    case "volume": {
      const users = (resource.detail ?? "")
        .replace(/^Mounted by /, "")
        .split(", ")
        .filter(Boolean)
      const ids = users.flatMap((name) => {
        const container = containers.find((c) => c.name === name)
        const product = container ? containerProduct(container) : undefined
        if (product && product !== "docker") return [product]
        // A database container is often run from a bare image id, and its
        // saved connection is named after it: the engine is the product.
        const database = resources.find((r) => r.kind === "database" && r.name === name)
        return database ? [engineOf(database)] : []
      })
      return [...new Set(ids)]
    }
    default:
      return []
  }
}

/**
 * What a job covers, as products: the resources whose coverage names it, and
 * the saved databases it dumps — a dump covers a connection, not a path.
 */
export function jobProducts(
  job: BackupJob,
  resources: BackupResource[],
  containers: Container[],
): string[] {
  return [
    ...new Set(
      resources
        .filter(
          (r) =>
            r.coveredBy.some((c) => c.jobId === job.id) ||
            (r.connectionId !== undefined && job.databaseDumps?.includes(r.connectionId)),
        )
        .flatMap((r) => resourceProducts(r, containers, resources)),
    ),
  ]
}

/** The project of a deployment the job covers, which leads its mark. */
export function jobProject(job: BackupJob, resources: BackupResource[]) {
  return resources.find(
    (r) => r.kind === "deployment" && r.coveredBy.some((c) => c.jobId === job.id),
  )?.projectId
}

/**
 * Several marks in the room of one, as Messages draws a group: the first
 * stands over the second, and past two the second is how many more. A row
 * then keeps one tile's width whatever the job covers, so every name in the
 * list starts on one line and none stands a tile's width from its mark.
 */
function MarkGroup({ lead, ids, ring }: { lead?: React.ReactNode; ids: string[]; ring?: string }) {
  const marks = [lead, ...ids].filter(Boolean)
  const draw = (mark: React.ReactNode) =>
    typeof mark === "string" ? (
      <ProductLogo id={mark} size="sm" className={cn("bg-control ring-3", ring)} />
    ) : (
      <span className={cn("flex rounded-md ring-3", ring)}>{mark}</span>
    )
  return (
    <span aria-hidden className="relative isolate block size-8 shrink-0">
      <span className="absolute top-0 left-0 z-raised origin-top-left scale-[0.66]">
        {draw(marks[0])}
      </span>
      {marks.length === 2 ? (
        <span className="absolute right-0 bottom-0 origin-bottom-right scale-[0.66]">
          {draw(marks[1])}
        </span>
      ) : (
        <span className="numeric absolute right-0 bottom-0 grid size-5 place-items-center rounded-sm bg-control text-micro font-medium text-muted-foreground">
          +{marks.length - 1}
        </span>
      )}
    </span>
  )
}

/**
 * A job as what it covers: its products, led by the project of a deployment
 * it covers, and the archive's glyph on the tile where nothing names one.
 * `lg` is the identity line's 48px tile, over a stack of the 40px ones.
 */
export function JobMark({
  products,
  project,
  size = "sm",
  ring,
}: {
  products: string[]
  project?: number
  size?: "sm" | "lg"
  /** The ground a stack of marks sits on, as `ProductLogos` takes it. */
  ring?: string
}) {
  const deployment = useProjects(Boolean(project)).get(project ?? 0)
  if (deployment && products.length === 0)
    return <ProjectMark deployment={deployment} size={size} />
  if (deployment || products.length > 1) {
    const lead = deployment && (
      <ProjectMark deployment={deployment} size={size === "lg" ? "md" : "sm"} />
    )
    return size === "lg" ? (
      <ProductLogos lead={lead} ids={products} size="md" ring={ring} />
    ) : (
      <MarkGroup lead={lead} ids={products} ring={ring} />
    )
  }
  return <ProductLogo id={products[0]} size={size} fallback={Archive} />
}

const KIND_GLYPH = {
  volume: Archive,
  stack: Layers,
  deployment: CloudUpload,
} as const

/** A thing on the server as its product, or its kind's glyph on the same tile. */
export function ResourceMark({
  ids,
  kind,
  project,
  ring,
}: {
  ids: string[]
  kind: BackupResource["kind"]
  /** The project a deployment is (`BackupResource.projectId`). */
  project?: number
  /** The ground a stack of marks sits on, as `ProductLogos` takes it. */
  ring?: string
}) {
  if (kind === "dashboard") return <DashboardMark />
  if (ids.length > 1) return <ProductLogos ids={ids} ring={ring} />
  const tile = (
    <ProductLogo
      id={ids[0]}
      size="sm"
      fallback={KIND_GLYPH[kind as keyof typeof KIND_GLYPH] ?? Archive}
    />
  )
  return <ProjectMarkOf projectId={project} size="sm" fallback={tile} />
}

/**
 * Where a job's archives go, where that is a product: Backblaze as itself, and
 * an S3 bucket as the provider its endpoint names. S3 is a protocol a dozen
 * providers speak, so the protocol alone is no one company's — but a job with
 * no endpoint is Amazon's, because that is where the SDK sends it, and an
 * endpoint on `r2.cloudflarestorage.com` is Cloudflare's. A host that names
 * nothing, and a directory on this server, keep glyphs.
 */
export function destinationProduct(job: BackupJob) {
  if (job.targetKind === "rclone") return rcloneProduct(job.target.remoteType)
  if (job.targetKind === "b2") return "backblaze"
  if (job.targetKind !== "s3") return undefined
  const host = (job.target.endpoint ?? "").trim().toLowerCase()
  if (!host) return "aws"
  return S3_HOSTS.find(([word]) => host.includes(word))?.[1]
}

const S3_HOSTS: [string, string][] = [
  ["amazonaws.com", "aws"],
  ["cloudflarestorage.com", "cloudflare"],
  ["backblazeb2.com", "backblaze"],
  ["googleapis.com", "google-cloud"],
  ["minio", "minio"],
]

const SERVICE: Record<string, string> = {
  aws: "Amazon S3",
  cloudflare: "Cloudflare R2",
  backblaze: "Backblaze B2",
  "google-cloud": "Google Cloud Storage",
  minio: "MinIO",
}

/** One place archives land: a directory here, or a bucket somewhere else. */
export type Destination = {
  key: string
  /** Whether the copy leaves this server — the question a backup exists to answer. */
  offsite: boolean
  /** Who holds it: the provider, or this server's own disk. */
  service: string
  /** The bucket, or the directory. */
  place: string
  product?: string
  jobs: BackupJob[]
}

/**
 * The places a set of jobs write to, each once: two jobs into one bucket are
 * one bucket. In the order the jobs are given, so the worst job's place leads.
 */
export function destinations(jobs: BackupJob[]): Destination[] {
  const out = new Map<string, Destination>()
  for (const job of jobs) {
    const product = destinationProduct(job)
    const offsite = job.targetKind !== "local"
    const place = destinationPlace(job)
    const endpoint =
      job.targetKind === "rclone"
        ? (job.target.remoteType ?? "")
        : (job.targetKind === "sftp"
            ? `${job.target.host ?? ""}:${job.target.port ?? 22}`
            : (job.target.endpoint ?? "")
          ).trim()
    const key = `${job.targetKind}:${endpoint}:${place}`
    const known = out.get(key)
    if (known) {
      known.jobs.push(job)
      continue
    }
    out.set(key, {
      key,
      offsite,
      place,
      product,
      service: !offsite
        ? "This server's disk"
        : job.targetKind === "sftp"
          ? `SFTP · ${job.target.host ?? ""}`
          : job.targetKind === "rclone"
            ? rcloneService(job.target.remoteType)
            : ((product && SERVICE[product]) ?? `S3 · ${endpoint.replace(/^https?:\/\//, "")}`),
      jobs: [job],
    })
  }
  return [...out.values()]
}

/** Where in a destination a job writes: the bucket, or the directory. */
function destinationPlace(job: BackupJob): string {
  switch (job.targetKind) {
    case "local":
      return job.target.path ?? ""
    case "sftp":
      return sftpPlace(job)
    case "rclone":
      return job.target.path || "/"
    default:
      return job.target.bucket ?? ""
  }
}
