package deploy

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

func validNodePackageManager(manager string) bool {
	switch manager {
	case "bun", "npm", "pnpm", "yarn":
		return true
	}
	return false
}

// nodeInstallSource is a package's install inputs, read from the checkout:
// the facts the plan decides from, and the directory the install runs in.
// context is the package's own directory dir, or the workspace root whose
// lockfile installs it; both are slash paths inside the checkout ("" is its
// top).
type nodeInstallSource struct {
	facts        nodeInstallFacts
	context, dir string
	// files are the framework files beside the package's own package.json,
	// and workspace says the package declares a workspace of its own.
	files     nodeRootFiles
	workspace bool
}

// member is the package's path under its install context, "" when the
// package installs on its own.
func (s nodeInstallSource) member() string { return s.facts.member }

// readNodeInstallSource reads the package at dir inside the checkout at
// boundary. Reads never leave the checkout: they go through an os.Root, and
// a symlink is never followed to a file.
func readNodeInstallSource(boundary, dir, arch string, budget *nodeReadBudget) (nodeInstallSource, error) {
	root, err := os.OpenRoot(boundary)
	if err != nil {
		return nodeInstallSource{}, err
	}
	defer root.Close()
	return readNodeInstallSourceIn(root, dir, arch, budget)
}

func readNodeInstallSourceIn(root *os.Root, dir, arch string, budget *nodeReadBudget) (nodeInstallSource, error) {
	files := nodeFiles{root: root, dir: dir, budget: budget}
	manifest, err := files.read("package.json", nodeManifestMax)
	if err != nil {
		return nodeInstallSource{}, fmt.Errorf("%w: Node recipe requires package.json", ErrUnsupportedBuilder)
	}
	source := nodeInstallSource{context: dir, dir: dir}
	member := ""
	if ancestor, ok := nodeWorkspaceRoot(nodeFiles{root: root, budget: budget}, dir); ok {
		source.context = ancestor
		member = strings.TrimPrefix(strings.TrimPrefix(dir, ancestor), "/")
	}
	var parsed nodeManifest
	parseNodeManifest(manifest, &parsed)
	source.files = readNodeRootFiles(nodeFiles{root: root, dir: dir, budget: budget.nodeConfigBudget()}, parsed)
	source.files.member = member
	source.workspace = member == "" && len(nodeWorkspacePatterns(files)) > 0
	source.facts = readNodeInstallFacts(nodeFiles{root: root, dir: source.context, budget: budget}, member, manifest, arch)
	return source, nil
}

func nodeHasLockfile(files nodeFiles) bool {
	for _, lock := range nodeLockfileNames {
		if files.exists(lock.path) {
			return true
		}
	}
	return false
}

// nodeWorkspaceRoot finds the workspace a package without a lockfile of its
// own belongs to: the nearest ancestor that holds a lockfile and whose
// package.json workspaces, or pnpm-workspace.yaml packages, include it. A
// pnpm-workspace.yaml of settings alone is not a workspace — pnpm 10 writes
// one in single-package repositories for its build policy.
func nodeWorkspaceRoot(checkout nodeFiles, dir string) (string, bool) {
	if dir == "" || nodeHasLockfile(checkout.sub(dir)) {
		return "", false
	}
	for parent := path.Dir(dir); ; parent = path.Dir(parent) {
		if parent == "." {
			parent = ""
		}
		candidate := checkout.sub(parent)
		member := strings.TrimPrefix(strings.TrimPrefix(dir, parent), "/")
		if nodeHasLockfile(candidate) && nodeWorkspaceIncludes(nodeWorkspacePatterns(candidate), member) {
			return parent, true
		}
		if parent == "" {
			return "", false
		}
	}
}

