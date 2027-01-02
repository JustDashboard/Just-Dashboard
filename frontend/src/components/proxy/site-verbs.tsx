"use client"

import { useRouter } from "next/navigation"
import {
  ChartActivity,
  CheckCircle,
  Clock,
  CloudUpload,
  Code,
  Copy,
  Database,
  Download,
  External,
  Inspect,
  Logs,
  Pencil,
  Slash,
  Trash,
  Warning,
  Wrench,
} from "@/components/icons"
import { del, downloadUrl, errorMessage } from "@/lib/api"
import { plural } from "@/lib/format"
import { holdNavigation } from "@/lib/link-guard"
import { notify } from "@/lib/toast"
import type { RetiredRoute, VHost } from "@/lib/types"
import type { Verb } from "@/components/verbs"
import { activeOwner, isLeftover, siteOrigin, siteTitle } from "@/components/proxy/site-details"
import { siteHref } from "@/components/proxy/site-tabs"
import { MonoValue } from "@/components/wire/mono-value"

/**
 * A site's verbs, declared once.
 *
 * The table row, the narrow list row and the editor's own header all draw
 * these, so they cannot disagree about what can be done to a site — the
 * pattern `components/verbs.tsx` describes. Two go inline: edit, because it
 * is the daily one, and the raw file, because the form does not own every
 * site. Everything else is a word with a sentence in the menu.
 */

/** The address a visitor would type: the first real name, on the scheme the site serves. */
export function siteUrl(vhost: VHost): string | undefined {
  const name = vhost.serverNames.find((n) => n !== "_" && !n.startsWith("*") && !n.startsWith("~"))
  if (!name) return undefined
  return `${vhost.tls ? "https" : "http"}://${name}`
}

/**
 * Whether the config editor opens the site's file: there is one, and it is
 * inside the proxy's directories. A Docker Caddy route and a link to nothing
 * have no file; a site file linked in from an application's repository is
 * one the editor refuses.
 */
export function opensFile(vhost: VHost): boolean {
  return Boolean(vhost.path) && !vhost.resolvesTo
}

/** Hands the browser a file the API serves as an attachment. */
export function downloadFrom(path: string) {
  const a = document.createElement("a")
  a.href = downloadUrl(path)
  a.download = ""
  a.click()
}

/** The domain to scan, when the site has one and is on TLS. */
export function scanDomain(vhost: VHost): string | undefined {
  if (!vhost.tls) return undefined
  return vhost.serverNames.find((n) => n !== "_" && !n.startsWith("*") && !n.startsWith("~"))
}

/**
 * The site's own page: what it is, its verbs, and its requests and errors
 * read where it is. Every site has one — a Caddy route with no file on the
 * host still has a log to read.
 */
export function sitePath(name: string): string {
  return `/proxy/sites/${encodeURIComponent(name)}`
}

/** The log viewer's address for a file on the host. */
function logHref(path: string) {
  return `/logs?source=${encodeURIComponent(path)}`
}

/**
 * Whether the enable switch applies. It moves a link in sites-enabled and
 * nothing else, so it needs a file in sites-available, not one the form can
 * save: a site file linked in from an application's repository is switched
 * here too. A conf.d host has no sites-enabled to link into, and every file
 * there is active; an empty enabledPath is what says which layout this is. A
 * copy sitting where the link belongs is not replaced by an enable, which
 * says so and changes nothing.
 */
export function siteSwitchable(vhost: VHost): boolean {
  const copied = vhost.broken === "stale" && !vhost.linkTarget
  return (
    vhost.kind === "nginx" &&
    vhost.layout === "sites-available" &&
    Boolean(vhost.enabledPath) &&
    !copied
  )
}

/**
 * Whether Delete applies. It acts by name: sites-available first, then
 * conf.d/<name>, and it removes a sites-enabled entry of that name on the
 * way — so it refuses, and is not offered, where that entry is not the
 * site's own link: a copy nginx serves instead, a link to another site, or a
 * link under another name it would leave pointing at nothing. Nor where the
 * file resolves outside the nginx directory, which the delete does not touch.
 */
