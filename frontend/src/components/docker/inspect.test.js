import { describe, expect, test } from "bun:test"
import {
  EVERYTHING,
  IMAGE_INSPECT,
  IMAGE_SUMMARY,
  MASK,
  NETWORK_INSPECT,
  NETWORK_SUMMARY,
  SUMMARY,
  filterJson,
  inspectSections,
  leaves,
  maskBuildTrigger,
  maskInspect,
  maskNetworkInspect,
  openingSection,
  sizeOf,
  stringKind,
} from "./inspect"

const doc = {
  Id: "1111111111111111",
  Name: "/web",
  Args: ["-g", "daemon off;"],
  Created: "2026-10-04T10:00:00Z",
  Config: {
    Image: "nginx:alpine",
    Env: ["PATH=/usr/bin", "JD_MASTER_KEY=s3cr3t-master", "JD_BOOTSTRAP_PASSWORD=hunter2"],
    Labels: { "com.docker.compose.project": "shop" },
  },
  State: { Status: "running", ExitCode: 0, Running: true, Health: null },
  Mounts: [{ Type: "volume", Destination: "/data" }],
  HostConfig: { Memory: 0, PortBindings: {} },
  Platform: "linux",
}

describe("maskInspect", () => {
  // The same names the Environment tab hides, and nothing else in the document.
  test("hides credential-shaped environment values and counts them", () => {
    const { doc: masked, masked: count } = maskInspect(doc)
    expect(count).toBe(2)
    expect(masked.Config.Env).toEqual([
      "PATH=/usr/bin",
      `JD_MASTER_KEY=${MASK}`,
      `JD_BOOTSTRAP_PASSWORD=${MASK}`,
    ])
    expect(JSON.stringify(masked)).not.toContain("s3cr3t-master")
    expect(JSON.stringify(masked)).not.toContain("hunter2")
    // The original is untouched, for the deliberate reveal.
    expect(doc.Config.Env[1]).toBe("JD_MASTER_KEY=s3cr3t-master")
  })

  test("leaves a document with nothing to hide as it is", () => {
    const plain = { Config: { Env: ["PATH=/usr/bin"], Cmd: ["nginx", "-g", "daemon off;"] } }
    expect(maskInspect(plain)).toEqual({ doc: plain, masked: 0, settings: 0 })
    expect(maskInspect({ Id: "x" }).masked).toBe(0)
    expect(maskInspect([]).masked).toBe(0)
  })

  test("hides a URL's password, a flag's credential and a credential label wherever they sit", () => {
    const raw = {
      Path: "redis-server",
      Args: ["--requirepass", "flag-pass", "--port", "6379"],
      Config: {
        Env: ["CACHE_URL=redis://:url-pass@cache:6379/0", "HOME=/data"],
        Entrypoint: ["docker-entrypoint.sh"],
        Cmd: ["redis-server", "--requirepass", "flag-pass", "--port", "6379"],
        Healthcheck: { Test: ["CMD-SHELL", "redis-cli --pass health-pass ping"] },
        Labels: {
          "traefik.http.middlewares.auth.basicauth.users": "admin:$apr1$hash",
          "org.opencontainers.image.authors": "Example Team",
          "app.upstream": "https://svc:label-pass@upstream.example.test",
        },
      },
    }
    const { doc: masked, masked: count, settings } = maskInspect(raw)
    const text = JSON.stringify(masked)
    for (const secret of ["flag-pass", "url-pass", "health-pass", "apr1", "label-pass"])
      expect(text).not.toContain(secret)
    expect(masked.Config.Env).toEqual([`CACHE_URL=${MASK}`, "HOME=/data"])
    expect(masked.Config.Cmd).toEqual(["redis-server", "--requirepass", MASK, "--port", "6379"])
    expect(masked.Config.Healthcheck.Test[1]).toBe(`redis-cli --pass ${MASK} ping`)
    expect(masked.Config.Labels["org.opencontainers.image.authors"]).toBe("Example Team")
    expect(masked.Config.Labels["app.upstream"]).toBe(`https://svc:${MASK}@upstream.example.test`)
    // Args, the env, the command, the health check and two labels.
    expect(count).toBe(6)
    // What Settings draws: the command, the health check, the labels.
    expect(settings).toBe(4)
    expect(raw.Config.Cmd[2]).toBe("flag-pass")
  })

  test("hides a log driver's token and its URL's password, and counts them for Settings", () => {
    const raw = {
      HostConfig: {
        Memory: 0,
        LogConfig: {
          Type: "loki",
          Config: {
            "loki-url": "https://12345:glc_push-pass@logs.example.test/loki/api/v1/push",
            "splunk-token": "splunk-pass",
            "loki-batch-size": "400",
            "max-file": "",
          },
        },
      },
    }
    const { doc: masked, masked: count, settings } = maskInspect(raw)
    const text = JSON.stringify(masked)
    for (const secret of ["glc_push-pass", "splunk-pass"]) expect(text).not.toContain(secret)
    expect(masked.HostConfig.LogConfig).toEqual({
      Type: "loki",
      Config: {
        "loki-url": `https://12345:${MASK}@logs.example.test/loki/api/v1/push`,
        "splunk-token": MASK,
        "loki-batch-size": "400",
        "max-file": "",
      },
    })
    expect(masked.HostConfig.Memory).toBe(0)
    expect(count).toBe(2)
    expect(settings).toBe(2)
    // The original is untouched, for the deliberate reveal.
    expect(raw.HostConfig.LogConfig.Config["splunk-token"]).toBe("splunk-pass")
    // A driver with nothing secret in its options leaves the document as it is.
    const plain = {
      HostConfig: { LogConfig: { Type: "json-file", Config: { "max-size": "10m" } } },
    }
    expect(maskInspect(plain)).toEqual({ doc: plain, masked: 0, settings: 0 })
  })

  test("a value the server already withheld has nothing to reveal and is not counted", () => {
    const { masked } = maskInspect({ Config: { Env: ["DB_PASSWORD=••• hidden", "A=1"] } })
    expect(masked).toBe(0)
    // Below system.admin the server withholds the command line's and the
    // labels' credentials too (redact_command.go).
    const withheld = {
      Path: "redis-server",
      Args: ["--requirepass", "••• hidden"],
      Config: {
        Cmd: ["redis-server", "--requirepass", "••• hidden"],
        Healthcheck: { Test: ["CMD-SHELL", "redis-cli -a '••• hidden' ping"] },
        Labels: { "traefik.http.middlewares.auth.basicauth.users": "••• hidden" },
      },
      HostConfig: { LogConfig: { Type: "splunk", Config: { "splunk-token": "••• hidden" } } },
    }
    expect(maskInspect(withheld)).toEqual({ doc: withheld, masked: 0, settings: 0 })
  })

  test("hides a log driver's token and a credential annotation", () => {
    const raw = {
      HostConfig: {
        Annotations: { "io.example.registry-password": "annot-pass", "io.example.team": "web" },
        LogConfig: {
          Type: "splunk",
          Config: { "splunk-token": "log-token", "splunk-url": "https://splunk.example.test" },
        },
      },
    }
    const { doc: masked, masked: count, settings } = maskInspect(raw)
    expect(masked.HostConfig.Annotations).toEqual({
      "io.example.registry-password": MASK,
      "io.example.team": "web",
    })
    expect(masked.HostConfig.LogConfig).toEqual({
      Type: "splunk",
      Config: { "splunk-token": MASK, "splunk-url": "https://splunk.example.test" },
    })
    expect(count).toBe(2)
    // Settings draws the log driver's options, not the annotations.
    expect(settings).toBe(1)
    expect(raw.HostConfig.LogConfig.Config["splunk-token"]).toBe("log-token")
  })
})

