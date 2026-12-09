/** The fields as a limit fills them: MiB and cores, empty for none. */
export function limitFields(memoryLimit: number, cpuLimit: number) {
  return {
    memory: memoryLimit > 0 ? String(Math.round(memoryLimit / 2 ** 20)) : "",
    cpus: cpuLimit > 0 ? String(Number(cpuLimit.toFixed(2))) : "",
  }
}

type LimitFields = { memory: string; cpus: string }

/** Docker's floor for a memory limit, which the backend holds an update to. */
const LEAST_MEMORY_MB = 6

/**
 * Each field as Apply would send it: undefined when it is as it opened, `-1`
 * when it was emptied (which lifts the limit), the number when it is a
 * limit, and NaN when it holds something that is not one.
 */
function readFields(fields: LimitFields, current: LimitFields) {
  const read = (value: string, was: string, valid: (n: number) => boolean) => {
    const text = value.trim()
    if (text === was) return undefined
    if (text === "") return -1
    const n = Number(text)
    return Number.isFinite(n) && valid(n) ? n : Number.NaN
  }
  return {
    memoryMb: read(
      fields.memory,
      current.memory,
      (n) => Number.isInteger(n) && n >= LEAST_MEMORY_MB,
    ),
    cpus: read(fields.cpus, current.cpus, (n) => n > 0),
  }
}

/**
 * What Apply sends: each field that differs from how it opened, a number as
 * the new limit and an emptied one as `-1`, which lifts it. Undefined when
 * nothing differs, or a field holds something that is not a limit.
 */
export function limitsChange(
  fields: LimitFields,
  current: LimitFields,
): { memoryMb?: number; cpus?: number } | undefined {
  const { memoryMb, cpus } = readFields(fields, current)
  if (Number.isNaN(memoryMb) || Number.isNaN(cpus)) return undefined
  if (memoryMb === undefined && cpus === undefined) return undefined
  return { memoryMb, cpus }
}

/**
 * Why Apply holds back, by field: what a field that is not a limit should
 * hold, said where the field's line is, rather than a button that stays
 * disabled for no reason given.
 */
export function limitsProblems(
  fields: LimitFields,
  current: LimitFields,
): { memory?: string; cpus?: string } {
  const { memoryMb, cpus } = readFields(fields, current)
  return {
    memory: Number.isNaN(memoryMb)
      ? `A whole number of MiB, ${LEAST_MEMORY_MB} or more; empty for no limit`
      : undefined,
    cpus: Number.isNaN(cpus)
      ? "A number of cores above 0, such as 0.5; empty for no limit"
      : undefined,
  }
}
