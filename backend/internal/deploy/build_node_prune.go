package deploy

import (
	"path"
	"regexp"
	"slices"
	"strings"
)

// A Node server's image used to carry the build stage's whole node_modules:
// eslint, typescript, tailwind, drizzle-kit and the esbuild binaries they
// bring. On one Next.js application that was 755 MB, and the Go standard
// library inside two esbuild binaries was 148 of the image scan's 183
// findings, none of it in anything that served a request.
//
// So the runtime stage now copies node_modules from a stage of its own,
// `modules`, which starts from the build and leaves out every package that
// nothing the application runs reaches (nodePruneSource). What is kept is
// what the image scan's reading (imagescan.NodeGraph) counts as the
// application's: from every package.json outside node_modules, its
// dependencies, optional dependencies and required peers, followed the way
// Node resolves them. A Next.js server that can run standalone ships
// .next/standalone instead (frameworks_next_standalone.go), which carries
// only the files its server traces.
//
// One reading is not a manager's: the prune is the same for npm, pnpm, Yarn
// and Bun, offline, and never resolves anything again. npm prune, pnpm
// prune --prod and a second production install each differ — npm's drops
// the platform binaries the recipe added without saving them, pnpm's does
// not prune a workspace, Bun has none, and an install needs the network.
//
// A start command often runs a development tool first: `bunx drizzle-kit
// migrate && bun run start`, with drizzle-kit under devDependencies. Left
// out, bunx would download it at every start, which needs the network and
// is slow. So the tools the start command runs (nodeStartTools), and the
// packages a configuration the start loads imports (`next start` loads
// next.config, `vite preview` vite.config, drizzle-kit drizzle.config),
// are kept with what they need. So are those of a release task that runs
// in the release's own image (planNodeServing): `npx prisma migrate
// deploy` there needs prisma as much as a start command would.
// The runtime image names them in the io.just-dashboard.start-tools label,
// which the image scan reads to file their findings under the tools the
// start command runs rather than development tools shipped by mistake.
//
// Running the migration as a release step from the build image instead
// (the issue's first option) would leave the tool out too, but a release
// that reaches traffic without a build — a promotion, a restart onto a new
// database, a scale-from-zero wake — would then never migrate, and the
// release task runner starts the release's own image, which would not have
// the tool either.
//
// Yarn's Plug'n'Play keeps packages in its cache rather than node_modules,
// so a plan that links with it ships what it has.

// nodeStartToolsLabel is the runtime image's label naming the start
// command's tools, read by the image scan (imagescan.StartToolsLabel).
const nodeStartToolsLabel = "io.just-dashboard.start-tools"

// nodeModulesStage is the stage the runtime stage copies node_modules from
// when the build's are pruned.
const nodeModulesStage = "modules"

// nodePruneScript is where the modules stage writes the prune.
const nodePruneScript = "/opt/just-dashboard/prune-modules.cjs"

