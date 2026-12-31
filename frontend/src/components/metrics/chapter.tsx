import { cn } from "@/lib/utils"
import { Section } from "@/components/section"

/**
 * One resource on Metrics: its name at the section's size, and the charts and
 * lists it holds a step below. Every panel head is drawn at the section's own
 * size, so "Network" stood over "Throughput" as two titles of one weight and
 * neither said which held the other.
 */
export function Chapter({ className, ...props }: React.ComponentProps<typeof Section>) {
  return (
    <Section
      {...props}
      className={cn(
        "[&_[data-slot=panel]_[data-slot=panel-header]_:is(h2,h3)]:text-body",
        className,
      )}
    />
  )
}
