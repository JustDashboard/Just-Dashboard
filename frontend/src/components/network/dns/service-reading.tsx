import type { DNSNativeReading } from "@/lib/network/dns-services"

/** Keep the state, its basis and the explanation together in both inventory and filter evidence. */
export function NativeReading({ label, value }: { label: string; value: DNSNativeReading }) {
  return (
    <div className="min-w-0 space-y-1 text-body">
      <p className="font-medium">
        {label} · {value.state}
      </p>
      <p className="text-hint break-words text-muted-foreground">Basis: {value.basis}</p>
      <p className="break-words text-muted-foreground">{value.summary}</p>
    </div>
  )
}
