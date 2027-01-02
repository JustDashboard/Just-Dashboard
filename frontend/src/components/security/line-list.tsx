import { cn } from "@/lib/utils"
import { Address, addressTitle } from "@/components/security/marks"
import { MonoValue } from "@/components/wire/mono-value"

// Tighten only the inner gutters on a phone. Keep the address and the
// action button clear of the sheet edges, and the headings over their cells.
export const HOLD_TABLE = cn(
  "@max-3xs/holds:block",
  "@3xs/holds:@max-md/holds:[&_:is(th,td):not(:first-child)]:pl-1",
  "@3xs/holds:@max-md/holds:[&_:is(th,td):not(:last-child)]:pr-1",
)

// At large text sizes the address needs the full row. Keep the holder or
// expiry beside the menu, with the same table headers.
export const HOLD_ROW = cn(
  "@max-3xs/holds:grid @max-3xs/holds:grid-cols-main-end @max-3xs/holds:items-center @max-3xs/holds:gap-1 @max-3xs/holds:p-2",
  "@max-3xs/holds:[&>td]:w-full @max-3xs/holds:[&>td]:max-w-full @max-3xs/holds:[&>td]:p-0 @max-3xs/holds:[&>td]:whitespace-normal @max-3xs/holds:[&>td:first-child]:col-span-full",
  "@max-3xs/holds:[&_.truncate]:wrap-anywhere @max-3xs/holds:[&_.truncate]:whitespace-normal",
)

/** A release acts on the entire address or range. Keep it readable without a hover. */
export function AddressLine({ value }: { value: string }) {
  const [base, bits] = value.split("/")
  const whole = addressTitle(base, value)
  const address = <MonoValue value={base} className="min-w-0 whitespace-normal" />
  return (
    <span className="inline-flex min-w-0 items-center font-medium" title={whole}>
      <Address ip={base} title={whole}>
        {bits ? (
          <span className="min-w-0 font-mono whitespace-normal">
            {address}
            <span className="inline-block">/{bits}</span>
          </span>
        ) : (
          address
        )}
      </Address>
    </span>
  )
}
