package deploy

import (
	"path"
	"slices"
	"strings"
)

// What the Node recipe renders around a framework's build for the commands
// the plan runs: the entry the build must write, the steps after the build
// that its server needs, the runtime environment, and the fallback page of a
// static site, which the static server (build_static_serving.go) tries
// first. It is decided with the plan's own start command, so an operator's
// start command gets the same treatment as a detected one.

// nodeServing is what the recipe adds for the configured commands.
type nodeServing struct {
	// entry is the file the build must have written, checked after it.
	entry string
	// afterBuild are RUN lines after the build command; runtimeEnv are ENV
	// lines of the server's runtime stage.
	afterBuild []string
	runtimeEnv []string
	// page is the fallback page the framework writes into its static output
	// when it is not index.html.
	page  string
	notes []nodeFrameworkNote
	// start is the command the image runs in place of the plan's own, and
	// adapter says the build names the recipe's adapter to get it: a
	// Next.js server whose start command is next start alone runs its
	// standalone server instead (frameworks_next_standalone.go).
	start   string
	adapter bool
	// startTools are what the start command runs from node_modules, kept
	// when the image leaves out development dependencies
	// (build_node_prune.go).
	startTools []string
	// keptTasks are the commands of the release tasks that run in the
	// image, its own environment's and those of the environments it can be
	// promoted into, every tool of which startTools holds under its cap:
	// what the image's record says it was built for (promotion_fit.go).
	keptTasks []string
}

// planNodeServing decides nodeServing for a plan. A static output's fallback
// page is the framework's only when the plan serves the framework's own
// output directory, since another directory may not hold it; a server's
// entry is checked when the start command, or a package script it runs,
// runs it.
func planNodeServing(manifest nodeManifest, files nodeRootFiles, framework nodeRecipeFramework, config BuildPlanConfig) nodeServing {
	serving := nodeServing{}
	resolution := framework.resolution
	if output := strings.TrimSpace(config.OutputDirectory); output != "" {
		if framework.name != "" && path.Clean(output) == path.Clean(resolution.Output) {
			serving.page = resolution.Fallback
		}
		return serving
	}
	start := strings.TrimSpace(config.StartCommand)
	standalone := nodeStandaloneServer(manifest.Scripts, start)
	// next start alone serves what a standalone server serves, so a server
	// that can be built standalone runs that server instead; the adapter
	// is left out when a build value of the project's own names one.
	kind := resolution.Standalone
	imageTasks := imageReleaseTasks(config.ReleaseTasks)
	for _, task := range config.promotedTasks {
		if task = strings.TrimSpace(task); task != "" && !slices.Contains(imageTasks, task) {
			imageTasks = append(imageTasks, task)
		}
	}
	if standalone == "" && framework.name == "nextjs" && nextStartIsPlain(manifest.Scripts, start) &&
		nextBuildReached(manifest.Scripts, config.BuildCommand) &&
		(kind == "configured" || (kind == "adapter" && !buildValueNamed(config.Secrets, nextAdapterEnv))) {
		switch {
		case len(imageTasks) > 0:
			// A release task runs in this image with the whole
			// application: its migration tool, schema and files. The
			// standalone folder has none of them.
			serving.notes = append(serving.notes, nodeFrameworkNote{file: "package.json",
				reason: "next start serves the whole application, since a release task runs in its image"})
		case config.appMount != "":
			// The standalone server changes its working directory to
			// .next/standalone, so a relative path into a volume mounted
			// inside the application would read and write beside it, and
			// what it wrote would go with the container.
			where := ""
			if config.appMountPromoted {
				where = " where the image is promoted"
			}
			serving.notes = append(serving.notes, nodeFrameworkNote{file: "package.json",
				reason: "next start serves the whole application, since a volume is mounted at " + config.appMount + " inside it" + where})
		default:
			standalone = nextStandaloneEntry(files.member)
			serving.start = "node " + standalone
			serving.adapter = kind == "adapter"
		}
	}
	// The tools the start command and the release tasks run in the image
	// stay in it when its development dependencies are left out.
	serving.startTools = nodeStartTools(manifest.Scripts, start, files)
	for _, task := range imageTasks {
		kept := true
		for _, tool := range nodeStartTools(manifest.Scripts, task, files) {
			if slices.Contains(serving.startTools, tool) {
				continue
			}
			if len(serving.startTools) >= nodeStartToolsKept {
				kept = false
				continue
			}
			serving.startTools = append(serving.startTools, tool)
		}
		if kept {
			serving.keptTasks = append(serving.keptTasks, task)
		}
	}
	if standalone != "" {
		// next build writes the standalone server without the static assets
		// and public files it serves; Next.js's own Docker example copies
		// them in, and the server binds HOSTNAME, which in a container is
		// the container's own name.
		directory := path.Dir(standalone)
		serving.entry = standalone
		serving.afterBuild = append(serving.afterBuild,
			"mkdir -p "+directory+"/.next && cp -r .next/static "+directory+"/.next/ && if [ -d public ]; then cp -r public "+directory+"/; fi")
		serving.runtimeEnv = append(serving.runtimeEnv, "HOSTNAME=0.0.0.0")
		reason := "the start command runs " + standalone + "; the build copies .next/static and public beside it"
		if serving.start != "" {
			reason = "the start command is next start alone, so the image runs " + standalone + ", the standalone server next build writes, with .next/static and public copied beside it"
		}
		serving.notes = append(serving.notes, nodeFrameworkNote{file: "package.json", reason: reason})
		return serving
	}
	if resolution.Entry != "" && (frameworkDefaultStart(start, resolution.Start) || nodeStartRunsEntry(manifest.Scripts, start, resolution.Entry)) {
		serving.entry = resolution.Entry
	}
	return serving
}

