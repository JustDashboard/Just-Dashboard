import { buildDsn } from "@/lib/db-dsn"
import type { DbAccess, DbConnection, DbPooler } from "@/lib/types"
import type { ConnectParts, Engine } from "@/components/database/engine"
import { tunnelled } from "@/components/database/kit/transport"

/**
 * The connection string, in every shape it is asked for.
 *
 * Two things decide a string: where it is read from, and what is going to
 * read it. A database on this machine has up to three addresses — the one the
 * dashboard itself uses, the name a linked deployment's containers reach it
 * by, and the machine's public address when the port is published — and each
 * is a target of the audited `GET /databases/{id}/url`. What reads it wants a
 * URL, a line of an `.env` file, the command that opens a shell, or a client
 * library's own few lines; those are written here, from the engine registry's
 * words.
 *
 * Everything in this file is built from facts the page already holds, with
 * the password hidden. Drawing a string therefore reveals nothing and audits
 * nothing; the real one is fetched only when somebody asks to see or copy it.
 */

/** What stands where the password is until it is revealed. */
export const MASK = "••••••"

export type ConnectTargetId = "host" | "container" | "public"

export type ConnectTarget = {
  /** The `target` the URL route takes. */
  id: ConnectTargetId
  label: string
  /** The address the string names. Absent with `unavailable`. */
  host?: string
  port?: string
  /** Who can use this string, in a line. */
  note: string
  /** What a PostgreSQL string for this target asks of TLS; absent, the plain default. */
  sslmode?: string
  /** What is unsafe or will not work about using this string. */
  warning?: string
  /** Why this target has no string, in place of one. */
  unavailable?: string
}

/** The name a database answers to on the network a linked deployment shares with it. */
function linkedName(id: number) {
  return `db-${id}.jd.internal`
}

/** The address the operator's own network can be relied on to route to: IPv4 where there is one. */
function publicAddress(addresses: string[]): string | undefined {
  return addresses.find((address) => !address.includes(":")) ?? addresses[0]
}

/** What a program on this server is told about TLS: asked only once plain text is refused. */
function nearTransport(access: DbAccess): Pick<ConnectTarget, "sslmode"> {
  return access.encryption === "required" ? { sslmode: "require" } : {}
}

/**
 * What the string for another machine asks of TLS, and what is wrong with it.
 * It asks wherever the server speaks it (the URL route words it the same way),
 * except MySQL's, which has no portable way to ask.
 */
function outsideTransport(
  driver: string,
  access: DbAccess,
): Pick<ConnectTarget, "sslmode" | "warning"> {
  const tunnel = tunnelled(access, access.exposure, access.address)
  if (access.encryption === "none") {
    return tunnel
      ? {}
      : {
          warning:
            "Not encrypted: what it sends can be read and changed on the way. Turn on TLS under Settings → Network first, where this server offers it.",
        }
  }
  if (!access.encryption) return {}
  if (driver === "mysql") {
    return access.encryption === "optional" && !tunnel
      ? { warning: "This string does not ask for TLS: add your client's TLS option to it." }
      : {}
  }
  if (driver !== "postgres") return {}
  return {
    sslmode: "require",
    warning:
      "It asks for TLS without checking the certificate. node-postgres checks it anyway and needs the certificate from Settings → Network.",
  }
}

/**
 * Where the database can be connected from.
 *
 * `access` is an administrator's reading (`GET /databases/{id}/access`).
 * Without it — a role that may not have it, or before it lands — there is one
 * target: the address as saved. The same goes for a file, which has no
 * network, and for a server on another machine, whose saved address is the
 * one everybody uses.
 */
export function connectTargets(
  conn: DbConnection,
  engine: Engine,
  access?: DbAccess,
): ConnectTarget[] {
  const saved: ConnectTarget = {
    id: "host",
    label: "As saved",
    host: conn.host,
    port: conn.port,
    note: "The address this dashboard connects to.",
  }
  if (!engine.can("server")) {
    return [{ ...saved, note: "A file on this server; a program on it opens the path directly." }]
  }
  if (!access) return [saved]
  if (access.exposure === "remote") {
    return [{ ...saved, note: "Anything that can reach that address connects with it." }]
  }

  // One address of this machine is the address; a list or anywhere is the
  // machine's public one, which the listed addresses dial like anybody would.
  const address =
    access.exposure === "private" ? access.address : publicAddress(access.publicAddresses)
  const published =
    (access.exposure === "public" ||
      access.exposure === "allowlist" ||
      access.exposure === "private") &&
    Boolean(address)
  return [
    {
      id: "host",
      label: "This server",
      host: conn.host,
      port: conn.port,
      note: "Reachable from programs on this server.",
      ...nearTransport(access),
    },
    access.container
      ? {
          id: "container",
          label: "Inside Docker",
          host: linkedName(conn.id),
          port: engine.defaultPort,
          note: "The name a deployment linked to this database reaches it by, on the private network the dashboard joins them on.",
          ...nearTransport(access),
        }
      : {
          id: "container",
          label: "Inside Docker",
          note: "",
          unavailable:
            "This server runs on the host itself, not in a container, so it has no name on a Docker network. A container reaches it through the host's own address.",
        },
    published
      ? {
          id: "public",
          label: outside(access.exposure).label,
          host: address,
          port: conn.port,
          note: outside(access.exposure).note,
          ...outsideTransport(conn.driver, access),
        }
      : {
          id: "public",
          label: outside(access.exposure).label,
          note: "",
          unavailable: unpublished(access),
        },
  ]
}

