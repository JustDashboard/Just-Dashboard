import { cn } from "@/lib/utils"

// Keep the mark and actions together when they would leave no room for the
// process name. Measure the list inside its padding, where the row is drawn.
export const PROCESS_ROW =
  "@max-3xs/processes:grid @max-3xs/processes:compact-toolbar @max-3xs/processes:grid-cols-main-end @max-3xs/processes:gap-y-1"
export const PROCESS_SUBJECT =
  "min-w-0 flex-1 @max-3xs/processes:order-last @max-3xs/processes:col-span-full"
export const PROCESS_NAME =
  "flex min-w-0 items-baseline gap-2 @max-3xs/processes:flex-wrap @max-3xs/processes:gap-y-0 @max-3xs/processes:[&>button]:wrap-anywhere @max-3xs/processes:[&>button]:whitespace-normal"
export const PROCESS_FACTS =
  "col-span-2 col-start-2 flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-hint @max-3xs/processes:order-last @max-3xs/processes:col-span-full"

// The unit suffix and PID are copy controls. Let them take the second line
// before the title's overflow clip can hide the button.
export const COPY_TITLE =
  "inline-flex min-w-0 items-baseline gap-2 @max-3xs/identity:max-w-full @max-3xs/identity:flex-wrap @max-3xs/identity:gap-y-0 @max-3xs/identity:[--spacing:4px]"
export const COPY_ID =
  "group inline-flex shrink-0 items-center gap-1 rounded-sm font-mono text-body font-normal text-muted-foreground focus-ring hover:text-foreground @max-3xs/identity:min-h-[44px] @max-3xs/identity:max-w-full @max-3xs/identity:wrap-anywhere @max-3xs/identity:whitespace-normal"

// At large type the old height cap left only the sticky heading in view.
// Put the state and verbs under the job or timer in the same table row.
export const SCHEDULE_SCROLL = "@container/schedules max-h-[max(12rem,100svh-22rem)]"
export const SCHEDULE_TABLE = cn(
  "table-fixed @max-sm/schedules:block @max-sm/schedules:compact-toolbar",
  "@max-sm/schedules:[&_tbody]:block @max-sm/schedules:[&_thead]:sr-only",
  "@max-sm/schedules:[&_tbody_tr]:grid @max-sm/schedules:[&_tbody_tr]:grid-cols-main-end",
  "@max-sm/schedules:[&_td:first-child]:col-span-full @max-sm/schedules:[&_td:first-child]:pb-1",
  "@max-sm/schedules:[&_td:not(:first-child)]:pt-1 @max-sm/schedules:[&_td:not(:first-child)]:whitespace-normal",
  "@max-sm/schedules:[&_td:last-child]:col-end-3",
)
