"use client"

import { networkOf } from "@/lib/clients"
import { cn } from "@/lib/utils"
import { NETWORK_GLYPH } from "@/components/client-mark"
import { ProductGlyph, hasProductLogo, processProduct } from "@/components/product-logo"

/**
 * What the Security pages are about, drawn as the products they are (§14): a
 * fail2ban jail as the service it watches, an address as the network it is
 * on, a peer's processes as the programs they are. Each names nothing it cannot read off the thing itself — a jail
 * called `sshd` keeps a glyph, because OpenSSH has no mark in the collection
 * and a guessed one would be the drawing lying about the row.
 */

/**
 * The words a jail's name is built from, and the service each says it
 * watches: fail2ban's stock jails are named after the daemon whose log they
 * read (`nginx-http-auth`, `apache-auth`, `traefik-auth`), and a jail somebody
 * wrote for a container is usually named after the container's product.
 */
const JAIL_WORDS: Record<string, string> = {
  nginx: "nginx-static",
  apache: "apache",
  caddy: "caddy",
  traefik: "traefik",
  vaultwarden: "vaultwarden",
  bitwarden: "bitwarden",
  nextcloud: "nextcloud",
  gitea: "gitea",
  forgejo: "forgejo",
  gitlab: "gitlab",
  grafana: "grafana",
  jellyfin: "jellyfin",
  portainer: "portainer",
  mysql: "mysql",
  mysqld: "mysql",
  mariadb: "mariadb",
  postgres: "postgresql",
  postgresql: "postgresql",
  mongodb: "mongodb",
  redis: "redis",
  docker: "docker",
  wordpress: "wordpress",
}

/** The service a jail watches, by its name; nothing for `sshd`, `recidive` and the rest. */
export function jailProduct(name: string): string | undefined {
  const id = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((word) => JAIL_WORDS[word])
    .find(Boolean)
  return hasProductLogo(id) ? id : undefined
}

// wtmp writes a hostname where the resolver gave it one, and a boot record's
// "from" is the kernel version: neither is anywhere, so neither takes a mark.
function isAddress(ip: string) {
  return /^[0-9a-f.:]+$/i.test(ip) && /[.:]/.test(ip)
}

/**
 * An address whole and the network it is on, for the hover of a cell that may
 * cut it. `shown` is what the cell writes, where that is more than the bare
 * address: a range's prefix length.
 */
export function addressTitle(ip: string, shown = ip): string {
  return isAddress(ip) ? `${shown}, ${networkOf(ip).label}` : shown
}

/**
 * An address in a table, with the network it is on drawn before it: the
 * tailnet as Tailscale's mark, the rest as a glyph for the place. A column of
 * forty addresses is scanned for the one that is not on the tailnet before
 * any of them is read, which is the whole reason the Connections page exists.
 */
export function Address({
  ip,
  className,
  title,
  children,
}: {
  ip: string
  className?: string
  /** A table acting on the whole address can show a wrapping value with its prefix. */
  children?: React.ReactNode
  /**
   * The hover, where the address may be cut: `addressTitle`, so the whole
   * value is said. Without it the hover names only the network.
   */
  title?: string
}) {
  // A name is cut as an address is, so a reverse-DNS host in a narrow cell
  // ends in an ellipsis rather than over the cell beside it. Held to its
  // parent's width either way: in a line that is cut itself, an inline box
  // wider than the line was hidden whole behind the line's ellipsis.
  const value = children ?? <span className="truncate font-mono">{ip}</span>
  if (!isAddress(ip)) {
    return (
      <span className={cn("inline-flex max-w-full min-w-0 items-center", className)} title={title}>
        {value}
      </span>
    )
  }
  const network = networkOf(ip)
  const Glyph = NETWORK_GLYPH[network.kind]
  return (
    <span
      className={cn("inline-flex max-w-full min-w-0 items-center gap-1.5", className)}
      title={title ?? network.label}
    >
      {network.product ? (
        <ProductGlyph id={network.product} />
      ) : (
        <Glyph aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      )}
      {value}
    </span>
  )
}

/**
 * The programs holding a peer's sockets, each drawn as the product it is
 * where it is one — caddy, nginx, dockerd, postgres — and as its name where
 * it is not.
 */
export function ProcessList({ names }: { names: string[] }) {
  if (names.length === 0) return <span className="text-muted-foreground">—</span>
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {names.map((name) => {
        const product = processProduct(name)
        return (
          <span key={name} className="inline-flex items-center gap-1">
            {product && <ProductGlyph id={product} />}
            <span className="truncate">{name}</span>
          </span>
        )
      })}
    </span>
  )
}