describe("maskInspect reads what runs together as one", () => {
  const split = {
    Path: "redis-cli",
    Args: ["-h", "cache", "-a", "s3cret-split", "ping"],
    State: {
      Status: "exited",
      Error: 'exec: "redis-cli --pass s3cret-error": not found',
      Health: {
        Status: "unhealthy",
        Log: [{ ExitCode: 1, Output: "> Authorization: Bearer s3cret-health\n< HTTP/1.1 401" }],
      },
    },
    Config: {
      Env: [
        "REDIS_ARGS=--requirepass s3cret-args",
        "JAVA_OPTS=-Xmx1g",
        "RABBITMQ_DEFAULT_PASS=guest",
      ],
      Entrypoint: ["redis-cli"],
      Cmd: ["-h", "cache", "-a", "s3cret-split", "ping"],
    },
    HostConfig: {
      Mounts: [
        {
          Type: "volume",
          Target: "/data",
          VolumeOptions: {
            DriverConfig: { Name: "local", Options: { o: "addr=nas,password=s3cret-cifs" } },
          },
        },
      ],
    },
  }

  test("a client in the entrypoint and its password in the command", () => {
    const { doc: out, masked, settings } = maskInspect(split)
    expect(out.Config.Cmd).toEqual(["-h", "cache", "-a", MASK, "ping"])
    expect(out.Config.Entrypoint).toEqual(["redis-cli"])
    expect(out.Path).toBe("redis-cli")
    expect(out.Args).toEqual(["-h", "cache", "-a", MASK, "ping"])
    expect(out.Config.Env).toEqual([
      `REDIS_ARGS=${MASK}`,
      "JAVA_OPTS=-Xmx1g",
      `RABBITMQ_DEFAULT_PASS=${MASK}`,
    ])
    expect(out.State.Error).toBe(`exec: "redis-cli --pass ${MASK}": not found`)
    expect(out.State.Health.Log[0].Output).toBe(`> Authorization: Bearer ${MASK}\n< HTTP/1.1 401`)
    expect(out.State.Health.Status).toBe("unhealthy")
    expect(out.HostConfig.Mounts[0].VolumeOptions.DriverConfig.Options.o).toBe(
      `addr=nas,password=${MASK}`,
    )
    expect(JSON.stringify(out)).not.toContain("s3cret")
    // Args, two variables, the error, the health check's output and the
    // mount; the command is what Settings draws.
    expect([masked, settings]).toEqual([7, 1])
    // The document given is not written to.
    expect(split.Config.Cmd[3]).toBe("s3cret-split")
  })
})

