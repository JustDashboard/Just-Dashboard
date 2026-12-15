package deploy

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
)

var (
	ErrUnsupportedBuilder = errors.New("unsupported deployment builder")
	ErrBuilderUnavailable = errors.New("deployment builder is unavailable")
	ErrArtifactMissing    = errors.New("deployment artifact is missing")
	ErrArtifactRetained   = errors.New("deployment artifact is retained")
	// ErrArtifactInUse is an image a container on this server uses, which
	// release retention never removes, whatever the policy says.
	ErrArtifactInUse = errors.New("a container on this server uses this image")
	// ErrArtifactNotOwned is an image under a name the dashboard did not
	// give it — a pulled Compose service, a tag someone else added — which
	// release retention leaves in place.
	ErrArtifactNotOwned = errors.New("the image is not named by a release tag the dashboard owns")
	// ErrArtifactUnguarded is a remover that cannot ask Docker which
	// containers use an image, so it removes none.
	ErrArtifactUnguarded = errors.New("the image remover cannot ask Docker which containers use the image")
)

const AutomaticRecipeVersion = "just-dashboard-recipes-v6"

// The catalogue is deliberately small and reviewed. Tags are never written
// into a release Dockerfile: the backend resolves each to a digest first.
// A Bun project builds and runs on the Node image with Bun's binary copied
// in: the Bun image's node is Bun itself, which silently made Bun the
// production runtime of every bun.lock project. The Node majors a
// repository can declare are node:<major> (Alpine) and node:<major>-glibc
// (Debian slim, for packages that ship only glibc binaries); a declared Bun
// release is copied from oven/bun:<release>-alpine or -slim the same way.
var recipeBaseCatalogue = map[string][]string{
	"node:npm":      {"node:22-alpine"},
	"node:pnpm":     {"node:22-alpine"},
	"node:yarn":     {"node:22-alpine"},
	"node:bun":      {"node:22-alpine", "oven/bun:1-alpine"},
	"node:20":       {"node:20-alpine"},
	"node:22":       {"node:22-alpine"},
	"node:24":       {"node:24-alpine"},
	"node:20-glibc": {"node:20-bookworm-slim"},
	"node:22-glibc": {"node:22-bookworm-slim"},
	"node:24-glibc": {"node:24-bookworm-slim"},
	"bun:glibc":     {"oven/bun:1-slim"},
	"go":            {"golang:1.27-alpine", "alpine:3.22"},
	"go:dynamic":    {"golang:1.27-alpine" + compiledDynamicAlpine, "alpine:" + compiledDynamicAlpine},
	"python":        {"python:3.13-slim-trixie"},
	"static":        {"nginx:1.29-alpine"},
	"rust":          {"rust:1-alpine", "alpine:3.22"},
	"rust:leptos":   {"rust:1-" + rustDebianRelease, "debian:" + rustDebianRelease + "-slim"},
	"rust:trunk":    {"rust:1-" + rustDebianRelease, "nginx:1.29-alpine"},
	"java:maven":    {"maven:3-eclipse-temurin-21", "eclipse-temurin:21-jre"},
	"java:gradle":   {"gradle:8-jdk21", "eclipse-temurin:21-jre"},
	"dotnet":        {"mcr.microsoft.com/dotnet/sdk:8.0", "mcr.microsoft.com/dotnet/aspnet:8.0"},
	"deno":          {"denoland/deno:alpine-2.9.7"},
	"deno:1":        {"denoland/deno:alpine-1.46.3"},
	"deno:2":        {"denoland/deno:alpine-2.9.7"},
	"php":           {"dunglas/frankenphp:1-php8.3-alpine"},
	"php:8.2":       {"dunglas/frankenphp:1-php8.2-alpine"},
	"php:8.3":       {"dunglas/frankenphp:1-php8.3-alpine"},
	"php:8.4":       {"dunglas/frankenphp:1-php8.4-alpine"},
	"php:8.5":       {"dunglas/frankenphp:1-php8.5-alpine"},
	"php:composer":  {"composer:2"},
	// The WordPress release a theme, plugin or wp-content repository is
	// served inside; only its files are copied, never its PHP.
	"php:wordpress": {"wordpress:6-php8.4-fpm-alpine"},
	// Site generators (build_site.go): each project's official image, the
	// reviewed release unless the site pins another; mdBook's release
	// archive is checked against its digest on Alpine; Jekyll builds on Ruby.
	"site:hugo":   {"ghcr.io/gohugoio/hugo:v" + hugoDefaultVersion},
	"site:zola":   {"ghcr.io/getzola/zola:v" + zolaDefaultVersion, "alpine:3.22", "debian:bookworm-slim"},
	"site:mdbook": {"alpine:3.22"},
	"site:jekyll": {"ruby:" + jekyllDefaultRuby + "-slim"},
	// The language recipes (detect_languages.go) name their release from
	// the project's own files; these are the reviewed defaults.
	"ruby":    {"ruby:3.4-slim"},
	"elixir":  {"elixir:1.19-otp-28-slim"},
	"scala":   {"sbtscala/scala-sbt:eclipse-temurin-21_1.x", "eclipse-temurin:21-jre"},
	"clojure": {"clojure:temurin-21-lein", "eclipse-temurin:21-jre"},
	"dart":    {"dart:3.13", "debian:trixie-slim"},
	"gleam":   {"ghcr.io/gleam-lang/gleam:v1.18.1-erlang-alpine"},
}

type ResolvedImage struct {
	Reference    string   `json:"reference"`
	Digest       string   `json:"digest"`
	ConfigDigest string   `json:"configDigest,omitempty"`
	OS           string   `json:"os,omitempty"`
	Architecture string   `json:"architecture,omitempty"`
	Platforms    []string `json:"platforms"`
	SizeBytes    int64    `json:"sizeBytes,omitempty"`
}

type BuildLog struct {
	Stream string
	Text   string
}

type BuildInvocation struct {
	ContextDir string
	Dockerfile string
	Tag        string
	Platform   string
	NoCache    bool
	Pull       bool
	Secrets    []BuildSecretValue
	// Target is the Dockerfile stage to build; BuildArgs reach buildx as
	// `--build-arg NAME` with the value only in its process environment.
	Target    string
	BuildArgs []BuildArgValue
	// Frontend builds Dockerfile — a Railpack plan — through a BuildKit
	// frontend image (build_railpack.go).
	Frontend *BuildFrontend
	// Builder is the networked builder the build runs on when it reaches a
	// database on its environment's network (build_database.go); empty is
	// the server's own builder.
	Builder string
}

// BuildFrontend is the BuildKit frontend a build goes through, pinned by
// digest, with the cache key and secrets hash it is handed.
type BuildFrontend struct {
	Image       string
	CacheKey    string
	SecretsHash string
}

type BuildArgValue struct {
	Name  string
	Value string
}

type BuildSecretValue struct {
	ID    string
	Step  string
	Value string
}

type BuildBackend interface {
	ResolveImage(context.Context, string, string) (ResolvedImage, error)
	BuildImage(context.Context, BuildInvocation, func(BuildLog) error) (ResolvedImage, error)
	PullImage(context.Context, string, string, func(BuildLog) error) (ResolvedImage, error)
	// TagImage names an image already on this server — by id or by tag — under
	// a release's own tag and reads it back, so a local image is held by the
	// release exactly as an image it built would be.
	TagImage(context.Context, string, string) (ResolvedImage, error)
	InspectImage(context.Context, string) (ResolvedImage, error)
	RemoveImage(context.Context, string) error
}

