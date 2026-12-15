"use client"

import { Servers } from "@/components/icons"
import { cn } from "@/lib/utils"
import { ProductLogo } from "@/components/product-logo"
import { targetProduct } from "@/components/network/gateway/reading"

/**
 * A port the way every Network page draws one: the number in the port hue
 * after a colon that stays quiet, so `:8080` is read as a port first and as
 * punctuation second.
 */
export function Port({ port, className }: { port: string; className?: string }) {
  return (
    <span className={cn("font-mono", className)}>
      <span className="text-muted-foreground">:</span>
      <span className="text-tag-pink">{port}</span>
    </span>
  )
}

/** A target's address with its port in the port hue; an IPv6 address keeps its brackets. */
export function Endpoint({
  address,
  port,
  className,
}: {
  address: string
  port: string
  className?: string
}) {
  const v6 = address.includes(":")
  return (
    <span className={cn("font-mono", className)}>
      {v6 ? `[${address}]` : address}
      <Port port={port} />
    </span>
  )
}

/** A forward's target as the product that usually answers on its port, on a list row's tile. */
export function TargetLogo({ ports, targetPort }: { ports: string; targetPort: string }) {
  return <ProductLogo id={targetProduct({ ports, targetPort })} size="sm" fallback={Servers} />
}