func nodeWorkspacePatterns(files nodeFiles) []string {
	patterns := []string{}
	if content, err := files.read("package.json", nodeManifestMax); err == nil {
		var manifest struct {
			Workspaces json.RawMessage `json:"workspaces"`
		}
		if json.Unmarshal(content, &manifest) == nil && len(manifest.Workspaces) > 0 {
			var list []string
			var nested struct {
				Packages []string `json:"packages"`
			}
			if json.Unmarshal(manifest.Workspaces, &list) == nil {
				patterns = append(patterns, list...)
			} else if json.Unmarshal(manifest.Workspaces, &nested) == nil {
				patterns = append(patterns, nested.Packages...)
			}
		}
	}
	if content, err := files.read("pnpm-workspace.yaml", nodeConfigMaxBytes); err == nil {
		var workspace struct {
			Packages []string `yaml:"packages"`
		}
		if yaml.Unmarshal(content, &workspace) == nil {
			patterns = append(patterns, workspace.Packages...)
		}
	}
	return patterns
}

// nodeWorkspaceManifestLimit bounds how many workspace members' manifests an
// install's inputs name.
const nodeWorkspaceManifestLimit = 256

// nodeWorkspaceManifests lists the package.json of every member the
// workspace at files declares, by path under it, leaving out the one at
// except. A frozen install at the workspace root reads each of them —
// npm ci and pnpm install compare every importer the lockfile records with
// its package.json — so each is an input of the install, whichever member
// is being built. Globs are expanded over directories only (never
// node_modules or a hidden one), at most four levels below a `**`.
func nodeWorkspaceManifests(files nodeFiles, except string) []string {
	patterns := nodeWorkspacePatterns(files)
	if len(patterns) == 0 {
		return nil
	}
	found := map[string]bool{}
	var expand func(dir string, segments []string, depth int)
	expand = func(dir string, segments []string, depth int) {
		if len(found) >= nodeWorkspaceManifestLimit || depth > 8 {
			return
		}
		if len(segments) == 0 {
			if dir != "" && dir != except && files.exists(path.Join(dir, "package.json")) && nodeWorkspaceIncludes(patterns, dir) {
				found[dir] = true
			}
			return
		}
		segment := segments[0]
		if segment == "**" {
			expand(dir, segments[1:], depth+1)
			if depth < 4 {
				for _, child := range files.directories(dir) {
					expand(path.Join(dir, child), segments, depth+1)
				}
			}
			return
		}
		if !strings.ContainsAny(segment, "*?[") {
			if files.dirExists(path.Join(dir, segment)) {
				expand(path.Join(dir, segment), segments[1:], depth+1)
			}
			return
		}
		for _, child := range files.directories(dir) {
			if matched, err := path.Match(segment, child); err == nil && matched {
				expand(path.Join(dir, child), segments[1:], depth+1)
			}
		}
	}
	for _, pattern := range patterns {
		if strings.HasPrefix(pattern, "!") {
			continue
		}
		pattern = strings.TrimSuffix(strings.TrimPrefix(pattern, "./"), "/")
		if pattern == "" || !safeRelativePath(strings.NewReplacer("*", "x", "?", "x", "[", "x", "]", "x").Replace(pattern)) {
			continue
		}
		expand("", strings.Split(pattern, "/"), 0)
	}
	manifests := make([]string, 0, len(found))
	for dir := range found {
		manifests = append(manifests, path.Join(dir, "package.json"))
	}
	sort.Strings(manifests)
	return manifests
}

// nodeWorkspaceIncludes matches a member path against workspace globs the
// way npm, Yarn, pnpm and Bun do for the common forms: `*` within a
// segment, `**` across segments, and `!` exclusions.
func nodeWorkspaceIncludes(patterns []string, member string) bool {
	included := false
	for _, pattern := range patterns {
		exclude := strings.HasPrefix(pattern, "!")
		pattern = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(pattern, "!"), "./"), "/")
		if nodeGlobMatch(strings.Split(pattern, "/"), strings.Split(member, "/")) {
			included = !exclude
		}
	}
	return included
}

func nodeGlobMatch(pattern, segments []string) bool {
	if len(pattern) == 0 {
		return len(segments) == 0
	}
	if pattern[0] == "**" {
		for index := 0; index <= len(segments); index++ {
			if nodeGlobMatch(pattern[1:], segments[index:]) {
				return true
			}
		}
		return false
	}
	if len(segments) == 0 {
		return false
	}
	if matched, err := path.Match(pattern[0], segments[0]); err != nil || !matched {
		return false
	}
	return nodeGlobMatch(pattern[1:], segments[1:])
}