type PreparedBuild struct {
	Method        BuildMethod `json:"method"`
	Recipe        string      `json:"recipe,omitempty"`
	RecipeVersion string      `json:"recipeVersion,omitempty"`
	GoVersion     string      `json:"goVersion,omitempty"`
	PythonVersion string      `json:"pythonVersion,omitempty"`
	// NodeVersion is the Node major a JavaScript build (or a PHP recipe's
	// asset stage) ran on and what chose it: "22 (.nvmrc)".
	NodeVersion string `json:"nodeVersion,omitempty"`
	// Toolchain names the language release the other recipes built with,
	// for the build evidence: "rust 1.85", "java 21 (maven)", "dotnet 8.0",
	// and for Node the package manager release: "pnpm 10.34.5 (lockfileVersion 9.0)".
	Toolchain            string                   `json:"toolchain,omitempty"`
	Dockerfile           string                   `json:"dockerfile,omitempty"`
	DockerfileDigest     string                   `json:"dockerfileDigest,omitempty"`
	DockerfilePreview    string                   `json:"dockerfilePreview,omitempty"`
	BuildArgv            []string                 `json:"buildArgv"`
	BaseImages           []ResolvedImage          `json:"baseImages"`
	TargetPlatform       string                   `json:"targetPlatform,omitempty"`
	CachePolicy          string                   `json:"cachePolicy"`
	SecretIDs            []string                 `json:"secretIds"`
	SecretBindings       []BuildSecretConfig      `json:"secretBindings,omitempty"`
	SecretLayerGuarantee string                   `json:"secretLayerGuarantee"`
	ComposeServices      []PreparedComposeService `json:"composeServices,omitempty"`

	// Target and BuildArgNames are the stage and the build arguments (by
	// name) a custom Dockerfile build receives (build_dockerfile_args.go).
	Target        string   `json:"target,omitempty"`
	BuildArgNames []string `json:"buildArgNames,omitempty"`
	// BuildValueGuards are the arguments a recipe declares before each RUN
	// that mounts build values, which the build fills with a keyed digest
	// of those values so a changed value reruns the step (build_value_guard.go).
	BuildValueGuards []BuildValueGuard `json:"buildValueGuards,omitempty"`
	// Install is the Node dependency install exactly as it runs, and Notes
	// the decisions preparation made that the run log states: a non-frozen
	// install, a command moved to the resolved manager's runner.
	Install string   `json:"install,omitempty"`
	Notes   []string `json:"notes,omitempty"`
	// BuildCommand and StartCommand are set when preparation ran a plan's
	// command through the resolved manager's runner instead of the saved one.
	BuildCommand string `json:"buildCommand,omitempty"`
	StartCommand string `json:"startCommand,omitempty"`
	// ContextDirectory is set when the build context is wider than the
	// build root — a workspace member installs from its workspace root — as
	// that root's path in the source ("." for its top).
	ContextDirectory string `json:"contextDirectory,omitempty"`
	// WebConcurrency says the image's server takes its worker count from
	// WEB_CONCURRENCY, which the runtime sizes to the container.
	WebConcurrency bool `json:"webConcurrency,omitempty"`
	// NodeImage is what a Node recipe server's image leaves out, which an
	// environment it is promoted into must not need (promotion_fit.go).
	NodeImage *NodeImageFacts `json:"nodeImage,omitempty"`
	// Railpack is what Railpack decided for a Railpack build: the release,
	// the providers, packages and steps of its plan (build_railpack.go).
	Railpack *RailpackEvidence `json:"railpack,omitempty"`
}

type PreparedComposeService struct {
	Name             string   `json:"name"`
	BuildContext     string   `json:"buildContext"`
	Dockerfile       string   `json:"dockerfile"`
	DockerfileDigest string   `json:"dockerfileDigest"`
	BuildArgv        []string `json:"buildArgv"`
}

type BuildArtifactResult struct {
	Artifacts []ReleaseArtifactInput   `json:"artifacts"`
	Image     ResolvedImage            `json:"image"`
	Compose   *ResolvedComposeSnapshot `json:"compose,omitempty"`
	Prepared  PreparedBuild            `json:"prepared"`
}

type ResolvedComposeSnapshot struct {
	SourceDigest string                   `json:"sourceDigest"`
	Files        []string                 `json:"files"`
	Services     []ResolvedComposeService `json:"services"`
	// PrimaryService is the analysis's choice; a snapshot recorded before
	// there was one leaves it empty and keeps its first service.
	PrimaryService string `json:"primaryService,omitempty"`
}

type ResolvedComposeService struct {
	Plan         ComposeServicePlan `json:"plan"`
	Reference    string             `json:"reference"`
	Digest       string             `json:"digest"`
	ConfigDigest string             `json:"configDigest,omitempty"`
	Source       string             `json:"source"`
}

type ArtifactBuilder struct {
	backend BuildBackend
	// dryRun prepares without writing the generated Dockerfile, for preflight
	// to learn what the recipe would refuse from the same code that refuses it.
	dryRun bool
	// railpackValues are the plain RAILPACK_* build variables a Railpack
	// plan is configured with (railpackPlanValues), set for one preparation.
	railpackValues map[string]string
	// bases remembers the registry's answers for reviewed bases, shared by
	// every copy of the builder; baseNotes collects one preparation's notes
	// about them (build_base_resolution.go).
	bases     *baseResolutions
	baseNotes *[]string
	// composeParallelism bounds how many Compose services build at once;
	// 0 is the server's own figure (hostBuildParallelism).
	composeParallelism int
	// buildValueKey keys the build-value guards' digests (WithBuildValueKey).
	buildValueKey []byte
	// builderName is the networked builder one build runs on (withBuilder).
	builderName string
	// typeCheckBeside says whether this server can run a Next.js type check
	// beside the build; nil is the server's own reading (hostTypeCheckBeside).
	typeCheckBeside func() bool
}

// withBuilder is the builder running one build on a networked builder, so
// the build reaches the databases on its environment's network.
func (b *ArtifactBuilder) withBuilder(name string) *ArtifactBuilder {
	if b == nil {
		return nil
	}
	copied := *b
	copied.builderName = name
	return &copied
}

// withRailpackValues is the builder preparing one Railpack plan with the run's
// plain RAILPACK_* build variables.
func (b *ArtifactBuilder) withRailpackValues(values map[string]string) *ArtifactBuilder {
	if b == nil {
		return nil
	}
	copied := *b
	copied.railpackValues = values
	return &copied
}

func NewArtifactBuilder(backend BuildBackend) *ArtifactBuilder {
	return &ArtifactBuilder{backend: backend, bases: newBaseResolutions()}
}

// LocalImage reads an image this server holds, by id or tag, without pulling:
// a promotion must find the very image staging ran, or refuse.
func (b *ArtifactBuilder) LocalImage(ctx context.Context, reference string) (ResolvedImage, error) {
	if b == nil || b.backend == nil {
		return ResolvedImage{}, ErrBuilderUnavailable
	}
	return b.backend.InspectImage(ctx, reference)
}

func (b *ArtifactBuilder) Prepare(
	ctx context.Context,
	root string,
	config BuildPlanConfig,
	forceNoCache bool,
	tag string,
	buildVariableNames ...string,
) (PreparedBuild, error) {
	return b.PrepareWithin(ctx, root, root, config, forceNoCache, tag, buildVariableNames...)
}

// PrepareWithin prepares the build of root, a directory of the checkout at
// boundary. A Node workspace member installs from its workspace root, so the
// build context may widen to an ancestor of root, never beyond boundary;
// PreparedBuild.ContextDirectory then names it.
func (b *ArtifactBuilder) PrepareWithin(
	ctx context.Context,
	boundary, root string,
	config BuildPlanConfig,
	forceNoCache bool,
	tag string,
	buildVariableNames ...string,
) (PreparedBuild, error) {
	notes := []string{}
	prepared, err := b.withBaseNotes(&notes).prepareWithin(ctx, boundary, root, config, forceNoCache, tag, buildVariableNames...)
	if err == nil {
		// A base taken from the registry's last answer, with when.
		prepared.Notes = append(prepared.Notes, notes...)
	}
	return prepared, err
}