/** What the string for another machine is called, and who can use it, by how far the port reaches. */
function outside(exposure: DbAccess["exposure"]): { label: string; note: string } {
  switch (exposure) {
    case "private":
      return {
        label: "One network",
        note: "Reachable from the network that address is on, with the password. Treat the string as a secret.",
      }
    case "allowlist":
      return {
        label: "Allowed addresses",
        note: "Reachable from the addresses on the list, with the password. Treat the string as a secret.",
      }
    default:
      return {
        label: "Anywhere",
        note: "Reachable from anywhere with the password. Treat the string as a secret.",
      }
  }
}

/**
 * The same three places, through the connection's pooler: its published port
 * on this server, its name on the network a linked deployment shares with the
 * database, and the machine's address when the pooler is published beyond it.
 * The account, the database and the options are the direct string's.
 */
export function pooledTargets(
  conn: DbConnection,
  pooler: DbPooler,
  access?: DbAccess,
): ConnectTarget[] {
  const address = access && publicAddress(access.publicAddresses)
  const published = pooler.exposure === "public" && Boolean(address)
  return [
    pooler.port
      ? {
          id: "host",
          label: "This server",
          host: conn.host,
          port: String(pooler.port),
          note: "Reachable from programs on this server, through the pooler.",
        }
      : {
          id: "host",
          label: "This server",
          note: "",
          unavailable: "The pooler's container is not published, so it has no port on this server.",
        },
    {
      id: "container",
      label: "Inside Docker",
      host: pooler.linkedHost,
      port: String(pooler.linkedPort),
      note: "The name a deployment reads as its pooled reference, on the private network the dashboard joins them on.",
    },
    published
      ? {
          id: "public",
          label: "Anywhere",
          host: address,
          port: String(pooler.port),
          note: "The pooler is published on every interface, because the database was opened to anywhere. Treat the string as a secret.",
          warning:
            "The pooler does not encrypt: what is sent through it can be read and changed on the way.",
        }
      : {
          id: "public",
          label: "Anywhere",
          note: "",
          unavailable:
            access?.encryption === "required"
              ? "The pooler is kept to this server: it does not encrypt, and this database refuses unencrypted connections."
              : "The pooler is published on this server only. Opening the database to anywhere under Settings moves the pooler with it.",
        },
  ]
}

/** Why there is no string for a laptop, in one sentence. */
function unpublished(access: DbAccess): string {
  if (access.exposure === "public" || access.exposure === "allowlist") {
    return `This machine has no public address of its own — the provider maps one in front of it. Use that address with port ${access.port}.`
  }
  if (access.exposure === "private") {
    return "Published on one address only. Whoever can reach that address connects on the same port."
  }
  return access.managed
    ? "Not reachable from outside this server. Open it up under Settings to connect from your own machine."
    : "Not reachable from outside this server."
}

/** The parts a snippet is written from, with the password hidden. */
export function maskedParts(
  conn: DbConnection,
  engine: Engine,
  target: ConnectTarget,
): ConnectParts {
  const host = target.host ?? conn.host
  const port = target.port ?? conn.port
  const dsn = buildDsn(conn.driver, {
    host,
    port,
    user: conn.user,
    password: MASK,
    database: conn.database,
    option: conn.driver === "postgres" ? (target.sslmode ?? "") : "",
  })
  // The mask is put back after the URL is written: whichever of the two
  // encoded it, it is a mark for the reader and not part of the address.
  const url = engine.url(dsn).replace(encodeURIComponent(MASK), MASK)
  return { url, host, port, user: conn.user, database: conn.database }
}

/** The same parts around the real string, once the server has handed it over. */
export function revealedParts(parts: ConnectParts, engine: Engine, dsn: string): ConnectParts {
  return { ...parts, url: engine.url(dsn) }
}

export type ConnectFormat = { id: string; label: string }

/** The shapes a string is offered in: the URL, an `.env` line, the engine's shell, its clients. */
export function connectFormats(engine: Engine): ConnectFormat[] {
  return [
    { id: "url", label: "URL" },
    { id: "env", label: ".env" },
    ...(engine.cli ? [{ id: "cli", label: engine.cli }] : []),
    ...engine.clients.map((client) => ({ id: client.id, label: client.label })),
  ]
}

/**
 * A value as an `.env` file holds it. Bare where every reader of such a file
 * agrees on what it says; otherwise between single quotes, which a shell,
 * Compose and the dotenv libraries all take literally — a `#` after a space
 * starts a comment, `&` backgrounds a sourced line and `$` is expanded
 * between double quotes. A single quote cannot be written inside them, so in
 * a URL it travels percent-encoded, which names the same address.
 */
function envValue(value: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]*$/.test(value)) return value
  if (!value.includes("'")) return `'${value}'`
  if (value.includes("://")) return `'${value.replace(/'/g, "%27")}'`
  return `"${value.replace(/[\\"$`]/g, "\\$&")}"`
}

/** The string in the shape asked for. An unknown shape is the URL. */
export function connectSnippet(engine: Engine, parts: ConnectParts, format: string): string {
  if (format === "env") return `${engine.env}=${envValue(parts.url)}`
  if (format === "cli") return engine.command(parts)
  return engine.clients.find((client) => client.id === format)?.code(parts) ?? parts.url
}

/**
 * Whether a snippet holds the password. A shell that takes fields asks for it
 * itself and a file has none, so those are copied as drawn — with no reveal
 * to audit and nothing an administrator has to do.
 */
export function holdsSecret(snippet: string): boolean {
  return snippet.includes(MASK)
}
