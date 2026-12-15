package deploy

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// The tools a start command runs are read through its scripts and runners,
// and the packages a configuration the start loads imports come with them.
func TestNodeStartToolsNamesWhatTheStartRuns(t *testing.T) {
	t.Parallel()
	nextConfig := nodeRootFiles{config: map[string]nodeConfigText{
		"next": {name: "next.config.ts", text: "import type { NextConfig } from 'next'\nimport analyzer from \"@next/bundle-analyzer\"\nimport { withSentryConfig } from '@sentry/nextjs/build'\nimport path from 'node:path'\nimport local from './local.mjs'\nconst mdx = require('@next/mdx')\nexport default analyzer({})\n"},
		"vite": {name: "vite.config.ts", text: "import react from '@vitejs/plugin-react'\nexport default { plugins: [react()] }\n"},
	}}
	for _, test := range []struct {
		name    string
		scripts map[string]string
		start   string
		files   nodeRootFiles
		want    []string
	}{
		{name: "a migration before the server", scripts: map[string]string{"start": "node server.mjs"},
			start: "bunx drizzle-kit migrate && bun run start", want: []string{"drizzle-kit"}},
		{name: "through a package script", scripts: map[string]string{"start": "prisma migrate deploy && node dist/index.js"},
			start: "npm start", want: []string{"prisma"}},
		{name: "npx with its flags", start: "npx -y knex migrate:latest && node index.js", want: []string{"knex"}},
		{name: "pnpm exec and a bare pnpm bin", scripts: map[string]string{"serve": "node dist/main.js"},
			start: "pnpm exec sequelize-cli db:migrate && pnpm tsx scripts/seed.ts && pnpm serve", want: []string{"sequelize-cli", "tsx"}},
		{name: "bun x and bun run of a bin", start: "bun x mikro-orm migration:up && bun run ts-node src/main.ts", want: []string{"mikro-orm", "ts-node"}},
		{name: "what node preloads", start: "node -r dotenv/config --import=tsx --loader @swc-node/register/esm src/index.ts", want: []string{"dotenv", "tsx", "@swc-node/register"}},
		{name: "a file of a package", start: "node ./node_modules/@scope/tool/bin/run.js && node node_modules/.bin/serve-it", want: []string{"@scope/tool", "serve-it"}},
		{name: "next start loads next.config", scripts: map[string]string{"start": "next start"}, start: "bun run start", files: nextConfig,
			want: []string{"next", "@next/bundle-analyzer", "@sentry/nextjs", "@next/mdx"}},
		{name: "vite preview loads vite.config", start: "npx vite preview --host", files: nextConfig, want: []string{"vite", "@vitejs/plugin-react"}},
		{name: "the shell and the runtimes are nobody's", start: "exec node server.js && sh -c true", want: []string{}},
		{name: "nothing to start", start: "", want: []string{}},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			if got := nodeStartTools(test.scripts, test.start, test.files); !slices.Equal(got, test.want) {
				t.Fatalf("nodeStartTools(%q) = %q, want %q", test.start, got, test.want)
			}
		})
	}
}

func TestNextStartIsPlain(t *testing.T) {
	t.Parallel()
	scripts := map[string]string{"start": "next start", "serve": "next start -p 3000", "both": "bun run serve", "migrate": "drizzle-kit migrate && next start"}
	for command, want := range map[string]bool{
		"next start":                                true,
		"npx next start --port 3000":                true,
		"NODE_ENV=production next start -H 0.0.0.0": true,
		"next start -p ${PORT:-3000}":               true,
		"npm start":                                 true,
		"bun run start":                             true,
		"pnpm start":                                true,
		"yarn run both":                             true,
		"bun run migrate":                           false,
		"next start --keepAliveTimeout 1000":        false,
		"NODE_OPTIONS=--inspect next start":         false,
		"bunx drizzle-kit migrate && bun run start": false,
		"bun --bun run start":                       false,
		"npm run missing":                           false,
	} {
		if got := nextStartIsPlain(scripts, command); got != want {
			t.Errorf("nextStartIsPlain(%q) = %v, want %v", command, got, want)
		}
	}
	withHook := map[string]string{"start": "next start", "prestart": "node check.js"}
	if nextStartIsPlain(withHook, "npm start") {
		t.Error("a start script with a pre-script is plain")
	}
}

