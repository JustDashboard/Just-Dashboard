import { cn } from "@/lib/utils"

/**
 * Several controls that are one: a command and the menu of its variants, a
 * chip and the cross that removes it, three verbs on one remote.
 *
 * The group squares the corners between two neighbours and nothing else, so
 * the outer ends keep each control's own shape, a capsule or a rounded
 * rectangle, and no caller says which corner is which. A pixel of the ground
 * shows between two faces, which is the line that parts them. A press does not
 * scale one of them away from the others.
 */
export function ButtonGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      role="group"
      data-slot="button-group"
      className={cn(
        "flex shrink-0 items-center gap-px [&>*]:active:scale-100 [&>:not(:first-child)]:rounded-l-none [&>:not(:last-child)]:rounded-r-none",
        className,
      )}
      {...props}
    />
  )
}
