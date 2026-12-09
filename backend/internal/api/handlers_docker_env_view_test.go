package api

import (
	"slices"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// The inspect handler splits a container's environment into the image's
// defaults and what it was given, then redacts it below system.admin. The
// split reads the real values, so the order matters: redacting first would
// make every credential differ from its image's and read as the container's
// own, and redacting second must still not say that a hidden value equals
// the image's hidden one.
func TestEnvViewSplitsTheImageDefaultsAndKeepsRedactionAsStrict(t *testing.T) {
	image := []string{
		"PATH=/usr/local/bin:/usr/bin",
		"LANG=C.UTF-8",
		"POSTGRES_PASSWORD=postgres",
		"PGDATA=/var/lib/postgresql/data",
		"CACHE_URL=redis://:image-pass@cache:6379",
	}
	env := func() []string {
		return []string{
			"PATH=/usr/local/bin:/usr/bin",
			"LANG=C.UTF-8",
			"POSTGRES_PASSWORD=postgres",
			"PGDATA=/srv/pg",
			"APP_SECRET=real-secret",
			"CACHE_URL=redis://:image-pass@cache:6379",
		}
	}

	admin := &dockerx.ContainerDetail{Env: env()}
	envView(admin, image, true)
	if want := []string{"PATH", "LANG", "POSTGRES_PASSWORD", "CACHE_URL"}; !slices.Equal(admin.ImageEnv, want) {
		t.Fatalf("admin imageEnv = %v, want %v", admin.ImageEnv, want)
	}
	if !slices.Equal(admin.Env, env()) {
		t.Fatalf("an admin's environment must arrive unredacted: %v", admin.Env)
	}

	reader := &dockerx.ContainerDetail{Env: env()}
	envView(reader, image, false)
	if want := []string{"PATH", "LANG"}; !slices.Equal(reader.ImageEnv, want) {
		t.Fatalf("reader imageEnv = %v, want %v: a credential's origin says something about its value", reader.ImageEnv, want)
	}
	for _, entry := range reader.Env {
		if entry == "POSTGRES_PASSWORD=postgres" || entry == "APP_SECRET=real-secret" ||
			strings.Contains(entry, "image-pass") {
			t.Fatalf("a credential reached a reader below system.admin: %q", entry)
		}
	}
	if !slices.Contains(reader.Env, "POSTGRES_PASSWORD="+dockerx.RedactedEnvValue) {
		t.Fatalf("the credential should be redacted, not dropped: %v", reader.Env)
	}

	// No image read: no split is claimed, and redaction still applies.
	unread := &dockerx.ContainerDetail{Env: env()}
	envView(unread, nil, false)
	if unread.ImageEnv != nil {
		t.Fatalf("a failed image read must leave the split out: %v", unread.ImageEnv)
	}
	if slices.Contains(unread.Env, "APP_SECRET=real-secret") {
		t.Fatal("redaction must not depend on the image read")
	}
}
