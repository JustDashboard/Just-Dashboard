"use client"

import * as React from "react"
import { usePathname } from "next/navigation"
import { cva, type VariantProps } from "class-variance-authority"
import { ArrowLeft, SidebarLeftClose, SidebarLeftOpen } from "@/components/icons"
import { Slot } from "radix-ui"

import { useColumnWidth } from "@/hooks/use-column-width"
import { useFocusReturn } from "@/hooks/use-focus-return"
import { useIsMobile } from "@/hooks/use-mobile"
import { usePhoneOverlay } from "@/hooks/use-phone-overlay"
import { NAVIGATION_HELD } from "@/lib/link-guard"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { keepMovedFocus } from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"

const SIDEBAR_COOKIE_NAME = "sidebar_state"
const SIDEBAR_COOKIE_MAX_AGE = 60 * 60 * 24 * 7
const SIDEBAR_WIDTH = "16rem"
const SIDEBAR_WIDTH_MOBILE = "18rem"
const SIDEBAR_WIDTH_ICON = "3rem"
const SIDEBAR_KEYBOARD_SHORTCUT = "b"

type SidebarContextProps = {
  state: "expanded" | "collapsed"
  open: boolean
  setOpen: (open: boolean) => void
  openMobile: boolean
  setOpenMobile: (open: boolean) => void
  isMobile: boolean
  toggleSidebar: () => void
}

const SidebarContext = React.createContext<SidebarContextProps | null>(null)

function useSidebar() {
  const context = React.useContext(SidebarContext)
  if (!context) {
    throw new Error("useSidebar must be used within a SidebarProvider.")
  }

  return context
}

function SidebarProvider({
  defaultOpen = true,
  desktopCollapsible = true,
  open: openProp,
  onOpenChange: setOpenProp,
  className,
  style,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  desktopCollapsible?: boolean
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
}) {
  const [shell, shellRem] = useColumnWidth("rem")
  const isMobile = useIsMobile(shellRem)
  const [openMobile, setOpenMobile] = React.useState(false)

  // The drawer is how a phone gets to a page, so arriving on one puts it
  // away: a link in it changed the address and the sheet stayed open over the
  // page it had just opened. Any navigation counts, whichever control in the
  // drawer started it. A row that only drills into a panel changes no address
  // and leaves the drawer where it is. Crossing into the permanent rail
  // also ends this opening, so narrowing the window cannot bring it back.
  const pathname = usePathname()
  const [seenPath, setSeenPath] = React.useState(pathname)
  if (pathname !== seenPath || (!isMobile && openMobile)) {
    setSeenPath(pathname)
    setOpenMobile(false)
  }

  // This is the internal state of the sidebar.
  // We use openProp and setOpenProp for control from outside the component.
  const [_open, _setOpen] = React.useState(defaultOpen)
  const open = desktopCollapsible ? (openProp ?? _open) : true
  const setOpen = React.useCallback(
    (value: boolean | ((value: boolean) => boolean)) => {
      if (!desktopCollapsible) return
      const openState = typeof value === "function" ? value(open) : value
      if (setOpenProp) {
        setOpenProp(openState)
      } else {
        _setOpen(openState)
      }

      // This sets the cookie to keep the sidebar state.
      document.cookie = `${SIDEBAR_COOKIE_NAME}=${openState}; path=/; max-age=${SIDEBAR_COOKIE_MAX_AGE}`
    },
    [setOpenProp, open, desktopCollapsible],
  )

  // Helper to toggle the sidebar.
  const toggleSidebar = React.useCallback(() => {
    return isMobile ? setOpenMobile((open) => !open) : setOpen((open) => !open)
  }, [isMobile, setOpen, setOpenMobile])

  // Adds a keyboard shortcut to toggle the sidebar.
  React.useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        (isMobile || desktopCollapsible) &&
        event.key === SIDEBAR_KEYBOARD_SHORTCUT &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault()
        toggleSidebar()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [toggleSidebar, isMobile, desktopCollapsible])

  // We add a state so that we can do data-state="expanded" or "collapsed".
  // This makes it easier to style the sidebar with Tailwind classes.
  const state = open ? "expanded" : "collapsed"

  const contextValue = React.useMemo<SidebarContextProps>(
    () => ({
      state,
      open,
      setOpen,
      isMobile,
      openMobile,
      setOpenMobile,
      toggleSidebar,
    }),
    [state, open, setOpen, isMobile, openMobile, setOpenMobile, toggleSidebar],
  )

  return (
    <SidebarContext.Provider value={contextValue}>
      <TooltipProvider delayDuration={0}>
        <div
          ref={shell}
          data-slot="sidebar-wrapper"
          data-drawer={isMobile || undefined}
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH,
              "--sidebar-width-icon": SIDEBAR_WIDTH_ICON,
              ...style,
            } as React.CSSProperties
          }
          // No `has-data-[variant=inset]:bg-sidebar` here, as the kit ships
          // it: no sidebar of ours is inset, and a `:has()` on the element
          // around every page was checked again on each node inserted under
          // it — every line a build console drew. An inset sidebar would pass
          // its wrapper the ground in `className`.
          className={cn("group/sidebar-wrapper flex min-h-svh w-full", className)}
          {...props}
        >
          {children}
        </div>
      </TooltipProvider>
    </SidebarContext.Provider>
  )
}