// nodeTargetArch names the architecture a platform's native npm packages
// are published for: x64 or arm64, from the build's target platform or,
// without one, this host.
func nodeTargetArch(platform string) string {
	arch := runtime.GOARCH
	if _, platformArch, found := strings.Cut(strings.ToLower(platform), "/"); found {
		arch, _, _ = strings.Cut(platformArch, "/")
	}
	switch arch {
	case "amd64":
		return "x64"
	case "arm64":
		return "arm64"
	}
	return arch
}

// Package manifests are inert input. Detection and preparation never evaluate
// a repository's JavaScript configuration on the dashboard host.

// nodeRecipeFramework is what the recipe knows about a matched framework at
// build time: its catalogue name and the defaults its production build has,
// re-read from the manifest so the generated Dockerfile can check the build
// produced the server entry and give that server the environment it needs,
// and serving, what the recipe adds for the plan's own commands.
type nodeRecipeFramework struct {
	name       string
	label      string
	resolution nodeFrameworkResolution
	serving    nodeServing
}

func validateNodeRecipeContent(content []byte, files nodeRootFiles, config BuildPlanConfig) (nodeRecipeFramework, error) {
	var manifest nodeManifest
	if !parseNodeManifest(content, &manifest) {
		return nodeRecipeFramework{}, fmt.Errorf("%w: package.json is malformed", ErrUnsupportedBuilder)
	}
	if files.has(".meteor/release") {
		return nodeRecipeFramework{}, fmt.Errorf("%w: %s", ErrUnsupportedBuilder, nodeMeteorRefusal)
	}
	runner := config.PackageManager
	if runner == "" {
		runner = "npm"
	}
	result := nodeRecipeFramework{}
	framework, _, _ := resolveNodeFramework(manifest, files, config.StartCommand)
	if framework != nil {
		result = nodeRecipeFramework{name: framework.Name, label: framework.Label, resolution: framework.resolve(manifest, files, runner)}
	}
	// The type check beside the build starts from the source, so it is the
	// check next build would make only when nothing runs before next build
	// that could write a file the source imports.
	if result.resolution.TypeCheckBeside && !nextBuildIsPlain(manifest.Scripts, config.BuildCommand) {
		result.resolution.TypeCheckBeside = false
	}
	result.serving = planNodeServing(manifest, files, result, config)
	if result.name != "sveltekit" {
		return result, nil
	}
	resolution := result.resolution
	if resolution.Output == "" && resolution.Start == "" {
		return nodeRecipeFramework{}, fmt.Errorf("%w: SvelteKit requires one of adapter-node or adapter-static; configure one supported adapter or use a Dockerfile", ErrUnsupportedBuilder)
	}
	if strings.TrimSpace(config.BuildCommand) == "" {
		return nodeRecipeFramework{}, fmt.Errorf("%w: SvelteKit needs a build command", ErrUnsupportedBuilder)
	}
	if resolution.Output != "" {
		if strings.TrimSpace(config.OutputDirectory) == "" {
			return nodeRecipeFramework{}, fmt.Errorf("%w: SvelteKit adapter-static needs its generated output directory (normally build)", ErrUnsupportedBuilder)
		}
		return result, nil
	}
	if config.OutputDirectory != "" {
		return nodeRecipeFramework{}, fmt.Errorf("%w: SvelteKit adapter-node produces a server; clear static output and set a server start command", ErrUnsupportedBuilder)
	}
	return result, nil
}

// checkoutPath is root's slash path inside the checkout at boundary.
func checkoutPath(boundary, root string) string {
	rel, err := filepath.Rel(boundary, root)
	if err != nil || rel == "." {
		return ""
	}
	return filepath.ToSlash(rel)
}

// settleBunImage keeps a declared Bun release only when its image exists:
// oven/bun publishes an alpine and a slim image for almost every 1.x
// release, and one that is missing falls back to the newest 1.x image with a
// logged note instead of failing the build on a registry lookup.
func (b *ArtifactBuilder) settleBunImage(ctx context.Context, plan *nodeInstallPlan) {
	fallback := bunImage("", plan.family)
	if plan.bun == "" || plan.bun == fallback {
		return
	}
	if _, err := b.resolveBase(ctx, plan.bun); err == nil {
		return
	}
	plan.notes = append(plan.notes, "the declared Bun release has no "+plan.bun+" image; installing with "+fallback)
	plan.bun = fallback
	if plan.manager == "bun" {
		plan.toolchain = "bun 1 (the newest 1.x image; the declared release has no image)"
	}
}

