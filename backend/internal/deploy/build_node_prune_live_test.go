package deploy

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/imagescan"
)

// TestLiveNodeImagesShipNoDevelopmentTools is #582's proof on a real
// BuildKit. A Next.js 16.4 application with eslint, typescript and esbuild
// in its devDependencies runs its standalone server, and its image holds
// none of them. An application whose start command runs `bunx drizzle-kit
// migrate` first keeps drizzle-kit and leaves typescript out, and migrates
// a throwaway PostgreSQL on a network with no route out, so nothing could
// have been downloaded at start. For both, the image scan's reading of the
// image files nothing under development tools shipped with it.
func TestLiveNodeImagesShipNoDevelopmentTools(t *testing.T) {
	if os.Getenv("JD_DEPLOY_LIVE") != "1" {
		t.Skip("set JD_DEPLOY_LIVE=1 on a Docker/Buildx host to build the Node images without development dependencies")
	}
	client := liveC4Docker(t)
	builder := NewArtifactBuilder(NewDockerArtifactBackend(client))
	stamp := fmt.Sprintf("%d", time.Now().UnixNano())
	prefix := firstNonEmpty(os.Getenv("JD_LIVE_IMAGE_PREFIX"), "just-dashboard-live")

	t.Run("next standalone", func(t *testing.T) {
		root := t.TempDir()
		copyFrameworkFixture(t, "next-lean", root)
		tag := prefix + "/next-lean-" + stamp + ":1"
		t.Cleanup(func() { _, _ = liveDockerOutput(context.Background(), "image", "rm", "--force", tag) })
		result := livePrepareAndBuild(t, builder, root, tag, BuildPlanConfig{
			Method: BuildRecipe, Recipe: "node", BuildCommand: "npm run build", StartCommand: "npm start",
		}, nil, nil, nil)
		t.Logf("next-lean image %.1f MB", float64(result.Image.SizeBytes)/1e6)
		liveAssertNoTools(t, tag, "eslint", "typescript", "esbuild")
		command := liveImageCommand(t, tag)
		if !strings.Contains(command, "node .next/standalone/server.js") {
			t.Fatalf("the image runs %s", command)
		}
		name := "jd-live-next-lean-" + stamp
		t.Cleanup(func() { _, _ = liveDockerOutput(context.Background(), "rm", "--force", name) })
		if _, err := liveDockerOutput(context.Background(), "run", "--detach", "--name", name, "--env", "PORT=3000", tag); err != nil {
			t.Fatal(err)
		}
		page := liveNodeExecUntil(t, name, `fetch("http://127.0.0.1:3000/").then(async (r) => { const text = await r.text(); if (!r.ok || !text.includes("jd-next-lean")) { throw new Error(r.status + " " + text.slice(0, 200)) } console.log("served") })`)
		if !strings.Contains(page, "served") {
			t.Fatalf("the standalone server did not serve the page: %s", page)
		}
		liveAssertNothingDevelopment(t, tag)
	})

	t.Run("drizzle migrate at start", func(t *testing.T) {
		root := t.TempDir()
		copyFrameworkFixture(t, "drizzle-start", root)
		tag := prefix + "/drizzle-start-" + stamp + ":1"
		t.Cleanup(func() { _, _ = liveDockerOutput(context.Background(), "image", "rm", "--force", tag) })
		var logs []string
		result := livePrepareAndBuild(t, builder, root, tag, BuildPlanConfig{
			Method: BuildRecipe, Recipe: "node", PackageManager: "bun", StartCommand: "bunx drizzle-kit migrate && bun run start",
		}, nil, nil, func(line BuildLog) error { logs = append(logs, line.Text); return nil })
		t.Logf("drizzle-start image %.1f MB", float64(result.Image.SizeBytes)/1e6)
		// A cached prune step prints nothing, so its line is only read when
		// the step ran; what the image holds is checked below either way.
		for _, line := range logs {
			if strings.Contains(line, "Left out ") && !strings.Contains(line, "printf") && !strings.Contains(line, "kept for the start command: drizzle-kit") {
				t.Fatalf("the prune did not keep drizzle-kit: %s", line)
			}
		}
		liveAssertNoTools(t, tag, "typescript")
		if output, err := liveDockerOutput(context.Background(), "run", "--rm", "--entrypoint", "sh", tag, "-c", "test -f /app/node_modules/drizzle-kit/package.json && test -d /app/node_modules/esbuild"); err != nil {
			t.Fatalf("drizzle-kit or the esbuild it loads its configuration with is not in the image: %v %s", err, output)
		}

		// A network with no route out: the start finds drizzle-kit in the
		// image or fails, it cannot download it.
		network := liveInternalPostgres(t, "jd-live-prune-"+stamp)
		app := "jd-live-prune-app-" + stamp
		t.Cleanup(func() { _, _ = liveDockerOutput(context.Background(), "rm", "--force", app) })
		if _, err := liveDockerOutput(context.Background(), "run", "--detach", "--name", app, "--network", network,
			"--env", "DATABASE_URL=postgres://postgres:jd-live@db:5432/app", "--env", "PORT=3000", tag); err != nil {
			t.Fatal(err)
		}
		served := liveNodeExecUntil(t, app, `fetch("http://127.0.0.1:3000/").then(async (r) => { const text = await r.text(); if (!r.ok) { throw new Error(text) } console.log(text) })`)
		if !strings.Contains(served, "notes: 0") {
			t.Fatalf("the server did not read the migrated table: %s", served)
		}
		liveAssertNothingDevelopment(t, tag)
	})

	// A release task runs in a throwaway container of the release's own
	// image, so its tool stays as a start command's would: the task
	// migrates with no route out, then the server reads the table.
	t.Run("drizzle migrate as a release task", func(t *testing.T) {
		root := t.TempDir()
		copyFrameworkFixture(t, "drizzle-start", root)
		tag := prefix + "/drizzle-release-" + stamp + ":1"
		t.Cleanup(func() { _, _ = liveDockerOutput(context.Background(), "image", "rm", "--force", tag) })
		livePrepareAndBuild(t, builder, root, tag, BuildPlanConfig{
			Method: BuildRecipe, Recipe: "node", PackageManager: "bun", StartCommand: "bun run start",
			ReleaseTasks: []ReleaseTaskConfig{{Name: "migrate", Command: "bunx drizzle-kit migrate", Runner: ReleaseTaskRunnerImage, TimeoutSeconds: 120}},
		}, nil, nil, nil)
		liveAssertNoTools(t, tag, "typescript")
		network := liveInternalPostgres(t, "jd-live-release-"+stamp)
		if output, err := liveDockerOutput(context.Background(), "run", "--rm", "--network", network,
			"--env", "DATABASE_URL=postgres://postgres:jd-live@db:5432/app", "--entrypoint", "sh", tag, "-c", "bunx drizzle-kit migrate"); err != nil {
			t.Fatalf("the release task did not migrate from the image: %v %s", err, output)
		}
		app := "jd-live-release-app-" + stamp
		t.Cleanup(func() { _, _ = liveDockerOutput(context.Background(), "rm", "--force", app) })
		if _, err := liveDockerOutput(context.Background(), "run", "--detach", "--name", app, "--network", network,
			"--env", "DATABASE_URL=postgres://postgres:jd-live@db:5432/app", "--env", "PORT=3000", tag); err != nil {
			t.Fatal(err)
		}
		served := liveNodeExecUntil(t, app, `fetch("http://127.0.0.1:3000/").then(async (r) => { const text = await r.text(); if (!r.ok) { throw new Error(text) } console.log(text) })`)
		if !strings.Contains(served, "notes: 0") {
			t.Fatalf("the server did not read the migrated table: %s", served)
		}
		liveAssertNothingDevelopment(t, tag)
	})
}

