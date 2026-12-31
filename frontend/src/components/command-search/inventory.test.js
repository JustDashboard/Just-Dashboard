import { expect, test, spyOn } from "bun:test"
import { INVENTORY_SOURCES } from "./inventory"
import { searchItems } from "./model"

test("live search projects explicit metadata and encodes identities without indexing payload secrets", async () => {
  const secret = "must-never-enter-search"
  const fixtures = {
    "/deploy/": {
      deployments: [
        {
          id: 3,
          name: "shop",
          endpoint: `https://admin:${secret}@shop.test?token=${secret}`,
          environmentName: "Production",
          environmentKind: "production",
          health: "healthy",
          env: { PASSWORD: secret },
        },
      ],
    },
    "/proxy/vhosts": [
      {
        kind: "nginx",
        name: "a & b",
        path: "/etc/nginx/a",
        serverNames: ["shop.test"],
        content: secret,
      },
    ],
    "/databases/": [
      {
        id: 1,
        name: "shop-db",
        driver: "postgres",
        database: "shop",
        host: "localhost",
        environment: "production",
        password: secret,
        notes: secret,
        user: secret,
      },
    ],
    "/docker/containers/": [
      {
        id: "a/b",
        name: "shop-web",
        state: "running",
        image: "nginx",
        names: ["shop-web"],
        labels: { password: secret },
        env: [secret],
        command: secret,
      },
    ],
    "/docker/stacks/": [
      {
        name: "a & b",
        workingDir: "/srv/shop",
        declared: ["web"],
        summary: "Running",
        content: secret,
      },
    ],
    "/vms": {
      providers: [{ id: "proxmox", name: "Proxmox VE", setupUrl: secret }],
      machines: [
        {
          id: "104",
          provider: "proxmox",
          name: "build-node",
          state: "running",
          addresses: ["10.31.0.8", `https://example.test/?token=${secret}`],
          note: secret,
          ssh: [secret],
          snapshots: [{ name: secret }],
          href: `https://example.test/${secret}`,
        },
      ],
    },
    "/git/": {
      available: true,
      repos: [
        {
          name: "shop",
          path: "/srv/a & b",
          branch: "main",
          remote: `https://${secret}@example.test`,
        },
      ],
    },
    "/systemd/": {
      available: true,
      units: [{ name: "shop.service", activeState: "active", description: "Shop", exec: secret }],
    },
    "/pm2/": {
      available: true,
      processes: [
        {
          id: 0,
          daemonId: "a:b",
          user: "deploy",
          name: "shop",
          namespace: "shop",
          status: "online",
          env: secret,
        },
      ],
    },
    "/backups/": [
      {
        id: 9,
        name: "shop-nightly",
        targetKind: "local",
        target: { path: secret },
        sources: ["/srv/shop"],
        schedule: "",
        credentials: secret,
      },
    ],
    "/boards/": [{ id: 6, name: "Shop plan", scene: secret }],
  }
  const calls = []
  const fetch = spyOn(globalThis, "fetch").mockImplementation((url, options) => {
    calls.push({ url: String(url), options })
    const path = String(url)
      .replace(/^\/api\/v1/, "")
      .split("?")[0]
    return Promise.resolve(
      new Response(JSON.stringify(fixtures[path]), {
        headers: { "Content-Type": "application/json" },
      }),
    )
  })
  try {
    const results = await Promise.all(
      INVENTORY_SOURCES.map((source) => source.read(new AbortController().signal)),
    )
    const items = results.flat()
    expect(items).toHaveLength(11)
    expect(JSON.stringify(results)).not.toContain(secret)
    const byKind = Object.fromEntries(items.map((item) => [item.kind, item]))
    expect(byKind.project.detail).toBe("shop.test")
    expect(byKind.site.href).toBe("/proxy/sites/a%20%26%20b")
    expect(byKind.container.href).toBe("/docker/containers/a%2Fb")
    expect(byKind.vm.href).toBe("/vms/proxmox/104")
    expect(byKind.repo.href).toBe("/git?repo=%2Fsrv%2Fa%20%26%20b")
    expect(byKind.app.href).toBe("/processes/pm2/shop")
    expect(byKind.board.href).toBe("/excalidraw/6")
    for (const call of calls) {
      expect(call.options.method).toBe("GET")
      expect(call.options.credentials).toBe("include")
      expect(call.options.signal).toBeInstanceOf(AbortSignal)
    }
  } finally {
    fetch.mockRestore()
  }
})