// installInputs are the files the install reads from the build context, by
// their path in it: the manifests — the package's, the workspace root's and
// every other member's — the lockfile it installs from, and the
// configuration its manager reads.
func (s nodeInstallSource) installInputs(plan nodeInstallPlan) []string {
	lockfiles := []string{}
	if plan.lockfile != "" {
		lockfiles = append(lockfiles, plan.lockfile)
	}
	return s.inputsWith(lockfiles)
}

// detectedInstallInputs are installInputs before a manager is chosen, with
// every lockfile the install could read.
func (s nodeInstallSource) detectedInstallInputs() []string {
	lockfiles := []string{}
	for _, reading := range s.facts.readings {
		lockfiles = append(lockfiles, reading.Path)
	}
	return s.inputsWith(lockfiles)
}

func (s nodeInstallSource) inputsWith(lockfiles []string) []string {
	return s.facts.inputsWith(lockfiles)
}

func (f nodeInstallFacts) inputsWith(lockfiles []string) []string {
	inputs := []string{"package.json"}
	if f.member != "" {
		inputs = append(inputs, path.Join(f.member, "package.json"))
	}
	inputs = append(inputs, lockfiles...)
	inputs = append(inputs, f.inputs...)
	return append(inputs, f.workspaceManifests...)
}

// nodeImageLayout is what a Node server's runtime stage holds: the serving
// the image runs, its command, the standalone copy when it runs Next.js's
// standalone server, and whether its node_modules leave development
// dependencies out.
type nodeImageLayout struct {
	serving    nodeServing
	start      string
	standalone []string
	prune      bool
}

// planNodeImageLayout decides nodeImageLayout once, for the Dockerfile and
// for what the prepared build records of it (nodeImageFactsOf).
func planNodeImageLayout(recipe selectedRecipe, config BuildPlanConfig) nodeImageLayout {
	plan := recipe.nodeInstall
	workdir := "/app"
	if recipe.member != "" {
		workdir = "/app/" + recipe.member
	}
	serving := recipe.node.serving
	if serving.start != "" && (plan.yarnPnP || len(plan.image.runtimeRuns) > 0) {
		// Next.js cannot trace a Plug'n'Play install into a standalone
		// server, and the plan's runtime steps run over the whole
		// application, so the plan's own next start serves and the build
		// writes no standalone server.
		serving = nodeServing{startTools: serving.startTools, imageTasks: serving.imageTasks}
	}
	// The image runs the standalone server in place of a start command that
	// is next start alone (frameworks_next_standalone.go).
	start := config.StartCommand
	if serving.start != "" {
		start = serving.start
	}
	standalone := nodeStandaloneCopy(start, workdir)
	if len(plan.image.runtimeRuns) > 0 {
		standalone, start = nil, config.StartCommand
	}
	// Anything else ships the build's node_modules without what nothing the
	// server runs needs (build_node_prune.go).
	return nodeImageLayout{serving: serving, start: start, standalone: standalone, prune: standalone == nil && nodePrunes(plan)}
}

