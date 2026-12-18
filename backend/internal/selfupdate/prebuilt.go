package selfupdate

import (
	"context"
	"fmt"
	"io"
	"regexp"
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
	status, err := gitOutput(ctx, dir, "status", "--porcelain", "--untracked-files=normal", "--", "backend", "frontend", compose)
	if err != nil || status != "" {
		fmt.Fprintln(out, "Could not confirm a clean release checkout. Building from local source.")
		return false
	}
	const registry = "ghcr.io/justdashboard/just-dashboard-"
	services := []string{"backend", "frontend"}
	refs := []string{registry + "backend@" + pair.backend, registry + "frontend@" + pair.frontend}
	for _, ref := range refs {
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