// A Next.js 16.4 server whose start command is next start alone is built
// standalone through the adapter, and its image is the standalone folder:
// no modules stage, no node_modules of the application's, the server as the
// command.
func TestNextServerRunsStandaloneThroughTheAdapter(t *testing.T) {
	t.Parallel()
	dockerfile := prepareTypeCheckApp(t, typeCheckApp(t, "16.4.6", nil), false, BuildPlanConfig{})
	runtime := dockerfile[strings.LastIndex(dockerfile, "\nFROM "):]
	assertDockerfile(t, dockerfile, []string{
		"RUN mkdir -p /opt/just-dashboard && printf '%s\\n' '" + nextAdapterSource(false, true) + "' > /opt/just-dashboard/next-adapter.mjs\n",
		`NEXT_ADAPTER_PATH="${NEXT_ADAPTER_PATH:-/opt/just-dashboard/next-adapter.mjs}"`,
		"RUN test -f /app/.next/standalone/server.js",
		"cp -r .next/static .next/standalone/.next/",
	}, []string{"ignoreBuildErrors", "AS modules"})
	assertDockerfile(t, runtime, []string{
		"ENV HOSTNAME=0.0.0.0\n",
		"COPY --from=build /app/.next/standalone/node_module[s] /app/.next/standalone/node_modules/\n",
		`CMD ["/bin/sh","-c","node .next/standalone/server.js"]`,
	}, []string{"COPY --from=build /app/node_module[s]", "/app /app", "LABEL"})
}

// Anything that keeps next start from being the standalone server alone
// keeps next start, with the application's node_modules less what the
// server does not run.
func TestNextServerKeepsNextStartWhenItDoesMore(t *testing.T) {
	t.Parallel()
	for _, test := range []struct {
		name  string
		next  string
		extra map[string]string
		start string
		value bool
		tasks []ReleaseTaskConfig
		mount string
		// promoted are the image release tasks of an environment the image
		// can be promoted into (promotion_fit.go).
		promoted []string
	}{
		{name: "a migration first", next: "16.4.6", start: "bunx drizzle-kit migrate && bun run start"},
		{name: "Next.js before 16.4", next: "16.3.2", start: "bun run start"},
		{name: "the project's own adapter", next: "16.4.6", start: "bun run start", extra: map[string]string{
			"next.config.ts": "export default { adapterPath: './adapter.mjs' }\n"}},
		{name: "a distDir", next: "16.4.6", start: "bun run start", extra: map[string]string{
			"next.config.ts": "export default { distDir: 'build' }\n"}},
		{name: "a build value naming an adapter", next: "16.4.6", start: "bun run start", value: true},
		{name: "a build through a task runner", next: "16.4.6", start: "bun run start", extra: map[string]string{
			"package.json": typeCheckScripts(`{"build":"turbo run build","start":"next start"}`)}},
		{name: "a release task in the image", next: "16.4.6", start: "bun run start",
			tasks: []ReleaseTaskConfig{{Name: "migrate", Command: "bunx prisma migrate deploy", Runner: ReleaseTaskRunnerImage}}},
		{name: "a volume inside the application", next: "16.4.6", start: "bun run start", mount: "/app/data"},
		{name: "a release task where the image is promoted", next: "16.4.6", start: "bun run start",
			promoted: []string{"bunx prisma migrate deploy"}},
		{name: "runtime steps of the plan", next: "16.4.6", start: "bun run start", extra: map[string]string{
			"package.json": `{"name":"web","version":"0.1.0","scripts":{"build":"next build","start":"next start"},"dependencies":{"next":"16.4.6","playwright":"1.56.0"},"devDependencies":{"typescript":"^5"}}`}},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			config := BuildPlanConfig{StartCommand: test.start, ReleaseTasks: test.tasks, appMount: test.mount, promotedTasks: test.promoted}
			if test.value {
				config.Secrets = []BuildSecretConfig{{Variable: "NEXT_ADAPTER_PATH", Step: "build"}}
			}
			dockerfile := prepareTypeCheckApp(t, typeCheckApp(t, test.next, test.extra), false, config)
			assertDockerfile(t, dockerfile, []string{
				"FROM build AS modules\n",
				"COPY --from=modules /app/node_module[s] /app/node_modules/\nCOPY --from=modules --exclude=node_modules /app /app\n",
			}, []string{"/.next/standalone", "output: \"standalone\""})
		})
	}
}