// renderNodeDockerfile renders the Node recipe: an optional toolchain stage
// with the plan's pinned manager releases (and Bun beside Node), a build
// stage that installs as planned and runs the build command in the
// package's directory, then nginx for static output or the toolchain again
// for a server, so a start command that runs pnpm, yarn or bun finds the
// same release offline.
func renderNodeDockerfile(recipe selectedRecipe, config BuildPlanConfig, bases []ResolvedImage, installSecrets, buildSecrets string) ([]string, error) {
	plan := recipe.nodeInstall
	workdir, binPath := "/app", "/app/node_modules/.bin"
	if recipe.member != "" {
		workdir = "/app/" + recipe.member
		binPath = workdir + "/node_modules/.bin:" + binPath
	}
	defaults := recipe.node.resolution.nodeFrameworkDefaults
	command := strings.TrimSpace(config.BuildCommand)
	output := strings.TrimSpace(config.OutputDirectory)
	layout := planNodeImageLayout(recipe, config)
	serving, start, standalone, prune := layout.serving, layout.start, layout.standalone, layout.prune
	// A Next.js build gets its type check in a stage beside the compile
	// (build_node_typecheck.go): the install and the source go into a stage
	// both start from.
	typeCheck := config.typeCheckBeside && recipe.node.name == "nextjs" && defaults.TypeCheckBeside && command != "" && output == "" &&
		!buildValueNamed(config.Secrets, nextAdapterEnv)
	prebuild := "build"
	if typeCheck {
		prebuild = "source"
	}
	lines, base, err := nodeInstallStage(plan, bases[0], bases, "toolchain", prebuild, "", installSecrets, config.cache)
	if err != nil {
		return nil, err
	}
	if recipe.member != "" {
		lines = append(lines, "WORKDIR "+workdir)
	}
	lines = append(lines, "ENV PATH="+binPath+":$PATH")
	for _, run := range plan.image.buildRuns {
		lines = append(lines, "RUN "+run)
	}
	if plan.prisma.generate != "" {
		lines = append(lines, nodeRunWith(buildSecrets, plan.prisma.defaults, plan.prisma.generate))
	}
	// A framework's own steps before the build install packages (SvelteKit's
	// adapter-node), so they see what the install sees.
	for _, step := range defaults.BeforeBuild {
		lines = append(lines, nodeRunWith(installSecrets, nil, step))
	}
	if command != "" {
		plan.buildEnv.framework = defaults.BuildEnv
		mounts := buildSecrets
		if recipe.node.name == "nextjs" {
			mounts = nextBuildCaches(config.cache, workdir) + mounts
		}
		bound := boundToBuild(config.Secrets)
		if typeCheck {
			lines = append(lines, nextTypeCheckStage(plan, config.cache, buildSecrets, bound, prebuild)...)
		}
		if typeCheck || serving.adapter {
			// Only the build names the adapter: the type check stage never
			// has the file, and next typegen would fail to load it.
			lines = append(lines, nextAdapterLine(typeCheck, serving.adapter))
			plan.buildEnv.framework = append(slices.Clone(defaults.BuildEnv), nodeEnvDefault{nextAdapterEnv, nextAdapterPath})
		}
		lines = append(lines, plan.buildRun(mounts, command, bound))
	}
	if serving.entry != "" {
		// The start command runs the framework's entry, so a build that did
		// not write it is a wrong output path, and that is a build failure
		// with a name rather than a readiness timeout.
		label := orDefault(recipe.node.label, "The build")
		lines = append(lines, "RUN test -f "+workdir+"/"+serving.entry+" || (echo '"+label+" must produce "+serving.entry+"; configure its output and start command together' >&2; exit 1)")
	}
	for _, step := range serving.afterBuild {
		lines = append(lines, "RUN "+step)
	}
	if output != "" {
		static, err := resolveCatalogueImage(bases, recipeBaseCatalogue["static"][0])
		if err != nil {
			return nil, err
		}
		source := workdir + "/" + filepath.ToSlash(output) + "/"
		if output == "." {
			lines = append(lines, packageRootSiteLine)
			source = packageRootSite + "/"
		}
		return append(lines, recipe.serving.stage(static, "build", source)...), nil
	}
	if strings.TrimSpace(config.StartCommand) == "" {
		return nil, fmt.Errorf("%w: Node service recipe requires a start command", ErrUnsupportedBuilder)
	}
	modules := "build"
	if prune {
		modules = nodeModulesStage
		lines = append(lines, nodePruneLines(serving.startTools)...)
	}
	lines = append(lines, "FROM "+base)
	if packages := plan.image.runtimePackages; len(packages) > 0 {
		lines = append(lines, nodePackagesLine(plan.family, packages))
	}
	lines = append(lines, "WORKDIR "+workdir, "ENV NODE_ENV=production")
	if len(plan.corepack) > 0 {
		// The releases are installed; a start must never download one.
		lines = append(lines, "ENV COREPACK_ENABLE_NETWORK=0")
	}
	lines = append(lines, "ENV PATH="+binPath+":$PATH")
	for _, env := range append(append(append([]string(nil), plan.image.runtimeEnv...), nodeServerRuntimeEnv(recipe.node.name, defaults.Env)...), serving.runtimeEnv...) {
		lines = append(lines, "ENV "+env)
	}
	if prune && len(serving.startTools) > 0 {
		// The image scan files what these reach under the tools the start
		// command runs, not development tools shipped with the server.
		lines = append(lines, "LABEL "+nodeStartToolsLabel+"=\""+strings.Join(serving.startTools, " ")+"\"")
	}
	if standalone != nil {
		// The standalone server carries its own traced node_modules.
		lines = append(lines, standalone...)
	} else {
		lines = append(lines, nodeModulesCopy(recipe.member, modules)...)
	}
	if typeCheck {
		// The image waits for the type check, so a type error still fails
		// the build; what it copies is an empty file.
		lines = append(lines, "COPY --from=typecheck "+nextTypeCheckMarker+" "+nextTypeCheckMarker)
	}
	for _, run := range plan.image.runtimeRuns {
		lines = append(lines, "RUN "+run)
	}
	return append(lines, shellCMD(start)), nil
}