func (b *ArtifactBuilder) prepareWithin(
	ctx context.Context,
	boundary, root string,
	config BuildPlanConfig,
	forceNoCache bool,
	tag string,
	buildVariableNames ...string,
) (PreparedBuild, error) {
	bindings, err := recipeBuildBindings(config, buildVariableNames)
	if err != nil {
		return PreparedBuild{}, err
	}
	config.Secrets = bindings
	prepared := PreparedBuild{
		Method: config.Method, Recipe: config.Recipe, BuildArgv: []string{},
		BaseImages: []ResolvedImage{}, TargetPlatform: strings.ToLower(config.TargetPlatform),
		CachePolicy: "reuse", SecretIDs: []string{}, SecretLayerGuarantee: "not_applicable",
		SecretBindings: bindings,
	}
	if config.NoCache || forceNoCache {
		prepared.CachePolicy = "no_cache"
	}
	config.cache = newRecipeCache(tag, prepared.CachePolicy)
	config.typeCheckBeside = b.hostCanTypeCheckBeside()
	for _, secret := range config.Secrets {
		prepared.SecretIDs = append(prepared.SecretIDs, secret.Variable)
	}
	sort.Strings(prepared.SecretIDs)

	switch config.Method {
	case BuildRecipe:
		if b.backend == nil {
			return PreparedBuild{}, ErrBuilderUnavailable
		}
		recipe, err := selectRecipe(boundary, root, config)
		if err != nil {
			return PreparedBuild{}, err
		}
		if recipe.kind == "node" {
			if recipe.buildCommand != config.BuildCommand {
				prepared.BuildCommand = recipe.buildCommand
			}
			if recipe.startCommand != config.StartCommand {
				prepared.StartCommand = recipe.startCommand
			}
			config.BuildCommand, config.StartCommand = recipe.buildCommand, recipe.startCommand
		}
		prepared.Recipe = recipe.kind
		prepared.RecipeVersion = AutomaticRecipeVersion
		baseRefs := append([]string(nil), recipeBaseCatalogue[recipe.catalogueKey]...)
		if recipe.kind == "go" {
			prepared.GoVersion = recipe.goVersion
			if stage := recipe.goBuild.frontend; stage != nil {
				b.settleBunImage(ctx, &stage.plan)
				prepared.NodeVersion = stage.plan.node.label()
				prepared.Notes = append(prepared.Notes, stage.plan.installOrderNote())
			}
			baseRefs = goRecipeBases(recipe)
			prepared.Notes = append(prepared.Notes, goRecipeNotes(recipe)...)
		}
		if recipe.kind == "python" && strings.TrimSpace(config.OutputDirectory) != "" {
			// A site builds on the same interpreter image the recipe would
			// run an application on, then nginx serves what it wrote.
			prepared.PythonVersion = recipe.python.version.version
			prepared.Toolchain = pythonRecipeToolchain(recipe.python)
			prepared.Notes = append(append(prepared.Notes, pythonRecipeNotes(recipe.python)...), recipe.site.notes...)
			baseRefs = append(pythonRecipeBases(recipe.python), recipeBaseCatalogue["static"]...)
		} else if recipe.kind == "python" {
			if recipe.python.assets != nil {
				b.settleBunImage(ctx, recipe.python.assets)
				prepared.NodeVersion = recipe.python.assets.node.label()
				prepared.Install = recipe.python.assets.installLine()
				prepared.Notes = append(prepared.Notes, recipe.python.assets.installOrderNote())
			}
			prepared.PythonVersion = recipe.python.version.version
			prepared.Toolchain = pythonRecipeToolchain(recipe.python)
			prepared.WebConcurrency = recipe.python.webConcurrency
			prepared.Notes = append(prepared.Notes, pythonRecipeNotes(recipe.python)...)
			baseRefs = pythonRecipeBases(recipe.python)
		}
		switch recipe.kind {
		case "rust":
			prepared.Toolchain = "rust " + recipe.rust.version
			baseRefs = rustRecipeBases(recipe.rust)
			prepared.Notes = append(prepared.Notes, recipe.rust.notes...)
		case "java":
			prepared.Toolchain = javaToolchainLabel(recipe.java)
			prepared.Notes = append(prepared.Notes, javaRecipeNotes(recipe.java)...)
			baseRefs = javaRecipeBases(recipe.java)
		case "dotnet":
			prepared.Toolchain = dotnetToolchainLabel(recipe.dotnet)
			prepared.Notes = append(prepared.Notes, dotnetRecipeNotes(recipe.dotnet)...)
			baseRefs = dotnetRecipeBases(recipe.dotnet)
		case "deno":
			prepared.Notes = append(prepared.Notes, b.settleDenoImage(ctx, &recipe.deno)...)
			prepared.Toolchain = recipe.deno.toolchain()
			baseRefs = []string{recipe.deno.image}
			if strings.TrimSpace(config.OutputDirectory) != "" {
				baseRefs = append(baseRefs, recipeBaseCatalogue["static"]...)
			}
		case "site":
			b.settleSiteImage(ctx, &recipe.site)
			prepared.Toolchain = recipe.site.toolchain()
			prepared.Notes = append(prepared.Notes, recipe.site.notes...)
			if node := recipe.site.node; node != nil {
				b.settleBunImage(ctx, node)
				prepared.NodeVersion = node.node.label()
				prepared.Install = node.installLine()
				prepared.Notes = append(prepared.Notes, node.notes...)
				prepared.Notes = append(prepared.Notes, node.installOrderNote())
			}
			baseRefs = recipe.site.bases()
		case "php":
			prepared.Toolchain = "php " + recipe.php.version
			if recipe.php.assets != "" {
				b.settleBunImage(ctx, &recipe.php.node)
				prepared.Toolchain += " · assets: " + recipe.php.node.toolchain
				prepared.NodeVersion = recipe.php.node.node.label()
				prepared.Install = recipe.php.node.installLine()
				prepared.Notes = append(prepared.Notes, recipe.php.node.notes...)
			}
			baseRefs = phpRecipeBases(recipe.php)
		case "ruby", "elixir", "scala", "clojure", "dart", "gleam":
			baseRefs = b.prepareLanguageRecipe(ctx, &recipe, &prepared)
		case "node":
			b.settleBunImage(ctx, &recipe.nodeInstall)
			prepared.Toolchain = recipe.nodeInstall.toolchain
			prepared.NodeVersion = recipe.nodeInstall.node.label()
			prepared.Install = recipe.nodeInstall.installLine()
			prepared.Notes = append(prepared.Notes, recipe.nodeInstall.notes...)
			prepared.Notes = append(prepared.Notes, recipe.nodeInstall.installOrderNote())
			baseRefs = recipe.nodeInstall.baseImages(config.OutputDirectory != "")
			if strings.TrimSpace(config.OutputDirectory) == "" {
				prepared.NodeImage = nodeImageFactsOf(planNodeImageLayout(recipe, config))
			}
		}
		bases, err := b.resolveBases(ctx, baseRefs)
		if err != nil {
			if recipe.kind == "dotnet" {
				err = dotnetSDKPinUnavailable(recipe.dotnet, err)
			}
			return PreparedBuild{}, err
		}
		if err := requireBasePlatform(bases, prepared.TargetPlatform); err != nil {
			return PreparedBuild{}, err
		}
		prepared.BaseImages = bases
		content, guards, err := renderGuardedRecipe(recipe, config, bases)
		if err != nil {
			return PreparedBuild{}, err
		}
		prepared.BuildValueGuards = guards
		prepared.SecretLayerGuarantee = "buildkit_ephemeral_mount"
		contextRoot := root
		if recipe.contextDir != "" {
			contextRoot = filepath.Join(boundary, filepath.FromSlash(recipe.contextDir))
			prepared.ContextDirectory = recipe.contextDir
		}
		if err := b.writeGenerated(contextRoot, "Dockerfile", content); err != nil {
			return PreparedBuild{}, err
		}
		ignore, notes := recipeDockerignoreAt(contextRoot, recipe.kind, recipe.nodeInputs)
		if err := b.writeGenerated(contextRoot, "Dockerfile.dockerignore", ignore); err != nil {
			return PreparedBuild{}, err
		}
		prepared.Notes = append(prepared.Notes, notes...)
		prepared.Dockerfile = ".just-dashboard/Dockerfile"
		prepared.DockerfilePreview = content
		prepared.DockerfileDigest = digestText(content)
	case BuildStatic:
		if b.backend == nil {
			return PreparedBuild{}, ErrBuilderUnavailable
		}
		bases, err := b.resolveBases(ctx, recipeBaseCatalogue["static"])
		if err != nil {
			return PreparedBuild{}, err
		}
		prepared.BaseImages = bases
		content, err := renderStaticDockerfile(config, readStaticServing(boundary, root, config, "", ""), bases[0])
		if err != nil {
			return PreparedBuild{}, err
		}
		if err := b.writeGenerated(root, "Dockerfile", content); err != nil {
			return PreparedBuild{}, err
		}
		ignore, _ := recipeDockerignoreAt(root, "static", nil)
		if err := b.writeGenerated(root, "Dockerfile.dockerignore", ignore); err != nil {
			return PreparedBuild{}, err
		}
		prepared.Dockerfile = ".just-dashboard/Dockerfile"
		prepared.DockerfilePreview = content
		prepared.DockerfileDigest = digestText(content)
	case BuildDockerfile:
		dockerfile := config.Dockerfile
		if dockerfile == "" {
			dockerfile = "Dockerfile"
		}
		content, err := readContainedRegular(root, dockerfile, 2<<20)
		if err != nil {
			return PreparedBuild{}, fmt.Errorf("%w: Dockerfile: %v", ErrUnsupportedBuilder, err)
		}
		if err := validateCustomDockerfile(content); err != nil {
			return PreparedBuild{}, err
		}
		prepared.Target, prepared.BuildArgNames, err = dockerfileBuildInputs(content, config.Target, buildVariableNames)
		if err != nil {
			return PreparedBuild{}, err
		}
		prepared.Dockerfile = filepath.ToSlash(filepath.Clean(dockerfile))
		prepared.DockerfilePreview = string(content)
		prepared.DockerfileDigest = digestBytes(content)
		if len(config.Secrets) != 0 {
			return PreparedBuild{}, fmt.Errorf("%w: custom Dockerfiles cannot prove scoped secrets remain out of layers; use a reviewed recipe", ErrUnsupportedBuilder)
		}
	case BuildRailpack:
		if b.backend == nil {
			return PreparedBuild{}, ErrBuilderUnavailable
		}
		if err := b.prepareRailpack(ctx, root, config, &prepared, railpackSecretNames(bindings)); err != nil {
			return PreparedBuild{}, err
		}
	case BuildImage, BuildCompose, BuildNone, BuildLegacyCompose:
		return prepared, nil
	default:
		return PreparedBuild{}, ErrUnsupportedBuilder
	}

	prepared.BuildArgv = buildPreviewArgv(prepared, tag)
	return prepared, nil
}

