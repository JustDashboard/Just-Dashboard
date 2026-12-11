import { expect, test } from "bun:test"
import { certificateDigest, certificateOrigin } from "./certificate-digest"

const cert = (name, overrides = {}) => ({
  name,
  path: `/etc/letsencrypt/live/${name}/fullchain.pem`,
  source: "certbot",
  issuer: "E7",
  daysLeft: 60,
  expired: false,
  expiring: false,
  usedBy: [name],
  ...overrides,
})

test("the head says when the next one runs out while every certificate is valid", () => {
  const digest = certificateDigest([cert("a.example.com", { daysLeft: 71 }), cert("b.example.com")])
  expect(digest.head).toEqual({ text: "next expiry in 60 days" })
  expect(digest.shown.map((c) => c.name)).toEqual(["b.example.com", "a.example.com"])
})

test("one that browsers refuse leads, and the head counts it", () => {
  const digest = certificateDigest([
    cert("fine.example.com"),
    cert("due.example.com", { daysLeft: 9, expiring: true }),
    cert("gone.example.com", { daysLeft: -2, expired: true }),
  ])
  expect(digest.head).toEqual({ text: "1 not valid, 1 due for renewal", tone: "danger" })
  expect(
    certificateDigest([cert("gone.example.com", { daysLeft: -2, expired: true })]).head,
  ).toEqual({ text: "1 not valid", tone: "danger" })
  expect(digest.shown[0].name).toBe("gone.example.com")
  expect(digest.shown[1].name).toBe("due.example.com")
})

test("a renewal that is due is a warning in the head", () => {
  const digest = certificateDigest([
    cert("fine.example.com"),
    cert("due.example.com", { daysLeft: 9, expiring: true }),
  ])
  expect(digest.head).toEqual({ text: "1 due for renewal", tone: "warning" })
})

test("a certificate Caddy holds for a name nothing routes is neither counted nor first", () => {
  const digest = certificateDigest([
    cert("old.example.com", { source: "caddy", usedBy: [], daysLeft: -4, expired: true }),
    cert("live.example.com"),
  ])
  expect(digest.head).toEqual({ text: "next expiry in 60 days" })
  expect(digest.shown.map((c) => c.name)).toEqual(["live.example.com", "old.example.com"])
})

test("five are named", () => {
  const many = Array.from({ length: 8 }, (_, n) => cert(`s${n}.example.com`, { daysLeft: 30 + n }))
  expect(certificateDigest(many).shown).toHaveLength(5)
})

test("no certificate has no head", () => {
  expect(certificateDigest([])).toEqual({ shown: [] })
})

test("where a certificate came from", () => {
  expect(certificateOrigin({ source: "certbot" })).toBe("certbot")
  expect(certificateOrigin({ source: "nginx:app.example.com" })).toBe("named by a site")
  expect(certificateOrigin({ source: "imported", selfSigned: true })).toBe("self-signed")
})
