/** The switches as the header names them. A site stores the subdomain choice inverted. */
export type HSTSValues = {
  maxAge?: number
  includeSubDomains?: boolean
  preload?: boolean
}

export const HSTS_DEFAULT_MAX_AGE = 15552000
export const HSTS_PRELOAD_MAX_AGE = 31536000

/** Settings and their live summaries use the same lifetimes. */
export const HSTS_MAX_AGES: { value: number; label: string }[] = [
  { value: 300, label: "5 minutes (while testing)" },
  { value: 86400, label: "1 day" },
  { value: 2592000, label: "30 days" },
  { value: HSTS_DEFAULT_MAX_AGE, label: "6 months" },
  { value: HSTS_PRELOAD_MAX_AGE, label: "1 year" },
  { value: 63072000, label: "2 years" },
]

/** Preload needs a year and every subdomain. Keep a longer lifetime, even a custom one. */
export function withPreload(hsts: HSTSValues): HSTSValues {
  const maxAge = hsts.maxAge || HSTS_DEFAULT_MAX_AGE
  return {
    ...hsts,
    maxAge: Math.max(maxAge, HSTS_PRELOAD_MAX_AGE),
    includeSubDomains: true,
    preload: true,
  }
}