// The start command's tools are passed to the prune and named on the image
// for the scan; a server with no development dependencies, a static site
// and Plug'n'Play keep what they had.
func TestNodeServerLeavesOutDevelopmentDependencies(t *testing.T) {
	t.Parallel()
	manifest := `{"name":"api","scripts":{"start":"node server.mjs"},"dependencies":{"drizzle-orm":"0.44.0","pg":"8.16.0"},"devDependencies":{"drizzle-kit":"0.31.4","typescript":"5.9.3"}}`
	lock := `{"lockfileVersion":3,"packages":{"":{"dependencies":{"drizzle-orm":"0.44.0","pg":"8.16.0"},"devDependencies":{"drizzle-kit":"0.31.4","typescript":"5.9.3"}},` +
		`"node_modules/drizzle-orm":{"version":"0.44.0"},"node_modules/pg":{"version":"8.16.0"},"node_modules/drizzle-kit":{"version":"0.31.4","dev":true},"node_modules/typescript":{"version":"5.9.3","dev":true}}}`
	prepared := prepareNode(t, map[string]string{"package.json": manifest, "package-lock.json": lock, "server.mjs": "export {}\n"},
		BuildPlanConfig{StartCommand: "npx drizzle-kit migrate && npm start"})
	assertDockerfile(t, prepared.DockerfilePreview, []string{
		"FROM build AS modules\nRUN mkdir -p /opt/just-dashboard && printf '%s\\n' '" + nodePruneSource + "' > /opt/just-dashboard/prune-modules.cjs\n" +
			"RUN cd /app && node /opt/just-dashboard/prune-modules.cjs drizzle-kit\n",
		"LABEL io.just-dashboard.start-tools=\"drizzle-kit\"\nCOPY --from=modules /app/node_module[s] /app/node_modules/\nCOPY --from=modules --exclude=node_modules /app /app\n",
		`CMD ["/bin/sh","-c","npx drizzle-kit migrate \u0026\u0026 npm start"]`,
	}, nil)

	plain := `{"name":"api","scripts":{"start":"node server.mjs"},"dependencies":{"left-pad":"^1.3.0"}}`
	prepared = prepareNode(t, map[string]string{"package.json": plain, "package-lock.json": npmLock, "server.mjs": "export {}\n"},
		BuildPlanConfig{StartCommand: "npm start"})
	assertDockerfile(t, prepared.DockerfilePreview, []string{
		"COPY --from=build /app/node_module[s] /app/node_modules/\nCOPY --from=build --exclude=node_modules /app /app\n",
	}, []string{"AS modules", "LABEL"})
}

