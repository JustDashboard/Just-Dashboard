package selfupdate

import (
	"context"
	"fmt"
	"io"
	"os/exec"
	"regexp"
	"slices"
	"strings"
)

// A registry tag can move independently of the Git tag. Only digests in the
// authenticated message are eligible, and the registry and names are fixed.
type releaseImages struct{ backend, frontend string }

var indexDigest = regexp.MustCompile("^sha256:[a-f0-9]{64}$")

func signedImages(tag string) releaseImages {
	_, message, ok := strings.Cut(tag, "\n\n")
	if !ok {
		return releaseImages{}
	}
	message, _, ok = strings.Cut(message, "\n-----BEGIN SSH SIGNATURE-----")
	if !ok {
		return releaseImages{}
	}
	var pair releaseImages
	for _, line := range strings.Split(message, "\n") {
		var dst *string
		switch {
		case strings.HasPrefix(line, "JD-Backend:"):
			dst = &pair.backend
		case strings.HasPrefix(line, "JD-Frontend:"):
			dst = &pair.frontend
		default:
			continue
		}
		_, digest, ok := strings.Cut(line, ": ")
		if *dst != "" || !ok || !indexDigest.MatchString(digest) {
			return releaseImages{}
		}
		*dst = digest
	}
	if pair.backend == "" || pair.frontend == "" {
		return releaseImages{}
	}
	return pair
}

func cleanReleaseInputs(ctx context.Context, dir, compose string) bool {
	status, err := gitOutput(ctx, dir, "status", "--porcelain", "--untracked-files=no", "--", "backend", "frontend", compose)
	if err != nil || status != "" {
		return false
	}
	// COPY . . includes Git-ignored files too. Give ls-files only the two
	// .dockerignore lists, anchored to their contexts, as in prebuilt-images.sh.
	extra, err := gitOutput(ctx, dir, "ls-files", "--others", "--directory", "--no-empty-directory",
		"--exclude=/backend/jd", "--exclude=/backend/**/*_test.go", "--exclude=/backend/**/testdata",
		"--exclude=/frontend/node_modules", "--exclude=/frontend/.next", "--exclude=/frontend/.env*",
		"--exclude=/frontend/*.log", "--exclude=/frontend/tests", "--", "backend", "frontend", compose)
	return err == nil && extra == ""
}

// An inspect failure alone cannot establish that a subsequent pull owns the
// reference. Only Docker's missing-image diagnostic for this exact name can.
func inspectReleaseImage(ctx context.Context, dir, ref string) (names []string, missing bool) {
	cmd := exec.CommandContext(ctx, "docker", "image", "inspect", "--format",
		"{{range .RepoDigests}}{{.}} {{end}}{{range .RepoTags}}{{.}} {{end}}", ref)
	cmd.Dir = dir
	output, err := cmd.Output()
	if err == nil {
		return strings.Fields(string(output)), false
	}
	if exit, ok := err.(*exec.ExitError); ok && exit.ExitCode() == 1 {
		switch strings.TrimSpace(string(exit.Stderr)) {
		case "Error response from daemon: No such image: " + ref, "Error: No such image: " + ref:
			return nil, true
		}
	}
	return nil, false
}

func removeReleaseRef(ctx context.Context, dir, ref string, docker func(...string) error, out io.Writer) {
	// With the containerd store, removing repo@digest can untag every tag
	// for that digest in the same repo. Recheck in case one appeared during
	// the pull. The local :latest and :previous share a separate repo.
	names, _ := inspectReleaseImage(ctx, dir, ref)
	repo, _, _ := strings.Cut(ref, "@")
	if !slices.Contains(names, ref) || slices.ContainsFunc(names, func(name string) bool {
		return strings.HasPrefix(name, repo+":")
	}) {
		return
	}
	if err := docker("image", "rm", "--no-prune", ref); err != nil {
		fmt.Fprintf(out, "Could not remove temporary image reference %s: %v\n", ref, err)
	}
}

// replaceStack has already saved :previous. Pull the complete pair before
// touching either local tag. The normal build and rollback paths still work
// on a customized checkout or when the registry is unavailable.
func (pair releaseImages) install(ctx context.Context, dir, compose, commit string, docker func(...string) error, out io.Writer) bool {
	if pair.backend == "" || pair.frontend == "" || compose != "docker-compose.yml" || commit == "" {
		return false
	}
	head, err := gitOutput(ctx, dir, "rev-parse", "HEAD")
	if err != nil || strings.TrimSpace(head) != commit {
		return false
	}
	if !cleanReleaseInputs(ctx, dir, compose) {
		fmt.Fprintln(out, "Could not confirm a clean release checkout. Building from local source.")
		return false
	}
	const registry = "ghcr.io/justdashboard/just-dashboard-"
	services := []string{"backend", "frontend"}
	refs := []string{registry + "backend@" + pair.backend, registry + "frontend@" + pair.frontend}
	for _, ref := range refs {
		// A pull can create the reference and still report failure.
		if _, missing := inspectReleaseImage(ctx, dir, ref); missing {
			defer removeReleaseRef(ctx, dir, ref, docker, out)
		}
		fmt.Fprintf(out, "\n$ docker pull %s\n", ref)
		if err := docker("pull", ref); err != nil {
			fmt.Fprintln(out, "Could not pull both signed release images. Building from local source.")
			return false
		}
	}
	for i, ref := range refs {
		if err := docker("image", "tag", ref, "just-dashboard-"+services[i]+":latest"); err != nil {
			fmt.Fprintln(out, "Could not tag both release images. Building from local source.")
			return false
		}
	}
	fmt.Fprintln(out, "Using both images pinned by the signed release tag.")
	return true
}