// nodeInstallStage renders what the Node recipe, a site generator's
// dependency stage (build_site.go) and the Python and Go recipes' asset
// stages share, so they cannot install differently: the toolchain stage
// when the plan needs one, then a stage that runs the planned install in
// /app/dir and copies the source — after the install's inputs and the
// install when the plan allows it (nodeInstallLines), before them
// otherwise. base is what a later stage starts from to have the same tools.
// The PHP recipe's asset stage runs the same plan's install on its vendor
// stage instead (phpAssetStage).
func nodeInstallStage(plan nodeInstallPlan, node ResolvedImage, bases []ResolvedImage, toolchainStage, stage, dir, installSecrets string, cache recipeCache) ([]string, string, error) {
	bun := ""
	if plan.bun != "" {
		image, err := resolveCatalogueImage(bases, plan.bun)
		if err != nil {
			return nil, "", err
		}
		bun = immutableImageReference(image)
	}
	lines := []string{}
	base := immutableImageReference(node)
	if toolchain := plan.toolchainLines(bun); len(toolchain) > 0 {
		lines = append(lines, "FROM "+base+" AS "+toolchainStage)
		lines = append(lines, toolchain...)
		base = toolchainStage
	}
	lines = append(lines, "FROM "+base+" AS "+stage)
	if packages := plan.image.buildPackages; len(packages) > 0 {
		lines = append(lines, nodePackagesLine(plan.family, packages))
	}
	for _, env := range plan.image.buildEnv {
		lines = append(lines, "ENV "+env)
	}
	lines = append(lines, "WORKDIR /app")
	return append(lines, nodeInstallLines(plan, dir, plan.installRun(cache, installSecrets))...), base, nil
}

