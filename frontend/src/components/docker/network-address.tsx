import { Explain } from "@/components/explain"
import type { NetworkEndpoint } from "@/lib/types"
import { cn } from "@/lib/utils"
import { bareAddress } from "./networks"

/** Show one address in the row, keeping the full IPv6 and its IPv4 partner together on demand. */
export function NetworkAddress({
  endpoint,
  name,
  className,
  children,
}: {
  endpoint?: Pick<NetworkEndpoint, "ipv4" | "ipv6">
  name: string
  className?: string
  children: React.ReactNode
}) {
  const first = bareAddress(endpoint?.ipv4 || endpoint?.ipv6)
  const style = cn("block max-w-full truncate font-id text-hint", className)
  if (!first || !endpoint?.ipv6) return <span className={style}>{first ?? children}</span>
  const second = endpoint.ipv4 ? bareAddress(endpoint.ipv6) : undefined
  return (
    <Explain
      face="term"
      label={`Addresses for ${name}`}
      className={cn(style, "text-left pointer-coarse:h-11")}
      tip={
        <span className="block font-id wrap-anywhere">
          {first}
          {second && <span className="block">{second}</span>}
        </span>
      }
    >
      {first}
    </Explain>
  )
}
