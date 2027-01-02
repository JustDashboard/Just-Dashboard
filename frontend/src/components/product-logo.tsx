"use client"

import { useState } from "react"
import { Box } from "@/components/icons"
import { StatusDot, type CornerSize } from "@/components/status-dot"
import { Tile } from "@/components/tile"
import type { DotTone } from "@/components/tone"
import { hostOf, productOfHost, wordsProduct } from "@/lib/clients"
import type { NotificationChannelKind, RailpackProvider } from "@/lib/types"
import { cn } from "@/lib/utils"

/**
 * The file in `public/logos/` for each product a reader picks by name: every
 * reviewed blueprint, keyed by its id; the database engines, keyed the way
 * `/databases/provision/options` and a connection's `driver` name them; and
 * Docker and Compose themselves, for an image or a stack that is none of these.
 *
 * A template catalogue of sixty-two names in one grey face is a wall of words:
 * n8n, Grafana and Redis are recognised by their marks long before their names
 * are read, which is the argument §14 makes for a language's logo on a
 * repository row. The artwork is the product's own, in its own colours, so no
 * hue here is this product's to choose and none of it is a token.
 *
 * The files are bundled rather than fetched because the page's image policy
 * allows this origin only, and because the product runs on networks that
 * cannot reach a CDN (§8). Most come from homarr-labs/dashboard-icons
 * (Apache-2.0), picked in the variant that reads on a dark ground. A few do
 * not, because the collection draws them as a wordmark too small to read at
 * 24px or not at all: Jupyter is its Simple Icons mark (CC0), SQLite and SQL
 * Server are devicon's (MIT), and MySQL is devicon's dolphin lifted to L 0.72 —
 * its own #00618A is the navy §14 says disappears on this ground.
 * `public/logos/NOTICE` carries every source and licence.
 *
 * Aliases say which product a blueprint *is*: Mongo Express is MongoDB's own
 * admin, whoami is Traefik's.
 *
 * The dashboard's own pages draw the products it is made of and reached
 * through the same way: Caddy, Next.js and Go for the three services in its
 * stack, Tailscale and Let's Encrypt for its certificate, GitHub for the
 * repository it updates from.
 *
 * The account pages draw what signs in and what a key is for: a session as
 * its browser over its system (Chrome, Firefox, Safari, Edge, Opera, Brave,
 * Vivaldi; Windows, Apple, Android, Linux) or as the program that sent it
 * (curl), and a key as the service its name says holds it — GitLab, Jenkins,
 * Ansible, Home Assistant, Postman beside the ones above.
 *
 * The assistant's pages draw who answers: Claude, OpenAI, Gemini, OpenRouter,
 * Groq, Mistral, DeepSeek, xAI, Ollama and LM Studio. Most of those marks are
 * Lobe Icons' (MIT), the mono ones filled with the brand's own colour.
 *
 * The deploy pages draw what a project is made of and what it talks to: the
 * language its recipe builds and the framework detection found, the package
 * manager, the host its source or image lives on (GitHub, Codeberg, Quay, an
 * Azure or Amazon registry), the channel a notification goes to, the service
 * a variable's name says holds it, and on the request log the crawler that
 * asked and the site a visitor came from. Where homarr draws these for a dark
 * ground they are its files; the frameworks it lacks are Simple Icons' paths
 * filled with the brand's colour — white for a black mark, the L 0.72 rung
 * for a navy one, as MySQL's dolphin was. Rust and pnpm have two files each:
 * devicon's, drawn for paper, stay the file manager's, and the tile draws a
 * light one, because Rust's black gear and pnpm's charcoal squares vanish on
 * this ground.
 *
 * The Databases pages draw every server as the product that answered, so the
 * flavours a driver talks to and the engines the inventory can see and not
 * open have marks too, keyed by the ids the backend's product table uses
 * (`timescaledb`, `cockroachdb`, `scylladb`): a CockroachDB cluster under the
 * PostgreSQL elephant is the wrong product's name on the row. They come from
 * the same three collections under the same rules — homarr's where it draws
 * the product's own, current mark, devicon's for Memcached, NATS and
 * YugabyteDB, Simple Icons' path in the brand's colour for the rest, a navy
 * lifted to L 0.72. Two of homarr's are neither: its Elasticsearch file is
 * Elastic's, the company's cluster, so the engine is devicon's three bands;
 * and its Neo4j is the disc that product retired, so the mark is Simple
 * Icons'. Percona Server, KeyDB and Dragonfly are in none of the three, so
 * they have no key here and keep the database glyph: a mark is never drawn
 * from memory.
 *
 * Network drift draws where the saved network configuration is written: the
 * nftables files and admission chains as netfilter's flame, the boot units as
 * systemd's brackets, the kernel's devices, routes and settings as Linux, and
 * a blocklist as the project that publishes it — Spamhaus, FireHOL. None of
 * the three collections has these four, so each is the project's own artwork,
 * fetched from its own site; `public/logos/NOTICE` says from where.
 */
