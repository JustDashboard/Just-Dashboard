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
