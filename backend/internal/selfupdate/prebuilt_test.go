package selfupdate

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestOnlyTheFetchedSignedReleasePinsBothImages(t *testing.T) {
	key, allowed := signingKey(t, "release")
	ship(t, allowed)
	origin, dir := installed(t)
	back, front := "sha256:"+strings.Repeat("a", 64), "sha256:"+strings.Repeat("b", 64)
	// A local tag must never supply an image name or replace origin's tag.
	git(t, dir, "tag", "v0.6")
	git(t, origin, "-c", "gpg.format=ssh", "-c", "user.signingkey="+key, "tag", "-s", "v0.6", "-m", "Release\n\nJD-Backend: "+back+"\nJD-Frontend: "+front, "HEAD")
	var log bytes.Buffer
	landed, err := fromOwnRepository(dir, "0.6", &log)
	if err != nil || landed.images != (releaseImages{back, front}) {
		t.Fatalf("%v %+v\n%s", err, landed, log.String())
	}
	stubDocker(t) // Both references already resolve.
	var calls []string
	failAt := 0
	docker := func(args ...string) error {
		calls = append(calls, strings.Join(args, " "))
		if len(calls) == failAt {
			return errors.New("pull failed")
		}
		return nil
	}
	try := func(compose string) bool {
		calls = nil
		return landed.images.install(context.Background(), dir, compose, landed.commit, docker, &log)
	}
	const normal = "docker-compose.yml"
	const repo = "ghcr.io/justdashboard/just-dashboard-"
	if !try(normal) || !slices.Equal(calls, []string{
		"pull " + repo + "backend@" + back, "pull " + repo + "frontend@" + front,
		"image tag " + repo + "backend@" + back + " just-dashboard-backend:latest",
		"image tag " + repo + "frontend@" + front + " just-dashboard-frontend:latest",
	}) {
		t.Fatalf("commands %v\n%s", calls, log.String())
	}
	failAt = 2
	if try(normal) || len(calls) != 2 {
		t.Fatalf("changed local images before both pulls succeeded: %v", calls)
	}
	failAt = 0
	if try("private.yml") || len(calls) != 0 {
		t.Fatal("replaced images for custom Compose file")
	}
	if err := os.WriteFile(filepath.Join(dir, "backend", "local.go"), []byte("local"), 0600); err != nil {
		t.Fatal(err)
	}
	if try(normal) || len(calls) != 0 {
		t.Fatal("ignored local changes")
	}
}