describe("maskInspect on an image", () => {
  test("masks the build's last step as it masks the configuration, and counts only Config for Settings", () => {
    const image = {
      Id: "sha256:abc",
      Config: { Env: ["PATH=/bin", "DB_PASSWORD=s3cret-image"], Cmd: ["nginx"] },
      ContainerConfig: {
        Env: ["PATH=/bin", "DB_PASSWORD=s3cret-image"],
        Cmd: ["/bin/sh", "-c", "redis-cli -a s3cret-build ping"],
      },
    }
    const read = maskInspect(image)
    const text = JSON.stringify(read.doc)
    expect(text).not.toContain("s3cret-image")
    expect(text).not.toContain("s3cret-build")
    expect(read.doc.ContainerConfig.Env[1]).toBe(`DB_PASSWORD=${MASK}`)
    expect(read.masked).toBe(3)
    // Settings draws Config's command and labels, not its environment or the build step.
    expect(read.settings).toBe(0)
    // The document it was given is not written to.
    expect(image.ContainerConfig.Env[1]).toBe("DB_PASSWORD=s3cret-image")
  })

  test("masks an ONBUILD trigger as a command line, and counts it for Settings", () => {
    const image = {
      Id: "sha256:abc",
      Config: { OnBuild: ["RUN ./configure --password s3cret-onbuild", "COPY . /app"] },
    }
    const read = maskInspect(image)
    expect(JSON.stringify(read.doc)).not.toContain("s3cret-onbuild")
    expect(read.doc.Config.OnBuild).toEqual([`RUN ./configure --password ${MASK}`, "COPY . /app"])
    expect(read.masked).toBe(1)
    expect(read.settings).toBe(1)
    expect(image.Config.OnBuild[0]).toContain("s3cret-onbuild")
  })

  test("masks an ONBUILD trigger's credential whole, as its Dockerfile wrote it", () => {
    // The triggers `docker image inspect` printed on Docker 29.
    const image = {
      Id: "sha256:abc",
      Config: {
        OnBuild: [
          'ENV SECRET_PHRASE="correct horse battery"',
          "ENV SECRET_PHRASE=first\\ s3cret-escaped OTHER=1",
          "ENV OLD_PASSWORD old s3cret-legacy",
          "ENV OLD_NAME old style value",
          "ARG NPM_TOKEN=npm_onbuild_abc",
          "ARG NPM_TOKEN",
          `LABEL "app.webhook.secret"='s3cret label' plain=yes`,
          "ENV ADMIN_TOKEN=••• hidden",
        ],
      },
    }
    const read = maskInspect(image)
    expect(read.doc.Config.OnBuild).toEqual([
      `ENV SECRET_PHRASE=${MASK}`,
      `ENV SECRET_PHRASE=${MASK} OTHER=1`,
      `ENV OLD_PASSWORD ${MASK}`,
      "ENV OLD_NAME old style value",
      `ARG NPM_TOKEN=${MASK}`,
      "ARG NPM_TOKEN",
      `LABEL "app.webhook.secret"=${MASK} plain=yes`,
      "ENV ADMIN_TOKEN=••• hidden",
    ])
    expect(read.settings).toBe(5)
    // One pass, however the quotes are laid.
    for (const body of ['A="'.repeat(100_000), "\\ ".repeat(100_000), "'a b".repeat(50_000)]) {
      const started = performance.now()
      maskBuildTrigger(`ENV ${body}`, MASK)
      maskBuildTrigger(`LABEL ${body}`, MASK)
      expect(performance.now() - started).toBeLessThan(500)
    }
  })
})