const LOGOS: Record<string, string> = {
  activepieces: "activepieces.svg",
  actual: "actual-budget.svg",
  adguard: "adguard-home.svg",
  adminer: "adminer.svg",
  adonisjs: "adonisjs.svg",
  almalinux: "almalinux.svg",
  alpine: "alpine.svg",
  amd: "amd.svg",
  android: "android.svg",
  angular: "angular.svg",
  ansible: "ansible.svg",
  anythingllm: "anythingllm.svg",
  apache: "apache.svg",
  apple: "apple.svg",
  arch: "arch.svg",
  arm: "arm.svg",
  astro: "astro.svg",
  audiobookshelf: "audiobookshelf.svg",
  authentik: "authentik.svg",
  aws: "aws.svg",
  azure: "azure.svg",
  // No collection draws SQL Edge a mark of its own: it is the SQL Server
  // engine built for small machines, and is drawn as the engine it is.
  "azure-sql-edge": "sqlserver.svg",
  backblaze: "backblaze.svg",
  bentopdf: "bentopdf.svg",
  beszel: "beszel.svg",
  bing: "bing.svg",
  bitbucket: "bitbucket.svg",
  bitwarden: "bitwarden.svg",
  brave: "brave.svg",
  budibase: "budibase.svg",
  bun: "bun.svg",
  c: "c.svg",
  caddy: "caddy.svg",
  cakephp: "cakephp.svg",
  cassandra: "cassandra.svg",
  centos: "centos.svg",
  changedetection: "changedetection.svg",
  chroma: "chroma.svg",
  chrome: "chrome.svg",
  claude: "claude.svg",
  deepseek: "deepseek.svg",
  gemini: "gemini.svg",
  groq: "groq.svg",
  lmstudio: "lmstudio.svg",
  mistral: "mistral.svg",
  openrouter: "openrouter.svg",
  xai: "xai.svg",
  clickhouse: "clickhouse.svg",
  clojure: "clojure.svg",
  cloudflare: "cloudflare.svg",
  cockroachdb: "cockroachdb.svg",
  "code-server": "code-server.webp",
  codeberg: "codeberg.svg",
  codeigniter: "codeigniter.svg",
  convertx: "convertx.webp",
  couchdb: "couchdb.svg",
  cplusplus: "cplusplus.svg",
  crowdsec: "crowdsec.svg",
  csharp: "csharp.svg",
  css3: "css3.svg",
  curl: "curl.svg",
  cyberchef: "cyberchef.svg",
  dart: "dart.svg",
  dashy: "dashy.webp",
  debian: "debian.svg",
  deno: "deno.svg",
  diesel: "diesel.webp",
  digitalocean: "digitalocean.svg",
  directus: "directus.svg",
  "directus-postgres": "directus.svg",
  discord: "discord.svg",
  django: "django.svg",
  docker: "docker.svg",
  "docker-compose": "docker-compose.webp",
  docmost: "docmost.webp",
  documenso: "documenso.svg",
  docusaurus: "docusaurus.svg",
  docuseal: "docuseal.svg",
  doppler: "doppler.svg",
  dotnet: "dotnet.svg",
  dozzle: "dozzle.svg",
  drawio: "drawio.svg",
  drizzle: "drizzle.svg",
  drupal: "drupal.svg",
  duckdb: "duckdb.svg",
  duckduckgo: "duckduckgo.svg",
  duplicati: "duplicati.svg",
  edge: "edge.svg",
  elasticsearch: "elasticsearch.svg",
  eleventy: "eleventy.svg",
  elixir: "elixir.svg",
  ember: "ember.svg",
  excalidraw: "excalidraw.svg",
  etcd: "etcd.svg",
  express: "express.svg",
  facebook: "facebook.svg",
  fail2ban: "fail2ban.webp",
  fastapi: "fastapi.svg",
  fastify: "fastify.svg",
  fedora: "fedora.svg",
  ferretdb: "ferretdb.svg",
  filebrowser: "filebrowser.svg",
  "firefly-iii": "firefly-iii.svg",
  firefox: "firefox.svg",
  firehol: "firehol.webp",
  flask: "flask.svg",
  flowise: "flowise.svg",
  forgejo: "forgejo.svg",
  freshrss: "freshrss.svg",
  gatsby: "gatsby.svg",
  ghost: "ghost.webp",
  git: "git.svg",
  gitea: "gitea.svg",
  "gitea-postgres": "gitea.svg",
  github: "github.svg",
  gitlab: "gitlab.svg",
  gleam: "gleam.svg",
  glitchtip: "glitchtip.svg",
  go: "go.svg",
  google: "google.svg",
  "google-cloud": "google-cloud.svg",
  gorm: "gorm.webp",
  gotenberg: "gotenberg.webp",
  gotify: "gotify.svg",
  gradio: "gradio.svg",
  grafana: "grafana.svg",
  grist: "grist.svg",
  guacamole: "guacamole.svg",
  h3: "h3.svg",
  harbor: "harbor.svg",
  haskell: "haskell.svg",
  headscale: "headscale.svg",
  healthchecks: "healthchecks.svg",
  hetzner: "hetzner.svg",
  "home-assistant": "home-assistant.svg",
  homarr: "homarr.svg",
  homebox: "homebox.svg",
  homepage: "homepage.webp",
  hono: "hono.svg",
  html5: "html5.svg",
  hugo: "hugo.svg",
  incus: "incus.svg",
  infisical: "infisical.svg",
  influxdb: "influxdb.svg",
  intel: "intel.svg",
  "it-tools": "it-tools.svg",
  java: "java.svg",
  javascript: "javascript.svg",
  jellyfin: "jellyfin.svg",
  jenkins: "jenkins.svg",
  jupyter: "jupyter.svg",
  jwt: "jwt.svg",
  kafka: "kafka.svg",
  karakeep: "karakeep.svg",
  kavita: "kavita.svg",
  keycloak: "keycloak.svg",
  kimai: "kimai.svg",
  koa: "koa.svg",
  kotlin: "kotlin.svg",
  kubernetes: "kubernetes.svg",
  laravel: "laravel.svg",
  "lets-encrypt": "lets-encrypt.svg",
  librechat: "librechat.svg",
  librespeed: "librespeed.svg",
  libretranslate: "libretranslate.svg",
  linkding: "linkding.svg",
  linkedin: "linkedin.svg",
  linkwarden: "linkwarden.webp",
  linode: "linode.svg",
  linux: "linux.svg",
  lxd: "lxd.svg",
  linuxmint: "linuxmint.svg",
  listmonk: "listmonk.svg",
  "lobe-chat": "lobe-chat.svg",
  lua: "lua.svg",
  mailgun: "mailgun.svg",
  mailpit: "mailpit.svg",
  mariadb: "mariadb.svg",
  markdown: "markdown.svg",
  matomo: "matomo.svg",
  mattermost: "mattermost.svg",
  meilisearch: "meilisearch.svg",
  memcached: "memcached.svg",
  memos: "memos.webp",
  metabase: "metabase.svg",
  "metabase-postgres": "metabase.svg",
  meteor: "meteor.svg",
  metube: "metube.svg",
  "microsoft-teams": "microsoft-teams.svg",
  "minecraft-bedrock": "minecraft.webp",
  "minecraft-java": "minecraft.webp",
  miniflux: "miniflux.svg",
  minio: "minio.svg",
  "mongo-express": "mongodb.svg",
  mongodb: "mongodb.svg",
  mullvad: "mullvad.svg",
  mysql: "mysql.svg",
  n8n: "n8n.svg",
  "n8n-postgres": "n8n.svg",
  nats: "nats.svg",
  navidrome: "navidrome.svg",
  neo4j: "neo4j.svg",
  neovim: "neovim.svg",
  nestjs: "nestjs.svg",
  netfilter: "netfilter.webp",
  nextcloud: "nextcloud.svg",
  "nextcloud-mariadb": "nextcloud.svg",
  nextjs: "nextjs.svg",
  nginx: "nginx.svg",
  "nginx-static": "nginx.svg",
  nocodb: "nocodb.svg",
  nodejs: "nodejs.svg",
  npm: "npm.svg",
  ntfy: "ntfy.svg",
  nuxt: "nuxt.svg",
  ollama: "ollama.svg",
  "open-webui": "open-webui.svg",
  openai: "openai.svg",
  opengist: "opengist.svg",
  opensearch: "opensearch.svg",
  opensuse: "opensuse.svg",
  opentelemetry: "opentelemetry.svg",
  pairdrop: "pairdrop.webp",
  openvpn: "openvpn.svg",
  opera: "opera.svg",
  oracle: "oracle.svg",
  "paperless-ngx": "paperless-ngx.svg",
  perl: "perl.svg",
  pgadmin: "pgadmin.svg",
  pgvector: "postgresql.svg",
  php: "php.svg",
  phpmyadmin: "phpmyadmin.svg",
  pihole: "pi-hole.svg",
  planka: "planka.svg",
  plausible: "plausible.svg",
  pm2: "pm2.svg",
  pnpm: "pnpm-light.svg",
  portainer: "portainer.svg",
  postgis: "postgresql.svg",
  "postgis-extension": "postgis.webp",
  postgres: "postgresql.svg",
  postgresql: "postgresql.svg",
  posthog: "posthog.svg",
  postman: "postman.svg",
  powershell: "powershell.svg",
  prisma: "prisma.svg",
  privatebin: "privatebin.svg",
  prometheus: "prometheus.svg",
  proxmox: "proxmox.svg",
  pushover: "pushover.svg",
  python: "python.svg",
  qdrant: "qdrant.svg",
  qemu: "qemu.svg",
  quad9: "quad9.svg",
  quarkus: "quarkus.svg",
  quay: "quay.svg",
  qwik: "qwik.svg",
  r: "r.svg",
  rabbitmq: "rabbitmq.svg",
  rallly: "rallly.svg",
  react: "react.svg",
  "react-router": "react-router.svg",
  reddit: "reddit.svg",
  redis: "redis.svg",
  remix: "remix.svg",
  rocky: "rocky.svg",
  ruby: "ruby.svg",
  rust: "rust-light.svg",
  safari: "safari.svg",
  sass: "sass.svg",
  scala: "scala.svg",
  scaleway: "scaleway.svg",
  scylladb: "scylladb.svg",
  searxng: "searxng.svg",
  seerr: "seerr.svg",
  sendgrid: "sendgrid.svg",
  sentry: "sentry.svg",
  sequelize: "sequelize.svg",
  // The language, never a process: a shell at its prompt keeps its glyph
  // in the process table and the terminal, where a logo would be a guess.
  shellscript: "bash.svg",
  // A login shell on an account. Not `bash`: a process list has hundreds, and
  // processProduct must keep saying a shell is nothing.
  "shell-bash": "bash-light.svg",
  "shell-fish": "fish.svg",
  "shell-zsh": "zsh.svg",
  shlink: "shlink.svg",
  slack: "slack.svg",
  solid: "solid.svg",
  spamhaus: "spamhaus.svg",
  "spring-boot": "spring-boot.svg",
  sqlalchemy: "sqlalchemy.svg",
  sqlite: "sqlite.svg",
  sqlserver: "sqlserver.svg",
  "stirling-pdf": "stirling-pdf.svg",
  streamlit: "streamlit.svg",
  stripe: "stripe.svg",
  sunshine: "sunshine.svg",
  supabase: "supabase.svg",
  svelte: "svelte.svg",
  swift: "swift.svg",
  symfony: "symfony.svg",
  syncthing: "syncthing.svg",
  systemd: "systemd.svg",
  trivy: "trivy.svg",
  tailscale: "tailscale.svg",
  tanstack: "tanstack.svg",
  telegram: "telegram.svg",
  // No product's mark: the terminal window `ProgramMark` draws for a program
  // with none, keyed so a command-line identity (the GitHub CLI) takes a tile.
  terminal: "terminal.svg",
  terraform: "terraform.svg",
  tidb: "tidb.svg",
  timescaledb: "timescaledb.svg",
  traefik: "traefik.svg",
  trilium: "trilium.svg",
  trpc: "trpc.svg",
  typeorm: "typeorm.svg",
  typescript: "typescript.svg",
  typesense: "typesense.svg",
  ubuntu: "ubuntu.svg",
  unbound: "unbound.svg",
  upcloud: "upcloud.svg",
  "uptime-kuma": "uptime-kuma.svg",
  v8: "v8.svg",
  valkey: "valkey.svg",
  vault: "vault.svg",
  vaultwarden: "vaultwarden.svg",
  vim: "vim.svg",
  virtualbox: "virtualbox.svg",
  vite: "vitejs.svg",
  vitepress: "vitepress.svg",
  vivaldi: "vivaldi.svg",
  vmware: "vmware.svg",
  vuejs: "vuejs.svg",
  vultr: "vultr.svg",
  wakapi: "wakapi.svg",
  waku: "waku.svg",
  wallabag: "wallabag.svg",
  webhook: "webhook.svg",
  webpack: "webpack.svg",
  whoami: "traefik.svg",
  wikijs: "wikijs.svg",
  windows: "windows.svg",
  wireguard: "wireguard.svg",
  wordpress: "wordpress.svg",
  x: "x.svg",
  xen: "xen.svg",
  yamtrack: "yamtrack.svg",
  yarn: "yarn.svg",
  ycombinator: "ycombinator.svg",
  yii: "yii.svg",
  yugabytedb: "yugabytedb.svg",
  zerotier: "zerotier.svg",
  zig: "zig.svg",
  zod: "zod.svg",
}

