"use client"

import * as React from "react"
import { Check, ChevronRight } from "@/components/icons"
import { DestinationHeader } from "@/components/ui/destination-header"
import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"
import { PHONE_SCREEN } from "@/lib/breakpoints"
import { usePhoneScreen } from "@/hooks/use-mobile"
import { usePhoneOverlay } from "@/hooks/use-phone-overlay"
import {
  menuDangerClasses,
  menuFrameClasses,
  menuIndicatorClasses,
  menuItemClasses,
  menuLabelClasses,
  menuSeparatorClasses,
  menuShortcutClasses,
  menuSurfaceClasses,
} from "@/components/ui/menu-styles"
import { keepMovedFocus, useOverlayOpening } from "@/components/ui/popover"
import { useCollisionPadding, usePortalContainer } from "@/lib/portal-container"

const MenuContext = React.createContext<{
  toggle: () => void
  opens: number
  open: boolean
} | null>(null)

function DropdownMenu({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Root>) {
  const [localOpen, setLocalOpen] = React.useState(defaultOpen)
  const shown = open ?? localOpen
  const { opens } = useOverlayOpening(shown)
  function change(next: boolean) {
    if (open === undefined) setLocalOpen(next)
    onOpenChange?.(next)
  }
  return (
    <MenuContext.Provider value={{ toggle: () => change(!shown), opens, open: shown }}>
      <DropdownMenuPrimitive.Root
        data-slot="dropdown-menu"
        open={shown}
        onOpenChange={change}
        {...props}
      />
    </MenuContext.Provider>
  )
}

function DropdownMenuPortal({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>) {
  return (
    <DropdownMenuPrimitive.Portal
      data-slot="dropdown-menu-portal"
      container={usePortalContainer()}
      {...props}
    />
  )
}

function DropdownMenuTrigger({
  onPointerDownCapture,
  onPointerCancel,
  onClick,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  // A menu in a short viewport can cover its trigger. Opening on touch-down
  // lets the release pick the item under the finger. Wait for a completed
  // tap instead. A narrow mouse window has the same risk when a page list
  // opens across its own trigger. Desktop menus keep Radix's handling.
  const menu = React.useContext(MenuContext)
  const tap = React.useRef(false)
  return (
    <DropdownMenuPrimitive.Trigger
      data-slot="dropdown-menu-trigger"
      {...props}
      onPointerDownCapture={(event) => {
        onPointerDownCapture?.(event)
        if (event.pointerType !== "touch" && !window.matchMedia(PHONE_SCREEN).matches) {
          tap.current = false
          return
        }
        tap.current =
          event.isPrimary && event.button === 0 && !event.ctrlKey && !event.defaultPrevented
        // Skip the primitive's press handler, but keep the native click.
        // WebKit drops it if pointerdown is cancelled.
        event.stopPropagation()
      }}
      onPointerCancel={(event) => {
        tap.current = false
        onPointerCancel?.(event)
      }}
      onClick={(event) => {
        const tapped = tap.current
        tap.current = false
        onClick?.(event)
        // Assistive activation can send just a click, with no pointer press.
        if ((tapped || event.detail === 0) && !event.defaultPrevented && !props.disabled)
          menu?.toggle()
      }}
    />
  )
}

type MenuContentProps = React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  "data-phone-screen"?: "destinations"
}

type Level = { key: string; title: string; top: number }

// A flyout beside an edge-to-edge list has nowhere to go. Keep one Radix
// collection for roving focus and let the list render the selected level.
export const DestinationPath = React.createContext<{
  levels: Level[]
  enter: (key: string, title: string) => void
} | null>(null)

type BranchProps = {
  title: string
  /** Use a stable key for a name that can change or repeat, such as a terminal title. */
  branchKey?: string
  trigger?: React.ReactNode
  disabled?: boolean
  className?: string
  children: React.ReactNode
}

/** A direct child of the menu. Its choices replace the list on a phone. */
function DropdownMenuBranch({
  title,
  branchKey = title,
  trigger = title,
  disabled,
  className,
  children,
}: BranchProps) {
  const path = React.useContext(DestinationPath)
  if (!path) {
    return (
      <DropdownMenuSub>
        <DropdownMenuSubTrigger disabled={disabled}>{trigger}</DropdownMenuSubTrigger>
        <DropdownMenuSubContent className={className}>{children}</DropdownMenuSubContent>
      </DropdownMenuSub>
    )
  }
  const enter = (event: { preventDefault(): void }) => {
    event.preventDefault()
    if (!disabled) path.enter(branchKey, title)
  }
  return (
    <DropdownMenuItem
      disabled={disabled}
      data-branch={branchKey}
      aria-haspopup="menu"
      onSelect={enter}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight") enter(event)
      }}
    >
      {trigger}
      <ChevronRight className="ml-auto size-4" />
    </DropdownMenuItem>
  )
}