func (b *ArtifactBuilder) Build(
	ctx context.Context,
	root, tag string,
	config BuildPlanConfig,
	prepared PreparedBuild,
	variables map[string]string,
	secret map[string]bool,
	registryAuth string,
	source SourceIdentity,
	compose *ComposeAnalysis,
	emit func(BuildLog) error,
) (BuildArtifactResult, error) {
	result := BuildArtifactResult{Prepared: prepared, Artifacts: []ReleaseArtifactInput{}}
	if emit == nil {
		emit = func(BuildLog) error { return nil }
	}
	redacted := buildLogRedactions(variables, secret)
	if (b == nil || b.backend == nil) && config.Method != BuildNone {
		return result, ErrBuilderUnavailable
	}
	switch config.Method {
	case BuildRecipe, BuildDockerfile, BuildStatic, BuildRailpack:
		bindings := prepared.SecretBindings
		if bindings == nil {
			bindings = config.Secrets
		}
		if config.Method == BuildRecipe || config.Method == BuildRailpack {
			expected, err := recipeBuildBindings(config, buildVariableNames(variables))
			if err != nil {
				return result, err
			}
			if !slices.Equal(expected, bindings) {
				return result, fmt.Errorf("%w: build variable bindings changed after preparation; prepare the build with its frozen variable names", ErrArtifactMissing)
			}
		}
		secrets := make([]BuildSecretValue, 0, len(bindings))
		for _, requested := range bindings {
			value, ok := variables[requested.Variable]
			if !ok {
				return result, fmt.Errorf("%w: build variable %s is unavailable", ErrArtifactMissing, requested.Variable)
			}
			secrets = append(secrets, BuildSecretValue{ID: requested.Variable, Step: requested.Step, Value: value})
		}
		buildArgs, err := dockerfileBuildArgValues(prepared.BuildArgNames, variables)
		if err != nil {
			return result, err
		}
		buildArgs = append(buildArgs, b.buildValueGuardArgs(prepared, secrets)...)
		image, err := b.backend.BuildImage(ctx, BuildInvocation{
			ContextDir: root, Dockerfile: prepared.Dockerfile, Tag: tag,
			Platform: prepared.TargetPlatform, NoCache: prepared.CachePolicy == "no_cache",
			Pull: buildPulls(prepared), Secrets: secrets, Target: prepared.Target, BuildArgs: buildArgs,
			Frontend: railpackFrontendFor(prepared, tag, secrets, b.valueKey()), Builder: b.builderName,
		}, redactBuildEmitter(redacted, emit))
		if err != nil {
			return result, err
		}
		if err := validateResolvedImage(image); err != nil {
			return result, err
		}
		result.Image = image
		result.Artifacts = append(result.Artifacts, imageArtifact(image, prepared))
		if config.Method == BuildStatic || (config.Method == BuildRecipe && config.OutputDirectory != "") {
			result.Artifacts = append(result.Artifacts, ReleaseArtifactInput{
				Kind: ArtifactStaticBundle, Reference: config.OutputDirectory,
				Digest:   prepared.DockerfileDigest,
				Metadata: mustJSON(map[string]any{"packagedInImage": image.Digest}),
			})
		}
	case BuildImage:
		if source.Digest == "" || source.Repository == "" {
			return result, fmt.Errorf("%w: image source has no immutable digest", ErrArtifactMissing)
		}
		var image ResolvedImage
		if source.Local {
			// Tagged by its id, so the release holds exactly the image
			// detection read even if its own tag has moved since.
			local, err := b.localImage(ctx, source.Digest, tag, emit)
			if err != nil {
				return result, err
			}
			image = local
		} else {
			exact := source.Repository + "@" + source.Digest
			pulled, err := b.backend.PullImage(ctx, exact, registryAuth, redactBuildEmitter(redacted, emit))
			if err != nil {
				return result, err
			}
			if pulled.Digest == "" {
				pulled.Digest = source.Digest
			}
			if err := validateResolvedImage(pulled); err != nil {
				return result, err
			}
			image = pulled
		}
		result.Image = image
		result.Artifacts = append(result.Artifacts, imageArtifact(image, prepared))
	case BuildCompose:
		if compose == nil {
			return result, fmt.Errorf("%w: Compose analysis is unavailable", ErrArtifactMissing)
		}
		primary, err := chosenComposePrimaryService(config, *compose)
		if err != nil {
			return result, err
		}
		resolved := &ResolvedComposeSnapshot{
			SourceDigest: compose.Digest, Files: append([]string(nil), compose.Files...),
			Services: []ResolvedComposeService{}, PrimaryService: primary,
		}
		// Each service is checked here, before anything builds, then built
		// or pulled with the others (compose_parallel.go); what each one
		// gives the release is kept by its place in the file.
		type composeOutcome struct {
			prepared *PreparedComposeService
			service  ResolvedComposeService
			artifact ReleaseArtifactInput
		}
		outcomes := make([]composeOutcome, len(compose.Services))
		jobs := make([]composeJob, 0, len(compose.Services))
		for index, service := range compose.Services {
			if service.BuildContext != "" {
				if strings.Contains(service.BuildContext, "$") || strings.Contains(service.BuildDockerfile, "$") {
					return result, fmt.Errorf("%w: Compose service %s uses a dynamic build path", ErrUnsupportedBuilder, service.Name)
				}
				// `build: .` is the most common Compose build of all, and "." is
				// the project root itself, not a subdirectory to contain.
				contextRelative := filepath.Clean(service.BuildContext)
				if contextRelative == "." {
					contextRelative = ""
				}
				contextRoot, err := containedSubdirectory(root, contextRelative)
				if err != nil {
					return result, fmt.Errorf("%w: Compose service %s build context: %v", ErrUnsupportedBuilder, service.Name, err)
				}
				dockerfile := service.BuildDockerfile
				if dockerfile == "" {
					dockerfile = "Dockerfile"
				}
				content, err := readContainedRegular(contextRoot, dockerfile, 2<<20)
				if err != nil {
					return result, fmt.Errorf("%w: Compose service %s Dockerfile: %v", ErrUnsupportedBuilder, service.Name, err)
				}
				if err := validateCustomDockerfile(content); err != nil {
					return result, fmt.Errorf("Compose service %s: %w", service.Name, err)
				}
				serviceTag := composeServiceImageTag(tag, service.Name)
				buildArgs, err := composeServiceBuildArgs(service, variables)
				if err != nil {
					return result, fmt.Errorf("%w: Compose service %s: %v", ErrUnsupportedBuilder, service.Name, err)
				}
				target, err := composeServiceTarget(service, variables)
				if err != nil {
					return result, fmt.Errorf("%w: Compose service %s: %v", ErrUnsupportedBuilder, service.Name, err)
				}
				servicePrepared := PreparedBuild{
					Method: BuildDockerfile, Dockerfile: dockerfile, DockerfileDigest: digestBytes(content),
					TargetPlatform: prepared.TargetPlatform, CachePolicy: prepared.CachePolicy, Target: target,
				}
				for _, arg := range buildArgs {
					servicePrepared.BuildArgNames = append(servicePrepared.BuildArgNames, arg.Name)
				}
				servicePrepared.BuildArgv = buildPreviewArgv(servicePrepared, serviceTag)
				invocation := BuildInvocation{
					ContextDir: contextRoot, Dockerfile: dockerfile, Tag: serviceTag,
					Platform: prepared.TargetPlatform, NoCache: prepared.CachePolicy == "no_cache", Pull: buildPulls(servicePrepared),
					Target: target, BuildArgs: buildArgs, Builder: b.builderName,
				}
				jobs = append(jobs, composeJob{service: service.Name, run: func(ctx context.Context, emit func(BuildLog) error) error {
					if err := emit(BuildLog{Stream: "status", Text: composeServiceBuildStatus + service.Name}); err != nil {
						return err
					}
					image, err := b.backend.BuildImage(ctx, invocation, redactBuildEmitter(redacted, emit))
					if err != nil {
						return &ComposeServiceError{Service: service.Name, Err: err}
					}
					if err := validateResolvedImage(image); err != nil {
						return err
					}
					outcomes[index] = composeOutcome{
						prepared: &PreparedComposeService{
							Name: service.Name, BuildContext: service.BuildContext, Dockerfile: dockerfile,
							DockerfileDigest: servicePrepared.DockerfileDigest, BuildArgv: servicePrepared.BuildArgv,
						},
						service:  composeResolvedService(service, image, "build"),
						artifact: composeImageArtifact(service.Name, image, servicePrepared, "build"),
					}
					return nil
				}})
				continue
			}
			if service.Image == "" || strings.Contains(service.Image, "${") {
				return result, fmt.Errorf("%w: Compose service %s has no immutable image or supported build", ErrUnsupportedBuilder, service.Name)
			}
			jobs = append(jobs, composeJob{service: service.Name, run: func(ctx context.Context, emit func(BuildLog) error) error {
				image, err := b.backend.ResolveImage(ctx, service.Image, registryAuth)
				if err != nil {
					// The same answer an image source gets: a service image no
					// registry has is the one this server built or was given.
					local, localErr := b.localImage(ctx, service.Image, composeServiceImageTag(tag, service.Name), emit)
					if localErr != nil {
						return fmt.Errorf("resolve Compose service %s image: %w", service.Name, err)
					}
					outcomes[index] = composeOutcome{
						service:  composeResolvedService(service, local, "local"),
						artifact: composeImageArtifact(service.Name, local, prepared, "local"),
					}
					return nil
				}
				if err := validateResolvedImage(image); err != nil {
					return err
				}
				pulled, err := b.backend.PullImage(ctx, image.Reference+"@"+image.Digest, registryAuth, redactBuildEmitter(redacted, emit))
				if err != nil {
					return fmt.Errorf("pull Compose service %s image: %w", service.Name, err)
				}
				if err := validateResolvedImage(pulled); err != nil || pulled.Digest != image.Digest {
					return fmt.Errorf("%w: Compose service %s pull did not preserve its resolved digest", ErrArtifactMissing, service.Name)
				}
				outcomes[index] = composeOutcome{
					service:  composeResolvedService(service, pulled, "pull"),
					artifact: composeImageArtifact(service.Name, pulled, prepared, "pull"),
				}
				return nil
			}})
		}
		limit := b.composeParallelism
		if limit <= 0 {
			limit = hostBuildParallelism()
		}
		errs, failed := runComposeJobs(ctx, jobs, limit, emit)
		if failed >= 0 {
			return result, errs[failed]
		}
		for _, err := range errs {
			if err != nil {
				// Every service stopped together: the run was cancelled.
				return result, err
			}
		}
		for _, outcome := range outcomes {
			if outcome.prepared != nil {
				result.Prepared.ComposeServices = append(result.Prepared.ComposeServices, *outcome.prepared)
			}
			resolved.Services = append(resolved.Services, outcome.service)
			result.Artifacts = append(result.Artifacts, outcome.artifact)
		}
		result.Compose = resolved
		metadata := mustJSON(resolved)
		result.Artifacts = append(result.Artifacts, ReleaseArtifactInput{
			Kind: ArtifactCompose, Reference: "compose", Digest: digestBytes(metadata), Metadata: metadata,
		})
	case BuildNone:
		return result, nil
	case BuildLegacyCompose:
		return result, fmt.Errorf("%w: legacy Compose runs use the compatibility executor", ErrUnsupportedBuilder)
	default:
		return result, ErrUnsupportedBuilder
	}
	return result, nil
}

