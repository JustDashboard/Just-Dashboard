package deploy

import (
	"path"
	"regexp"
	"strings"
)

// A Next.js app whose next.config says `output: 'standalone'` already has
// next build write a server that carries only the files it traces —
// .next/standalone/server.js with the node_modules it needs — so its image
// needs neither the whole node_modules nor the source. Detection used to
// propose `next start` for it anyway, which serves from all of /app. A new
// detection now proposes the standalone server, and the recipe's runtime
// stage then copies only .next/standalone (nodeStandaloneCopy). A stored
// start command is never rewritten: a plan that runs next start keeps it,
// and preflight says the standalone server is there (next_standalone_start).
//
// An app that does not set it gets it from the recipe when the start command
// is next start and nothing else (nextStartIsPlain): Next.js 16.4 reads a
// build adapter from NEXT_ADAPTER_PATH, and the recipe's adapter
// (nextAdapterSource) sets output: 'standalone' in its modifyConfig. The
// repository's next.config is never wrapped or changed. The image then runs
// the standalone server in place of next start, with the static assets and
// public files copied beside it, as for an app that sets standalone itself:
// on a Next.js 16 application its part of the image went from 814 MB to
// 108 MB, with no eslint, typescript or esbuild in it. Only the files
// next build traces ship, as on Vercel: a file the server reads at run time
// that the trace cannot see is named in outputFileTracingIncludes.

// nextStandaloneUnreadableRE matches the settings that move the standalone
// server somewhere the recipe would have to evaluate the config to find.
var nextStandaloneUnreadableRE = regexp.MustCompile(`(?:^|[\s{,])(?:distDir|outputFileTracingRoot)\s*:`)

// nextStandaloneResolution is a standalone app's server: the server.js
// next build writes, under the member's own path when the package is a
// workspace member, since Next.js traces from the workspace root its
// lockfile marks. The server binds HOSTNAME (planNodeServing sets it) and
// the PORT the runtime injects.
func nextStandaloneResolution(manifest nodeManifest, files nodeRootFiles, config nodeConfigText, runner string) nodeFrameworkResolution {
	if nextStandaloneUnreadableRE.MatchString(config.text) {
		resolution := server(nodeExecRunner(runner)+" next start", 3000, "")
		resolution.note(config.name, "output: 'standalone', with a distDir or outputFileTracingRoot the recipe does not evaluate; next start serves the build")
		return resolution
	}
	entry := nextStandaloneEntry(files.member)
	resolution := server("node "+entry, 3000, entry)
	// The project's start script wins when it is more than next start or
	// the standalone server itself: it may run something first.
	if script := strings.TrimSpace(manifest.Scripts["start"]); script == "" || nextStartScriptRE.MatchString(script) ||
		strings.TrimPrefix(strings.TrimPrefix(script, "node "), "./") == entry {
		resolution.StartScripts = nil
	}
	resolution.note(config.name, "output: 'standalone' writes a self-contained server; it starts with node "+entry+" and its image carries only what that server traces")
	resolution.Findings = append(resolution.Findings, nodeFinding("next_standalone_start", PreflightPass,
		"next.config builds a standalone server", config.name+" sets output: 'standalone'",
		boundedFindingText("next build writes "+entry+" with only the files the server needs. A start command that runs it, or next start alone, ships an image of that folder alone, several times smaller than one that runs anything else over the whole application and its node_modules."),
		"Set the start command to `node "+entry+"`.", "configuration.build.startCommand"))
	return resolution
}

// nextStartScriptRE is a start script that only runs next start.
var nextStartScriptRE = regexp.MustCompile(`^next start(?:\s+(?:-p|--port|-H|--hostname)\s+\S+)*$`)

// nextStandaloneKind is how a Next.js server can be built standalone
// (nodeFrameworkDefaults.Standalone): "configured" when next.config sets
// output: 'standalone' where the recipe finds its server, "adapter" when it
// sets no output and the recipe's adapter can (Next.js 16.4 or later, a
// next.config that names no adapterPath of its own, and no distDir or
// outputFileTracingRoot that would move the server), "" otherwise.
func nextStandaloneKind(mode string, manifest nodeManifest, config nodeConfigText, configured bool) string {
	if configured && nextStandaloneUnreadableRE.MatchString(config.text) {
		return ""
	}
	switch mode {
	case "standalone":
		return "configured"
	case "":
		if nextAdapterRelease(manifest.version("next")) && (!configured || !nextAdapterConfigRE.MatchString(config.text)) {
			return "adapter"
		}
	}
	return ""
}

// nextAdapterConfigRE matches a next.config that names its own adapter.
var nextAdapterConfigRE = regexp.MustCompile(`\badapterPath\b`)