describe("inspectSections", () => {
  test("gathers the scalar fields, then the nested ones in the order they are read", () => {
    const sections = inspectSections(doc)
    expect(sections.map((section) => section.key)).toEqual([
      SUMMARY,
      "Config",
      "State",
      "HostConfig",
      "Mounts",
      EVERYTHING,
    ])
    // An array of plain values is a fact beside the id, not a section.
    expect(Object.keys(sections[0].value)).toEqual(["Id", "Name", "Args", "Created", "Platform"])
    expect(sections.at(-1).value).toBe(doc)
  })

  test("lists a nested field it does not name after the ones it does", () => {
    const sections = inspectSections({ Zeta: { a: 1 }, Config: {}, Alpha: [{ b: 2 }] })
    expect(sections.map((section) => section.key)).toEqual(["Config", "Alpha", "Zeta", EVERYTHING])
  })

  test("reads an image's document by an image's sections", () => {
    const image = {
      Id: "sha256:abc",
      RepoTags: ["nginx:1.27-alpine"],
      Size: 48000000,
      Config: { Cmd: ["nginx"] },
      Zeta: { a: 1 },
      Metadata: { LastTagTime: "2026-10-02T00:00:00Z" },
      RootFS: { Type: "layers", Layers: ["sha256:1"] },
      GraphDriver: { Name: "overlay2", Data: {} },
      ContainerConfig: { Cmd: ["/bin/sh"] },
    }
    const sections = inspectSections(image, IMAGE_INSPECT)
    expect(sections.map((section) => section.key)).toEqual([
      IMAGE_SUMMARY,
      "Config",
      "RootFS",
      "GraphDriver",
      "Metadata",
      "ContainerConfig",
      "Zeta",
      EVERYTHING,
    ])
    expect(Object.keys(sections[0].value)).toEqual(["Id", "RepoTags", "Size"])
    expect(sections[0].hint).toMatch(/tags/)
    expect(openingSection(sections, IMAGE_INSPECT)).toBe("Config")
  })

  test("opens on the configuration, or the first section a small document has", () => {
    expect(openingSection(inspectSections(doc))).toBe("Config")
    expect(openingSection(inspectSections({ Id: "x" }))).toBe(SUMMARY)
    expect(openingSection(inspectSections({}))).toBe(EVERYTHING)
  })
})

describe("sizeOf", () => {
  test("counts keys, items, or one value", () => {
    expect(sizeOf(doc.Config)).toBe(3)
    expect(sizeOf(doc.Config.Env)).toBe(3)
    expect(sizeOf("x")).toBe(1)
    expect(sizeOf(null)).toBe(1)
  })
})

describe("filterJson", () => {
  test("keeps a matching value with the path down to it", () => {
    expect(filterJson(doc.Config, "usr/bin")).toEqual({ Env: ["PATH=/usr/bin"] })
    expect(filterJson(doc, "NGINX")).toEqual({ Config: { Image: "nginx:alpine" } })
  })

  test("keeps everything under a key that matches", () => {
    expect(filterJson(doc, "labels")).toEqual({
      Config: { Labels: { "com.docker.compose.project": "shop" } },
    })
  })

  test("finds a number or a boolean by its text, and nothing for no match", () => {
    expect(filterJson(doc.State, "true")).toEqual({ Running: true })
    expect(filterJson(doc, "no such field")).toBeUndefined()
    expect(filterJson(doc, "  ")).toBe(doc)
  })

  // Searched after masking, which is what the tab hands it.
  test("cannot find a masked credential by its real value", () => {
    const { doc: masked } = maskInspect(doc)
    expect(filterJson(masked, "s3cr3t")).toBeUndefined()
    expect(filterJson(masked, "JD_MASTER_KEY")).toEqual({
      Config: { Env: [`JD_MASTER_KEY=${MASK}`] },
    })
  })

  test("counts what a narrowed section still holds", () => {
    expect(leaves(filterJson(doc, "usr"))).toBe(1)
    expect(leaves(doc.State)).toBe(4)
    expect(leaves(undefined)).toBe(0)
  })
})

