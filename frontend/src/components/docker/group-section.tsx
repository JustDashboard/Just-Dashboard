import { Panel, PanelHeader } from "@/components/panel"
import { cn } from "@/lib/utils"

/**
 * A section whose body is one group, a table or a list. The head stands over
 * the group, as every section's on the page does, and belongs to the region
 * the label names.
 */
export function GroupSection({
  label,
  slot,
  ref,
  className,
  strip,
  toolbar,
  children,
  ...head
}: Omit<React.ComponentProps<typeof PanelHeader>, "plain" | "children"> & {
  /** Names the region. */
  label?: string
  slot?: string
  ref?: React.Ref<HTMLElement>
  /** Chips on the head's own line. */
  strip?: React.ReactNode
  /** A line of controls between the head and the group. */
  toolbar?: React.ReactNode
  /** What the group holds. */
  children: React.ReactNode
}) {
  return (
    <section
      ref={ref}
      aria-label={label}
      data-slot={slot}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      <PanelHeader plain className="pb-0" {...head}>
        {strip}
      </PanelHeader>
      {toolbar}
      <Panel framed>{children}</Panel>
    </section>
  )
}
