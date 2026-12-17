import { STORAGE_LIMIT } from "@/components/database/ops/performance-api"

/**
 * Keep a list's search, order and fold when returning from a detail page.
 * The shared poll keys also let a table or session open on figures already
 * read by its list, without importing that list into the detail route
 * (`page-modules.test.js`).
 */

export const statementsFilterKey = (id: number) => `databases.${id}.performance.statements.filter`

export const tablesFilterKey = (id: number) => `databases.${id}.performance.tables.filter`
export const tablesOrderKey = (id: number) => `databases.${id}.performance.tables.order`
export const tableStatsKey = (id: number) => `/databases/${id}/tablestats?limit=${STORAGE_LIMIT}`

export const sessionsFilterKey = (id: number) => `databases.${id}.performance.sessions.filter`
export const sessionsIdleKey = (id: number) => `databases.${id}.performance.idle`
export const activityKey = (id: number) => `/databases/${id}/activity`

/** What a table's bytes are, in the colours of the strip that draws them. */
export const TABLE_PARTS = [
  { key: "tableBytes", label: "Rows", color: "var(--chart-1)" },
  { key: "indexBytes", label: "Indexes", color: "var(--chart-2)" },
  { key: "toastBytes", label: "Large values", color: "var(--chart-4)" },
] as const
