/** The same accounting limits apply on either side of the interface. */
export const CAKE_NUMBERS = {
  overhead: {
    min: -64,
    max: 256,
    label: "Overhead",
    field: "Overhead bytes",
    hint: "Added per packet.",
  },
  mpu: {
    min: 0,
    max: 256,
    label: "Minimum packet size",
    field: "Minimum packet bytes",
    hint: "The smallest accounted packet.",
  },
  rttMillis: {
    min: 10,
    max: 1000,
    label: "RTT",
    field: "Expected RTT in milliseconds",
    hint: "Tunes queue control. Actual latency is measured separately.",
  },
} as const

export type CakeNumbers = Record<keyof typeof CAKE_NUMBERS, string>

export function cakeNumberProblem(draft: CakeNumbers) {
  for (const key of Object.keys(CAKE_NUMBERS) as (keyof CakeNumbers)[]) {
    const { min, max, label } = CAKE_NUMBERS[key]
    const text = draft[key].trim()
    const value = Number(text)
    if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max)
      return `${label} must be a whole number from ${min} to ${max}.`
  }
}
