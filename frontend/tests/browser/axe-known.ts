/**
 * What axe finds today that the pages' owners fix: by route, by rule, and by
 * the element, named by its tag and its `aria-label` with what a fixture's
 * clock moves taken out (`steady` in axe-gate.spec.ts), with how many of it
 * the route has. Each rule's finding in the UI-system analysis is `FINDING` in
 * the spec.
 *
 * Nothing outside this list may fail, and an element that fails no more, or
 * fails fewer times, fails the gate too, so the list only ever shrinks: a fix
 * lands with its line taken out or its count lowered. It was read from a full
 * run of axe-gate.spec.ts on 26 Nov 2026, when it moved from a rule per route
 * to the elements themselves.
 */
export const KNOWN: Record<string, Record<string, Record<string, number>>> = {
  deploy__id: {
    "label-content-name-mismatch": {
      'a "Open #14 Deploy"': 1,
    },
  },
  "deploy__id at 390": {
    "label-content-name-mismatch": {
      'a "Open #14 Deploy"': 1,
    },
  },
  deploy__id__deployments: {
    "label-content-name-mismatch": {
      'a "Open #14 Deploy"': 1,
    },
  },
  docker__events: {
    "label-content-name-mismatch": {
      'button "Where this event came from"': 8,
    },
  },
  docker__images: {
    "label-content-name-mismatch": {
      'button "Only the 2 images with an update"': 1,
    },
  },
  "logs--insights": {
    "label-content-name-mismatch": {
      'button "Show only the errors"': 1,
      'button "Show only the warnings"': 1,
    },
  },
  network__connections: {
    "label-content-name-mismatch": {
      'a "Listening ports"': 1,
    },
  },
  network__dns__services: {
    "label-content-name-mismatch": {
      'a "Open AdGuard Home\'s web page on port 3000"': 1,
    },
  },
  network__gateway: {
    "label-content-name-mismatch": {
      'button "Edit :25565 → 10.0.1.9:25565"': 1,
      'button "Policy evidence"': 1,
    },
  },
  network__interfaces: {
    "label-content-name-mismatch": {
      'a "Open br-93e5e9c9442b"': 1,
      'a "Open br-b17d23d019f2"': 1,
      'a "Open docker0"': 1,
      'a "Open ens3"': 1,
      'a "Open jd-lab"': 1,
      'a "Open tailscale0"': 1,
      'a "Open wg0"': 1,
    },
  },
  "network__traffic--ebpf": {
    "label-content-name-mismatch": {
      'a "Open program 30"': 1,
      'a "Open program 4633"': 1,
      'a "Open program 9101"': 1,
    },
  },
  processes__pm2__app: {
    "label-content-name-mismatch": {
      'a "Open /srv/api in Files"': 1,
      'a "Open pm2-deploy.service"': 1,
      'a "Open process 4021"': 1,
      'a "Open process 4022"': 1,
      'a "Open the PM2 daemon, PID 900"': 1,
      'a "Show what it listens on and its connections"': 1,
      'button "Read its log"': 1,
    },
  },
  "processes__pm2__app at 390": {
    "label-content-name-mismatch": {
      'a "Open pm2-deploy.service"': 1,
      'a "Open process 4021"': 1,
      'a "Open process 4022"': 1,
      'a "Open the PM2 daemon, PID 900"': 1,
      'a "Show what it listens on and its connections"': 1,
    },
  },
  processes__services__unit: {
    "label-content-name-mismatch": {
      'button "Read its journal"': 1,
    },
  },
  proxy__ports: {
    "label-content-name-mismatch": {
      'a "Open tcp 0.0.0.0:443"': 1,
      'a "Open tcp 0.0.0.0:5432"': 1,
      'a "Open tcp 127.0.0.1:3000"': 1,
    },
  },
  proxy__sites: {
    "label-content-name-mismatch": {
      'a "Open app.example.com"': 1,
    },
  },
  "system-users__groups": {
    "label-content-name-mismatch": {
      'button "Only the groups that reach root"': 1,
    },
  },
}