// imageReleaseTasks are the commands of the release tasks that run in a
// throwaway container of the release's own image (release_task_image.go).
func imageReleaseTasks(tasks []ReleaseTaskConfig) []string {
	commands := []string{}
	for _, task := range tasks {
		if task.Runner == ReleaseTaskRunnerImage && strings.TrimSpace(task.Command) != "" {
			if command := strings.TrimSpace(task.Command); !slices.Contains(commands, command) {
				commands = append(commands, command)
			}
		}
	}
	return commands
}

// runtimeAppMount is the first volume target at or under /app, where the
// recipe's application lives, or "".
func runtimeAppMount(mounts []RuntimeMount) string {
	for _, mount := range mounts {
		if target := path.Clean("/" + mount.Target); target == "/app" || strings.HasPrefix(target, "/app/") {
			return target
		}
	}
	return ""
}

// nodeStandaloneServer is the Next.js standalone server a start command, or
// a package script it runs, starts: `node .next/standalone/server.js`, or
// the member's server in a monorepo's standalone output.
func nodeStandaloneServer(scripts map[string]string, start string) string {
	if start == "" {
		return ""
	}
	for _, segment := range nodeReachedSegments(scripts, []string{start}, false) {
		for _, word := range nodeProgramWords(segment) {
			word = strings.TrimPrefix(word, "./")
			if strings.HasPrefix(word, ".next/standalone/") && strings.HasSuffix(word, "server.js") &&
				safeRelativePath(word) && nodeMemberPathRE.MatchString(word) {
				return path.Clean(word)
			}
		}
	}
	return ""
}

// nodeMeteorRefusal is why a Meteor application is not built by the recipe.
const nodeMeteorRefusal = "Meteor builds with its own toolchain (meteor build), which the JavaScript recipe does not install; deploy it with a Dockerfile"

// nodeForeignRunners are programs of another language's toolchain, which no
// stage of the Node image provides; a command that reaches one stops with
// "not found" after the install, so it is refused before the build.
var nodeForeignRunners = []string{
	"deno", "python", "python3", "pip", "pip3", "uv", "poetry", "php", "composer", "ruby", "bundle", "rails",
	"java", "mvn", "gradle", "go", "cargo", "dotnet",
}

// nodeForeignRunner is the first foreign program the build (with the
// install's lifecycle scripts) or the start command reaches, and the field
// that runs it; provided are the programs the stage has beside Node. python3
// is in the build stage when a native addon brings the compilers in, so only
// a start command that reaches it, or a build without them, is refused.
func nodeForeignRunner(facts nodeInstallFacts, build, start string, provided []string) (string, string) {
	compilers := slices.ContainsFunc(nodeNativeAddons, facts.present)
	for _, command := range []struct {
		text, field string
		lifecycle   bool
	}{{build, "configuration.build.buildCommand", true}, {start, "configuration.build.startCommand", false}} {
		tools := map[string]bool{}
		for _, segment := range nodeReachedSegments(facts.manifest.Scripts, []string{command.text}, command.lifecycle) {
			if words := nodeSegmentWords(segment); len(words) > 0 {
				tools[path.Base(words[0])] = true
			}
		}
		for _, runner := range nodeForeignRunners {
			if !tools[runner] || slices.Contains(provided, runner) ||
				(runner == "python3" && compilers && command.field == "configuration.build.buildCommand") {
				continue
			}
			return runner, command.field
		}
	}
	return "", ""
}
