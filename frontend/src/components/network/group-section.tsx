import { Panel, PanelBody, PanelHeader } from "@/components/panel"
import { cn } from "@/lib/utils"

/**
 * A section of a network page whose body is one group: its head on the page,
 * then the settings, facts or rows under it on one ground, as System Settings
 * lays a pane out. `flush` is for a body that is a list or a table, whose rows
 * bring their own padding; the head's props are `PanelHeader`'s. `bare` is for
 * a body that has nothing in it yet: the sentence that says so stands under the
 * head on the page, since a group round it is a box with no rows.
 */
export function GroupSection({
  title,
  count,
  actions,
  level,
  notice,
  flush,
  bare,
  className,
  bodyClassName,
  children,
  ...props
}: Omit<React.ComponentProps<"section">, "title"> &
  Pick<React.ComponentProps<typeof PanelHeader>, "title" | "count" | "actions" | "level"> & {
    /** What the reader needs before the group, between the head and it. */
    notice?: React.ReactNode
    flush?: boolean
    bare?: boolean
    /** On the group's body rather than the section. */
    bodyClassName?: string
  }) {
  return (
    <section
      data-slot="group-section"
      className={cn("flex min-w-0 flex-col gap-3", className)}
      {...props}
    >
      <PanelHeader
        plain
        level={level}
        title={title}
        count={count}
        actions={actions}
        className="pb-0"
      />
      {notice}
      {bare ? (
        children
      ) : (
        <Panel framed>
          <PanelBody flush={flush} className={bodyClassName}>
            {children}
          </PanelBody>
        </Panel>
      )}
    </section>
  )
}