function Sidebar({
  side = "left",
  variant = "sidebar",
  collapsible = "offcanvas",
  onPhoneBack,
  className,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  side?: "left" | "right"
  variant?: "sidebar" | "floating" | "inset"
  collapsible?: "offcanvas" | "icon" | "none"
  /** A panel opened inside navigation gets the first Back. */
  onPhoneBack?: () => void
}) {
  const { isMobile, state, openMobile, setOpenMobile } = useSidebar()
  const drawerOpen = isMobile && openMobile
  const returnFocus = useFocusReturn(drawerOpen)
  const surface = usePhoneOverlay(drawerOpen, onPhoneBack ?? (() => setOpenMobile(false)))
  React.useEffect(() => {
    if (!drawerOpen) return
    const close = () => setOpenMobile(false)
    window.addEventListener(NAVIGATION_HELD, close)
    return () => window.removeEventListener(NAVIGATION_HELD, close)
  }, [drawerOpen, setOpenMobile])

  if (collapsible === "none") {
    return (
      <div
        data-slot="sidebar"
        className={cn(
          "flex h-full w-(--sidebar-width) flex-col bg-sidebar text-sidebar-foreground",
          className,
        )}
        {...props}
      >
        {children}
      </div>
    )
  }

  if (isMobile) {
    return (
      <Sheet open={openMobile} onOpenChange={setOpenMobile} {...props}>
        <SheetContent
          ref={surface}
          data-sidebar="sidebar"
          data-slot="sidebar"
          data-mobile="true"
          data-phone-screen="navigation"
          showCloseButton={false}
          className={cn(
            "top-[var(--overlay-top,env(safe-area-inset-top,0px))] h-[var(--overlay-height,calc(100dvh-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px)))] max-w-[calc(100vw-2rem)] bg-sidebar p-0 text-sidebar-foreground",
            // On wider screens the drawer still fits a full rail beside a cutout.
            side === "left"
              ? "w-[calc(var(--sidebar-width)+env(safe-area-inset-left,0px))] pl-safe"
              : "w-[calc(var(--sidebar-width)+env(safe-area-inset-right,0px))] pr-safe",
          )}
          onCloseAutoFocus={(event) => {
            // The strip's button lives outside the sheet. A destination
            // that took focus during the slide keeps it.
            keepMovedFocus(event)
            returnFocus(event)
          }}
          style={
            {
              "--sidebar-width": SIDEBAR_WIDTH_MOBILE,
            } as React.CSSProperties
          }
          side={side}
        >
          <SheetHeader className="sr-only">
            <SheetTitle>Sidebar</SheetTitle>
            <SheetDescription>Displays the mobile sidebar.</SheetDescription>
          </SheetHeader>
          {/* The overlay already excludes the status bar and home indicator.
              Give a focused item room inside those edges, including when
              wrapped notice text puts its border on a fractional pixel. */}
          <div className="flex min-h-0 flex-1 scroll-py-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain">
            {children}
          </div>
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <div
      className="group peer hidden text-sidebar-foreground xl:block"
      data-state={state}
      data-collapsible={state === "collapsed" ? collapsible : ""}
      data-variant={variant}
      data-side={side}
      data-slot="sidebar"
    >
      {/* This is what handles the sidebar gap on desktop */}
      <div
        data-slot="sidebar-gap"
        className={cn(
          "relative w-(--sidebar-width) bg-transparent transition-[width] duration-200 ease-linear",
          "group-data-[collapsible=offcanvas]:w-0",
          "group-data-[side=right]:rotate-180",
          variant === "floating" || variant === "inset"
            ? "group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4)))]"
            : "group-data-[collapsible=icon]:w-(--sidebar-width-icon)",
        )}
      />
      <div
        data-slot="sidebar-container"
        className={cn(
          "fixed inset-y-0 z-raised hidden h-svh w-(--sidebar-width) transition-[left,right,width] duration-200 ease-linear xl:flex",
          side === "left"
            ? "left-0 group-data-[collapsible=offcanvas]:left-[calc(var(--sidebar-width)*-1)]"
            : "right-0 group-data-[collapsible=offcanvas]:right-[calc(var(--sidebar-width)*-1)]",
          // Adjust the padding for floating and inset variants.
          variant === "floating" || variant === "inset"
            ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
            : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",
          className,
        )}
        {...props}
      >
        <div
          data-sidebar="sidebar"
          data-slot="sidebar-inner"
          className="flex h-full w-full flex-col bg-sidebar group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border group-data-[variant=floating]:shadow-sm"
        >
          {children}
        </div>
      </div>
    </div>
  )
}

function SidebarTrigger({
  backTo,
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button> & {
  /** Inside phone navigation the trigger goes back one level or closes the sheet. */
  backTo?: string
}) {
  const { toggleSidebar, isMobile, open, openMobile } = useSidebar()
  const showing = isMobile ? openMobile : open

  const trigger = (
    <Button
      data-sidebar="trigger"
      data-slot="sidebar-trigger"
      variant="ghost"
      size="icon"
      aria-label={backTo ? `Back to ${backTo}` : "Toggle the sidebar"}
      aria-expanded={backTo ? undefined : showing}
      className={cn("size-7", className)}
      onClick={(event) => {
        onClick?.(event)
        if (backTo || event.defaultPrevented) return
        // Tapping a button does not give it focus in every browser.
        if (isMobile && !openMobile) event.currentTarget.focus({ preventScroll: true })
        toggleSidebar()
      }}
      {...props}
    >
      {backTo ? (
        <ArrowLeft aria-hidden className="size-5" />
      ) : showing ? (
        <SidebarLeftClose />
      ) : (
        <SidebarLeftOpen />
      )}
    </Button>
  )
  // The phone's Back button receives focus on entry. A tooltip would consume
  // the first Escape. SheetClose lets a nested group handle Back first.
  return backTo ? <SheetClose asChild>{trigger}</SheetClose> : trigger
}

function SidebarInset({ className, ...props }: React.ComponentProps<"main">) {
  return (
    <main
      data-slot="sidebar-inset"
      className={cn(
        // min-w-0 is load-bearing: as a flex child this defaults to
        // min-width:auto, so a wide table's intrinsic width pushed the whole
        // page sideways instead of scrolling inside its own container.
        "relative flex w-full min-w-0 flex-1 flex-col bg-background",
        "md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ml-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ml-2",
        className,
      )}
      {...props}
    />
  )
}

function SidebarInput({ className, ...props }: React.ComponentProps<typeof Input>) {
  return (
    <Input
      data-slot="sidebar-input"
      data-sidebar="input"
      className={cn("h-8 w-full bg-background shadow-none", className)}
      {...props}
    />
  )
}

function SidebarHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-header"
      data-sidebar="header"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  )
}

function SidebarFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-footer"
      data-sidebar="footer"
      className={cn("flex flex-col gap-2 p-2", className)}
      {...props}
    />
  )
}

function SidebarSeparator({ className, ...props }: React.ComponentProps<typeof Separator>) {
  return (
    <Separator
      data-slot="sidebar-separator"
      data-sidebar="separator"
      className={cn("mx-2 w-auto bg-sidebar-border", className)}
      {...props}
    />
  )
}

function SidebarContent({ className, ...props }: React.ComponentProps<"div">) {
  const { isMobile } = useSidebar()
  return (
    <div
      data-slot="sidebar-content"
      data-sidebar="content"
      className={cn(
        "flex min-h-0 flex-1 flex-col gap-2 overflow-auto group-data-[collapsible=icon]:overflow-hidden",
        // In the drawer the list takes its natural height and grows to
        // anchor the account at the foot when there is room to spare.
        isMobile && "flex-[1_0_auto] overflow-visible",
        className,
      )}
      {...props}
    />
  )
}

function SidebarGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group"
      data-sidebar="group"
      className={cn("relative flex w-full min-w-0 flex-col p-2", className)}
      {...props}
    />
  )
}

function SidebarGroupLabel({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"div"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "div"

  // Just Hub's group label: the eyebrow's caps in the faint ink, 14px of label
  // and 6px to the first row. It names the rows under it and steps back from
  // them; in the muted ink it was as bright as the glyphs and competed with the
  // rows it heads.
  return (
    <Comp
      data-slot="sidebar-group-label"
      data-sidebar="group-label"
      className={cn(
        "eyebrow flex h-5 shrink-0 items-start truncate px-2 text-faint transition-[margin,opacity] duration-200 ease-linear select-none",
        "group-data-[collapsible=icon]:-mt-8 group-data-[collapsible=icon]:opacity-0",
        className,
      )}
      {...props}
    />
  )
}

function SidebarGroupAction({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="sidebar-group-action"
      data-sidebar="group-action"
      className={cn(
        "absolute top-3.5 right-3 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground focus-ring transition-transform hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&>svg]:size-4 [&>svg]:shrink-0",
        // Increases the hit area of the button on mobile.
        "after:absolute after:-inset-2 md:after:hidden",
        "group-data-[collapsible=icon]:hidden",
        className,
      )}
      {...props}
    />
  )
}

function SidebarGroupContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-group-content"
      data-sidebar="group-content"
      className={cn("w-full text-sm", className)}
      {...props}
    />
  )
}