/**
 * Whether the product has a file, for a caller choosing between a logo and
 * something else — a project's favicon, a kind's glyph — before it draws
 * either, rather than finding out from an empty tile.
 */
export function hasProductLogo(id: string | undefined): id is string {
  return id !== undefined && Object.hasOwn(LOGOS, id)
}

/**
 * A table's own entry. What these tables are asked for is a name from outside
 * — an image, a process, a unit, an engine a server reported — and
 * `constructor` is in every object: read plainly, a unit called
 * `constructor.service` is answered with a function.
 */
function own(table: Record<string, string>, key: string): string | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined
}

/**
 * Image names that are not their product's own key. The language images are
 * the ones the build recipes use (`recipeBaseCatalogue` in the backend) —
 * `node`, `golang`, Temurin and the Maven and Gradle builders, FrankenPHP and
 * Composer, .NET's `aspnet` runtime — so a project built by a recipe is drawn
 * as the same language on the Docker page.
 *
 * The database images are the repositories the inventory recognises
 * (`imageRules` in the backend) whose repository differs from the product's id —
 * `cockroachdb/cockroach`, `scylladb/scylla`, Confluent's `cp-kafka` — so a
 * container is the same product on the Docker page as on the Databases one.
 * Redpanda speaks Kafka's protocol and is not Kafka: it has no mark here.
 */
const IMAGE_ALIASES: Record<string, string> = {
  "tensorchord/pgvecto-rs": "postgres",
  "paradedb/paradedb": "postgres",
  "citusdata/citus": "postgres",
  "groonga/pgroonga": "postgres",
  "pgautoupgrade/pgautoupgrade": "postgres",
  "jd-postgres-full": "postgres",
  "mysql/mysql-server": "mysql",
  "mysql/community-server": "mysql",
  "mongodb/mongodb-community-server": "mongodb",
  "mongodb/mongodb-enterprise-server": "mongodb",
  "mongodb/mongodb-atlas-local": "mongodb",
  "percona/percona-server-mongodb": "mongodb",
  "redis/redis-stack-server": "redis",
  "redis/redis-stack": "redis",
  "mssql/server": "sqlserver",
  "gvenzl/oracle-free": "oracle",
  "gvenzl/oracle-xe": "oracle",
  "container-registry.oracle.com/database/free": "oracle",
  "container-registry.oracle.com/database/express": "oracle",
  "container-registry.oracle.com/database/enterprise": "oracle",
  // A repository called express alone cannot identify the web framework.
  express: "docker",
  mongo: "mongodb",
  adguardhome: "adguard",
  cloudflared: "cloudflare",
  "zerotier-one": "zerotier",
  nginx: "nginx-static",
  "portainer-ce": "portainer",
  "actual-server": "actual",
  "mssql-server": "sqlserver",
  "clickhouse-server": "clickhouse",
  cockroach: "cockroachdb",
  yugabyte: "yugabytedb",
  scylla: "scylladb",
  "timescaledb-ha": "timescaledb",
  "cp-kafka": "kafka",
  node: "nodejs",
  golang: "go",
  "eclipse-temurin": "java",
  openjdk: "java",
  maven: "java",
  gradle: "java",
  frankenphp: "php",
  composer: "php",
  aspnet: "dotnet",
  "dotnet/sdk": "dotnet",
  "dotnet/runtime": "dotnet",
  "sbtscala/scala-sbt": "scala",
}

/**
 * Match the longest known repository suffix, as the database inventory does.
 * Strip a tag only from the final segment so a registry port survives.
 */
