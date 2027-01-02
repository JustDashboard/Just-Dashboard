import { Button } from "@/components/ui/button"

/** The unit a box counts in, at the end of its label's line. */
export function Unit({ children }: { children: React.ReactNode }) {
  return <span className="text-hint text-muted-foreground">{children}</span>
}

/** The middle choice can be several times as long as either neighbour. */
export const ACCOUNT_CHOICES =
  "w-full [&>button]:flex-auto @max-sm/choices:grid @max-sm/choices:grid-cols-1 @max-sm/choices:gap-y-1 @max-sm/choices:[&>button]:h-auto @max-sm/choices:[&>button]:min-h-11 @max-sm/choices:[&>button]:whitespace-normal"

export function AccountActions({
  busy,
  onCancel,
  onSubmit,
  disabled,
  destructive,
  cancelRef,
  children,
}: {
  busy: boolean
  onCancel: () => void
  onSubmit: () => Promise<void>
  disabled?: boolean
  destructive?: boolean
  cancelRef?: React.RefObject<HTMLButtonElement | null>
  children: string
}) {
  return (
    <>
      <Button
        ref={cancelRef}
        variant="outline"
        onClick={onCancel}
        disabled={busy}
        className="@max-2xs/overlay:w-full"
      >
        Cancel
      </Button>
      <Button
        variant={destructive ? "destructive" : "default"}
        onClick={() => void onSubmit()}
        disabled={disabled}
        pending={busy}
        className="@max-2xs/overlay:h-auto @max-2xs/overlay:w-full @max-2xs/overlay:whitespace-normal"
      >
        {children}
      </Button>
    </>
  )
}