// nodePruneSource leaves out of /app's node_modules every package nothing
// the application runs reaches, run in the install root with the start
// command's tools as arguments. One line, and no single quote, since the
// stage writes it with printf.
//
// Roots are the package.json files outside node_modules and hidden folders,
// eight folders deep; one that cannot be parsed keeps everything, since what
// it needs cannot be known. From each root's real path, dependencies,
// optional dependencies and the peers that are not optional are followed the
// way Node resolves them, nearest node_modules first; then each declared
// package whose name or bin is one of the tools, with what it needs. A
// package folder under any node_modules (nested ones, and the stores of pnpm
// and Bun's isolated linker under .pnpm and .bun) that nothing reached is
// removed, a store entry whose package is gone goes with it, and links left
// pointing nowhere are removed. Hidden entries (.bin's shims aside) such as
// Prisma's generated client in .prisma are left as they are.
const nodePruneSource = `const fs = require("fs"); const path = require("path"); ` +
	`const app = process.cwd(); const tools = new Set(process.argv.slice(2)); ` +
	`const read = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) } catch (cause) { return cause.code === "ENOENT" ? null : undefined } }; ` +
	`const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] } }; ` +
	`const real = (file) => { try { return fs.realpathSync(file) } catch { return null } }; ` +
	`const names = (field) => field && typeof field === "object" && !Array.isArray(field) ? Object.keys(field) : []; ` +
	`const roots = []; let unreadable = ""; ` +
	`const find = (dir, depth) => { const entries = list(dir); if (entries.some((entry) => entry.name === "package.json" && entry.isFile())) { const manifest = read(dir); if (manifest === undefined || (manifest !== null && typeof manifest !== "object")) { unreadable = unreadable || dir } else if (manifest) { roots.push([real(dir) || dir, manifest]) } } ` +
	`if (depth < 8) { for (const entry of entries) { if (entry.isDirectory() && entry.name !== "node_modules" && !entry.name.startsWith(".")) { find(path.join(dir, entry.name), depth + 1) } } } }; ` +
	`find(app, 0); ` +
	`if (unreadable || roots.length === 0) { console.log("Every dependency is kept: " + (unreadable ? path.relative(app, path.join(unreadable, "package.json")) + " could not be read" : "no package.json was found")); process.exit(0) } ` +
	`const runtime = (manifest) => { const meta = manifest.peerDependenciesMeta && typeof manifest.peerDependenciesMeta === "object" ? manifest.peerDependenciesMeta : {}; ` +
	`return [...names(manifest.dependencies), ...names(manifest.optionalDependencies), ...names(manifest.peerDependencies).filter((name) => !(meta[name] && meta[name].optional))] }; ` +
	`const resolve = (from, name) => { for (let dir = from; ; ) { if (path.basename(dir) !== "node_modules") { const found = real(path.join(dir, "node_modules", name)); if (found && fs.existsSync(path.join(found, "package.json"))) { return found } } const up = path.dirname(dir); if (up === dir) { return null } dir = up } }; ` +
	`const kept = new Set(); const queue = []; const visit = (dir) => { if (dir && !kept.has(dir)) { kept.add(dir); queue.push(dir) } }; ` +
	`const drain = () => { while (queue.length > 0) { const dir = queue.pop(); const manifest = read(dir); if (manifest && typeof manifest === "object") { for (const name of runtime(manifest)) { visit(resolve(dir, name)) } } } }; ` +
	`for (const [dir, manifest] of roots) { for (const name of runtime(manifest)) { visit(resolve(dir, name)) } } drain(); ` +
	`const started = []; ` +
	`for (const [dir, manifest] of roots) { for (const name of [...names(manifest.devDependencies), ...runtime(manifest)]) { const found = resolve(dir, name); if (!found) { continue } ` +
	`const own = read(found) || {}; const bins = typeof own.bin === "string" ? [String(own.name || name).split("/").pop()] : names(own.bin); ` +
	`if ((tools.has(name) || bins.some((bin) => tools.has(bin))) && !kept.has(found)) { started.push(name); visit(found); drain() } } } ` +
	`let removed = 0; ` +
	`const hasPackage = (modules) => list(modules).some((entry) => entry.isDirectory() && (!entry.name.startsWith("@") || list(path.join(modules, entry.name)).some((scoped) => scoped.isDirectory()))); ` +
	`const check = (file, entry) => { if (!entry.isDirectory() || !fs.existsSync(path.join(file, "package.json"))) { return } if (!kept.has(real(file))) { fs.rmSync(file, { recursive: true, force: true }); removed++; return } sweep(path.join(file, "node_modules")) }; ` +
	`const sweep = (modules) => { for (const entry of list(modules)) { const file = path.join(modules, entry.name); ` +
	`if ((entry.name === ".pnpm" || entry.name === ".bun") && entry.isDirectory()) { for (const store of list(file)) { if (!store.isDirectory() || store.name === "node_modules") { continue } const inner = path.join(file, store.name, "node_modules"); sweep(inner); if (!hasPackage(inner)) { fs.rmSync(path.join(file, store.name), { recursive: true, force: true }) } } continue } ` +
	`if (entry.name.startsWith(".")) { continue } ` +
	`if (entry.name.startsWith("@") && entry.isDirectory()) { for (const scoped of list(file)) { check(path.join(file, scoped.name), scoped) } continue } ` +
	`check(file, entry) } }; ` +
	`const tidy = (modules, depth) => { if (depth > 24) { return } for (const entry of list(modules)) { const file = path.join(modules, entry.name); ` +
	`if (entry.isSymbolicLink()) { if (!fs.existsSync(file)) { fs.unlinkSync(file) } continue } if (!entry.isDirectory()) { continue } ` +
	`if (entry.name === ".bin" || entry.name.startsWith("@")) { tidy(file, depth + 1) } ` +
	`else if (entry.name === ".pnpm" || entry.name === ".bun") { for (const store of list(file)) { if (store.isDirectory()) { tidy(store.name === "node_modules" ? path.join(file, store.name) : path.join(file, store.name, "node_modules"), depth + 1) } } } ` +
	`else if (!entry.name.startsWith(".")) { tidy(path.join(file, "node_modules"), depth + 1) } } }; ` +
	`for (const [dir] of roots) { const modules = path.join(dir, "node_modules"); sweep(modules); tidy(modules, 0) } ` +
	`console.log("Left out " + removed + " package" + (removed === 1 ? "" : "s") + " nothing the server runs needs" + (started.length > 0 ? "; kept for the start command: " + started.join(", ") : ""))`