export function imageProduct(reference: string) {
  const path = reference.split("@", 1)[0].toLowerCase().split("/")
  const name = path.pop()?.split(":", 1)[0] ?? ""
  // Only the owner and registry can qualify a name. A mirror may precede both.
  let suffix = name
  let id = own(IMAGE_ALIASES, name) ?? name
  for (const part of path.slice(-2).reverse()) {
    suffix = `${part}/${suffix}`
    id = own(IMAGE_ALIASES, suffix) ?? id
  }
  return hasProductLogo(id) ? id : "docker"
}

/**
 * Which product a container is: its image's, or when the reference names
 * nothing — a deployment's container is created from a bare image id — what
 * the image says it is. The OCI title and source labels are the publisher's
 * own statement (`n8n`, `github.com/filebrowser/filebrowser`), and Docker
 * copies them onto every container made from the image, so they are on the
 * listing without asking for more.
 */
export function containerProduct(container: { image: string; labels?: Record<string, string> }) {
  const named = imageProduct(container.image)
  if (named !== "docker") return named
  const labelled = ["org.opencontainers.image.title", "org.opencontainers.image.source"]
    .map((key) => container.labels?.[key])
    .filter((value) => value !== undefined)
    .map(imageProduct)
  return labelled.find((id) => id !== "docker") ?? named
}

/**
 * The products a set of images is, most-named first and each once: a stack of
 * three Postgres replicas and an API is Postgres and Docker, not four marks.
 */
export function imageProducts(references: string[]) {
  return mostNamed(references.map(imageProduct))
}

/** `imageProducts` for containers, each named by `containerProduct`. */
export function containerProducts(containers: Parameters<typeof containerProduct>[0][]) {
  return mostNamed(containers.map(containerProduct))
}

/** One mark per product, most frequent first. Ties keep the first appearance. */
export function productsByFrequency(products: readonly (string | undefined)[]) {
  const counts = new Map<string, number>()
  for (const id of products) {
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)
}

function mostNamed(products: string[]) {
  // Docker's whale says "an image", which every one of them is: it is only
  // worth a place when nothing more specific is.
  const ids = productsByFrequency(products)
  const named = ids.filter((id) => id !== "docker")
  return named.length > 0 ? named : ids
}

/** Process names that are not their product's own key. */
const PROCESS_ALIASES: Record<string, string> = {
  postgres: "postgresql",
  postmaster: "postgresql",
  mysqld: "mysql",
  mariadbd: "mariadb",
  "redis-server": "redis",
  "valkey-server": "valkey",
  nginx: "nginx-static",
  dockerd: "docker",
  containerd: "docker",
  "containerd-shim": "docker",
  "containerd-shim-runc-v2": "docker",
  "docker-proxy": "docker",
  mongod: "mongodb",
  "clickhouse-server": "clickhouse",
  // The Linux process name can end at the fifteenth byte.
  "clickhouse-serv": "clickhouse",
  "typesense-serve": "typesense",
  "grafana-server": "grafana",
  tailscaled: "tailscale",
  "zerotier-one": "zerotier",
  "pihole-ftl": "pihole",
  "wg-quick": "wireguard",
  adguardhome: "adguard",
  cloudflared: "cloudflare",
  "qemu-kvm": "qemu",
  "fail2ban-server": "fail2ban",
  "fail2ban-client": "fail2ban",
  apache2: "apache",
  httpd: "apache",
  "pm2 v5": "pm2",
  "pm2 v6": "pm2",
  node: "nodejs",
  python3: "python",
  "php-fpm": "php",
  influxd: "influxdb",
  "typesense-server": "typesense",
  cockroach: "cockroachdb",
  "tidb-server": "tidb",
  scylla: "scylladb",
  "nats-server": "nats",
  yugabyted: "yugabytedb",
  "yb-tserver": "yugabytedb",
  "yb-master": "yugabytedb",
}

/** A version in an executable name is part of the runtime, not a project name. */
function runtimeProduct(name: string) {
  if (/^python[23]\.\d+$/.test(name)) return "python"
  if (/^php(?:-fpm\d+(?:\.\d+)?|\d+(?:\.\d+)?(?:-fpm)?)$/.test(name)) return "php"
  if (/^qemu-system-(?:x86_64|i386|aarch64|arm|riscv64|ppc64|s390x)$/.test(name)) return "qemu"
  return undefined
}

/**
 * Which product a running process is, by its name — `postgres` is Postgres,
 * `dockerd` is Docker. Nothing for a name this does not know: most of a
 * process table is `bash` and `kworker`, and a guessed logo on those would be
 * the drawing lying about the row.
 */
export function processProduct(name: string) {
  const bare = name.toLowerCase().replace(/[:\s].*$/, "")
  const id =
    own(PROCESS_ALIASES, name.toLowerCase()) ??
    own(PROCESS_ALIASES, bare) ??
    runtimeProduct(bare) ??
    bare
  // Compose's mark is a stack's, not a program's, and a process called `X` is
  // the X server rather than the site whose mark shares its key. systemd's is
  // every unit's: on a list of them it would sit beside `systemd-resolved`,
  // `systemd-journald` and the rest and tell none of them apart.
  return hasProductLogo(id) && !["docker-compose", "x", "systemd"].includes(id) ? id : undefined
}

/** Vendor unit names that differ from the program name or product key. */
const UNIT_ALIASES: Record<string, string> = {
  "certbot-renew": "lets-encrypt",
  "crowdsec-firewall-bouncer": "crowdsec",
  "etcd-defrag": "etcd",
  "kafka-connect": "kafka",
  "mssql-server": "sqlserver",
  "openvpn-client": "openvpn",
  "openvpn-server": "openvpn",
  "rabbitmq-server": "rabbitmq",
  "scylla-server": "scylladb",
}

/**
 * An arbitrary first word can name a dependency. For example, redis-backup
 * does not identify the program making the backup. Only strip a known version,
 * instance or account suffix before matching an installed product.
 */
export function unitProduct(unit: string) {
  const base = unit
    .toLowerCase()
    .replace(/\.(service|timer|socket|sock|target|mount|path|slice|scope)$/, "")
    .replace(/@.*$/, "")
  if (/^pm2-[a-z0-9_.-]+$/.test(base)) return "pm2"
  if (/^prometheus-[a-z0-9_-]+-exporter$/.test(base)) return "prometheus"
  const versioned = /^(postgresql|redis|mysql|mariadb)-\d+(?:\.\d+)*$/.exec(base)
  return versioned?.[1] ?? own(UNIT_ALIASES, base) ?? processProduct(base) ?? programProduct(base)
}

/**
 * What runs a PM2 application: its interpreter, which is Node unless the
 * ecosystem file says otherwise — Bun, Python, or `none` for a binary, which
 * is no product and keeps a glyph.
 */
export function pm2Product(interpreter: string | undefined) {
  const name = interpreter?.trim() || "node"
  return name === "none" ? undefined : programProduct(name)
}

/**
 * The service a port is conventionally bound to: the databases and control
 * planes the attention list already names by number, and the two Minecraft
 * editions. A stream forwarding 5432 is drawn as Postgres for the reason the
 * finding calls it "PostgreSQL answers on every interface" — the port *is*
 * the reading. Nothing for a port outside this set: 8080 is anything.
 *
 * A port is more than one product's — 3306 is MariaDB's, 6379 Valkey's, 9200
 * OpenSearch's — and the mark is the one the page's own word names: the
 * catalogue calls 9200 "Elasticsearch" on the row this is drawn on. It has no
 * word for 9042 or 9092, so Cassandra, ScyllaDB and Kafka have no port here.
 */