type selectedRecipe struct {
	kind, catalogueKey, lockfile string
	mainPackage                  string
	node                         nodeRecipeFramework
	goVersion                    string
	python                       pythonRecipe
	rust                         rustRecipe
	java                         javaRecipe
	dotnet                       dotnetProject
	deno                         denoRecipe
	php                          phpRecipe
	language                     languageBuild
	// runtimeAssets are the root-level files a compiled service reads at
	// runtime, copied beside its binary (recipe_runtime_files.go).
	runtimeAssets []string
	// emptyDotenv creates an empty .env where a Go or Rust binary runs,
	// because the source treats a missing .env as fatal; see
	// dotenvFileRequired.
	emptyDotenv bool
	// nodeInstall is the Node install plan; member is the package's path
	// under contextDir, the workspace root a member installs from (both
	// empty for a package that installs on its own). buildCommand and
	// startCommand are the plan's commands on the resolved manager's runner.
	nodeInstall                nodeInstallPlan
	member, contextDir         string
	buildCommand, startCommand string
	nodeInputs                 []string
	// serving is how nginx serves static output; site is a site generator's
	// build (build_site.go, build_static_serving.go).
	serving staticServing
	site    siteRecipe
	// goChoice is why the toolchain is goVersion, and goBuild what the
	// module needs beyond it (build_go_recipe.go).
	goChoice goVersionChoice
	goBuild  goBuildPlan
}