// nodePruneLines are the modules stage: the build stage's files, with the
// packages nothing the server runs needs left out of its node_modules.
func nodePruneLines(tools []string) []string {
	run := "cd /app && node " + nodePruneScript
	if len(tools) > 0 {
		run += " " + strings.Join(tools, " ")
	}
	return []string{
		"FROM build AS " + nodeModulesStage,
		"RUN mkdir -p /opt/just-dashboard && printf '%s\\n' '" + nodePruneSource + "' > " + nodePruneScript,
		"RUN " + run,
	}
}

// nodeStartToolRE is a word that may name a tool in the prune's arguments
// and the image's label: a package name or a bin name, nothing a shell
// reads.
var nodeStartToolRE = regexp.MustCompile(`^(?:@[a-z0-9][a-z0-9._~-]*/)?[A-Za-z0-9][A-Za-z0-9._~-]{0,213}$`)

// nodeStartToolSkipped are programs that are never a package's: the
// runtimes and managers the image provides, and the shell's own.
var nodeStartToolSkipped = map[string]bool{
	"node": true, "bun": true, "bunx": true, "npm": true, "npx": true, "pnpm": true, "pnpx": true, "yarn": true,
	"corepack": true, "sh": true, "bash": true, "exec": true, "cd": true, "echo": true, "true": true,
	"false": true, "test": true, "sleep": true, "env": true, "set": true, "export": true, "[": true,
}

// nodeBunCommands are Bun's own subcommands; any other word after bun names
// a script, a file or a package's bin.
var nodeBunCommands = map[string]bool{
	"run": true, "x": true, "install": true, "i": true, "add": true, "remove": true, "rm": true, "update": true,
	"test": true, "build": true, "init": true, "create": true, "link": true, "unlink": true, "pm": true,
	"upgrade": true, "outdated": true, "publish": true, "exec": true, "repl": true, "patch": true,
}

// nodeConfigLoadedBy maps a tool the start command runs to the frameworks
// whose configuration it loads when it starts, so what that configuration
// imports is kept: next start reads next.config, vite preview vite.config
// (and SvelteKit's plugin svelte.config), astro preview astro.config, and
// nuxt preview nuxt.config. A schema tool reads its own: drizzle-kit
// drizzle.config, Prisma 6 and later prisma.config, knex its knexfile, and
// these often import dotenv/config from devDependencies.
var nodeConfigLoadedBy = map[string][]string{
	"next": {"next"}, "vite": {"vite", "svelte"}, "astro": {"astro"}, "nuxt": {"nuxt"}, "nuxi": {"nuxt"},
	"drizzle-kit": {"drizzle"}, "prisma": {"prisma"}, "knex": {"knex"},
}

// nodeStartToolsKept bounds the tools the prune keeps and the image's
// label names.
const nodeStartToolsKept = 32

