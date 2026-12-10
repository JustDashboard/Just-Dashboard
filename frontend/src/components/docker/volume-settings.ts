import { bytes } from "@/lib/format"
import { isSecretLabel, maskLabelValue } from "@/components/docker/container-env"
import { MASK } from "@/components/docker/inspect"

/**
 * A volume's Configuration view read, pure so `volume-settings.test.js` can
 * hold each answer still: what its driver options mount, said as words; its
 * options, labels and inspect document masked as the server masks them
 * below an administrator, so an administrator's screen is no easier to read
 * over a shoulder than a reader's.
 */

const obj = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

/** The comma-separated mount flags of `o`, as `name` or `name=value`. */
function flags(o: string | undefined): Map<string, string> {
  const out = new Map<string, string>()
  for (const flag of (o ?? "").split(",")) {
    if (!flag) continue
    const eq = flag.indexOf("=")
    if (eq < 0) out.set(flag, "")
    else out.set(flag.slice(0, eq), flag.slice(eq + 1))
  }
  return out
}

const UNIT: Record<string, number> = { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }

/** A tmpfs `size=`, in the product's words: `64m` is 64 MB, `50%` half the memory. */
function sizeWords(size: string): string | undefined {
  if (/^\d{1,3}%$/.test(size)) return `${size} of memory`
  const match = /^(\d{1,15})([kmg]?)$/i.exec(size)
  if (!match) return undefined
  return bytes(Number(match[1]) * UNIT[match[2].toLowerCase()]).replace(/\.0 /, " ")
}

const FILESYSTEMS: Record<string, string> = {
  nfs: "NFS share",
  nfs4: "NFS share",
  cifs: "SMB share",
  smb3: "SMB share",
  ceph: "Ceph",
}

/**
 * What a local volume's driver options mount, as a reader would say it:
 * "NFS share 192.0.2.10:/exports/media", "bind of /srv/data", "tmpfs, 64 MB",
 * "ext4 on /dev/sdb1", with ", read-only" where `o` says `ro`. Undefined for
 * a plain volume (a directory Docker keeps) and for another driver's options,
 * which only that driver reads.
 */
export function mountWords(
  driver: string,
  options: Record<string, string> | undefined,
): string | undefined {
  if (driver !== "local" || !options || Object.keys(options).length === 0) return undefined
  const o = flags(options.o)
  const type = (options.type ?? "").toLowerCase()
  const device = options.device ?? ""
  const ro = o.has("ro") ? ", read-only" : ""
  if (o.has("bind") || o.has("rbind")) return `bind of ${device || "a directory"}${ro}`
  if (type === "tmpfs") {
    const size = sizeWords(o.get("size") ?? "")
    return `tmpfs${size ? `, ${size}` : ""}${ro}`
  }
  const kind = FILESYSTEMS[type]
  if (kind) {
    // An NFS device is often only the export (`:/exports/media`), the host in `addr=`.
    const addr = o.get("addr")
    const where = device.startsWith(":") && addr ? `${addr}${device}` : device
    return `${kind}${where ? ` ${where}` : ""}${ro}`
  }
  if (type && type !== "none") return `${type}${device ? ` on ${device}` : ""}${ro}`
  return undefined
}

/**
 * Driver options or labels with each credential masked by the rules the
 * server applies below an administrator (`maskLabelValue`, the backend's
 * `dockerx.MaskLabels`): a value under a credential's name whole, and in any
 * other the parts a line carries (`password=`, `pass=`, `credentials=`,
 * `secret=`, a URL's password). A value the server already withheld is left
 * and not counted: there is nothing to reveal.
 */
export function maskPairs(map: Record<string, string> | null | undefined): {
  pairs: [string, string][]
  masked: number
} {
  let masked = 0
  const pairs = Object.entries(map ?? {}).map(([name, value]): [string, string] => {
    const read = maskLabelValue(name, value, MASK)
    masked += read.masked
    return [name, read.text]
  })
  return { pairs, masked }
}

/**
 * A status value other than a string that could carry a credential: a number,
 * or a list or object with something in it. Mirrors `holdsSomething`
 * (backend `handlers_docker_volume_raw.go`).
 */
function holdsSomething(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === "boolean" || typeof value === "string") return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === "object") return Object.keys(value).length > 0
  return true
}

/** Labels Docker and Compose write for their own bookkeeping, which the Compose block says better. */
export const BOOKKEEPING = /^com\.docker\.(compose\.|volume\.anonymous$)/

/**
 * The volume inspect document with what `maskPairs` masks masked in place: its
 * driver options, its labels, a cluster volume's contexts, which a CSI plugin
 * fills in, and the driver's `Status`, read as labels at every depth. Mirrors
 * `redactRawVolume` and `rawDriverStatus` (backend
 * `handlers_docker_volume_raw.go`). The document given is never written to.
 */
export function maskVolumeInspect(doc: Record<string, unknown>): {
  doc: Record<string, unknown>
  masked: number
} {
  let masked = 0
  const map = (value: unknown) => {
    const read = obj(value)
    if (!read) return value
    const strings: Record<string, string> = {}
    for (const [name, text] of Object.entries(read))
      if (typeof text === "string") strings[name] = text
    const out = maskPairs(strings)
    masked += out.masked
    return { ...read, ...Object.fromEntries(out.pairs) }
  }
  // A driver reports its status in any shape it likes: each string by the
  // key it sits under, and a list's as a line. A key named for a credential
  // is withheld whole, whatever it holds (`holdsSomething`, backend).
  const status = (name: string, value: unknown): unknown => {
    if (name && isSecretLabel(name) && holdsSomething(value)) {
      masked += 1
      return MASK
    }
    if (typeof value === "string") {
      const read = maskLabelValue(name, value, MASK)
      masked += read.masked
      return read.text
    }
    if (Array.isArray(value)) return value.map((item) => status("", item))
    const read = obj(value)
    if (!read) return value
    return Object.fromEntries(Object.entries(read).map(([key, item]) => [key, status(key, item)]))
  }
  const out: Record<string, unknown> = { ...doc }
  if ("Options" in doc) out.Options = map(doc.Options)
  if ("Labels" in doc) out.Labels = map(doc.Labels)
  if ("Status" in doc) out.Status = status("", doc.Status)
  const cluster = obj(doc.ClusterVolume)
  if (cluster) {
    const info = obj(cluster.Info)
    out.ClusterVolume = {
      ...cluster,
      ...(info && { Info: { ...info, VolumeContext: map(info.VolumeContext) } }),
      ...(Array.isArray(cluster.PublishStatus) && {
        PublishStatus: cluster.PublishStatus.map((entry) => {
          const status = obj(entry)
          return status ? { ...status, PublishContext: map(status.PublishContext) } : entry
        }),
      }),
    }
  }
  return masked === 0 ? { doc, masked } : { doc: out, masked }
}