export function siteDeletable(vhost: VHost): boolean {
  return (
    !vhost.resolvesTo &&
    ((vhost.formEditable && vhost.broken !== "stale" && !vhost.linkedAs?.length) ||
      (vhost.layout === "conf.d" && vhost.name.endsWith(".conf")))
  )
}

/**
 * A deployment's route that nothing deploys any more: its project deleted
 * (no owner at all) or archived. Delete never applied to a Docker Caddy
 * route, which has no file here, and the route stayed after its project,
 * serving its domain with nothing to remove it. Told by the name deploy
 * gives every route, as the server checks it.
 */
export function siteRetirable(vhost: VHost): boolean {
  return isLeftover(vhost) && !siteDeletable(vhost)
}

/** What tells one site from another: a name stands in more than one directory. */
export const siteKey = (v: VHost) => `${v.kind}:${v.layout ?? ""}:${v.name}`

/** What a link removal asks, from a card or from the overview's finding. */
export function linkRemoval(vhost: VHost) {
  const missing = vhost.broken === "dangling"
  return {
    // The file may come back while this is asked, and then the site it takes down is one that works.
    comesTo: missing ? "missing" : "there",
    title: `Remove sites-enabled/${vhost.name}`,
    confirmLabel: "Remove and reload",
    description: missing ? (
      <p>
        The link points at <MonoValue value={vhost.linkTarget ?? ""} />, which is missing. Removing
        it is what lets nginx load its configuration again; nothing else is deleted.
      </p>
    ) : (
      <p>
        nginx stops reading <MonoValue value={vhost.linkTarget ?? ""} /> once it reloads. The file
        itself stays where it is, but nothing on this page links it back.
      </p>
    ),
  }
}

/** What Remove route asks before it runs. */
export function routeRetirement(vhost: VHost) {
  const names = vhost.serverNames.filter((n) => n && n !== "_")
  return {
    title: `Remove ${siteTitle(vhost)}`,
    confirmLabel: "Remove route",
    description: (
      <p>
        {vhost.owner ? (
          <>
            <b>{vhost.owner.project}</b> is archived and will not write this route again.
          </>
        ) : (
          "The deployment that wrote this route is gone."
        )}{" "}
        {names.length > 0 ? <b>{names.join(", ")}</b> : "It"} stops answering once the engine
        reloads, and the certificate kept only for it is removed with it.
      </p>
    ),
  }
}

/**
 * Removes the route the way a deployment would, with Caddy's certificates
 * for the names only it served. The server refuses one a deployment still
 * writes.
 */
export function retireQuietly(vhost: VHost): Promise<RetiredRoute> {
  return del<RetiredRoute>(`/proxy/vhosts/${encodeURIComponent(vhost.name)}/deployment-route`)
}

/**
 * Removes one route and says how it went. The outcome is announced here, so
 * a confirmation's own "completed" is not added to it.
 */
export async function retireRoute(vhost: VHost): Promise<"reported"> {
  const res = await retireQuietly(vhost)
  const title = siteTitle(vhost)
  if (res.certificateError) {
    notify.warning(`${title} removed, but not its certificate`, {
      description: res.certificateError,
    })
  } else {
    notify.success(`${title} removed`)
  }
  return "reported"
}

/** What Remove all asks before it runs: the domains that stop answering. */
export function leftoverRetirement(leftovers: VHost[]) {
  return {
    title: `Remove ${plural(leftovers.length, "leftover route")}`,
    confirmLabel: leftovers.length === 1 ? "Remove route" : "Remove all",
    description: (
      <>
        <p>
          The deployments that wrote {leftovers.length === 1 ? "this route" : "these routes"} are
          deleted or archived. {leftovers.length === 1 ? "Its domain stops" : "Their domains stop"}{" "}
          answering once the engine reloads, and the certificates kept only for them are removed.
        </p>
        <p className="font-id text-hint break-words">
          <MonoValue value={leftovers.map(siteTitle).join(", ")} />
        </p>
      </>
    ),
  }
}