func TestPrebuiltCleansOnlyNewDigestRefs(t *testing.T) {
	_, dir := installed(t)
	commit := head(t, dir, "HEAD")
	pair := releaseImages{"sha256:" + strings.Repeat("a", 64), "sha256:" + strings.Repeat("b", 64)}
	const repo = "ghcr.io/justdashboard/just-dashboard-"
	back, front := repo+"backend@"+pair.backend, repo+"frontend@"+pair.frontend
	pullBack, pullFront := "pull "+back, "pull "+front
	tagBack, tagFront := "image tag "+back+" just-dashboard-backend:latest", "image tag "+front+" just-dashboard-frontend:latest"
	rmBack, rmFront := "image rm --no-prune "+back, "image rm --no-prune "+front
	bin := t.TempDir()
	// A failed pull may or may not have left a reference behind.
	const inspect = `#!/bin/sh
[ "$1 $2 $3" = "image inspect --format" ] || exit 2
case "$5" in
    *-backend@*) state=$JD_TEST_BACK ;;
    *-frontend@*) state=$JD_TEST_FRONT ;;
    *) exit 2 ;;
esac
case "$state" in
    missing) echo "Error response from daemon: No such image: $5" >&2; exit 1 ;;
    unknown) echo "Cannot connect to the Docker daemon" >&2; exit 1 ;;
    other) echo "Error response from daemon: No such image: another" >&2; exit 1 ;;
    tagged) echo "$5 ${5%@*}:operator" ;;
    present) echo "$5 just-dashboard-backend:latest just-dashboard-backend:previous" ;;
esac
`
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(inspect), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	for _, tc := range []struct {
		name, beforeBack, afterFront, fail string
		success                            bool
		want                               []string
	}{
		{"complete", "missing", "present", "", true, []string{pullBack, pullFront, tagBack, tagFront, rmFront, rmBack}},
		{"preexisting", "present", "present", "", true, []string{pullBack, pullFront, tagBack, tagFront, rmFront}},
		{"first pull failed", "missing", "missing", pullBack, false, []string{pullBack, rmBack}},
		{"second pull failed", "missing", "missing", pullFront, false, []string{pullBack, pullFront, rmBack}},
		{"partially pulled", "missing", "present", pullFront, false, []string{pullBack, pullFront, rmFront, rmBack}},
		{"tag failed", "missing", "present", tagFront, false, []string{pullBack, pullFront, tagBack, tagFront, rmFront, rmBack}},
		{"cleanup failed", "missing", "present", rmFront, true, []string{pullBack, pullFront, tagBack, tagFront, rmFront, rmBack}},
		{"inspect failed", "unknown", "unknown", "", true, []string{pullBack, pullFront, tagBack, tagFront}},
		{"different image missing", "other", "present", "", true, []string{pullBack, pullFront, tagBack, tagFront, rmFront}},
		{"operator tag appeared", "missing", "tagged", "", true, []string{pullBack, pullFront, tagBack, tagFront, rmBack}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("JD_TEST_BACK", tc.beforeBack)
			t.Setenv("JD_TEST_FRONT", "missing")
			var calls []string
			docker := func(args ...string) error {
				call := strings.Join(args, " ")
				calls = append(calls, call)
				switch call {
				case pullBack:
					t.Setenv("JD_TEST_BACK", "present")
				case pullFront:
					t.Setenv("JD_TEST_FRONT", tc.afterFront)
				}
				if call == tc.fail {
					return errors.New("failed")
				}
				return nil
			}
			var log bytes.Buffer
			ok := pair.install(t.Context(), dir, "docker-compose.yml", commit, docker, &log)
			if ok != tc.success || !slices.Equal(calls, tc.want) {
				t.Fatalf("success %t, commands %q, want %t, %q\n%s", ok, calls, tc.success, tc.want, log.String())
			}
		})
	}
}

func TestPrebuiltChecksIgnoredDockerInputs(t *testing.T) {
	_, dir := installed(t)
	write(t, filepath.Join(dir, ".gitignore"), "data/\n*.log\nnode_modules/\n.next/\n.env*\n/backend/jd\n")
	for _, path := range []string{"frontend/node_modules/pkg/index.js", "frontend/.next/cache/file",
		"frontend/.env.local", "frontend/build.log", "backend/jd", "backend/internal/pkg/testdata/data/file",
		"backend/internal/pkg/local_test.go"} {
		write(t, filepath.Join(dir, path), "excluded")
	}
	if !cleanReleaseInputs(t.Context(), dir, "docker-compose.yml") {
		t.Fatal("files excluded from the Docker contexts blocked the release images")
	}
	for _, path := range []string{"frontend/public/data/example.html", "backend/internal/data/custom.go",
		"frontend/public/nested.log", "frontend/public/node_modules/site.js"} {
		file := filepath.Join(dir, path)
		write(t, file, "local")
		if cleanReleaseInputs(t.Context(), dir, "docker-compose.yml") {
			t.Errorf("overlooked Git-ignored build input %s", path)
		}
		if err := os.Remove(file); err != nil {
			t.Fatal(err)
		}
	}
}

func TestImagePinsAreAnUnambiguousPair(t *testing.T) {
	digest := "sha256:" + strings.Repeat("f", 64)
	backend := "JD-Backend: " + digest
	frontend := "JD-Frontend: " + digest
	for _, message := range []string{backend, frontend, backend + "\n" + frontend + "\n" + backend, backend + "\n" + frontend + "x", backend + "\nJD-Frontend: other:latest", backend + "\nJD-Frontend: " + digest + " --flag", backend + "\n-----BEGIN SSH SIGNATURE-----\n" + frontend} {
		if signedImages("tag v1.2.3\n\n"+message+"\n-----BEGIN SSH SIGNATURE-----\n") != (releaseImages{}) {
			t.Errorf("accepted %q", message)
		}
	}
}