test("resources name what they are wired to by exact values and say the rest as facts", async () => {
  const fixtures = {
    "/deploy/": {
      deployments: [{ id: 1, name: "shop", endpoint: "https://Shop.test/app", health: "healthy" }],
    },
    "/proxy/vhosts": [
      { kind: "caddy", name: "shop", path: "/etc/caddy", serverNames: ["shop.test"] },
    ],
    "/databases/": [
      { id: 2, name: "main", driver: "postgres", host: "shop-db", origin: "", readOnly: true },
    ],
    "/docker/containers/": [
      {
        id: "c1",
        name: "shop-db",
        names: ["/shop-db"],
        image: "postgres:17",
        state: "running",
        status: "Up 2 hours",
        composeStack: "shop",
      },
    ],
    "/docker/stacks/": [{ name: "shop", workingDir: "/srv/shop", declared: ["db"], summary: "Up" }],
    "/vms": { providers: [], machines: [] },
    "/git/": { available: true, repos: [{ name: "shop", path: "/srv/shop", branch: "main" }] },
    "/systemd/": { available: false, units: [] },
    "/pm2/": { processes: [] },
    "/backups/": [
      { id: 3, name: "nightly", targetKind: "b2", sources: ["/srv/shop/"], schedule: "" },
    ],
    "/boards/": [],
  }
  const fetch = spyOn(globalThis, "fetch").mockImplementation((url) => {
    const path = String(url)
      .replace(/^\/api\/v1/, "")
      .split("?")[0]
    return Promise.resolve(
      new Response(JSON.stringify(fixtures[path]), {
        headers: { "Content-Type": "application/json" },
      }),
    )
  })
  try {
    const items = (
      await Promise.all(
        INVENTORY_SOURCES.map((source) => source.read(new AbortController().signal)),
      )
    ).flat()
    const links = Object.fromEntries(items.map((item) => [item.id, item.links]))
    expect(links["project:1"]).toEqual(["domain:shop.test"])
    expect(links["site:caddy:/etc/caddy:shop"]).toEqual(["domain:shop.test"])
    expect(links["database:2"]).toEqual(["container:shop-db"])
    expect(links["container:c1"]).toEqual(["container:shop-db", "stack:shop"])
    expect(links["stack:shop"]).toEqual(["stack:shop", "folder:/srv/shop"])
    expect(links["repo:/srv/shop"]).toEqual(["folder:/srv/shop"])
    expect(links["backup:3"]).toEqual(["folder:/srv/shop"])
    const facts = (id) =>
      Object.fromEntries(items.find((item) => item.id === id).facts.map((f) => [f.label, f.value]))
    expect(facts("container:c1")).toEqual({
      Image: "postgres:17",
      Status: "Up 2 hours",
      Compose: "shop",
    })
    expect(facts("database:2")).toEqual({
      Engine: "postgres",
      Host: "shop-db",
      Access: "Protected — read only",
    })
    expect(facts("backup:3")).toEqual({
      "Writes to": "Backblaze B2",
      Schedule: "Manual",
      Covers: "/srv/shop/",
    })
  } finally {
    fetch.mockRestore()
  }
})