const PORTS: Record<number, string> = {
  5432: "postgresql",
  3306: "mysql",
  6379: "redis",
  27017: "mongodb",
  9000: "minio",
  8123: "clickhouse",
  11211: "memcached",
  9200: "elasticsearch",
  2375: "docker",
  2376: "docker",
  25565: "minecraft-java",
  19132: "minecraft-bedrock",
}

export function portProduct(port: number): string | undefined {
  return PORTS[port]
}

/**
 * The program in a terminal's foreground, as the product it is — the command
 * name the backend reads off the PTY. Editors, runtimes, package managers and
 * database shells are the ones a session spends its time in and the ones worth
 * telling apart in a rail of tabs; a shell at its prompt, `htop` or `tail` has
 * none, and `ProgramMark` draws it as a terminal.
 */
const PROGRAMS: Record<string, string> = {
  node: "nodejs",
  nodejs: "nodejs",
  npm: "npm",
  npx: "npm",
  pnpm: "pnpm",
  pnpx: "pnpm",
  yarn: "yarn",
  yarnpkg: "yarn",
  bun: "bun",
  bunx: "bun",
  deno: "deno",
  python: "python",
  python3: "python",
  pip: "python",
  pip3: "python",
  uv: "python",
  go: "go",
  git: "git",
  lazygit: "git",
  gh: "github",
  glab: "gitlab",
  curl: "curl",
  ansible: "ansible",
  "ansible-playbook": "ansible",
  vim: "vim",
  vi: "vim",
  nvim: "neovim",
  docker: "docker",
  "docker-compose": "docker-compose",
  lazydocker: "docker",
  psql: "postgresql",
  pg_dump: "postgresql",
  pg_restore: "postgresql",
  mysqldump: "mysql",
  "mariadb-dump": "mariadb",
  "redis-cli": "redis",
  "valkey-cli": "valkey",
  mysql: "mysql",
  mariadb: "mariadb",
  mongosh: "mongodb",
  mongo: "mongodb",
  sqlite3: "sqlite",
  cockroach: "cockroachdb",
  duckdb: "duckdb",
  etcdctl: "etcd",
  cqlsh: "cassandra",
  "cypher-shell": "neo4j",
  nats: "nats",
  claude: "claude",
  codex: "openai",
  kubectl: "kubernetes",
  k9s: "kubernetes",
  helm: "kubernetes",
  terraform: "terraform",
  tofu: "terraform",
  caddy: "caddy",
  nginx: "nginx-static",
  tailscale: "tailscale",
  pm2: "pm2",
  certbot: "lets-encrypt",
  php: "php",
  ruby: "ruby",
  java: "java",
  cargo: "rust",
  rustc: "rust",
  dotnet: "dotnet",
  ollama: "ollama",
  cloudflared: "cloudflare",
  "fail2ban-client": "fail2ban",
  "wg-quick": "wireguard",
  composer: "php",
}

export function programProduct(command: string | undefined) {
  const name = (command ?? "").trim().split(/\s+/)[0]?.split("/").pop()?.toLowerCase() ?? ""
  return own(PROGRAMS, name) ?? runtimeProduct(name)
}

/**
 * The host's own marks: the distribution it runs, the processor it runs on and
 * the hypervisor under it, from what the host reports about itself — the
 * platform id `/etc/os-release` gives, the CPU's model string, the
 * virtualisation role. Anything this cannot name has no mark, rather than a
 * guess: a Tux on an unrecognised distribution says less than nothing.
 */
const PLATFORMS: Record<string, string> = {
  ubuntu: "ubuntu",
  debian: "debian",
  raspbian: "debian",
  fedora: "fedora",
  arch: "arch",
  archarm: "arch",
  alpine: "alpine",
  centos: "centos",
  rocky: "rocky",
  almalinux: "almalinux",
  linuxmint: "linuxmint",
  opensuse: "opensuse",
  "opensuse-leap": "opensuse",
  "opensuse-tumbleweed": "opensuse",
}

export function platformProduct(platform: string | undefined) {
  return own(PLATFORMS, (platform ?? "").toLowerCase())
}

export function cpuProduct(model: string | undefined, arch?: string) {
  if (/\b(amd|epyc|ryzen|opteron|threadripper)\b/i.test(model ?? "")) return "amd"
  if (/\b(intel|xeon|core\(tm\)|pentium|celeron|atom)\b/i.test(model ?? "")) return "intel"
  if (/^(arm|aarch64)/i.test(arch ?? "") || /\b(arm|cortex|neoverse)\b/i.test(model ?? "")) {
    return "arm"
  }
  return undefined
}

export function virtualizationProduct(virtualization: string | undefined) {
  return /\b(kvm|qemu)\b/i.test(virtualization ?? "") ? "qemu" : undefined
}

/**
 * Whose a network interface is, by the name its owner gives it: Tailscale
 * makes `tailscale0`, Docker makes `docker0`, a `br-` bridge per network and a
 * `veth` pair per container. An `eth0` or an `ens3` is the machine's own and
 * names no product.
 */
export function interfaceProduct(name: string) {
  if (/^tailscale\d*$/.test(name)) return "tailscale"
  if (name === "docker0" || /^(br-[0-9a-f]{12}|veth[0-9a-f]+)$/.test(name)) return "docker"
  return undefined
}

/**
 * The silicon a temperature is read from, by the hwmon driver that reports it:
 * `coretemp` is Intel's package sensor, `k10temp` and `zenpower` AMD's, and
 * `amdgpu` an AMD graphics card. An NVMe drive or an ACPI thermal zone is no
 * vendor's mark.
 */
export function sensorProduct(name: string) {
  const driver = name.toLowerCase().split(/[_\s]/)[0]
  if (driver === "coretemp") return "intel"
  if (driver === "k10temp" || driver === "zenpower" || driver === "amdgpu") return "amd"
  return undefined
}

/**
 * The hosts that are one product's, matched with every name under them:
 * `api.github.com` and `ghcr.io` are GitHub's, a registry at
 * `123.dkr.ecr.eu-west-1.amazonaws.com` is Amazon's, `europe-docker.pkg.dev`
 * is Google Cloud's Artifact Registry.
 */
const HOSTS: Record<string, string> = {
  "github.com": "github",
  "ghcr.io": "github",
  "githubusercontent.com": "github",
  "gitlab.com": "gitlab",
  "bitbucket.org": "bitbucket",
  "codeberg.org": "codeberg",
  "gitea.com": "gitea",
  "docker.io": "docker",
  "docker.com": "docker",
  "quay.io": "quay",
  "azurecr.io": "azure",
  "amazonaws.com": "aws",
  "ecr.aws": "aws",
  "gcr.io": "google-cloud",
  "pkg.dev": "google-cloud",
}

/**
 * The words a self-hosted forge or registry is usually named by:
 * `gitlab.example.com`, `forgejo.lan`, `harbor.corp.internal`. The host
 * saying it is the reading; a host that says nothing (`git.example.com`) is
 * no product.
 */
