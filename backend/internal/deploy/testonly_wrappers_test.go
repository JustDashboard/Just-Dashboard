package deploy

import "context"

// The wrappers here call production functions the way the tests read most
// plainly. Production reaches the functions they wrap by other paths, so
// they live with the tests rather than in the package.

// PreflightDraft is PreflightDraftWithSource without a source inspector.
func PreflightDraft(
	ctx context.Context,
	draft *Draft,
	observer PreflightObserver,
	advancedAllowed bool,
) (*PreflightResult, error) {
	return PreflightDraftWithSource(ctx, draft, observer, nil, advancedAllowed)
}

// renderRecipeDockerfile is renderGuardedRecipe without the guards it
// reports.
func renderRecipeDockerfile(recipe selectedRecipe, config BuildPlanConfig, bases []ResolvedImage) (string, error) {
	content, _, err := renderGuardedRecipe(recipe, config, bases)
	return content, err
}

// choosePythonRecipeVersion resolves the interpreter family for a build from
// an explicit setting, a .python-version, a runtime.txt and a pyproject.
func choosePythonRecipeVersion(explicit, versionFile, runtimeFile, pyproject string) (string, error) {
	inputs := pythonVersionInputs{explicit: explicit,
		declared: []pythonVersionDeclaration{{".python-version", ".python-version", versionFile}, {"runtime.txt", "runtime.txt", runtimeFile}}}
	inputs.constraint = pythonRequiresText(pyproject)
	choice, err := resolvePythonVersion(inputs)
	return choice.version, err
}

// vitepressBuild finds the script that runs `vitepress build` and the docs
// directory it names, since VitePress writes its site under that directory
// rather than under the package root.
func vitepressBuild(scripts map[string]string) (string, string) {
	return docsBuild(scripts, "vitepress build")
}

// nodeDevServer names the development server or file watcher a script body
// starts first, or "" when it starts neither.
func nodeDevServer(body string) string {
	for _, segment := range nodeCommandSegments(body) {
		if label := nodeDevServerSegment(segment); label != "" {
			return label
		}
	}
	return ""
}

// hasProcessFlags says the plan sets any of the five process flags.
func (c RuntimePlanConfig) hasProcessFlags() bool {
	return c.User != "" || c.ReadOnlyRootfs || len(c.Tmpfs) > 0 || len(c.Ulimits) > 0 ||
		len(c.Sysctls) > 0 || c.GPUs != nil
}
