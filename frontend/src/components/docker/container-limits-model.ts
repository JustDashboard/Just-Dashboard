/** The fields as a limit fills them: MiB and cores, empty for none. */
export function limitFields(memoryLimit: number, cpuLimit: number) {
  return {
    memory: memoryLimit > 0 ? String(Math.round(memoryLimit / 2 ** 20)) : "",
    cpus: cpuLimit > 0 ? String(Number(cpuLimit.toFixed(2))) : "",
  }
}

/**
 * The least each limit may be, as Docker takes them: the Engine refuses a
 * memory limit under 6 MiB, and a processor limit under a hundredth of a core.
 */
const LEAST_MEMORY_MB = 6
const LEAST_CPUS = 0.01

type Fields = { memory: string; cpus: string }

/**
 * Why a field cannot be applied, in the words its line says it, or undefined
 * when it can: left as it opened, emptied (which lifts the limit), or a limit
 * Docker takes. Said on the field, so Apply is never off without a reason.
 * `hostCpus`, when known, is the most cores Docker takes: it refuses more
 * than the server has ("range of CPUs is from 0.01 to 12.00").
 */
export function limitErrors(fields: Fields, current: Fields, hostCpus?: number): Partial<Fields> {
  const errors: Partial<Fields> = {}
  const memory = fields.memory.trim()
  if (memory !== current.memory && memory !== "") {
    const n = Number(memory)
    if (!Number.isInteger(n) || n <= 0) errors.memory = "A whole number of MiB"
    else if (n < LEAST_MEMORY_MB) errors.memory = `At least ${LEAST_MEMORY_MB} MiB`
  }
  const cpus = fields.cpus.trim()
  if (cpus !== current.cpus && cpus !== "") {
    const n = Number(cpus)
    if (!Number.isFinite(n) || n <= 0) errors.cpus = "A number of cores above 0"
    else if (n < LEAST_CPUS) errors.cpus = `At least ${LEAST_CPUS} cores`
    else if (hostCpus && n > hostCpus)
      errors.cpus = `At most ${hostCpus} ${hostCpus === 1 ? "core" : "cores"}, the server's count`
  }
  return errors
}

/**
 * What Apply sends: each field that differs from how it opened, a number as
 * the new limit and an emptied one as `-1`, which lifts it. Undefined when
 * nothing differs, or a field holds something that is not a limit Docker
 * takes (`limitErrors` says which and why).
 */
export function limitsChange(
  fields: Fields,
  current: Fields,
  hostCpus?: number,
): { memoryMb?: number; cpus?: number } | undefined {
  const errors = limitErrors(fields, current, hostCpus)
  if (errors.memory || errors.cpus) return undefined
  const read = (value: string, was: string) => {
    const text = value.trim()
    if (text === was) return undefined
    return text === "" ? -1 : Number(text)
  }
  const memoryMb = read(fields.memory, current.memory)
  const cpus = read(fields.cpus, current.cpus)
  if (memoryMb === undefined && cpus === undefined) return undefined
  return { memoryMb, cpus }
}