const HOST_WORDS: Record<string, string> = {
  github: "github",
  gitlab: "gitlab",
  bitbucket: "bitbucket",
  gitea: "gitea",
  forgejo: "forgejo",
  codeberg: "codeberg",
  harbor: "harbor",
  quay: "quay",
}

/**
 * Where a Git remote or an image registry lives, from whatever names it: a
 * URL, an scp-style `git@host:owner/repo`, an image reference's registry or a
 * bare host. A credential's target, a project's source and the Host field as
 * it is typed all read through this, so the one host is drawn the same way in
 * each.
 */
export function hostProduct(hostOrUrl: string | undefined): string | undefined {
  const host = hostOf(hostOrUrl ?? "")
  if (!host.includes(".")) return undefined
  return productOfHost(host, HOSTS) ?? wordsProduct(host.split(/[.-]/), HOST_WORDS)
}

/** The forges a trigger or a source names by `provider`. */
const GIT_PROVIDERS = new Set(["github", "gitlab", "bitbucket", "gitea", "forgejo", "codeberg"])

/**
 * The forge a webhook trigger or a Git source says it is. `generic_hook`,
 * `api` and the legacy hook are no forge: they keep their glyph.
 */
export function gitProviderProduct(provider: string | undefined): string | undefined {
  return provider && GIT_PROVIDERS.has(provider) ? provider : undefined
}

/** The language each automatic recipe builds; a site generator's is the nginx that serves it. */
const RECIPES: Record<string, string> = {
  node: "nodejs",
  go: "go",
  python: "python",
  rust: "rust",
  java: "java",
  dotnet: "dotnet",
  deno: "deno",
  php: "php",
  site: "nginx-static",
  ruby: "ruby",
  elixir: "elixir",
  scala: "scala",
  clojure: "clojure",
  dart: "dart",
  gleam: "gleam",
}

/**
 * The language a recipe builds — or Bun, for a Node recipe whose package
 * manager is Bun, because then Bun is the runtime the project runs on as well
 * as the tool it installs with.
 */
export function recipeProduct(
  recipe: string | undefined,
  packageManager?: string,
): string | undefined {
  if (recipe === "node" && packageManager === "bun") return "bun"
  return recipe ? own(RECIPES, recipe) : undefined
}

const PACKAGE_MANAGERS = new Set(["bun", "npm", "pnpm", "yarn"])

export function packageManagerProduct(packageManager: string | undefined): string | undefined {
  return packageManager && PACKAGE_MANAGERS.has(packageManager) ? packageManager : undefined
}

/**
 * Detection names a framework or a language. Use the framework's own mark
 * first, then its language when unambiguous. Both Haskell and Rust report
 * "warp", so leave that one to the build method.
 */
const FRAMEWORKS: Record<string, string> = {
  adonisjs: "adonisjs",
  "qwik-city": "qwik",
  waku: "waku",
  webpack: "webpack",
  meteor: "meteor",
  h3: "h3",
  trpc: "trpc",
  wordpress: "wordpress",
  drupal: "drupal",
  cakephp: "cakephp",
  codeigniter: "codeigniter",
  yii: "yii",
  hugo: "hugo",
  clojure: "clojure",
  ring: "clojure",
  compojure: "clojure",
  pedestal: "clojure",
  "http-kit": "clojure",
  gleam: "gleam",
  wisp: "gleam",
  mist: "gleam",
  nextjs: "nextjs",
  sveltekit: "svelte",
  vite: "vite",
  astro: "astro",
  nuxt: "nuxt",
  remix: "remix",
  "react-router": "react-router",
  "solid-start": "solid",
  "tanstack-start": "tanstack",
  angular: "angular",
  nestjs: "nestjs",
  gatsby: "gatsby",
  docusaurus: "docusaurus",
  vitepress: "vitepress",
  eleventy: "eleventy",
  "create-react-app": "react",
  "vue-cli": "vuejs",
  ember: "ember",
  express: "express",
  fastify: "fastify",
  hono: "hono",
  koa: "koa",
  directus: "directus",
  go: "go",
  gin: "go",
  echo: "go",
  fiber: "go",
  chi: "go",
  gorilla: "go",
  python: "python",
  django: "django",
  fastapi: "fastapi",
  flask: "flask",
  streamlit: "streamlit",
  gradio: "gradio",
  litestar: "python",
  starlette: "python",
  sanic: "python",
  quart: "python",
  falcon: "python",
  bottle: "python",
  aiohttp: "python",
  tornado: "python",
  dash: "python",
  panel: "python",
  chainlit: "python",
  nicegui: "python",
  reflex: "python",
  mesop: "python",
  rust: "rust",
  axum: "rust",
  "actix-web": "rust",
  rocket: "rust",
  poem: "rust",
  salvo: "rust",
  loco: "rust",
  leptos: "rust",
  trunk: "rust",
  dioxus: "rust",
  shuttle: "rust",
  java: "java",
  "spring-boot": "spring-boot",
  quarkus: "quarkus",
  micronaut: "java",
  javalin: "java",
  helidon: "java",
  vertx: "java",
  ktor: "kotlin",
  dotnet: "dotnet",
  aspnet: "dotnet",
  "blazor-wasm": "dotnet",
  deno: "deno",
  fresh: "deno",
  php: "php",
  laravel: "laravel",
  symfony: "symfony",
  jekyll: "ruby",
  mkdocs: "python",
  zensical: "python",
  sphinx: "python",
  pelican: "python",
  lume: "deno",
  vuepress: "vuejs",
  slidev: "vuejs",
  ruby: "ruby",
  rails: "ruby",
  hanami: "ruby",
  middleman: "ruby",
  sinatra: "ruby",
  elixir: "elixir",
  phoenix: "elixir",
  scala: "scala",
  play: "scala",
  http4s: "scala",
  "akka-http": "scala",
  "pekko-http": "scala",
  "zio-http": "scala",
  dart: "dart",
  dart_frog: "dart",
  shelf: "dart",
  serverpod: "dart",
  flutter: "dart",
  cpp: "cplusplus",
  zig: "zig",
  haskell: "haskell",
  servant: "haskell",
  scotty: "haskell",
  yesod: "haskell",
  swift: "swift",
  vapor: "swift",
  hummingbird: "swift",
  perl: "perl",
  mojolicious: "perl",
  dancer2: "perl",
  plack: "perl",
  shiny: "r",
  plumber: "r",
}

export function frameworkProduct(framework: string | undefined): string | undefined {
  return framework ? own(FRAMEWORKS, framework) : undefined
}

// Only an explicit provider identifies a toolchain. Railpack's Staticfile
// says which files to publish without identifying the server that serves them.
const RAILPACK: Record<Exclude<RailpackProvider, "staticfile">, string> = {
  cpp: "cplusplus",
  deno: "deno",
  dotnet: "dotnet",
  elixir: "elixir",
  gleam: "gleam",
  golang: "go",
  java: "java",
  node: "nodejs",
  php: "php",
  python: "python",
  ruby: "ruby",
  rust: "rust",
  shell: "shellscript",
  zig: "zig",
}

/**
 * What a build produces, as the product it runs on: a recipe as its
 * language, a Dockerfile as Docker, a static site as the nginx that serves
 * it, a Compose file as Compose, and an image as the product the image is.
 */