// A release task runs in the release's own image, so its tools stay in it
// with the start command's, and a configuration a schema tool loads keeps
// what it imports; a host task's tools are the host's.
func TestNodePruneKeepsTheReleaseTasksTools(t *testing.T) {
	t.Parallel()
	manifest := `{"name":"api","scripts":{"start":"node server.mjs"},"dependencies":{"@prisma/client":"6.19.0"},"devDependencies":{"prisma":"6.19.0","dotenv":"17.2.3","knex":"3.1.0","typescript":"5.9.3"}}`
	lock := `{"lockfileVersion":3,"packages":{"":{"dependencies":{"@prisma/client":"6.19.0"},"devDependencies":{"prisma":"6.19.0","dotenv":"17.2.3","knex":"3.1.0","typescript":"5.9.3"}},` +
		`"node_modules/@prisma/client":{"version":"6.19.0"},"node_modules/prisma":{"version":"6.19.0","dev":true},"node_modules/dotenv":{"version":"17.2.3","dev":true},"node_modules/knex":{"version":"3.1.0","dev":true},"node_modules/typescript":{"version":"5.9.3","dev":true}}}`
	prepared := prepareNode(t, map[string]string{"package.json": manifest, "package-lock.json": lock, "server.mjs": "export {}\n",
		"prisma.config.ts": "import \"dotenv/config\"\nimport { defineConfig, env } from \"prisma/config\"\nexport default defineConfig({ schema: \"prisma/schema.prisma\" })\n"},
		BuildPlanConfig{StartCommand: "npm start", ReleaseTasks: []ReleaseTaskConfig{
			{Name: "migrate", Command: "npx prisma migrate deploy", Runner: ReleaseTaskRunnerImage},
			{Name: "on the host", Command: "npx knex migrate:latest"},
		}})
	assertDockerfile(t, prepared.DockerfilePreview, []string{
		"RUN cd /app && node /opt/just-dashboard/prune-modules.cjs prisma dotenv\n",
		"LABEL io.just-dashboard.start-tools=\"prisma dotenv\"\n",
	}, []string{"knex"})
	// The build records which image tasks it kept tools for, so a
	// promotion can tell whether the target's tasks were among them.
	if facts := prepared.NodeImage; facts == nil || facts.Standalone || !facts.Pruned ||
		!slices.Equal(facts.ReleaseTasks, []string{releaseTaskCommandDigest("npx prisma migrate deploy")}) {
		t.Fatalf("NodeImage = %#v", facts)
	}

	// A staging or preview build keeps the tools of the image tasks of the
	// environments it can be promoted into as well.
	promoted := prepareNode(t, map[string]string{"package.json": manifest, "package-lock.json": lock, "server.mjs": "export {}\n"},
		BuildPlanConfig{StartCommand: "npm start", promotedTasks: []string{"npx knex migrate:latest"}})
	assertDockerfile(t, promoted.DockerfilePreview, []string{
		"RUN cd /app && node /opt/just-dashboard/prune-modules.cjs knex\n",
	}, []string{"prisma "})
	if facts := promoted.NodeImage; facts == nil || !slices.Equal(facts.ReleaseTasks, []string{releaseTaskCommandDigest("npx knex migrate:latest")}) {
		t.Fatalf("promoted NodeImage = %#v", facts)
	}

	// A task whose tools did not fit under the kept tools' cap is not
	// recorded as one the image was built for, so its promotion is refused
	// rather than run without its tool.
	tools := make([]string, 0, nodeStartToolsKept)
	for index := range nodeStartToolsKept {
		tools = append(tools, fmt.Sprintf("npx tool-%d", index))
	}
	capped := prepareNode(t, map[string]string{"package.json": manifest, "package-lock.json": lock, "server.mjs": "export {}\n"},
		BuildPlanConfig{StartCommand: strings.Join(tools, " && ") + " && npm start", promotedTasks: []string{"npx knex migrate:latest"}})
	if facts := capped.NodeImage; facts == nil || !facts.Pruned || len(facts.ReleaseTasks) != 0 {
		t.Fatalf("capped NodeImage = %#v", facts)
	}
}

func TestNodeStartToolsFollowASchemaToolsConfiguration(t *testing.T) {
	t.Parallel()
	files := nodeRootFiles{config: map[string]nodeConfigText{
		"drizzle": {name: "drizzle.config.ts", text: "import 'dotenv/config'\nimport { defineConfig } from 'drizzle-kit'\nexport default defineConfig({})\n"},
		"knex":    {name: "knexfile.ts", text: "import type { Knex } from 'knex'\nrequire('dotenv-flow').config()\nexport default {}\n"},
	}}
	for start, want := range map[string][]string{
		"bunx drizzle-kit migrate && bun run start": {"drizzle-kit", "dotenv"},
		"npx knex migrate:latest && node index.js":  {"knex", "dotenv-flow"},
	} {
		if got := nodeStartTools(map[string]string{"start": "node server.mjs"}, start, files); !slices.Equal(got, want) {
			t.Errorf("nodeStartTools(%q) = %q, want %q", start, got, want)
		}
	}
}

// The source the modules stage writes with printf is one argument.
func TestNodePruneSourceIsOnePrintfArgument(t *testing.T) {
	t.Parallel()
	if strings.ContainsAny(nodePruneSource, "'\n\r") {
		t.Fatalf("the prune has a single quote or a line break:\n%s", nodePruneSource)
	}
}

