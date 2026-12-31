/**
 * The label columns of the `DetailList`s that stand under one another. Each
 * list measured its own longest label, so two lists on a page started their
 * values in two places. One width per page: its values are one column.
 */

/** Every settings page: "Server connections" fits beside a pointer and takes two lines on a phone. */
export const SETTING_FACTS =
  "grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)] gap-y-2.5 sm:grid-cols-[8rem_minmax(0,1fr)]"

/** A table's own page, as wide as "Vacuumed by the engine". */
export const TABLE_FACTS = "grid-cols-[minmax(0,9.5rem)_minmax(0,1fr)]"

/** A SQLite file's page, as wide as "Write-ahead log". */
export const FILE_FACTS = "grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)]"