// readNodeInstalls reads the install inputs of every package detection
// found, after the walk and under a budget of its own: comparing lockfiles
// is the install's evidence, never a reason to call a scan truncated. A
// Laravel or Symfony application's package.json is read in its own
// directory, since the PHP recipe's asset stage builds there.
func readNodeInstalls(checkout string, markers map[string]*detectedMarkers) {
	root, err := os.OpenRoot(checkout)
	if err != nil {
		return
	}
	defer root.Close()
	budget := newNodeReadBudget()
	arch := nodeTargetArch("")
	dirs := make([]string, 0, len(markers))
	for dir, marker := range markers {
		if len(marker.packageJSON) > 0 {
			dirs = append(dirs, dir)
		}
	}
	sort.Strings(dirs)
	for _, dir := range dirs {
		marker := markers[dir]
		slash := filepath.ToSlash(marker.root)
		var source nodeInstallSource
		if marker.phpOwnsAssets() || marker.pythonAssets {
			files := nodeFiles{root: root, dir: slash, budget: budget}
			source = nodeInstallSource{context: slash, dir: slash,
				facts: readNodeInstallFacts(files, "", marker.packageJSON, arch)}
		} else if source, err = readNodeInstallSourceIn(root, slash, arch, budget); err != nil {
			continue
		}
		marker.node = &source
	}
	// npm and Yarn 1 depend on a sibling with a plain range rather than
	// workspace:, so a member's workspace dependencies are known by name.
	members := map[string][]string{}
	for _, dir := range dirs {
		if source := markers[dir].node; source != nil && source.member() != "" && source.facts.manifest.Name != "" {
			members[source.context] = append(members[source.context], source.facts.manifest.Name)
		}
	}
	manifests := map[string]map[string]nodeInstallManifest{}
	for _, dir := range dirs {
		if source := markers[dir].node; source != nil && source.member() != "" && source.facts.manifest.Name != "" {
			if manifests[source.context] == nil {
				manifests[source.context] = map[string]nodeInstallManifest{}
			}
			manifests[source.context][source.facts.manifest.Name] = source.facts.manifest
		}
	}
	for _, dir := range dirs {
		if source := markers[dir].node; source != nil && source.member() != "" {
			for _, name := range members[source.context] {
				if name != source.facts.manifest.Name {
					source.facts.workspacePackages = append(source.facts.workspacePackages, name)
				}
			}
			source.facts.workspaceBuilds = nodeWorkspaceBuildOrder(source.facts.manifest, manifests[source.context])
		}
	}
}

// refreshNodeInstalls records each manager's commands again for a
// JavaScript candidate whose commands a pass after packageCandidate
// rewrote — a detaching start settled, a preview bound to every interface,
// a split repository's frontend build, a platform file's command — so
// choosing another manager moves those commands to its runner instead of
// swapping back to the first reading. The plans are made again because
// what a command runs decides what the image provides.
func refreshNodeInstalls(candidates []DetectedCandidate, markers map[string]*detectedMarkers) {
	for index := range candidates {
		candidate := &candidates[index]
		if candidate.Recipe != "node" || candidate.BuildMethod != BuildRecipe || len(candidate.NodeInstalls) == 0 {
			continue
		}
		marker := markers[filepath.FromSlash(candidate.Root)]
		if marker == nil || marker.node == nil {
			continue
		}
		runner := firstNonEmpty(candidate.PackageManager, "npm")
		recorded := slices.IndexFunc(candidate.NodeInstalls, func(install DetectedNodeInstall) bool { return install.Manager == runner })
		if recorded >= 0 && candidate.NodeInstalls[recorded].BuildCommand == candidate.BuildCommand &&
			candidate.NodeInstalls[recorded].StartCommand == candidate.StartCommand {
			continue
		}
		build, start := candidate.BuildCommand, candidate.StartCommand
		candidate.NodeInstalls = marker.node.facts.detectedInstalls(candidate.PackageManager, false, nil, func(manager string) (string, string) {
			return nodeRunnerFor(build, manager), nodeRunnerFor(start, manager)
		})
		var findings []PreflightFinding
		var devScripts map[string]string
		if candidate.NodeBuild != nil {
			findings, devScripts = candidate.NodeBuild.Findings, candidate.NodeBuild.DevScripts
		}
		candidate.NodeBuild = withNodeFrameworkFacts(detectedNodeBuild(marker.node.facts, candidate.Framework, build), findings, devScripts)
	}
}

// withInstallVariables adds the registry credentials a package manager's
// configuration names to the variables the source reads, marking a name
// both list as needed by the install.
func withInstallVariables(variables, install []DetectedVariable) []DetectedVariable {
	result := append([]DetectedVariable(nil), variables...)
	for _, variable := range install {
		index := slices.IndexFunc(result, func(existing DetectedVariable) bool { return existing.Name == variable.Name })
		if index < 0 {
			if len(result) < 64 {
				result = append(result, variable)
			}
			continue
		}
		result[index].Step, result[index].InstallRequired = variable.Step, variable.InstallRequired
		for _, source := range variable.Sources {
			if !slices.Contains(result[index].Sources, source) && len(result[index].Sources) < 8 {
				result[index].Sources = append(result[index].Sources, source)
			}
		}
	}
	return result
}
