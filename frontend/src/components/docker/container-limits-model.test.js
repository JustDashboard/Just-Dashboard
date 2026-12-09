import { describe, expect, test } from "bun:test"
import { limitErrors, limitFields, limitsChange } from "./container-limits-model"

const GB = 2 ** 30

describe("the Limits dialog's change", () => {
  test("opens holding the limits as they stand, empty for none", () => {
    expect(limitFields(2 * GB, 1.5)).toEqual({ memory: "2048", cpus: "1.5" })
    expect(limitFields(0, 0)).toEqual({ memory: "", cpus: "" })
    expect(limitFields(0, 1 / 3)).toEqual({ memory: "", cpus: "0.33" })
  })

  test("sends only what differs from how it opened", () => {
    const current = limitFields(2 * GB, 2)
    expect(limitsChange(current, current)).toBeUndefined()
    expect(limitsChange({ memory: "1024", cpus: "2" }, current)).toEqual({
      memoryMb: 1024,
      cpus: undefined,
    })
    expect(limitsChange({ memory: "2048", cpus: " 0.5 " }, current)).toEqual({
      memoryMb: undefined,
      cpus: 0.5,
    })
  })

  test("an emptied field lifts its limit", () => {
    const current = limitFields(2 * GB, 2)
    expect(limitsChange({ memory: "", cpus: "2" }, current)).toEqual({
      memoryMb: -1,
      cpus: undefined,
    })
    expect(limitsChange({ memory: "", cpus: " " }, current)).toEqual({ memoryMb: -1, cpus: -1 })
    // A field that opened empty has no limit to lift.
    expect(limitsChange({ memory: "", cpus: "" }, limitFields(0, 0))).toBeUndefined()
  })

  test("refuses what is not a limit", () => {
    const current = limitFields(0, 0)
    for (const fields of [
      { memory: "0", cpus: "" },
      { memory: "-1", cpus: "" },
      { memory: "512.5", cpus: "" },
      { memory: "4", cpus: "" },
      { memory: "", cpus: "abc" },
      { memory: "", cpus: "-2" },
      { memory: "", cpus: "0" },
      { memory: "", cpus: "0.001" },
      { memory: "5", cpus: "" },
      { memory: "", cpus: "Infinity" },
      // A good figure beside a bad one is not applied half.
      { memory: "512", cpus: "abc" },
    ]) {
      expect(limitsChange(fields, current)).toBeUndefined()
    }
  })

  test("says on the field why it cannot be applied", () => {
    const current = limitFields(2 * GB, 2)
    expect(limitErrors(current, current)).toEqual({})
    expect(limitErrors({ memory: "", cpus: "" }, current)).toEqual({})
    expect(limitErrors({ memory: "1e3", cpus: "0.25" }, current)).toEqual({})
    expect(limitErrors({ memory: "abc", cpus: "0" }, current)).toEqual({
      memory: "A whole number of MiB",
      cpus: "A number of cores above 0",
    })
    expect(limitErrors({ memory: "512.5", cpus: "-1" }, current)).toEqual({
      memory: "A whole number of MiB",
      cpus: "A number of cores above 0",
    })
    expect(limitErrors({ memory: "5", cpus: "0.005" }, current)).toEqual({
      memory: "At least 6 MiB",
      cpus: "At least 0.01 cores",
    })
    expect(limitsChange({ memory: "6", cpus: "0.01" }, current)).toEqual({
      memoryMb: 6,
      cpus: 0.01,
    })
  })

  test("takes no more cores than the server has, once a reading has said how many", () => {
    // Docker: "range of CPUs is from 0.01 to 12.00, as there are only 12 CPUs available".
    const current = limitFields(0, 0)
    expect(limitErrors({ memory: "", cpus: "16" }, current, 12)).toEqual({
      cpus: "At most 12 cores, the server's count",
    })
    expect(limitErrors({ memory: "", cpus: "2" }, current, 1).cpus).toBe(
      "At most 1 core, the server's count",
    )
    expect(limitsChange({ memory: "", cpus: "16" }, current, 12)).toBeUndefined()
    expect(limitsChange({ memory: "", cpus: "12" }, current, 12)).toEqual({
      memoryMb: undefined,
      cpus: 12,
    })
    // Not yet read: the server says it, as before.
    expect(limitsChange({ memory: "", cpus: "16" }, current)).toEqual({
      memoryMb: undefined,
      cpus: 16,
    })
  })
})