function SidebarMenu({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu"
      data-sidebar="menu"
      className={cn("flex w-full min-w-0 flex-col gap-2", className)}
      {...props}
    />
  )
}

function SidebarMenuItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-item"
      data-sidebar="menu-item"
      className={cn("group/menu-item relative", className)}
      {...props}
    />
  )
}

const sidebarMenuButtonVariants = cva(
  // Just Hub's row (its `ui/sidebar.tsx`). The rail reads in four steps of ink
  // rather than three weights: the group label faint, the glyph muted, the
  // label secondary at 500, and the page you are on primary. Every row is the
  // same weight, so the current one does not widen as it lights, and a row's
  // words lead its glyph instead of the glyph out-shouting them.
  //
  // Where you are is the selection fill, primary text and the glyph in the
  // mark's ice, and nothing at the row's edge (No colour bars). The glyph was
  // kept in the row's colour while the brand was orange (Sep 2026), when it
  // read as a warning badge; ice reads as lit. Only the first glyph takes it: a
  // chevron or a dot after the label keeps its own.
  //
  // The pointer gets the control fill, as the search field above the rows
  // has, not the selection's (§6): they were one colour, so the page you are
  // on and the row under the pointer looked the same. A current row keeps its
  // fill under the pointer.
  //
  // Only the ink and the fill ease. `transition-colors` would ease the focus
  // ring's colour too, so the ring faded in after a Tab rather than being
  // there at once (states.md), and a read straight after focus saw it halfway.
  "group/menu-button peer/menu-button relative flex w-full min-w-0 items-center gap-2.5 overflow-hidden rounded-md px-2 text-left text-body font-medium text-secondary-foreground focus-ring transition-[color,background-color] duration-fast select-none group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! hover:bg-control hover:text-foreground active:bg-control-active active:text-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-[active=true]:bg-accent data-[active=true]:text-foreground data-[active=true]:hover:bg-accent data-[active=true]:active:bg-accent data-[state=open]:hover:bg-control [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0 [&>svg:first-child]:text-muted-foreground [&>svg:first-child]:transition-colors data-[active=true]:[&>svg:first-child]:text-brand",
  {
    variants: {
      variant: {
        default: "",
        outline:
          "bg-background shadow-[0_0_0_1px_var(--sidebar-border)] hover:shadow-[0_0_0_1px_var(--sidebar-accent)]",
      },
      // A landscape phone can be wider than md and still needs a full
      // touch target for every row, as the account menu does.
      size: {
        default: "h-11 md:pointer-fine:h-8",
        sm: "h-11 text-hint md:pointer-fine:h-7",
        lg: "h-12 group-data-[collapsible=icon]:p-0!",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
)

function SidebarMenuButton({
  asChild = false,
  isActive = false,
  variant = "default",
  size = "default",
  tooltip,
  className,
  ...props
}: React.ComponentProps<"button"> & {
  asChild?: boolean
  isActive?: boolean
  tooltip?: string | React.ComponentProps<typeof TooltipContent>
} & VariantProps<typeof sidebarMenuButtonVariants>) {
  const Comp = asChild ? Slot.Root : "button"
  const { isMobile, state } = useSidebar()

  const button = (
    <Comp
      data-slot="sidebar-menu-button"
      data-sidebar="menu-button"
      data-size={size}
      data-active={isActive}
      // The fill says which row is lit to the eye only. A link that is lit is
      // the page you are on, and says so; a row that is not a link (a group
      // that opens a panel) names what it is the current one of itself.
      aria-current={isActive && asChild ? "page" : undefined}
      className={cn(sidebarMenuButtonVariants({ variant, size }), className)}
      {...props}
    />
  )

  if (!tooltip) {
    return button
  }

  if (typeof tooltip === "string") {
    tooltip = {
      children: tooltip,
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent
        side="right"
        align="center"
        hidden={state !== "collapsed" || isMobile}
        {...tooltip}
      />
    </Tooltip>
  )
}

function SidebarMenuAction({
  className,
  asChild = false,
  showOnHover = false,
  ...props
}: React.ComponentProps<"button"> & {
  asChild?: boolean
  showOnHover?: boolean
}) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="sidebar-menu-action"
      data-sidebar="menu-action"
      className={cn(
        "absolute top-1.5 right-1 flex aspect-square w-5 items-center justify-center rounded-md p-0 text-sidebar-foreground focus-ring transition-transform peer-hover/menu-button:text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground [&>svg]:size-4 [&>svg]:shrink-0",
        // Increases the hit area of the button on mobile.
        "after:absolute after:-inset-2 md:after:hidden",
        "peer-data-[size=sm]/menu-button:top-1",
        "peer-data-[size=default]/menu-button:top-1.5",
        "peer-data-[size=lg]/menu-button:top-2.5",
        "group-data-[collapsible=icon]:hidden",
        showOnHover &&
          "group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 peer-data-[active=true]/menu-button:text-sidebar-accent-foreground data-[state=open]:opacity-100 md:opacity-0",
        className,
      )}
      {...props}
    />
  )
}

function SidebarMenuBadge({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sidebar-menu-badge"
      data-sidebar="menu-badge"
      className={cn(
        "pointer-events-none absolute right-1 flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-xs font-medium text-sidebar-foreground tabular-nums select-none",
        "peer-hover/menu-button:text-sidebar-accent-foreground peer-data-[active=true]/menu-button:text-sidebar-accent-foreground",
        "peer-data-[size=sm]/menu-button:top-1",
        "peer-data-[size=default]/menu-button:top-1.5",
        "peer-data-[size=lg]/menu-button:top-2.5",
        "group-data-[collapsible=icon]:hidden",
        className,
      )}
      {...props}
    />
  )
}

const SKELETON_WIDTHS = ["62%", "78%", "54%", "86%", "70%"]

function SidebarMenuSkeleton({
  className,
  showIcon = false,
  index = 0,
  ...props
}: React.ComponentProps<"div"> & {
  showIcon?: boolean
  index?: number
}) {
  // Upstream randomises this width, which makes the server and client renders
  // disagree and trips hydration. Cycling a fixed set keeps the ragged look
  // while rendering identically on both sides.
  const width = SKELETON_WIDTHS[index % SKELETON_WIDTHS.length]

  return (
    <div
      data-slot="sidebar-menu-skeleton"
      data-sidebar="menu-skeleton"
      className={cn("flex h-11 items-center gap-2 rounded-md px-2 md:pointer-fine:h-8", className)}
      {...props}
    >
      {showIcon && <Skeleton className="size-4 rounded-md" data-sidebar="menu-skeleton-icon" />}
      <Skeleton
        className="h-4 max-w-(--skeleton-width) flex-1"
        data-sidebar="menu-skeleton-text"
        style={
          {
            "--skeleton-width": width,
          } as React.CSSProperties
        }
      />
    </div>
  )
}

function SidebarMenuSub({ className, ...props }: React.ComponentProps<"ul">) {
  return (
    <ul
      data-slot="sidebar-menu-sub"
      data-sidebar="menu-sub"
      className={cn(
        "mx-3.5 flex min-w-0 translate-x-px flex-col gap-2 border-l border-sidebar-border px-2.5 py-1",
        "group-data-[collapsible=icon]:hidden",
        className,
      )}
      {...props}
    />
  )
}

function SidebarMenuSubItem({ className, ...props }: React.ComponentProps<"li">) {
  return (
    <li
      data-slot="sidebar-menu-sub-item"
      data-sidebar="menu-sub-item"
      className={cn("group/menu-sub-item relative", className)}
      {...props}
    />
  )
}

function SidebarMenuSubButton({
  asChild = false,
  size = "md",
  isActive = false,
  className,
  ...props
}: React.ComponentProps<"a"> & {
  asChild?: boolean
  size?: "sm" | "md"
  isActive?: boolean
}) {
  const Comp = asChild ? Slot.Root : "a"

  return (
    <Comp
      data-slot="sidebar-menu-sub-button"
      data-sidebar="menu-sub-button"
      data-size={size}
      data-active={isActive}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "flex h-11 min-w-0 -translate-x-px items-center gap-2 overflow-hidden rounded-md px-2 text-sidebar-foreground focus-ring hover:bg-menu-hover hover:text-sidebar-accent-foreground active:bg-menu-hover active:text-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 md:pointer-fine:h-7 [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-sidebar-accent-foreground",
        "font-normal data-[active=true]:bg-accent data-[active=true]:font-medium data-[active=true]:text-sidebar-accent-foreground",
        "[&[data-active=true]>svg]:text-sidebar-accent-foreground",
        size === "sm" && "text-xs",
        size === "md" && "text-sm",
        "group-data-[collapsible=icon]:hidden",
        className,
      )}
      {...props}
    />
  )
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInput,
  SidebarInset,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
}
