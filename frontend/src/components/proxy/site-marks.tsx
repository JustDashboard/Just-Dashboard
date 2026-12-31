import { CornerUpRight, FileText, FolderOpen, Globe, ShieldCheck } from "@/components/icons"
import type { SiteUpstreamHealth, VHost } from "@/lib/types"
import { ProductGlyph, ProductLogo } from "@/components/product-logo"
import { Status } from "@/components/status-dot"
import { compactCount } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { SiteTrafficReading } from "@/lib/types"
import { errorRateTone, share, trafficLabel } from "@/components/proxy/site-traffic"
import { Tag } from "@/components/tag"
import { certPathProduct, siteProduct } from "@/components/proxy/marks"
import { routeProduct, type Backend } from "@/components/proxy/site-backend"
import { FEATURE_LABEL, isLeftover } from "@/components/proxy/site-details"
import { isDown } from "@/components/proxy/site-filters"
import { projectProduct } from "@/components/deploy/vocabulary"
import { ProjectFavicon, projectFavicon } from "@/components/project-mark"
import { useProjects } from "@/hooks/use-projects"
import { MonoValue } from "@/components/wire/mono-value"

const BACKEND_GLYPH = { app: Globe, files: FolderOpen, redirect: CornerUpRight, config: FileText }

type Destination = Pick<Backend, "product" | "projectId">

// The fleet is shared across the page. A missing or failed website icon
// still leaves the template, image or framework the deployment identified.
export function destinationMark(
  { product, projectId }: Destination,
  projects: ReturnType<typeof useProjects>,
) {
  const deployment = projectId ? projects.get(projectId) : undefined
  return { deployment, named: routeProduct(product, deployment && projectProduct(deployment)) }
}

/** A site's mark in a line, where the surrounding reading owns its tile. */
export function RouteGlyph({
  product,
  projectId,
  fallback,
  className,
}: Destination & { fallback: React.ReactNode; className?: string }) {
  const { deployment, named } = destinationMark(
    { product, projectId },
    useProjects(Boolean(projectId)),
  )
  return (
    <ProjectFavicon
      deployment={deployment}
      className={className}
      fallback={named ? <ProductGlyph id={named} className={className} /> : fallback}
    />
  )
}

/**
 * The application leads, with its engine in the corner. For an unnamed
 * destination the engine owns the tile and the corner can say what it does.
 */
export function RouteMark({ vhost, backend }: { vhost: Pick<VHost, "kind">; backend: Backend }) {
  const { deployment, named } = destinationMark(backend, useProjects(Boolean(backend.projectId)))
  const engine = siteProduct(vhost)
  const primary = named ?? engine
  const Kind = BACKEND_GLYPH[backend.kind]
  const corner =
    primary !== engine ? (
      <ProductGlyph id={engine} className="size-3" />
    ) : backend.kind !== "app" ? (
      <Kind aria-hidden className="size-3 text-muted-foreground" />
    ) : null
  return (
    <span data-slot="site-mark" className="relative flex shrink-0">
      <ProductLogo id={primary} favicon={projectFavicon(deployment)} fallback={Kind} />
      {corner && (
        <span className="absolute -right-1 -bottom-1 flex size-4.5 items-center justify-center rounded-check bg-control ring-2 ring-[var(--panel-ground,var(--background))]">
          {corner}
        </span>
      )}
    </span>
  )
}

/**
 * A site's last hour in words, as the Overview's routes and the Sites rows
 * both say it: "295 req/h · 1.0% 5xx", in the warning or danger ink when the
 * 5xx share says so. The Sites rows drew a growing bar against the busiest
 * site's beside the count; a list row's reading is words, and the Traffic
 * sort is what ranks them.
 */
export function HourWords({
  hour,
  compact,
  className,
}: {
  hour: SiteTrafficReading
  /** The requests alone, the 5xx share only where it is loud: for a narrow row's second line. */
  compact?: boolean
  className?: string
}) {
  const tone = errorRateTone(hour.errorRate)
  return (
    <span
      data-slot="site-hour"
      className={cn(
        "numeric text-hint whitespace-nowrap",
        tone === "danger"
          ? "text-destructive"
          : tone === "warning"
            ? "text-warning"
            : "text-muted-foreground",
        className,
      )}
      title={`${hour.requests.toLocaleString()} requests in the last hour, ${share(hour.errorRate)} answered 5xx`}
    >
      {compact && tone === "default" ? `${compactCount(hour.requests)} req/h` : trafficLabel(hour)}
    </span>
  )
}

/**
 * A site's two states, as the overview's list and the Sites cards both draw
 * them: whether it is on TLS and by whose certificate, and whether it is
 * serving. Declared once so the two pages cannot disagree about a site.
 */

/** On TLS, with Let's Encrypt drawn as itself where the site points at certbot's live directory. */
export function SiteTLS({ vhost }: { vhost: VHost }) {
  if (!vhost.tls)
    return vhost.enabled && vhost.upstreams.length > 0 ? (
      <Status verdict="warning" label="plain HTTP" />
    ) : (
      <span className="text-xs text-muted-foreground">plain HTTP</span>
    )
  const product = certPathProduct(vhost.certPath)
  if (!product) return <Status state="active" label="TLS" icon={ShieldCheck} />
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap">
      <ProductGlyph id={product} />
      <span>TLS</span>
    </span>
  )
}

/**
 * Whether the site is serving, said as a state rather than a switch.
 * `unread` is a site a verb changed whose list could not be read again: what
 * `vhost` says is from before the change, so it is not drawn.
 *
 * "serving" is a claim about the engine as well as the file, and is not made
 * where the page knows better. `stopped` is a site whose engine is not
 * running, which serves nothing whatever its file says; `unloaded` is a site
 * a verb changed that nginx did not reload, so a running nginx still has it
 * as it was; and `notLive` is what nginx itself shows of that — the file
 * changed since the configuration it is running was loaded — in words such
 * as "saved, not live". A route its deployment left is `leftover` whatever
 * else is true of it, since removing it is what there is to do.
 */