/**
 * Removes every leftover, one after another since each reloads the engine,
 * and says the whole of how it went once: how many are gone, and each one
 * that is not with the server's reason. One refusal does not stop the rest;
 * they are separate routes.
 */
export async function retireLeftovers(leftovers: VHost[]): Promise<"reported"> {
  const failed: string[] = []
  const uncleaned: string[] = []
  let removed = 0
  for (const vhost of leftovers) {
    try {
      const res = await retireQuietly(vhost)
      removed += 1
      if (res.certificateError) uncleaned.push(`${siteTitle(vhost)}: ${res.certificateError}`)
    } catch (err) {
      failed.push(`${siteTitle(vhost)}: ${errorMessage(err)}`)
    }
  }
  const done = `${plural(removed, "route")} removed`
  if (failed.length > 0) {
    notify.error(
      removed > 0
        ? `${done}, ${failed.length} could not be`
        : `Could not remove ${plural(failed.length, "route")}`,
      undefined,
      { description: failed.join("\n") },
    )
  } else if (uncleaned.length > 0) {
    notify.warning(`${done}, but not every certificate`, {
      description: uncleaned.join("\n"),
      duration: 12_000,
    })
  } else {
    notify.success(done)
  }
  return "reported"
}

/**
 * Whether Rename applies: an nginx site file of its own in sites-available or
 * conf.d. Not a deployment's route, archived or not — a deploy writes that
 * file again by its name — nor a file that resolves elsewhere, which renaming
 * the entry here would not rename.
 */
export function siteRenamable(vhost: VHost): boolean {
  return (
    vhost.kind === "nginx" &&
    Boolean(vhost.path) &&
    !vhost.resolvesTo &&
    !vhost.owner &&
    (vhost.layout === "sites-available" || vhost.layout === "conf.d")
  )
}

/** The verbs that take a site, or its link, off the host. */
const REMOVALS = ["delete", "retire", "unlink"]