// nodeStartTools are the tools the start command runs from node_modules,
// as package or bin names: the programs its simple commands run, following
// package scripts, through npx, bunx, `bun x`, `pnpm exec` and their kind;
// what `node -r`, `--require`, `--import` and `--loader` preload; a file
// it runs from under node_modules; and the packages imported by a
// configuration one of those tools loads. Names nothing declares are
// harmless: the prune keeps only a declared package that a name matches.
func nodeStartTools(scripts map[string]string, start string, files nodeRootFiles) []string {
	found := []string{}
	add := func(word string) {
		word = strings.TrimPrefix(word, "./")
		if rest, ok := strings.CutPrefix(word, "node_modules/"); ok {
			if bin, ok := strings.CutPrefix(rest, ".bin/"); ok {
				word = bin
			} else {
				word = nodePackageOfSpecifier(rest)
			}
		}
		if word != "" && !nodeStartToolSkipped[word] && nodeStartToolRE.MatchString(word) && !slices.Contains(found, word) && len(found) < nodeStartToolsKept {
			found = append(found, word)
		}
	}
	if strings.TrimSpace(start) == "" {
		return found
	}
	for _, segment := range nodeReachedSegments(scripts, []string{start}, false) {
		words := nodeProgramWords(segment)
		for len(words) > 0 && words[0] == "exec" {
			words = words[1:]
		}
		if len(words) == 0 {
			continue
		}
		program := path.Base(words[0])
		switch program {
		case "node":
			for index := 1; index < len(words); index++ {
				word := words[index]
				option, value, inline := strings.Cut(word, "=")
				switch option {
				case "-r", "--require", "--import", "--loader", "--experimental-loader":
					if !inline && index+1 < len(words) {
						index++
						value = words[index]
					}
					add(nodePackageOfSpecifier(value))
					continue
				}
				if !strings.HasPrefix(word, "-") {
					// The script node runs; only one under node_modules is a
					// package's.
					if strings.HasPrefix(strings.TrimPrefix(word, "./"), "node_modules/") {
						add(word)
					}
					break
				}
			}
		case "bun", "pnpm", "yarn":
			rest := words[1:]
			for len(rest) > 0 && strings.HasPrefix(rest[0], "-") {
				rest = rest[1:]
			}
			if len(rest) == 0 {
				continue
			}
			switch {
			case program == "bun" && rest[0] == "x" && len(rest) > 1:
				add(rest[1])
			case rest[0] == "run" && len(rest) > 1:
				if scripts[rest[1]] == "" && !strings.ContainsAny(rest[1], "./") {
					add(rest[1])
				}
			case program == "bun" && nodeBunCommands[rest[0]], program != "bun" && nodeYarnCommands[rest[0]]:
			case scripts[rest[0]] == "" && !strings.ContainsAny(rest[0], "/") && !strings.HasSuffix(rest[0], ".js") &&
				!strings.HasSuffix(rest[0], ".ts") && !strings.HasSuffix(rest[0], ".mjs") && !strings.HasSuffix(rest[0], ".cjs"):
				add(rest[0])
			}
		case "npm":
		default:
			add(words[0])
		}
	}
	for _, tool := range slices.Clone(found) {
		for _, kind := range nodeConfigLoadedBy[tool] {
			if config, ok := files.configText(kind); ok {
				for _, name := range nodeConfigImports(config.text) {
					add(name)
				}
			}
		}
	}
	return found
}

// nodeConfigImportRE finds what a configuration imports or requires: an
// import statement's source (a type-only import is erased and loads
// nothing), a bare `import "x"`, and require() or import() of a literal.
var nodeConfigImportRE = regexp.MustCompile(`(?:\bimport\s+(type\s+)?[\w*{}\s,$]*?\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["']([^"'\s]+)["']`)

// nodeConfigImports are the packages a configuration file's text imports.
func nodeConfigImports(text string) []string {
	found := []string{}
	for _, match := range nodeConfigImportRE.FindAllStringSubmatch(text, 64) {
		if match[1] != "" {
			continue
		}
		if name := nodePackageOfSpecifier(match[2]); name != "" && !slices.Contains(found, name) {
			found = append(found, name)
		}
	}
	return found
}

// nodePackageOfSpecifier is the package a module specifier loads from
// node_modules: its first segment, or its first two for a scope; "" for a
// relative, absolute, URL or built-in one.
func nodePackageOfSpecifier(specifier string) string {
	specifier = strings.TrimSpace(specifier)
	if specifier == "" || strings.HasPrefix(specifier, ".") || strings.HasPrefix(specifier, "/") || strings.Contains(specifier, ":") {
		return ""
	}
	parts := strings.Split(specifier, "/")
	if strings.HasPrefix(specifier, "@") {
		if len(parts) < 2 {
			return ""
		}
		return parts[0] + "/" + parts[1]
	}
	return parts[0]
}

// nodePrunes reports whether the runtime stage's node_modules are pruned:
// a server whose plan installs a node_modules (not Plug'n'Play) and that
// declares development dependencies, or is a workspace whose members may.
func nodePrunes(plan nodeInstallPlan) bool {
	return !plan.yarnPnP && plan.devDependencies
}