func selectRecipe(boundary, root string, config BuildPlanConfig) (selectedRecipe, error) {
	requested := config.Recipe
	if requested == "" {
		switch {
		case regularExists(root, "package.json"):
			requested = "node"
		case regularExists(root, "go.mod"):
			requested = "go"
		case regularExists(root, "uv.lock") || regularExists(root, "poetry.lock") || regularExists(root, "requirements.txt") || regularExists(root, "pyproject.toml"):
			requested = "python"
		case regularExists(root, "Cargo.toml"):
			requested = "rust"
		case regularExists(root, "pom.xml") || regularExists(root, "build.gradle") || regularExists(root, "build.gradle.kts"):
			requested = "java"
		case len(listContainedFiles(root, ".csproj"))+len(listContainedFiles(root, ".fsproj"))+len(listContainedFiles(root, ".vbproj")) > 0:
			requested = "dotnet"
		case regularExists(root, "deno.json") || regularExists(root, "deno.jsonc"):
			requested = "deno"
		case regularExists(root, "composer.json") || regularExists(root, "index.php") || regularExists(root, "public/index.php"):
			requested = "php"
		case regularExists(root, "Gemfile"):
			requested = "ruby"
		case regularExists(root, "mix.exs"):
			requested = "elixir"
		}
	}
	switch requested {
	case "node":
		manifest, err := readContainedRegular(root, "package.json", 512<<10)
		if err != nil {
			return selectedRecipe{}, fmt.Errorf("%w: Node recipe requires package.json", ErrUnsupportedBuilder)
		}
		source, err := readNodeInstallSource(boundary, checkoutPath(boundary, root), nodeTargetArch(config.TargetPlatform), newNodeReadBudget())
		if err != nil {
			return selectedRecipe{}, err
		}
		plan := planNodeInstall(source.facts, nodeInstallChoice{
			selected: config.PackageManager, build: config.BuildCommand, start: config.StartCommand, nodeVersion: config.NodeVersion,
		})
		if plan.blocked != nil {
			return selectedRecipe{}, plan.blockedError()
		}
		manager := plan.manager
		framework, err := validateNodeRecipeContent(manifest, source.files, BuildPlanConfig{
			Method: config.Method, Recipe: config.Recipe, PackageManager: manager,
			BuildCommand: plan.build, StartCommand: plan.start, OutputDirectory: config.OutputDirectory, SPAFallback: config.SPAFallback,
			Secrets: config.Secrets, ReleaseTasks: config.ReleaseTasks, appMount: config.appMount,
			appMountPromoted: config.appMountPromoted, promotedTasks: config.promotedTasks,
		})
		if err != nil {
			return selectedRecipe{}, err
		}
		recipe := selectedRecipe{
			kind: "node", catalogueKey: "node:" + manager, lockfile: plan.lockfile, node: framework,
			nodeInstall: plan, member: source.member(), buildCommand: plan.build, startCommand: plan.start,
			nodeInputs: source.installInputs(plan),
		}
		if strings.TrimSpace(config.OutputDirectory) != "" {
			recipe.serving = readStaticServing(boundary, root, config, framework.name, framework.serving.page)
		}
		if source.context != source.dir {
			recipe.contextDir = source.context
			if recipe.contextDir == "" {
				recipe.contextDir = "."
			}
		}
		return recipe, nil
	case "go":
		if !regularExists(root, "go.mod") {
			return selectedRecipe{}, fmt.Errorf("%w: Go recipe requires go.mod", ErrUnsupportedBuilder)
		}
		module, err := readContainedRegular(root, "go.mod", 512<<10)
		if err != nil {
			return selectedRecipe{}, err
		}
		var versionFile []byte
		if regularExists(root, ".go-version") {
			versionFile, err = readContainedRegular(root, ".go-version", 1024)
			if err != nil {
				return selectedRecipe{}, err
			}
		}
		packages, err := scanGoModule(root)
		if err != nil {
			return selectedRecipe{}, err
		}
		main, mainErr := selectGoMainPackage(packages, config, goModulePath(module))
		build, err := planGoBuild(boundary, root, module, packages, goEmbedsMain(main, mainErr, config), config, goSumReadLimit)
		if err != nil {
			return selectedRecipe{}, err
		}
		choice, err := resolveGoRecipeVersion(config.GoVersion, string(versionFile), goVersionInputs(module, build.context))
		if err != nil {
			return selectedRecipe{}, err
		}
		if mainErr != nil {
			return selectedRecipe{}, mainErr
		}
		var frontendInputs []string
		if stage := build.frontend; stage != nil {
			frontendInputs = stage.inputs
		}
		contextRoot := root
		if build.context.dir != "" {
			contextRoot = filepath.Join(boundary, filepath.FromSlash(build.context.dir))
		}
		build.downloadInputs = contextKeeps(contextRoot, "go", frontendInputs, goModuleInputs(boundary, root, build))
		recipe := selectedRecipe{kind: "go", catalogueKey: "go", mainPackage: main, goVersion: choice.version, goChoice: choice, goBuild: build,
			runtimeAssets: compiledRuntimeAssets(root, ".go"), emptyDotenv: dotenvFileRequired(root, "go"), contextDir: build.context.dir, nodeInputs: frontendInputs}
		return recipe, nil
	case "python":
		if strings.TrimSpace(config.OutputDirectory) != "" {
			python, site, err := selectPythonSiteRecipe(boundary, root, config)
			if err != nil {
				return selectedRecipe{}, err
			}
			return selectedRecipe{kind: "python", catalogueKey: "python", python: python, site: site,
				serving: readStaticServing(boundary, root, config, "", "")}, nil
		}
		python, err := selectPythonRecipe(boundary, root, config)
		if err != nil {
			return selectedRecipe{}, err
		}
		recipe := selectedRecipe{kind: "python", catalogueKey: "python", lockfile: python.install.kind, python: python, nodeInputs: python.inputs}
		if python.contextDir != "" {
			recipe.contextDir = python.contextDir
		}
		return recipe, nil
	case "rust":
		rust, err := selectRustRecipe(boundary, root, config)
		if err != nil {
			return selectedRecipe{}, err
		}
		rust.assets = compiledRuntimeAssets(root, ".rs")
		recipe := selectedRecipe{kind: "rust", catalogueKey: "rust", rust: rust, emptyDotenv: rust.trunk == "" && dotenvFileRequired(root, "rust"),
			contextDir: rust.context}
		if rust.trunk != "" {
			// A Trunk application routes in the browser: every path is the
			// page it writes.
			recipe.serving = readStaticServing(boundary, root, config, "", "")
			recipe.serving.spaFallback = true
		}
		return recipe, nil
	case "java":
		java, err := selectJavaRecipe(boundary, root, config)
		if err != nil {
			return selectedRecipe{}, err
		}
		recipe := selectedRecipe{kind: "java", catalogueKey: "java:" + java.project.tool, java: java}
		if java.member != "" {
			recipe.contextDir, recipe.nodeInputs = java.project.context, []string{relativeBuildPath(java.project.context, java.project.buildFile)}
		}
		return recipe, nil
	case "dotnet":
		project, err := selectDotnetRecipe(boundary, root, config)
		if err != nil {
			return selectedRecipe{}, err
		}
		project.seeds = dotnetSQLiteSeeds(root, project)
		recipe := selectedRecipe{kind: "dotnet", catalogueKey: "dotnet", dotnet: project}
		if project.kind == dotnetKindBlazorWasm {
			recipe.serving = readStaticServing(boundary, root, config, "", "")
		}
		if project.member != "" {
			recipe.contextDir, recipe.nodeInputs = project.context, []string{project.member + "/" + project.file}
			project.seeds = withoutContextIgnored(filepath.Join(boundary, filepath.FromSlash(project.context)), project.member, project.seeds)
			recipe.dotnet = project
		}
		return recipe, nil
	case "deno":
		deno, err := selectDenoRecipe(boundary, root, config)
		if err != nil {
			return selectedRecipe{}, err
		}
		deno.installInputs = contextKeeps(root, "deno", nil, denoInstallInputs(root, deno))
		recipe := selectedRecipe{kind: "deno", catalogueKey: "deno", deno: deno}
		if strings.TrimSpace(config.OutputDirectory) != "" {
			recipe.serving = readStaticServing(boundary, root, config, "", "")
		}
		return recipe, nil
	case "php":
		php, err := selectPHPRecipe(boundary, root, config)
		if err != nil {
			return selectedRecipe{}, err
		}
		recipe := selectedRecipe{kind: "php", catalogueKey: "php"}
		if php.assets != "" {
			recipe.nodeInputs = php.inputs
		}
		php.composerInputs = contextKeeps(root, "php", recipe.nodeInputs, phpComposerInputs(root, php))
		recipe.php = php
		return recipe, nil
	case "site":
		site, err := selectSiteRecipe(boundary, root, config)
		if err != nil {
			return selectedRecipe{}, err
		}
		site.bundleInputs, site.bundleFirst = jekyllBundleInputs(root, site)
		if kept := contextKeeps(root, "site", site.nodeInputs, site.bundleInputs); kept == nil && site.bundleInputs != nil {
			site.bundleInputs, site.bundleFirst = nil, false
		}
		return selectedRecipe{kind: "site", catalogueKey: "site:" + site.generator.name, site: site,
			nodeInputs: site.nodeInputs, serving: readStaticServing(boundary, root, config, "", "")}, nil
	case "ruby", "elixir", "scala", "clojure", "dart", "gleam":
		return selectLanguageRecipe(root, requested, config)
	default:
		return selectedRecipe{}, fmt.Errorf("%w: no supported automatic recipe was selected", ErrUnsupportedBuilder)
	}
}