export function buildMethodProduct(
  method: string | undefined,
  {
    recipe,
    packageManager,
    image,
    railpackProvider,
  }: {
    recipe?: string
    packageManager?: string
    image?: string
    railpackProvider?: RailpackProvider
  } = {},
): string | undefined {
  switch (method) {
    case "railpack":
      return railpackProvider ? own(RAILPACK, railpackProvider) : undefined
    case "recipe":
      return recipeProduct(recipe, packageManager)
    case "dockerfile":
      return "docker"
    case "static":
      return "nginx"
    case "compose":
    case "legacy_compose":
      return "docker-compose"
    case "image":
      return image ? imageProduct(image) : "docker"
    default:
      return undefined
  }
}

/**
 * A notification channel as the service it posts to. A signed webhook is
 * drawn with the webhook's own mark — the protocol's, which misattributes
 * nothing — unless `webhookProduct` can say whose it is; e-mail is a protocol
 * with no mark and keeps its glyph. Teams is Microsoft's, and its file is
 * named so.
 */
export function channelProduct(kind: NotificationChannelKind): string | undefined {
  if (kind === "email") return undefined
  return kind === "teams" ? "microsoft-teams" : kind
}

/** The services whose own host a webhook URL can point at. */
const WEBHOOK_HOSTS: Record<string, string> = {
  "discord.com": "discord",
  "discordapp.com": "discord",
  "slack.com": "slack",
  "telegram.org": "telegram",
  "hc-ping.com": "healthchecks",
}

/**
 * The self-hosted receivers a webhook is usually pointed at, by the word
 * their host is named with: `n8n.example.com`, `ntfy.sh`, `hass.lan`.
 */
const WEBHOOK_WORDS: Record<string, string> = {
  n8n: "n8n",
  ntfy: "ntfy",
  gotify: "gotify",
  homeassistant: "home-assistant",
  hass: "home-assistant",
  healthchecks: "healthchecks",
  uptimekuma: "uptime-kuma",
  kuma: "uptime-kuma",
}

/**
 * Which product receives a webhook, from its URL's host — nothing when the
 * host does not say, and the caller draws the webhook's own mark.
 */
export function webhookProduct(url: string | undefined): string | undefined {
  const host = hostOf(url ?? "")
  return productOfHost(host, WEBHOOK_HOSTS) ?? wordsProduct(host.split(/[.-]/), WEBHOOK_WORDS)
}

/**
 * Let's Encrypt, from the issuer's common name a certificate carries: its
 * intermediates are `R10`, `E6` and, from the 2025 hierarchy, `YR1`, `YE1` —
 * names no other public CA uses — and older chains say "Let's Encrypt" or
 * "ISRG" outright. The proxy issues through certbot, so every managed
 * certificate is one of these; an imported one is whatever it says.
 */
export function issuerProduct(issuer: string | undefined): string | undefined {
  const name = (issuer ?? "").trim()
  return /^Y?[RE]\d{1,2}$/.test(name) || /let'?s ?encrypt|^ISRG\b/i.test(name)
    ? "lets-encrypt"
    : undefined
}

/**
 * The services a variable's name says hold it, at any position:
 * `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_SENTRY_DSN`, `AWS_REGION`. `S3_` names a
 * protocol a dozen providers speak and stays unnamed (§14), and so does
 * `DATABASE_URL`, which says nothing about which database.
 */
const VARIABLE_SERVICES: Record<string, string> = {
  stripe: "stripe",
  sentry: "sentry",
  openai: "openai",
  anthropic: "claude",
  claude: "claude",
  aws: "aws",
  azure: "azure",
  gcp: "google-cloud",
  cloudflare: "cloudflare",
  supabase: "supabase",
  slack: "slack",
  discord: "discord",
  telegram: "telegram",
  google: "google",
  posthog: "posthog",
  mailgun: "mailgun",
  sendgrid: "sendgrid",
  github: "github",
  gh: "github",
  gitlab: "gitlab",
  npm: "npm",
  docker: "docker",
  redis: "redis",
  valkey: "valkey",
  postgres: "postgres",
  postgresql: "postgres",
  pg: "postgres",
  mysql: "mysql",
  mariadb: "mariadb",
  mongo: "mongodb",
  mongodb: "mongodb",
  clickhouse: "clickhouse",
  minio: "minio",
  meili: "meilisearch",
  meilisearch: "meilisearch",
  typesense: "typesense",
  qdrant: "qdrant",
  rabbitmq: "rabbitmq",
  amqp: "rabbitmq",
  influx: "influxdb",
  influxdb: "influxdb",
  grafana: "grafana",
  prometheus: "prometheus",
  tailscale: "tailscale",
  ntfy: "ntfy",
  gotify: "gotify",
}

/**
 * The runtimes and frameworks that read a variable by its first word:
 * `NEXT_PUBLIC_*` is inlined by Next.js, `VITE_*` by Vite, `NODE_ENV` read by
 * Node. Only the first word, because `API_NODE_URL` is no Node setting.
 */
const VARIABLE_PREFIXES: Record<string, string> = {
  next: "nextjs",
  nextauth: "nextjs",
  vite: "vite",
  node: "nodejs",
  bun: "bun",
  python: "python",
}

/**
 * A variable as the product its name says holds it — `keyProduct`'s reading
 * of a key's name, applied to an environment variable. The service wins over
 * the framework prefix: `NEXT_PUBLIC_SUPABASE_URL` is Supabase's URL, exposed
 * through Next.js.
 */
export function variableProduct(name: string): string | undefined {
  const words = name.toLowerCase().split("_").filter(Boolean)
  return wordsProduct(words, VARIABLE_SERVICES) ?? own(VARIABLE_PREFIXES, words[0])
}

/**
 * A product's logo on a `Tile`, the size of the mark a deployment card
 * carries (`ProjectMark`), so a template and the project it becomes are drawn
 * the same way.
 *
 * A product with no file, or a file that fails to load, keeps the tile with a
 * plain glyph in it: a card whose title starts at a different place from its
 * neighbours' is the ragged grid this replaced.
 */
export function ProductLogo({
  id,
  favicon,
  size = "md",
  fallback: Fallback = Box,
  className,
}: {
  /** A blueprint id, an engine or driver key, or nothing for a thing with no product. */
  id?: string
  /**
   * The icon a project's website declares (`useProjectFavicon`), drawn before
   * the product's file, which stands in where it does not load.
   */
  favicon?: string
  /** `lg` is the server map's: a system's own mark at the head of its diagram. */
  size?: "sm" | "md" | "lg"
  /**
   * The glyph for a thing that is no product — a volume, a network — so it
   * still takes the tile and lines up with the rows that have a logo.
   */
  fallback?: React.ComponentType<{ className?: string }>
  className?: string
}) {
  // Which files failed, rather than whether one did: the settings panel's mark
  // changes product under the same component, and the next one may load.
  const [failed, setFailed] = useState<string[]>([])
  const file = id ? own(LOGOS, id) : undefined
  const src = [favicon, file && `/logos/${file}`].find((path) => path && !failed.includes(path))
  return (
    <Tile aria-hidden="true" size={size} className={className}>
      {src ? (
        // Same-origin and already sized for the tile: a plain element, as
        // `ProjectMark`'s favicon is. Not lazy: the page scrolls an inner
        // column, which lazy loading does not see into, so a tile below the
        // fold stayed empty until it was scrolled to — for a 3 KB file.
        // eslint-disable-next-line @next/next/no-img-element -- same-origin and already sized for the tile
        <img src={src} alt="" onError={() => setFailed((paths) => [...paths, src])} />
      ) : (
        <Fallback />
      )}
    </Tile>
  )
}

