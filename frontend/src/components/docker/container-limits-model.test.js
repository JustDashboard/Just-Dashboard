import { describe, expect, test } from "bun:test"
import { limitFields, limitsChange, limitsProblems } from "./container-limits-model"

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
      // Under Docker's 6 MiB floor, which the backend refuses.
      { memory: "5", cpus: "" },
      { memory: "", cpus: "Infinity" },
    ]) {
      expect(limitsChange(fields, current)).toBeUndefined()
    }
    expect(limitsChange({ memory: "6", cpus: "" }, current)).toEqual({
      memoryMb: 6,
      cpus: undefined,
    })
  })

  test("says why a field is not a limit, and nothing for one that is", () => {
    const current = limitFields(2 * GB, 2)
    expect(limitsProblems(current, current)).toEqual({ memory: undefined, cpus: undefined })
    expect(limitsProblems({ memory: "", cpus: "" }, current)).toEqual({
      memory: undefined,
      cpus: undefined,
    })
    const wrong = limitsProblems({ memory: "512.5", cpus: "0" }, current)
    expect(wrong.memory).toBe("A whole number of MiB, 6 or more; empty for no limit")
    expect(wrong.cpus).toBe("A number of cores above 0, such as 0.5; empty for no limit")
    expect(limitsProblems({ memory: "3", cpus: "1" }, current).memory).toContain("6 or more")
  })
})