// liveInternalPostgres starts a throwaway PostgreSQL, reachable as db, on
// a new network with no route out, and returns the network.
func liveInternalPostgres(t *testing.T, network string) string {
	t.Helper()
	database := network + "-db"
	t.Cleanup(func() {
		_, _ = liveDockerOutput(context.Background(), "rm", "--force", database)
		_, _ = liveDockerOutput(context.Background(), "network", "rm", network)
	})
	if _, err := liveDockerOutput(context.Background(), "network", "create", "--internal", network); err != nil {
		t.Fatal(err)
	}
	if _, err := liveDockerOutput(context.Background(), "run", "--detach", "--name", database, "--network", network, "--network-alias", "db",
		"--env", "POSTGRES_PASSWORD=jd-live", "--env", "POSTGRES_DB=app", "postgres:18-alpine"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(90 * time.Second)
	for {
		if _, err := liveDockerOutput(context.Background(), "exec", database, "pg_isready", "-U", "postgres", "-d", "app", "-h", "127.0.0.1"); err == nil {
			return network
		}
		if time.Now().After(deadline) {
			t.Fatal("the throwaway PostgreSQL did not start")
		}
		time.Sleep(time.Second)
	}
}

// liveAssertNoTools fails when a package of one of the names is installed
// anywhere in the image, under any node_modules (a pnpm or Bun store's
// included), or esbuild's platform binary is.
func liveAssertNoTools(t *testing.T, tag string, names ...string) {
	t.Helper()
	expression := []string{}
	for _, name := range names {
		expression = append(expression, "-path '*/node_modules/"+name+"'")
		if name == "esbuild" {
			expression = append(expression, "-path '*/node_modules/@esbuild'")
		}
	}
	script := "find / -xdev \\( " + strings.Join(expression, " -o ") + " \\) -print 2>/dev/null"
	output, err := liveDockerOutput(context.Background(), "run", "--rm", "--entrypoint", "sh", tag, "-c", script)
	if err != nil {
		t.Fatal(err)
	}
	if found := strings.TrimSpace(string(output)); found != "" {
		t.Fatalf("the image ships development tools:\n%s", found)
	}
}

func liveImageCommand(t *testing.T, tag string) string {
	t.Helper()
	output, err := liveDockerOutput(context.Background(), "image", "inspect", "--format", "{{json .Config.Cmd}}", tag)
	if err != nil {
		t.Fatal(err)
	}
	return string(output)
}

// liveNodeExecUntil runs a script with node inside a running container until it
// succeeds, and returns what it printed.
func liveNodeExecUntil(t *testing.T, container, script string) string {
	t.Helper()
	deadline := time.Now().Add(2 * time.Minute)
	for {
		output, err := liveDockerOutput(context.Background(), "exec", container, "node", "-e", script)
		if err == nil {
			return string(output)
		}
		if time.Now().After(deadline) {
			logs, _ := liveDockerOutput(context.Background(), "logs", container)
			t.Fatalf("%v\n%s", err, logs)
		}
		time.Sleep(2 * time.Second)
	}
}

// liveAssertNothingDevelopment reads the image as the scan does, with a
// finding in every package it holds, and fails on one it would file under
// development tools shipped with it.
func liveAssertNothingDevelopment(t *testing.T, tag string) {
	t.Helper()
	archive := filepath.Join(t.TempDir(), "image.tar")
	if _, err := liveDockerOutput(context.Background(), "image", "save", "--output", archive, tag); err != nil {
		t.Fatal(err)
	}
	output, err := liveDockerOutput(context.Background(), "run", "--rm", "--entrypoint", "sh", tag, "-c",
		"find / -xdev -path '*/node_modules/*' -name package.json -print 2>/dev/null")
	if err != nil {
		t.Fatal(err)
	}
	findings := []imagescan.Finding{}
	for _, file := range strings.Fields(string(output)) {
		// A scanner reports an installed package by its own manifest, not
		// the type-only package.json files a package keeps in its dist
		// folders, which name no package.
		parent := filepath.Dir(filepath.Dir(file))
		if filepath.Base(parent) != "node_modules" && !(strings.HasPrefix(filepath.Base(parent), "@") && filepath.Base(filepath.Dir(parent)) == "node_modules") {
			continue
		}
		findings = append(findings, imagescan.Finding{ID: "CVE-0", Package: file, Path: strings.TrimPrefix(file, "/")})
	}
	if len(findings) == 0 {
		t.Fatal("the image holds no package")
	}
	graph, err := imagescan.ReadNodeGraph(context.Background(), archive)
	if err != nil {
		t.Fatal(err)
	}
	development := []string{}
	started := 0
	for _, finding := range graph.Classify(findings) {
		switch finding.Dependency {
		case imagescan.DependencyDevelopment:
			development = append(development, finding.Path)
		case imagescan.DependencyStart:
			started++
		}
	}
	t.Logf("%d packages read, %d kept for the start command", len(findings), started)
	if len(development) > 0 {
		t.Fatalf("the scan files %d packages under development tools shipped with it:\n%s", len(development), strings.Join(development, "\n"))
	}
}
