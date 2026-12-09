/** The fields as a limit fills them: MiB and cores, empty for none. */
export function limitFields(memoryLimit: number, cpuLimit: number) {
  return {
    memory: memoryLimit > 0 ? String(Math.round(memoryLimit / 2 ** 20)) : "",
    cpus: cpuLimit > 0 ? String(Number(cpuLimit.toFixed(2))) : "",
  }
}

/**
 * What Apply sends: each field that differs from how it opened, a number as
 * the new limit and an emptied one as `-1`, which lifts it. Undefined when
 * nothing differs, or a field holds something that is not a positive number.
 */
export function limitsChange(
  fields: { memory: string; cpus: string },
  current: { memory: string; cpus: string },
): { memoryMb?: number; cpus?: number } | undefined {
  const read = (value: string, was: string, whole: boolean) => {
    const text = value.trim()
    if (text === was) return undefined
    if (text === "") return -1
    const n = Number(text)
    return n > 0 && (whole ? Number.isInteger(n) : Number.isFinite(n)) ? n : Number.NaN
  }
  const memoryMb = read(fields.memory, current.memory, true)
  const cpus = read(fields.cpus, current.cpus, false)
  if (Number.isNaN(memoryMb) || Number.isNaN(cpus)) return undefined
  if (memoryMb === undefined && cpus === undefined) return undefined
  return { memoryMb, cpus }
}