export function useSiteVerbs({
  vhost,
  admin,
  busy,
  ambiguous = false,
  traffic = false,
  history = false,
  onEdit,
  onRaw,
  onServed,
  onDuplicate,
  onToggle,
  onMaintenance,
  onPurgeCache,
  onDelete,
  onRename,
  onUnlink,
  onOverride,
  onRetire,
}: {
  vhost: VHost
  admin: boolean
  /** The present participle a row reports while a change is in flight. */
  busy?: string
  /** Another nginx entry has this name, so a verb that acts by name alone could act on it. */
  ambiguous?: boolean
  /**
   * The traffic summary and the configuration history answer on this
   * host. Their pages are another part of the proxy's; a verb to one that
   * is not there would lead nowhere.
   */
  traffic?: boolean
  history?: boolean
  onEdit: (vhost: VHost) => void
  onRaw: (vhost: VHost) => void
  /** Opens the separate file sites-enabled holds under the site's name. */
  onServed: (vhost: VHost) => void
  onDuplicate: (vhost: VHost) => void
  onToggle: (vhost: VHost, enabled: boolean) => void
  /** Turns the site's maintenance page on or off; left out where the verb has no place. */
  onMaintenance?: (vhost: VHost, on: boolean) => void
  /** Empties the site's proxy cache; left out where the verb has no place. */
  onPurgeCache?: (vhost: VHost) => void
  onDelete: (vhost: VHost) => void
  onRename: (vhost: VHost) => void
  onUnlink: (vhost: VHost) => void
  /** Asks first, then opens a deployment's route for editing all the same. */
  onOverride: (vhost: VHost) => void
  /** Removes a deployment's route nothing deploys; left out where the verb has no place. */
  onRetire?: (vhost: VHost) => void
}): Verb[] {
  const router = useRouter()
  const go = (href: string) => {
    if (!holdNavigation(href)) router.push(href)
  }
  const verbs: Verb[] = []
  // A deployment writes its route again on every deploy: an edit made here
  // is lost then, and a disable or a delete takes the application offline
  // behind the deployment's back. Its verbs lead to the deployment instead,
  // and editing anyway is one confirmation away.
  const owner = activeOwner(vhost)
  // The form writes a site back only where it read it from; a conf.d file on
  // a Debian host, or one only in sites-enabled, it would save beside the
  // original under the same server names.
  const form = vhost.formEditable && admin && !owner
  // A Docker Caddy route has no file on the host: its config lives inside
  // the container and is owned by the deployment that made it. Nor has a
  // link to nothing.
  const hasFile = opensFile(vhost)
  const url = siteUrl(vhost)
  const domain = scanDomain(vhost)
  // A separate file sitting in sites-enabled under the site's name: that
  // copy is what nginx serves, not the file the card describes.
  const copied = vhost.broken === "stale" && !vhost.linkTarget
  // A link in sites-enabled that no site's switch owns: one to nothing, or
  // one to a file kept outside sites-available.
  const strayLink =
    vhost.broken === "dangling" || (vhost.layout === "sites-enabled" && Boolean(vhost.enabledPath))

  if (owner) {
    verbs.push({
      key: "deployment",
      label: "Open deployment",
      icon: CloudUpload,
      inline: true,
      run: () => go(`/deploy/${owner.projectId}`),
    })
  }
  if (form) {
    verbs.push({
      key: "edit",
      label: "Edit",
      icon: Pencil,
      inline: true,
      disabled: Boolean(busy),
      run: () => onEdit(vhost),
    })
  }
  if (hasFile) {
    verbs.push({
      key: "raw",
      label: admin && !owner ? "Raw config" : "View config",
      icon: Code,
      inline: true,
      run: () => onRaw(vhost),
    })
  }
  if (copied && vhost.enabledPath) {
    verbs.push({
      key: "served",
      label: "Served copy",
      icon: Code,
      run: () => onServed(vhost),
    })
  }
  if (url) {
    verbs.push({
      key: "open",
      label: "Open site",
      icon: External,
      run: () => window.open(url, "_blank", "noopener,noreferrer"),
    })
  }
  if (domain && admin) {
    verbs.push({
      key: "scan",
      label: "TLS report",
      icon: Inspect,
      run: () => go(`/proxy/tls?domain=${encodeURIComponent(domain)}`),
    })
  }
  // The site's logs on its own page, where they are read as its requests
  // and its errors rather than as a file on the host Logs page.
  verbs.push({
    key: "log",
    label: "Logs",
    icon: Logs,
    run: () => go(`${sitePath(vhost.name)}?tab=logs`),
  })
  // The files the site really writes to, as its file and nginx.conf name
  // them, for reading them whole on the host Logs page. The listing keeps
  // only the ones the Logs page lists, so a site that logs nowhere the page
  // can open has no such verb.
  const accessLog = vhost.accessLog
  if (accessLog) {
    verbs.push({
      key: "access-log",
      label: "Access log file",
      icon: Logs,
      run: () => go(logHref(accessLog)),
    })
  }
  const errorLog = vhost.errorLog
  if (errorLog) {
    verbs.push({
      key: "errors",
      label: "Error log file",
      icon: Logs,
      run: () => go(logHref(errorLog)),
    })
  }
  if (traffic && vhost.kind === "nginx" && vhost.accessLog) {
    verbs.push({
      key: "traffic",
      label: "Traffic",
      icon: ChartActivity,
      // The site's requests are its own page's Logs view.
      run: () => go(siteHref(vhost.name, "logs")),
    })
  }
  if (history && admin && hasFile) {
    verbs.push({
      key: "history",
      label: "History",
      icon: Clock,
      run: () => go(`/proxy/config?history=${encodeURIComponent(vhost.path)}`),
    })
  }
  if (form) {
    verbs.push({
      key: "duplicate",
      label: "Duplicate",
      icon: Copy,
      run: () => onDuplicate(vhost),
    })
  }
  const switchable = siteSwitchable(vhost)
  // An enable puts a deployment's route back the way the deployment left
  // it; a disable takes its application offline.
  if (admin && switchable && !(owner && vhost.enabled)) {
    verbs.push(
      vhost.enabled
        ? {
            key: "disable",
            label: "Disable",
            icon: Slash,
            progressive: "Disabling",
            disabled: Boolean(busy),
            run: () => onToggle(vhost, false),
          }
        : {
            key: "enable",
            label: "Enable",
            icon: CheckCircle,
            progressive: "Enabling",
            disabled: Boolean(busy),
            run: () => onToggle(vhost, true),
          },
    )
  }
  if (admin && strayLink) {
    verbs.push({
      key: "unlink",
      label: "Remove link",
      icon: Trash,
      danger: true,
      progressive: "Removing",
      disabled: Boolean(busy),
      run: () => onUnlink(vhost),
    })
  }
  const deletable = siteDeletable(vhost)
  if (admin && owner && (vhost.formEditable || hasFile)) {
    verbs.push({
      key: "override",
      label: "Edit anyway",
      icon: Warning,
      disabled: Boolean(busy),
      run: () => onOverride(vhost),
    })
  }
  if (form && onMaintenance) {
    verbs.push(
      vhost.maintenance
        ? {
            key: "maintenance",
            label: "End maintenance",
            icon: Wrench,
            progressive: "Ending maintenance",
            disabled: Boolean(busy),
            run: () => onMaintenance(vhost, false),
          }
        : {
            key: "maintenance",
            label: "Start maintenance",
            icon: Wrench,
            progressive: "Starting maintenance",
            disabled: Boolean(busy),
            run: () => onMaintenance(vhost, true),
          },
    )
  }
  if (admin && siteRenamable(vhost) && !ambiguous) {
    verbs.push({
      key: "rename",
      label: "Rename",
      icon: Pencil,
      progressive: "Renaming",
      disabled: Boolean(busy),
      run: () => onRename(vhost),
    })
  }
  // By name, which the server looks up in sites-available, then conf.d, then
  // sites-enabled: a name in two of them would hand over the first.
  if (admin && vhost.kind === "nginx" && hasFile && !ambiguous) {
    verbs.push({
      key: "download",
      label: "Download",
      icon: Download,
      run: () => downloadFrom(`/proxy/sites/${encodeURIComponent(vhost.name)}/download`),
    })
  }
  if (form && vhost.cached && onPurgeCache) {
    verbs.push({
      key: "purge",
      label: "Purge cache",
      icon: Database,
      progressive: "Purging cache",
      disabled: Boolean(busy),
      run: () => onPurgeCache(vhost),
    })
  }
  if (admin && deletable && !ambiguous && !owner) {
    verbs.push({
      key: "delete",
      label: "Delete",
      icon: Trash,
      danger: true,
      disabled: Boolean(busy),
      run: () => onDelete(vhost),
    })
  }
  if (admin && onRetire && siteRetirable(vhost)) {
    verbs.push({
      key: "retire",
      label: "Remove route",
      icon: Trash,
      danger: true,
      progressive: "Removing",
      disabled: Boolean(busy),
      run: () => onRetire(vhost),
    })
  }
  // A site with no way to remove it from here says why, where the way would
  // be: a menu without Delete read as a page that cannot remove sites.
  const origin = siteOrigin(vhost)
  if (admin && origin && !verbs.some((verb) => REMOVALS.includes(verb.key))) {
    verbs.push({
      key: "held",
      label: "Remove",
      icon: Trash,
      disabled: true,
      reason: origin.link ? `${origin.text} ${origin.link.label}.` : `${origin.text}.`,
      run: () => {},
    })
  }
  return verbs
}