/**
 * A product's logo bare, inside a line of text: the host a repository lives on,
 * the issuer beside a certificate's state. The tile is for a mark that stands
 * beside a card's words; in a sentence it is a box in the middle of a line, so
 * this is the artwork alone at the line's own height.
 */
export function ProductGlyph({ id, className }: { id: string; className?: string }) {
  const file = own(LOGOS, id)
  if (!file) return null
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a same-origin SVG at the line's own height: nothing for next/image to optimise
    <img
      src={`/logos/${file}`}
      alt=""
      aria-hidden="true"
      className={cn("size-3.5 shrink-0 object-contain", className)}
    />
  )
}

/** The nav and action lists take a component for their icon slot. */
export function DockerGlyph({ className }: { className?: string }) {
  return <ProductGlyph id="docker" className={className} />
}

export function Pm2Glyph({ className }: { className?: string }) {
  return <ProductGlyph id="pm2" className={className} />
}

/**
 * The products a reading counts, bare and in a row after its words — the
 * images the running containers are, the engines the connections speak — so
 * "8 running" says eight *of what*. Past `max` it says how many more rather
 * than drawing a strip that outgrows its line.
 */
export function ProductGlyphs({ ids, max = 5 }: { ids: string[]; max?: number }) {
  const shown = ids.filter(hasProductLogo).slice(0, max)
  if (shown.length === 0) return null
  const more = ids.length - shown.length
  return (
    <span aria-hidden="true" className="inline-flex shrink-0 items-center gap-1 align-[-2px]">
      {shown.map((id) => (
        <ProductGlyph key={id} id={id} />
      ))}
      {more > 0 && <span className="numeric text-micro text-muted-foreground">+{more}</span>}
    </span>
  )
}

/**
 * A second product in a tile's corner, the way a status sits on an avatar: the
 * framework under a site's own icon, the system under a browser. The ring is
 * the ground the tile stands on, so the badge reads as cut out of the tile.
 */
export function TileBadge({ id, large }: { id: string; large?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "absolute -right-1 -bottom-1 flex items-center justify-center rounded-check bg-control ring-2 ring-[var(--panel-ground,var(--background))]",
        large ? "size-5" : "size-4",
      )}
    >
      <ProductGlyph id={id} className={large ? "size-3.5" : "size-2.5"} />
    </span>
  )
}

/** The corner of the tile a stack leads with, so its ring follows it. */
const TILE_CORNER = { sm: "rounded-md", md: "rounded-tile-md" } as const

/**
 * The products inside one thing — a stack's services — as tiles that overlap,
 * the way a group of avatars does: the first is whole and each after it tucks
 * under its neighbour, so three marks take the width of two. Past three it
 * says how many more rather than drawing a wall.
 *
 * The ring that parts one tile from the next is the ground the stack sits
 * on, so it reads as a gap rather than a halo: the group's ground where one
 * declares it (`--panel-ground`), the page's otherwise. The tiles are opaque
 * here, or each would show the one under it.
 */
export function ProductLogos({
  ids,
  lead,
  size = "sm",
  ring = "ring-[var(--panel-ground,var(--background))]",
  room,
}: {
  ids: string[]
  /**
   * A tile no product's file draws — a project as itself (`ProjectMark`), at
   * the stack's size — standing first, where nothing covers it.
   */
  lead?: React.ReactNode
  size?: "sm" | "md"
  /** The ring colour, as a class: the ground the stack sits on. */
  ring?: string
  /**
   * A box of a fixed width, as so many tiles: past that many, the last tile
   * gives its place to the count, so the stack keeps to its box from two
   * tiles up (at one, the count stands beside the one tile, as nothing can
   * give way). Without it three tiles are drawn and the count after them, which in a
   * compose card's 76px box ran into the name ("+1shop"): three small tiles
   * and "+1" are 88px.
   */
  room?: number
}) {
  const tiles = [
    ...(lead
      ? [
          {
            key: "lead",
            tile: <span className={cn("flex ring-2", TILE_CORNER[size], ring)}>{lead}</span>,
          },
        ]
      : []),
    ...ids.map((id) => ({
      key: id,
      tile: <ProductLogo id={id} size={size} className={cn("bg-control ring-2", ring)} />,
    })),
  ]
  // Without `room` three tiles and the count; with it, as many as fit, and
  // past that one fewer and the count, never none.
  const shown =
    room === undefined
      ? tiles.slice(0, 3)
      : tiles.slice(0, tiles.length > room ? Math.max(1, room - 1) : room)
  const more = tiles.length - shown.length
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center">
      {shown.map(({ key, tile }, index) => (
        // Stacked against document order, so the first — the one the stack
        // is named for — is the tile nothing covers.
        <span
          key={key}
          className={cn(
            "relative",
            // Enlarge the title without drawing a second tile over its first letters.
            index > 0
              ? [size === "sm" ? "-ml-3" : "-ml-4", "@max-3xs/identity:hidden"]
              : "@max-3xs/identity:[&>*]:size-[40px]",
          )}
          style={{ zIndex: shown.length - index }}
        >
          {tile}
        </span>
      ))}
      {more > 0 && (
        <span className="numeric ml-1 text-micro text-muted-foreground @max-3xs/identity:hidden">
          +{more}
        </span>
      )}
    </span>
  )
}

/**
 * The tile sizes a mark with its state in the corner comes in, one ladder for
 * every such mark: `sm` a rail's or a sheet's line (28px), `md` a list row's
 * (36px), `lg` an identity header's (40px). Each takes the corner dot of its own size.
 */
const STATE_MARK = {
  sm: "size-7 rounded-sm [&_svg]:size-3.5 [&_img]:size-4",
  md: "size-9 rounded-md [&_svg]:size-4 [&_img]:size-5",
  // The identity line's own tile (`IdentityHeader`'s, beside a state), so the
  // header keeps its height from the loading form to the read one.
  lg: "size-10 rounded-tile-md [&_svg]:size-5 [&_img]:size-6",
} as const

/**
 * A thing's tile with its state in the corner, as a process's is: the glyph
 * (or the product's logo) says what kind of thing it is, the dot whether it is
 * still working, so a list of them reads green, grey and red before a name is
 * read.
 */
export function StateMark({
  product,
  glyph,
  tone,
  size = "md",
  label,
  className,
}: {
  /** The product the thing is, where one made it: its logo stands in the glyph's place. */
  product?: string
  glyph: React.ComponentType<{ className?: string }>
  tone: DotTone
  size?: CornerSize
  /** The state in words, where the row beside the mark does not say it. */
  label?: string
  className?: string
}) {
  return (
    <span className={cn("relative flex shrink-0", className)}>
      <ProductLogo id={product} fallback={glyph} className={STATE_MARK[size]} />
      <StateCorner tone={tone} size={size} label={label} />
    </span>
  )
}

/**
 * The state dot alone, on the corner of a tile that is not a `ProductLogo` —
 * a project's mark, an avatar, a hand-drawn tile. Its parent is the
 * positioned mark.
 */
export function StateCorner({
  tone,
  size = "sm",
  label,
  className,
}: {
  tone: DotTone
  size?: CornerSize
  label?: string
  className?: string
}) {
  return <StatusDot tone={tone} corner={size} label={label} className={className} />
}
