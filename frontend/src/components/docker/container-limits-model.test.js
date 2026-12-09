import { describe, expect, test } from "bun:test"
import { limitFields, limitsChange } from "./container-limits-model"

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
      { memory: "", cpus: "abc" },
      { memory: "", cpus: "-2" },
    ]) {
      expect(limitsChange(fields, current)).toBeUndefined()
    }
  })
})
