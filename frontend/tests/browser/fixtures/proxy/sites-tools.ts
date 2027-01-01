import { historyFiles } from "./config-views"
import { json, now, type ProxyRoutes } from "./shared"

/** The Sites page's tools: named access lists sites include. */

export const accessDir = "/etc/nginx/jd-access"

/** Where the dashboard sees the browser; the showcase office list refuses it. */
export const clientAddress = "203.0.113.50"

export const accessLists = [
  {
    name: "office",
    path: `${accessDir}/office.conf`,
    include: `include ${accessDir}/office.conf;`,
    allow: ["10.0.0.0/8", "2001:db8::/32"],
    deny: ["10.0.0.9"],
    authFile: "staging",
    realm: "Restricted",
    satisfy: "any",
    usedBy: [
      {
        site: "app.example.com",
        path: "/etc/nginx/sites-available/app.example.com",
        enabled: true,
      },
      {
        site: "legacy.example.com",
        path: "/etc/nginx/sites-available/legacy.example.com",
        enabled: false,
      },
    ],
    modified: now,
  },
  {
    name: "admins",
    path: `${accessDir}/admins.conf`,
    include: `include ${accessDir}/admins.conf;`,
    allow: ["10.20.0.0/16"],
    deny: [],
    satisfy: "all",
    usedBy: [
      {
        site: "app.example.com",
        path: "/etc/nginx/sites-available/app.example.com",
        enabled: true,
      },
    ],
    modified: now,
  },
  {
    name: "vpn",
    path: `${accessDir}/vpn.conf`,
    include: `include ${accessDir}/vpn.conf;`,
    allow: [],
    deny: ["198.51.100.0/24"],
    satisfy: "all",
    usedBy: [],
    modified: now,
  },
]

/** Copies beside the sites nginx reads: one whose site is gone, one whose site exists, one that is no site. */
export const siteBackups = [
  {
    file: "old.example.com.bak",
    layout: "sites-available",
    path: "/etc/nginx/sites-available/old.example.com.bak",
    size: 1840,
    modified: now,
    site: "old.example.com",
    siteExists: false,
    restorable: true,
  },
  {
    file: "app.example.com.bak",
    layout: "sites-available",
    path: "/etc/nginx/sites-available/app.example.com.bak",
    size: 2210,
    modified: now,
    site: "app.example.com",
    siteExists: true,
    restorable: true,
  },
  {
    file: "notes.txt~",
    layout: "conf.d",
    path: "/etc/nginx/conf.d/notes.txt~",
    size: 12,
    modified: now,
    siteExists: false,
    restorable: false,
    reason: "it holds no server block",
  },
]

/** No page of the dashboard's answers a name no site has. */
export const unknownHosts = {
  installed: false,
  pageDir: "/var/www/html",
  covers: ["*:80", "*:443"],
  answering: [],
  others: [],
  uncovered: [],
}

export const routes: ProxyRoutes = {
  "/proxy/access-lists/": (route) => json(route, { dir: accessDir, clientAddress, lists: [] }),
}

export const showcase: ProxyRoutes = {
  "/proxy/access-lists/": (route) =>
    json(route, { dir: accessDir, clientAddress, lists: accessLists }),
}

/** What the Sites page reads beside its sites, which the other pages' hosts leave out. */
export const sitesPage: ProxyRoutes = {
  "/proxy/site-backups": (route) => json(route, siteBackups),
  "/proxy/default-site": (route) => json(route, unknownHosts),
  "/proxy/history/files": (route) => json(route, historyFiles),
}