/** Destinations and lists with several sections need room to scroll on a phone. */
function DropdownMenuContent({ phoneTitle, ...props }: MenuContentProps & { phoneTitle?: string }) {
  return phoneTitle ? <Destinations title={phoneTitle} {...props} /> : <MenuContent {...props} />
}

function Destinations({ title, children, ...props }: MenuContentProps & { title: string }) {
  const menu = React.useContext(MenuContext)
  const phone = usePhoneScreen()
  const open = phone && Boolean(menu?.open)
  const list = React.useRef<HTMLDivElement>(null)
  const [levels, setLevels] = React.useState<Level[]>([])
  const current = levels.at(-1)
  // Resolve the open branch from this render. Saving its children on entry
  // would keep an old choice or even a window that has since closed.
  const branch =
    current &&
    React.Children.toArray(children).find(
      (child): child is React.ReactElement<BranchProps> =>
        React.isValidElement<BranchProps>(child) &&
        child.type === DropdownMenuBranch &&
        (child.props.branchKey ?? child.props.title) === current.key,
    )
  const heading = branch?.props.title ?? current?.title
  const returning = React.useRef<Level | null>(null)
  const enter = (key: string, title: string) => {
    returning.current = null
    setLevels([...levels, { key, title, top: list.current?.scrollTop ?? 0 }])
  }
  const back = (event?: { preventDefault(): void }) => {
    if (!current) return
    event?.preventDefault()
    returning.current = current
    setLevels(levels.slice(0, -1))
  }
  const surface = usePhoneOverlay(open, () => (current ? back() : menu?.toggle()))
  if (!open && current) setLevels([])

  React.useLayoutEffect(() => {
    const body = list.current
    const previous = returning.current
    returning.current = null
    if (!open || !body || (!current && !previous)) return
    body.scrollTop = previous?.top ?? 0
    const target = previous
      ? body.querySelector<HTMLElement>(`[data-branch="${CSS.escape(previous.key)}"]`)
      : body.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: "nearest" })
  }, [open, current])

  return (
    <MenuContent
      {...props}
      aria-label={heading ?? props["aria-label"]}
      onEscapeKeyDown={current ? back : props.onEscapeKeyDown}
      onKeyDown={(event) => {
        if (current && event.key === "ArrowLeft") back(event)
        else props.onKeyDown?.(event)
      }}
      ref={phone ? surface : props.ref}
      data-phone-screen={phone ? "destinations" : undefined}
      className={cn(props.className, phone && "fixed flex min-w-0 flex-col overflow-hidden")}
    >
      {phone ? (
        <>
          <DestinationHeader
            title={heading ?? title}
            back={<DropdownMenuItem textValue="Back" onSelect={current ? back : undefined} />}
          />
          <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-2">
            <DestinationPath.Provider value={{ levels, enter }}>
              {branch ? branch.props.children : children}
            </DestinationPath.Provider>
          </div>
        </>
      ) : (
        children
      )}
    </MenuContent>
  )
}

function MenuContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  // An optional handler forwarded as undefined must keep the focus handoff.
  onCloseAutoFocus = keepMovedFocus,
  ...props
}: MenuContentProps) {
  const menu = React.useContext(MenuContext)
  return (
    <DropdownMenuPrimitive.Portal container={usePortalContainer()}>
      <DropdownMenuPrimitive.Content
        // Otherwise the fading menu treats the press that reopened it as an
        // outside press and immediately dismisses its replacement.
        key={menu?.opens}
        data-slot="dropdown-menu-content"
        // Radix names the menu after its trigger, including any hidden label for
        // another width. An explicit menu name should take precedence.
        {...(props["aria-label"] ? { "aria-labelledby": undefined } : {})}
        onCloseAutoFocus={onCloseAutoFocus}
        sideOffset={sideOffset}
        collisionPadding={useCollisionPadding(collisionPadding)}
        className={cn(
          // As a phone's page it is opaque, like every other page there.
          props["data-phone-screen"] ? `${menuFrameClasses} bg-ground` : menuSurfaceClasses,
          "max-h-[min(var(--radix-dropdown-menu-content-available-height),var(--menu-limit,100svh))] max-w-(--radix-dropdown-menu-content-available-width)",
          className,
        )}
        {...props}
      />
    </DropdownMenuPrimitive.Portal>
  )
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Group>) {
  return <DropdownMenuPrimitive.Group data-slot="dropdown-menu-group" {...props} />
}

/**
 * An item is body text, 13px, the size of the rows and fields around the menu
 * it opened from (§8). The 14px the generated menu shipped with was the rank
 * of an option's title inside a form, and `VerbMenu` had been overriding it
 * back down on every item it drew.
 */
function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  inset?: boolean
  variant?: "default" | "destructive"
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(menuItemClasses, menuDangerClasses, "data-[inset]:pl-8", className)}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(menuItemClasses, "pr-8", className)}
      checked={checked}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <DropdownMenuPrimitive.ItemIndicator>
          <Check aria-hidden className="size-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  )
}

function DropdownMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  return <DropdownMenuPrimitive.RadioGroup data-slot="dropdown-menu-radio-group" {...props} />
}

function DropdownMenuRadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(menuItemClasses, "pr-8", className)}
      {...props}
    >
      <span className={menuIndicatorClasses}>
        <DropdownMenuPrimitive.ItemIndicator>
          <Check aria-hidden className="size-4" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  )
}

/**
 * Menu groups use the same eyebrow as panel sections and sidebar
 * groups. At 14px medium, the heading competed with its 13px items
 * and looked like another row.
 *
 * A label set in mono is a literal — the table a context menu is about — and
 * small caps would corrupt it (§4 on the mono `Tag`), so it keeps its case.
 */
function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      data-inset={inset}
      className={cn(menuLabelClasses, className)}
      {...props}
    />
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn(menuSeparatorClasses, className)}
      {...props}
    />
  )
}

function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(menuShortcutClasses, className)}
      {...props}
    />
  )
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  return <DropdownMenuPrimitive.Sub data-slot="dropdown-menu-sub" {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  inset?: boolean
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      data-inset={inset}
      className={cn(menuItemClasses, "data-[inset]:pl-8", className)}
      {...props}
    >
      {children}
      <ChevronRight className="ml-auto size-4" />
    </DropdownMenuPrimitive.SubTrigger>
  )
}

function DropdownMenuSubContent({
  className,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  // Out of its parent's glass: a blurred element holds its fixed children, so
  // the submenu would be placed against the menu and clipped by it.
  return (
    <DropdownMenuPortal>
      <DropdownMenuPrimitive.SubContent
        data-slot="dropdown-menu-sub-content"
        collisionPadding={useCollisionPadding(collisionPadding)}
        className={cn(
          menuSurfaceClasses,
          "max-h-(--radix-dropdown-menu-content-available-height) max-w-(--radix-dropdown-menu-content-available-width)",
          className,
        )}
        {...props}
      />
    </DropdownMenuPortal>
  )
}

export {
  DropdownMenu,
  DropdownMenuBranch,
  DropdownMenuPortal,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
