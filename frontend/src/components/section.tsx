import { cn } from "@/lib/utils"
import { InSection, Panel, PanelHeader } from "@/components/panel"

/**
 * A labelled group of panels inside a page, for the pages that hold more than
 * one idea (account, certificates, the dashboard's own configuration), and
 * the section of a detail page whose body is not one panel.
 *
 * A panel with a head of its own inside it is one rank down, drawn a step
 * smaller, without being told.
 *
 * `grouped` is for a section whose body is one group, a table or a list: the
 * head stands over the group, as every section's on the page does.
 */
export function Section({
  title,
  count,
  link,
  actions,
  level,
  label,
  slot,
  ref,
  strip,
  toolbar,
  grouped,
  className,
  children,
}: {
  title?: React.ReactNode
  /** How many the section holds, at the far end of its title line. */
  count?: React.ReactNode
  /** The way on to the page this section stands for. */
  link?: { href: string; label: string }
  actions?: React.ReactNode
  /** The heading element; 2 unless the section sits under another head. */
  level?: 2 | 3
  /** Names the region. */
  label?: string
  slot?: string
  ref?: React.Ref<HTMLElement>
  /** Chips on the head's own line. */
  strip?: React.ReactNode
  /** A line of controls between the head and the body. */
  toolbar?: React.ReactNode
  /** The body is one group. */
  grouped?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <section
      ref={ref}
      aria-label={label}
      data-slot={slot}
      className={cn("flex min-w-0 flex-col gap-3", className)}
    >
      <PanelHeader
        plain
        level={level}
        title={title}
        count={count}
        link={link}
        actions={actions}
        className="pb-0"
      >
        {strip}
      </PanelHeader>
      {toolbar}
      <InSection>{grouped ? <Panel framed>{children}</Panel> : children}</InSection>
    </section>
  )
}
