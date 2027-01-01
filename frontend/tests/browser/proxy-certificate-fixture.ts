import { type Page } from "@playwright/test"
import { certs, json, yesterday } from "./proxy-fixtures"
import { stagingCertificate } from "./fixtures/proxy/certs"

/**
 * What a certificate's own page reads: an inventory with every kind of entry
 * in it, and the chain and the key behind each file.
 */

export const caddy = {
  name: "shop.example.com",
  path: "/data/caddy/certificates/acme-v02/shop.example.com/shop.example.com.crt",
  domains: ["shop.example.com"],
  issuer: "E6",
  notBefore: yesterday,
  notAfter: new Date(Date.now() + 70 * 86_400_000).toISOString(),
  daysLeft: 70,
  expired: false,
  expiring: false,
  selfSigned: false,
  source: "caddy",
  usedBy: [],
}

export const busy = {
  name: "wide.example.com",
  path: "/etc/letsencrypt/live/wide.example.com/fullchain.pem",
  domains: ["wide.example.com", "a.wide.example.com", "b.wide.example.com", "c.wide.example.com"],
  issuer: "R11",
  notBefore: yesterday,
  notAfter: new Date(Date.now() + 60 * 86_400_000).toISOString(),
  daysLeft: 60,
  expired: false,
  expiring: false,
  selfSigned: false,
  source: "certbot",
  usedBy: ["wide.example.com", "a.wide.example.com", "b.wide.example.com"],
  usedByStreams: ["mail"],
}

const unreadable = {
  name: "broken.example.com",
  path: "/etc/ssl/broken.pem",
  domains: [],
  issuer: "",
  daysLeft: 0,
  expired: false,
  expiring: false,
  selfSigned: false,
  source: "site",
  usedBy: ["broken.example.com"],
  error: "no PEM certificate in the file",
}

export const inventory = [...certs, stagingCertificate(), caddy, busy, unreadable]

export const facts = (name: string) => ({
  subject: `CN=${name}`,
  issuer: "CN=R11,O=Let's Encrypt,C=US",
  dnsNames: [name],
  ipAddresses: [],
  emails: [],
  uris: [],
  serial: "04:1A:2B",
  sha256: Array(8).fill("3A:9F:12:C4").join(":"),
  sha1: Array(10).fill("AA:BB").join(":"),
  notBefore: yesterday,
  notAfter: certs[0].notAfter,
  keyType: "ECDSA",
  keyBits: 256,
  signature: "SHA256-RSA",
  ca: false,
  selfSigned: false,
  ocsp: [],
  issuerUrls: ["http://r11.i.lencr.org/"],
  crl: [],
  scts: 2,
})

/** The inventory above, with what a certificate's page reads about its file. */
export async function mockCertificates(page: Page, list: object[] = inventory) {
  await page.route("**/api/v1/certificates/", (route) => json(route, list))
  await page.route("**/api/v1/certificates/detail**", (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? ""
    const name = path.split("/").at(-2) ?? "app.example.com"
    return json(route, {
      path,
      chain: {
        verdict: "complete",
        note: "The leaf and its intermediate, in order.",
        certificates: [facts(name), { ...facts("R11"), subject: "CN=R11", signsPrevious: true }],
      },
      key: {
        path: path.replace("fullchain", "privkey"),
        from: "beside the certificate",
        mode: "0600",
        owner: "root",
        group: "root",
        matches: true,
      },
    })
  })
  await page.route("**/api/v1/certificates/history**", (route) =>
    json(route, { events: [], note: "" }),
  )
  await page.route("**/api/v1/certificates/csr", (route) => json(route, []))
  await page.route("**/api/v1/certificates/local-ca", (route) => json(route, { exists: false }))
}
