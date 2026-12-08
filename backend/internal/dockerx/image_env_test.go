package dockerx

import (
	"slices"
	"testing"
)

// A variable is the image's only when the container carries it at the image's
// own value: one the container overrode is what someone chose for it.
func TestImageEnvKeysNamesOnlyUnchangedImageDefaults(t *testing.T) {
	image := []string{
		"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"NODE_VERSION=20.19.0",
		"NODE_ENV=development",
		"LANG=C.UTF-8",
		"EMPTY=",
	}
	container := []string{
		"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"NODE_ENV=production",
		"N8N_HOST=automations.example.test",
		"NODE_VERSION=20.19.0",
		"EMPTY=",
		// Not a KEY=VALUE pair at all; matched only against the same shape.
		"MALFORMED",
	}
	got := ImageEnvKeys(container, image)
	want := []string{"PATH", "NODE_VERSION", "EMPTY"}
	if !slices.Equal(got, want) {
		t.Fatalf("ImageEnvKeys = %v, want %v", got, want)
	}
	if got := ImageEnvKeys(container, nil); got == nil || len(got) != 0 {
		t.Fatalf("no image environment should name nothing, as an empty list: %#v", got)
	}
}

func TestWithoutSecretKeysKeepsOnlyPlainNames(t *testing.T) {
	got := WithoutSecretKeys([]string{"PATH", "POSTGRES_PASSWORD", "LANG", "API_TOKEN"})
	if want := []string{"PATH", "LANG"}; !slices.Equal(got, want) {
		t.Fatalf("WithoutSecretKeys = %v, want %v", got, want)
	}
}