export function ServingStatus({
  vhost,
  engine,
  busy,
  unread,
  stopped,
  unloaded,
  notLive,
}: {
  vhost: VHost
  engine?: string
  busy?: string
  unread?: boolean
  stopped?: boolean
  unloaded?: boolean
  notLive?: string
}) {
  if (busy) return <Status state="activating" label={`${busy}…`} />
  if (unread) return <Status tone="unknown" label="not read back" />
  if (vhost.broken === "dangling") return <Status verdict="critical" label="broken link" />
  if (vhost.broken === "stale") return <Status verdict="warning" label="stale link" />
  if (stopped) {
    return vhost.enabled ? (
      <Status tone="stopped" label="enabled" />
    ) : (
      <Status state="inactive" label="disabled" />
    )
  }
  if (unloaded) {
    return (
      <Status
        verdict="warning"
        label={vhost.enabled ? "enabled, not reloaded" : "disabled, not reloaded"}
      />
    )
  }
  if (notLive) return <Status verdict="warning" label={notLive} />
  // Before "serving": the route answers, which is the trouble with it. The
  // deployment that wrote it is gone, and a green word beside it read as a
  // site in use.
  if (isLeftover(vhost)) return <Status verdict="warning" label="leftover" />
  if (vhost.enabled && vhost.maintenance) return <Status tone="warning" label="maintenance" />
  if (vhost.kind === "nginx" && !vhost.enabledPath && vhost.enabled) {
    // conf.d: every present .conf file is active and there is nothing to
    // toggle, which "always on" says without offering a control.
    return <Status state="active" label={engine ? `${engine} always on` : "always on"} />
  }
  return vhost.enabled ? (
    <Status state="active" label={engine ? `${engine} enabled` : "serving"} />
  ) : (
    <Status state="inactive" label="disabled" />
  )
}

/**
 * What the rest of the card cannot say about where the site comes from and
 * how nginx reaches it: a name in sites-enabled that does not serve its file,
 * the other names that do, a file the editor will not open because it lives
 * outside the nginx directory, and a file still as its package installed
 * it. Who writes the route is the page's own line (`SiteOriginLine`).
 */
export function SiteNotes({ vhost }: { vhost: VHost }) {
  const link = <span className="font-id">sites-enabled/{vhost.name}</span>
  const target = <MonoValue value={vhost.linkTarget ?? ""} />
  const lines: { key: string; text: React.ReactNode }[] = []
  if (vhost.broken === "dangling") {
    lines.push({
      key: "dangling",
      text: (
        <>
          {link} points at {target}, which is missing, so nginx refuses every reload until the link
          is
          {vhost.layout === "sites-available"
            ? " pointed back at this file or removed."
            : " removed."}
        </>
      ),
    })
  } else if (vhost.broken === "stale") {
    lines.push({
      key: "stale",
      text: vhost.linkTarget ? (
        <>
          {link} points at {target}, so nginx serves that file instead of this one.
        </>
      ) : (
        <>{link} is a separate file rather than a link, so nginx serves that copy instead.</>
      ),
    })
  }
  if (vhost.linkedAs?.length) {
    lines.push({
      key: "linked",
      text: (
        <>
          nginx serves this file through{" "}
          {vhost.linkedAs.map((alias, i) => (
            <span key={alias}>
              {i > 0 && " and "}
              <span className="font-id wrap-anywhere">sites-enabled/{alias}</span>
            </span>
          ))}
          .
        </>
      ),
    })
  }
  if (vhost.resolvesTo) {
    lines.push({
      key: "outside",
      text: (
        <>
          <span className="font-id">
            {vhost.layout}/{vhost.name}
          </span>{" "}
          links to <MonoValue value={vhost.resolvesTo} />, outside the nginx directory, so this page
          does not open it.
        </>
      ),
    })
  }
  if (vhost.package) {
    lines.push({
      key: "package",
      text: (
        <>
          As the <span className="font-id">{vhost.package}</span> package installed it, unchanged
          since.
        </>
      ),
    })
  }
  return lines.map((line) => (
    <p key={line.key} className="text-hint text-muted-foreground">
      {line.text}
    </p>
  ))
}

/** What the site does besides naming and listening, one word each. */
export function SiteFeatures({ vhost }: { vhost: VHost }) {
  if (!vhost.features?.length) return null
  return vhost.features.map((feature) => (
    <Tag key={feature} tone={feature === "maintenance" ? "warning" : "default"}>
      {FEATURE_LABEL[feature]}
    </Tag>
  ))
}

/**
 * How the site's upstreams answered the last health check: a red dot and the
 * failure where one refused or timed out, which is a 502 for its visitors;
 * green where every checked one answered. Nothing where none was checked — a
 * dynamic upstream, or a host where the check does not run.
 */
export function UpstreamHealth({ targets }: { targets: SiteUpstreamHealth[] }) {
  const checked = targets.filter((t) => t.state !== "dynamic")
  if (checked.length === 0) return null
  const down = checked.filter(isDown)
  if (down.length > 0) {
    return (
      <Status
        verdict="critical"
        label={down.length === 1 ? `upstream ${down[0].state}` : `${down.length} upstreams down`}
      />
    )
  }
  const only = checked.length === 1 ? checked[0] : undefined
  return (
    <Status
      verdict="ok"
      label={only?.ms !== undefined ? `upstream up ${only.ms} ms` : "upstreams up"}
    />
  )
}