// pruneTree writes files (a trailing "->" target makes a link), runs the
// prune in the tree with the given tools, and returns what it printed.
func pruneTree(t *testing.T, files map[string]string, tools ...string) (string, string) {
	t.Helper()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	root := t.TempDir()
	for name, content := range files {
		file := filepath.Join(root, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if target, ok := strings.CutPrefix(content, "->"); ok {
			if err := os.Symlink(target, file); err != nil {
				t.Fatal(err)
			}
			continue
		}
		if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	script := filepath.Join(t.TempDir(), "prune.cjs")
	if err := os.WriteFile(script, []byte(nodePruneSource), 0o644); err != nil {
		t.Fatal(err)
	}
	command := exec.Command(node, append([]string{script}, tools...)...)
	command.Dir = root
	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("prune: %v\n%s", err, output)
	}
	return root, string(output)
}

func assertTreePaths(t *testing.T, root string, present, absent []string) {
	t.Helper()
	for _, name := range present {
		if _, err := os.Lstat(filepath.Join(root, filepath.FromSlash(name))); err != nil {
			t.Errorf("%s was removed: %v", name, err)
		}
	}
	for _, name := range absent {
		if _, err := os.Lstat(filepath.Join(root, filepath.FromSlash(name))); err == nil {
			t.Errorf("%s is still there", name)
		}
	}
}

// A hoisted node_modules (npm, Yarn's node-modules linker, Bun): what the
// application's dependencies reach is kept, nested versions included, and
// what only devDependencies reach goes, with the links to it; a tool the
// start command runs, by its bin's name, stays with what it needs.
func TestNodePruneKeepsWhatTheServerRuns(t *testing.T) {
	t.Parallel()
	root, output := pruneTree(t, map[string]string{
		"package.json":                   `{"name":"app","dependencies":{"next":"1","@scope/ui":"1"},"devDependencies":{"eslint":"9","drizzle-kit":"0.31","typescript":"5"}}`,
		"node_modules/next/package.json": `{"name":"next","dependencies":{"styled-jsx":"5"},"optionalDependencies":{"@next/swc-linux-x64-musl":"1"},"peerDependencies":{"react":"19","sass":"1"},"peerDependenciesMeta":{"sass":{"optional":true}}}`,
		"node_modules/next/node_modules/styled-jsx/package.json": `{"name":"styled-jsx"}`,
		"node_modules/@next/swc-linux-x64-musl/package.json":     `{"name":"@next/swc-linux-x64-musl"}`,
		"node_modules/react/package.json":                        `{"name":"react"}`,
		"node_modules/sass/package.json":                         `{"name":"sass"}`,
		"node_modules/@scope/ui/package.json":                    `{"name":"@scope/ui"}`,
		"node_modules/eslint/package.json":                       `{"name":"eslint","dependencies":{"chalk":"4"}}`,
		"node_modules/chalk/package.json":                        `{"name":"chalk"}`,
		"node_modules/typescript/package.json":                   `{"name":"typescript","bin":{"tsc":"bin/tsc"}}`,
		"node_modules/drizzle-kit/package.json":                  `{"name":"drizzle-kit","bin":"bin.cjs","dependencies":{"esbuild":"0.25"}}`,
		"node_modules/esbuild/package.json":                      `{"name":"esbuild","optionalDependencies":{"@esbuild/linux-x64":"0.25"}}`,
		"node_modules/@esbuild/linux-x64/package.json":           `{"name":"@esbuild/linux-x64"}`,
		"node_modules/eslint/bin/eslint.js":                      "",
		"node_modules/drizzle-kit/bin.cjs":                       "",
		"node_modules/.bin/eslint":                               "->../eslint/bin/eslint.js",
		"node_modules/.bin/drizzle-kit":                          "->../drizzle-kit/bin.cjs",
		"node_modules/.prisma/client/package.json":               `{"name":".prisma/client"}`,
		"node_modules/.package-lock.json":                        `{}`,
		"src/index.ts":                                           "export {}\n",
	}, "drizzle-kit")
	assertTreePaths(t, root, []string{
		"node_modules/next", "node_modules/next/node_modules/styled-jsx", "node_modules/@next/swc-linux-x64-musl", "node_modules/react",
		"node_modules/@scope/ui", "node_modules/drizzle-kit", "node_modules/esbuild", "node_modules/@esbuild/linux-x64",
		"node_modules/.bin/drizzle-kit", "node_modules/.prisma/client/package.json", "node_modules/.package-lock.json", "src/index.ts",
	}, []string{"node_modules/eslint", "node_modules/chalk", "node_modules/typescript", "node_modules/sass", "node_modules/.bin/eslint"})
	if !strings.Contains(output, "Left out 4 packages") || !strings.Contains(output, "kept for the start command: drizzle-kit") {
		t.Fatalf("output = %q", output)
	}
}

// pnpm's store: the application's links resolve into .pnpm, an entry whose
// package nothing reaches goes, links to it go, and the private hoist
// folder stays with its live links; a workspace member is a root of its own.
func TestNodePruneFollowsAStoreOfLinks(t *testing.T) {
	t.Parallel()
	root, _ := pruneTree(t, map[string]string{
		"package.json":                     `{"name":"root","private":true,"devDependencies":{"turbo":"2"}}`,
		"apps/web/package.json":            `{"name":"web","dependencies":{"next":"1"},"devDependencies":{"typescript":"5"}}`,
		"apps/web/node_modules/next":       "->../../../node_modules/.pnpm/next@1/node_modules/next",
		"apps/web/node_modules/typescript": "->../../../node_modules/.pnpm/typescript@5/node_modules/typescript",
		"node_modules/turbo":               "->.pnpm/turbo@2/node_modules/turbo",
		"node_modules/.pnpm/next@1/node_modules/next/package.json":                   `{"name":"next","dependencies":{"@swc/helpers":"0.5"}}`,
		"node_modules/.pnpm/next@1/node_modules/@swc/helpers":                        "->../../../@swc+helpers@0.5/node_modules/@swc/helpers",
		"node_modules/.pnpm/@swc+helpers@0.5/node_modules/@swc/helpers/package.json": `{"name":"@swc/helpers"}`,
		"node_modules/.pnpm/typescript@5/node_modules/typescript/package.json":       `{"name":"typescript"}`,
		"node_modules/.pnpm/turbo@2/node_modules/turbo/package.json":                 `{"name":"turbo"}`,
		"node_modules/.pnpm/node_modules/@swc/helpers":                               "->../../@swc+helpers@0.5/node_modules/@swc/helpers",
		"node_modules/.pnpm/node_modules/typescript":                                 "->../typescript@5/node_modules/typescript",
		"node_modules/.pnpm/lock.yaml":                                               "lockfileVersion: '9.0'\n",
	})
	assertTreePaths(t, root, []string{
		"apps/web/node_modules/next", "node_modules/.pnpm/next@1/node_modules/next/package.json",
		"node_modules/.pnpm/@swc+helpers@0.5/node_modules/@swc/helpers/package.json", "node_modules/.pnpm/node_modules/@swc/helpers",
		"node_modules/.pnpm/lock.yaml",
	}, []string{
		"node_modules/.pnpm/typescript@5", "node_modules/.pnpm/turbo@2", "node_modules/turbo", "apps/web/node_modules/typescript",
		"node_modules/.pnpm/node_modules/typescript",
	})
}

// A package.json that cannot be parsed keeps everything: what it needs
// cannot be known.
func TestNodePruneKeepsEverythingItCannotRead(t *testing.T) {
	t.Parallel()
	root, output := pruneTree(t, map[string]string{
		"package.json":                     `{"name":"app","devDependencies":{"eslint":"9"}}`,
		"packages/broken/package.json":     `{"name":`,
		"node_modules/eslint/package.json": `{"name":"eslint"}`,
	})
	assertTreePaths(t, root, []string{"node_modules/eslint"}, nil)
	if !strings.Contains(output, "packages/broken/package.json could not be read") {
		t.Fatalf("output = %q", output)
	}
}

func TestRuntimeAppMountIsInsideTheApplication(t *testing.T) {
	t.Parallel()
	for want, mounts := range map[string][]RuntimeMount{
		"":                 {{Target: "/data"}, {Target: "/application"}},
		"/app":             {{Target: "/app/"}},
		"/app/public/data": {{Target: "/var/lib/x"}, {Target: "/app/public/data"}},
	} {
		if got := runtimeAppMount(mounts); got != want {
			t.Errorf("runtimeAppMount(%v) = %q, want %q", mounts, got, want)
		}
	}
}
