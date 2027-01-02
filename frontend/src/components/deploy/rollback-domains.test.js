import { expect, test } from "bun:test"
import { matchingDeployment, rollbackDomains } from "./rollback-domains"

const served = { hostname: "live.example.test", route: "served" }
const observed = {
  evidence: "release",
  releaseId: 31,
  domains: { status: "available", domains: [served] },
}

test("the project and its summary must both identify the environment being reviewed", () => {
  const deployment = { id: 7, environmentId: 13, environmentKind: "staging", liveReleaseId: 31 }
  const detail = { project: { id: 7 }, deployment }
  expect(matchingDeployment(detail, 7, 13, "staging")).toBe(deployment)
  expect(matchingDeployment(undefined, 7, 13, "staging")).toBeUndefined()
  expect(matchingDeployment(detail, 7, 12, "staging")).toBeUndefined()
  expect(matchingDeployment(detail, 7, 13, "production")).toBeUndefined()
  const wrongProject = { ...detail, project: { id: 8 } }
  expect(matchingDeployment(wrongProject, 7, 13, "staging")).toBeUndefined()
  expect(matchingDeployment(wrongProject, 8, 13, "staging")).toBeUndefined()
})

test("only operations for the live release can confirm rollback domains", () => {
  expect(rollbackDomains(31, observed)).toEqual(["live.example.test"])
  expect(rollbackDomains(31, undefined)).toBeUndefined()
  expect(rollbackDomains(undefined, observed)).toBeUndefined()
  expect(rollbackDomains(32, observed)).toBeUndefined()
  expect(rollbackDomains(31, { ...observed, releaseId: undefined })).toBeUndefined()
  expect(rollbackDomains(31, { ...observed, evidence: "none" })).toBeUndefined()
})

test("an available empty list means no public domains, unlike missing or unavailable evidence", () => {
  const read = (domains) => rollbackDomains(31, { ...observed, domains })
  expect(read({ status: "available", domains: [] })).toEqual([])
  expect(read({ status: "available" })).toBeUndefined()
  expect(read(undefined)).toBeUndefined()
  expect(read({ status: "unavailable", domains: [] })).toBeUndefined()
  expect(read({ status: "unavailable", domains: [served] })).toBeUndefined()
})

test("a missing, contested or unreadable route cannot confirm the list, even beside a served one", () => {
  for (const route of ["missing", "foreign", "conflict", "unavailable", undefined]) {
    const domains = { status: "available", domains: [served, { hostname: "saved.test", route }] }
    expect(rollbackDomains(31, { ...observed, domains })).toBeUndefined()
  }
})