// listContainedFiles names the regular files directly under a root with the
// given suffix, sorted, for the recipes whose manifest has no fixed name.
func listContainedFiles(root, suffix string) []string {
	entries, err := os.ReadDir(root)
	if err != nil {
		return nil
	}
	var names []string
	for _, entry := range entries {
		if entry.Type().IsRegular() && strings.HasSuffix(entry.Name(), suffix) {
			names = append(names, entry.Name())
		}
	}
	sort.Strings(names)
	return names
}

func renderRecipeDockerfile(recipe selectedRecipe, config BuildPlanConfig, bases []ResolvedImage) (string, error) {
	content, _, err := renderGuardedRecipe(recipe, config, bases)
	return content, err
}

// renderGuardedRecipe renders a recipe's Dockerfile with its build-value
// guards (build_value_guard.go): whatever a language's renderer wrote, each
// RUN that mounts a build value is keyed on that value.
func renderGuardedRecipe(recipe selectedRecipe, config BuildPlanConfig, bases []ResolvedImage) (string, []BuildValueGuard, error) {
	lines, err := renderRecipeLines(recipe, config, bases)
	if err != nil {
		return "", nil, err
	}
	lines, guards := withBuildValueGuards(strings.Split(strings.Join(lines, "\n"), "\n"))
	return strings.Join(lines, "\n") + "\n", guards, nil
}

func renderRecipeLines(recipe selectedRecipe, config BuildPlanConfig, bases []ResolvedImage) ([]string, error) {
	if len(bases) == 0 {
		return nil, ErrBuilderUnavailable
	}
	installSecrets := buildSecretMounts(config.Secrets, "install")
	buildSecrets := buildSecretMounts(config.Secrets, "build")
	var lines []string
	lines = append(lines, recipeDockerfileSyntax)
	switch recipe.kind {
	case "node":
		rendered, err := renderNodeDockerfile(recipe, config, bases, installSecrets, buildSecrets)
		if err != nil {
			return nil, err
		}
		lines = append(lines, rendered...)
	case "go":
		rendered, err := renderGoDockerfile(recipe, config, bases, installSecrets, buildSecrets)
		if err != nil {
			return nil, err
		}
		lines = append(lines, rendered...)
	case "python":
		var rendered []string
		var err error
		if strings.TrimSpace(config.OutputDirectory) != "" {
			rendered, err = renderPythonSiteDockerfile(recipe.site, recipe.python, config, recipe.serving, bases, installSecrets, buildSecrets)
		} else {
			rendered, err = renderPythonDockerfile(recipe.python, config, bases, installSecrets, buildSecrets)
		}
		if err != nil {
			return nil, err
		}
		lines = append(lines, rendered...)
	case "rust", "java", "dotnet", "deno", "php":
		var rendered []string
		var err error
		switch recipe.kind {
		case "rust":
			rendered, err = renderRustDockerfile(recipe.rust, config, recipe.serving, bases, installSecrets, buildSecrets)
		case "java":
			rendered, err = renderJavaDockerfile(recipe.java, config, bases, installSecrets, buildSecrets)
		case "dotnet":
			rendered, err = renderDotnetDockerfile(recipe.dotnet, config, recipe.serving, bases, installSecrets, buildSecrets)
		case "php":
			rendered, err = renderPHPDockerfile(recipe.php, config, bases, installSecrets, buildSecrets)
		default:
			rendered, err = renderDenoDockerfile(recipe.deno, config, bases, installSecrets, buildSecrets)
			if err == nil && strings.TrimSpace(config.OutputDirectory) != "" {
				var stage []string
				stage, err = denoSiteStage(config, recipe.serving, bases)
				rendered = append(rendered, stage...)
			}
		}
		if err != nil {
			return nil, err
		}
		lines = append(lines, rendered...)
	case "site":
		rendered, err := renderSiteDockerfile(recipe.site, config, recipe.serving, bases, installSecrets, buildSecrets)
		if err != nil {
			return nil, err
		}
		lines = append(lines, rendered...)
	case "ruby", "elixir", "scala", "clojure", "dart", "gleam":
		rendered, err := renderLanguageDockerfile(recipe, config, bases, installSecrets, buildSecrets)
		if err != nil {
			return nil, err
		}
		lines = append(lines, rendered...)
	default:
		return nil, ErrUnsupportedBuilder
	}
	if recipe.emptyDotenv {
		lines = withEmptyDotenv(lines)
	}
	return lines, nil
}

func renderStaticDockerfile(config BuildPlanConfig, serving staticServing, base ResolvedImage) (string, error) {
	output := strings.TrimSpace(config.OutputDirectory)
	if output == "" {
		output = "."
	} else if !validOutputDirectory(output) {
		return "", fmt.Errorf("%w: static output directory is invalid", ErrUnsupportedBuilder)
	}
	lines := append([]string{recipeDockerfileSyntax}, serving.stage(base, "", filepath.ToSlash(output)+"/")...)
	return strings.Join(lines, "\n") + "\n", nil
}

func (b *ArtifactBuilder) resolveBases(ctx context.Context, references []string) ([]ResolvedImage, error) {
	resolved := make([]ResolvedImage, 0, len(references)+1)
	for _, reference := range references {
		image, err := b.resolveBase(ctx, reference)
		if err != nil {
			return nil, fmt.Errorf("%w: resolve reviewed base image %s: %v", ErrBuilderUnavailable, reference, err)
		}
		if err := validateResolvedImage(image); err != nil {
			return nil, err
		}
		resolved = append(resolved, image)
	}
	return resolved, nil
}

// requireBasePlatform refuses a build for a platform one of its bases does
// not publish, naming both, instead of letting BuildKit fail with "no match
// for platform in manifest". A base whose manifest lists no platforms (a
// preflight placeholder) is not judged.
func requireBasePlatform(bases []ResolvedImage, platform string) error {
	if platform == "" {
		return nil
	}
	for _, base := range bases {
		if len(base.Platforms) > 0 && !platformListContains(base.Platforms, platform) {
			return fmt.Errorf("%w: the reviewed base %s has no image for %s (it publishes %s); build for another platform or use a Dockerfile",
				ErrUnsupportedBuilder, base.Reference, platform, strings.Join(base.Platforms, ", "))
		}
	}
	return nil
}

func buildPreviewArgv(prepared PreparedBuild, tag string) []string {
	argv := []string{"docker", "buildx", "build", "--progress=plain", "--file", prepared.Dockerfile, "--tag", tag, "--load"}
	if buildPulls(prepared) {
		argv = append(argv, "--pull")
	}
	if prepared.TargetPlatform != "" {
		argv = append(argv, "--platform", prepared.TargetPlatform)
	}
	if prepared.CachePolicy == "no_cache" {
		argv = append(argv, "--no-cache")
	}
	if prepared.Target != "" {
		argv = append(argv, "--target", prepared.Target)
	}
	for _, name := range prepared.BuildArgNames {
		argv = append(argv, "--build-arg", name)
	}
	for _, guard := range prepared.BuildValueGuards {
		argv = append(argv, "--build-arg", guard.Arg)
	}
	argv = append(argv, railpackPreviewArgs(prepared, tag)...)
	for _, id := range prepared.SecretIDs {
		argv = append(argv, "--secret", "id="+id+",env=<ephemeral>")
	}
	return append(argv, ".")
}