describe("stringKind", () => {
  test("draws paths and addresses as paths and ids as digests", () => {
    expect(stringKind("/var/lib/docker/volumes")).toBe("path")
    expect(stringKind("unix:///var/run/docker.sock")).toBe("path")
    expect(stringKind("sha256:0123456789abcdef")).toBe("digest")
    expect(stringKind("1111111111111111")).toBe("digest")
    expect(stringKind("running")).toBe("string")
    // A timestamp keeps its literal text and its plain hue.
    expect(stringKind("2026-10-04T10:00:00Z")).toBe("string")
  })
})

/** A network's document as Engine 29 writes it. */
const network = {
  Name: "shop_backend",
  Id: "5e6f7a5e6f7a",
  Created: "2026-11-28T10:00:00Z",
  Scope: "local",
  Driver: "bridge",
  EnableIPv6: false,
  IPAM: {
    Driver: "default",
    Options: { "vault.token": "s3cret-ipam" },
    Config: [{ Subnet: "172.19.0.0/16", Gateway: "172.19.0.1" }],
  },
  Internal: true,
  ConfigFrom: { Network: "" },
  Containers: { c1: { Name: "shop-db-1", IPv4Address: "172.19.0.2/16" } },
  Options: { "com.docker.network.driver.mtu": "1450", "com.example.password": "s3cret-option" },
  Labels: {
    "com.docker.compose.project": "shop",
    "com.docker.compose.token": "s3cret-compose",
    team: "payments",
  },
  Peers: [],
}

describe("a network's document", () => {
  test("masks a credential in its labels, its options and its address options", () => {
    const { doc: masked, masked: count, settings } = maskNetworkInspect(network)
    expect(count).toBe(3)
    // Compose's own labels are Inspect's: Settings does not draw them.
    expect(settings).toBe(2)
    const text = JSON.stringify(masked)
    for (const secret of ["s3cret-ipam", "s3cret-option", "s3cret-compose"]) {
      expect(text).not.toContain(secret)
    }
    expect(masked.Options["com.docker.network.driver.mtu"]).toBe("1450")
    expect(masked.Labels.team).toBe("payments")
    expect(masked.IPAM.Config).toBe(network.IPAM.Config)
    // The original is untouched, for the deliberate reveal.
    expect(network.Options["com.example.password"]).toBe("s3cret-option")
  })

  test("leaves a network with nothing to hide as it is, and what the server withheld uncounted", () => {
    const plain = {
      Name: "bridge",
      Labels: {},
      Options: { "com.docker.network.driver.mtu": "1500" },
    }
    expect(maskNetworkInspect(plain)).toEqual({ doc: plain, masked: 0, settings: 0 })
    const withheld = {
      Labels: { "app.token": "••• hidden" },
      Options: null,
      IPAM: { Options: null },
    }
    expect(maskNetworkInspect(withheld).masked).toBe(0)
  })

  test("is split into a network's sections, its own fields first and opened on", () => {
    const sections = inspectSections(network, NETWORK_INSPECT)
    expect(sections.map((section) => section.key)).toEqual([
      NETWORK_SUMMARY,
      "IPAM",
      "Containers",
      "Options",
      "Labels",
      EVERYTHING,
    ])
    // An empty nest (no peers, a ConfigFrom naming nothing) stays a field of the summary.
    expect(Object.keys(sections[0].value)).toEqual([
      "Name",
      "Id",
      "Created",
      "Scope",
      "Driver",
      "EnableIPv6",
      "Internal",
      "ConfigFrom",
      "Peers",
    ])
    expect(sections[0].hint).toBe("id, name, driver, scope")
    expect(openingSection(sections, NETWORK_INSPECT)).toBe(NETWORK_SUMMARY)
  })

  test("a container's document keeps its sections, empty ones included", () => {
    const sections = inspectSections({ ...doc, Labels: {} })
    expect(sections[0].key).toBe(SUMMARY)
    expect(sections.map((section) => section.key)).toContain("Labels")
    expect(openingSection(sections)).toBe("Config")
  })
})