test("only local guests are searchable by name, provider and every IP address", async () => {
  const guest = { id: "demo", name: "Builder", provider: "incus", state: "running" }
  const inventory = {
    providers: [
      { id: "incus", name: "Incus" },
      { id: "libvirt", name: "Libvirt / KVM" },
      { id: "aws", name: "AWS EC2", cloud: true },
      { id: "standalone", name: "Hypervisor processes", observations: true },
    ],
    machines: [
      { ...guest, project: "tools", addresses: ["10.1.0.7", "fd01::8"] },
      { ...guest, provider: "libvirt", state: "stopped" },
      { ...guest, provider: "aws" },
      { ...guest, id: "cloud", cloud: true },
      { ...guest, provider: "standalone" },
      { ...guest, provider: "unknown" },
      { ...guest, id: ".." },
      { ...guest, id: "https://example.test" },
    ],
  }
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json(inventory))
  try {
    const source = INVENTORY_SOURCES.find((s) => s.kind === "vm")
    const items = await source.read(new AbortController().signal)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][0]).toBe("/api/v1/vms?local=1")
    expect(items.map((item) => item.id)).toEqual(["vm:incus/demo", "vm:libvirt/demo"])
    const matches = (query) => searchItems(items, query).items.map((item) => item.href)
    expect(matches("vm: builder")).toEqual(["/vms/incus/demo", "/vms/libvirt/demo"])
    expect(matches("vms: kvm")).toEqual(["/vms/libvirt/demo"])
    expect(matches("vm: incus 10.1.0.7")).toEqual(["/vms/incus/demo"])
    expect(matches("fd01::8")[0]).toBe("/vms/incus/demo")
    expect(items[0].facts).toEqual([
      { label: "Provider", value: "Incus" },
      { label: "Project", value: "tools", mono: true },
      { label: "Addresses", value: "10.1.0.7\nfd01::8", mono: true },
    ])
  } finally {
    fetch.mockRestore()
  }
})

test("a PM2 cluster is one result for its one page, and two accounts' apps of one name stay apart", async () => {
  const worker = (id, daemonId, status, restarts) => ({
    id,
    daemonId,
    user: daemonId,
    name: "shop",
    namespace: "default",
    execMode: "cluster_mode",
    status,
    pid: status === "online" ? 100 + id : 0,
    restarts,
    unstableRestarts: 0,
  })
  const fixtures = {
    "/pm2/": {
      available: true,
      processes: [
        worker(0, "deploy", "online", 1),
        worker(1, "deploy", "online", 0),
        worker(2, "deploy", "errored", 4),
        { ...worker(0, "ubuntu", "stopped", 0), execMode: "fork_mode" },
      ],
    },
  }
  const fetch = spyOn(globalThis, "fetch").mockImplementation((url) => {
    const path = String(url)
      .replace(/^\/api\/v1/, "")
      .split("?")[0]
    return Promise.resolve(
      new Response(JSON.stringify(fixtures[path]), {
        headers: { "Content-Type": "application/json" },
      }),
    )
  })
  try {
    const source = INVENTORY_SOURCES.find((s) => s.kind === "app")
    const items = await source.read(new AbortController().signal)
    expect(items.map((item) => item.id)).toEqual(["app:deploy/shop", "app:ubuntu/shop"])
    expect(new Set(items.map((item) => item.href)).size).toBe(items.length)
    const [cluster, fork] = items
    expect(cluster.href).toBe("/processes/pm2/shop?account=deploy")
    expect(cluster.state).toBe("2 of 3 online")
    expect(cluster.tone).toBe("warning")
    const facts = Object.fromEntries(cluster.facts.map((f) => [f.label, f.value]))
    expect(facts.Mode).toBe("cluster of 3")
    expect(facts.Restarts).toBe("5")
    expect(cluster.keywords).toEqual(["deploy", "0", "1", "2", "errored"])
    expect(fork.href).toBe("/processes/pm2/shop?account=ubuntu")
    expect(fork.state).toBe("stopped")
    expect(fork.tone).toBeUndefined()
  } finally {
    fetch.mockRestore()
  }
})