func buildSecretMounts(secrets []BuildSecretConfig, step string) string {
	ids := []string{}
	for _, secret := range secrets {
		if buildSecretReaches(secret.Step, step) {
			ids = append(ids, secret.Variable)
		}
	}
	sort.Strings(ids)
	parts := make([]string, 0, len(ids))
	for _, id := range ids {
		parts = append(parts, "--mount=type=secret,id="+id+",env="+id+",required=true")
	}
	if len(parts) == 0 {
		return ""
	}
	return strings.Join(parts, " ") + " "
}

func shellCMD(command string) string {
	encoded, _ := json.Marshal([]string{"/bin/sh", "-c", strings.TrimSpace(command)})
	return "CMD " + string(encoded)
}

func immutableImageReference(image ResolvedImage) string {
	return image.Reference + "@" + image.Digest
}

func resolveCatalogueImage(images []ResolvedImage, reference string) (ResolvedImage, error) {
	for _, image := range images {
		if image.Reference == reference {
			return image, nil
		}
	}
	return ResolvedImage{}, fmt.Errorf("%w: reviewed base %s was not resolved", ErrBuilderUnavailable, reference)
}

// localImage takes an image the daemon already holds instead of pulling one,
// under the release's tag so retention owns it like a build's output.
func (b *ArtifactBuilder) localImage(ctx context.Context, reference, tag string, emit func(BuildLog) error) (ResolvedImage, error) {
	if err := emit(BuildLog{Stream: "status", Text: "Using the image on this server: " + reference}); err != nil {
		return ResolvedImage{}, err
	}
	image, err := b.backend.TagImage(ctx, reference, tag)
	if err != nil {
		return ResolvedImage{}, fmt.Errorf("%w: image %s is not on this server: %v", ErrArtifactMissing, reference, err)
	}
	if err := validateResolvedImage(image); err != nil {
		return ResolvedImage{}, err
	}
	if !contentDigestRE.MatchString(image.ConfigDigest) {
		return ResolvedImage{}, fmt.Errorf("%w: image %s has no local id", ErrArtifactMissing, reference)
	}
	return image, nil
}

func validateResolvedImage(image ResolvedImage) error {
	if image.Reference == "" || !contentDigestRE.MatchString(image.Digest) ||
		strings.ContainsAny(image.Reference, "\x00\r\n") {
		return fmt.Errorf("%w: backend returned no immutable image identity", ErrArtifactMissing)
	}
	return nil
}

func imageArtifact(image ResolvedImage, prepared PreparedBuild) ReleaseArtifactInput {
	metadata := mustJSON(map[string]any{
		"configDigest": image.ConfigDigest, "os": image.OS, "architecture": image.Architecture,
		"platforms": image.Platforms, "dockerfileDigest": prepared.DockerfileDigest,
		"goVersion": prepared.GoVersion,
	})
	return ReleaseArtifactInput{
		Kind: ArtifactImage, Reference: image.Reference, Digest: image.Digest,
		Metadata: metadata, SizeBytes: image.SizeBytes,
	}
}

func composeResolvedService(plan ComposeServicePlan, image ResolvedImage, source string) ResolvedComposeService {
	return ResolvedComposeService{
		Plan: plan, Reference: image.Reference, Digest: image.Digest,
		ConfigDigest: image.ConfigDigest, Source: source,
	}
}

func composeImageArtifact(service string, image ResolvedImage, prepared PreparedBuild, source string) ReleaseArtifactInput {
	artifact := imageArtifact(image, prepared)
	artifact.Metadata = mustJSON(map[string]any{
		"service": service, "source": source, "configDigest": image.ConfigDigest,
		"os": image.OS, "architecture": image.Architecture, "platforms": image.Platforms,
		"dockerfileDigest": prepared.DockerfileDigest,
	})
	return artifact
}

func composeServiceImageTag(tag, service string) string {
	service = strings.ToLower(service)
	var normalized strings.Builder
	for _, r := range service {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' || r == '.' || r == '-' {
			normalized.WriteRune(r)
		} else {
			normalized.WriteByte('-')
		}
	}
	suffix := strings.Trim(normalized.String(), ".-")
	if suffix == "" {
		suffix = "service"
	}
	return tag + "-" + suffix
}

func redactBuildEmitter(values map[string]string, emit func(BuildLog) error) func(BuildLog) error {
	redact := buildRedactor(values)
	return func(line BuildLog) error {
		line.Text = redact(line.Text)
		return emit(line)
	}
}

// buildLogRedactions are the values a build's transcript must never show:
// every value secret names, and a plain one that carries credential material
// anyway (a database URL with its password, typed as plain). Any other plain
// value — a flag such as AUTH_TRUST_HOST=true, a port, a public address — is
// what the variable's own sensitivity says it is, and replacing "true" or
// "3000" everywhere in the log would hide the build's own account of itself.
func buildLogRedactions(values map[string]string, secret map[string]bool) map[string]string {
	redacted := map[string]string{}
	for name, value := range values {
		if secret[name] || rejectPlanSecretLiteral("build value", value) != nil {
			redacted[name] = value
		}
	}
	return redacted
}

// buildRedactor replaces every given value in a text, longest first so a
// value that contains another is not left half redacted.
func buildRedactor(values map[string]string) func(string) string {
	secrets := make([]string, 0, len(values))
	for _, value := range values {
		if value != "" {
			secrets = append(secrets, value)
		}
	}
	sort.Slice(secrets, func(i, j int) bool { return len(secrets[i]) > len(secrets[j]) })
	return func(text string) string {
		for _, secret := range secrets {
			text = strings.ReplaceAll(text, secret, "[REDACTED]")
		}
		return text
	}
}

// writeGenerated places a generated file beside the build unless this is a
// preflight dry run, which renders everything and writes nothing.
func (b *ArtifactBuilder) writeGenerated(root, name, content string) error {
	if b.dryRun {
		return nil
	}
	return writeGeneratedFile(root, name, content)
}

func writeGeneratedFile(root, name, content string) error {
	directory, err := os.OpenRoot(root)
	if err != nil {
		return err
	}
	defer directory.Close()
	if err := directory.MkdirAll(".just-dashboard", 0o700); err != nil {
		return err
	}
	// The checkout can contain symlinks. Root-relative operations and an
	// exclusive temporary file keep generated output inside this build context.
	temporary := ".just-dashboard/." + name + "-" + rand.Text()
	file, err := directory.OpenFile(temporary, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	defer directory.Remove(temporary)
	_, writeErr := file.WriteString(content)
	closeErr := file.Close()
	if err := errors.Join(writeErr, closeErr); err != nil {
		return err
	}
	return directory.Rename(temporary, ".just-dashboard/"+name)
}

func readContainedRegular(root, relative string, limit int64) ([]byte, error) {
	realPath, err := containedRegularPath(root, relative, limit)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(realPath)
}

// containedRegularPath is where a relative path lands when it is a bounded
// regular file inside root, reached without leaving it through a symlink.
func containedRegularPath(root, relative string, limit int64) (string, error) {
	if !safeRelativePath(relative) {
		return "", fmt.Errorf("path escapes the build context")
	}
	path := filepath.Join(root, filepath.Clean(relative))
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return "", err
	}
	realPath, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(realRoot, realPath)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return "", fmt.Errorf("path escapes the build context")
	}
	info, err := os.Lstat(realPath)
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 || info.Size() > limit {
		return "", fmt.Errorf("path is not a bounded regular file")
	}
	return realPath, nil
}

func regularExists(root, relative string) bool {
	info, err := os.Lstat(filepath.Join(root, filepath.Clean(relative)))
	return err == nil && info.Mode().IsRegular() && info.Mode()&os.ModeSymlink == 0
}

func digestText(value string) string {
	hash := sha256.Sum256([]byte(value))
	return "sha256:" + hex.EncodeToString(hash[:])
}

func releaseImageTag(environmentID, runID int64) string {
	return "just-dashboard/deployment-" + strconv.FormatInt(environmentID, 10) + ":run-" + strconv.FormatInt(runID, 10)
}