// nextStartCommandRE is a command that is next start itself, through its
// bin or a runner, with only the port and hostname options the standalone
// server reads from PORT and HOSTNAME instead. NODE_ENV=production is the
// one value it may set, which the image sets anyway.
var nextStartCommandRE = regexp.MustCompile(`^(?:NODE_ENV=production\s+)?` +
	`(?:npx\s+|bunx\s+|bun\s+x\s+|pnpm\s+exec\s+|yarn\s+exec\s+|npm\s+exec\s+(?:--\s+)?|pnpm\s+|yarn\s+)?` +
	`next\s+start(?:\s+(?:-p|--port|-H|--hostname)(?:\s+|=)[^\s;&|<>()]+)*$`)

// nextStartRunsScriptRE runs one of the package's scripts by name, with nothing
// after it: `npm start` and `bun start` too.
var nextStartRunsScriptRE = regexp.MustCompile(`^(?:npm\s+run(?:-script)?|pnpm(?:\s+run)?|yarn(?:\s+run)?|bun\s+run)\s+([A-Za-z0-9:_.-]+)$|^(?:npm|bun)\s+(start)$`)

// nextStartIsPlain reports whether a start command runs next start and
// nothing else: next start itself, or a script of the package's that is,
// followed a few scripts deep, with no pre or post script, which npm, Yarn 1
// and Bun run around it. Anything else (a migration first, a server of the
// project's own, NODE_OPTIONS) keeps next start over the whole application.
func nextStartIsPlain(scripts map[string]string, command string) bool {
	command = strings.TrimSpace(command)
	for range 4 {
		if nextStartCommandRE.MatchString(command) {
			return true
		}
		match := nextStartRunsScriptRE.FindStringSubmatch(command)
		if match == nil {
			return false
		}
		name := match[1] + match[2]
		script, ok := scripts[name]
		_, pre := scripts["pre"+name]
		_, post := scripts["post"+name]
		if !ok || pre || post {
			return false
		}
		command = strings.TrimSpace(script)
	}
	return false
}

// nextBuildReached reports whether the build command runs next build in its
// own shell, directly or through package scripts, so the adapter's
// variable reaches it. A task runner (Turborepo filters the environment,
// Nx runs its own executor) may not pass it on, and a build that then wrote
// no standalone server would fail its entry check.
func nextBuildReached(scripts map[string]string, build string) bool {
	if strings.TrimSpace(build) == "" {
		return false
	}
	for _, segment := range nodeReachedSegments(scripts, []string{build}, false) {
		if words := nodeProgramWords(segment); len(words) > 1 && path.Base(words[0]) == "next" && words[1] == "build" {
			return true
		}
	}
	return false
}

// nextStandaloneEntry is the standalone server's path in the package: under
// the member's own path when the package is a workspace member, since
// Next.js traces from the workspace root its lockfile marks.
func nextStandaloneEntry(member string) string {
	if member != "" && nodeMemberPathRE.MatchString(member) && safeRelativePath(member) {
		return ".next/standalone/" + member + "/server.js"
	}
	return ".next/standalone/server.js"
}

// nodeStandaloneCopy is the runtime stage's copy of a standalone server, or
// nil when the start command does more than run it with node: a command or a
// package script that runs anything else may need the rest of /app.
// workdir is the package's directory in the image. The traced node_modules
// are layers of their own, as nodeModulesCopy's are, so a commit that
// changes no package they hold leaves them as they were.
func nodeStandaloneCopy(start, workdir string) []string {
	fields := strings.Fields(start)
	if len(fields) != 2 || fields[0] != "node" {
		return nil
	}
	entry := strings.TrimPrefix(fields[1], "./")
	if !strings.HasPrefix(entry, ".next/standalone/") || !strings.HasSuffix(entry, "/server.js") ||
		!safeRelativePath(entry) || !nodeMemberPathRE.MatchString(entry) {
		return nil
	}
	root := workdir + "/.next/standalone"
	lines := []string{"COPY --from=build " + root + "/node_module[s] " + root + "/node_modules/"}
	exclude := "--exclude=node_modules"
	if member := strings.TrimSuffix(strings.TrimPrefix(entry, ".next/standalone/"), "server.js"); member != "" {
		member = strings.TrimSuffix(member, "/")
		lines = append(lines, "COPY --from=build "+root+"/"+member+"/node_module[s] "+root+"/"+member+"/node_modules/")
		exclude += " --exclude=" + member + "/node_modules"
	}
	return append(lines, "COPY --from=build "+exclude+" "+root+" "+root)
}
